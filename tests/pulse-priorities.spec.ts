import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createAssistantMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { dutyChoices, validateDuty } from '../src/pulse/duties.ts'
import { PulseEngine, type RouterPort } from '../src/pulse/engine.ts'
import { PulseExtensions } from '../src/pulse/extensions.ts'
import { command, ledger, routing, type PulseRoute, type RouteCandidate, type StrategyEdit } from '../src/pulse/protocol.ts'
import { activeStrategy, routeKey } from '../src/pulse/route-policy.ts'
import { prioritize } from '../src/pulse/priorities.ts'
import { buildRouterToolSchemas, compactRouteHint } from '../src/pulse/native-tools.ts'
import { openPulseStore } from '../src/pulse/store.ts'

const flash = 'deepseek-v4.1-flash'
const dsh = { worker: 'dsh', provider: 'private-gateway', model: flash }
const codex = { worker: 'codex', model: 'gpt-5.6-luna' }
const claude = { worker: 'claude', model: flash }
const metrics = ['epoch-eci', 'arena-web', 'arena-agent', 'arena-text'] as const
const clean: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of clean.splice(0).reverse()) await close() })
const wait = (test: () => void) => vi.waitFor(test, { timeout: 1500, interval: 10 })
function setup(dir?: string, steps = 3) {
  const root = dir ?? mkdtempSync(join(tmpdir(), 'pulse-policy-'))
  const store = openPulseStore(root)
  const ext = new PulseExtensions()
  const list = [dsh, codex, claude] as PulseRoute[]
  const levels = new Map<string, string[]>()
  const rank = vi.fn(async (request: { criteria?: string; rows: { i: number; worker: string; efforts?: string[] }[]; duties: { name: string; description: string }[] }) =>
    JSON.stringify(request.rows.map(r => [r.i, ...request.duties.map(({ name }) => {
      const first = name === 'Routine work' ? 'dsh' : name === 'Software development' ? 'codex' : 'claude'
      return [r.worker === 'codex' ? 95 : 70, r.worker === first ? 93 : 65, r.worker === 'dsh' ? 89 : 60,
        ...(!r.efforts ? [] : [r.efforts.at(-1), name === 'Software development' ? r.efforts.at(-1) : r.efforts[0], r.efforts[0]])]
    })])))
  const web = vi.fn(async (_model: string, _query?: string) => ({ available: true, summary: 'Public references',
    sources: [{ title: 'Benchmark', url: 'https://example.org/bench', snippet: 'rank' }, { url: 'javascript:void(0)' }] }))
  const inputs: string[] = []
  const port: RouterPort = {
    projects: () => [{ id: 'p', name: 'Private project', path: '/secret/path' }],
    researchModel: web,
    async prepare(config) {
      const candidates: RouteCandidate[] = list.map((r, i) => ({ ...r, score: i, qualityScore: i * 15, costEfficiency: 99 - i * 25,
        efforts: levels.get(r.worker)?.map(id => ({ id, name: id })), defaultEffort: levels.get(r.worker)?.[0],
        qualityKnown: true, costKnown: true, nativeHarness: true, activeOnHarness: 0, monthlyDispatches: 3,
        adjustment: { load: 0, quota: 0, usage: 1 }, action: config?.preferences?.find(p => routeKey(p) === routeKey(r))?.action,
        info: { ...(r.worker === 'dsh' && { canonical: flash }), context: 128000, output: 8192, tags: ['tools'],
          ranks: metrics.map(metric => ({ metric, rank: 2, total: 100, value: 34 })), price: { input: 1, output: 3 } } }))
      const routes = [...list.filter(r => !candidates.some(c => c.action === 'exclude' && routeKey(c) === routeKey(r))), { worker: 'inventory' }]
      return { provider: 'private-gateway', model: flash, routes, hints: routes.map((r, i) => ({ ...r, i })),
        priorityCatalog: { candidates, catalogDate: '2026-12-08T12:00:00Z' } }
    },
    async infer(_provider, model, system, raw) {
      expect(model).toBe(flash)
      if (system.startsWith('Calibrate')) return rank(JSON.parse(raw))
      inputs.push(raw)
      return JSON.stringify({ done: true, actions: [{ op: 'reply', text: '已收到' }] })
    },
  }
  ext.registerTrigger({ id: 'user', description: 'user' })
  const engine = new PulseEngine(store, ext, port, { workers: 1, steps, batchMs: 2, timeoutMs: 2000 })
  clean.push(async () => { await engine.dispose(); if (!dir) rmSync(root, { recursive: true, force: true }) })
  const ready = async () => {
    await engine.routing(true)
    await wait(() => expect(engine.view().priorityVersion).toBeGreaterThan(0))
    return engine.routing()
  }
  const edit = async (edit: StrategyEdit) => {
    const page = await engine.routing()
    return engine.request(command.parse({ op: 'strategy', edit, revision: store.state.config?.strategyRevision ?? 0, snapshot: page.snapshot }))
  }
  return { root, engine, store, port, ext, list, web, rank, inputs, ready, edit, levels }
}

it('separates calibration from chat, shares one in-flight ranking, and reuses each catalog after a reorder and a restart', async () => {
  const { root, engine, list, web, rank, ready } = setup()
  const [a, b] = await Promise.all([engine.routing(true), engine.routing(true)])
  expect(a.initialization?.state).toBe('ranking')
  expect(a.snapshot).toBe(b.snapshot)
  const page = await ready()
  expect(web).toHaveBeenCalledOnce()
  expect(web.mock.calls[0]?.[1]).toContain(flash)
  expect(JSON.stringify(web.mock.calls)).not.toMatch(/private-gateway|Private project|secret|gpt-5/)
  expect(rank).toHaveBeenCalledOnce()
  expect(rank.mock.calls[0]?.[0]).toMatchObject({ catalogDate: '2026-12-08T12:00:00Z', web: { summary: 'Public references' } })
  expect(JSON.stringify(rank.mock.calls)).not.toMatch(/Private project|secret|private-gateway/)
  for (const metric of metrics) expect(JSON.stringify(rank.mock.calls)).toContain(metric)
  expect(page.initialization).toMatchObject({ state: 'ready', model: flash, web: true, sources: [{ title: 'Benchmark', url: 'https://example.org/bench' }] })
  expect(page.orders?.smart?.order[0]).toBe(routeKey(codex))
  expect(page.orders?.balanced?.order[0]).toBe(routeKey(claude))
  expect(page.orders?.efficient?.order[0]).toBe(routeKey(dsh))
  list.reverse()
  expect((await engine.routing()).snapshot).toBe(page.snapshot)
  list.pop()
  expect((await engine.routing(true)).initialization?.state).toBe('ranking')
  await wait(() => expect(engine.view().priorityVersion).toBe(2))
  list.push(dsh)
  expect((await engine.routing()).snapshot).toBe(page.snapshot)
  expect(rank).toHaveBeenCalledTimes(2)
  const restored = setup(root)
  expect((await restored.engine.routing()).snapshot).toBe(page.snapshot)
  expect(restored.web).not.toHaveBeenCalled()
  expect(restored.rank).not.toHaveBeenCalled()
  expect(readFileSync(join(root, 'pulse/router.session.jsonl'), 'utf8')).toContain('worker-priorities')
})

it('waits for first use, then automatically calibrates changed catalogs and reuses previous orders on return', async () => {
  const { engine, list, port, rank, web } = setup()
  const prepare = vi.spyOn(port, 'prepare')
  port.refreshModels = async () => []
  engine.modelsChanged()
  await wait(() => expect(engine.view().priorityVersion).toBe(1))
  expect(prepare).not.toHaveBeenCalled()
  expect((await engine.routing()).initialization?.state).toBe('pending')
  expect(rank).not.toHaveBeenCalled()
  expect(web).not.toHaveBeenCalled()
  engine.request({ op: 'send', id: randomUUID(), text: '查询进度', project: 'p' })
  await wait(() => expect(engine.view().priorityVersion).toBe(2))
  const first = await engine.routing()
  expect(rank).toHaveBeenCalledOnce()
  const removed = list.pop()!
  engine.modelsChanged()
  await wait(() => expect(engine.view().priorityVersion).toBe(4))
  expect(rank).toHaveBeenCalledTimes(2)
  expect(rank.mock.calls[1]?.[0].rows).toHaveLength(2)
  list.push(removed)
  engine.modelsChanged()
  await wait(() => expect(prepare).toHaveBeenCalledTimes(5))
  const restored = await engine.routing()
  expect(restored.initialization?.state).toBe('ready')
  expect(restored.snapshot).toBe(first.snapshot)
  expect(rank).toHaveBeenCalledTimes(2)
  expect(web).toHaveBeenCalledTimes(2)
})

it('copies independent named profiles, preserves manual choices across catalog changes and applies them to actual Router inputs', async () => {
  const { engine, store, port, ready, edit, list, inputs, rank } = setup()
  const base = await ready()
  const id = randomUUID(), another = randomUUID()
  await edit({ action: 'create', id, name: '低延迟' })
  expect((await engine.routing()).orders?.[id]).toEqual(base.orders?.balanced)
  await edit({ action: 'move', id, route: dsh, position: 0 })
  await edit({ action: 'skip', id, route: codex, skip: true })
  await edit({ action: 'select', id })
  await edit({ action: 'create', id: another, name: '备用', source: id })
  await edit({ action: 'rename', id, name: '项目 A' })
  await edit({ action: 'copy', id: another, source: 'smart' })
  const page = await engine.routing()
  expect(page.orders?.[another]).toEqual(base.orders?.smart)
  expect(page.orders?.[id]?.skip).toEqual([routeKey(codex)])
  expect(engine.view()).not.toHaveProperty('orders')
  expect(engine.view().config?.custom?.[0]?.name).toBe('项目 A')
  const prepared = await port.prepare(store.state.config)
  const effective = prioritize(prepared, store.state, page)
  expect(effective.routes).toEqual([dsh, claude, { worker: 'inventory' }])
  const scoped = dutyChoices(effective.duties!.find(d => d.id === 'general')!, effective.routes, effective.hints)
  expect(scoped[0]?.hint).toMatchObject({ smartPriority: base.orders!.smart!.order.filter(k => k !== routeKey(codex)).indexOf(routeKey(dsh)) + 1 })
  expect(scoped.map(c => c.hint)).toMatchObject([{ i: 0, priority: 1, worker: 'dsh' }, { i: 1, priority: 2, worker: 'claude' }])
  engine.request({ op: 'send', project: 'p', id: randomUUID(), text: '私有任务' })
  await wait(() => expect(inputs).toHaveLength(1))
  expect(JSON.parse(inputs[0]!)).toMatchObject({ customOrder: true, routes: effective.hints.map(compactRouteHint) })
  expect(inputs[0]).not.toContain(codex.model)
  expect(rank).toHaveBeenCalledOnce()
  list.splice(1, 1)
  await edit({ action: 'move', id, route: claude, position: 0 })
  list.push(codex)
  const back = await engine.routing()
  expect(back.orders?.[id]?.skip).toEqual([routeKey(codex)])
  expect(back.orders?.[id]?.order[0]).toBe(routeKey(claude))
  expect(back.orders?.balanced).toEqual(base.orders?.balanced)
  await edit({ action: 'remove', id })
  expect(activeStrategy(engine.view().config).id).toBe('balanced')
  expect(store.state.orders?.[id]).toBeUndefined()
})

it('rejects stale edits, duplicate names, disabling the last profile, and activation of a disabled preset', async () => {
  const { engine, ready, edit } = setup()
  const page = await ready()
  const id = randomUUID()
  await edit({ action: 'create', id, name: '我的策略' })
  expect(() => engine.request({ op: 'strategy', edit: { action: 'rename', id, name: '覆盖' }, revision: 0 })).toThrow('changed')
  await expect(edit({ action: 'create', id: randomUUID(), name: '我的策略' })).rejects.toThrow('Duplicate')
  await expect(edit({ action: 'create', id: randomUUID(), name: '均衡' })).rejects.toThrow('Reserved')
  expect(() => engine.request({ op: 'strategy', snapshot: page.snapshot, edit: { action: 'move', id, route: dsh, position: 0 } })).toThrow('Refresh')
  for (const mode of ['balanced', 'efficient', 'smart']) await edit({ action: 'enable', id: mode, enabled: false })
  expect(activeStrategy(engine.view().config).id).toBe(id)
  expect(() => engine.request({ op: 'configure', mode: 'smart' })).toThrow('unavailable')
  await expect(edit({ action: 'enable', id, enabled: false })).rejects.toThrow('at least one')
  await expect(edit({ action: 'remove', id })).rejects.toThrow('at least one')
  await edit({ action: 'enable', id: 'smart', enabled: true })
  await edit({ action: 'enable', id, enabled: false })
  expect(activeStrategy(engine.view().config).id).toBe('smart')
  await expect(edit({ action: 'select', id })).rejects.toThrow('unavailable')
})

it('deduplicates public identities across gateways and retains usable results when one lookup fails', async () => {
  const { port, web, ready, rank } = setup()
  const prepare = port.prepare.bind(port)
  port.prepare = async (...args) => {
    const snapshot = await prepare(...args)
    for (const row of snapshot.priorityCatalog!.candidates) {
      row.info!.canonical = row.worker === 'codex' ? `openai/${codex.model}` : flash
    }
    return snapshot
  }
  web.mockRejectedValueOnce(new Error('unavailable'))
  const page = await ready()
  expect(web).toHaveBeenCalledTimes(2)
  expect(web.mock.calls.map(([, query]) => query?.split(' ')[0]).sort()).toEqual([flash, `openai/${codex.model}`])
  expect(page.initialization?.web).toBe(true)
  expect(page.initialization?.sources).toHaveLength(1)
  expect(rank.mock.calls[0]?.[0]).toMatchObject({ web: { summary: 'Public references' } })
})

it('keeps valid cached ratings on bad refresh, cools down an unrankable list and works without web', async () => {
  const { engine, rank, web, ready, list } = setup()
  web.mockRejectedValue(new Error('offline'))
  const initial = await ready()
  expect(initial.initialization?.web).toBe(false)
  rank.mockResolvedValue('[[0,1,2,3],[0,1,2,3],[1,1,2,3]]')
  engine.request({ op: 'evaluate', id: randomUUID(), text: '重新评估', evaluation: 'zh' })
  await wait(() => expect(engine.view().priorityVersion).toBe(2))
  const failed = await engine.routing()
  expect(failed.snapshot).toBe(initial.snapshot)
  expect(failed.initialization?.stale).toBe(true)
  list.pop()
  await engine.routing(true)
  await wait(() => expect(engine.view().priorityVersion).toBe(3))
  expect((await engine.routing()).initialization?.state).toBe('fallback')
  expect(rank).toHaveBeenCalledTimes(3)
  list.pop()
  expect((await engine.routing()).initialization?.state).toBe('single')
  expect(rank).toHaveBeenCalledTimes(3)
})

it('does not block a new task or publish late results while an obsolete catalog inference hangs', async () => {
  const { engine, rank, list, inputs } = setup()
  const old = Promise.withResolvers<string>()
  rank.mockImplementationOnce(() => old.promise)
  engine.request({ op: 'send', project: 'p', text: '私有任务', id: randomUUID() })
  await wait(() => expect(inputs).toHaveLength(1))
  expect(rank).toHaveBeenCalledOnce()
  list.pop()
  await engine.routing(true)
  await wait(() => expect(engine.view().priorityVersion).toBe(1))
  old.resolve('[]')
  const current = await engine.routing()
  expect(current.initialization?.state).toBe('ready')
  expect(current.orders?.balanced?.order).toHaveLength(2)
  expect(rank).toHaveBeenCalledTimes(2)
})

it('isolates manual orders, skip rules and role definitions across built-ins, copies and catalog changes', async () => {
  const { engine, root, ready, edit, list, port, store } = setup()
  const initial = await ready()
  const order = (p: typeof initial, id: string, role: string) => p.duties![id]!.find(d => d.id === role)!
  expect(order(initial, 'balanced', 'routine').order[0]).toBe(routeKey(dsh))
  expect(order(initial, 'balanced', 'code').order[0]).toBe(routeKey(codex))
  expect(order(initial, 'balanced', 'writing').order[0]).toBe(routeKey(claude))
  expect(order(initial, 'efficient', 'writing').order[0]).toBe(routeKey(dsh))
  await edit({ action: 'move', id: 'balanced', duty: 'code', route: dsh, position: 0 })
  await edit({ action: 'skip', id: 'balanced', duty: 'code', route: codex, skip: true })
  const id = randomUUID(), duty = randomUUID()
  await edit({ action: 'addDuty', id: 'balanced', duty, name: '整理访谈', description: '访谈原话与表格提取' })
  await edit({ action: 'create', id, name: '访谈团队' })
  await edit({ action: 'editDuty', id, duty, name: '质检', description: '核对原话' })
  await edit({ action: 'enableDuty', id, duty: 'code', enabled: false })
  await expect(edit({ action: 'enableDuty', id, duty: 'general', enabled: false })).rejects.toThrow('fallback')
  await expect(edit({ action: 'addDuty', id, duty: randomUUID(), name: '质检', description: 'duplicate' })).rejects.toThrow('Duplicate')
  const page = await engine.routing()
  expect(order(page, 'balanced', duty).name).toBe('整理访谈')
  expect(order(page, id, duty).name).toBe('质检')
  expect(order(page, 'balanced', 'writing')).toEqual(order(initial, 'balanced', 'writing'))
  expect(order(page, 'balanced', 'code')).toMatchObject({ manual: true, skip: [routeKey(codex)] })
  expect(order(page, 'balanced', 'code').order[0]).toBe(routeKey(dsh))
  expect(order(page, 'smart', 'code')).toEqual(order(initial, 'smart', 'code'))
  expect(engine.view()).not.toHaveProperty('duties')
  const prepared = prioritize(await port.prepare(), store.state, page)
  const code = prepared.duties!.find(d => d.id === 'code')!
  const skipped = prepared.routes.findIndex(r => r.worker === 'codex')
  expect(skipped).toBeGreaterThanOrEqual(0)
  expect(code.smart).not.toContain(skipped)
  expect(dutyChoices(code, prepared.routes, prepared.hints).map(c => c.hint.smartPriority).sort()).toEqual([1, 2])
  expect(() => validateDuty(prepared.duties, 'code', skipped, 'busy')).toThrow('unavailable')
  expect(() => validateDuty(prepared.duties, undefined, code.indices[0]!)).toThrow('duty')
  expect(() => validateDuty(prepared.duties, 'code', code.indices[1]!)).toThrow('why')
  expect(validateDuty(prepared.duties, 'code', code.indices[1]!, '配额不足')).toMatchObject({ id: 'code', why: '配额不足' })
  const copy = prioritize(await port.prepare(), store.state, page, { profile: id, id: 'code' })
  expect(copy.routes).toHaveLength(0)
  list.splice(1, 1)
  await edit({ action: 'move', id: 'balanced', duty: 'code', route: claude, position: 0 })
  list.push(codex)
  expect(order(await engine.routing(), 'balanced', 'code').skip).toEqual([routeKey(codex)])
  await edit({ action: 'resetDuty', id: 'balanced', duty: 'code' })
  await edit({ action: 'removeDuty', id: 'balanced', duty })
  const restored = await setup(root).engine.routing()
  expect(order(restored, 'balanced', 'code')).toEqual(order(initial, 'balanced', 'code'))
  expect(order(restored, 'balanced', duty)).toBeUndefined()
  expect(order(restored, id, 'code')).toMatchObject({ disabled: true, manual: true, skip: [routeKey(codex)] })
})

it('inherits legacy custom orders without mutating a different duty or losing offline selections', async () => {
  const { store, engine, edit } = setup()
  const id = randomUUID()
  store.commit(s => {
    s.config = { profile: id, custom: [{ id, name: '旧方案', base: 'balanced' }] }
    s.orders = { [id]: { order: [routeKey(claude), routeKey(codex), routeKey(dsh)], skip: [routeKey(codex)] } }
  })
  const before = (await engine.routing()).duties![id]!
  expect(before.every(d => d.manual && d.order[0] === routeKey(claude) && d.skip.includes(routeKey(codex)))).toBe(true)
  await edit({ action: 'resetDuty', id, duty: 'writing' })
  const after = (await engine.routing()).duties![id]!
  expect(after.find(d => d.id === 'writing')).toMatchObject({ manual: false, skip: [] })
  expect(after.find(d => d.id === 'code')).toEqual(before.find(d => d.id === 'code'))
})

it('calibrates a new description once, using only model identities on the public web, and restores its old scores', async () => {
  const { engine, ready, edit, rank, web } = setup()
  await ready()
  const duty = randomUUID()
  const first = { id: 'balanced', duty, name: '批注', description: '仅整理逐字访谈，不要改写原话' }
  await edit({ action: 'addDuty', ...first })
  await edit({ action: 'move', id: first.id, duty, route: codex, position: 0 })
  expect(rank).toHaveBeenCalledOnce()
  await engine.routing(true)
  await wait(() => expect(engine.view().priorityVersion).toBe(2))
  expect(rank.mock.calls.at(-1)?.[0].duties).toEqual([{ name: first.name, description: first.description }])
  expect(JSON.stringify(web.mock.calls)).not.toContain('访谈')
  await edit({ action: 'editDuty', ...first, description: '归纳共性' })
  await engine.routing(true)
  await wait(() => expect(engine.view().priorityVersion).toBe(3))
  await edit({ action: 'editDuty', ...first })
  const restored = await engine.routing(true)
  expect(restored.initialization?.state).toBe('ready')
  expect(restored.duties!.balanced!.find(d => d.id === duty)?.order[0]).toBe(routeKey(codex))
  expect(rank).toHaveBeenCalledTimes(3)
})

for (const native of [false, true]) it(`routes two tasks in one ${native ? 'native' : 'JSON'} turn via distinct duty indices, then reviews within the original role`, async () => {
  const { engine, port, ext, ready, edit, store, levels } = setup()
  levels.set('codex', ['low', 'high']).set('dsh', ['off', 'high']).set('claude', ['off', 'high'])
  await ready()
  await edit({ action: 'effort', id: 'balanced', duty: 'code', route: codex, effort: 'low' })
  await edit({ action: 'skip', id: 'balanced', duty: 'code', route: claude, skip: true })
  const calls: string[] = [], reviews: string[] = []
  for (const r of [dsh, codex, claude]) ext.registerWorker({ id: r.worker, kind: 'harness', description: 'offline', routes: () => [r],
    async run(job) { const work = job.take().at(-1)!.text; calls.push(`${job.route.worker}:${work}`); return '返回模拟结果' } })
  const one = randomUUID(), two = randomUUID()
  const plan = (raw: string) => {
    const data = JSON.parse(raw)
    if (data.evidence) {
      reviews.push(raw)
      if (data.id === store.state.tasks?.find(t => t.inputs?.includes(one))?.id && data.evidence.length === 1) return [{ op: 'reroute_task', id: data.id, reason: '缺少实现', route: data.alternatives[0].i }]
      return [{ op: 'accept_task', id: data.id, reason: '已核对' }]
    }
    const index = (key: string) => data.duties.find((d: { id: string }) => d.id === key).first[0]
    return [{ op: 'start', title: '编程', ids: [one], duty: 'code', route: index('code') },
      { op: 'start', title: '写作', ids: [two], duty: 'writing', route: index('writing') }]
  }
  port.infer = async (_provider, _model, _system, raw) => {
    const actions = plan(raw)
    return JSON.stringify(JSON.parse(raw).evidence ? actions[0] : { done: true, actions: [...actions, { op: 'reply', text: '已安排' }] })
  }
  if (native) port.inferTurn = async req => {
    const source = { model: req.model, provider: req.provider }
    if (req.messages.length > 1) return { text: '已安排', toolCalls: [], message: createAssistantMessage({ source, content: [{ type: 'text', text: '已安排' }] }) }
    const toolCalls = plan(JSON.parse(JSON.stringify(req.messages[0])).content[0].text).map(({ op, ...args }, i) => ({
      id: ToolCallId(`call-${i}`), name: op === 'start' ? 'start_thread' : op, arguments: args,
    }))
    return { text: '', toolCalls, message: createAssistantMessage({ source, content: toolCalls.map(call => ({ type: 'tool-call' as const, ...call, arguments: JSON.stringify(call.arguments) })) }) }
  }
  engine.request({ op: 'send', id: one, project: 'p', text: '实现新接口' })
  engine.request({ op: 'send', id: two, project: 'p', text: '写一篇介绍' })
  await wait(() => expect(store.state.tasks?.map(t => t.status)).toEqual(['completed', 'completed']))
  expect(calls).toContain('codex:实现新接口')
  expect(calls).toContain('claude:写一篇介绍')
  const review = reviews.map(r => JSON.parse(r)).find(v => v.id === store.state.tasks?.find(t => t.inputs?.includes(one))?.id)
  expect(review.alternatives.map((a: PulseRoute) => a.worker)).toEqual(['dsh'])
  expect(review.alternatives[0].effort).toBe('high')
  expect(store.state.threads.map(t => t.route)).toEqual(expect.arrayContaining([
    { ...codex, effort: 'low' }, { ...claude, effort: 'off' }, { ...dsh, effort: 'high' },
  ]))
  expect(store.state.tasks?.find(t => t.inputs?.includes(one))?.links.map(l => l.duty?.id)).toEqual(['code', 'code'])
  expect(store.state.threads.find(t => t.title === '写作')?.duty).toMatchObject({ profile: 'balanced', id: 'writing' })
})

it('pages by duty without changing route indices, rejects skipped routes before committing and accepts a corrected decision', async () => {
  const { engine, ready, edit, port, ext, store } = setup()
  await ready()
  await edit({ action: 'skip', id: 'balanced', duty: 'writing', route: dsh, skip: true })
  ext.registerWorker({ id: 'claude', kind: 'harness', description: 'offline', routes: () => [claude], async run(job) { job.take(); return '结果' } })
  const id = randomUUID(), seen: string[] = []
  port.infer = async (_provider, _model, _system, raw) => {
    const data = JSON.parse(raw)
    if (data.evidence) return JSON.stringify({ op: 'accept_task', id: data.id, reason: '已核对' })
    seen.push(raw)
    if (seen.length === 1) return JSON.stringify({ done: false, actions: [
      { op: 'models', duty: 'writing' }, { op: 'models', duty: 'code', offset: 1 },
    ] })
    const route = seen.length === 2 ? data.routes.find((r: PulseRoute) => r.worker === 'dsh').i : data.results[0].routes[0].i
    return JSON.stringify({ done: true, actions: [{ op: 'start', title: '撰稿', duty: 'writing', ids: [id], route }, { op: 'reply', text: '已安排' }] })
  }
  engine.request({ op: 'send', id, project: 'p', text: '写一篇介绍' })
  await wait(() => expect(store.state.tasks?.[0]?.status).toBe('completed'))
  const results = JSON.parse(seen[1]!).results
  expect(results[0]).toMatchObject({ duty: 'writing', total: 2, routes: [{ worker: 'claude', priority: 1, smartPriority: 2 }, { worker: 'codex', priority: 2, smartPriority: 1 }] })
  expect(results[1]).toMatchObject({ duty: 'code', offset: 1, total: 3 })
  expect(JSON.parse(seen[2]!).results.at(-1).rejected).toContain('unavailable for this duty')
  expect(store.state.threads.map(t => t.route.worker)).toEqual(['claude'])
})

it('repairs only the missing score column after a truncated cache entry', async () => {
  const { root, ready, store } = setup()
  await ready()
  const file = join(store.directory, 'worker-priorities.v2.json')
  const cache: { ratings: Record<string, number[][]> }[] = JSON.parse(readFileSync(file, 'utf8'))
  Object.values(cache[0]!.ratings)[0]!.pop()
  writeFileSync(file, JSON.stringify(cache))
  const reopened = setup(root)
  const preview = await reopened.engine.routing()
  expect(preview.initialization?.state).toBe('pending')
  expect(preview.duties!.balanced!.filter(d => !d.calibrated)).toHaveLength(1)
  expect(reopened.rank).not.toHaveBeenCalled()
  expect((await reopened.ready()).initialization?.state).toBe('ready')
  expect(reopened.rank.mock.calls[0]![0].duties).toHaveLength(1)
})

it('includes new enabled custom duties without activating the strategy, but never evaluates disabled ones', async () => {
  const { engine, ready, edit, rank } = setup()
  await ready()
  const id = randomUUID(), duty = randomUUID()
  await edit({ action: 'create', id, name: '客户项目' })
  await edit({ action: 'addDuty', id, duty, name: '客户访谈', description: '对话情感分析' })
  expect((await engine.routing()).initialization?.state).toBe('pending')
  await edit({ action: 'enable', id, enabled: false })
  engine.request({ op: 'evaluate', id: randomUUID(), text: '重新评估', evaluation: 'zh' })
  await wait(() => expect(engine.view().priorityVersion).toBe(2))
  expect(rank.mock.calls.at(-1)![0].duties).toHaveLength(7)
  await edit({ action: 'enable', id, enabled: true })
  await engine.routing(true)
  await wait(() => expect(engine.view().priorityVersion).toBe(3))
  expect(rank.mock.calls.at(-1)![0].duties).toEqual([{ name: '客户访谈', description: '对话情感分析' }])
  expect(engine.view().config?.profile).toBeUndefined()
})

it('applies effort per strategy and duty, retaining manual choices through skips, copies, missing levels and restart', async () => {
  const { engine, store, root, list, ready, edit, levels, port, rank } = setup()
  list.splice(1)
  levels.set('dsh', ['off', 'high'])
  const key = routeKey(dsh)
  const byDuty = async (profile = 'balanced', duty = 'code') => (await engine.routing()).duties![profile]!.find(d => d.id === duty)!
  const setting = { action: 'effort', id: 'balanced', duty: 'code', route: dsh } as const
  expect((await ready()).initialization?.state).toBe('ready')
  expect(rank.mock.calls[0]![0].rows[0]!.efforts).toEqual(['off', 'high'])
  expect((await byDuty()).recommended?.[key]).toBe('high')
  expect((await byDuty('efficient')).recommended?.[key]).toBe('off')
  expect((await byDuty('smart', 'writing')).recommended?.[key]).toBe('high')
  expect((await byDuty('balanced', 'writing')).recommended?.[key]).toBe('off')
  await expect(edit({ ...setting, effort: 'unsupported' })).rejects.toThrow('Unsupported')
  await expect(edit({ ...setting, route: claude, effort: 'off' })).rejects.toThrow('Unsupported')
  await edit({ ...setting, effort: 'off' })
  const id = randomUUID()
  await edit({ action: 'create', id, name: '测试' })
  await edit({ ...setting, effort: null })
  expect((await byDuty()).efforts).toBeUndefined()
  expect((await byDuty(id)).efforts?.[key]).toBe('off')
  await edit({ action: 'skip', id, duty: 'code', route: dsh, skip: true })
  await edit({ action: 'skip', id, duty: 'code', route: dsh, skip: false })
  await edit({ action: 'select', id })
  const resolve = async () => {
    const plan = prioritize(await port.prepare(), store.state, await engine.routing())
    const code = plan.duties!.find(d => d.id === 'code')!
    return dutyChoices(code, plan.routes, plan.hints)[0]!
  }
  expect((await resolve()).hint.effort).toBe('off')
  levels.set('dsh', ['high'])
  expect((await byDuty(id)).efforts).toBeUndefined()
  expect((await resolve()).route.effort).toBe('high')
  levels.delete('dsh')
  expect((await resolve()).route.effort).toBeUndefined()
  levels.set('dsh', ['off', 'high'])
  expect((await resolve()).route.effort).toBe('off')
  await engine.dispose()
  const restored = setup(root)
  restored.list.splice(1)
  restored.levels.set('dsh', ['off', 'high'])
  const saved = () => restored.engine.routing().then(p => p.duties![id]!.find(d => d.id === 'code')!)
  expect((await saved()).efforts?.[key]).toBe('off')
  await restored.edit({ action: 'resetDuty', id, duty: 'code' })
  expect((await saved()).efforts).toBeUndefined()
  expect((await saved()).recommended?.[key]).toBe('high')
  expect(restored.rank).not.toHaveBeenCalled()
})

it('reads priorities without side effects and isolates a submitted evaluation and its receipt from ordinary dispatch', async () => {
  const { engine, inputs, rank, web, store, levels, edit } = setup()
  levels.set('dsh', ['off', 'high'])
  expect(routing.safeParse({ op: 'routing', regenerate: true }).success).toBe(false)
  expect(command.safeParse({ op: 'send', id: randomUUID(), text: '评估', evaluation: 'zh' }).success).toBe(false)
  expect((await engine.routing()).initialization?.state).toBe('pending')
  await edit({ action: 'effort', id: 'balanced', duty: 'code', route: dsh, effort: 'off' })
  expect(rank).not.toHaveBeenCalled()
  expect(web).not.toHaveBeenCalled()
  const delay = Promise.withResolvers<void>()
  const run = rank.getMockImplementation()!
  rank.mockImplementationOnce(async r => { await delay.promise; return run(r) })
  const request = { op: 'evaluate', id: randomUUID(), evaluation: 'zh', text: '内部偏好：请更看重中文写作' } as const
  engine.request(request)
  engine.request(request)
  await wait(() => expect(rank).toHaveBeenCalledOnce())
  expect(rank.mock.calls[0]![0].criteria).toBe(request.text)
  expect(JSON.stringify(web.mock.calls)).not.toContain('内部偏好')
  expect(store.state.tasks?.map(t => t.status)).toEqual(['analyzing'])
  engine.request({ op: 'send', id: randomUUID(), text: '普通消息' })
  await wait(() => expect(inputs).toHaveLength(1))
  expect(inputs[0]).not.toContain('内部偏好')
  delay.resolve()
  await wait(() => expect(store.state.tasks?.[0]?.status).toBe('completed'))
  expect(store.state.entries.filter(e => e.evaluation).map(e => e.state)).toEqual(['handled', 'notice'])
  expect(store.state.threads).toHaveLength(0)
  expect((await engine.routing()).duties!.balanced!.find(d => d.id === 'code')!.efforts?.[routeKey(dsh)]).toBe('off')
  engine.request({ op: 'send', id: randomUUID(), text: '后续消息' })
  await wait(() => expect(inputs).toHaveLength(2))
  expect(inputs[1]).not.toMatch(/内部偏好|手动设置未改动/u)
  expect(rank).toHaveBeenCalledOnce()
})

it('keeps a failed or interrupted evaluation retryable without launching it on restart', async () => {
  const { root, engine, rank, store } = setup()
  const id = randomUUID()
  rank.mockRejectedValueOnce(new Error('offline'))
  engine.request({ op: 'evaluate', id, text: 'prioritize latency', evaluation: 'en' })
  await wait(() => expect(store.state.tasks?.[0]?.status).toBe('blocked'))
  rank.mockImplementationOnce(() => new Promise(() => {}))
  engine.request({ op: 'retry', id })
  await wait(() => expect(rank).toHaveBeenCalledTimes(2))
  await engine.dispose()
  const restored = setup(root)
  expect(restored.store.state.tasks?.[0]).toMatchObject({ status: 'blocked', reason: expect.stringContaining('interrupted') })
  expect(restored.rank).not.toHaveBeenCalled()
  restored.engine.request({ op: 'retry', id })
  await wait(() => expect(restored.store.state.tasks?.[0]?.status).toBe('completed'))
  expect(restored.store.state.entries.at(-1)?.text).toContain('Evaluated')
  expect(restored.inputs).toHaveLength(0)
})

it('never cancels a manual evaluation on preview, even when a preview temporarily sees a different catalog', async () => {
  const { engine, list, rank, store } = setup()
  const gate = Promise.withResolvers<void>()
  const run = rank.getMockImplementation()!
  rank.mockImplementationOnce(async request => { await gate.promise; return run(request) })
  const id = randomUUID()
  engine.request({ op: 'evaluate', id, evaluation: 'zh', text: '按职责评估' })
  await wait(() => expect(rank).toHaveBeenCalledOnce())
  const row = list.pop()!
  expect((await engine.routing()).initialization?.state).toBe('pending')
  list.push(row)
  expect((await engine.routing()).initialization?.state).toBe('ranking')
  expect(engine.view().evaluationProgress).toEqual({ id, batch: 1, batches: 1 })
  gate.resolve()
  await wait(() => expect(store.state.tasks?.[0]?.status).toBe('completed'))
  expect(engine.view().evaluationProgress).toBeUndefined()
  expect(rank).toHaveBeenCalledOnce()
})

it('publishes only complete matrices, accepts indexed efforts, and records the failed batch without leaking adapter errors', async () => {
  const { engine, list, rank, store, levels, ready } = setup()
  for (let i = 0; i < 5; i++) list.push({ ...dsh, provider: `fixture-${i}` })
  levels.set('dsh', ['off', 'high'])
  const cached = await ready()
  expect(rank.mock.calls.map(([request]) => request.rows.length)).toEqual([4, 4])
  const file = join(store.directory, 'worker-priorities.v2.json')
  const old = readFileSync(file, 'utf8')
  const gate = Promise.withResolvers<string>()
  const compact = async (request: Parameters<typeof rank>[0]) => JSON.stringify(request.rows.map(r =>
    [r.i, ...request.duties.map(() => r.efforts ? [83, 72, 61, 1, 0, 0] : [83, 72, 61])]))
  rank.mockImplementation(compact).mockImplementationOnce(compact).mockImplementationOnce(() => gate.promise)
  const id = randomUUID()
  engine.request({ op: 'evaluate', id, evaluation: 'zh', text: '优先考虑延迟' })
  await wait(() => expect(engine.view().evaluationProgress).toEqual({ id, batch: 2, batches: 2 }))
  expect(readFileSync(file, 'utf8')).toBe(old)
  gate.reject(new Error('ETIMEDOUT PRIVATE_DATA'))
  await wait(() => expect(store.state.tasks?.[0]?.status).toBe('blocked'))
  expect(store.state.tasks![0]!.reason).toMatch(/第 2\/2 批.*超时.*设置未变/u)
  expect(readFileSync(file, 'utf8')).toBe(old)
  expect((await engine.routing()).snapshot).toBe(cached.snapshot)
  const log = readFileSync(join(store.directory, 'router.session.jsonl'), 'utf8').trim()
  expect(log).not.toContain('PRIVATE_DATA')
  expect(JSON.parse(log.split('\n').at(-1)!)).toMatchObject({ event: 'failed', batch: 2, batches: 2, reason: 'timeout', manual: true })
  const retry = command.parse({ op: 'evaluate', id: randomUUID(), replaces: id, evaluation: 'zh', text: '修改偏好' })
  engine.request(retry)
  engine.request(retry)
  await wait(() => expect(store.state.tasks?.map(t => t.status)).toEqual(['dismissed', 'completed']))
  expect(rank).toHaveBeenCalledTimes(6)
  const page = await engine.routing()
  expect(page.duties!.balanced!.find(d => d.id === 'code')!.recommended?.[routeKey(dsh)]).toBe('off')
  expect(page.duties!.smart!.find(d => d.id === 'code')!.recommended?.[routeKey(dsh)]).toBe('high')
  expect(store.state.threads).toHaveLength(0)
})

it.each([['', '空响应'], ['bad', '格式'], ['[]', '完整'], ['[[0,[80,75,50,99,0,0]]]', '完整']])(
  'gives a specific receipt for an invalid evaluation (%s) without a paid retry', async (response, cause) => {
    const { engine, rank, store, levels } = setup()
    levels.set('dsh', ['off', 'high'])
    rank.mockResolvedValue(response)
    engine.request({ op: 'evaluate', id: randomUUID(), evaluation: 'zh', text: '测试' })
    await wait(() => expect(store.state.tasks?.[0]?.status).toBe('blocked'))
    expect(store.state.tasks![0]!.reason).toContain(cause)
    expect((await engine.routing(true)).initialization?.state).toBe('fallback')
    expect(rank).toHaveBeenCalledOnce()
  },
)

it('uses independent batch deadlines and detaches a hung batch without publishing partial scores', async () => {
  const { engine, list, rank, store, levels } = setup()
  for (let i = 0; i < 5; i++) list.push({ ...dsh, provider: `fixture-${i}` })
  levels.set('dsh', ['off', 'high'])
  const clocks: AbortController[] = []
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
    const clock = new AbortController()
    clocks.push(clock)
    return clock.signal
  })
  try {
    const run = rank.getMockImplementation()!
    let first: AbortController
    rank.mockImplementationOnce(async request => { first = clocks.at(-1)!; return run(request) })
    rank.mockImplementationOnce(() => new Promise(() => {}))
    engine.request({ op: 'evaluate', id: randomUUID(), evaluation: 'en', text: 'test' })
    await wait(() => expect(rank).toHaveBeenCalledTimes(2))
    expect(clocks.at(-1)).not.toBe(first!)
    first!.abort()
    await engine.routing()
    expect(store.state.tasks?.[0]?.status).toBe('analyzing')
    clocks.at(-1)!.abort(new DOMException('deadline', 'TimeoutError'))
    await wait(() => expect(store.state.tasks?.[0]?.reason).toMatch(/Batch 2\/2:.*exceeded 2 seconds/))
    expect((await engine.routing()).duties!.balanced!.every(d => !d.calibrated)).toBe(true)
  } finally { timeout.mockRestore() }
})

const timer = { name: '每周进度', instruction: '提醒我检查进度', spec: { kind: 'timer', cron: '0 9 * * 1', zone: 'Asia/Shanghai' } }
const configTools = ['read_config', 'write_config', 'edit_strategy', 'register_trigger', 'manage_trigger']

type Call = [string, Record<string, unknown>]
function controlTurns(port: RouterPort, respond: (index: number, messages: string[]) => Call[] | string) {
  let index = 0
  port.inferTurn = async req => {
    const step = index++
    if (!step) {
      expect(req.tools.map(t => t.name)).toEqual(expect.arrayContaining(configTools))
      expect(req.system).toContain('recover the full plan')
    }
    const result = respond(step, req.messages.filter(m => m.role === 'tool' || m.role === 'user').map(m => JSON.stringify(m)))
    const text = typeof result === 'string' ? result : ''
    const toolCalls = typeof result === 'string' ? [] : result.map(([name, args], i) => ({ id: ToolCallId(`call-${step}-${i}`), name, arguments: args }))
    return { text, toolCalls, message: createAssistantMessage({ source: { model: req.model, provider: req.provider },
      content: text ? [{ type: 'text', text }] : toolCalls.map(call => ({ type: 'tool-call' as const, ...call, arguments: JSON.stringify(call.arguments) })) }) }
  }
}
const resultAt = (messages: string[], i: number) => JSON.parse(JSON.parse(messages[i]!).content[0].text)

it('stages a long proposal, edits multiple profiles and duties, reads the draft, then persists the real order and effort with a named trigger', async () => {
  const { engine, ready, store, port, levels, root } = setup(undefined, 6)
  levels.set('codex', ['low', 'high'])
  levels.set('dsh', ['off', 'high'])
  const before = await ready()
  const previous = randomUUID(), id = randomUUID()
  store.commit(s => s.entries.push({ id: previous, source: 'router', state: 'notice', at: Date.now(), text: '建议'.repeat(350) + '完整方案末尾' }))
  let triggerId: string | undefined
  controlTurns(port, (step, messages) => {
    if (!step) {
      expect(messages[0]).not.toContain('完整方案末尾')
      return [['read_config', { section: 'plan', entry: previous }], ['read_config', { section: 'routes', duty: 'code' }]]
    }
    if (step === 1) {
      expect(resultAt(messages, 1).text).toContain('完整方案末尾')
      const rows: { worker: string; route: string; efforts: string[] }[] = resultAt(messages, 2).items
      const first = rows.find(c => c.worker === 'codex')!, second = rows.find(c => c.worker === 'dsh')!
      expect(first.efforts).toEqual(['low', 'high'])
      return [['write_config', { workers: 5, router: second.route, effort: 'high', priorities: [
        { profile: 'balanced', duties: ['code', 'research', 'data', 'general'], order: [first.route, second.route],
          overrides: [{ route: first.route, effort: 'low' }] },
        { profile: 'smart', duties: ['writing'], order: [second.route], overrides: [{ route: first.route, skip: true }] },
      ] }], ['register_trigger', timer], ['read_config', { section: 'routes', duty: 'code' }], ['read_config', { section: 'triggers' }]]
    }
    expect(store.state.config?.workers).toBeUndefined()
    expect(store.state.rules).toHaveLength(0)
    expect(resultAt(messages, 5)).toMatchObject({ staged: true, items: [expect.objectContaining({ worker: 'codex', effort: 'low' }),
      expect.objectContaining({ worker: 'dsh' }), expect.objectContaining({ worker: 'claude' })] })
    triggerId = resultAt(messages, 4).preview.id
    expect(resultAt(messages, 6).items[0]).toMatchObject({ id: triggerId, enabled: true, name: timer.name })
    return '已按方案设置，并添加每周进度提醒。'
  })
  engine.request({ op: 'send', id, text: '按刚才的方案应用，并添加每周进度提醒。' })
  await wait(() => expect(store.state.entries.find(e => e.id === id)?.state).toBe('handled'))
  const saved = ledger.parse(JSON.parse(readFileSync(join(root, 'pulse', 'state.v1.json'), 'utf8')))
  expect(saved.entries.find(e => e.id === id)?.receipts).toEqual(['write_config', 'register_trigger'])
  expect(saved.config).toMatchObject({ workers: 5, harness: 'dsh', model: flash, effort: 'high' })
  expect(saved.rules).toMatchObject([{ id: triggerId, name: timer.name, source: 'timer', mode: 'notify', enabled: true, due: expect.any(Number) }])
  expect(saved.threads).toHaveLength(0)
  const after = await engine.routing()
  for (const duty of ['code', 'research', 'data', 'general']) {
    const row = after.duties!.balanced!.find(d => d.id === duty)!
    expect(row.order).toEqual([codex, dsh, claude].map(routeKey))
    expect(row.efforts?.[routeKey(codex)]).toBe('low')
  }
  expect(after.duties!.smart!.find(d => d.id === 'writing')?.skip).toEqual([routeKey(codex)])
  expect(after.duties!.efficient).toEqual(before.duties!.efficient)
  const prepared = prioritize(await port.prepare(saved.config), saved, after)
  const code = prepared.duties!.find(d => d.id === 'code')!
  expect(dutyChoices(code, prepared.routes, prepared.hints)[0]?.route).toEqual({ ...codex, effort: 'low' })
})

it('exposes only issued config references, preserves atomicity on unsupported effort and discards an optimistic answer', async () => {
  const { engine, store, port, ready } = setup(undefined, 5)
  await ready()
  controlTurns(port, (step, messages) => {
    if (!step) return [['register_trigger', timer], ['write_config', { router: 'r1' }], ['read_config', { section: 'routes' }]]
    if (step === 1) {
      expect(resultAt(messages, 2).error).toContain('read_config')
      return [['write_config', { workers: 7, priorities: [{ profile: 'balanced', duties: ['code'], order: ['r1'], overrides: [{ route: 'r1', effort: 'invalid' }] }] }]]
    }
    expect(resultAt(messages, 4).error).toContain('Unsupported Worker effort')
    return '已经修改成功'
  })
  engine.request({ op: 'send', id: randomUUID(), text: '设置路由并添加提醒' })
  await wait(() => expect(store.state.entries[0]?.state).toBe('failed'))
  expect(store.state.rules).toHaveLength(0)
  expect(store.state.config).toBeUndefined()
  expect(store.state.entries).toHaveLength(1)
  expect(store.state.entries[0]?.receipts).toBeUndefined()
  expect(store.state.entries[0]?.failure).toContain('Unsupported Worker effort')
})

it('keeps strategy edits on the draft when the panel opens and rejects an obsolete catalog before saving', async () => {
  const { engine, ready, store, port } = setup(undefined, 6)
  await ready()
  controlTurns(port, (step, messages) => {
    if (!step) return [['edit_strategy', { action: 'create', source: 'balanced', name: '项目专用' }]]
    if (step === 1) {
      const id = resultAt(messages, 1).preview.id
      return [['edit_strategy', { action: 'addDuty', id, name: '巡检', description: '日常检查' }],
        ['edit_strategy', { action: 'select', id }], ['read_config', { section: 'overview' }]]
    }
    expect(resultAt(messages, 4).duties).toContainEqual(expect.objectContaining({ name: '巡检' }))
    expect(resultAt(messages, 4).active).toBe(resultAt(messages, 1).preview.id)
    engine.modelsChanged()
    return '已保存项目专用策略'
  })
  engine.request({ op: 'send', id: randomUUID(), text: '创建项目专用策略' })
  await wait(() => expect(store.state.entries[0]?.failure).toContain('Model list changed'))
  expect(store.state.config).toBeUndefined()
})

it('edits priorities through the external JSON loop, assigns receipts to the requesting messages and retries a rejected batch without side effects', async () => {
  const { engine, store, port, ready, levels } = setup(undefined, 5)
  levels.set('codex', ['low', 'high'])
  await ready()
  const first = randomUUID(), second = randomUUID()
  const prepare = port.prepare
  port.prepare = async config => ({ ...await prepare(config), harness: 'codex', provider: '', model: codex.model })
  let steps = 0
  port.infer = async (_p, _m, system, raw) => {
    expect(system).toContain('write_config(')
    const input = JSON.parse(raw)
    if (++steps === 1) return JSON.stringify({ done: false, actions: [{ op: 'read_config', section: 'routes', query: 'codex' }] })
    expect(store.state.rules).toHaveLength(0)
    expect(store.state.config).toBeUndefined()
    if (steps === 3) expect(input.results.at(-1).rejected).toContain('Unsupported Worker effort')
    const route = input.results[0].items[0].route
    return JSON.stringify({ done: true, actions: [
      { op: 'register_trigger', event: second, ...timer },
      { op: 'write_config', event: first, router: route, effort: 'low', preferences: [{ route, action: 'prefer' }],
        priorities: [{ profile: 'efficient', duties: ['writing'], order: [route], overrides: [{ route, effort: steps === 2 ? 'invalid' : 'high' }] }] },
      { op: 'reply', text: '已更新优先级，也添加了提醒' },
    ] })
  }
  engine.request({ op: 'send', id: first, text: '改写作配置' })
  engine.request({ op: 'send', id: second, text: '添提醒' })
  await wait(() => expect(store.state.entries.slice(0, 2).map(e => e.state)).toEqual(['handled', 'handled']))
  expect(steps).toBe(3)
  expect(store.state.rules).toHaveLength(1)
  expect(store.state.config).toMatchObject({ harness: 'codex', model: codex.model, effort: 'low', preferences: [{ ...codex, action: 'prefer' }] })
  expect(store.state.duties!.efficient!.find(d => d.id === 'writing')?.efforts).toEqual({ [routeKey(codex)]: 'high' })
  expect(store.state.entries.slice(0, 2).map(e => e.receipts)).toEqual([['write_config'], ['register_trigger']])
})

it('never advertises configuration controls on worker inquiries, notifications, or a resumed task', () => {
  for (const mode of ['worker_ask', 'notify', 'user'] as const) {
    const tools = buildRouterToolSchemas({ mode, allowReads: true, workerFeedback: true, allowControls: mode !== 'user' })
    expect(tools.filter(t => configTools.includes(t.name))).toEqual([])
  }
  const final = buildRouterToolSchemas({ mode: 'user', allowReads: false }).map(t => t.name)
  expect(final).not.toContain('read_config')
  expect(final).toEqual(expect.arrayContaining(configTools.slice(1)))
})
