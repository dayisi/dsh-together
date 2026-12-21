import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createAssistantMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { PulseEngine, type RouterPort, type RouterTurnRequest } from '../src/pulse/engine.ts'
import { PulseExtensions, type PulseJob } from '../src/pulse/extensions.ts'
import { openPulseStore } from '../src/pulse/store.ts'
import { applyActions } from '../src/pulse/router.ts'
import { receiveTask, taskById } from '../src/pulse/tasks.ts'
import { command, type PulseEntry } from '../src/pulse/protocol.ts'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const f of cleanup.splice(0)) await f() })
const routes = [{ worker: 'dsh', model: 'deepseek-v4.1-flash' }, { worker: 'codex', model: 'gpt-5.6-luna' }]
const limits = { workers: 0, steps: 4, batchMs: 2, timeoutMs: 2000 }
const plan = (...actions: object[]) => JSON.stringify({ done: true, actions })
const start = (e: PulseEntry) => ({ op: 'start', ids: [e.id], title: e.text.slice(0, 40), route: 0 })
const reply = (text: string) => ({ op: 'reply', text })
const accept = (id: string) => JSON.stringify({ op: 'accept_task', id, reason: '交付与请求一致' })
const wait = (f: () => void) => vi.waitFor(f, { interval: 10, timeout: 1800 })
interface Input {
  id: string; inbox: PulseEntry[]; evidence?: { worker: string; result: string }[]; verifiers?: { i: number }[]
  supplement?: { request: string; outcome: string; obstacle: string }
  references?: { request: string; outcome: string }[]
  tasks: { id: string; outcome?: string; threads: string[] }[]; claimed: { id: string; discussion?: string; after?: string }[]
}
function fixture(infer: (input: Input) => string | Promise<string>, run: (job: PulseJob) => Promise<string> = async job => {
  job.take(); return `交付：${job.title}`
}, count = 1, seed?: (store: ReturnType<typeof openPulseStore>) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-task-'))
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'mail', 'timer', 'program']) ext.registerTrigger({ id, description: id })
  for (const [i, route] of routes.entries()) ext.registerWorker({ id: route.worker, description: route.worker,
    kind: 'harness', routes: () => i < count ? [route] : [], run })
  ext.registerWorker({ id: 'program', description: 'program', kind: 'program', routes: () => [{ worker: 'program' }], run })
  const inputs: Input[] = []
  const port: RouterPort = {
    projects: () => ['A', 'B'].map(id => ({ id, name: id, path: `/tmp/${id}` })),
    prepare: async () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash', routes: routes.slice(0, count),
      hints: routes.slice(0, count).map((r, i) => ({ ...r, i })) }),
    infer: async (_p, _m, _s, text) => { const input = JSON.parse(text); inputs.push(input); return infer(input) },
  }
  seed?.(store)
  const engine = new PulseEngine(store, ext, port, limits)
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const send = (text: string, project = 'A', task?: string) => {
    const id = randomUUID()
    engine.request({ op: 'send', project, id, text, ...(task && { task }) })
    return id
  }
  return { dir, store, ext, port, inputs, engine, send, task: (id: string) => store.state.tasks?.find(t => t.inputs?.includes(id) || t.id === id)! }
}

function nativeTurn(req: RouterTurnRequest, text: string, name?: string, args: Record<string, unknown> = {}) {
  const id = ToolCallId('decision')
  return { text, toolCalls: name ? [{ id, name, arguments: args }] : [], message: createAssistantMessage({
    source: { provider: req.provider, model: req.model }, content: name
      ? [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }] : [{ type: 'text', text }],
  }) }
}

it('records every message before inference and isolates ambiguous native replies instead of silently closing both questions', async () => {
  const gate = Promise.withResolvers<void>()
  const { engine, send, task, port, dir } = fixture(() => { throw new Error('unexpected JSON') })
  const calls: string[][] = []
  port.inferTurn = async req => {
    const { inbox, claimed } = JSON.parse(req.messages[0]!.content[0]!.text) as Input
    calls.push(inbox.map(e => e.text))
    expect(claimed.map(c => c.id)).toEqual(inbox.map(e => e.id))
    if (calls.length === 1) await gate.promise
    return nativeTurn(req, `回答：${inbox[0].text}`)
  }
  const a = send('仿真进展'), b = send('调研 Orca')
  engine.request({ op: 'send', id: b, project: 'A', text: '调研 Orca' })
  expect(openPulseStore(dir).state.entries.map(e => [e.id, e.state])).toEqual([[a, 'pending'], [b, 'pending']])
  expect(engine.view().tasks ?? []).toEqual([])
  try {
    await wait(() => expect(calls).toHaveLength(1))
    expect(engine.view().processing).toEqual([a, b]); expect(task(a)).toBeUndefined()
  } finally { gate.resolve() }
  await wait(() => expect(engine.view().entries.find(e => e.id === b)?.state).toBe('handled'))
  expect(engine.view().tasks ?? []).toEqual([])
  expect(calls).toEqual([['仿真进展', '调研 Orca'], ['仿真进展'], ['调研 Orca']])
  expect(engine.view().entries.filter(e => e.source === 'router').map(e => [e.responseTo, e.text])).toEqual([[a, '回答：仿真进展'], [b, '回答：调研 Orca']])
})

it('preserves partial dispatch and ignores an unsubstantiated handled list in the JSON path', async () => {
  const { send, task, inputs, engine } = fixture(({ inbox, evidence, id }) => evidence ? accept(id) : inbox.length > 1
    ? JSON.stringify({ done: true, actions: [start(inbox[0]), reply('已安排第一项')], handled: inbox.map(e => e.id) })
    : plan({ op: 'answer_task', id: inbox[0].id, text: '第二项的回复' }))
  const a = send('第一项'), b = send('第二项')
  await wait(() => expect([task(a).status, engine.view().entries.find(e => e.id === b)?.state]).toEqual(['completed', 'handled']))
  expect(inputs.filter(i => i.inbox).map(i => i.inbox.map(e => e.id))).toEqual([[a, b], [b]])
  expect(engine.view().threads).toHaveLength(1)
  expect(task(b)).toBeUndefined()
  expect(engine.view().entries.find(e => e.responseTo === b)?.text).toBe('第二项的回复')
})

it('never defaults a native dispatch to the whole inbox, even with a natural language receipt', async () => {
  const { port, engine, send, task } = fixture(() => { throw new Error('unexpected JSON') })
  let calls = 0
  port.inferTurn = async req => {
    calls++
    const input = JSON.parse(req.messages[0]!.content[0]!.text) as Input
    if (input.evidence) {
      expect(req.tools.map(t => t.name)).toEqual(['accept_task', 'block_task'])
      return nativeTurn(req, '', 'accept_task', { id: input.id, reason: '核对完毕' })
    }
    if (calls === 1) return nativeTurn(req, '', 'start_thread', { title: 'ambiguous', route: 0 })
    if (calls === 2) {
      expect(JSON.stringify(req.messages)).toContain('Specify exact ids')
      return nativeTurn(req, '已交给合适的线程处理第一项请求，不影响你继续追问。', 'start_thread', { title: 'first', route: 0, ids: [input.inbox[0].id] })
    }
    return nativeTurn(req, '', 'answer_task', { id: input.inbox[0].id, text: '独立答复' })
  }
  const a = send('a'), b = send('b')
  await wait(() => expect([task(a).status, engine.view().entries.find(e => e.id === b)?.state]).toEqual(['completed', 'handled']))
  expect(task(a).links).toHaveLength(1); expect(task(b)).toBeUndefined()
  expect(engine.view().threads.map(t => t.title)).toEqual(['first'])
  expect(calls).toBe(4)
})

it('counts only available harnesses, queues at twice that number and drains on a limit change or completion', async () => {
  const gate = Promise.withResolvers<void>()
  const seen: string[] = []
  const { engine, task, send } = fixture(({ inbox, evidence, id }) => evidence ? accept(id) : plan(...inbox.map(start)), async job => {
    seen.push(job.take()[0].text)
    await gate.promise
    return '已生成交付'
  })
  const ids = ['a', 'b', 'c', 'd'].map(t => send(t))
  try {
    await wait(() => expect(seen).toEqual(['a', 'b']))
    expect(engine.view().capacity).toEqual({ used: 2, limit: 2, auto: 2 })
    expect(ids.map(id => task(id).status)).toEqual(['running', 'running', 'queued', 'queued'])
    expect(task(ids[2]).project).toBe('A'); expect(task(ids[2]).links[0].thread).toBeTruthy()
    engine.request({ op: 'configure', workers: 3 })
    await wait(() => expect(seen).toEqual(['a', 'b', 'c']))
    expect(engine.request({ op: 'configure', workers: 0 }).capacity?.limit).toBe(2)
    expect(command.safeParse({ op: 'configure', workers: 33 }).success).toBe(false)
  } finally { gate.resolve() }
  await wait(() => expect(ids.every(id => task(id).status === 'completed')).toBe(true))
  expect(seen).toEqual(['a', 'b', 'c', 'd'])
})

it('holds follow-ups through independent verification and dispatches only after explicit acceptance', async () => {
  const review = Promise.withResolvers<void>()
  const events: string[] = []
  const { send, task, engine, inputs } = fixture(async input => {
    if (input.evidence) {
      if (input.evidence[0].result === '汇总完成') return accept(input.id)
      if (input.evidence.length === 1) return JSON.stringify({ op: 'verify_task', id: input.id, route: 1, reason: '需复核' })
      expect(input.verifiers).toEqual([])
      await review.promise
      return accept(input.id)
    }
    const [first, second] = input.inbox
    if (second) return plan(start(first), { op: 'wait_task', id: second.id, after: first.id })
    return plan({ op: 'send', ids: [first.id], thread: input.tasks[0].threads[0] })
  }, async job => {
    const messages = job.take()
    events.push(`${job.route.worker}:${job.plan}:${messages.at(-1)?.text}`)
    return job.plan ? '独立验证通过' : messages[0].text === '导出' ? '已导出数据' : '汇总完成'
  }, 2)
  const a = send('导出'), b = send('验证后汇总')
  try {
    await wait(() => expect(inputs.some(i => i.evidence?.length === 2)).toBe(true))
    expect(engine.view().threads.every(t => t.status === 'done')).toBe(true)
    expect([task(a).status, task(b).status]).toEqual(['review', 'waiting'])
    expect(events).toEqual(['dsh:false:导出', 'codex:true:已导出数据'])
  } finally { review.resolve() }
  await wait(() => expect(task(b).status).toBe('completed'))
  expect(events[2]).toBe('dsh:false:验证后汇总')
  const released = inputs.find(i => i.claimed?.[0]?.after === task(a).id)!
  expect(released.tasks[0]).toMatchObject({ id: task(a).id, outcome: '交付与请求一致' })
  expect(task(b).links[0].thread).toBe(task(a).links[0].thread)
})

it('rejects forged acceptance, retries only the review and propagates the reason without launching dependent work', async () => {
  let broken = true
  const { send, task, engine } = fixture(({ inbox, evidence, id }) => evidence
    ? JSON.stringify(broken ? { op: 'accept_task', id: 'wrong', reason: 'fake' } : { op: 'block_task', id, reason: '缺少结果文件' })
    : plan(start(inbox[0]), { op: 'wait_task', id: inbox[1].id, after: inbox[0].id }))
  const a = send('生成文件'), b = send('收到后再发送')
  await wait(() => expect(task(a).retryReview).toBe(true))
  expect(task(b).status).toBe('blocked')
  broken = false
  engine.request({ op: 'retry', id: task(a).id })
  await wait(() => expect(task(a).reason).toBe('缺少结果文件'))
  expect(task(b)).toMatchObject({ status: 'blocked', dependencyBlocked: true, reason: '缺少结果文件' })
  expect(engine.view().threads).toHaveLength(1)
  expect(() => engine.request({ op: 'retry', id: task(b).id })).toThrow('prerequisite')
})

it('rejects cycles, cross-workspace deferral and automatic attempts to change tasks', async () => {
  const { store, send } = fixture(() => plan(reply('ok')))
  const a = send('A'), b = send('B'), c = send('C', 'B')
  const items = store.state.entries.slice(0, 2)
  const defer = (id: string, after: string) => ({ op: 'wait_task' as const, id, after })
  expect(() => store.commit(s => applyActions(s, items, [defer(a, b), defer(b, a)], routes, []))).toThrow('Circular')
  expect(() => store.commit(s => applyActions(s, items, [defer(a, c)], routes, []))).toThrow('workspace')
  expect(() => store.commit(s => applyActions(s, [{ ...items[0], source: 'mail' }], [defer(a, b)], routes, []))).toThrow('Notification only')
  expect(store.state.tasks ?? []).toEqual([])
  expect(store.state.entries.every(e => e.state === 'pending')).toBe(true)
})

it('retains an open task outside the rolling chat window and rejects a foreign discussion reference', async () => {
  const { store, send, inputs, task } = fixture(({ inbox }) => plan(reply(inbox[0].text)))
  const a = send('保留我')
  store.commit(s => {
    receiveTask(s, s.entries[0]!) // Legacy open goal survives migration and rolling retention.
    for (let i = 0; i < 320; i++) {
      const entry: PulseEntry = { id: `msg${i}`, text: 'done', source: 'user', project: 'A', at: i, state: 'handled' }
      s.entries.push(entry); receiveTask(s, entry); s.tasks!.at(-1)!.status = 'completed'
    }
  })
  expect(store.state.tasks).toHaveLength(101)
  expect(() => send('wrong', 'B', a)).toThrow('Task reference')
  const b = send('请具体说明', 'A', a)
  await wait(() => expect(store.state.entries.find(e => e.id === b)?.state).toBe('handled'))
  expect(task(b)).toBeUndefined()
  expect(inputs.at(-1)?.claimed[0].discussion).toBe(a)
  expect(inputs.at(-1)?.tasks[0].id).toBe(a)
  expect(task(a).status).toBe('completed')
  expect(store.state.tasks).toHaveLength(100)
})

it('requires a user-selected completed supplement and a new acceptance decision before releasing blocked dependents', async () => {
  const runs: string[] = []
  const { engine, task, send, inputs } = fixture(input => {
    if (input.supplement) return accept(input.id)
    if (input.evidence) return JSON.stringify({ op: 'block_task', id: input.id, reason: '缺少页数' })
    const [first, second] = input.inbox
    return second ? plan(start(first), { op: 'wait_task', id: second.id, after: first.id }) : plan(reply('已确认 3 页'))
  }, async job => { runs.push(job.take()[0].text); return '草稿已保存' }, 2)
  const a = send('生成 3 页'), b = send('完成后通知')
  await wait(() => expect(task(b).status).toBe('blocked'))
  const unrelated = send('其他请求')
  await wait(() => expect(engine.view().entries.find(e => e.id === unrelated)?.state).toBe('handled'))
  expect(() => engine.request({ op: 'recheck', id: task(a).id, supplement: unrelated })).toThrow('follow-up')
  const extra = send('补充：核对过，共 3 页', 'A', task(a).id)
  await wait(() => expect(task(extra).status).toBe('completed'))
  expect([task(a).status, task(b).status]).toEqual(['blocked', 'blocked'])
  engine.request({ op: 'recheck', id: task(a).id, supplement: task(extra).id })
  await wait(() => expect(task(b).status).toBe('completed'))
  expect(inputs.find(i => i.supplement)).toMatchObject({ id: task(a).id, verifiers: [], supplement: {
    request: '补充：核对过，共 3 页', outcome: '已确认 3 页', obstacle: '缺少页数',
  } })
  expect(runs).toEqual(['生成 3 页'])
})

it('waits for all scoped deliveries, then forwards accepted context to a new follow-up worker and its reviewer', async () => {
  const gate = Promise.withResolvers<void>()
  const deliveries: string[][] = []
  const { send, task, inputs } = fixture(({ id, evidence, inbox }) => {
    if (evidence) return accept(id)
    const [first, second] = inbox
    if (!second) return plan(start(first))
    return plan(...['左侧', '右侧'].map(focus => ({ ...start(first), title: focus, focus })), { op: 'wait_task', id: second.id, after: first.id })
  }, async job => {
    deliveries.push(job.take().map(m => m.text))
    if (job.title === '右侧') await gate.promise
    return `已交付 ${job.title}`
  })
  const a = send('左侧和右侧'), b = send('整理对比')
  try {
    await wait(() => expect(task(a).links.map(l => l.state)).toEqual(['returned', 'running']))
    expect(task(b).status).toBe('waiting')
    expect(inputs.some(i => i.evidence)).toBe(false)
  } finally { gate.resolve() }
  await wait(() => expect(task(b).status).toBe('completed'))
  expect(inputs.find(i => i.id === task(a).id)?.evidence).toHaveLength(2)
  expect(deliveries[2][0]).toContain('左侧和右侧')
  expect(inputs.find(i => i.id === task(b).id)?.references?.[0].outcome).toBe('交付与请求一致')
})

it('does not settle a follow-up that the current run has not taken, and keeps a direct answer in the addressed thread', async () => {
  const gate = Promise.withResolvers<void>()
  const taken: string[] = []
  const { engine, send, task, inputs } = fixture(({ inbox, evidence, id }) => {
    if (evidence) return accept(id)
    const item = inbox[0]
    if (item.text === '进度') return plan({ op: 'answer_task', id: item.id, text: '已完成两项' })
    return plan(item.thread ? { op: 'send', thread: item.thread, ids: [item.id] } : start(item))
  }, async job => {
    const text = job.take()[0].text
    taken.push(text)
    if (text === '第一次') await gate.promise
    return '交付：' + text
  })
  const a = send('第一次'), b = randomUUID()
  try {
    await wait(() => expect(task(a).status).toBe('running'))
    engine.request({ op: 'send', id: b, text: '第二次', thread: task(a).links[0].thread })
    await wait(() => expect(task(b).status).toBe('queued'))
  } finally { gate.resolve() }
  await wait(() => expect([task(a).status, task(b).status]).toEqual(['completed', 'completed']))
  expect(taken).toEqual(['第一次', '第二次'])
  expect(inputs.find(i => i.id === task(b).id)?.evidence?.[0].result).toBe('交付：第二次')
  const thread = task(a).links[0].thread, id = randomUUID()
  engine.request({ op: 'send', id, thread, text: '进度' })
  await wait(() => expect(engine.view().entries.find(e => e.id === id)?.state).toBe('handled'))
  expect(task(id)).toBeUndefined()
  expect(engine.view().entries.find(e => e.responseTo === id)).toMatchObject({ thread, text: '已完成两项' })
})

it('blocks stopped and empty deliveries without relaunching either worker', async () => {
  const gate = Promise.withResolvers<void>()
  const runs: string[] = []
  const { send, task, engine } = fixture(({ inbox }) => plan(...inbox.map(start)), async job => {
    runs.push(job.take()[0].text); await gate.promise; return '  '
  })
  engine.request({ op: 'configure', workers: 1 })
  const a = send('无结果'), b = send('停止')
  try {
    await wait(() => expect(task(b).status).toBe('queued'))
    engine.request({ op: 'stop', id: task(b).links[0].thread })
    expect(task(b)).toMatchObject({ status: 'blocked', reason: 'Stopped by user' })
  } finally { gate.resolve() }
  await wait(() => expect(task(a)).toMatchObject({ status: 'blocked', reason: 'Worker returned no result' }))
  expect(() => engine.request({ op: 'retry', id: task(a).id })).toThrow('replaying')
  expect(runs).toEqual(['无结果'])
})

it('resumes an unstarted queue and a claimed inbox on restart but never replays an uncertain running job', async () => {
  const runs: string[] = []
  const { task, engine } = fixture(({ id, evidence }) => evidence ? accept(id) : plan(reply('已答复')), async job => {
    runs.push(job.take()[0].text); return '已返回'
  }, 1, store => store.commit(s => {
    for (const status of ['running', 'queued', 'analyzing'] as const) {
      const entry: PulseEntry = { id: status, text: status, source: 'user', at: 5, project: 'A', state: status === 'analyzing' ? 'pending' : 'handled' }
      s.entries.push(entry); receiveTask(s, entry)
      const item = taskById(s, status)!
      item.status = status
      if (status === 'analyzing') continue
      const thread = `thread-${status}`
      item.links.push({ thread, state: status })
      s.threads.push({ project: 'A', title: status, id: thread, route: routes[0], updated: 5, revision: 1, status,
        messages: [{ id: 'input', text: status, taskIds: [status] }] })
    }
  }))
  await wait(() => expect(['running', 'queued', 'analyzing'].map(id => task(id).status)).toEqual(['blocked', 'completed', 'completed']))
  expect(engine.view().threads.find(t => t.title === 'running')?.status).toBe('interrupted')
  expect(runs).toEqual(['queued'])
})

it('releases a same-batch direct prerequisite once, regardless of action order', async () => {
  const { send, inputs, task } = fixture(({ inbox: [a, b] }) => b
    ? plan({ op: 'answer_task', id: a.id, text: '核对完成' }, { op: 'wait_task', id: b.id, after: a.id })
    : plan(reply('已整理摘要')))
  const a = send('核对'), b = send('给我摘要')
  await wait(() => expect(task(b).status).toBe('completed'))
  expect(inputs.map(i => i.inbox.map(e => e.id))).toEqual([[a, b], [b]])
  expect(inputs[1].tasks[0]).toMatchObject({ id: task(a).id, outcome: '核对完成' })
})

it('flags a truncated worker result and never treats a request for details from a verifier as a new dispatch', async () => {
  const { send, inputs, task } = fixture(input => {
    if (!input.evidence) return plan(start(input.inbox[0]))
    return input.evidence.length === 1
      ? JSON.stringify({ op: 'verify_task', id: input.id, route: 1, reason: '核实完整结果' })
      : JSON.stringify({ op: 'block_task', id: input.id, reason: '缺少完整输出' })
  }, async job => { job.take(); return job.plan ? '能提供完整的输出吗？' : 'a'.repeat(6100) }, 2)
  const id = send('核实全部输出')
  await wait(() => expect(task(id).status).toBe('blocked'))
  expect(inputs).toHaveLength(3)
  expect(inputs[1].evidence?.[0]).toMatchObject({ truncated: true, result: 'a'.repeat(6000) })
  expect(inputs[2].evidence?.[1]).toMatchObject({ verifier: true })
  expect(task(id).reason).toBe('缺少完整输出')
})

it('pages closed tasks beyond the snapshot by date and id, preserving filters, restart and explicit references', async () => {
  const { engine, send, store, dir, task, inputs } = fixture(({ inbox }) => plan(reply(inbox[0]!.text)))
  const when = new Date(2026, 11, 21, 12).getTime()
  store.commit(s => {
    for (let i = 0; i < 330; i++) {
      const id = `past-${String(i).padStart(3, '0')}`
      const e: PulseEntry = { id, source: 'user', state: 'handled', at: when, project: i % 2 ? 'A' : 'B', text: `Record ${id}` }
      s.entries.push(e)
      receiveTask(s, e)
      Object.assign(taskById(s, id)!, { status: i % 2 ? 'completed' : 'dismissed', updated: when, reason: `交付 ${id}` })
    }
  })
  const current = engine.view()
  expect(current.tasks).toHaveLength(100)
  expect(current.archiveVersion).toBeTruthy()
  expect(JSON.stringify(current)).not.toContain('past-001')
  const first = store.history.tasks({ op: 'task_archive', group: 'project' }, store.state)
  expect(first.groups).toEqual([{ key: 'A', total: 115, done: 115 }, { key: 'B', total: 115, done: 0 }])
  expect(first.items).toHaveLength(40)
  expect(first.next).toEqual({ id: 'past-190', updated: when })
  const second = store.history.tasks({ op: 'task_archive', group: 'project', before: first.next }, store.state)
  expect(second.items[0]?.task.id).toBe('past-189')
  expect(new Set([...first.items, ...second.items].map(i => i.task.id)).size).toBe(80)
  const reopened = openPulseStore(dir)
  try {
    expect(reopened.history.tasks({ op: 'task_archive', group: 'time', status: 'completed', query: 'rEcoRD' }, reopened.state).groups)
      .toEqual([{ key: '2026-12-21', total: 115, done: 115 }])
    expect(reopened.history.tasks({ op: 'task_archive', group: 'time', query: '交付 past-001' }, reopened.state).items).toHaveLength(1)
  } finally { reopened.history.close() }
  expect(() => send('其他项目', 'B', 'past-001')).toThrow('Task reference')
  const follow = send('继续讨论交付内容', 'A', 'past-001')
  await wait(() => expect(store.state.entries.find(e => e.id === follow)?.state).toBe('handled'))
  expect(task(follow)).toBeUndefined()
  expect(inputs[0]?.tasks).toContainEqual(expect.objectContaining({ id: 'past-001', title: 'Record past-001', outcome: '交付 past-001' }))
  expect(JSON.stringify(inputs)).not.toContain('past-002')
  expect(store.history.find('past-001')?.task.status).toBe('completed')
})

it('retains only a live tail, reads earlier output by invocation, and separates blocks without splitting emoji', async () => {
  const gate = Promise.withResolvers<void>()
  const prefix = 'a'.repeat(8191) + '🚀' + 'b'.repeat(17000)
  const { engine, send, task, store } = fixture(({ inbox, id }) => id ? accept(id) : plan(start(inbox[0]!)), async job => {
    job.take()
    job.onProgress!({ type: 'text', text: prefix })
    job.onProgress!({ type: 'text', text: '同一段' })
    job.onProgress!({ type: 'text', text: '新的段落', paragraph: true })
    job.onProgress!({ type: 'tool-start', id: 'read', name: 'read_file' })
    job.onProgress!({ type: 'text', text: '最后一段' })
    await gate.promise
    return '交付结果'
  })
  const id = send('跟踪进度')
  try {
    await wait(() => expect(task(id).status).toBe('running'))
    const live = Object.values(engine.view().live!.threads)[0]!
    expect(live.text.length).toBeLessThanOrEqual(16384)
    expect(live.text).toMatch(/同一段\n\n新的段落\n\n最后一段$/u)
    expect(live.offset).toBe(16383)
    const run = live.run!
    expect(engine.history({ op: 'output_page', run, before: live.offset })).toMatchObject({ offset: 8191, text: expect.stringMatching(/^🚀/u) })
    expect(() => engine.history({ op: 'output_page', run, before: 17 })).toThrow('unavailable')
    expect(() => engine.history({ op: 'output_page', run: randomUUID() })).toThrow('Unknown output')
    gate.resolve()
    await wait(() => expect(task(id).status).toBe('completed'))
    expect(engine.view().entries.find(e => e.source === 'worker')?.process?.output).toBe(run)
    let page = store.history.output(run)
    let joined = page.text
    while (page.offset) { page = store.history.output(run, page.offset); joined = page.text + joined }
    expect(joined).toBe(prefix + '同一段\n\n新的段落\n\n最后一段')
    expect(JSON.stringify(engine.view())).not.toContain(prefix.slice(0, 200))
    store.commit(s => { s.entries = s.entries.filter(e => e.source !== 'worker') })
    expect(() => engine.history({ op: 'output_page', run })).toThrow('Unknown output')
  } finally { gate.resolve() }
})

it('updates one exact Worker preference without resetting router settings or other providers', async () => {
  const { engine, dir } = fixture(() => plan(reply('ok')))
  const model = 'deepseek-v4.1-flash'
  const choose = (provider: string, action: 'prefer' | 'auto' | 'exclude') => engine.request(command.parse({
    op: 'configure', preference: { worker: 'dsh', provider, model, action },
  }))
  engine.request({ op: 'configure', mode: 'efficient', harness: 'codex', model: 'gpt-5.6-luna' })
  choose('one', 'prefer'); choose('two', 'exclude'); choose('one', 'auto')
  expect(openPulseStore(dir).state.config).toEqual({ harness: 'codex', model: 'gpt-5.6-luna', mode: 'efficient',
    preferences: [{ worker: 'dsh', provider: 'two', model, action: 'exclude' }] })
  expect(choose('two', 'auto').config?.preferences).toBeUndefined()
  expect(command.safeParse({ op: 'configure', preference: { worker: 'dsh', action: 'force' } }).success).toBe(false)
})

it('lets the Router hand off a failed launch to the next untried route and carries failure history into related assignments', async () => {
  const runs: string[] = []
  const { task, send, inputs, engine } = fixture(input => {
    if (input.evidence) {
      if (input.evidence.length === 1) {
        expect(input).toMatchObject({ deliveryFailed: true, alternatives: [{ i: 1, worker: 'codex', priority: 2 }] })
        return JSON.stringify({ op: 'reroute_task', id: input.id, route: 1, reason: '首条路线启动失败' })
      }
      return accept(input.id)
    }
    return input.inbox[0]?.text === '检查交付' ? plan(start(input.inbox[0]), reply('检查中')) : plan(reply('收到'))
  }, async job => {
    runs.push(job.route.worker)
    if (job.route.worker === 'dsh') throw new Error('Model unavailable')
    expect(job.take().map(m => m.text).join(' ')).toMatch(/首条路线启动失败.*检查交付.*Model unavailable/u)
    return '交付完整'
  }, 2)
  const id = send('检查交付')
  await wait(() => expect(task(id).status).toBe('completed'))
  expect(task(id).links).toMatchObject([{ failed: true, replaced: '首条路线启动失败' }, { state: 'returned' }])
  expect(runs).toEqual(['dsh', 'codex'])
  const next = send('进度如何？')
  await wait(() => expect(engine.view().entries.find(e => e.responseTo === next)?.text).toBe('收到'))
  expect(task(next)).toBeUndefined()
  expect(inputs.find(s => s.inbox?.[0]?.id === next)).toMatchObject({ failedRoutes: [{ route: routes[0], failures: 1 }] })
})

it('offers the untried Smart leader even outside the five next choices in the active order', async () => {
  const { task, send, port, inputs } = fixture(input => input.evidence ? accept(input.id) : plan(start(input.inbox[0]!), reply('检查中')))
  const choices = [routes[0]!, ...Array.from({ length: 6 }, (_, i) => ({ ...routes[0]!, provider: `p${i}` })), routes[1]!]
  port.prepare = async () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash', routes: choices,
    hints: choices.map((route, i) => ({ ...route, i, priority: i + 1, smartPriority: choices.length - i, qualityScore: 90 - i })) })
  const id = send('检查交付')
  await wait(() => expect(task(id).status).toBe('completed'))
  expect(inputs.find(input => input.evidence)).toMatchObject({ alternatives: [
    { i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }, { i: 5 }, { i: 7, worker: 'codex', smartPriority: 1, priority: 8 },
  ] })
})

it('offers a stronger model for an inadequate result, preserving plan mode and treating the original result as evidence', async () => {
  const reviews: string[][] = []
  const { task, send, port } = fixture(() => { throw new Error('No JSON path expected') }, async job => {
    const messages = job.take()
    expect(job.plan).toBe(true)
    if (job.route.worker === 'dsh') return '只给出一半'
    expect(messages.some(m => m.text.includes('[Prior evidence]'))).toBe(true)
    return '完整结果'
  }, 2)
  port.inferTurn = async req => {
    const input = JSON.parse(req.messages[0]!.content[0]!.text)
    if (input.evidence) {
      reviews.push(req.tools.map(t => t.name))
      return input.evidence.length === 1
        ? nativeTurn(req, '', 'reroute_task', { id: input.id, route: 1, reason: '补充缺口' })
        : nativeTurn(req, '', 'accept_task', { id: input.id, reason: '完整结果' })
    }
    return req.messages.length === 1 ? nativeTurn(req, '', 'start_thread', { ids: [input.inbox[0].id], route: 0, title: '分析', plan: true }) : nativeTurn(req, '已安排')
  }
  const id = send('只读分析')
  await wait(() => expect(task(id).status).toBe('completed'))
  expect(reviews[0]).toContain('reroute_task')
  expect(reviews[1]).not.toContain('reroute_task')
  expect(task(id).links).toHaveLength(2)
})

it.each(['已消费的写入', '@dsh 检查', '只用 deepseek-v4.1-flash 检查'])('never silently replays a failed or pinned request: %s', async text => {
  const { send, task, inputs } = fixture(input => plan(start(input.inbox[0]!), reply('收到')), async job => {
    if (text === '已消费的写入') job.take()
    throw new Error('Interrupted')
  }, 2)
  const id = send(text)
  await wait(() => expect(task(id).status).toBe('blocked'))
  expect(task(id).links).toHaveLength(1)
  expect(inputs.filter(i => i.evidence)).toHaveLength(0)
})

it('splits one event into independent goals only for explicitly scoped dispatches', async () => {
  const { engine, send, inputs } = fixture(({ inbox, evidence, id }) => evidence ? accept(id) : plan(
    ...['写文案', '测试界面'].map(focus => ({ ...start(inbox[0]!), title: focus, focus, independent: true })), reply('已分别安排')))
  const event = send('写文案和测试界面')
  await wait(() => expect(engine.view().tasks?.map(t => t.status)).toEqual(['completed', 'completed']))
  const { tasks, entries } = engine.view()
  expect(tasks!.map(t => t.scope)).toEqual(['写文案', '测试界面'])
  expect(entries.find(e => e.id === event)).toMatchObject({ state: 'handled', taskIds: tasks!.map(t => t.id) })
  expect(tasks!.every(t => t.id !== event && t.inputs?.[0] === event && t.links.length === 1)).toBe(true)
  expect(inputs.filter(i => i.evidence)).toHaveLength(2)
})

it('retains a correction on the same goal when a worker returns before taking the new input', async () => {
  const gate = Promise.withResolvers<void>()
  const batches: string[][] = []
  const { engine, send, task, inputs } = fixture(({ inbox, evidence, id, tasks }) => {
    if (evidence) return accept(id)
    const event = inbox[0]!
    return plan(event.task ? { op: 'send', thread: tasks.find(t => t.id === event.task)!.threads[0], ids: [event.id], continueTask: event.task }
      : start(event), reply('已安排'))
  }, async job => {
    batches.push(job.take().map(m => m.text))
    if (batches.length === 1) { await gate.promise; return '旧结果' }
    return '含补充的交付'
  })
  const first = send('检查客户端')
  try {
    await wait(() => expect(batches).toHaveLength(1))
    const more = send('也检查移动版', 'A', task(first).id)
    await wait(() => expect(task(first).inputs).toEqual([first, more]))
    expect(task(first).status).toBe('queued')
    expect(task(more).id).toBe(task(first).id)
  } finally { gate.resolve() }
  await wait(() => expect(task(first).status).toBe('completed'))
  expect(engine.view().tasks).toHaveLength(1)
  expect(batches).toEqual([['检查客户端'], ['也检查移动版']])
  expect(inputs.filter(i => i.evidence).map(i => i.evidence![0]!.result)).toEqual(['含补充的交付'])
})

it('does not replay an already answered event after the rolling snapshot rotates', async () => {
  const { store, engine, send, inputs } = fixture(({ inbox }) => plan({ op: 'answer_task', id: inbox[0]!.id, text: '你好' }))
  const id = send('hi')
  await wait(() => expect(engine.view().entries[0]?.state).toBe('handled'))
  store.commit(s => { for (let i = 0; i < 301; i++) s.entries.push({ source: 'router', state: 'notice', at: i, id: randomUUID(), text: 'next' }) })
  expect(store.history.seen(id)).toBe(true)
  engine.request({ op: 'send', project: 'A', id, text: 'hi' })
  expect(engine.view().entries.some(e => e.id === id)).toBe(false)
  expect(inputs).toHaveLength(1)
})
