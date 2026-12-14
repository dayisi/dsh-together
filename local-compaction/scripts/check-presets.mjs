import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export async function checkPresets({ root, artifact, runtime, load, fixture, Backend, OfficialBackend, FederatedHarnessRuntime, Service, createScope, agentEvents, ok, route, counts }) {
  const { parseEntryYaml, stringifyEntryYaml, applyEntryPatches } = await load('@deepseek-ai/cordis-plugin-include')
  const { Loader, Group } = await load('@deepseek-ai/cordis-plugin-loader')
  const { default: Registry } = await load('@deepseek-ai/dsh-agent-preset-registry')
  const ids = ['standard', 'cordis', 'chat', 'ptc', 'minimal']
  const original = ids.map(id => applyEntryPatches([], parseEntryYaml(fs.readFileSync(join(root, `sources/presets/${id}.patch.yml`), 'utf8'))).data[0])
  const patch = parseEntryYaml(fs.readFileSync(join(artifact, 'cordis.patch.yml'), 'utf8'))
  const presetPatch = patch.filter(row => row.id?.startsWith('preset-'))
  const combined = applyEntryPatches([{ id: 'permission', name: '@deepseek-ai/dsh-permission-presets' }, ...structuredClone(original)], patch).data
  assert.equal(combined.length, 8)
  assert.equal(combined.filter(row => row.name === 'dsh-harness-together').length, 1)
  assert.equal(combined.filter(row => row.name === 'dsh-harness-together/permission-preset').length, 1)
  assert(!combined.some(row => row.name === 'dsh-harness-together/compaction-ownership'))
  const manifest = JSON.parse(fs.readFileSync(join(artifact, 'package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-harness-together')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  for (const [key, target] of Object.entries({ './compaction-ownership': './compaction-ownership/index.js', './compaction-ownership/locale/*.json': './compaction-ownership/locale/*.json', './compaction-ownership/icon': './compaction-ownership/icon.svg' })) {
    assert.equal(manifest.exports[key], target)
    for (const language of ['en', 'zh']) assert(fs.existsSync(join(artifact, target.replace('*', language))))
  }
  for (const name of ['compaction-ownership', 'runtime']) assert(manifest.files.includes(name))
  const host = [{ id: 'compaction-basic', name: '@deepseek-ai/dsh-compaction-basic', disabled: true }, { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact', disabled: true }, { id: 'other', name: 'example', config: { untouched: true } }]
  const composed = applyEntryPatches([...host, ...structuredClone(original)], presetPatch).data
  assert.deepEqual(composed.slice(0, host.length), host)
  assert.deepEqual(parseEntryYaml(stringifyEntryYaml(composed)), composed)
  for (let i = 0; i < ids.length; i++) {
    const restored = structuredClone(composed[host.length + i])
    function restore(entries) { for (const entry of entries) { if (entry.id === 'compaction-basic') entry.name = '@deepseek-ai/dsh-compaction-basic'; if (entry.group) restore(entry.config) } }
    restore(restored.config.plugins)
    assert.deepEqual(restored, original[i], `Full declaration preserved: ${ids[i]}`)
  }
  assert.deepEqual(applyEntryPatches([...host, ...structuredClone(original)], []).data, [...host, ...original])
  ok('five complete declarations and rollback', { presets: ids.length, hostRowsDisabled: true, fullConfigAndJsExpressionsPreserved: true })

  const f = await fixture()
  const retained = []
  try {
    f.model.window = 128000
    await f.backendFiber.dispose()
    assert.equal(f.ctx.get('compaction'), undefined, 'No enabled Host backend')
    for (const name of ['dsh-agent', 'dsh-system-prompt', 'dsh-tools', 'dsh-commands', 'dsh-fs-local', 'dsh-working-directory']) {
      const module = await load(`@deepseek-ai/${name}`)
      await f.ctx.plugin(module.default ?? module)
    }
    // Only unrelated Host execution capabilities are inert; every declared preset module,
    // Loader, registry, compactor, event listener and scoped registration remains real.
    // Execution methods are intentionally absent: these checks never execute tools/CLI/network.
    const stubNames = ['web', 'shell', 'shellEnv', 'fs', 'subprocess', 'jobs', 'goals', 'subagents', 'ptcRuntime', 'sandboxPolicy', 'userQuestions', 'cordisInspect', 'skills', 'pluginManager']
    for (const name of stubNames) if (f.ctx.get(name) === undefined) {
      new class extends Service {
        language = 'typescript'
        events = { subscribe() { return () => {} } }
        constructor(ctx) { super(ctx, name) }
        registerProvider() { return () => {} }
        attachController() { return () => {} }
        getProvider() { return undefined }
      }(f.ctx)
    }
    f.ctx.baseUrl = pathToFileURL(join(artifact, 'package.json')).href
    await f.ctx.plugin(Loader, { baseUrl: pathToFileURL(join(artifact, 'package.json')).href })
    assert.strictEqual((await f.ctx.loader.import('dsh-harness-together')).FederatedHarnessRuntime, FederatedHarnessRuntime)
    assert.strictEqual((await f.ctx.loader.import('dsh-harness-together/compaction-ownership')).default, Backend)
    f.ctx.loader.builtins.group = Group
    await f.ctx.plugin(Registry, {})
    const registry = f.ctx.agentPresets
    // The actual declarations, including all plugins and isolate groups, go through Loader.
    await f.ctx.loader.root.update(composed.filter(row => row.id !== 'other'))
    await f.ctx.loader.await()
    const inventory = await registry.compositionInventory()
    assert.equal(inventory.length, 5)
    for (const row of inventory) assert.equal(row.broken, undefined, `${row.id}: ${row.broken}`)
    assert.equal(f.ctx.get('compaction'), undefined)
    const inspections = registry.inspectCompositions()
    assert.equal(inspections.length, 5)
    const expectedModules = { standard: 27, cordis: 26, chat: 5, ptc: 25, minimal: 7 }
    for (const inspection of inspections) {
      assert.equal(inspection.modules.length, expectedModules[inspection.id], `Actual module count: ${inspection.id}`)
      assert.equal(inspection.modules.filter(m => m.moduleName === 'dsh-harness-together/compaction-ownership').length, 1)
      assert.equal(inspection.modules.filter(m => m.moduleName === '@deepseek-ai/dsh-compaction-basic').length, 0)
      assert.deepEqual(inspection.leakedServices, [])
    }
    const services = new Set()
    const policyCalls = new Map()
    const observer = f.ctx.on('dsh-lab/compaction/automatic-policy', async (p, next) => { policyCalls.set(p.agent, (policyCalls.get(p.agent) ?? 0) + 1); return next() }, { global: true, prepend: true })
    for (const id of ids) {
      const a = await f.agent(`preset-${id}-agent`)
      await registry.mount(a.ctx, id)
      assert.equal(registry.composedPreset(a.ctx), id)
      const service = registry.serviceFor(a, 'compaction')
      assert(service instanceof Backend, `Actual backend module identity: ${id}`)
      assert(service instanceof (await load('@deepseek-ai/dsh-compaction')).CompactionEngine)
      assert(service.automaticCompactionPolicyScope.active)
      assert.equal(a.cancelCalls, 0, 'Existing Agent was not stopped')
      assert(!services.has(service.automaticCompactionPolicyScope), 'No shared compaction service across presets')
      services.add(service.automaticCompactionPolicyScope)
      f.seed(a, route.provider, 12000)
      await f.federated.select(a, 'claude', 'default')
      const stop = a.ctx.on('agent/pre-step', async (_p, next) => { await next(); return { kind: 'reject' } })
      await f.pre(f.payload(a))
      stop()
      assert.equal(policyCalls.get(a), 1, `Exactly the selected preset listener: ${id}`)
      assert.equal(counts(f, a.session).start, 0)
      assert.equal(registry.inspectCompositions(a.ctx).length, 1)
      retained.push({ a, service })
    }
    observer()
    assert.equal(services.size, 5)
    ok('actual full Loader and preset mounts', { presets: 5, isolatedServices: services.size, modules: inspections.map(i => ({ preset: i.id, count: i.modules.length })), policyCalls: [...policyCalls.values()] })
    // Replace and remove just the local layer in this isolated test process. Existing Agents retain their revisions.
    await f.ctx.loader.root.update(host.filter(row => row.id !== 'other').concat(original))
    await f.ctx.loader.await()
    assert.equal((await registry.list()).length, 5)
    assert.equal(registry.inspectCompositions().length, 10)
    for (const { a, service } of retained) {
      assert.equal(registry.serviceFor(a, 'compaction').automaticCompactionPolicyScope, service.automaticCompactionPolicyScope)
      assert(service.automaticCompactionPolicyScope.active)
    }
    const a = await f.agent('restored-official-agent')
    await registry.mount(a.ctx, 'standard')
    const service = registry.serviceFor(a, 'compaction')
    assert(service instanceof OfficialBackend)
    assert.equal(service.automaticCompactionPolicy, undefined)
    f.seed(a, route.provider, 12000)
    await f.federated.select(a, 'claude', 'default')
    a.session.append('turn/start', { turn: 2 })
    const stop = a.ctx.on('agent/pre-step', async (_p, next) => { await next(); return { kind: 'reject' } })
    await f.pre(f.payload(a))
    stop()
    assert.equal(counts(f, a.session).errors, 1)
    assert.equal(f.model.calls.length, 0)
    ok('old and new preset revisions coexist and rollback', { retainedLocalRevisions: 5, officialRevisions: 5, existingAgentsUnchanged: true, oldBackendFallback: true })
  } finally {
    await f.close()
    for (const { service } of retained) assert.equal(service.automaticCompactionPolicyScope.active, false)
  }
  ok('all retained backend scopes released', { expiredScopes: retained.length })
}
