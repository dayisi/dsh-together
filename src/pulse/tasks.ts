/** Durable task transitions. A dispatch receipt is not an acceptance receipt. */
import type { ArchivedTask, Ledger, PulseEntry, PulseTask, PulseThread } from './protocol.ts'

/** @param s Draft ledger. @param entry Legacy one-to-one request or an explicitly submitted evaluation. */
export function receiveTask(s: Ledger, entry: PulseEntry) {
  ;(s.tasks ??= []).push({ id: entry.id, ...(entry.project && { project: entry.project }), updated: entry.at, status: 'received', links: [] })
}

/** @param s Current ledger. @param id Goal id. @returns The corresponding task if recorded by this version. */
export function taskById(s: Ledger, id: string) {
  return s.tasks?.find(t => t.id === id)
}

/** @param state Live inputs. @returns Lookup by goal id for old single-message tasks and new merged or split goals. */
export function taskInputs(state: Pick<Ledger, 'entries' | 'tasks'>) {
  const rows = new Map(state.entries.map(e => [e.id, e]))
  for (const t of state.tasks ?? []) {
    if (!t.inputs) continue
    const first = rows.get(t.inputs[0]!)
    if (!first) continue
    const request = t.inputs.map(id => rows.get(id)?.text).filter(Boolean).join('\n\n')
    rows.set(t.id, { ...first, id: t.id, text: t.scope ? `[${t.scope}] ${request}` : request })
  }
  return rows
}

/** @param task Task to transition. @param status New state. @param reason Visible explanation or acceptance evidence. */
export function transition(task: PulseTask, status: PulseTask['status'], reason?: string) {
  task.status = status
  task.updated = Date.now()
  if (reason) task.reason = reason.slice(0, 500)
  else delete task.reason
}

/** @param s Draft ledger. @param task Claimed inbox item. @param after Required predecessor. @param answered Whether this batch just answered the prerequisite. */
export function deferTask(s: Ledger, task: PulseTask, after: string, answered = false) {
  const byId = new Map(s.tasks?.map(t => [t.id, t]))
  const predecessor = byId.get(after)
  if (!predecessor || (predecessor.status === 'completed' && !answered) || predecessor.status === 'dismissed') throw new Error('Choose an unfinished prerequisite')
  if (task.project && task.project !== predecessor.project) throw new Error('Prerequisite is outside this workspace')
  const seen = new Set([task.id])
  for (let prev: PulseTask | undefined = predecessor; prev; prev = prev.after ? byId.get(prev.after) : undefined) {
    if (seen.has(prev.id)) throw new Error('Circular task dependency')
    seen.add(prev.id)
  }
  task.after = after
  transition(task, 'waiting')
}

/** Release dependent messages in the same transaction as acceptance. Never re-run a failed worker implicitly.
 * @param s Draft ledger before pruning. @param archive Persist closed records before eviction. */
export function reconcileTasks(s: Ledger, archive?: (items: ArchivedTask[]) => void) {
  if (!s.tasks?.length) return
  const byId = new Map(s.tasks.map(t => [t.id, t]))
  const entries = taskInputs(s)
  const children = new Map<string, PulseTask[]>()
  for (const task of s.tasks) {
    if (!task.after || !(task.status === 'waiting' || task.dependencyBlocked)) continue
    const list = children.get(task.after) ?? []
    list.push(task)
    children.set(task.after, list)
  }
  const queue = [...children.keys()]
  for (const id of queue) {
    const parent = byId.get(id)
    for (const task of children.get(id) ?? []) {
      const entry = entries.get(task.inputs?.[0] ?? task.id)
      if (!entry) throw new Error('Missing dependent message')
      if (!parent || parent.status === 'blocked' || parent.status === 'dismissed' || (task.project && task.project !== parent.project)) {
        const why = parent?.reason || 'Prerequisite not accepted'
        if (task.dependencyBlocked && task.reason === why) continue
        task.dependencyBlocked = true
        transition(task, 'blocked', why)
        queue.push(task.id)
      } else if (parent.status === 'completed') {
        delete task.dependencyBlocked
        if (parent.project) entry.project = task.project = parent.project
        task.isolated = true
        if (!task.inputs) entry.state = 'pending'
        transition(task, 'received')
      } else if (task.dependencyBlocked) {
        delete task.dependencyBlocked
        transition(task, 'waiting')
        queue.push(task.id)
      }
    }
  }
  // Keep recent closed tasks, plus the exact inputs and outputs still needed by open work.
  const closed = s.tasks.filter(t => t.status === 'completed' || t.status === 'dismissed')
  const keep = new Set(closed.sort((a, b) => a.updated - b.updated).slice(-100).map(t => t.id))
  for (const task of s.tasks) {
    if (task.status === 'completed' || task.status === 'dismissed') continue
    keep.add(task.id)
    if (task.after) keep.add(task.after)
    if (task.supplement) keep.add(task.supplement)
    const ref = entries.get(task.id)?.task
    if (ref) keep.add(ref)
  }
  for (const e of s.entries) if ((e.state === 'pending' || e.state === 'failed') && e.task) keep.add(e.task)
  if (archive && closed.length > 100) {
    const expired: ArchivedTask[] = []
    for (const task of closed) {
      if (keep.has(task.id)) continue
      const entry = entries.get(task.id)
      if (!entry) throw new Error('Missing closed task input')
      expired.push({ task, text: entry.text, at: entry.at })
    }
    archive(expired)
  }
  s.tasks = s.tasks.filter(task => keep.has(task.id))
  for (const task of s.tasks) if (task.status !== 'completed' && task.status !== 'dismissed') {
    for (const link of task.links) if (link.result) keep.add(link.result)
  }
  for (const task of s.tasks) for (const id of task.inputs ?? []) keep.add(id)
  return keep
}

/** @param task Task with live deliveries. */
function updateProgress(task: PulseTask) {
  if (task.links.some(l => l.state === 'running' || l.state === 'asking')) transition(task, 'running')
  else if (task.links.some(l => l.state === 'queued')) transition(task, 'queued')
  else transition(task, 'review')
}

/** @param s Draft ledger. @param id User task. @param thread Target. @param verifier Plan-only second opinion. @param replaceable New, unsplit request without an explicit destination. */
export function linkTask(s: Ledger, id: string, thread: PulseThread, verifier = false, replaceable = false) {
  const task = taskById(s, id)
  if (!task) return
  if (task.project && task.project !== thread.project) throw new Error('Task workspace does not match thread')
  task.project = thread.project
  task.links.push({ thread: thread.id, ...(thread.duty && { duty: thread.duty }), state: 'queued', ...(verifier && { verifier }), ...(replaceable && { replaceable }) })
  updateProgress(task)
}

/** Only messages actually taken by this invocation can be settled by its result.
 * @param s Draft ledger. @param thread Current worker. @param ids Taken user task ids. */
export function takeTasks(s: Ledger, thread: string, ids: Set<string>) {
  for (const task of s.tasks ?? []) {
    if (!ids.has(task.id) || (task.status !== 'running' && task.status !== 'queued')) continue
    const link = task.links.find(l => l.thread === thread && l.state === 'queued')
    if (!link) continue
    link.state = 'running'
    updateProgress(task)
  }
}

/** @param s Draft ledger. @param thread Settling worker. @param result Worker entry id. @param asking Is clarification pending? */
export function returnTasks(s: Ledger, thread: string, result: string, asking: boolean) {
  for (const task of s.tasks ?? []) {
    const link = task.links.find(l => l.thread === thread && l.state === 'running')
    if (!link || task.status !== 'running') continue
    link.state = asking ? 'asking' : 'returned'
    link.result = result
    updateProgress(task)
  }
}

/** @param s Draft ledger. @param thread Failed or interrupted worker. @param reason User-visible reason. */
export function failThreadTasks(s: Ledger, thread: string, reason: string) {
  for (const task of s.tasks ?? []) if (['running', 'queued'].includes(task.status)
    && task.links.some(l => l.thread === thread && l.state !== 'returned')) transition(task, 'blocked', reason)
}

/** @param s Draft ledger. @param ask Worker question. @param response Clarification sent back, or reason to ask the user. @param sent Whether routed to the worker. */
export function settleQuestion(s: Ledger, ask: PulseEntry, response: string, sent: boolean) {
  for (const id of ask.taskIds ?? []) {
    const task = taskById(s, id)
    const link = task?.links.find(l => l.thread === ask.thread && l.state === 'asking')
    if (!task || !link || task.status !== 'running') continue
    if (sent) {
      link.state = 'queued'
      delete link.result
      updateProgress(task)
    } else transition(task, 'blocked', response)
  }
}

/** @param task Blocked task. @param lookup Current thread by id. @returns Whether any linked work can still produce a result. */
export function hasPendingDelivery(task: PulseTask, lookup: (id: string) => Pick<PulseThread, 'status'> | undefined) {
  return task.links.some(link => {
    if (link.state === 'returned') return false
    const status = lookup(link.thread)?.status
    return status === 'queued' || status === 'running' || status === 'stopping'
  })
}

/** Re-open only the acceptance check, never a worker invocation. The user must select a finished discussion of this task.
 * @param s Draft ledger. @param id Blocked request. @param supplement Completed follow-up message id. */
export function requestRecheck(s: Ledger, id: string, supplement: string) {
  const task = taskById(s, id)
  const next = taskById(s, supplement)
  if (task?.status !== 'blocked' || task.confirmation === 'required' || task.dependencyBlocked || next?.status !== 'completed' || !next.reason
    || taskInputs(s).get(supplement)?.task !== id || (task.project && task.project !== next.project)) {
    throw new Error('Choose a completed follow-up to this blocked task')
  }
  if (hasPendingDelivery(task, thread => s.threads.find(t => t.id === thread))) {
    throw new Error('Wait for remaining deliveries before requesting review')
  }
  task.supplement = supplement
  if (next.project) task.project = next.project
  delete task.retryReview
  transition(task, 'review', task.reason)
  const entry = s.entries.find(e => e.id === (task.inputs?.[0] ?? id))!
  entry.state = 'handled'
}

/** @param s Ledger. @param entry Original request. @returns Only explicitly linked context, never a worker transcript. */
export function taskReferences(s: Ledger, entry: PulseEntry) {
  const { after, discussion = entry.discussion } = taskById(s, entry.resume ?? entry.id) ?? {}
  return [...new Set([entry.task, after])].flatMap(id => {
    if (!id) return []
    if (discussion?.id === id) return [{ kind: 'discussion', request: discussion.request, status: discussion.status, outcome: discussion.outcome }]
    const task = taskById(s, id)
    const message = taskInputs(s).get(id)
    if (!task || !message || (entry.project && task.project !== entry.project)) return []
    return [{ kind: id === after ? 'prerequisite' : 'discussion', request: message.text.slice(0, 600), status: task.status, outcome: task.reason }]
  })
}

/** @param s Current ledger. @param batch Claimed inbox. @returns Bounded routing context, without worker transcripts. */
export function taskContext(s: Ledger, batch: PulseEntry[]) {
  if (batch[0]?.source !== 'user') return {}
  const project = batch[0].project
  const claimed = new Set(batch.map(e => e.resume ?? e.id))
  const entries = taskInputs(s)
  const refs = new Set(batch.flatMap(e => [e.task, taskById(s, e.resume ?? e.id)?.after]).filter(Boolean))
  const available = (s.tasks ?? []).filter(t => !claimed.has(t.id) && (!project || t.project === project))
  const related = available.filter(t => refs.has(t.id))
  const threads = new Map(s.threads.map(thread => [thread.id, thread]))
  const failed = new Map<string, { route: PulseThread['route']; failures: number }>()
  for (const t of available.slice(-100)) {
    if (!refs.has(t.id) && (!project || t.project !== project)) continue
    for (const link of t.links) {
      const thread = threads.get(link.thread)
      if (!thread || (!link.replaced && !link.failed && thread.status !== 'failed')) continue
      const key = JSON.stringify(thread.route)
      failed.set(key, { route: thread.route, failures: 1 + (failed.get(key)?.failures ?? 0) })
    }
  }
  const open = available.filter(t => !refs.has(t.id) && !entries.get(t.id)?.evaluation && !['completed', 'dismissed'].includes(t.status)).slice(-12)
  return {
    ...(failed.size && { failedRoutes: [...failed.values()].sort((a, b) => b.failures - a.failures).slice(0, 6) }),
    claimed: batch.map(e => ({ id: e.id, after: taskById(s, e.resume ?? e.id)?.after, discussion: e.task })),
    tasks: [...batch.flatMap(e => {
      const ref = e.discussion ?? taskById(s, e.id)?.discussion
      return ref ? [{ id: ref.id, status: ref.status, project: e.project, title: ref.request.slice(0, 300), threads: [], outcome: ref.outcome?.slice(0, 300) }] : []
    }),
      ...[...related, ...open].map(t => ({ id: t.id, status: t.status, project: t.project, after: t.after,
      title: t.title ?? entries.get(t.id)?.text.slice(0, refs.has(t.id) ? 300 : 100), threads: t.links.map(l => l.thread).slice(0, 4),
      ...(refs.has(t.id) && { outcome: t.reason?.slice(0, 300) }) }))],
  }
}
