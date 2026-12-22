import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { Context } from '@deepseek-ai/cordis'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FederatedHarnessRuntime } from '../src/runtime.ts'
import type { HarnessTurnRequest } from '../src/contracts.ts'
import { nativeCommands } from '../src/session-commands.ts'
import { compactCodexThread } from '../src/providers/codex-compact.ts'
import { parseFederatedState } from '../src/state.ts'
import { testAgent, testSession } from './harness.ts'
import { testPreStep } from './tool-turn-fixture.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })

async function mount(harness: 'claude' | 'codex' = 'claude') {
  const root = await mkdtemp(join(tmpdir(), 'together-command-'))
  const ctx = new Context()
  cleanup.push(() => rm(root, { force: true, recursive: true }), async () => { await ctx.fiber.dispose() })
  await ctx.plugin(CommandRuntime)
  const requests: HarnessTurnRequest[] = []
  const listCommands = vi.fn(async (_cwd: string, _signal: AbortSignal) => nativeCommands(['repo:review', 'before']))
  const close = vi.fn(async () => {})
  const compact = vi.fn(async () => {})
  let allocation = 0
  const control = { fail: false, busy: false }
  const model = harness === 'claude' ? 'deepseek-v4.1-flash' : 'gpt-5.6-luna'
  await ctx.plugin(scope => {
    const runtime = new FederatedHarnessRuntime(scope, { handoffRoot: root, remoteSettingsPath: join(root, 'settings.json'),
      newConversationDefaults: { harness: 'dsh', mode: 'default' } })
    runtime.register({
      info: { id: harness, name: harness, transport: 'managed-cli', capabilities: [] },
      ...(harness === 'codex' ? { compactThread: compact } : { listCommands }), canRotate: () => !control.busy, closeSession: close,
      async runTurn(request) {
        requests.push(request)
        const binding = { nativeSessionId: request.binding?.nativeSessionId ?? `thread-${++allocation}`,
          cursor: (request.binding?.cursor ?? 0) + 1, updatedAt: new Date().toISOString(), model,
          ...(harness === 'claude' && { commands: [{ name: 'repo:review', description: 'Review files', hint: '<path>' }] }) }
        await request.persistBinding?.(binding)
        if (control.fail) throw new Error('startup refused')
        await request.onPromptAccepted?.(binding)
        request.emit({ type: 'assistant', id: `reply-${requests.length}`, phase: 'final', model,
          content: [{ type: 'text', text: 'Preserve this complete description of previous work for the next turn.' }] })
        return { status: 'completed', binding }
      },
    })
  })
  const session = testSession(root, 'caller')
  const followup = vi.fn<(message: UserMessage) => void>()
  const agent = { ...testAgent(ctx, session), followup }
  ctx.federatedHarness['liveAgents'] = { get: id => id === session.id ? agent : undefined }
  const discover = (expected = harness) => ctx.federatedHarness.discoverCommands(session.id, expected)
  const select = (id: 'codex' | 'claude' | 'dsh') => ctx.federatedHarness.select(agent, id, 'default', id === 'dsh' ? undefined : model)
  await select(harness)
  const store = ctx.federatedHarness['state']
  const state = () => store.read(session)
  const run = async (line: string) => (await ctx.commands.execute(agent, line, [], new AbortController().signal))?.result
  let turn = 0
  const send = async (message: UserMessage) => {
    session.append('turn/start', { turn: ++turn })
    try {
      await testPreStep(ctx, ctx, 'agent/pre-step', { agent, messages: [message], turn, step: 1, signal: new AbortController().signal },
        async () => ({ kind: 'enter' as const, messages: [message] }))
    } finally { session.append('turn/end', { turn, reason: { kind: 'completed' } }) }
  }
  const catalog = () => ctx.commands.list(agent).map(row => row.name)
  return { agent, ctx, state, control, compact, close, listCommands, discover, root, requests, run, select, send, catalog, followup }
}

describe('Together session commands', () => {
  it('keeps valid native names and hints, hiding terminal commands and malformed data', () => {
    expect(nativeCommands(['exit', null, true, 'bad cmd', '/foo', { name: 'foo', description: 'A\nB', input: { hint: 'file' } }], ['exit']))
      .toEqual([{ name: 'foo', description: 'A B', hint: 'file' }])
    expect(nativeCommands(Array.from({ length: 500 }, (_, i) => `cmd${i}`))).toHaveLength(128)
  })

  it('previews workspace commands without allocating a binding and uses the real directory after the first command', async () => {
    const f = await mount()
    const initial = await f.state()
    const names = ['claude-repo-review', 'claude-before']
    expect(await f.discover('codex')).toBeNull()
    expect(await f.discover()).toEqual({ added: true, names })
    expect(f.catalog()).toContain('claude-before')
    expect(await f.discover()).toEqual({ added: false, names })
    expect(f.listCommands).toHaveBeenCalledExactlyOnceWith(f.root, expect.any(AbortSignal))
    expect(await f.state()).toBe(initial)
    expect(f.requests).toHaveLength(0)
    expect(f.followup).not.toHaveBeenCalled()
    expect(await f.run('/claude-repo-review  a b')).toMatchObject({ kind: 'success' })
    const input = f.followup.mock.calls[0]![0]
    await f.send(input)
    expect(f.requests).toHaveLength(1)
    expect(f.requests[0]).toMatchObject({ nativeCommand: 'repo:review', prompt: '/repo:review  a b' })
    expect(f.requests[0]?.binding).toBeUndefined()
    expect(f.catalog()).not.toContain('claude-before')
    expect(f.catalog()).toContain('claude-repo-review')
    expect((await f.state()).bindings.claude?.nativeSessionId).toBe('thread-1')
    expect(await f.discover()).toEqual({ added: false, names: ['claude-repo-review'] })
    expect(f.listCommands).toHaveBeenCalledOnce()
    await expect(f.send(input)).rejects.toThrow('no longer belongs')
  })

  it('reports only registered aliases in provider order even if the host sorts its catalog', async () => {
    const f = await mount()
    f.ctx.commands.register({ name: 'claude-claimed', description: 'Other plugin', handler: () => ({ kind: 'success' }) })
    f.listCommands.mockResolvedValueOnce(nativeCommands(['z', 'foo:bar', 'claimed', 'foo.bar', 'a']))
    expect(await f.discover()).toEqual({ added: true, names: ['claude-z', 'claude-a'] })
    expect(f.catalog().filter(name => name.startsWith('claude-'))).toEqual(['claude-a', 'claude-claimed', 'claude-z'])
  })

  it('joins in-flight requests and drops late directories even after switching back', async () => {
    const f = await mount()
    const pending = Promise.withResolvers<ReturnType<typeof nativeCommands>>()
    f.listCommands.mockReturnValueOnce(pending.promise)
    const first = f.discover(), second = f.discover()
    await vi.waitFor(() => expect(f.listCommands).toHaveBeenCalledOnce())
    await f.select('dsh')
    expect(f.listCommands.mock.calls[0]![1].aborted).toBe(true)
    await f.select('claude')
    pending.resolve(nativeCommands(['obsolete']))
    expect(await Promise.all([first, second])).toEqual([null, null])
    expect(f.catalog()).not.toContain('claude-obsolete')
    expect((await f.discover())?.added).toBe(true)
    await f.select('dsh')
    expect(f.catalog()).not.toContain('claude-before')
  })

  it('invalidates previews and queued actions on external profile changes before reading the cached directory', async () => {
    const f = await mount()
    let account = 'first'
    const stop = f.ctx.federatedHarness.watchAccount('claude', async () => account)
    try {
      expect((await f.discover())?.added).toBe(true)
      expect(await f.run('/claude-before')).toMatchObject({ kind: 'success' })
      account = 'second'
      f.listCommands.mockResolvedValueOnce(nativeCommands(['second']))
      expect(await f.discover()).toEqual({ added: true, names: ['claude-second'] })
      expect(f.catalog()).not.toContain('claude-before')
      expect(f.catalog()).toContain('claude-second')
      await expect(f.send(f.followup.mock.calls[0]![0])).rejects.toThrow('no longer belongs')
      expect(f.requests).toHaveLength(0)
      await f.ctx.federatedHarness.withAccountSwitch('claude', async () => {})
      expect(f.catalog()).not.toContain('claude-second')
    } finally { stop() }
  })

  it('discards an in-flight preview when its executable changes and retries on the next open', async () => {
    const f = await mount()
    const pending = Promise.withResolvers<ReturnType<typeof nativeCommands>>()
    f.listCommands.mockReturnValueOnce(pending.promise)
    const first = f.discover()
    await vi.waitFor(() => expect(f.listCommands).toHaveBeenCalledOnce())
    f.ctx.federatedHarness.invalidateCommandPreviews('claude')
    expect(f.listCommands.mock.calls[0]![1].aborted).toBe(true)
    pending.resolve(nativeCommands(['obsolete']))
    expect(await first).toBeNull()
    expect((await f.discover())?.added).toBe(true)
    expect(f.catalog()).not.toContain('claude-obsolete')
    expect(f.catalog()).toContain('claude-before')
  })

  it('forwards the first slash verbatim and defers the prior conversation to the next ordinary request', async () => {
    const f = await mount()
    f.agent.session.append('user/message', user('Earlier DSH request'), { surfaceOp: 'append' })
    await f.discover()
    await f.run('/claude-before')
    await f.send(f.followup.mock.calls[0]![0])
    expect(f.requests).toHaveLength(1)
    expect(f.requests[0]?.prompt).toBe('/before')
    expect(f.requests[0]?.structuredHandoff).toBeUndefined()
    expect((await f.state()).handoffRequired).toBe(true)
    await f.send(user('next question'))
    expect(f.requests.at(-1)?.structuredHandoff?.userText).toBe('next question')
    expect(f.requests.at(-1)?.binding?.nativeSessionId).toBe('thread-1')
    expect((await f.state()).handoffRequired).toBe(false)
  })

  it('registers only for the owning session and preserves the exact native command and arguments', async () => {
    const f = await mount()
    await f.send(user('hello'))
    const other = testAgent(f.ctx, testSession(f.root, 'other'))
    expect(f.ctx.commands.find(other, 'claude-repo-review')).toBeUndefined()
    expect(f.ctx.commands.find(f.agent, 'claude-repo-review')).toMatchObject({ description: 'claude · Review files', input: { hint: '<path>' } })
    expect((await f.run('/claude-repo-review  a b'))?.kind).toBe('success')
    const input = f.followup.mock.calls[0]![0]
    await f.send(input)
    expect(f.requests.at(-1)).toMatchObject({ nativeCommand: 'repo:review', prompt: '/repo:review  a b', binding: { nativeSessionId: 'thread-1' } })
    await f.select('dsh')
    expect(f.catalog()).not.toContain('claude-repo-review')
    await expect(f.send(input)).rejects.toThrow('no longer belongs')
    await f.select('claude')
    expect(f.catalog()).toContain('claude-repo-review')
    f.requests.at(-1)!.onCommands?.('thread-1', [])
    await vi.waitFor(() => expect(f.catalog()).not.toContain('claude-repo-review'))
  })

  it('refreshes hints without shadowing host commands or accepting ambiguous aliases', async () => {
    const f = await mount()
    f.ctx.commands.register({ name: 'claude-local', description: 'Local action', handler: () => ({ kind: 'success' }) })
    await f.send(user('load menu'))
    const notify = f.requests.at(-1)!.onCommands!
    notify('thread-1', nativeCommands(['local', 'repo:apply', 'repo.apply', 'clear']))
    await vi.waitFor(() => expect(f.catalog()).toContain('claude-clear'))
    expect(f.ctx.commands.find(f.agent, 'claude-local')?.description).toBe('Local action')
    expect(f.ctx.commands.find(f.agent, 'claude-clear')?.input).toEqual({ hint: '[args]' })
    expect(f.catalog()).not.toContain('claude-repo-apply')
    expect(f.catalog()).not.toContain('claude-repo-review')
    notify('other-thread', nativeCommands(['stale']))
    await f.state()
    expect(f.catalog()).not.toContain('claude-stale')
    expect(await f.run('/claude-clear')).toMatchObject({ kind: 'success' })
    await f.send(f.followup.mock.calls[0]![0])
    expect(f.requests.at(-1)?.prompt).toBe('/clear')
  })

  it('checks syntax, reports pending mode, cancels and clears a request on a route change', async () => {
    const f = await mount()
    expect(await f.run('/hcompact bogus')).toMatchObject({ kind: 'error' })
    await f.run('/hcompact notes')
    expect((await f.state()).pendingCompaction).toBeUndefined()
    await f.send(user('hello'))
    await f.run('/hcompact notes')
    expect(await f.run('/hcompact status')).toMatchObject({ text: expect.stringContaining('notes') })
    const persisted = JSON.parse(JSON.stringify(await f.state()))
    expect(parseFederatedState(persisted, 'caller').pendingCompaction).toEqual({ harness: 'claude', mode: 'notes' })
    expect(() => parseFederatedState({ ...persisted, pendingCompaction: { harness: 'codex', mode: 'notes' } }, 'caller')).toThrow('pending compaction')
    expect(f.catalog()).not.toContain('claude-repo-review')
    await f.run('/hcompact cancel')
    expect(f.catalog()).toContain('claude-repo-review')
    await f.run('/hcompact auto')
    await f.select('dsh')
    expect((await f.state()).pendingCompaction).toBeUndefined()
  })

  it.each(['summary', 'notes', 'minimal'])('rotates once using %s, excluding native discovery metadata from the handoff', async mode => {
    const f = await mount()
    await f.send(user('first'))
    expect((await f.run(`/hcompact ${mode}`))?.kind).toBe('success')
    expect(f.requests).toHaveLength(1)
    await f.send(user('next'))
    const target = f.requests.at(-1)!
    expect(target.binding).toBeUndefined()
    expect(target.prompt).toContain('next')
    expect(f.requests).toHaveLength(mode === 'summary' ? 3 : 2)
    if (mode === 'summary') expect(f.requests[1]?.binding?.nativeSessionId).toBe('thread-1')
    const envelope = JSON.parse(await readFile(target.handoffPath!, 'utf8'))
    expect(envelope.handoff.requestedMode).toBe(mode)
    expect(envelope.bindings.claude.commands).toBeUndefined()
    expect((await f.state()).pendingCompaction).toBeUndefined()
    await f.send(user('again'))
    expect(f.requests.at(-1)?.binding?.nativeSessionId).toBe('thread-2')
    expect(f.requests.at(-1)?.handoffPath).toBeUndefined()
  })

  it('retains the source binding through background work and a refused allocation', async () => {
    const f = await mount()
    await f.send(user('first'))
    await f.run('/hcompact minimal')
    f.control.busy = true
    await expect(f.send(user('busy'))).rejects.toThrow('后台任务')
    expect(f.close).not.toHaveBeenCalled()
    f.control.busy = false
    f.control.fail = true
    await expect(f.send(user('refused'))).rejects.toThrow('startup refused')
    expect((await f.state()).bindings.claude?.nativeSessionId).toBe('thread-1')
    expect((await f.state()).pendingCompaction?.mode).toBe('minimal')
    f.control.fail = false
    await f.send(user('retry'))
    expect((await f.state()).bindings.claude?.nativeSessionId).toBe('thread-3')
  })

  it('uses the native maintenance endpoint without sending a prompt', async () => {
    const f = await mount('codex')
    await f.send(user('hello'))
    expect(f.catalog()).toContain('codex-compact')
    expect(await f.run('/codex-compact')).toMatchObject({ kind: 'success' })
    expect(f.compact).toHaveBeenCalledWith('thread-1', f.root, expect.any(AbortSignal))
    expect(f.requests).toHaveLength(1)
  })
})

describe('Codex compaction acknowledgements', () => {
  it.each(['confirmed', 'missing item', 'aborted', 'wrong thread'])('waits for the matching completed item: %s', async outcome => {
    const input = new PassThrough()
    const output = new PassThrough()
    const transport = new JsonRpcLineTransport(input, output)
    const controller = new AbortController()
    const send = (frame: object) => input.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
    output.on('data', chunk => {
      const { id, method } = JSON.parse(String(chunk))
      if (!id) return
      queueMicrotask(() => {
        send({ id, result: method === 'thread/resume' ? { thread: { id: outcome === 'wrong thread' ? 'other' : 't' } } : {} })
        if (method !== 'thread/compact/start') return
        if (outcome === 'aborted') return controller.abort(new Error('cancelled'))
        send({ method: 'turn/started', params: { threadId: 't', turn: { id: 'c' } } })
        send({ method: 'item/completed', params: { threadId: outcome === 'missing item' ? 'other' : 't', turnId: 'c', item: { type: 'contextCompaction' } } })
        send({ method: 'turn/completed', params: { threadId: 't', turn: { id: 'c', status: 'completed' } } })
      })
    })
    try {
      const result = compactCodexThread(transport, '1.0.0', 't', '/tmp', controller.signal)
      if (outcome === 'confirmed') await expect(result).resolves.toBeUndefined()
      else await expect(result).rejects.toThrow(/confirm compaction|cancelled|different thread/u)
    } finally { transport.close(); input.end(); output.end() }
  })
})
