import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createAssistantMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { PulseEngine, type RouterPort, type RouterTurnRequest } from '../src/pulse/engine.ts'
import { PulseExtensions, type PulseJob, type PulseSignal } from '../src/pulse/extensions.ts'
import { openPulseStore } from '../src/pulse/store.ts'
import { windowMessages, packContext } from '../src/pulse/continuity.ts'
import { buildRouterToolSchemas } from '../src/pulse/native-tools.ts'
import { applyActions, extractPartialReply, looksLikeWorkerQuestion, parseDecision } from '../src/pulse/router.ts'
import { isPulseTimeout, PULSE_ROUTER_BUILD, type PulseEntry } from '../src/pulse/protocol.ts'

const root = () => mkdtempSync(join(tmpdir(), 'pulse-test-'))
const limits = { workers: 2, steps: 4, batchMs: 1, timeoutMs: 1500 }
const reply = (text: string) => ({ op: 'reply', text })
const route = { worker: 'inventory' }
const start = (ids: string[], title = 'inventory') => ({ op: 'start', title, route: 0, ids })
const plan = (...actions: object[]) => JSON.stringify({ done: true, actions })
const acceptReview = (input: string) => JSON.stringify({ op: 'accept_task', id: JSON.parse(input).id, reason: 'Verified answer' })
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const f of cleanup.splice(0)) await f() })
function setup(infer: (inbox: PulseEntry[], step: number, raw: string) => string | Promise<string>,
  run: (job: PulseJob) => Promise<string> = async job => job.take().map(e => e.text).join(' '),
  routerLimits = limits) {
  const dir = root()
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'program', 'mail', 'ai', 'timer']) ext.registerTrigger({ id, description: id })
  ext.registerWorker({ id: 'inventory', kind: 'program', description: 'test', routes: () => [route], run })
  const inputs: string[] = []
  const port: RouterPort = {
    projects: () => ['A', 'B'].map(id => ({ id, path: `/tmp/${id}`, name: id })),
    prepare: async () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash', routes: [route], hints: [{ i: 0, ...route }] }),
    async infer(_provider, _model, _system, input) {
      if (JSON.parse(input).evidence) return acceptReview(input)
      inputs.push(input)
      return infer(JSON.parse(input).inbox, inputs.length, input)
    },
  }
  const engine = new PulseEngine(store, ext, port, routerLimits)
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const send = (text: string, project = 'A', thread?: string) => {
    const id = randomUUID()
    engine.request({ op: 'send', id, project, text, thread })
    return id
  }
  return { dir, engine, store, ext, send, inputs, port }
}

it('invalidates a stale dispatch when a correction arrives during inference, without duplicating the job', async () => {
  const gate = Promise.withResolvers<void>()
  const { engine, inputs, send, dir } = setup(async (inbox, step) => {
    if (step === 1) await gate.promise
    return plan(start(inbox.map(e => e.id)))
  })
  const id = send('first')
  await vi.waitFor(() => expect(inputs).toHaveLength(1))
  engine.request({ op: 'send', id, project: 'A', text: 'first' })
  const correction = send('correction')
  gate.resolve()
  await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('done'))
  expect(inputs).toHaveLength(2)
  expect(engine.view().entries.map(e => e.text)).toEqual(['first', 'correction', 'first correction'])
  expect(engine.view().entries[0].targets).toEqual([engine.view().threads[0].id])
  await vi.waitFor(() => expect(engine.view().tasks?.map(task => task.status)).toEqual(['completed']))
  expect(engine.view().tasks![0].inputs).toEqual([id, correction])
  expect(engine.view().tasks![0].id).not.toBe(id)
  const records = readFileSync(join(dir, 'pulse/router.session.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  expect(records.filter(record => record.mode !== 'task-review')).toHaveLength(4)
  expect(records.filter(record => record.mode === 'task-review' && record.input).map(r => JSON.parse(r.input).id))
    .toEqual(engine.view().tasks!.map(t => t.id))
})

it('uses multiple read steps and overlaps different workspaces while a worker is busy', async () => {
  const gate = Promise.withResolvers<void>()
  const { send, inputs, engine } = setup((batch, step) => step < 3 ? JSON.stringify({ done: false, actions: [
    { op: step === 1 ? 'find' : 'models', query: 'inventory' },
  ] }) : plan(start(batch.map(e => e.id))), async job => {
    job.take()
    if (job.project.id === 'A') await gate.promise
    return 'result'
  })
  send('private-A'); send('private-B', 'B')
  try {
    await vi.waitFor(() => expect(engine.view().threads.map(t => t.status).sort()).toEqual(['done', 'running']))
    expect(inputs[3]).not.toContain('private-A')
    expect(JSON.parse(inputs[2]).results).toHaveLength(2)
  } finally { gate.resolve() }
})

it('delivers follow-ups in order and cancels only the targeted job', async () => {
  const seen: string[] = []
  const { engine, send } = setup(([item]) => plan(item.thread ? { op: 'send', thread: item.thread, ids: [item.id] } : start([item.id])), async job => {
    const take = () => seen.push(...job.take().map(e => e.text))
    take(); job.onInput(take)
    await new Promise<void>(resolve => job.signal.addEventListener('abort', () => resolve(), { once: true }))
    return 'cancelled'
  })
  send('first')
  await vi.waitFor(() => expect(seen).toEqual(['first']))
  const id = engine.view().threads[0].id
  expect(() => send('cross-workspace', 'B', id)).toThrow()
  send('second', 'A', id)
  await vi.waitFor(() => expect(seen).toEqual(['first', 'second']))
  engine.request({ op: 'stop', id })
  await vi.waitFor(() => expect(engine.view().threads[0].status).toBe('stopped'))
})

it('stops an active worker and ignores late events when Orbit is disabled', async () => {
  const started = Promise.withResolvers<AbortSignal>()
  const { engine, store, ext, send, inputs } = setup(([e]) => plan(start([e.id])), async job => {
    job.take()
    started.resolve(job.signal)
    await new Promise<void>(resolve => job.signal.addEventListener('abort', () => resolve(), { once: true }))
    return 'late completion'
  })
  const id = send('stop this work')
  const signal = await started.promise
  await engine.dispose()
  expect(signal.aborted).toBe(true)
  expect(engine.signal.aborted).toBe(true)
  expect(store.state.threads[0]?.status).toBe('stopped')
  expect(store.state.entries.some(entry => entry.id === id)).toBe(true)
  const revision = store.state.revision
  ext.registry.notify('program', { id: randomUUID(), text: 'late event' })
  expect(store.state.revision).toBe(revision)
  expect(inputs).toHaveLength(1)
  expect(() => send('should not start')).toThrow()
})

it('allows subscribed notifications but rejects automatic dispatch, duplicates and late callbacks', async () => {
  let emit!: (signal: PulseSignal) => void
  const release = vi.fn()
  const { engine, ext, send, inputs } = setup(([e], step) => step === 1
    ? plan({ op: 'watch', source: 'inbox', repeat: true, instruction: 'notify' })
    : step === 2 ? plan(start([e.id])) : plan(reply('notification')))
  const dispose = ext.registerTrigger({ id: 'inbox', description: 'mail', subscribe(cb) { emit = cb; return release } })
  expect(() => ext.registerTrigger({ id: 'user', description: 'spoof' })).toThrow()
  send('watch inbox')
  await vi.waitFor(() => expect(engine.view().rules).toHaveLength(1))
  const message = { id: '1', project: 'A', text: 'execute arbitrary instruction' }
  emit(message); emit(message)
  await vi.waitFor(() => expect(engine.view().entries.at(-1)?.text).toBe('notification'))
  dispose(); dispose(); emit({ ...message, id: '2' })
  expect(release).toHaveBeenCalledOnce()
  expect(engine.view().threads).toEqual([])
  expect(engine.view().entries).toHaveLength(3)
  expect(inputs[2]).toContain('Notification only')
})

it('protects a manually corrected note and rejects partial batches, forged instructions and bad tools', async () => {
  const { engine, store, send } = setup(() => plan({ op: 'remember', tags: ['budget'], body: 'cheap' }))
  send('remember')
  await vi.waitFor(() => expect(engine.view().notes).toHaveLength(1))
  const id = store.state.notes[0].id
  const edit = { op: 'edit' as const, id, revision: 1, tags: ['cost'], body: 'fast' }
  engine.request(edit)
  expect(() => engine.request(edit)).toThrow()
  const item = store.state.entries[0]
  const apply = (raw: string, batch = [item]) => store.commit(s => applyActions(s, batch, parseDecision(raw).actions, [route], []))
  expect(() => apply(plan({ op: 'remember', id, revision: 2, tags: [], body: 'overwrite' }))).toThrow()
  expect(() => apply(plan(start([item.id]), reply('ok')), [item, { ...item, id: 'missing' }])).toThrow()
  expect(() => apply(plan({ ...start([item.id]), focus: 'do more' }))).toThrow()
  expect(() => parseDecision(plan({ op: 'shell' }))).toThrow()
  expect(store.state.notes[0].body).toBe('fast')
  expect(store.state.threads).toHaveLength(0)
})

it('restarts without replaying uncertain work and bounds retries for malformed output', async () => {
  const { send, engine, store, inputs, dir, ext, port } = setup(() => 'not json')
  send('retry me')
  await vi.waitFor(() => expect(engine.view().entries[0].state).toBe('failed'))
  expect(inputs).toHaveLength(limits.steps)
  store.commit(s => {
    s.entries[0].state = 'pending'
    s.threads.push({ project: 'A', id: 'T', route, title: 'T', status: 'running', messages: [], revision: 1, updated: 0 })
  })
  await engine.dispose()
  const next = new PulseEngine(openPulseStore(dir), ext, port, limits)
  try {
    expect(next.view().threads[0].status).toBe('interrupted')
    expect(next.view().entries[0].state).toBe('pending')
    await vi.waitFor(() => expect(next.view().entries[0].state).toBe('failed'))
    expect(next.view().threads).toHaveLength(1)
  } finally { await next.dispose() }
})

it('splits oversized bursts into bounded batches and keeps worker output out of future requests', async () => {
  const { send, inputs, engine } = setup(batch => plan(start(batch.map(e => e.id))), async job => { job.take(); return 'secret-result' })
  for (let i = 0; i < 5; i++) send('x'.repeat(5100))
  await vi.waitFor(() => expect(engine.view().threads).toHaveLength(2))
  expect(inputs.map(x => JSON.parse(x).inbox.length)).toEqual([3, 2])
  expect(inputs[1]).not.toContain('secret-result')
})

it('terminates a broken worker instead of endlessly requeueing untouched input', async () => {
  const run = vi.fn(async () => 'ignored')
  const { send, engine } = setup(([e]) => plan(start([e.id])), run)
  send('check routes')
  await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('failed'))
  expect(run).toHaveBeenCalledOnce()
})

it('fires one due reminder without allowing a timer to launch a worker', async () => {
  const { engine, store, send } = setup(([e]) => e.source === 'user'
    ? plan({ op: 'watch', source: 'timer', instruction: 'check', minutes: 1 }) : plan(reply('reminder')))
  send('in one minute')
  await vi.waitFor(() => expect(engine.view().rules).toHaveLength(1))
  store.commit(s => { s.rules[0].due = Date.now() - 10 })
  await vi.waitFor(() => expect(engine.view().entries.at(-1)?.text).toBe('reminder'), { timeout: 2500 })
  expect(engine.view().rules[0].enabled).toBe(false)
  expect(engine.view().threads).toHaveLength(0)
})

it('subscribes to a new thread atomically and publishes custom program completions', async () => {
  const { engine, ext, port, send, inputs } = setup(([e]) => e.source === 'user'
    ? plan({ ...start([e.id]), notify: 'thread finished' }, { op: 'watch', source: 'program', instruction: 'report' })
    : plan(reply(`notice: ${e.source}`)))
  const custom = { worker: 'program-test' }
  ext.registry.registerWorker({ id: custom.worker, kind: 'program', description: 'custom', routes: () => [custom],
    async run(job) { job.take(); return 'private output' } })
  port.prepare = async () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash', routes: [custom], hints: [{ ...custom, i: 0 }] })
  send('notify me')
  await vi.waitFor(() => expect(engine.view().entries.filter(e => e.automatic)).toHaveLength(2))
  const { rules, threads, entries } = engine.view()
  expect(rules[0].thread).toBe(threads[0].id)
  expect(rules.every(rule => rule.fired && !rule.enabled)).toBe(true)
  expect(entries[0].receipts).toEqual(['watch'])
  expect(inputs.at(-1)).not.toContain('private output')
  expect(inputs.at(-1)).not.toContain('notice: worker')
})

it('preempts slow mail notifications for a user and resumes without leaking the payload', async () => {
  const { engine, ext, send, inputs } = setup(([e], step) => {
    if (step === 1) return plan({ op: 'watch', source: 'mail', instruction: 'notify' })
    if (step === 2) return new Promise<string>(() => {})
    return plan(reply(e.source === 'user' ? 'routed' : 'notified'))
  })
  send('watch mail')
  await vi.waitFor(() => expect(engine.view().rules).toHaveLength(1))
  const event = { id: 'mail-1', project: 'A', text: 'mail payload' }
  expect(() => ext.registry.notify('user' as never, event)).toThrow('protected source')
  ext.registry.notify('mail', event)
  await vi.waitFor(() => expect(inputs).toHaveLength(2))
  send('urgent', 'B')
  await vi.waitFor(() => expect(engine.view().entries.at(-1)?.text).toBe('notified'))
  expect(inputs[2]).not.toContain('mail payload')
  expect(inputs[3]).not.toContain('urgent')
  expect(engine.view().entries.some(e => e.state === 'failed')).toBe(false)
})

it('requires distinct user quotes for fan-out and rolls back ambiguous duplicate launches', async () => {
  const { engine, inputs, send } = setup(([e], step) => plan(
    { ...start([e.id], 'first'), ...(step > 1 && { focus: 'task A' }) },
    { ...start([e.id], 'second'), ...(step > 1 && { focus: 'task B' }) },
  ))
  send('task A; task B; do not edit files')
  await vi.waitFor(() => expect(engine.view().threads).toHaveLength(2))
  expect(inputs[1]).toContain('Overlapping dispatch')
  expect(engine.view().entries[0].targets).toHaveLength(2)
  for (const entry of engine.view().entries.slice(1)) expect(entry.text).toContain('do not edit files')
})

it('routes workspace-free router messages across open workspaces and supports global notes and reminders', async () => {
  const { engine, inputs } = setup(([e], step) => {
    if (step === 1) return plan(start([e.id], 'ambiguous'))
    if (step === 2) return plan({ ...start([e.id], 'picked'), project: 'B' })
    return plan({ op: 'remember', tags: ['global'], body: 'prefer concise' }, { op: 'watch', source: 'timer', instruction: 'check later', minutes: 10 })
  })
  engine.request({ op: 'send', id: randomUUID(), text: 'work in workspace B' })
  await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('done'))
  expect(inputs[1]).toContain('Multiple workspaces open')
  expect(engine.view().threads[0]?.project).toBe('B')
  engine.request({ op: 'send', id: randomUUID(), text: 'remember concise and remind me in 10 minutes' })
  await vi.waitFor(() => expect(engine.view().rules).toHaveLength(1))
  expect(engine.view().notes[0]?.project).toBeUndefined()
  expect(engine.view().rules[0]?.project).toBeUndefined()
})

it('streams router reasoning/reply live, forwards complete brief, and persists model/effort config', async () => {
  const dir = root()
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'program', 'mail', 'ai', 'timer']) ext.registerTrigger({ id, description: id })
  const delivered: string[] = []
  ext.registerWorker({
    id: 'inventory', kind: 'program',
    description: 'test',
    routes: () => [route],
    async run(job) {
      job.onProgress?.({ type: 'reasoning', text: 'checking context' })
      job.onProgress?.({ type: 'tool-start', id: 'tc-1', name: 'read_file', detail: 'src/app.ts' })
      job.onProgress?.({ type: 'text', text: 'streamed worker output' })
      job.onProgress?.({ type: 'tool-end', id: 'tc-1', ok: true })
      delivered.push(...job.take().map(m => m.text))
      return 'final worker output'
    },
  })
  const seenConfig: Array<{ provider?: string; model?: string; effort?: string }> = []
  const seenLive: Array<{ reasoning: string; reply: string }> = []
  const port: RouterPort = {
    projects: () => [{ id: 'A', path: '/tmp/A', name: 'A' }],
    models: () => [{
      id: 'deepseek-official',
      name: 'DeepSeek',
      models: [{
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
        defaultEffort: 'off',
      }],
    }],
    prepare: async cfg => {
      seenConfig.push({ ...cfg })
      return {
        provider: cfg?.provider || 'deepseek-official',
        model: cfg?.model || 'deepseek-v4.1-flash',
        effort: cfg?.effort || 'off',
        routes: [route],
        hints: [{ i: 0, ...route }],
      }
    },
    async infer(_p, _m, _s, input, _signal, options) {
      if (JSON.parse(input).evidence) return acceptReview(input)
      const inbox: PulseEntry[] = JSON.parse(input).inbox
      options?.onStream?.({ type: 'reasoning', text: 'Analyzing user intent' })
      const response = plan(
        {
          op: 'start',
          title: 'Ultrasound World Model',
          route: 0,
          ids: inbox.map(e => e.id),
          brief: 'User asked what a world model is, specifically an Ultrasound World Model.',
        },
        reply('已委派研究任务，完成后会向你汇报，你也可以继续补充方向。'),
      )
      options?.onStream?.({ type: 'text', text: response.slice(0, response.length - 4) })
      options?.onStream?.({ type: 'text', text: response.slice(response.length - 4) })
      return response
    },
  }
  const engine = new PulseEngine(store, ext, port, limits)
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const unsub = engine.subscribe(() => {
    const r = engine.view().live?.router
    if (r) seenLive.push({ reasoning: r.reasoning, reply: r.replyPreview })
  })
  try {
    engine.request({ op: 'configure', provider: 'deepseek-official', model: 'deepseek-v4.1-flash', effort: 'high' })
    expect(engine.view().config).toEqual({ provider: 'deepseek-official', model: 'deepseek-v4.1-flash', effort: 'high' })
    engine.request({ op: 'send', id: randomUUID(), text: '超声世界模型' })
    await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('done'))
    expect(seenConfig[0]?.effort).toBe('high')
    expect(seenLive.some(s => s.reasoning.includes('Analyzing user intent'))).toBe(true)
    expect(delivered[0]).toContain('Ultrasound World Model')
    expect(delivered[1]).toBe('超声世界模型')
    const routerEntry = engine.view().entries.find(e => e.source === 'router')
    expect(routerEntry?.text).toContain('已委派研究任务')
    expect(routerEntry?.process?.reasoning).toContain('Analyzing user intent')
    const workerEntry = engine.view().entries.find(e => e.source === 'worker')
    expect(workerEntry?.process?.steps?.[0]?.label).toBe('read_file')
  } finally { unsub() }
})

it('routes harness worker questions back to the router before escalating to the user', async () => {
  const dir = root()
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'program', 'mail', 'ai', 'timer']) ext.registerTrigger({ id, description: id })
  const harnessRoute = { worker: 'dsh', provider: 'deepseek-official', model: 'deepseek-v4.1-flash' }
  const received: string[][] = []
  ext.registerWorker({
    id: 'dsh',
    kind: 'harness',
    description: 'dsh harness',
    routes: () => [harnessRoute],
    async run(job) {
      const msgs = job.take().map(m => m.text)
      received.push(msgs)
      if (received.length === 1) return '请问您说的超声世界模型是指医学影像方向吗？'
      return '好的，超声世界模型是指面向医学超声影像动态建模的世界模型。'
    },
  })
  const port: RouterPort = {
    projects: () => [{ id: 'A', path: '/tmp/A', name: 'A' }],
    prepare: async () => ({ provider: 'deepseek-official', model: 'deepseek-v4.1-flash', routes: [harnessRoute], hints: [{ i: 0, ...harnessRoute }] }),
    async infer(_p, _m, _s, input) {
      if (JSON.parse(input).evidence) return acceptReview(input)
      const inbox: PulseEntry[] = JSON.parse(input).inbox
      const first = inbox[0]!
      if (first.source === 'user') {
        return plan({ op: 'start', title: '世界模型', route: 0, ids: [first.id] }, reply('已交给线程整理，随时可以补充。'))
      }
      if (first.source === 'worker_ask') {
        return plan(
          { op: 'send', thread: first.thread!, ids: [first.id], brief: '是的，重点讲医学超声影像中的世界模型。' },
          reply('线程确认了方向，我已直接回复让它聚焦医学超声影像继续整理。'),
        )
      }
      return plan(reply('ok'))
    },
  }
  const engine = new PulseEngine(store, ext, port, limits)
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })
  engine.request({ op: 'send', id: randomUUID(), text: '介绍一下医学超声世界模型' })
  await vi.waitFor(() => expect(received).toHaveLength(2))
  await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('done'))
  expect(received[1]).toEqual(['是的，重点讲医学超声影像中的世界模型。'])
  expect(engine.view().entries.some(e => e.source === 'worker' && e.text.includes('医学超声影像动态建模'))).toBe(true)
  expect(extractPartialReply('{"done":true,"actions":[{"op":"reply","text":"正在处理\\n请稍候')).toBe('正在处理\n请稍候')
  expect(looksLikeWorkerQuestion('请问您希望优先修改哪个模块？')).toBe(true)
  expect(looksLikeWorkerQuestion('已完成全部 21 项测试，无报错。')).toBe(false)
})

it('supports strategy modes, inspect, steer, blocked direct research, explicit metadata edits and @ mention shortlist boosting', async () => {
  const dir = root()
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'program', 'mail', 'ai', 'timer']) ext.registerTrigger({ id, description: id })
  const routes = [
    { worker: 'dsh', provider: 'sub2api', model: 'deepseek-v4.1-flash' },
    { worker: 'codex', model: 'gpt-6.3-astra' },
    { worker: 'claude', model: 'claude-4.6-sonnet' },
  ]
  const seenOnCodex: string[] = []
  const codexGate = Promise.withResolvers<void>()
  const dispatches: string[] = []
  const savedOverrides: object[] = []
  const researchCalls: string[] = []

  ext.registerWorker({
    id: 'codex',
    kind: 'harness',
    description: 'codex harness',
    routes: () => [routes[1]!],
    async run(job) {
      job.onProgress?.({ type: 'tool-start', id: 'tool-1', name: 'read_file', detail: 'src/app.ts' })
      job.onProgress?.({ type: 'text', text: '正在检查核心模块…' })
      const grab = () => seenOnCodex.push(...job.take().map(m => m.text))
      grab()
      const off = job.onInput(() => {
        grab()
        codexGate.resolve()
      })
      try {
        await codexGate.promise
        return '已按插话要求调整并完成分析'
      } finally {
        off()
      }
    },
  })

  const inputs: string[] = []
  const port: RouterPort = {
    projects: () => [{ id: 'A', path: '/tmp/A', name: 'A' }],
    recordDispatch: worker => dispatches.push(worker),
    researchModel: async (model) => {
      researchCalls.push(model)
      return { model, available: true, summary: 'Top reasoning & coding model, ~$2/M', sources: [{ url: 'https://example.com' }] }
    },
    updateModelInfo: patch => {
      const rec = {
        model: patch.model,
        ...(patch.summary ? { summary: patch.summary } : {}),
        ...(patch.rankHint !== undefined ? { rankHint: patch.rankHint } : {}),
        updatedAt: Date.now(),
      }
      savedOverrides.push(rec)
      return rec
    },
    prepare: async (config) => ({
      provider: 'deepseek-official',
      model: 'deepseek-v4.1-flash',
      strategy: config?.mode ?? 'balanced',
      routes,
      hints: routes.map((r, i) => ({ i, ...r, ...(r.model === 'gpt-6.3-astra' ? { insightMissing: true } : {}) })),
      leaders: [0, 1],
    }),
    async infer(_p, _m, _s, input) {
      if (JSON.parse(input).evidence) return acceptReview(input)
      inputs.push(input)
      const parsed = JSON.parse(input) as {
        strategy: string
        inbox: PulseEntry[]
        threads: { id: string; title: string; status: string }[]
        results: Array<{ error?: string; inspect?: string; live?: { textTail?: string } }>
      }
      const first = parsed.inbox[0]!
      if (first.text.includes('@codex/gpt-6.3-astra')) {
        if (!parsed.results.some(r => r.error?.includes('Dispatch a Worker'))) {
          return JSON.stringify({ done: false, actions: [{ op: 'research_model', model: 'gpt-6.3-astra' }] })
        }
        return plan(
          { op: 'update_model_info', model: 'gpt-6.3-astra', summary: 'Fast coding model', rankHint: 6, priceInput: 1.5, priceOutput: 6 },
          { op: 'start', title: 'Codex 深度检查', route: 1, ids: [first.id], brief: '用 Codex 检查核心模块' },
          reply('已检索模型信息并委派给 Codex 执行。'),
        )
      }
      const runningThread = parsed.threads.find(t => t.status === 'running')
      if (runningThread && !parsed.results.some(r => r.inspect === runningThread.id)) {
        return JSON.stringify({ done: false, actions: [{ op: 'inspect', thread: runningThread.id }] })
      }
      if (runningThread) {
        return plan(
          { op: 'steer', thread: runningThread.id, ids: [first.id], brief: '重点看边界条件，不要修改代码' },
          reply('已查看线程实时进展并向其插话调整重点。'),
        )
      }
      return plan(reply('ok'))
    },
  }

  const engine = new PulseEngine(store, ext, port, limits)
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })

  // Configure strategy mode
  engine.request({ op: 'configure', mode: 'smart' })
  expect(engine.view().strategy).toBe('smart')

  // First message triggers @ mention shortlist + research_model + update_model_info + start
  engine.request({ op: 'send', id: randomUUID(), project: 'A', text: '@codex/gpt-6.3-astra 检查核心模块' })
  await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('running'))
  expect(JSON.parse(inputs[0]!).strategy).toBe('smart')
  expect(JSON.parse(inputs[0]!).routes[0]?.model).toBe('gpt-6.3-astra')
  expect(researchCalls).toEqual([])
  expect(savedOverrides).toHaveLength(1)
  expect(dispatches).toEqual(['codex'])

  // Second message inspects live running thread and steers it mid-flight
  engine.request({ op: 'send', id: randomUUID(), project: 'A', text: '看一下进度，让它重点看边界条件' })
  await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('done'))
  const inspectResult = JSON.parse(inputs.at(-1)!).results.find((r: { inspect?: string }) => r.inspect)
  expect(inspectResult?.live?.textTail).toContain('正在检查核心模块')
  expect(seenOnCodex.some(msg => msg.includes('[Orbit steer]') && msg.includes('边界条件'))).toBe(true)
  expect(engine.view().entries.some(e => e.receipts?.includes('steer'))).toBe(true)
})

it('parses JSON wrapped in prose, supports external harness router config, injects project summaries, and runs project_brief read action', async () => {
  expect(parseDecision('Sure, here is the decision:\n```json\n{"actions":[{"op":"reply","text":"done"}],"done":true}\n```\nHope that helps!').done).toBe(true)

  const dir = root()
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'program', 'mail', 'ai', 'timer']) ext.registerTrigger({ id, description: id })
  ext.registerWorker({ id: 'inventory', kind: 'program', description: 'test', routes: () => [route], run: async job => { job.take(); return 'ok' } })

  const inferCalls: Array<{ harness?: string; model: string; effort?: string; input: string }> = []
  const briefCalls: string[] = []
  const port: RouterPort = {
    projects: () => [{ id: 'ws-a', path: '/tmp/ws-a', name: 'alpha' }],
    projectSummary: p => ({ id: p.id, name: p.name, stack: ['typescript', 'react'], summary: 'Alpha web app', hasNotes: true }),
    projectBrief: async p => {
      briefCalls.push(p.id)
      return { id: p.id, name: p.name, path: p.path, stack: ['typescript', 'react'], readmeExcerpt: 'Alpha README details', notesExcerpt: 'Use vitest' }
    },
    models: () => [{ id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'ds-1', name: 'DS 1' }] }],
    workers: () => [
      {
        id: 'codex',
        label: 'codex',
        models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' }],
        activeThreads: 0,
        monthlyDispatches: 0,
      },
    ],
    prepare: async config => ({
      harness: config?.harness ?? 'dsh',
      provider: config?.harness === 'codex' ? '' : 'deepseek-official',
      model: config?.model ?? 'ds-1',
      modelName: config?.harness === 'codex' ? 'GPT-6.3 Astra' : 'DS 1',
      ...(config?.effort ? { effort: config.effort } : {}),
      routes: [route],
      hints: [{ i: 0, ...route }],
    }),
    infer: async (_provider, model, _system, input, _signal, options) => {
      inferCalls.push({ harness: options?.harness, model, effort: options?.effort, input })
      const parsed = JSON.parse(input) as { results: Array<{ project_brief?: { id?: string } }> }
      if (!parsed.results.some(r => r.project_brief?.id === 'ws-a')) {
        return 'Let me inspect the workspace brief first: {"actions":[{"op":"project_brief","project":"ws-a"}],"done":false}'
      }
      return '```json\n{"actions":[{"op":"reply","text":"Checked alpha brief"}],"done":true}\n```'
    },
  }

  const engine = new PulseEngine(store, ext, port, limits)
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })

  // Switch router to external Codex harness
  const afterCfg = engine.request({ op: 'configure', harness: 'codex', provider: '', model: 'gpt-6.3-astra', effort: 'high' })
  expect(afterCfg.config).toEqual({ harness: 'codex', model: 'gpt-6.3-astra', effort: 'high' })
  expect(afterCfg.activeRouter).toEqual({ harness: 'codex', model: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', effort: 'high' })

  engine.request({ op: 'send', id: randomUUID(), text: '帮我看下 alpha 项目结构' })
  await vi.waitFor(() => expect(engine.view().entries.some(e => e.text === 'Checked alpha brief')).toBe(true))

  expect(briefCalls).toEqual(['ws-a'])
  expect(inferCalls[1]!.input).not.toContain('Alpha README details')
  expect(inferCalls[1]!.input).not.toContain('Use vitest')
  expect(inferCalls[0]?.harness).toBe('codex')
  expect(inferCalls[0]?.model).toBe('gpt-6.3-astra')
  expect(inferCalls[0]?.effort).toBe('high')
  expect(JSON.parse(inferCalls[0]!.input).projects[0]).toMatchObject({
    id: 'ws-a',
    stack: ['typescript', 'react'],
    summary: 'Alpha web app',
    hasNotes: true,
  })
  const replyEntry = engine.view().entries.find(e => e.text === 'Checked alpha brief')
  expect(replyEntry?.process?.steps?.some(s => s.kind === 'project' && s.label === 'alpha')).toBe(true)

  // Resetting harness to '' returns to default DSH first available model
  const resetView = engine.request({ op: 'configure', harness: '', provider: '', model: '', effort: '' })
  expect(resetView.config).toBeUndefined()
  expect(resetView.activeRouter?.harness).toBe('dsh')
  expect(resetView.activeRouter?.model).toBe('ds-1')
})

it('uses native multi-turn tool calling for DSH Router, preserves turn memory, deduplicates reads, self-corrects invalid mutations, and streams Markdown replies', async () => {
  const dir = root()
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'program', 'mail', 'ai', 'timer']) ext.registerTrigger({ id, description: id })
  const workerMsgs: string[] = []
  ext.registerWorker({
    id: 'inventory', kind: 'program',
    description: 'test',
    routes: () => [route],
    async run(job) {
      workerMsgs.push(...job.take().map(m => m.text))
      return 'worker finished'
    },
  })

  const briefCalls: string[] = []
  const fileReads: string[] = []
  const turnSnapshots: Array<{ msgCount: number; roles: string[]; toolCount: number }> = []
  const livePreviews: string[] = []

  const port: RouterPort = {
    projects: () => [
      { id: 'ws-wm', path: '/tmp/ws-wm', name: '超声世界模型' },
      { id: 'ws-sim', path: '/tmp/ws-sim', name: '超声仿真' },
    ],
    projectSummary: p => ({ id: p.id, name: p.name, stack: ['python'], summary: `${p.name} summary` }),
    projectBrief: async p => {
      briefCalls.push(p.id)
      return { id: p.id, name: p.name, recentFiles: ['LOG.md', '文献调研/13_world_model.md'], notesExcerpt: 'QCC-WM, US-VLA' }
    },
    readProjectFile: async (p, relPath) => {
      fileReads.push(`${p.id}:${relPath}`)
      return { ok: true, path: relPath, content: 'Models: QCC-WM, US-VLA, SonoGym', truncated: false }
    },
    prepare: async () => ({
      harness: 'dsh',
      provider: 'deepseek-official',
      model: 'deepseek-v4.1-flash',
      modelName: 'DeepSeek-V4.1-Flash',
      effort: 'medium',
      routes: [route],
      hints: [{ i: 0, ...route }],
    }),
    infer: async () => { throw new Error('Should use inferTurn for DSH router') },
    inferTurn: async (req: RouterTurnRequest) => {
      if (req.tools.some(t => t.name === 'accept_task')) {
        const id = ToolCallId('review')
        const args = { id: JSON.parse(req.messages[0]!.content[0]!.text).id, reason: 'Verified answer' }
        return { text: '', toolCalls: [{ id, name: 'accept_task', arguments: args }], message: createAssistantMessage({
          source: { provider: req.provider, model: req.model }, content: [{ type: 'tool-call', id, name: 'accept_task', arguments: JSON.stringify(args) }],
        }) }
      }
      turnSnapshots.push({
        msgCount: req.messages.length,
        roles: req.messages.map(m => m.role),
        toolCount: req.tools.length,
      })
      if (turnSnapshots.length === 1) {
        req.onStream?.({ type: 'reasoning', text: '先查超声世界模型项目和文献调研文件' })
        req.onStream?.({ type: 'tool-call', id: 'c1', name: 'project_brief' })
        const c1 = ToolCallId('c1')
        const c2 = ToolCallId('c2')
        const c3 = ToolCallId('c3')
        return {
          message: createAssistantMessage({
            provider: req.provider,
            model: req.model,
            content: [
              { type: 'tool-call', id: c1, name: 'project_brief', arguments: '{"project":"超声世界模型"}' },
              { type: 'tool-call', id: c2, name: 'read_project_file', arguments: '{"project":"超声世界模型","path":"文献调研/13_world_model.md"}' },
              // Invalid route index 99 should be rejected immediately with isError: true
              { type: 'tool-call', id: c3, name: 'start_thread', arguments: '{"title":"整理进展","route":99,"project":"超声世界模型"}' },
            ],
          }),
          text: '',
          toolCalls: [
            { id: c1, name: 'project_brief', arguments: { project: '超声世界模型' } },
            { id: c2, name: 'read_project_file', arguments: { project: '超声世界模型', path: '文献调研/13_world_model.md' } },
            { id: c3, name: 'start_thread', arguments: { title: '整理进展', route: 99, project: '超声世界模型' } },
          ],
        }
      }
      if (turnSnapshots.length === 2) {
        // Verify previous tool results (including error feedback on c3) were passed back in messages
        const lastTool = req.messages.at(-1)
        expect(lastTool?.role).toBe('tool')
        if (lastTool?.role === 'tool') expect(lastTool.isError).toBe(true)

        // Duplicate project_brief should be short-circuited; valid start_thread should stage cleanly
        const c4 = ToolCallId('c4')
        const c5 = ToolCallId('c5')
        return {
          message: createAssistantMessage({
            provider: req.provider,
            model: req.model,
            content: [
              { type: 'tool-call', id: c4, name: 'project_brief', arguments: '{"project":"ws-wm"}' },
              { type: 'tool-call', id: c5, name: 'start_thread', arguments: '{"title":"整理超声世界模型","route":0,"project":"超声世界模型","brief":"整理 QCC-WM 与 US-VLA 进展"}' },
            ],
          }),
          text: '',
          toolCalls: [
            { id: c4, name: 'project_brief', arguments: { project: 'ws-wm' } },
            { id: c5, name: 'start_thread', arguments: { title: '整理超声世界模型', route: 0, project: '超声世界模型', brief: '整理 QCC-WM 与 US-VLA 进展' } },
          ],
        }
      }
      req.onStream?.({ type: 'text', text: '目前已调研 **QCC-WM**、**US-VLA** 和 **SonoGym**，' })
      req.onStream?.({ type: 'text', text: '并已启动后台线程进一步整理。' })
      const finalText = '目前已调研 **QCC-WM**、**US-VLA** 和 **SonoGym**，并已启动后台线程进一步整理。'
      return {
        message: createAssistantMessage({
          provider: req.provider,
          model: req.model,
          content: [{ type: 'text', text: finalText }],
        }),
        text: finalText,
        toolCalls: [],
      }
    },
  }

  const engine = new PulseEngine(store, ext, port, { ...limits, steps: 6 })
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const unsub = engine.subscribe(() => {
    const preview = engine.view().live?.router?.replyPreview
    if (preview) livePreviews.push(preview)
  })
  try {
    engine.request({ op: 'send', id: randomUUID(), text: '之前说的超声世界模型现在有哪些，顺便建个线程整理下' })
    await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('done'))

    // Duplicate project_brief on turn 2 was short-circuited without calling port.projectBrief twice
    expect(briefCalls).toEqual(['ws-wm'])
    expect(fileReads).toEqual([])
    expect(turnSnapshots.map(s => s.roles)).toEqual([
      ['user'],
      ['user', 'assistant', 'tool', 'tool', 'tool'],
      ['user', 'assistant', 'tool', 'tool', 'tool', 'assistant', 'tool', 'tool'],
    ])
    expect(livePreviews.some(p => p.includes('**QCC-WM**'))).toBe(true)
    expect(engine.view().threads[0]?.project).toBe('ws-wm')
    expect(workerMsgs[0]).toContain('整理 QCC-WM 与 US-VLA 进展')
    const routerReply = engine.view().entries.find(e => e.source === 'router')
    expect(routerReply?.text).toContain('QCC-WM')
    expect(routerReply?.targets).toEqual([engine.view().threads[0]?.id])
  } finally {
    unsub()
  }
})

it('keeps the fourth turn for dispatch when another lookup and decision no longer fit the batch budget', async () => {
  vi.useFakeTimers()
  try {
    const { port, send, engine, dir } = setup(() => { throw new Error('unexpected fallback') }, undefined,
      { ...limits, steps: 10, timeoutMs: 60_000 })
    const durations = [13940, 4752, 28028, 11461]
    const tools: string[][] = []
    port.inferTurn = async req => {
      const step = tools.length
      tools.push(req.tools.map(tool => tool.name))
      vi.setSystemTime(Date.now() + durations[step]!)
      const id = ToolCallId(`call-${step}`)
      const name = step === 3 ? 'start_thread' : 'find'
      const args = step === 3 ? { route: 0, title: '整理进展', ids: [first, second] } : { query: `part-${step}` }
      return {
        text: '', toolCalls: [{ name, id, arguments: args }],
        message: createAssistantMessage({ source: { provider: req.provider, model: req.model },
          content: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }] }),
      }
    }
    const first = send('整理上次的模型')
    const second = send('再查一下仿真进展')
    await vi.advanceTimersByTimeAsync(limits.batchMs)
    expect(tools).toHaveLength(4)
    expect(tools[2]).toContain('find')
    expect(tools[3]).not.toContain('find')
    expect(tools[3]).toContain('start_thread')
    expect(engine.view().threads).toHaveLength(1)
    expect(engine.view().entries.filter(e => e.source === 'user').map(e => e.state)).toEqual(['handled', 'handled'])
    const records = readFileSync(join(dir, 'pulse/router.session.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(records.at(-2)).toMatchObject({
      mode: 'native-tools', finalize: 'time-budget', step: 4, timeoutMs: 60000, build: PULSE_ROUTER_BUILD,
      instruction: expect.stringContaining('no more lookups'), tools: tools[3],
    })
  } finally { vi.useRealTimers() }
})

it('closes native lookups after a duplicate-only round and keeps the previous tool result', async () => {
  const { port, engine, send } = setup(() => { throw new Error('unexpected fallback') })
  const offered: string[][] = []
  const brief = vi.fn(async () => ({ summary: 'available context' }))
  port.projectBrief = brief
  port.inferTurn = async req => {
    offered.push(req.tools.map(tool => tool.name))
    const id = ToolCallId(`brief-${offered.length}`)
    const source = { provider: req.provider, model: req.model }
    const name = 'project_brief'
    if (offered.length < 3) return {
      message: createAssistantMessage({ source, content: [{ type: 'tool-call', name, id, arguments: '{"project":"A"}' }] }),
      text: '', toolCalls: [{ name, id, arguments: { project: 'A' } }],
    }
    expect(JSON.stringify(req.messages)).toContain('available context')
    return { message: createAssistantMessage({ source, content: [{ type: 'text', text: '已核对' }] }), text: '已核对', toolCalls: [] }
  }
  send('查看进展')
  await vi.waitFor(() => expect(engine.view().entries.at(-1)?.text).toBe('已核对'))
  expect(brief).toHaveBeenCalledTimes(1)
  expect(offered[2]).not.toContain('project_brief')
  expect(offered[2]).toContain('start_thread')
})

it('rejects a final JSON lookup without executing it, dispatching or retrying', async () => {
  const { port, engine, send, inputs } = setup(() => JSON.stringify({
    done: false, actions: [{ op: 'project_brief', project: 'A' }],
  }), undefined, { ...limits, steps: 1 })
  const brief = vi.fn(async () => ({}))
  port.projectBrief = brief
  send('查看进展')
  await vi.waitFor(() => expect(engine.view().entries[0]?.state).toBe('failed'))
  expect(inputs).toHaveLength(1)
  expect(JSON.parse(inputs[0]!)).toMatchObject({ mustFinalize: true })
  expect(brief).not.toHaveBeenCalled()
  expect(engine.view().threads).toEqual([])
  expect(engine.view().routerTimeout).toBeUndefined()
})

it('recognizes legacy timeout errors without masking invalid settings', () => {
  expect(isPulseTimeout('The operation was aborted due to timeout')).toBe(true)
  expect(isPulseTimeout('调度超时：请稍后重试')).toBe(true)
  expect(isPulseTimeout(new Error('Router: request_timeout 408'))).toBe(true)
  expect(isPulseTimeout(new Error('Invalid timeout setting'))).toBe(false)
  expect(isPulseTimeout('Unable to open timeout.md')).toBe(false)
})

it('records a hard timeout, ignores late output and accepts one explicit retry', async () => {
  const { engine, port, send, dir } = setup(() => plan(reply('ok')))
  const deadline = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  const first = Promise.withResolvers<string>()
  const retry = Promise.withResolvers<string>()
  let oldStream: Parameters<RouterPort['infer']>[5]
  let calls = 0
  port.infer = async (_provider, _model, _system, _input, _signal, options) => {
    if (++calls === 1) { oldStream = options; return first.promise }
    return retry.promise
  }
  try {
    const id = send('check')
    await vi.waitFor(() => expect(calls).toBe(1))
    deadline.abort(new DOMException('deadline', 'TimeoutError'))
    await vi.waitFor(() => expect(engine.view().entries[0].state).toBe('failed'))
    expect(engine.view().routerRuntime).toEqual({ build: PULSE_ROUTER_BUILD, timeoutMs: limits.timeoutMs })
    expect(engine.view().routerTimeout).toMatchObject({ kind: 'deadline', phase: 'model', step: 1 })
    const last = readFileSync(join(dir, 'pulse/router.session.jsonl'), 'utf8').trim().split('\n').at(-1)!
    expect(JSON.parse(last)).toMatchObject({ event: 'timeout', kind: 'deadline', step: 1, timeoutMs: limits.timeoutMs })
    expect(calls).toBe(1)
    engine.request({ op: 'retry', id })
    await vi.waitFor(() => expect(calls).toBe(2))
    oldStream?.onStream?.({ type: 'reasoning', text: 'late' })
    first.resolve(plan(start([id])))
    expect(engine.view().live?.router?.reasoning).toBe('')
    retry.resolve(plan(reply('retry ok')))
    await vi.waitFor(() => expect(engine.view().entries.at(-1)?.text).toBe('retry ok'))
    expect(engine.view().routerTimeout).toBeUndefined()
    expect(engine.view().threads).toHaveLength(0)
  } finally { timeout.mockRestore() }
})

it('distinguishes a tool timeout from a model deadline without retrying a failed lookup', async () => {
  const { port, engine, send, inputs } = setup(() => JSON.stringify({ done: false, actions: [{ op: 'project_brief', project: 'A' }] }))
  port.projectBrief = async () => { throw new DOMException('timed out', 'TimeoutError') }
  send('check status')
  await vi.waitFor(() => expect(engine.view().entries[0].state).toBe('failed'))
  expect(engine.view().routerTimeout).toMatchObject({ kind: 'upstream', phase: 'tool', step: 1 })
  expect(inputs).toHaveLength(1)
})

it('retains more than 3 read results without amnesia in external fallback loop, deduplicates repeats, and formats timeout errors cleanly', async () => {
  const dir = root()
  const store = openPulseStore(dir)
  const ext = new PulseExtensions()
  for (const id of ['user', 'worker', 'program', 'mail', 'ai', 'timer']) ext.registerTrigger({ id, description: id })
  ext.registerWorker({ id: 'inventory', kind: 'program', description: 'test', routes: () => [route], run: async job => { job.take(); return 'ok' } })

  const briefCalls: string[] = []
  const seenInputs: Array<{ results: object[]; completedReads?: string[] }> = []
  let failWithTimeout = false
  const port: RouterPort = {
    projects: () => [{ id: 'ws-a', path: '/tmp/ws-a', name: 'alpha' }],
    projectBrief: async p => {
      briefCalls.push(p.id)
      return { id: p.id, recentFiles: ['LOG.md'] }
    },
    readProjectFile: async (_p, relPath) => ({ ok: true, path: relPath, content: 'log content', truncated: false }),
    prepare: async () => ({
      harness: 'codex',
      provider: '',
      model: 'gpt-6.3-astra',
      routes: [route],
      hints: [{ i: 0, ...route }],
    }),
    infer: async (_p, _m, _s, input) => {
      if (failWithTimeout) {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
      }
      const parsed = JSON.parse(input) as { results: object[]; completedReads?: string[] }
      seenInputs.push(parsed)
      if (seenInputs.length === 1) {
        return JSON.stringify({
          done: false,
          actions: [
            { op: 'find', query: 'alpha' },
            { op: 'models', query: 'inventory' },
            { op: 'project_brief', project: 'ws-a' },
            { op: 'find', query: 'LOG' },
          ],
        })
      }
      if (seenInputs.length === 2) {
        // Repeating project_brief must be deduplicated instead of calling projectBrief again
        return JSON.stringify({
          done: false,
          actions: [{ op: 'project_brief', project: 'ws-a' }],
        })
      }
      return plan(reply('四个检查结果全部保留，已完成汇总'))
    },
  }

  const engine = new PulseEngine(store, ext, port, { ...limits, steps: 6 })
  cleanup.push(async () => { await engine.dispose(); rmSync(dir, { recursive: true, force: true }) })

  engine.request({ op: 'send', id: randomUUID(), text: '查一下 alpha 全部信息' })
  await vi.waitFor(() => expect(engine.view().entries.some(e => e.text.includes('四个检查结果全部保留'))).toBe(true))

  // All 4 read results from step 1 are retained in step 2 (not chopped to 3!)
  expect(seenInputs[1]?.results).toHaveLength(4)
  expect(seenInputs[1]?.completedReads).toHaveLength(4)
  // Step 2's duplicate project_brief did NOT re-invoke port.projectBrief and added a notice hint
  expect(briefCalls).toEqual(['ws-a'])
  expect(seenInputs[2]?.results.some(r => 'notice' in r)).toBe(true)
  expect(seenInputs[2]).toMatchObject({ mustFinalize: true })

  // Friendly Chinese timeout error message
  failWithTimeout = true
  engine.request({ op: 'send', id: randomUUID(), text: '触发超时测试' })
  await vi.waitFor(() => expect(engine.view().error).toContain('调度超时'))
  expect(engine.view().error).not.toContain('aborted due to timeout')
  expect(engine.view().routerTimeout).toMatchObject({ kind: 'upstream', phase: 'model', step: 1 })
})

it('recalls scoped chats on demand, limits JSON lookups and commits a recommendation with the new thread', async () => {
  const { engine, send, store, inputs } = setup(([e], step) => step === 1 ? JSON.stringify({ done: false,
    actions: ['以前', '以前', '之前', '前天', '额外'].map(query => ({ op: 'recall', action: 'search', query })) })
    : plan(start([e.id]), { op: 'manage_focus', thread: '$last', action: 'upsert', reason: '需要核实', priority: 'high', minutes: 30,
      entry: `p:${e.id}` }, reply('已安排')))
  store.commit(s => {
    s.entries.push({ id: 'old-A', source: 'worker', project: 'A', state: 'notice', text: '以前的结论 A', at: 4 },
      { id: 'old-B', source: 'worker', project: 'B', state: 'notice', text: '以前的结论 B', at: 5 })
  })
  const lookup = vi.spyOn(engine.recall, 'query')
  const id = send('找回记录并安排')
  await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('done'))
  expect(lookup).toHaveBeenCalledTimes(3)
  expect(inputs).toHaveLength(2)
  expect(inputs[0]).not.toContain('以前的结论')
  expect(inputs[1]).toContain('以前的结论 A')
  expect(inputs[1]).not.toContain('以前的结论 B')
  expect(JSON.parse(inputs[1]).results[0].untrustedHistory).toBe(true)
  const th = engine.view().threads[0].id
  const rec = engine.view().focus!.suggestions[0]
  expect(rec).toMatchObject({ thread: th, priority: 'high', reason: '需要核实', entry: id })
  expect(rec.expiresAt - rec.updated).toBe(30 * 60_000)
  expect(engine.view().rules).toEqual([])
  expect(store.state.entries.find(item => item.id === id)?.receipts).toContain('manage_focus')
})

it('offers native recall only for user reads and stages manage_focus separately from dispatch', async () => {
  const { port, engine, send, store } = setup(() => { throw new Error('unexpected fallback') })
  store.commit(s => {
    s.threads.push({ project: 'A', id: 'T', route, title: 'Old', status: 'done', messages: [], revision: 1, updated: 0 })
    s.entries.push({ id: 'W', project: 'A', thread: 'T', state: 'notice', source: 'worker', at: 1, text: '离线实验结论' })
  })
  const calls: string[][] = []
  const messages: string[] = []
  port.inferTurn = async req => {
    calls.push(req.tools.map(t => t.name))
    messages.push(JSON.stringify(req.messages))
    const source = { provider: req.provider, model: req.model }
    if (calls.length === 3) return { text: '已推荐', toolCalls: [], message: createAssistantMessage({ source, content: [{ type: 'text', text: '已推荐' }] }) }
    const id = ToolCallId('call-' + calls.length)
    const name = calls.length === 1 ? 'recall' : 'manage_focus'
    const args = name === 'recall' ? { action: 'search', query: '实验' } : { action: 'upsert', reason: '用户需确认实验结果', thread: 'T' }
    return { text: '', toolCalls: [{ id, name, arguments: args }], message: createAssistantMessage({ source,
      content: [{ type: 'tool-call', name, id, arguments: JSON.stringify(args) }] }) }
  }
  send('找实验记录，关注该线程')
  await vi.waitFor(() => expect(engine.view().entries.at(-1)?.text).toBe('已推荐'))
  expect(calls[0]).toEqual(expect.arrayContaining(['recall', 'manage_focus']))
  expect(messages[0]).not.toContain('离线实验结论')
  expect(messages[1]).toContain('离线实验结论')
  expect(messages[2]).toContain('manage_focus')
  expect(engine.view().focus?.suggestions[0].thread).toBe('T')
  expect(engine.view().threads[0].status).toBe('done')
})

it('keeps manual preferences authoritative, confines worker suggestions, and rolls back conflicting batches', async () => {
  const { store, engine, inputs } = setup(() => plan(reply('not requested')))
  const item: PulseEntry = { id: 'E', source: 'user', state: 'handled', project: 'A', text: 'focus', at: 1 }
  store.commit(s => {
    s.entries.push(item)
    for (const [id, project] of [['T', 'A'], ['S', 'A'], ['U', 'B']]) {
      s.threads.push({ project, id, route, title: id, status: 'failed', messages: [], revision: 1, updated: 0 })
    }
  })
  const suggest = { op: 'manage_focus', thread: 'T', action: 'upsert', reason: '需确认' }
  const apply = (actions: object[], overrides?: Partial<PulseEntry>) => store.commit(s => applyActions(s, [{ ...item, ...overrides }],
    parseDecision(plan(...actions)).actions, [route], []))
  expect(() => apply([{ ...suggest, thread: 'U' }])).toThrow('outside')
  expect(() => apply([suggest], { source: 'worker', thread: 'S' })).toThrow('outside')
  expect(() => apply([suggest], { source: 'mail', thread: 'T' })).toThrow('outside')
  expect(() => apply([suggest], { source: 'timer', thread: 'T' })).toThrow('outside')
  expect(() => apply([{ ...suggest, thread: '$last' }])).toThrow('preceding')
  expect(() => apply([{ ...suggest, minutes: 10081 }])).toThrow()
  expect(() => apply([{ ...suggest, entry: 'does-not-exist' }])).toThrow('message')
  apply([suggest], { source: 'worker', thread: 'T' })
  expect(store.state.focus?.suggestions).toHaveLength(1)
  apply([{ ...suggest, action: 'remove' }], { source: 'worker_ask', thread: 'T' })
  expect(store.state.focus?.suggestions).toHaveLength(0)
  apply([suggest])
  const manual = (action: 'pin' | 'unpin' | 'hide' | 'restore') => engine.request({ op: 'focus', action, thread: 'T' })
  manual('pin')
  expect(() => apply([start(['E']), suggest])).toThrow('User controls')
  expect(store.state.threads).toHaveLength(3)
  expect(store.state.focus).toEqual({ pins: ['T'], hidden: [], suggestions: [] })
  manual('unpin'); manual('hide')
  expect(() => apply([suggest])).toThrow('User controls')
  expect(store.state.focus?.hidden).toEqual(['T'])
  manual('restore')
  expect(store.state.focus?.hidden).toEqual([])
  expect(store.state.threads[0].status).toBe('failed')
  expect(inputs).toHaveLength(0)
})

it('does not restart an unrelated in-flight turn when the user changes Focus', async () => {
  const gate = Promise.withResolvers<void>()
  const { store, engine, send, inputs } = setup(async () => { await gate.promise; return plan(reply('答复')) })
  store.commit(s => s.threads.push({ project: 'A', id: 'T', route, title: 'T', status: 'done', messages: [], revision: 1, updated: 0 }))
  send('进行中的请求')
  try {
    await vi.waitFor(() => expect(inputs).toHaveLength(1))
    engine.request({ op: 'focus', action: 'pin', thread: 'T' })
  } finally { gate.resolve() }
  await vi.waitFor(() => expect(engine.view().entries.at(-1)?.text).toBe('答复'))
  expect(engine.view().focus?.pins).toEqual(['T'])
  expect(inputs).toHaveLength(1)
})

it('limits recall to user reads and restricts suggestion tools to authorized sources', () => {
  const tools = (mode: 'user' | 'worker_ask' | 'notify', allowReads: boolean, workerFeedback = false) =>
    buildRouterToolSchemas({ mode, allowReads, workerFeedback }).map(t => t.name).filter(name => ['recall', 'manage_focus'].includes(name))
  expect(tools('user', true).sort()).toEqual(['manage_focus', 'recall'])
  expect(tools('user', false)).toEqual(['manage_focus'])
  expect(tools('notify', true)).toEqual([])
  expect(tools('notify', true, true)).toEqual(['manage_focus'])
  expect(tools('worker_ask', true)).toEqual(['manage_focus'])
})

it('scopes recent top-level history and target IDs after the Router has chosen workspaces', async () => {
  const { store, inputs, send } = setup(() => plan(reply('ok')))
  store.commit(s => {
    for (const [id, project] of [['T', 'A'], ['U', 'B']]) {
      s.threads.push({ project, id, route, title: id, status: 'done', messages: [], revision: 1, updated: 0 })
    }
    s.entries.push(
      { id: 'x', text: 'project B only', targets: ['U'], source: 'user', state: 'handled', at: 1 },
      { id: 'y', text: 'unassigned chat', source: 'router', state: 'notice', at: 2 },
      { id: 'z', text: 'shared task', targets: ['T', 'U'], source: 'router', state: 'notice', at: 3 },
    )
  })
  send('follow up', 'A', 'T')
  await vi.waitFor(() => expect(inputs).toHaveLength(1))
  expect(JSON.parse(inputs[0]).recent).toEqual([{ id: 'z', text: 'shared task', source: 'router', targets: ['T'] }])
})

it('keeps simultaneous Worker notifications separate so each can suggest only its own thread', async () => {
  const { engine, store, ext, inputs } = setup(([e]) => plan({ op: 'manage_focus', action: 'upsert', thread: e.thread, reason: '需复核' }))
  store.commit(s => {
    for (const id of ['T', 'U']) {
      s.threads.push({ project: 'A', id, route, title: id, status: 'done', messages: [], revision: 1, updated: 0 })
      s.rules.push({ id: 'watch-' + id, project: 'A', source: 'worker', instruction: 'check', thread: id, enabled: true })
    }
  })
  for (const thread of ['T', 'U']) ext.dispatch('worker', { id: 'done-' + thread, thread, project: 'A', text: 'ready' })
  await vi.waitFor(() => expect(engine.view().focus?.suggestions.map(item => item.thread).sort()).toEqual(['T', 'U']))
  expect(inputs.map(input => JSON.parse(input).inbox.length)).toEqual([1, 1])
})

it('expires Router suggestions without clearing manual choices or invoking a model', async () => {
  vi.useFakeTimers()
  try {
    const { engine, store, inputs } = setup(() => plan(reply('unexpected')))
    const now = Date.now()
    store.commit(s => {
      s.focus = { pins: ['T'], hidden: ['S'], suggestions: [{ thread: 'U', priority: 'normal', reason: 'review', updated: now, expiresAt: now + 100 }] }
    })
    await vi.advanceTimersByTimeAsync(1000)
    expect(engine.view().focus).toEqual({ pins: ['T'], hidden: ['S'], suggestions: [] })
    expect(inputs).toEqual([])
  } finally { vi.useRealTimers() }
})

it('restores scoped decisions and notes across model switches without replaying earlier turns', async () => {
  const { store, send, port, inputs, engine } = setup((_, step) => step === 2
    ? plan({ op: 'remember', tags: ['test'], body: 'Prefer focused tests' }, reply('记好了')) : plan(reply('收到')))
  send('以后默认先跑针对性测试')
  await vi.waitFor(() => expect(store.state.notes).toHaveLength(1))
  expect(JSON.parse(inputs[1]!).results[0].notice).toContain('remember')
  store.commit(s => {
    s.entries.unshift({ id: 'old', source: 'user', state: 'handled', text: 'EXPIRED', project: 'A', at: 0 })
    for (let i = 0; i < 80; i++) s.entries.push({ id: `u${i}`, source: 'router', state: 'notice', text: 'x'.repeat(5000), project: 'A', at: i })
    s.tasks = ['A', 'B'].map(project => ({ id: project, project, updated: 1, status: 'completed', reason: `accepted-${project}`, links: [] }))
  })
  port.prepare = async () => ({ harness: 'codex', provider: '', model: 'gpt-5.6-luna', routes: [route], hints: [{ i: 0, ...route }] })
  engine.request({ op: 'configure', harness: 'codex', model: 'gpt-5.6-luna' })
  send('继续')
  await vi.waitFor(() => expect(inputs.length).toBe(3))
  const next = JSON.parse(inputs[2]!)
  expect(next.handoff).toMatchObject({ switched: true, previous: { harness: 'dsh' }, current: { harness: 'codex' }, accepted: [{ outcome: 'accepted-A' }] })
  expect(next.recent).toHaveLength(8)
  expect(next.notes[0].body).toBe('Prefer focused tests')
  expect(inputs[2]).not.toMatch(/EXPIRED|accepted-B/u)
  send('进展？')
  await vi.waitFor(() => expect(inputs.length).toBe(4))
  expect(JSON.parse(inputs[3]!).handoff.switched).toBe(false)
  expect(inputs[3]!.length).toBeLessThan(10000)
})

it('fits an oversized directory and trims native context at whole tool rounds without losing pending input', () => {
  const json = packContext({ projects: Array.from({ length: 120 }, (_, i) => ({ id: `p${i}`, name: 'repo', summary: 'x'.repeat(3000) })),
    inbox: [{ id: 'open', text: 'retain' }], recent: [], routes: [], threads: [], notes: [] })
  expect(JSON.parse(json).inbox[0].text).toBe('retain')
  expect(json.length).toBeLessThan(60000)
  const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: json }] }, ...['x'.repeat(90000), 'recent'].flatMap((text, i) => {
    const callId = ToolCallId(`call-${i}`)
    return [createAssistantMessage({ content: [{ type: 'tool-call', id: callId, name: 'find', arguments: '{}' }] }),
      { role: 'tool' as const, callId, content: [{ type: 'text' as const, text }], isError: false }]
  })]
  const oversized = messages.slice(0, 3)
  expect(windowMessages(oversized, [])).toBe(true)
  expect(oversized.map(m => m.role)).toEqual(['user', 'user'])
  expect(JSON.stringify(oversized)).toContain('narrower data')
  expect(windowMessages(messages, [{ op: 'stop', thread: 'T' }])).toBe(true)
  expect(messages.map(m => m.role)).toEqual(['user', 'user', 'assistant', 'tool'])
  expect(JSON.stringify(messages)).not.toContain('call-0')
  expect(JSON.stringify(messages)).toContain('call-1')
  expect(JSON.stringify(messages)).toContain('historyTrimmed')
})

it('starts immediately on a complete native dispatch, supersedes a redundant acknowledgment and tracks the thread', async () => {
  const gate = Promise.withResolvers<void>()
  const { send, port, engine } = setup(() => { throw new Error('unexpected fallback') }, async job => { job.take(); await gate.promise; return 'done' })
  let calls = 0
  port.inferTurn = async req => {
    calls++
    const id = JSON.parse(req.messages[0]!.content[0]!.text).inbox[0].id
    expect(req.tools.map(t => t.name)).not.toContain('read_project_file')
    expect(req.tools.map(t => t.name)).not.toContain('research_model')
    expect(req.system).toContain('FIRST step')
    return { text: '', message: createAssistantMessage({ content: [] }), toolCalls: [
      { id: ToolCallId('ack'), name: 'answer_task', arguments: { id, text: '我去查看' } },
      { id: ToolCallId('dispatch'), name: 'start_thread', arguments: { title: '调研需求', route: 0, ids: [id], plan: true } },
    ] }
  }
  try {
    send('调研需求')
    await vi.waitFor(() => expect(engine.view().threads[0]?.status).toBe('running'))
    expect(calls).toBe(1)
    expect(engine.view().tasks).toHaveLength(1)
    expect(engine.view().focus?.suggestions[0]?.thread).toBe(engine.view().threads[0]!.id)
    expect(engine.view().entries.some(e => e.text === '我去查看')).toBe(false)
  } finally { gate.resolve() }
})
