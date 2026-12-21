import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { HarnessCatalog } from '../src/catalog.ts'
import type { HarnessProvider, HarnessTurnRequest } from '../src/contracts.ts'
import { projectNotesFile } from '../src/notes-paths.ts'
import type { PulseJob } from '../src/pulse/extensions.ts'
import { computeRouteScore, createPulseHost, isNativeHarnessRoute, richModelCatalog, runSession } from '../src/pulse/host.ts'
import { usesWorkerEffort } from '../src/pulse/worker-effort.ts'
import { openLocalModelOverrides } from '../src/pulse/model-overrides.ts'
import { openPulseUsageStore } from '../src/pulse/usage.ts'
import { createWorkspaceProfileIndex } from '../src/pulse/workspace-profiles.ts'

function fixture(worker: 'codex' | 'dsh') {
  const route = worker === 'codex' ? { worker, model: 'gpt-5.6-luna' } : { worker, model: 'deepseek-v4.1-flash', provider: 'deepseek-official' }
  const events: object[] = []
  const calls: string[] = []
  const agent = {
    status: 'idle', session: { header: { cwd: '/test' }, seq: 0, snapshotEvents: () => events, requestHeader: () => undefined },
    model: { select() { calls.push('model') }, current: () => route }, whenIdle: async () => {},
  }
  const job: PulseJob = {
    route, project: { path: '/test', id: 'project', name: 'test' }, signal: new AbortController().signal,
    title: 'test', thread: 'thread', plan: false, bind: vi.fn(), take: () => [{ id: 'request', text: 'hello' }], onInput: () => () => {},
  }
  const controller = {
    create: vi.fn(async () => ({ sessionId: 'session' })), resolveAgent: async () => ({ agent }),
    prompt: vi.fn(async () => {
      calls.push('prompt')
      events.push({ type: 'agent/inbox/spliced', data: { inserted: [{ source: { kind: 'user', rpcId: 'request' } }] } },
        { type: 'assistant/message', data: { turn: 1, message: { source: { provider: `federated/${worker}` }, content: [{ type: 'text', text: 'answer' }] } } },
        { type: 'turn/end', data: { turn: 1, reason: { kind: worker === 'dsh' ? 'completed' : 'blocked' } } })
      return { accepted: true }
    }),
  }
  const runtime = { select: vi.fn(async (...args: readonly (object | string | boolean | undefined)[]) => {
    expect(usesWorkerEffort(agent.session as never)).toBe(true)
    calls.push('select'); return { selected: { mode: 'default', effort: args[5] } }
  }),
    sessionSelection: async () => ({ harness: worker, model: route.model, mode: 'plan' }) }
  return { job, calls, controller, runtime, agent, run: () => runSession(job, controller as never, runtime as never) }
}

it('selects the native model before preparing the first step, without changing global defaults', async () => {
  const f = fixture('dsh')
  await expect(f.run()).resolves.toBe('answer')
  expect(f.calls).toEqual(['model', 'select', 'prompt'])
  expect(f.job.bind).toHaveBeenCalledWith('session')
})
it('selects the duty effort on the actual native or external worker without changing subsequent chat preferences', async () => {
  const f = fixture('dsh')
  f.job.route.effort = 'high'
  const native = vi.spyOn(f.agent.model, 'select')
  await f.run()
  expect(native).toHaveBeenCalledWith({ provider: 'deepseek-official', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' })
  expect(usesWorkerEffort(f.agent.session as never)).toBe(false)
  const g = fixture('codex')
  g.job.route.effort = 'low'
  await g.run()
  expect(g.runtime.select).toHaveBeenCalledWith(g.agent, 'codex', 'default', 'gpt-5.6-luna', false, 'low', false)
  g.job.session = 'session'
  await expect(g.run()).rejects.toThrow('Worker effort changed')
  expect(usesWorkerEffort(g.agent.session as never)).toBe(false)
  const h = fixture('codex')
  await h.run()
  expect(h.runtime.select).toHaveBeenCalledWith(h.agent, 'codex', 'default', 'gpt-5.6-luna', false, undefined, true)
})
it('accepts a blocked native turn only when the expected external answer was projected', async () => {
  const f = fixture('codex')
  f.job.session = 'session'
  await expect(f.run()).resolves.toBe('answer')
  expect(f.runtime.select).not.toHaveBeenCalled()
  expect(f.controller.create).not.toHaveBeenCalled()
  const wrong = fixture('codex')
  wrong.controller.prompt.mockImplementationOnce(async () => {
    wrong.agent.session.snapshotEvents().push({ type: 'user/message', data: { source: { kind: 'user', rpcId: 'request' } } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'blocked' } } })
    return { accepted: true }
  })
  await expect(wrong.run()).rejects.toThrow('blocked')
})
it('rejects a busy session and never lowers an unavailable plan mode', async () => {
  const f = fixture('dsh')
  f.agent.status = 'running'
  await expect(f.run()).rejects.toThrow('busy')
  f.agent.status = 'idle'; f.job.plan = true
  await expect(f.run()).rejects.toThrow('Planning')
  expect(f.controller.prompt).not.toHaveBeenCalled()
})

it('does not cache empty startup catalogs and resolves reasoning efforts via resolveModelInfo', async () => {
  const listeners = new Map<string, (() => void)[]>()
  let providers: { id: string; name: string }[] = [{ id: 'deepseek', name: 'DeepSeek' }]
  let listedModels: Record<string, { id: string; name: string; inputModalities?: string[] }[]> = { deepseek: [] }
  const llm = {
    listProviders: () => providers,
    listModels: async (id: string) => listedModels[id] ?? [],
    resolveModelInfo: async (provider: string, model: string) => ({
      id: model,
      name: `${provider}/${model}`,
      reasoning: {
        efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
        defaultEffort: 'high',
      },
    }),
  }
  const ctx = {
    get: (name: string) => (name === 'llm' ? llm : undefined),
    on: (event: string, fn: () => void) => {
      const list = listeners.get(event) ?? []
      list.push(fn)
      listeners.set(event, list)
      return () => {}
    },
    logger: { debug: vi.fn() },
  }
  const catalog = richModelCatalog(ctx as never)
  const changed = vi.fn()
  catalog.onChange(changed)

  // Empty startup catalog (e.g., before sub2api adapter mounts) must NOT be cached
  expect(await catalog.load()).toEqual([{ id: 'deepseek', name: 'DeepSeek', models: [] }])
  expect(catalog.peek()).toEqual([])

  // Once sub2api registers models, next load immediately discovers them and resolves reasoning efforts
  providers = [{ id: 'sub2api', name: 'Sub2API' }]
  listedModels = {
    sub2api: [{ id: 'deepseek-v4.1-flash-fast', name: 'DeepSeek-V4.1-Flash-Fast', inputModalities: ['text', 'image'] }],
  }
  const loaded = await catalog.load()
  expect(loaded).toEqual([{
    id: 'sub2api',
    name: 'Sub2API',
    models: [{
      id: 'deepseek-v4.1-flash-fast',
      name: 'sub2api/deepseek-v4.1-flash-fast',
      efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }],
      defaultEffort: 'high',
    }],
  }])
  expect(catalog.peek()).toHaveLength(1)

  // Adapters update notifies listeners and invalidates cache
  for (const fn of listeners.get('llm/adapters-updated') ?? []) fn()
  expect(changed).toHaveBeenCalledTimes(1)
  expect(catalog.peek()).toEqual([])
})

it('scores fallback routes by capability, cost, quota and load without harness bias', () => {
  expect(isNativeHarnessRoute('codex', 'gpt-6.3-astra')).toBe(true)
  expect(isNativeHarnessRoute('dsh', 'gpt-6.2-sol')).toBe(false)
  expect(isNativeHarnessRoute('dsh', 'deepseek-v4.1-flash')).toBe(true)
  expect(isNativeHarnessRoute('claude', 'claude-4.6-opus')).toBe(true)
  expect(isNativeHarnessRoute('antigravity', 'gemini-3-pro')).toBe(true)

  // Equivalent catalog evidence and load have the same weight across Harnesses.
  const nativeCodex = computeRouteScore({
    mode: 'balanced',
    ranks: [{ metric: 'eci', rank: 6, total: 100 }],
    pricePerMillion: { input: 2.5, output: 10 },
    activeThreads: 0,
    monthlyDispatches: 5,
  })
  const proxyDsh = computeRouteScore({
    mode: 'balanced',
    ranks: [{ metric: 'eci', rank: 6, total: 100 }],
    pricePerMillion: { input: 2.5, output: 10 },
    activeThreads: 0,
    monthlyDispatches: 5,
  })
  expect(nativeCodex.score).toBe(proxyDsh.score)

  // Load balancing: an idle harness outscores an overloaded harness running 3 threads
  const overloadedCodex = computeRouteScore({
    mode: 'balanced',
    ranks: [{ metric: 'eci', rank: 6, total: 100 }],
    pricePerMillion: { input: 2.5, output: 10 },
    activeThreads: 3,
    monthlyDispatches: 40,
    quotaUsedPercent: 92,
  })
  expect(nativeCodex.score).toBeGreaterThan(overloadedCodex.score + 25)

  // Strategy modes: smart prefers top flagship even if costly; efficient prefers cheap fast model
  const flagshipSmart = computeRouteScore({
    mode: 'smart',
    ranks: [{ metric: 'eci', rank: 2, total: 100 }],
    pricePerMillion: { input: 15, output: 60 },
    activeThreads: 0,
    monthlyDispatches: 0,
  })
  const budgetSmart = computeRouteScore({
    mode: 'smart',
    ranks: [{ metric: 'eci', rank: 35, total: 100 }],
    pricePerMillion: { input: 0.2, output: 0.6 },
    activeThreads: 0,
    monthlyDispatches: 0,
  })
  expect(flagshipSmart.score).toBeGreaterThan(budgetSmart.score)

  const flagshipEfficient = computeRouteScore({
    mode: 'efficient',
    ranks: [{ metric: 'eci', rank: 2, total: 100 }],
    pricePerMillion: { input: 15, output: 60 },
    activeThreads: 0,
    monthlyDispatches: 0,
  })
  const budgetEfficient = computeRouteScore({
    mode: 'efficient',
    ranks: [{ metric: 'eci', rank: 35, total: 100 }],
    pricePerMillion: { input: 0.2, output: 0.6 },
    activeThreads: 0,
    monthlyDispatches: 0,
  })
  expect(budgetEfficient.score).toBeGreaterThan(flagshipEfficient.score)
})

it('persists local model overrides, monthly harness usage, and restores cached external catalogs without probing CLI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pulse-host-store-'))
  try {
    const overrides = openLocalModelOverrides(dir)
    overrides.upsert({ model: 'gpt-6.3-astra', summary: 'Fast agentic coding model', rankHint: 5, priceInput: 1.5, priceOutput: 6 })
    const reloadedOverrides = openLocalModelOverrides(dir)
    expect(reloadedOverrides.get('sub2api/gpt-6.3-astra')?.rankHint).toBe(5)
    expect(reloadedOverrides.get('gpt-6.3-astra')?.pricePerMillion).toEqual({ input: 1.5, output: 6 })

    const usage = openPulseUsageStore(dir)
    usage.record('codex')
    usage.record('codex')
    usage.record('claude')
    const reloadedUsage = openPulseUsageStore(dir)
    expect(reloadedUsage.snapshot().codex).toBe(2)
    expect(reloadedUsage.snapshot().claude).toBe(1)

    const catDir = join(dir, 'model-catalogs')
    mkdirSync(catDir, { recursive: true })
    writeFileSync(join(catDir, 'codex.json'), JSON.stringify({
      version: 1,
      fetchedAt: '2026-12-20T00:00:00.000Z',
      models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }],
    }))
    const catalog = new HarnessCatalog(catDir)
    expect(catalog.peek('codex')).toBeUndefined()
    const restored = await catalog.restoreCached('codex')
    expect(restored?.models[0]?.id).toBe('gpt-6.3-astra')
    expect(catalog.peek('codex')?.models[0]?.id).toBe('gpt-6.3-astra')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('scans workspace profiles in background, includes shared project notes, caches on disk, and returns detailed briefs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-profiles-root-'))
  const ws = join(root, 'ws-demo')
  try {
    mkdirSync(join(ws, 'src'), { recursive: true })
    mkdirSync(join(ws, 'docs'), { recursive: true })
    mkdirSync(join(ws, 'node_modules', 'ignored-pkg'), { recursive: true })
    writeFileSync(join(ws, 'package.json'), JSON.stringify({
      name: 'demo-app',
      description: 'Cross-workspace orchestration demo',
      scripts: { build: 'vite build', test: 'vitest run' },
      dependencies: { react: '^19.0.0' },
      devDependencies: { typescript: '^5.7.0', vite: '^6.0.0' },
    }))
    writeFileSync(join(ws, 'tsconfig.json'), '{}')
    writeFileSync(join(ws, 'README.md'), '# Demo App\n\nCoordinates multiple agents across workspaces cleanly.\n')
    const notesPath = projectNotesFile(root, ws)
    mkdirSync(dirname(notesPath), { recursive: true })
    writeFileSync(notesPath, '## Shared Notes\nAlways run unit tests before deploying.\n')

    const project = { id: 'p-demo', name: 'ws-demo', path: ws }
    const index = createWorkspaceProfileIndex(root)
    await index.warm([project], 2_000)

    const compact = index.compact(project)
    expect(compact.id).toBe('p-demo')
    expect(compact.stack).toContain('node')
    expect(compact.stack).toContain('typescript')
    expect(compact.summary).toContain('Cross-workspace orchestration demo')
    expect(compact.dirs).toEqual(['docs', 'src'])
    expect(compact.hasNotes).toBe(true)

    const brief = await index.detailed(project)
    expect(brief.scripts).toEqual(['build', 'test'])
    expect(brief.readmeExcerpt).toContain('Coordinates multiple agents')
    expect(brief.notesExcerpt).toContain('Always run unit tests')
    expect(brief.topEntries).not.toContain('node_modules/')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('defaults router to DSH first available model, supports external harness router with read-only runTurn streaming, and falls back when DSH has no models', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-ext-router-'))
  try {
    const turnRequests: HarnessTurnRequest[] = []
    const closedSessions: string[] = []
    const fakeCodex: HarnessProvider = {
      info: {
        id: 'codex',
        name: 'Codex',
        transport: 'managed-cli',
        capabilities: [],
        defaultModel: 'gpt-6.3-astra',
        models: [
          {
            id: 'gpt-6.3-astra',
            name: 'GPT-6.3 Astra',
            reasoningEfforts: [
              { id: 'low', name: 'Low' },
              { id: 'high', name: 'High' },
            ],
            defaultReasoningEffort: 'low',
          },
        ],
      },
      async runTurn(request) {
        turnRequests.push(request)
        request.emit({ type: 'assistant-delta', id: 'r1', channel: 'reasoning', text: 'checking projects...' })
        request.emit({ type: 'assistant-delta', id: 'm1', text: '{"actions":[{"op":"reply","text":"hello from codex"}],"done":true}' })
        request.emit({
          type: 'assistant',
          id: 'm1',
          phase: 'final',
          content: [{ type: 'text', text: '{"actions":[{"op":"reply","text":"hello from codex"}],"done":true}' }],
        })
        return { binding: { harness: 'codex', nativeSessionId: 'codex-native-1' }, status: 'completed' }
      },
      async closeSession(id) {
        closedSessions.push(String(id))
      },
    }

    let dshModels: Array<{ id: string; name: string }> = [
      { id: 'first-dsh-model', name: 'First DSH Model' },
      { id: 'second-dsh-model', name: 'Second DSH Model' },
    ]
    const ctx = {
      on: vi.fn(() => () => {}),
      inject: vi.fn(() => () => {}),
      logger: { debug: vi.fn() },
      get: (name: string) => {
        if (name === 'llm') {
          return {
            listProviders: () => (dshModels.length ? [{ id: 'p-one', name: 'Provider One' }] : []),
            listModels: async () => dshModels,
          }
        }
        if (name === 'workspaceRegistry') {
          return { list: () => [] }
        }
        return undefined
      },
    }
    const runtime = {
      provider: (id: string) => (id === 'codex' ? fakeCodex : undefined),
    }
    const catalog = new HarnessCatalog(join(root, 'catalogs'))
    const { port } = createPulseHost(ctx as never, runtime as never, catalog, async () => ['codex'], root)

    // 1. Default selects DSH + first available enabled DSH model
    const defaultPrepared = await port.prepare(undefined, {})
    expect(defaultPrepared.harness).toBe('dsh')
    expect(defaultPrepared.provider).toBe('p-one')
    expect(defaultPrepared.model).toBe('first-dsh-model')
    const codexWorker = defaultPrepared.workers?.find(w => w.id === 'codex')
    expect(codexWorker?.models[0]?.efforts?.map(e => e.id)).toEqual(['low', 'high'])
    expect(codexWorker?.models[0]?.defaultEffort).toBe('low')

    // 2. Explicit external harness router selection + read-only runTurn streaming + session cleanup
    const codexPrepared = await port.prepare({ harness: 'codex', model: 'gpt-6.3-astra', effort: 'high' }, {})
    expect(codexPrepared.harness).toBe('codex')
    expect(codexPrepared.provider).toBe('')
    expect(codexPrepared.model).toBe('gpt-6.3-astra')
    expect(codexPrepared.effort).toBe('high')

    const streamed: Array<{ type: string; text: string }> = []
    const raw = await port.infer('', 'gpt-6.3-astra', 'SYSTEM_POLICY', '{"inbox":[]}', new AbortController().signal, {
      harness: 'codex',
      effort: 'high',
      onStream: delta => streamed.push(delta),
    })
    expect(raw).toContain('hello from codex')
    expect(streamed).toEqual([
      { type: 'reasoning', text: 'checking projects...' },
      { type: 'text', text: '{"actions":[{"op":"reply","text":"hello from codex"}],"done":true}' },
    ])
    expect(turnRequests).toHaveLength(1)
    expect(turnRequests[0]?.mode).toBe('default')
    expect(turnRequests[0]?.allowSubagents).toBe(false)
    expect(turnRequests[0]?.permission).toEqual({
      sandbox: 'read-only',
      approval: 'never',
      network: false,
      autoApprove: false,
    })
    expect(turnRequests[0]?.unifiedPrompt).toBe('SYSTEM_POLICY')
    expect(turnRequests[0]?.effort).toBe('high')
    expect(await turnRequests[0]?.interaction.approve({ nativeCallId: 'c1', toolName: 'bash', signal: new AbortController().signal })).toBe(false)
    expect(closedSessions).toHaveLength(1)

    // 3. When DSH has 0 enabled models, gracefully fall back to the first available external harness
    dshModels = []
    const { port: fallbackPort } = createPulseHost(ctx as never, runtime as never, catalog, async () => ['codex'], root)
    const fallbackPrepared = await fallbackPort.prepare(undefined, {})
    expect(fallbackPrepared.harness).toBe('codex')
    expect(fallbackPrepared.model).toBe('gpt-6.3-astra')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('reads workspace recentFiles and LOG.md fallback, enforces readFile jail/secret guards, prefers snappy default effort, and streams inferTurn via BlockAssembler', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-host-native-'))
  const ws = join(root, 'ultrasound-wm')
  const outsideFile = join(root, 'outside-secret.txt')
  try {
    mkdirSync(join(ws, '文献调研'), { recursive: true })
    writeFileSync(join(ws, 'LOG.md'), '# Research Log\n\nTracking QCC-WM and US-VLA progress.\n')
    writeFileSync(join(ws, '文献调研', '13_world_model.md'), `# World Model Survey\n\nIncludes QCC-WM, US-VLA, and SonoGym.\n${'detail '.repeat(80)}\n`)
    writeFileSync(join(ws, '.env'), 'API_KEY=super-secret-value\n')
    writeFileSync(outsideFile, 'must not escape workspace')

    const project = { id: 'ws-wm', name: '超声世界模型', path: ws }
    const index = createWorkspaceProfileIndex(root)
    await index.warm([project], 2_000)

    const compact = index.compact(project)
    expect(compact.summary).toContain('Tracking QCC-WM')

    const detailed = await index.detailed(project)
    expect(detailed.readmeExcerpt).toContain('QCC-WM')
    expect(detailed.recentFiles).toContain('LOG.md')
    expect(detailed.recentFiles).toContain('文献调研/13_world_model.md')

    // Safe read inside subdirectory with truncation
    const okRead = await index.readFile(project, '文献调研/13_world_model.md', 300)
    expect(okRead.error).toBeUndefined()
    expect(okRead.content).toContain('World Model Survey')
    expect(okRead.truncated).toBe(true)

    // Reject path traversal & secrets
    const escapeRead = await index.readFile(project, '../outside-secret.txt')
    expect(escapeRead.error).toBeTruthy()
    expect(escapeRead.content).toBeUndefined()
    const secretRead = await index.readFile(project, '.env')
    expect(secretRead.error).toMatch(/sensitive/iu)
    expect(secretRead.content).toBeUndefined()

    // Host inferTurn + snappy auto-default effort (prefers medium over heavy high default)
    const streamCalls: unknown[] = []
    const ctx = {
      on: vi.fn(() => () => {}),
      inject: vi.fn(() => () => {}),
      logger: { debug: vi.fn() },
      get: (name: string) => {
        if (name === 'llm') {
          return {
            listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
            listModels: async () => [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash' }],
            resolveModelInfo: async () => ({
              id: 'deepseek-v4.1-flash',
              name: 'DeepSeek-V4.1-Flash',
              reasoning: {
                efforts: [
                  { id: 'off', name: 'Off' },
                  { id: 'medium', name: 'Medium' },
                  { id: 'high', name: 'High' },
                ],
                defaultEffort: 'high',
              },
            }),
            async *stream(opts: unknown) {
              streamCalls.push(opts)
              yield { type: 'reasoning-delta', index: 0, text: 'Inspecting workspace files...' }
              yield { type: 'tool-call-delta', index: 1, id: 'call_1', name: 'read_project_file', argumentsDelta: '{"project":"ws-wm","path":"LOG.md"}' }
              yield { type: 'text-delta', index: 2, text: 'Checking LOG.md' }
              yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { provider: 'deepseek', opaque: 'rk-1' } }
            },
          }
        }
        if (name === 'workspaceRegistry') return { list: () => [] }
        return undefined
      },
    }
    const runtime = { provider: () => undefined }
    const catalog = new HarnessCatalog(join(root, 'catalogs'))
    const { port } = createPulseHost(ctx as never, runtime as never, catalog, async () => [], root)

    const prepared = await port.prepare(undefined, {})
    expect(prepared.effort).toBe('medium')

    const explicitHigh = await port.prepare({ harness: 'dsh', provider: 'deepseek-official', model: 'deepseek-v4.1-flash', effort: 'high' }, {})
    expect(explicitHigh.effort).toBe('high')

    const deltas: unknown[] = []
    const turn = await port.inferTurn!({
      provider: 'deepseek-official',
      model: 'deepseek-v4.1-flash',
      system: 'SYS',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      tools: [{ name: 'read_project_file', description: 'read', parameters: { type: 'object', properties: {} } }],
      signal: new AbortController().signal,
      effort: 'medium',
      onStream: d => deltas.push(d),
    })

    expect(streamCalls).toHaveLength(1)
    expect(turn.text).toBe('Checking LOG.md')
    expect(turn.toolCalls).toEqual([
      { id: 'call_1', name: 'read_project_file', arguments: { project: 'ws-wm', path: 'LOG.md' } },
    ])
    expect(turn.message.source.replayState).toEqual({ provider: 'deepseek', opaque: 'rk-1' })
    expect(deltas).toEqual([
      { type: 'reasoning', text: 'Inspecting workspace files...' },
      { type: 'tool-call', id: 'call_1', name: 'read_project_file' },
      { type: 'text', text: 'Checking LOG.md' },
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('shares exact scoring with the routing preview and removes excluded workers from dispatch but not the Router', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pulse-routes-'))
  try {
    const model = 'deepseek-v4.1-flash'
    const llm = { listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }], listModels: async () => [{ id: model, name: model }] }
    const ctx = { get: (name: string) => name === 'llm' ? llm : undefined, on: () => () => {}, inject: () => () => {}, logger: { debug: vi.fn() } }
    const { port } = createPulseHost(ctx as never, { provider: () => undefined } as never, new HarnessCatalog(join(root, 'catalogs')), async () => [], root)
    const route = { worker: 'dsh', model, provider: 'deepseek-official' }
    const baseline = await port.prepare(undefined, { dsh: 2 }, true)
    expect(baseline.candidates).toHaveLength(1)
    const base = baseline.candidates![0]!
    expect(base).toMatchObject({ ...route, activeOnHarness: 2, adjustment: { load: 52 } })
    expect(base.info).toMatchObject({ canonical: `deepseek/${model}`, context: expect.any(Number), output: expect.any(Number),
      description: { zh: expect.any(String), en: expect.any(String) }, price: { input: expect.any(Number), output: expect.any(Number) } })
    expect(baseline.priorityCatalog?.candidates).toEqual(baseline.candidates)
    const preferred = { preferences: [{ ...route, action: 'prefer' as const }] }
    const preview = await port.prepare(preferred, { dsh: 2 }, true)
    const dispatch = await port.prepare(preferred, { dsh: 2 })
    expect(preview.candidates![0]).toMatchObject({ ...route, score: base.score + 20, action: 'prefer' })
    expect(dispatch.hints).toContainEqual(expect.objectContaining({ ...route, score: base.score + 20, preferred: true }))
    expect(dispatch.candidates).toBeUndefined()
    const excluded = { preferences: [{ ...route, action: 'exclude' as const }] }
    const filtered = await port.prepare(excluded, {}, true)
    expect(filtered.model).toBe(model)
    expect(filtered.candidates![0]).toMatchObject({ ...route, action: 'exclude' })
    expect(filtered.routes.some(r => r.worker === 'dsh')).toBe(false)
    expect(filtered.hints).toEqual([expect.objectContaining({ worker: 'inventory', i: 0 })])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

it('uses completed text blocks for evaluation and distinguishes stream failures without exposing provider text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orbit-evaluation-'))
  try {
    const model = 'deepseek-v4.1-flash'
    const calls: object[] = []
    let frames: object[] = []
    const llm = { async *stream(input: object) { calls.push(input); yield* frames } }
    const ctx = { get: (name: string) => name === 'llm' ? llm : undefined, on: vi.fn(), logger: { debug: vi.fn() } }
    const { port } = createPulseHost(ctx as never, { provider: () => undefined } as never, new HarnessCatalog(join(root, 'catalogs')), async () => [], root)
    const infer = () => port.infer('deepseek-official', model, 'Calibrate', '{}', new AbortController().signal, { effort: 'high', evaluation: true })
    const stop = { type: 'finish', reason: { kind: 'stop' } }
    const reasoning = { type: 'reasoning-delta', index: 0, text: 'not public' }
    const final = { type: 'block-end', index: 1, block: { type: 'text', text: '[[0,[88,77,66]]]' } }
    frames = [reasoning, final, stop]
    expect(await infer()).toBe(final.block.text)
    expect(calls[0]).toMatchObject({ model, reasoningEffort: 'high', maxTokens: 8192 })
    expect(calls[0]).not.toHaveProperty('tools')
    frames = [reasoning, { type: 'text-delta', index: 1, text: '[[' }, final, stop]
    expect(await infer()).toBe(final.block.text)
    frames = [reasoning, stop]
    await expect(infer()).rejects.toMatchObject({ kind: 'reasoning' })
    frames = [stop]
    await expect(infer()).rejects.toMatchObject({ kind: 'empty' })
    frames = [final]
    await expect(infer()).rejects.toMatchObject({ kind: 'stream' })
    frames = [reasoning, { type: 'finish', reason: { kind: 'max-tokens' } }]
    await expect(infer()).rejects.toMatchObject({ kind: 'truncated' })
    for (const [status, kind] of [[429, 'limited'], [403, 'denied'], [504, 'timeout'], [503, 'provider']] as const) {
      frames = [{ type: 'finish', reason: { kind: 'error', failure: { code: 'untrusted', message: 'not public', status } } }]
      await expect(infer()).rejects.toMatchObject({ kind, status, message: kind })
    }
    frames = [{ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'not public' } } }]
    await expect(infer()).rejects.toMatchObject({ kind: 'aborted' })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
