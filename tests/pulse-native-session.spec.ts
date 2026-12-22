import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { isOrbitAgent, isOrbitTool, runRouterSession } from '../src/pulse/native-session.ts'
import type { RouterSessionRequest } from '../src/pulse/engine.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'orbit-native-'))
  dirs.push(cwd)
  const abort = new AbortController()
  const request: RouterSessionRequest = {
    harness: 'dsh', provider: 'deepseek-official', model: 'deepseek-v4.1-flash', effort: 'high', system: 'Router', input: 'inbox',
    signal: abort.signal, tools: [{ name: 'find', description: 'find', parameters: { type: 'object' } }],
    execute: vi.fn(async () => ({ result: { count: 1 } })), onStream: vi.fn(),
  }
  const tools = { restrict: vi.fn(), register: vi.fn() }
  const prompt = { section: vi.fn(), suppressRuntimeContext: vi.fn() }
  const scope = { get: (key: string) => key === 'tools' ? tools : key === 'systemPrompt' ? prompt : undefined, on: vi.fn() }
  const agent = { followup: vi.fn(), cancel: vi.fn(), whenIdle: vi.fn(async () => {}), session: { seq: 0, snapshotEvents: vi.fn(() => [
    { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text: 'finished' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]) } }
  const dispose = vi.fn(async () => {})
  const create = vi.fn(async ({ setup }: { setup(scope: object, agent: object): void }) => { setup(scope, agent); return { agent, dispose } })
  const ctx = { get: (name: string) => name === 'agents' ? { create } : undefined }
  const run = () => runRouterSession(ctx as never, {} as never, cwd, request)
  return { run, agent, request, abort, create, prompt, scope, tools, dispose }
}

it('lets DSH drive a fresh session with the exact prompt and only its own local tools', async () => {
  const f = fixture()
  f.agent.whenIdle.mockImplementationOnce(async () => {
    expect(isOrbitAgent(f.agent as never)).toBe(true)
    const tool = f.tools.register.mock.calls[0]![0]
    expect(isOrbitTool(f.agent as never, tool)).toBe(true)
    expect(isOrbitTool(f.agent as never, { ...tool })).toBe(false)
    expect(isOrbitTool({} as never, tool)).toBe(false)
    expect(await tool.execute({ query: 'abc' }, { signal: f.abort.signal })).toEqual({ text: '{"count":1}' })
    const stream = f.scope.on.mock.calls[0]![1]
    for (const agent of [{}, f.agent]) stream({ agent, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'partial' } } })
  })
  await expect(f.run()).resolves.toBe('finished')
  expect(f.create).toHaveBeenCalledOnce()
  expect(f.create.mock.calls[0]![0]).toMatchObject({ meta: { origin: 'subagent' }, agentOptions: {
    provider: f.request.provider, model: f.request.model, reasoningEffort: 'high' } })
  expect(f.create.mock.calls[0]![0]).not.toHaveProperty('agentOptions.maxTokens')
  expect(f.prompt.section).toHaveBeenCalledWith(expect.objectContaining({ text: 'Router', complete: true, interpolate: false }))
  expect(f.prompt.suppressRuntimeContext).toHaveBeenCalledOnce()
  expect(f.tools.restrict).toHaveBeenCalledWith({ allow: [] })
  expect(f.tools.register).toHaveBeenCalledOnce()
  expect(f.agent.followup).toHaveBeenCalledOnce()
  expect(f.request.execute).toHaveBeenCalledWith('find', { query: 'abc' })
  expect(f.request.onStream).toHaveBeenCalledOnce()
  expect(f.dispose).toHaveBeenCalledOnce()
  expect(isOrbitAgent(f.agent as never)).toBe(false)
})

it('cancels and disposes the owned agent without a second prompt or a late result', async () => {
  const f = fixture()
  f.agent.whenIdle.mockImplementationOnce(async () => f.abort.abort())
  await expect(f.run()).rejects.toMatchObject({ name: 'AbortError' })
  expect(f.agent.cancel).toHaveBeenCalledOnce()
  expect(f.agent.followup).toHaveBeenCalledOnce()
  expect(f.dispose).toHaveBeenCalledOnce()
})

it('revokes the session and its exact tools even when native disposal fails', async () => {
  const f = fixture()
  f.dispose.mockRejectedValueOnce(new Error('dispose failed'))
  await expect(f.run()).rejects.toThrow('dispose failed')
  expect(isOrbitAgent(f.agent as never)).toBe(false)
  expect(isOrbitTool(f.agent as never, f.tools.register.mock.calls[0]![0])).toBe(false)
})

it('refuses an unsupported Router instead of starting an unrestricted ACP session', async () => {
  const f = fixture()
  f.request.harness = 'cursor'
  await expect(f.run()).rejects.toThrow('No isolated Router session')
  expect(f.create).not.toHaveBeenCalled()
})
