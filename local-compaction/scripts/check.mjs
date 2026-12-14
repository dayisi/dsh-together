// Offline integration checks against the installed official modules, in this process only.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const runtime = resolve(process.argv[2])
const togetherSource = resolve(process.argv[3])
const root = fileURLToPath(new URL('../', import.meta.url))
const artifact = resolve(process.env.COMPACTION_TEST_STAGE ?? join(root, 'artifacts/together'))
const packageRequire = createRequire(join(artifact, 'package.json'))
const backendName = 'dsh-harness-together/compaction-ownership'
const oldDirectory = '/Users/tim/projects/dsh-lab/compaction-ownership/'
const migrationChild = process.env.COMPACTION_TEST_MIGRATION === '1'
if (migrationChild) {
  const deny = path => {
    const value = path instanceof URL ? fileURLToPath(path) : String(path)
    assert(!resolve(value).startsWith(oldDirectory), `Forbidden old companion read: ${value}`)
  }
  for (const name of ['readFileSync', 'readFile']) {
    const original = fs[name]
    fs[name] = function (path, ...args) { deny(path); return original.call(this, path, ...args) }
  }
  const original = fs.promises.readFile
  fs.promises.readFile = function (path, ...args) { deny(path); return original.call(this, path, ...args) }
  syncBuiltinESMExports()
  assert.throws(() => fs.readFileSync(oldDirectory + 'verify-runtime.mjs'), /Forbidden old companion read/)
  await assert.rejects(async () => fs.promises.readFile(oldDirectory + 'runtime-pins.json'), /Forbidden old companion read/)
}
const official = createRequire(join(runtime, 'package.json'))
// Test-only official resolver, never registered in the running application.
let resolving = false
registerHooks({ resolve(specifier, context, next) {
  if (migrationChild) {
    assert(!specifier.includes(oldDirectory), `Forbidden old companion module: ${specifier}`)
    if (specifier.startsWith('.')) assert(!new URL(specifier, context.parentURL).href.includes(oldDirectory), `Forbidden relative companion module: ${specifier}`)
  }
  if (resolving || !specifier.startsWith('@deepseek-ai/')) return next(specifier, context)
  resolving = true
  try { return next(official.resolve(specifier), context) } finally { resolving = false }
} })
const load = name => import(pathToFileURL(official.resolve(name)))
const { Context, Service } = await load('@deepseek-ai/cordis')
const { SessionId } = await load('@deepseek-ai/dsh-session')
const { default: SessionStore } = await load('@deepseek-ai/dsh-session-store')
const { default: SessionData } = await load('@deepseek-ai/dsh-session-data-persisted')
const { default: Projections } = await load('@deepseek-ai/dsh-session-projection')
const { default: TokenMeter } = await load('@deepseek-ai/dsh-token-meter')
const { LlmRuntime, LlmAdapter, LlmError, createUserMessage } = await load('@deepseek-ai/dsh-llm')
const { BasicCompactionEngine: OfficialBackend } = await load('@deepseek-ai/dsh-compaction-basic')
const { createScope } = await load('@deepseek-ai/dsh-scope')
const { agentEvents } = await load('@deepseek-ai/dsh-agent')
const { default: Backend } = await import(pathToFileURL(packageRequire.resolve(backendName)))
const { FederatedHarnessRuntime, DshTurnProjector } = await import(pathToFileURL(packageRequire.resolve('dsh-harness-together')))
const work = await mkdtemp(join(tmpdir(), 'compaction-ownership-check-'))
let passed = 0
const results = []
const ok = (name, evidence) => { passed++; results.push({ name, evidence }); console.log(`PASS ${name}: ${JSON.stringify(evidence)}`) }
const route = { provider: 'offline', model: 'deepseek-v4.1-flash' }
const smallRoute = { provider: 'offline-small', model: 'deepseek-v4.1-flash' }
const user = text => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
class ScriptedModel extends LlmAdapter {
  calls = []
  fail = false
  constructor(window) { super(); this.window = window }
  async resolveModel(provider, model) { return { provider, id: model, name: model, context: { contextWindow: this.window }, defaultMaxTokens: 64 } }
  async *stream(options) {
    this.calls.push({ purpose: options.purpose, sessionId: options.sessionId, signal: options.signal })
    this.onCall?.(options)
    options.signal?.throwIfAborted()
    if (this.fail) throw new Error('offline summary failure')
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Keep the pending fix and its tests.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
async function fixture({ legacy = false, automaticFirst = false, viaLoader = false } = {}) {
  const ctx = new Context()
  await ctx.plugin(SessionData)
  await ctx.plugin(SessionStore)
  await ctx.plugin(Projections)
  await ctx.plugin(TokenMeter)
  const llm = new LlmRuntime(ctx)
  const model = new ScriptedModel(1000)
  const small = new ScriptedModel(950)
  ctx.effect(() => llm.registerAdapter([route.provider], model))
  ctx.effect(() => llm.registerAdapter([smallRoute.provider], small))
  let backend
  const mountBackend = () => ctx.plugin(Object.assign(scope => { backend = new (legacy ? OfficialBackend : Backend)(scope, { headroomTokens: 0, retainTokens: 0, maxTokens: 64 }) }, { inject: Backend.inject }))
  let backendFiber
  if (!automaticFirst) backendFiber = await mountBackend()
  const folder = join(work, `fixture-${Math.random().toString(16).slice(2)}`)
  fs.mkdirSync(folder, { recursive: true })
  if (viaLoader) {
    const { Loader } = await load('@deepseek-ai/cordis-plugin-loader')
    ctx.baseUrl = pathToFileURL(join(artifact, 'package.json')).href
    await ctx.plugin(Loader, { baseUrl: pathToFileURL(join(artifact, 'package.json')).href })
    const host = await ctx.loader.import('dsh-harness-together')
    const backend = await ctx.loader.import(backendName)
    assert.strictEqual(host.FederatedHarnessRuntime, FederatedHarnessRuntime)
    assert.strictEqual(backend.default, Backend)
    const config = { handoffRoot: folder, newConversationDefaults: { harness: 'dsh', mode: 'default' }, handoff: { injectNotesSkill: false, injectUnifiedSkill: false } }
    for (const id of ['codex', 'claude', 'zcode', 'copilot', 'opencode', 'antigravity', 'cursor', 'grok']) config[id] = { enabled: false }
    await ctx.loader.root.update([
      { id: 'dsh-harness-together-permission-preset', name: 'dsh-harness-together/permission-preset' },
      { id: 'dsh-harness-together', name: 'dsh-harness-together', config },
    ])
    await ctx.loader.await()
    assert(ctx.get('federatedHarness') instanceof FederatedHarnessRuntime)
    assert.equal(ctx.get('togetherPermissionPresetDefaults'), true)
    for (const entry of ctx.loader.entries()) assert.equal(entry.fiber?.error, undefined)
  } else {
    await ctx.plugin(Object.assign(scope => { new FederatedHarnessRuntime(scope, {
      handoffRoot: '.handoff', newConversationDefaults: { harness: 'dsh', mode: 'default' },
      maxHistoryMessages: 20, handoffMode: 'summary', remoteSettingsPath: join(folder, 'settings.json'),
    }) }, { inject: Backend.inject }))
  }
  if (automaticFirst) backendFiber = await mountBackend() // appended after Together; rearm Together to put automatic first below.
  const federated = ctx.federatedHarness
  const external = []
  federated.register({ info: { id: 'claude', name: 'Claude Code', transport: 'managed-sdk', capabilities: [] },
    async runTurn(request) {
      external.push(request)
      request.emit({ type: 'assistant', id: `offline-${external.length}`, phase: 'final', content: [{ type: 'text', text: 'Preserve the pending fix.' }], model: route.model })
      return { status: 'completed', binding: { nativeSessionId: 'offline-source', model: route.model, updatedAt: new Date().toISOString() } }
    }, async closeSession() {},
  })
  const prunes = []
  new class extends Service { constructor(scope) { super(scope, 'toolResultPruner') } pruneSession(session) { prunes.push(session.id) } }(ctx)
  const agents = []
  async function agent(id) {
    const data = await ctx.sessionData.create(SessionId(id), { cwd: folder })
    const session = ctx.sessions.prepare(data, { mode: 'create' })
    const detach = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    const item = { id: session.id, session, options: route, status: 'idle', cancelCalls: 0, inbox: { nextTurn: [], nextStep: [] },
      cancel() { this.cancelCalls++ }, whenIdle: async () => {}, runMaintenance: task => task(new AbortController().signal), send() {}, followup() {}, steer() {}, inject() {} }
    const scope = createScope(ctx, item)
    item.ctx = scope.ctx
    agents.push({ item, scope, detach, data })
    return item
  }
  function seed(item, provider = route.provider, repeat = 1200) {
    const s = item.session
    s.append('turn/start', { turn: 1 })
    s.append('step/start', { turn: 1, step: 1 })
    s.append('request/header', { header: { config: { provider, model: route.model } }, reason: 'initial' })
    s.append('user/message', user('Historical input. '.repeat(repeat)), { surfaceOp: 'append' })
    s.append('assistant/message', { turn: 1, step: 1, stream: [], message: { role: 'assistant', content: [{ type: 'text', text: 'Historical answer. '.repeat(repeat) }], source: { kind: 'model', provider, model: route.model } } }, { surfaceOp: 'append' })
    s.append('step/end', { turn: 1, step: 1 })
    s.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  }
  let downstream = 0
  ctx.on('agent/pre-step', async (_payload, next) => { downstream++; return next() }, { global: true })
  function payload(item, selection = route, signal = new AbortController().signal) { return { agent: item, messages: [user('Continue the fix.')], turn: 2, step: 1, signal, modelSelection: selection } }
  async function pre(p) {
    return ctx.waterfall(agentEventsCarrier(p.agent), 'agent/pre-step', p, async () => ({ kind: 'enter', messages: p.messages }))
  }
  // Use the public dispatcher carrier while retaining the actual object identity of p.
  const { agentCarrier } = await load('@deepseek-ai/dsh-agent')
  const agentEventsCarrier = agentCarrier
  return { ctx, llm, model, small, backend, backendFiber, federated, external, prunes, agent, seed, payload, pre,
    get downstream() { return downstream },
    async close() {
      for (const { scope, detach, data } of agents.reverse()) { await scope.dispose(); detach(); await data.close?.() }
      await ctx.fiber.dispose()
    },
  }
}
function counts(f, session) {
  const events = session.snapshotEvents()
  return { start: events.filter(e => e.type === 'compaction/start').length, errors: events.filter(e => e.type === 'compaction/end' && e.data.error).length,
    summary: events.filter(e => e.type === 'compaction/summary').length, prune: f.prunes.length, llm: f.model.calls.length + f.small.calls.length }
}
async function scenario(name, run) {
  try { await run() } catch (error) { console.error(`FAIL ${name}:`, error); throw error }
}
try {
  await scenario('external pressure and model switch', async () => {
    for (const automaticFirst of [false, true]) {
      const f = await fixture({ automaticFirst })
      try {
        const a = await f.agent(`external-${automaticFirst}`)
        f.seed(a)
        await f.federated.select(a, 'claude', 'default')
        if (automaticFirst) {
          // Re-register the automatic listener ahead of Together, without relying on prepend order.
          await f.backendFiber.dispose()
          await f.ctx.plugin(Backend, { headroomTokens: 0, retainTokens: 0, maxTokens: 64 })
          f.federated['preStepDisposer']()
          f.federated['preStepDisposer'] = f.ctx.on('agent/pre-step', (p, next) => f.federated['preStep'](p, next))
        }
        const p = f.payload(a, automaticFirst ? smallRoute : route)
        let preparations = 0
        const prepare = f.federated['prepareStepRoute'].bind(f.federated)
        f.federated['prepareStepRoute'] = async payload => { preparations++; return prepare(payload) }
        let policyPayload
        const capture = f.ctx.on('dsh-lab/compaction/automatic-policy', async (payload, next) => {
          policyPayload = payload
          const decision = await next()
          // Changing the next turn's selection cannot change this frozen step route.
          await f.federated['state'].select(a.session, 'dsh', 'default')
          return decision
        }, { global: true, prepend: true })
        // Reject before Together runs the scripted external leg; every pre-step listener still executes.
        const stop = f.ctx.on('agent/pre-step', async (_p, next) => { await next(); return { kind: 'reject' } }, { global: true })
        const decision = await f.pre(p)
        assert.equal(decision.kind, 'reject')
        assert(f.downstream > 0)
        assert.equal(preparations, 1)
        assert.strictEqual(policyPayload.preStep, p)
        assert.deepEqual(counts(f, a.session), { start: 0, errors: 0, summary: 0, prune: 0, llm: 0 })
        const failure = { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'original overflow' }
        const original = { kind: 'fail', failure }
        capture()
        const recovered = await agentEvents(f.ctx, a).waterfall('agent/request-error', { signal: p.signal, failure }, async () => original)
        assert.strictEqual(recovered, original)
        assert.strictEqual(recovered.failure, failure)
        assert.deepEqual(counts(f, a.session), { start: 0, errors: 0, summary: 0, prune: 0, llm: 0 })
        stop()
        ok(`external skip; automaticFirst=${automaticFirst}`, { ...counts(f, a.session), downstream: f.downstream, originalOverflowPreserved: true, preparations, originalPayload: true, frozenRoute: true })
      } finally { await f.close() }
    }
  })
  await scenario('native pressure, model switch and overflow', async () => {
    const f = await fixture()
    try {
      const a = await f.agent('native-pressure')
      f.seed(a)
      a.session.append('turn/start', { turn: 2 })
      await f.pre(f.payload(a))
      assert.equal(counts(f, a.session).summary, 1, JSON.stringify({counts:counts(f,a.session),events:a.session.snapshotEvents().filter(e=>e.type.startsWith('compaction/')),measurement:f.ctx.tokenMeter.measure(a.session)}))
      const b = await f.agent('native-switch-failure')
      f.seed(b)
      b.session.append('turn/start', { turn: 2 })
      f.model.fail = true
      await assert.rejects(f.pre(f.payload(b, smallRoute)), e => e.code === 'MODEL_SWITCH_COMPACTION_FAILED')
      assert.equal(counts(f, b.session).errors, 1)
      const c = await f.agent('native-pressure-failure')
      f.seed(c)
      c.session.append('turn/start', { turn: 2 })
      assert.equal((await f.pre(f.payload(c))).kind, 'enter')
      assert.equal(counts(f, c.session).errors, 1)
      const d = await f.agent('native-overflow')
      f.seed(d)
      d.session.append('turn/start', { turn: 2 })
      f.model.fail = false
      const generation = d.session.surface.replaceGeneration
      const retry = await agentEvents(f.ctx, d).waterfall('agent/request-error', { signal: new AbortController().signal, failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'offline' } }, async () => ({ kind: 'fail' }))
      assert.equal(retry.kind, 'retry')
      assert(d.session.surface.replaceGeneration > generation)
      ok('native automatic semantics', { pressureSummary: 1, modelSwitchHardFailure: true, pressureFailureContinues: true, overflowDurableRetry: true })
    } finally { await f.close() }
  })
  await scenario('manual compaction and errors ignore automatic skip', async () => {
    const f = await fixture()
    try {
      const a = await f.agent('manual-external')
      f.seed(a)
      await f.federated.select(a, 'claude', 'default')
      const p = f.payload(a)
      const stop = f.ctx.on('agent/pre-step', async () => ({ kind: 'reject' }), { global: true })
      await f.pre(p)
      stop()
      const result = await f.backend.compactNow(a, p.signal)
      assert(result !== null)
      assert.equal(counts(f, a.session).summary, 1)
      const b = await f.agent('manual-failure')
      f.seed(b)
      f.model.fail = true
      await assert.rejects(f.backend.compactNow(b, new AbortController().signal), e => e.code === 'summary' && e.cause?.message === 'offline summary failure')
      assert.equal(counts(f, b.session).errors, 1)
      const c = await f.agent('manual-region')
      f.seed(c)
      c.session.append('turn/start', { turn: 2 })
      f.model.fail = false
      const nodes = c.session.surface.nodes
      await f.backend.compactRegion(nodes[0], nodes.at(-1), c, new AbortController().signal)
      assert.equal(counts(f, c.session).summary, 1)
      ok('manual compaction', { compactNow: true, compactRegion: true, realErrorRetained: true })
    } finally { await f.close() }
  })
  await scenario('managed handoff then native recovery', async () => {
    for (const automaticFirst of [false, true]) {
      const f = await fixture()
      try {
        const a = await f.agent(`handoff-${automaticFirst}`)
        f.seed(a, 'federated/claude')
        await f.federated['state'].bind(a.session, 'claude', { nativeSessionId: 'offline-source', model: route.model, updatedAt: new Date().toISOString() })
        await f.federated.select(a, 'dsh', 'default')
        if (automaticFirst) {
          f.federated['preStepDisposer']()
          f.federated['preStepDisposer'] = f.ctx.on('agent/pre-step', (p, next) => f.federated['preStep'](p, next))
        }
        const p = f.payload(a)
        a.session.append('turn/start', { turn: 2 })
        assert.equal((await f.pre(p)).kind, 'enter')
        assert.equal(f.external.length, 1)
        assert.equal(f.model.calls.length, 0)
        assert.equal(f.prunes.length, 0)
        assert.equal(counts(f, a.session).summary, 1)
        // After admission, a real native overflow must run on its reduced surface.
        const before = a.session.surface.replaceGeneration
        await agentEvents(f.ctx, a).waterfall('agent/request-error', { signal: p.signal, failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'offline native overflow' } }, async () => ({ kind: 'fail' }))
        assert(f.prunes.length > 0)
        assert(a.session.surface.replaceGeneration >= before)
        a.session.append('step/start', { turn: 2, step: 1 })
        a.session.append('request/header', { header: { config: route }, reason: 'initial' })
        a.session.append('user/message', user('Native history. '.repeat(1500)), { surfaceOp: 'append' })
        a.session.append('assistant/message', { turn: 2, step: 1, stream: [], message: { role: 'assistant', content: [{ type: 'text', text: 'Native answer. '.repeat(1500) }], source: { kind: 'model', ...route } } }, { surfaceOp: 'append' })
        a.session.append('step/end', { turn: 2, step: 1 })
        a.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
        a.session.append('turn/start', { turn: 3 })
        await f.pre({ ...f.payload(a), turn: 3 })
        assert(f.model.calls.length > 0)
        assert.equal(f.external.length, 1)
        ok(`managed handoff; automaticFirst=${automaticFirst}`, { explicitHandoffs: 1, laterNativeSummary: true, nativeOverflowNotSkipped: true })
      } finally { await f.close() }
    }
  })
  await scenario('session and signal isolation; cancellation; legacy fallback', async () => {
    const f = await fixture()
    try {
      const a = await f.agent('isolated-external')
      const b = await f.agent('isolated-native')
      f.seed(a); f.seed(b)
      await f.federated.select(a, 'claude', 'default')
      b.session.append('turn/start', { turn: 2 })
      const stop = f.ctx.on('agent/pre-step', async (p, next) => p.agent === a ? (await next(), { kind: 'reject' }) : next(), { global: true })
      const p = f.payload(a)
      await Promise.all([f.pre(p), f.pre(f.payload(b))])
      assert.equal(counts(f, a.session).start, 0)
      assert.equal(counts(f, b.session).summary, 1)
      const sameSignal = await agentEvents(f.ctx, a).waterfall('agent/request-error', { signal: p.signal, failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'original' } }, async () => ({ kind: 'fail' }))
      assert.equal(sameSignal.kind, 'fail')
      a.session.append('turn/start', { turn: 2 })
      const otherSignal = await agentEvents(f.ctx, a).waterfall('agent/request-error', { signal: new AbortController().signal, failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'original' } }, async () => ({ kind: 'fail' }))
      assert.equal(otherSignal.kind, 'retry')
      assert.equal(counts(f, a.session).summary, 1)
      stop()
      const c = await f.agent('cancelled-switch')
      f.seed(c)
      c.session.append('turn/start', { turn: 2 })
      const abort = new AbortController()
      const cancel = f.ctx.on('dsh-lab/compaction/automatic-policy', async (_p, next) => { const decision = await next(); abort.abort(new Error('offline cancellation')); return decision }, { global: true })
      await assert.rejects(f.pre(f.payload(c, smallRoute, abort.signal)), /offline cancellation/)
      assert.equal(counts(f, c.session).start, 0)
      cancel()
      // Capability expires with its providing scope. The same guarded request reverts to the old guard.
      f.federated['handoffCompactionGuards'].set(a.id, p.signal)
      assert(f.federated['automaticCapabilities'].active(a.id, p.signal) === false, 'last record belongs to a different signal')
      await agentEvents(f.ctx, a).waterfall('agent/request-error', { signal: p.signal, failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'original scope lease' } }, async () => ({ kind: 'fail' }))
      assert.equal(f.federated['automaticCapabilities'].active(a.id, p.signal), true, 'live exact scope lease before disposal')
      const policyBackend = f.backend
      assert(policyBackend.automaticCompactionPolicyScope.active)
      await f.backendFiber.dispose()
      assert.equal(policyBackend.automaticCompactionPolicyScope.active, false)
      assert.equal(f.federated['automaticCapabilities'].active(a.id, p.signal), false, 'the same lease expired with its scope')
      await assert.rejects(async () => { for await (const _ of f.llm.stream({ ...route, messages: [], purpose: 'compaction', sessionId: a.id, signal: p.signal })) {} }, e => e.code === 'TOGETHER_COMPACTION_SKIPPED')
      ok('isolation, cancellation and expired capability', { concurrentSessions: true, mismatchedSignalRuns: true, cancellationPreserved: true, disposedFallback: true })
    } finally { await f.close() }
    const old = await fixture({ legacy: true })
    try {
      const a = await old.agent('legacy-agent')
      old.seed(a)
      await old.federated.select(a, 'claude', 'default')
      a.session.append('turn/start', { turn: 2 })
      const stop = old.ctx.on('agent/pre-step', async (_p, next) => { await next(); return { kind: 'reject' } }, { global: true })
      await old.pre(old.payload(a))
      assert.equal(counts(old, a.session).errors, 1)
      assert.equal(old.model.calls.length, 0)
      stop()
      ok('legacy fallback', { compactionGuardError: 1, providerCalls: 0 })
    } finally { await old.close() }
  })
  await scenario('cancellation during actual summarization', async () => {
    const f = await fixture()
    try {
      const a = await f.agent('cancel-in-summary')
      f.seed(a)
      a.session.append('turn/start', { turn: 2 })
      const controller = new AbortController()
      f.model.onCall = () => controller.abort(new Error('cancel actual summary'))
      await assert.rejects(f.pre(f.payload(a, smallRoute, controller.signal)), /cancel actual summary/)
      assert.equal(counts(f, a.session).summary, 0)
      assert.equal(counts(f, a.session).errors, 1)
      const before = a.session.surface.replaceGeneration
      const failure = { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'original after cancellation' }
      const original = { kind: 'fail', failure }
      assert.strictEqual(await agentEvents(f.ctx, a).waterfall('agent/request-error', { signal: controller.signal, failure }, async () => original), original)
      assert.equal(a.session.surface.replaceGeneration, before)
      ok('actual summary cancellation', { abortedSummary: true, noSummaryCommit: true, noOverflowRetry: true })
    } finally { await f.close() }
  })
  const integrated = await fixture({ viaLoader: true })
  try {
    await integrated.backendFiber.dispose()
    assert.equal(integrated.ctx.get('compaction'), undefined)
    assert.strictEqual((await integrated.ctx.loader.import(backendName)).default, Backend)
    ok('single package real Host and permission Loader mount', { actualHostMounted: true, permissionMounted: true, sharedPackageBackend: true, hostGlobalCompaction: false, migrationChild })
  } finally { await integrated.close() }
  const { checkPresets } = await import('./check-presets.mjs')
  await checkPresets({ root, artifact, runtime, load, fixture, Backend, OfficialBackend, FederatedHarnessRuntime, Context, Service, createScope, agentEvents, ok, route, smallRoute, counts })
  const { verifyRuntime } = await import(pathToFileURL(join(artifact, 'runtime/verify-runtime.mjs')))
  const pins = JSON.parse(fs.readFileSync(join(artifact, 'runtime/runtime-pins.json'), 'utf8'))
  verifyRuntime()
  const drift = structuredClone(pins)
  drift.files[Object.keys(drift.files)[1]] = '0'.repeat(64)
  assert.throws(() => verifyRuntime(drift), /source drift/)
  assert.throws(() => verifyRuntime({ ...pins, version: '0.0.0' }), /unsupported DSH version/)
  const manifest = JSON.parse(fs.readFileSync(join(root, 'artifacts/build-manifest.json'), 'utf8'))
  const sha = path => createHash('sha256').update(fs.readFileSync(path)).digest('hex')
  const baseline = '/Users/tim/.dsh/profiles/desktop/node_modules/dsh-harness-together'
  assert(Object.keys(manifest.unchangedTogetherPayload).length > 1000)
  for (const [path, expected] of Object.entries(manifest.unchangedTogetherPayload)) {
    assert.equal(sha(join(artifact, path)), expected)
    assert.equal(sha(join(baseline, path)), expected)
  }
  for (const path of ['lib/client.js', 'lib/federated-mcp.js', 'lib/permission-preset.js']) assert(manifest.unchangedTogetherPayload[path])
  assert.equal(sha(join(artifact, 'compaction-ownership/index.js')), manifest.backendSha256)
  assert.equal(sha(join(artifact, 'lib/index.js')), manifest.togetherHostSha256)
  assert.equal(sha(join(root, 'artifacts/together-automatic-compaction.tgz')), manifest.togetherArchiveSha256)
  const archiveEvidence = JSON.parse(execFileSync('/usr/bin/python3', ['-I', join(root, 'scripts/check-archive.py'), artifact, join(root, 'artifacts/together-automatic-compaction.tgz'), join(root, 'artifacts/build-manifest.json')], { encoding: 'utf8' }))
  ok('actual archive members and negative checks', archiveEvidence)
  const noteDir = join(togetherSource, '.agents/notes/implemented/fix')
  const paired = fs.readFileSync(join(noteDir, 'single-package-compaction.i18n.yaml'), 'utf8').trim().split('\n')
  assert.equal(paired.length, 2)
  for (const line of paired) {
    const [name, expected] = line.split(': ')
    const bytes = fs.readFileSync(join(noteDir, name))
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), expected)
    assert.equal(sha(join(noteDir, name)), sha(join(artifact, '.agents/notes/implemented/fix', name)))
  }
  for (const locale of ['en', 'zh']) {
    const json = JSON.parse(fs.readFileSync(join(root, `locale/${locale}.json`), 'utf8'))
    assert(json.meta.title && json.meta.description)
  }
  ok('source drift refusal, payload checksums and paired notes', { officialPins: Object.keys(pins.files).length, unchangedPayloadFiles: Object.keys(manifest.unchangedTogetherPayload).length, versionMismatchRejected: true, hashMismatchRejected: true, visualRendering: 'not verified' })
  const pairing = fs.readFileSync(join(togetherSource, 'README.i18n.yaml'), 'utf8').trim().split('\n').filter(line => !line.startsWith('#'))
  assert.deepEqual(pairing.map(line => line.split(': ')[0]).sort(), ['README.en.md', 'README.md'])
  for (const line of pairing) {
    const [name, expected] = line.split(': ')
    const bytes = fs.readFileSync(join(togetherSource, name))
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), expected)
    assert.equal(sha(join(artifact, name)), sha(join(togetherSource, name)))
  }
  const allowed = new Set(manifest.allowedChangedPaths)
  assert.deepEqual(Object.keys(manifest.togetherPayload).filter(path => !(path in manifest.unchangedTogetherPayload)).sort(), [...allowed].sort())
  for (const path of ['lib/index.js', 'compaction-ownership/index.js', 'runtime/verify-runtime.mjs']) assert(!fs.readFileSync(join(artifact, path), 'utf8').includes(oldDirectory))
  if (!migrationChild) {
    const moved = join(work, 'moved-package')
    fs.cpSync(artifact, moved, { recursive: true })
    const output = execFileSync(process.execPath, ['--expose-internals', fileURLToPath(import.meta.url), runtime, togetherSource], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', COMPACTION_TEST_STAGE: moved, COMPACTION_TEST_MIGRATION: '1' },
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
    })
    assert(output.includes('CHECK OK:'))
    assert(output.includes('"migrationChild":true'))
    ok('relocated package independent process', { oldDirectoryReadsDenied: true, oldDirectoryModulesDenied: true, allScenariosRepeated: true, result: output.trim().split('\n').at(-1) })
  } else {
    await assert.rejects(import(pathToFileURL(oldDirectory + 'verify-runtime.mjs')), /Forbidden old companion module/)
  }
  console.log(`CHECK OK: ${passed} scenarios`)
} finally {
  await writeFile(join(root, migrationChild ? 'artifacts/migration-check-results.json' : 'artifacts/check-results.json'), JSON.stringify({ passed, results, togetherSource, runtime }, null, 2) + '\n')
  await rm(work, { recursive: true, force: true })
}
