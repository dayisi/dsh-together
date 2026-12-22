/** Run beside the built Together Host entry in an isolated published DSH dependency tree. */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { CommandRuntime } from '@deepseek-ai/dsh-commands'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope'
import * as sessions from '@deepseek-ai/dsh-session'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { ApprovalService } from '@deepseek-ai/dsh-user-approval'

const version = process.argv[2]
for (const name of ['tools', 'scope', 'session', 'user-approval', 'agent']) {
  const manifest = new URL(`./node_modules/@deepseek-ai/dsh-${name}/package.json`, import.meta.url)
  assert.equal(JSON.parse(await readFile(manifest, 'utf8')).version, version, name)
}
const legacy = /^0\.2\.[0-2](?:[-.]|$)/u.test(version)
const root = await mkdtemp(join(tmpdir(), 'together-approvals-'))
process.env.HOME = process.env.USERPROFILE = process.env.DSH_HOME = root
let checks = 0

async function openSession(ctx, id, home) {
  const header = { id, version: sessions.SESSION_FORMAT_VERSION, createdAt: 1, cwd: home, isSeeded: false, delegationDepth: 0 }
  if (legacy) return sessions.Session.create(id, undefined, header)
  const { Session } = await import('@deepseek-ai/dsh-session-store')
  const { ArraySessionData } = await import('@deepseek-ai/dsh-session-data')
  const data = new ArraySessionData(sessions.checkSessionLog(id, header, undefined, undefined, 'create'), ctx.sessionData)
  return Session.fromData(data, { mode: 'create' })
}

async function exercise(layout, mode, trigger = 'native-request') {
  const label = `${layout}-${mode}-${trigger}`
  const home = join(root, label)
  process.env.DSH_HOME = home
  await mkdir(join(home, 'federated-harness'), { recursive: true })
  await writeFile(join(home, 'federated-harness', 'auto-approve.json'), JSON.stringify({
    trigger,
    enabled: false,
    network: false,
    allowedDshTools: ['fixture_granted'],
    allowList: ['fixture_other', 'read'],
    denyList: ['fixture_denied'],
  }))
  const ctx = new Context()
  try {
    const plugin = await import('./together.mjs')
    const catalogMod = await import('./shared-tool-catalog.mjs')
    if (!legacy) await ctx.plugin((await import('@deepseek-ai/dsh-session-data')).SessionDataService)
    for (const service of [SessionProjectionRegistry, CommandRuntime, SystemPrompt, ApprovalService, plugin, ToolsService]) {
      await ctx.plugin(service)
    }
    const id = sessions.SessionId(label)
    const session = await openSession(ctx, id, home)
    const sandbox = mode === 'full-access' ? 'danger-full-access' : 'workspace-write'
    const policy = mode === 'ask' ? 'ask' : 'never'
    session.append('sandbox/mode', { mode: sandbox })
    session.append('approval/policy', { policy })
    session.append('turn/start', { turn: 1 })
    const agent = { id, ctx: ctx.plugin(() => {}).ctx, session, options: {}, inject() {} }
    const preset = {}
    const parent = layout === 'nested' ? {} : preset
    if (parent !== preset) bindScopeParent(parent, preset)
    bindScopeParent(agent, parent)
    const bodies = [], prompts = [], reasons = []
    let answer = 'rejected'
    ctx.on('approval/request', async req => {
      prompts.push(req.toolName)
      reasons.push(req.reason ?? '')
      return answer
    })
    const definition = (name, owner) => ({
      name, description: owner, parameters: { type: 'object', properties: {} },
      output: { schema: { type: 'object', properties: {}, additionalProperties: false }, render: () => [{ type: 'text', text: 'ok' }] },
      async execute() { bodies.push(`${owner}:${name}`); return {} },
    })
    const tools = ctx.tools
    let local, scoped
    await ctx.plugin({ name: 'scope-fixtures', inject: ['tools'], apply(registration) {
      local = createScope(registration, agent).ctx.tools
      scoped = createScope(registration, preset).ctx.tools
    } })
    if (legacy) {
      const { NativeToolExecutor } = await import('@deepseek-ai/dsh-tool-executor-native')
      tools.setExecutor(new NativeToolExecutor(ctx))
    } else {
      const { NativeToolRegistry } = await import('@deepseek-ai/dsh-tools/pipeline')
      const rootTools = layout === 'preset-only' ? scoped : tools
      rootTools.setRoot(new NativeToolRegistry())
      if (layout === 'cached') {
        // Execution hosts cache a derived definition by identity, not by tool name.
        class CachedHost extends NativeToolRegistry {
          entriesBySource = new WeakMap()
          wrap(entry) {
            if (!entry) return entry
            if (!this.entriesBySource.has(entry)) this.entriesBySource.set(entry, { ...entry, origin: entry })
            return this.entriesBySource.get(entry)
          }
          get(name, scope) { return this.wrap(super.get(name, scope)) }
          getAll(scope) { return super.getAll(scope).map(entry => this.wrap(entry)) }
        }
        tools.setHosts(new CachedHost())
      }
    }
    const owner = layout === 'global' ? 'global' : 'preset'
    const registry = owner === 'global' ? tools : scoped
    const names = ['read', 'glob', 'skill', 'bash', 'pwsh', 'web_search', 'fixture_other', 'fixture_granted', 'fixture_denied', 'mcp__fixture__list']
    for (const name of names) registry.register(definition(name, owner))
    assert.equal(tools.get('read', agent), tools.get('read', preset))
    if (layout === 'preset-only') assert.throws(() => tools.get('read'))
    else if (layout !== 'global') assert.equal(tools.get('read'), undefined)
    const ask = mode === 'ask'
    const fullAccess = mode === 'full-access'
    async function call(name, ran, prompt = false, reason) {
      const before = session.snapshotEvents().length
      const callId = ToolCallId(`check-${++checks}`)
      const batch = await tools.execute({ agent, signal: AbortSignal.timeout(5000), calls: [{ type: 'tool_call', id: callId, name, arguments: {} }] })
      assert.equal(batch.results.length, 1)
      const { result } = batch.results[0]
      const detail = `${label} ${name}: ${JSON.stringify(result)}`
      assert.equal(result.isError, !ran, detail)
      if (reason) assert.match(result.error.message, reason, detail)
      assert.deepEqual(bodies.splice(0), ran ? [`${ran}:${name}`] : [], detail)
      assert.deepEqual(prompts.splice(0), prompt ? [name] : [], detail)
      const capturedReasons = reasons.splice(0)
      if (prompt) {
        assert.ok(capturedReasons[0] && !/needs a DSH decision|Tool has side effects/u.test(capturedReasons[0]), `Expected readable approval reason, got: ${capturedReasons[0]}`)
      }
      const audit = session.snapshotEvents().slice(before).filter(e => e.type.startsWith('approval/'))
      assert.deepEqual(audit.map(e => e.type), prompt ? ['approval/asked', 'approval/decided'] : [], detail)
      if (prompt) {
        assert.equal(audit[0].data.callId, callId)
        assert.equal(audit[1].data.id, audit[0].data.id)
        assert.equal(audit[1].data.outcome, answer)
      }
    }
    for (const name of ['read', 'glob', 'skill']) await call(name, owner)
    for (const name of ['bash', 'pwsh']) await call(name, trigger === 'proactive' ? false : owner, trigger === 'proactive' && ask)
    if (fullAccess) {
      // Full Access allows every tool without prompting and without enforcing denyList.
      for (const name of ['fixture_other', 'mcp__fixture__list', 'web_search', 'fixture_granted', 'fixture_denied']) {
        await call(name, owner)
      }
      local.register(definition('read', 'agent'))
      assert.notEqual(tools.get('read', agent), tools.get('read', preset))
      await call('read', 'agent')
    } else {
      for (const name of ['fixture_other', 'mcp__fixture__list', 'web_search']) await call(name, false, ask, ask ? /rejected/ : /cannot request approval/)
      await call('fixture_denied', false, false, /deny list|cannot request approval/)
      await call('fixture_granted', ask && owner)
      local.register(definition('read', 'agent'))
      assert.notEqual(tools.get('read', agent), tools.get('read', preset))
      await call('read', false, ask, ask ? /rejected/ : /cannot request approval/)
      if (ask) {
        answer = 'allowed-once'
        await call('read', 'agent', true)
        answer = 'rejected'
        await call('read', false, true)
      }
    }
    const deny = ctx.on('tools/pre-execute', async () => ({ kind: 'deny', reason: 'host denied' }), { prepend: true })
    await call('glob', false, false, /host denied/)
    deny()
    if (!fullAccess) {
      ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }), { prepend: true })
      await call('fixture_other', false, false, /requires a DSH approval/)
    }

    // Exercise real shared-tool admission (DSH 0.2 tools.resolve vs DSH 0.3 ToolStep).
    if (layout === 'global' && mode === 'full-access') {
      const admission = await catalogMod.resolveDshToolAdmission(
        ctx,
        agent,
        { provider: 'fixture', model: 'fixture' },
        AbortSignal.timeout(5000),
      )
      if (!legacy) {
        const pipeline = await import('@deepseek-ai/dsh-tools/pipeline')
        if (typeof pipeline.ToolStep?.capture === 'function') {
          assert.ok(admission instanceof catalogMod.StepAdmission, `Expected StepAdmission on DSH ${version}`)
        }
      }
      const catalog = catalogMod.dshToolCatalog(ctx, agent, admission)
      assert.ok(catalog.some(entry => entry.name === 'fixture_other'), `Expected fixture_other in catalog on DSH ${version}`)
      const execResult = await catalogMod.executeDshTool(ctx, {
        name: 'fixture_other',
        arguments: {},
        agent,
        ...(admission === undefined ? {} : { toolSet: admission }),
        signal: AbortSignal.timeout(5000),
        callId: ToolCallId(`shared-${++checks}`),
      })
      assert.equal(execResult.ok, true, `Expected shared executeDshTool ok on DSH ${version}: ${JSON.stringify(execResult)}`)
      admission?.dispose()
    }

    console.log('PASS', label, checks)
  } finally {
    await ctx.fiber.dispose()
  }
}
try {
  for (const layout of ['global', 'preset', 'nested', ...legacy ? [] : ['preset-only'], ...version.startsWith('0.3.') ? ['cached'] : []]) {
    for (const mode of ['never', 'full-access', 'ask']) await exercise(layout, mode)
  }
  await exercise('preset', 'ask', 'proactive')
  console.log(`PASS ${process.platform} ${process.arch} Node ${process.version} DSH ${version}: ${checks} executions`)
} finally {
  await rm(root, { recursive: true, force: true })
}
