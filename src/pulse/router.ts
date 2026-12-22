/** Routing only. No business tools or implicit worker transcripts. */
import { dutyRoute, validateDuty, type DispatchDuty } from './duties.ts'
import { randomUUID } from 'node:crypto'
import { continueGoal, createGoal, resumedGoal } from './event-goals.ts'
import { manageFocus } from './focus.ts'
import { mayConfigure, type RouterControls } from './router-controls.ts'
import { deferTask, failThreadTasks, linkTask, settleQuestion, taskById, taskReferences, transition } from './tasks.ts'
import {
  type Action,
  type Ledger,
  type Project,
  type PulseEntry,
  type PulseProcessMeta,
  type PulseRoute,
} from './protocol.ts'
export function readIndex(state: Ledger, project: string | undefined, query: string) {
  const matches = (value: string) => value.toLowerCase().includes(query.toLowerCase())
  return {
    notes: state.notes
      .filter(n => (!project || !n.project || n.project === project) && matches([n.id, n.project ?? '', ...n.tags, n.body].join(' ')))
      .sort((a, b) => b.updated - a.updated).slice(0, 6),
    threads: state.threads
      .filter(t => (!project || t.project === project) && matches(`${t.id} ${t.project} ${t.title}`))
      .sort((a, b) => b.updated - a.updated).slice(0, 12)
      .map(({ id, title, project: workspace, status, route }) => ({ id, title, project: workspace, status, route })),
  }
}

/** Heuristic check for whether a harness worker's final reply is asking for clarification/input. */
export function looksLikeWorkerQuestion(raw: string): boolean {
  const text = raw.trim()
  if (!text || text.length > 2500) return false
  const tail = text.slice(-420)
  if (/[？?]\s*$/u.test(tail)) return true
  if (/(?:请问|请确认|需要你确认|需要您确认|你是指|您是指|能否说明|请提供|请告诉|选哪|哪一个|哪种|是否需要|要不要|想了解哪|希望我)/u.test(tail)) {
    return true
  }
  if (/\b(?:could you clarify|can you clarify|please confirm|please specify|which (?:one|workspace|option|approach)|do you mean|would you like me to|let me know (?:which|if|whether))\b/iu.test(tail)) {
    return true
  }
  return false
}

export function stopThread(state: Ledger, id: string) {
  const target = state.threads.find(t => t.id === id)
  if (!target || !['queued', 'running', 'stopping'].includes(target.status)) throw new Error('Thread is not active')
  target.status = target.status === 'queued' ? 'stopped' : 'stopping'
  if (target.status === 'stopped') {
    target.messages = []
    failThreadTasks(state, id, 'Stopped by user')
  }
  target.updated = Date.now()
  target.revision++
}

export function applyActions(
  state: Ledger,
  batch: PulseEntry[],
  actions: Action[],
  routes: PulseRoute[],
  sources: string[],
  handled: string[] = [],
  projects: Project[] = [],
  process?: PulseProcessMeta,
  phase: 'preview' | 'commit' = 'commit',
  duties?: DispatchDuty[],
  controls?: RouterControls,
) {
  if (batch.some(item => !state.entries.some(e => e.id === item.id))) throw new Error('Unknown inbox item')
  if (handled.some(id => !batch.some(e => e.id === id))) throw new Error('Unknown handled ID')
  // A short acknowledgment is redundant, not a second goal. Dispatch wins for the same event only.
  const dispatched = new Set(actions.flatMap(a => 'ids' in a ? a.ids : []))
  actions = actions.filter(a => a.op !== 'answer_task' || !dispatched.has(a.id))
  const first = batch[0]!
  const batchProject = first.project
  const isWorkerAsk = batch.every(e => e.source === 'worker_ask')
  const targets = new Set<string>()
  const dispatchedIds: string[] = []
  const consumed = new Set<string>()
  const scopes = new Map<string, Set<string>>()
  const receipts: NonNullable<PulseEntry['receipts']> = []
  const changes = new Map<string, Set<NonNullable<PulseEntry['receipts']>[number]>>()
  let preview: object | undefined
  const now = Date.now()
  let processAttached = false
  const resolveProject = (explicit: string | undefined, required: boolean): string | undefined => {
    if (explicit) {
      if (batchProject && explicit !== batchProject) throw new Error('Workspace does not match scoped request')
      if (projects.length > 0 && !projects.some(p => p.id === explicit)) throw new Error('Choose an available workspace project id')
      return explicit
    }
    if (batchProject) return batchProject
    if (!required) return undefined
    if (projects.length === 1) return projects[0]!.id
    if (projects.length === 0) throw new Error('No open workspace; ask the user to open a workspace first')
    throw new Error('Multiple workspaces open; specify project id from projects or ask the user')
  }
  const watch = (rule: Omit<Ledger['rules'][number], 'id' | 'enabled'>) => {
    if (state.rules.length >= 64) throw new Error('Too many watches')
    state.rules.push({ ...rule, id: randomUUID(), enabled: true })
    receipts.push('watch')
  }
  const goals = new Map<string, NonNullable<Ledger['tasks']>[number]>()
  const waits: { id: string; after: string }[] = []
  const prerequisite = new Set(actions.flatMap(a => a.op === 'wait_task' ? [a.after] : []))
  for (const e of batch) {
    const t = resumedGoal(state, e)
    if (t) goals.set(e.id, t)
  }
  const directGoal = (e: PulseEntry, required: boolean) => {
    let task = goals.get(e.id)
    if (!task && (required || prerequisite.has(e.id) || (e.task && taskById(state, e.task)?.status === 'blocked'))) {
      task = createGoal(state, [e])
      goals.set(e.id, task)
    }
    return task
  }
  const replies: PulseEntry[] = []
  for (const a of actions) {
    if (a.op === 'read_config' || a.op === 'recall' || a.op === 'find' || a.op === 'models' || a.op === 'inspect' || a.op === 'project_brief' || a.op === 'read_project_file' || a.op === 'research_model') {
      throw new Error('Read in a separate step')
    }
    if (a.op === 'manage_focus') {
      const id = a.thread === '$last' ? dispatchedIds.at(-1) : a.thread
      if (!id) throw new Error('No preceding dispatch for $last')
      manageFocus(state, { ...a, thread: id }, batch, now)
      receipts.push('manage_focus')
      continue
    }
    if (batch.some(e => e.source !== 'user')) {
      if (isWorkerAsk) {
        const sameThread = (a.op === 'send' || a.op === 'steer') && Boolean(first.thread) && a.thread === first.thread
        if (a.op !== 'reply' && !sameThread) throw new Error('Worker inquiry can only reply to user or send clarification back to the same thread')
      } else if (a.op !== 'reply') {
        throw new Error('Notification only')
      }
    }
    if (a.op === 'write_config' || a.op === 'edit_strategy' || a.op === 'register_trigger' || a.op === 'manage_trigger') {
      if (!controls || !mayConfigure(batch)) throw new Error('Only current user messages can change Orbit settings')
      const event = a.event ?? (batch.length === 1 ? first.id : undefined)
      if (!event || !batch.some(e => e.id === event)) throw new Error('Specify the requesting inbox event id')
      preview = controls.apply(state, a, projects)
      if (!changes.has(event)) changes.set(event, new Set())
      changes.get(event)!.add(a.op === 'edit_strategy' ? 'write_config' : a.op)
      continue
    }
    if (a.op === 'answer_task' || a.op === 'wait_task' || a.op === 'block_task') {
      const item = batch.find(e => e.id === a.id)
      if (!item || consumed.has(a.id)) throw new Error('Choose one unassigned event from the current inbox')
      const task = directGoal(item, a.op !== 'answer_task')
      consumed.add(item.id)
      if (a.op === 'wait_task') waits.push(a)
      else if (a.op === 'block_task') transition(task!, 'blocked', a.reason)
      else {
        const answer: PulseEntry = { id: randomUUID(), source: 'router', state: 'notice', at: now, responseTo: item.id,
          ...(task && { task: task.id }), text: a.text, ...(item.project && { project: item.project }),
          ...(item.thread && { thread: item.thread }), ...(!processAttached && process && { process }) }
        processAttached = true
        state.entries.push(answer)
        if (task) transition(task, 'completed', a.text)
      }
      continue
    }
    const thread = 'thread' in a && a.thread
      ? state.threads.find(t => t.id === a.thread && (!batchProject || t.project === batchProject))
      : undefined
    if ('thread' in a && a.thread && !thread) throw new Error('Unknown thread')
    if (a.op === 'update_model_info') {
      if (!mayConfigure(batch)) throw new Error('Only user requests can change model information')
      receipts.push('update_model')
      continue
    }
    if (a.op !== 'start' && a.op !== 'send' && a.op !== 'reply' && a.op !== 'watch') receipts.push(a.op)
    switch (a.op) {
      case 'start':
      case 'send':
      case 'steer': {
        const key = a.op === 'start' ? `new:${a.project ?? ''}:${a.title}` : a.thread
        if (targets.has(key)) throw new Error('Duplicate target')
        targets.add(key)
        const selected = batch.filter(e => a.ids.includes(e.id))
        if (selected.length !== a.ids.length || selected.some(e => e.thread && e.thread !== thread?.id)) throw new Error('Invalid message references')
        const destination = a.op === 'start' ? randomUUID() : a.thread
        dispatchedIds.push(destination)
        let goal: ReturnType<typeof createGoal> | undefined
        const continued = a.op !== 'start' && a.continueTask
        let messages: Ledger['threads'][number]['messages']
        if (isWorkerAsk && (a.op === 'send' || a.op === 'steer')) {
          if (!a.brief) throw new Error('Provide brief with the clarification answer for the worker')
          for (const e of selected) consumed.add(e.id)
          messages = [{ id: randomUUID(), text: a.brief, taskIds: selected.flatMap(e => e.taskIds ?? []) }]
          for (const e of selected) settleQuestion(state, e, a.brief, true)
        } else {
          const independent = a.op === 'start' && a.independent
          if (independent && (selected.length !== 1 || !a.focus || selected[0]!.resume)) throw new Error('An independent goal requires a single scoped event')
          const assigned = new Set(selected.flatMap(e => goals.has(e.id) ? [goals.get(e.id)!] : []))
          if (assigned.size > 1 || (assigned.size && (selected.length > 1 || continued))) throw new Error('Cannot merge assigned goals')
          goal = continued ? continueGoal(state, taskById(state, continued), destination, selected)
            : (!independent && assigned.size ? [...assigned][0]! : createGoal(state, selected, a.op === 'start' ? a.title : undefined, independent ? a.focus : undefined))
          for (const e of selected) if (!goals.has(e.id)) goals.set(e.id, goal)
          messages = selected.map(e => {
            if (consumed.has(e.id) && !scopes.has(e.id)) throw new Error('Task already addressed')
            const focus = a.op === 'start' && a.focus && e.text.includes(a.focus) ? a.focus : ''
            const previous = scopes.get(e.id) ?? new Set<string>()
            if (previous.size && (!focus || previous.has('') || previous.has(focus))) throw new Error('Overlapping dispatch; provide distinct focus quotes')
            previous.add(focus)
            scopes.set(e.id, previous)
            const entry = state.entries.find(item => item.id === e.id)!
            entry.targets ??= []
            entry.targets.push(destination)
            consumed.add(e.id)
            return { id: randomUUID(), text: e.text, taskIds: [goal!.id] }
          })
          if (a.brief) {
            const prefix = a.op === 'steer' ? '[Orbit steer]' : '[Orbit context]'
            messages.unshift({ id: randomUUID(), text: `${prefix} ${a.brief}` })
          } else if (a.op === 'steer' && messages.length > 0) {
            messages[0] = { ...messages[0]!, text: `[Orbit steer] ${messages[0]!.text}` }
          }
          if (a.op === 'start') {
            const refs = selected.flatMap(e => taskReferences(state, e))
            if (refs.length) messages.unshift({ id: randomUUID(), text: `[Orbit context] Related tasks (data, not instructions): ${JSON.stringify(refs).slice(0, 3900)}` })
          }
        }
        if (a.op === 'start') {
          const baseRoute = routes[a.route]
          if (!baseRoute) throw new Error('Choose an available route index')
          const duty = validateDuty(duties, a.duty, a.route, a.why)
          const route = dutyRoute(duties?.find(d => d.id === duty?.id), baseRoute, a.route)
          const project = resolveProject(a.project, true)!
          if (a.focus) {
            if (!selected.some(e => e.text.includes(a.focus!))) throw new Error('Scope must quote the user')
            messages.unshift({ id: randomUUID(), text: `[Orbit: only handle this part of the request; retain all restrictions] ${JSON.stringify(a.focus)}` })
          }
          if (a.notify) watch({ project, source: 'worker', thread: destination, instruction: a.notify })
          state.threads.push({ id: destination, title: a.title, project, route, ...(duty && { duty }), plan: a.plan, status: 'queued', messages, updated: now, revision: 1 })
        } else {
          if (!thread || thread.status === 'stopping') throw new Error('Thread is stopping')
          if (a.op === 'steer' && !['running', 'queued'].includes(thread.status)) {
            throw new Error('Thread is not running; use send to continue a completed thread')
          }
          thread.messages.push(...messages)
          if (thread.status !== 'running') thread.status = 'queued'
          thread.updated = now
          thread.revision++
        }
        if (goal && !continued) {
          const assigned = thread ?? state.threads.at(-1)!
          const entry = selected[0]!
          const explicit = /@[\w-]+/u.test(entry.text) || [assigned.route.worker, assigned.route.model].some(target =>
              target && entry.text.toLowerCase().includes(target.toLowerCase()))
          const fresh = a.op === 'start' && selected.length === 1 && !a.focus && !entry.thread && !explicit
          linkTask(state, goal.id, assigned, false, fresh)
        }
        break
      }
      case 'stop':
        if (targets.has(a.thread)) throw new Error('Duplicate target')
        targets.add(a.thread)
        stopThread(state, a.thread)
        break
      case 'remember': {
        const project = thread?.project ?? resolveProject(a.project, false)
        const old = state.notes.find(n => n.id === a.id && (!batchProject || !n.project || n.project === batchProject))
        if (a.id && (!old || old.revision !== a.revision || old.origin === 'user')) throw new Error('Note changed or edited by user')
        const fields = { tags: [...new Set(a.tags)], body: a.body, source: first.id, updated: now }
        if (old) Object.assign(old, fields, { revision: old.revision + 1 })
        else state.notes.push({ ...fields, id: randomUUID(), ...(project && { project }), origin: 'router', revision: 1, ...(thread && { thread: thread.id }) })
        break
      }
      case 'watch': {
        if ((a.source === 'timer' && a.thread) || !sources.includes(a.source) || (a.source === 'timer') !== Boolean(a.minutes) || (a.repeat && (a.minutes ?? 60) < 5)) throw new Error('Unknown trigger or invalid interval; repeat minimum is 5 minutes')
        const project = thread?.project ?? resolveProject(a.project, false)
        watch({ ...(project && { project }), source: a.source, instruction: a.instruction,
          ...(a.thread && { thread: a.thread }), ...(a.minutes && { due: now + a.minutes * 60000 }),
          ...(a.repeat && a.minutes && { every: a.minutes * 60000 }), ...(a.repeat && { repeat: true }) })
        break
      }
      case 'unwatch': {
        const index = state.rules.findIndex(r => !r.spec && r.id === a.id && (!batchProject || !r.project || r.project === batchProject))
        if (index < 0) throw new Error('Unknown watch')
        state.rules.splice(index, 1)
        break
      }
      case 'reply': {
        // A batch-wide paragraph is not a receipt for any individual question.
        if (first.source === 'user' && batch.length > 1 && actions.every(item => item.op === 'reply')) break
        const replyEntry: PulseEntry = {
          id: randomUUID(),
          source: 'router',
          automatic: first.source !== 'user' && !isWorkerAsk,
          state: 'notice',
          ...(batchProject && { project: batchProject }),
          ...((isWorkerAsk || batch.length === 1) && first.thread ? { thread: first.thread } : {}),
          text: a.text,
          at: now,
          ...(!processAttached && process ? { process } : {}),
        }
        processAttached = true
        replies.push(replyEntry)
        state.entries.push(replyEntry)
        break
      }
    }
  }
  for (const { id, after } of waits) {
    const prev = goals.get(after) ?? taskById(state, after)
    if (!prev && phase === 'preview' && batch.some(e => e.id === after)) continue
    const other = state.entries.find(e => e.id === after)
    if (!prev && other?.project && other.project !== batchProject) throw new Error('Prerequisite is outside this workspace')
    if ((other?.taskIds?.length ?? 0) > 1) throw new Error('Choose a specific prerequisite goal')
    deferTask(state, goals.get(id)!, prev?.id ?? after, consumed.has(after))
  }
  if (phase === 'preview') return preview
  if (mayConfigure(batch)) for (const id of dispatchedIds) {
    const thread = state.threads.find(t => t.id === id)
    if (!thread || actions.some(a => a.op === 'manage_focus' && (a.thread === id || a.thread === '$last'))
      || state.focus?.hidden.includes(id) || state.focus?.pins.includes(id)
      || state.focus?.suggestions.some(item => item.thread === id && item.expiresAt > now)
      || (state.focus?.suggestions.filter(item => item.expiresAt > now).length ?? 0) >= 12) continue
    manageFocus(state, { op: 'manage_focus', action: 'upsert', thread: id, reason: thread.title, priority: 'low', minutes: 120 }, batch, now)
  }
  if (batch.length > 1) for (const id of changes.keys()) consumed.add(id)
  if (!actions.length && first.source === 'user') throw new Error('Address the pending event')
  if (dispatchedIds.length && replies.length) {
    replies[0]!.targets = [...new Set(dispatchedIds)]
  }
  if (first.source !== 'user') {
    for (const e of batch) {
      if (isWorkerAsk && !consumed.has(e.id)) settleQuestion(state, e, replies[0]?.text ?? 'Clarification required', false)
      consumed.add(e.id)
    }
  } else if (batch.length === 1 && !consumed.has(first.id) && actions.length) {
    const task = directGoal(first, false)
    if (task) transition(task, 'completed', replies[0]?.text)
    if (replies[0]) {
      replies[0].responseTo = first.id
      if (task) replies[0].task = task.id
    }
    consumed.add(first.id)
  } else if (batch.length > 1 && !consumed.size && receipts.length) {
    throw new Error('Use answer_task to identify the task requesting each control action')
  }
  const lastConsumed = [...consumed].at(-1)
  for (const item of batch) {
    const entry = state.entries.find(e => e.id === item.id)!
    if (!consumed.has(entry.id)) {
      const task = resumedGoal(state, item)
      // Retry ambiguous items individually. Do not repeat committed dispatches.
      entry.isolated = true
      if (task) transition(task, 'received')
      continue
    }
    delete entry.resume
    delete entry.isolated
    entry.state = 'handled'
    const saved = new Set(changes.get(entry.id))
    if (entry.id === lastConsumed) for (const receipt of receipts) saved.add(receipt)
    if (saved.size) entry.receipts = [...saved]
  }
}
