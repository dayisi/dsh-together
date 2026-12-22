import { scriptedSession } from './pulse-native-fixture.ts'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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
function setup(dir?: string) {
  const root = dir ?? mkdtempSync(join(tmpdir(), 'pulse-policy-'))
  const store = openPulseStore(root)
  const ext = new PulseExtensions()
  const list = [dsh, codex, claude] as PulseRoute[]
  const levels = new Map<string, string[]>()
  type Model = { route: string; worker: string; canonical?: string; efforts?: string[] }
  type Role = { name: string; description: string; ref: string; modes: string[] }
  const rank = vi.fn(async (request: { catalogDate: string; criteria: string; rows: Model[]; duties: Role[]; web?: object }) => {
    const recommendations = request.duties.map(({ name, ref, modes }) => {
      const balanced = name === 'Routine work' ? 'dsh' : name === 'Software development' ? 'codex' : 'claude'
      return { duty: ref, ...Object.fromEntries(modes.map(mode => {
        const first = mode === 'smart' ? 'codex' : mode === 'efficient' ? 'dsh' : balanced
        const high = mode === 'smart' || (mode === 'balanced' && name === 'Software development')
        const ordered = [...request.rows].sort((a, b) => Number(b.worker === first) - Number(a.worker === first))
        return [mode, ordered.map(r => r.efforts ? `${r.route}:${r.efforts.at(high ? -1 : 0)}` : r.route)]
      })) }
    })
    return JSON.stringify({ done: true, actions: [{ op: 'recommend_routes', recommendations }, { op: 'reply', text: '按职责推荐' }] })
  })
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
    runSession: scriptedSession(async (raw, { model, system }) => {
      expect(model).toBe(flash)
      const input = JSON.parse(raw)
      if (input.inbox[0]?.source === 'system') {
        expect(system).toContain('recommend_routes')
        const rows: Model[] = input.models.items
        const actions = rows.filter(r => r.canonical).map(r => ({ op: 'research_model', route: r.route }))
        if (actions.length && !input.results.length) return JSON.stringify({ done: false, actions })
        return rank({ rows, duties: input.duties.items, web: input.results.find((r: { available: boolean }) => r.available),
          criteria: input.inbox[0].text, catalogDate: input.catalogDate })
      }
      inputs.push(raw)
      return JSON.stringify({ done: true, actions: [{ op: 'reply', text: '已收到' }] })
    }),
  }
  ext.registerTrigger({ id: 'user', description: 'user' })
  const engine = new PulseEngine(store, ext, port, { workers: 1, batchMs: 2, timeoutMs: 2000 })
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

const refresh = (text = '重新评估') => ({ op: 'trigger_system', systemEvent: 'evaluate_routes', language: 'zh', id: randomUUID(), text } as const)

it('queues one initialization event and reuses each catalog after a reorder and a restart', async () => {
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
  const log = readFileSync(join(root, 'pulse/router.session.jsonl'), 'utf8')
  expect(log).toContain('initialize_routes')
  expect(log).toContain('recommend_routes')
  expect(log).not.toMatch(/Calibrate|worker-priorities/)
  expect(restored.store.state.entries.filter(e => e.source === 'system')).toHaveLength(2)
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
  await wait(() => expect(prepare).toHaveBeenCalledTimes(7))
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
  rank.mockResolvedValue(JSON.stringify({ done: true, actions: [{ op: 'reply', text: '已更新' }] }))
  engine.request(refresh())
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

it('does not publish late results after a model change during a system event', async () => {
  const { engine, rank, list, store } = setup()
  const old = Promise.withResolvers<string>()
  rank.mockImplementationOnce(() => old.promise)
  engine.request(refresh())
  await wait(() => expect(rank).toHaveBeenCalledOnce())
  list.pop()
  engine.modelsChanged()
  old.resolve(JSON.stringify({ done: true, actions: [{ op: 'recommend_routes', recommendations: [{ duty: 'd1', smart: ['r1'] }] }] }))
  await wait(() => expect(store.state.entries[0]).toMatchObject({ state: 'failed', failure: expect.stringContaining('已变更') }))
  expect((await engine.routing()).initialization?.state).toBe('pending')
  await engine.routing(true)
  await wait(() => expect(engine.view().priorityVersion).toBe(2))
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
  expect(rank.mock.calls.at(-1)?.[0].duties).toMatchObject([{ name: first.name, description: first.description, modes: ['balanced'] }])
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

for (const harness of ['dsh', 'codex'] as const) it(`routes two tasks in one ${harness} session via distinct duty indices, then reviews within the original role`, async () => {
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
  const prepare = port.prepare
  port.prepare = async (...args) => ({ ...await prepare(...args), harness, ...(harness === 'codex' && { model: codex.model, provider: '' }) })
  port.runSession = async req => {
    expect(req.harness).toBe(harness)
    for (const { op, ...args } of plan(req.input)) {
      expect((await req.execute(op === 'start' ? 'start_thread' : op, args)).isError).not.toBe(true)
    }
    return '已安排'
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
  port.runSession = scriptedSession(raw => {
    const data = JSON.parse(raw)
    if (data.evidence) return JSON.stringify({ op: 'accept_task', id: data.id, reason: '已核对' })
    seen.push(raw)
    if (seen.length === 1) return JSON.stringify({ done: false, actions: [
      { op: 'models', duty: 'writing' }, { op: 'models', duty: 'code', offset: 1 },
    ] })
    if (seen.length === 2) return JSON.stringify({ done: false, actions: [{ op: 'start', title: '撰稿', duty: 'writing', ids: [id], route: data.routes.find((r: PulseRoute) => r.worker === 'dsh').i }] })
    const route = data.results[0].routes[0].i
    return JSON.stringify({ done: true, actions: [{ op: 'start', title: '撰稿', duty: 'writing', ids: [id], route }, { op: 'reply', text: '已安排' }] })
  })
  engine.request({ op: 'send', id, project: 'p', text: '写一篇介绍' })
  await wait(() => expect(store.state.tasks?.[0]?.status).toBe('completed'))
  const results = JSON.parse(seen[1]!).results
  expect(results[0]).toMatchObject({ duty: 'writing', total: 2, routes: [{ worker: 'claude', priority: 1, smartPriority: 2 }, { worker: 'codex', priority: 2, smartPriority: 1 }] })
  expect(results[1]).toMatchObject({ duty: 'code', offset: 1, total: 3 })
  expect(JSON.parse(seen[2]!).results.at(-1).error).toContain('unavailable for this duty')
  expect(store.state.threads.map(t => t.route.worker)).toEqual(['claude'])
})

it('repairs just the damaged duty and mode after an out-of-range cached recommendation', async () => {
  const { root, ready, store } = setup()
  await ready()
  const file = join(store.directory, 'worker-priorities.v2.json')
  const cache: { picks: Record<string, { index: number }[]> }[] = JSON.parse(readFileSync(file, 'utf8'))
  const picks = cache[0]!.picks
  picks[Object.keys(picks).find(k => k.endsWith(':balanced'))!]![0]!.index = 99
  writeFileSync(file, JSON.stringify(cache))
  const reopened = setup(root)
  const preview = await reopened.engine.routing()
  expect(preview.initialization?.state).toBe('pending')
  expect(preview.duties!.balanced!.filter(d => !d.calibrated)).toHaveLength(1)
  expect(reopened.rank).not.toHaveBeenCalled()
  expect((await reopened.ready()).initialization?.state).toBe('ready')
  expect(reopened.rank.mock.calls[0]![0].duties).toMatchObject([{ modes: ['balanced'] }])
})

it('includes new enabled custom duties without activating the strategy, but never evaluates disabled ones', async () => {
  const { engine, ready, edit, rank } = setup()
  await ready()
  const id = randomUUID(), duty = randomUUID()
  await edit({ action: 'create', id, name: '客户项目' })
  await edit({ action: 'addDuty', id, duty, name: '客户访谈', description: '对话情感分析' })
  expect((await engine.routing()).initialization?.state).toBe('pending')
  await edit({ action: 'enable', id, enabled: false })
  engine.request(refresh())
  await wait(() => expect(engine.view().priorityVersion).toBe(2))
  expect(rank.mock.calls.at(-1)![0].duties).toHaveLength(7)
  await edit({ action: 'enable', id, enabled: true })
  await engine.routing(true)
  await wait(() => expect(engine.view().priorityVersion).toBe(3))
  expect(rank.mock.calls.at(-1)![0].duties).toMatchObject([{ name: '客户访谈', description: '对话情感分析', modes: ['balanced'] }])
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

it('protects the permanent system source and rejects event fields on ordinary messages', () => {
  const { engine, ext, store } = setup()
  const req = refresh()
  expect(ext.triggers.filter(t => t.id === 'system')).toHaveLength(1)
  expect(engine.view().sources).not.toContain('system')
  expect(() => ext.registry.registerTrigger({ id: 'system', description: 'fake' })).toThrow('protected')
  expect(() => Reflect.apply(ext.registry.notify, undefined, ['system', req])).toThrow('protected')
  for (const patch of [{ project: 'p' }, { task: 'a' }, { thread: 'a' }, { systemEvent: 'initialize_routes' }, { op: 'send' }]) {
    expect(command.safeParse({ ...req, ...patch }).success).toBe(false)
  }
  for (const extra of [{ replaces: 'bad' }, { systemEvent: 'evaluate_routes' }, { evaluation: 'zh' }]) {
    expect(command.safeParse({ op: 'send', id: req.id, text: req.text, ...extra }).success).toBe(false)
  }
  expect(routing.safeParse({ op: 'routing', regenerate: true }).success).toBe(false)
  expect(store.state.entries).toHaveLength(0)
})

it('keeps manual efforts and orders, marks the event and receipt, and never creates a user task', async () => {
  const { engine, inputs, rank, web, store, levels, edit } = setup()
  levels.set('dsh', ['off', 'high'])
  expect((await engine.routing()).initialization?.state).toBe('pending')
  await edit({ action: 'effort', id: 'balanced', duty: 'code', route: dsh, effort: 'off' })
  await edit({ action: 'move', id: 'balanced', duty: 'code', route: claude, position: 0 })
  await edit({ action: 'skip', id: 'balanced', duty: 'code', route: codex, skip: true })
  expect(rank).not.toHaveBeenCalled()
  expect(web).not.toHaveBeenCalled()
  const req = refresh('内部偏好：请更看重中文写作')
  engine.request(command.parse(req))
  engine.request(req)
  expect(store.state.entries).toMatchObject([{ id: req.id, source: 'system', triggerId: 'system', systemEvent: 'evaluate_routes', state: 'pending' }])
  await wait(() => expect(store.state.entries[0]?.state).toBe('handled'))
  expect(rank).toHaveBeenCalledOnce()
  expect(rank.mock.calls[0]![0].criteria).toBe(req.text)
  expect(JSON.stringify(web.mock.calls)).not.toContain('内部偏好')
  expect(store.state.tasks ?? []).toEqual([])
  expect(store.state.threads).toEqual([])
  expect(store.state.entries).toMatchObject([{ source: 'system' }, { source: 'router', responseTo: req.id, text: expect.stringContaining('21/21') }])
  const code = (await engine.routing()).duties!.balanced!.find(d => d.id === 'code')!
  expect(code.efforts?.[routeKey(dsh)]).toBe('off')
  expect(code.order[0]).toBe(routeKey(claude))
  expect(code.skip).toEqual([routeKey(codex)])
  engine.request({ op: 'send', id: randomUUID(), text: '后续消息' })
  await wait(() => expect(inputs).toHaveLength(1))
  expect(inputs[0]).not.toMatch(/内部偏好|手动设置未改动/u)
  expect(rank).toHaveBeenCalledOnce()
})

it('yields to a user message and never applies the interrupted result', async () => {
  const { engine, store, rank, inputs } = setup()
  const late = Promise.withResolvers<string>()
  rank.mockImplementationOnce(() => late.promise)
  const request = refresh('内部偏好')
  engine.request(request)
  await wait(() => expect(rank).toHaveBeenCalledOnce())
  engine.request({ op: 'send', id: randomUUID(), text: '普通消息' })
  await wait(() => expect(inputs).toHaveLength(1))
  expect(inputs[0]).not.toContain('内部偏好')
  await wait(() => expect(store.state.entries[0]!.state).toBe('handled'))
  late.resolve('[]')
  expect(rank).toHaveBeenCalledTimes(2)
  expect(store.state.entries.filter(e => e.source === 'system')).toHaveLength(1)
  expect(store.state.entries.filter(e => e.responseTo === request.id)).toHaveLength(1)
  expect(engine.view().priorityVersion).toBe(1)
})

it('supersedes an automatic event with an explicit one rather than publishing two results', async () => {
  const { engine, rank, store } = setup()
  const old = Promise.withResolvers<string>()
  rank.mockImplementationOnce(() => old.promise)
  await engine.routing(true)
  await wait(() => expect(rank).toHaveBeenCalledOnce())
  engine.request(refresh('人工申请'))
  await wait(() => expect(store.state.entries.at(-1)?.source).toBe('router'))
  old.resolve('[]')
  expect(store.state.entries).toMatchObject([{ systemEvent: 'initialize_routes', state: 'ignored' },
    { systemEvent: 'evaluate_routes', state: 'handled' }, { state: 'notice' }])
  expect(engine.view().priorityVersion).toBe(1)
  expect(rank.mock.calls[1]![0].criteria).toBe('人工申请')
})

it('does not repeatedly schedule the same missing modes after a partial choice, even on restart', async () => {
  const { engine, rank, root, ready } = setup()
  rank.mockResolvedValueOnce(JSON.stringify({ done: true, actions: [{ op: 'recommend_routes', recommendations: [{ duty: 'd1', smart: ['r1'] }] }] }))
  const page = await ready()
  expect(page.initialization?.state).toBe('fallback')
  expect(page.duties!.smart![0]!.calibrated).toBe(true)
  expect(page.duties!.balanced![0]!.calibrated).toBe(false)
  await engine.dispose()
  const restored = setup(root)
  expect((await restored.engine.routing(true)).initialization?.state).toBe('fallback')
  expect(restored.store.state.entries.filter(e => e.source === 'system')).toHaveLength(1)
  await restored.edit({ action: 'addDuty', id: 'balanced', name: '额外职责', description: '处理新增需求', duty: randomUUID() })
  expect((await restored.ready()).initialization?.state).toBe('ready')
  expect(restored.rank.mock.calls[0]![0].duties.find(d => d.name === 'Routine work')?.modes).toEqual(['balanced', 'efficient'])
})

it('validates catalog references against pages actually seen during this system event', async () => {
  const { engine, list, port, store, edit } = setup()
  for (let i = 0; i < 12; i++) list.push({ ...dsh, provider: `private-${i}` })
  for (let i = 0; i < 6; i++) await edit({ action: 'addDuty', id: 'balanced', name: `职责${i}`, description: `新增${i}`, duty: randomUUID() })
  const prepare = vi.spyOn(port, 'prepare')
  port.runSession = scriptedSession(raw => {
    const { results, models, duties } = JSON.parse(raw)
    expect([models.nextOffset, duties.nextOffset]).toEqual([12, 12])
    expect(raw).not.toContain('private-')
    const recommendation = (duty: string, route: string) => ({ op: 'recommend_routes', recommendations: [{ duty, balanced: [route] }] })
    if (!results.length) return JSON.stringify({ done: false, actions: [recommendation('d13', models.items[0].route)] })
    if (results.length === 1) {
      expect(results[0].error).toContain('offered duty')
      return JSON.stringify({ done: false, actions: [{ op: 'read_route_catalog', section: 'duties', offset: 12 },
        { op: 'read_route_catalog', section: 'models', offset: 12 }] })
    }
    expect(results[1].items[0].ref).toBe('d13')
    expect(results[2].items).toHaveLength(3)
    return JSON.stringify({ done: true, actions: [recommendation('d13', results[2].items[0].route)] })
  })
  engine.request(refresh())
  await wait(() => expect(store.state.entries[0]?.state).toBe('handled'))
  expect(prepare.mock.calls[0]?.[2]).toBe(true)
  expect((await engine.routing()).duties!.balanced!.find(d => d.name === '职责5')?.calibrated).toBe(true)
})

it('requires explicit re-editing after failure or restart and replaces only failed assessments', async () => {
  const { root, engine, rank, store } = setup()
  const req = { ...refresh('prioritize latency'), language: 'en' } as const
  rank.mockRejectedValueOnce(new Error('provider secret'))
  engine.request(req)
  await wait(() => expect(store.state.entries[0]).toMatchObject({ state: 'failed', failure: expect.stringContaining('did not finish') }))
  expect(JSON.stringify(engine.view())).not.toContain('provider secret')
  expect(() => engine.request({ op: 'retry', id: req.id })).toThrow('Reopen')
  rank.mockImplementationOnce(() => new Promise(() => {}))
  const next = { ...req, id: randomUUID(), replaces: req.id }
  engine.request(next)
  await wait(() => expect(rank).toHaveBeenCalledTimes(2))
  await engine.dispose()
  const restored = setup(root)
  expect(restored.store.state.entries).toMatchObject([{ state: 'ignored' }, { state: 'failed', failure: expect.stringContaining('interrupted') }])
  expect(restored.rank).not.toHaveBeenCalled()
  expect(() => restored.engine.request({ ...next, id: randomUUID() })).toThrow('Inbox changed')
  restored.engine.request({ ...req, id: randomUUID(), replaces: next.id })
  await wait(() => expect(restored.store.state.entries.at(-1)?.text).toContain('Updated'))
  expect(restored.inputs).toHaveLength(0)
  expect(restored.store.state.tasks ?? []).toEqual([])
})

const timer = { name: '每周进度', instruction: '提醒我检查进度', spec: { kind: 'timer', cron: '0 9 * * 1', zone: 'Asia/Shanghai' } }
const configTools = ['read_config', 'write_config', 'edit_strategy', 'register_trigger', 'manage_trigger']

type Call = [string, Record<string, unknown>]
function controlTurns(port: RouterPort, respond: (index: number, messages: string[]) => Call[] | string) {
  port.runSession = async req => {
    expect(req.tools.map(t => t.name)).toEqual(expect.arrayContaining(configTools))
    expect(req.system).toContain('recover the full plan')
    expect(req.tools.map(t => t.name)).not.toContain('evaluate_routes')
    const messages = [req.input]
    for (let step = 0; step < 10; step++) {
      const calls = respond(step, messages)
      if (typeof calls === 'string') return calls
      for (const [name, args] of calls) messages.push(JSON.stringify((await req.execute(name, args)).result))
    }
    throw new Error('Unfinished test script')
  }
}
const resultAt = (messages: string[], i: number) => JSON.parse(messages[i]!)

it('uses the regular native tool loop and streams actual tool steps before committing', async () => {
  const { engine, store, port, web, rank } = setup()
  const gate = Promise.withResolvers<void>()
  const lookup = web.getMockImplementation()!
  web.mockImplementationOnce(async args => { await gate.promise; return lookup(args) })
  const req = refresh()
  const seen: string[][] = []
  port.runSession = async turn => {
    seen.push(turn.tools.map(t => t.name))
    const data = JSON.parse(turn.input)
    expect(data.inbox).toEqual([{ source: 'system', event: req.systemEvent, language: 'zh', id: req.id, text: req.text }])
    expect(turn.input).not.toMatch(/private-gateway|Private project|secret/)
    const route = data.models.items.find((item: { worker: string }) => item.worker === 'dsh').route
    const duty = data.duties.items[0].ref
    const [, research] = await Promise.all([turn.execute('read_route_catalog', { section: 'duties' }), turn.execute('research_model', { route })])
    expect(JSON.stringify(research)).toContain('Public references')
    expect(JSON.stringify(research)).not.toContain('javascript:')
    const submitted = await turn.execute('recommend_routes', { recommendations: [{ duty, balanced: [route] }] })
    expect(submitted.result).toEqual({ staged: 1, recommended: 1, total: 21 })
    return '按需推荐。'
  }
  engine.request(req)
  await wait(() => expect(web).toHaveBeenCalledOnce())
  expect(engine.view().live?.router?.steps.map(s => [s.label, s.state])).toEqual([['read_route_catalog', 'done'], ['research_model', 'running']])
  expect(engine.view().processing).toEqual([req.id])
  expect(engine.view().priorityVersion).toBe(0)
  gate.resolve()
  await wait(() => expect(store.state.entries[0]?.state).toBe('handled'))
  expect(seen).toEqual([['read_route_catalog', 'research_model', 'recommend_routes']])
  const receipt = store.state.entries.at(-1)!
  expect(receipt.process?.steps?.map(s => s.label)).toEqual(seen[0])
  expect(receipt.text).toContain('1/21')
  expect(receipt.text).toContain('按需推荐')
  expect(rank).not.toHaveBeenCalled()
  expect(engine.view().live?.router).toBeUndefined()
})

it.each(['', '我将提交推荐。'])('does not synthesize another turn for a missing recommendation: %s', async text => {
  const { engine, store, port, ready } = setup()
  const before = await ready()
  const run = vi.fn<RouterPort['runSession']>(async req => {
    expect(req).not.toHaveProperty('maxTokens')
    for (let i = 0; i < 12; i++) await req.execute('read_route_catalog', { section: 'models' })
    expect((await req.execute('recommend_routes', { recommendations: [] })).isError).toBe(true)
    return text
  })
  port.runSession = run
  engine.request(refresh())
  await wait(() => expect(store.state.entries.at(-1)?.state).toBe('failed'))
  expect(run).toHaveBeenCalledOnce()
  expect((await engine.routing()).initialization?.updated).toBe(before.initialization?.updated)
})

it('commits valid staged recommendations when the native final text is empty', async () => {
  const { engine, store, port } = setup()
  const run = vi.fn<RouterPort['runSession']>(async req => {
    const route = JSON.parse(req.input).models.items[0].route
    await req.execute('recommend_routes', { recommendations: [{ duty: 'd1', balanced: [route] }] })
    return ''
  })
  port.runSession = run
  engine.request(refresh())
  await wait(() => expect(store.state.entries[0]?.state).toBe('handled'))
  expect(run).toHaveBeenCalledOnce()
  expect(store.state.entries.at(-1)?.text).toContain('1/21')
})

it('does not turn same-text user messages into a manual refresh', async () => {
  const { engine, store, port, rank, ready } = setup()
  await ready()
  rank.mockClear()
  controlTurns(port, () => '可以先看路由页面的职责排序。')
  const id = randomUUID()
  engine.request({ op: 'send', id, text: '请重新评估路由' })
  await wait(() => expect(store.state.entries.find(e => e.id === id)?.state).toBe('handled'))
  expect(store.state.entries.some(e => e.systemEvent === 'evaluate_routes')).toBe(false)
  expect(store.state.entries.at(-1)?.text).toContain('职责排序')
  expect(rank).not.toHaveBeenCalled()
})

it('allows the external Router to repair a rejected recommendation without running other actions', async () => {
  const { engine, store, port, levels, web } = setup()
  levels.set('dsh', ['off', 'high'])
  const prepare = port.prepare
  port.prepare = async config => ({ ...await prepare(config), harness: 'codex', provider: '', model: codex.model })
  const run = vi.fn<RouterPort['runSession']>(async req => {
    expect(req.harness).toBe('codex')
    expect(req.model).toBe(codex.model)
    expect(req.tools.map(t => t.name)).not.toContain('write_config')
    expect((await req.execute('write_config', { workers: 9 })).isError).toBe(true)
    const route = JSON.parse(req.input).models.items.find((m: { worker: string }) => m.worker === 'dsh').route
    for (const [choice, reason] of [['r99', 'available route'], [`${route}:invalid`, 'Unsupported effort']]) {
      const rejected = await req.execute('recommend_routes', { recommendations: [
        { duty: 'd1', smart: [route] }, { duty: 'd1', balanced: [choice] },
      ] })
      expect(JSON.stringify(rejected.result)).toContain(reason)
    }
    await req.execute('recommend_routes', { recommendations: [{ duty: 'd1', balanced: [`${route}:high`] }] })
    return ''
  })
  port.runSession = run
  engine.request(refresh())
  await wait(() => expect(store.state.entries[0]?.state).toBe('handled'))
  expect(run).toHaveBeenCalledOnce()
  expect(web).not.toHaveBeenCalled()
  expect(store.state.entries.at(-1)?.text).toContain('1/21')
  expect(store.state.config).toBeUndefined()
  expect(store.state.threads).toHaveLength(0)
  expect(store.state.tasks ?? []).toEqual([])
  expect((await engine.routing()).duties!.balanced![0]!.recommended?.[routeKey(dsh)]).toBe('high')
})

it('stages a long proposal, edits multiple profiles and duties, reads the draft, then persists the real order and effort with a named trigger', async () => {
  const { engine, ready, store, port, levels, root } = setup()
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
  const { engine, store, port, ready } = setup()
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
  await wait(() => expect(store.state.entries.find(e => e.source === 'user')?.state).toBe('failed'))
  expect(store.state.rules).toHaveLength(0)
  expect(store.state.config).toBeUndefined()
  expect(store.state.entries.filter(e => e.source === 'user')).toHaveLength(1)
  expect(store.state.entries.find(e => e.source === 'user')?.receipts).toBeUndefined()
  expect(store.state.entries.find(e => e.source === 'user')?.failure).toContain('Unsupported Worker effort')
})

it('keeps strategy edits on the draft when the panel opens and rejects an obsolete catalog before saving', async () => {
  const { engine, ready, store, port } = setup()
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
  await wait(() => expect(store.state.entries.find(e => e.source === 'user')?.failure).toContain('Model list changed'))
  expect(store.state.config).toBeUndefined()
})

it('edits priorities through the external native session, assigns receipts to the requesting messages and retries a rejected batch without side effects', async () => {
  const { engine, store, port, ready, levels } = setup()
  levels.set('codex', ['low', 'high'])
  await ready()
  const first = randomUUID(), second = randomUUID()
  const prepare = port.prepare
  port.prepare = async config => ({ ...await prepare(config), harness: 'codex', provider: '', model: codex.model })
  let sessions = 0
  port.runSession = async req => {
    sessions++
    expect(req.tools.map(t => t.name)).toContain('write_config')
    const data = await req.execute('read_config', { section: 'routes', query: 'codex' })
    const route = JSON.parse(JSON.stringify(data.result)).items[0].route
    await req.execute('register_trigger', { event: second, ...timer })
    const write = (effort: string) => req.execute('write_config', { event: first, router: route, effort: 'low', preferences: [{ route, action: 'prefer' }],
      priorities: [{ profile: 'efficient', duties: ['writing'], order: [route], overrides: [{ route, effort }] }] })
    expect(JSON.stringify(await write('invalid'))).toContain('Unsupported Worker effort')
    expect(store.state.rules).toHaveLength(0)
    expect(store.state.config).toBeUndefined()
    expect((await write('high')).isError).not.toBe(true)
    return '已更新优先级，也添加了提醒'
  }
  engine.request({ op: 'send', id: first, text: '改写作配置' })
  engine.request({ op: 'send', id: second, text: '添提醒' })
  await wait(() => expect(store.state.entries.filter(e => e.source === 'user').map(e => e.state)).toEqual(['handled', 'handled']))
  expect(sessions).toBe(1)
  expect(store.state.rules).toHaveLength(1)
  expect(store.state.config).toMatchObject({ harness: 'codex', model: codex.model, effort: 'low', preferences: [{ ...codex, action: 'prefer' }] })
  expect(store.state.duties!.efficient!.find(d => d.id === 'writing')?.efforts).toEqual({ [routeKey(codex)]: 'high' })
  expect(store.state.entries.filter(e => e.source === 'user').map(e => e.receipts)).toEqual([['write_config'], ['register_trigger']])
})

it('never advertises configuration controls on worker inquiries, notifications, or a resumed task', () => {
  for (const mode of ['worker_ask', 'notify', 'user'] as const) {
    const tools = buildRouterToolSchemas({ mode, workerFeedback: true, allowControls: mode !== 'user' })
    expect(tools.filter(t => configTools.includes(t.name))).toEqual([])
  }
  const final = buildRouterToolSchemas({ mode: 'user' }).map(t => t.name)
  expect(final).toContain('read_config')
  expect(final).toEqual(expect.arrayContaining(configTools.slice(1)))
})
