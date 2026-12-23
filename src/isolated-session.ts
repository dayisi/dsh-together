/** Isolated, ephemeral tool-only turns across native DSH and router-capable external Harnesses. */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ReasoningEffortId, type ToolSchema } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { HarnessId } from './contracts.ts'
import { isRouterHarness } from './harness-ids.ts'
import { openOrbitMcp } from './providers/acp-mcp-http.ts'
import type { FederatedHarnessRuntime } from './runtime.ts'

/** Request to run a single isolated, ephemeral tool-only turn. */
export interface IsolatedTurnRequest {
  readonly harness: HarnessId
  readonly provider: string
  readonly model: string
  readonly effort?: string
  readonly system: string
  readonly input: string
  readonly tools: readonly ToolSchema[]
  execute(name: string, args: Readonly<Record<string, unknown>>): Promise<{ result: object; isError?: boolean }>
  readonly signal: AbortSignal
  onStream?(event: { readonly type: 'reasoning' | 'text'; readonly text: string }): void
}

const owned = new WeakMap<Agent, Set<unknown>>()

/** @param agent Session owner. @returns Whether this is an isolated extension turn. */
export function isIsolatedAgent(agent: Agent): boolean {
  return owned.has(agent)
}

/** Match the registered object, never a tool name or a claimed message source. */
export function isIsolatedTool(agent: Agent | undefined, definition: unknown): boolean {
  return !!agent && owned.get(agent)?.has(definition) === true
}

const output: ToolDefinition['output'] = {
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  render: (_, value) => [{ type: 'text', text: z.object({ text: z.string() }).parse(value).text }],
}

async function runDshIsolated(ctx: Context, cwd: string, request: IsolatedTurnRequest): Promise<string> {
  const { provider, model, effort, signal, system, input } = request
  const agents = ctx.get('agents')
  if (!agents) throw new Error('Isolated turn: DSH agent service unavailable')
  const handle = await agents.create({
    sessionId: SessionId(randomUUID()),
    meta: { cwd, origin: 'subagent' },
    signal,
    agentOptions: { provider, model, ...(effort && { reasoningEffort: ReasoningEffortId(effort) }) },
    setup(scope, agent) {
      const prompt = scope.get('systemPrompt')
      const tools = scope.get('tools')
      if (!prompt || !tools) throw new Error('Isolated turn: DSH prompt or tool isolation unavailable')
      const definitions = new Set<ToolDefinition>()
      owned.set(agent, definitions)
      prompt.section({ name: 'orbit-router', order: 0, text: system, complete: true, interpolate: false })
      prompt.suppressRuntimeContext()
      tools.restrict({ allow: [] })
      for (const tool of request.tools) {
        const definition: ToolDefinition = {
          ...tool,
          output,
          execute: async (args, exec) => {
            exec.signal.throwIfAborted()
            const response = await request.execute(tool.name, z.record(z.string(), z.unknown()).parse(args))
            return { text: JSON.stringify(response.result) }
          },
        }
        tools.register(definition)
        definitions.add(definition)
      }
      scope.on('agent/assistant-stream', ({ agent: subject, frame }) => {
        if (subject !== agent || frame.type !== 'chunk') return
        const chunk = frame.chunk
        if (chunk.type === 'reasoning-delta' || chunk.type === 'text-delta') {
          request.onStream?.({ type: chunk.type === 'text-delta' ? 'text' : 'reasoning', text: chunk.text })
        }
      })
    },
  })
  const { agent } = handle
  const stop = () => agent.cancel({ kind: 'hook', reason: 'Isolated turn stopped' })
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', stop, { once: true })
    const start = agent.session.seq
    agent.followup(createUserMessage({
      source: { kind: 'federated-background', harness: 'dsh', form: 'notice', summary: 'Orbit' },
      content: [{ type: 'text', text: input }],
    }))
    await agent.whenIdle()
    signal.throwIfAborted()
    const events = agent.session.snapshotEvents(start)
    const end = events.findLast(e => e.type === 'turn/end')
    if (!end) throw new Error('Isolated turn: missing native turn result')
    if (end.data.reason.kind === 'error') throw new Error(end.data.reason.error.message)
    if (end.data.reason.kind !== 'completed') throw new Error(`Isolated turn: ${end.data.reason.kind}`)
    const last = events.findLast(e => e.type === 'assistant/message' && e.data.turn === end.data.turn && !e.data.interrupted)
    return last?.type === 'assistant/message' ? last.data.message.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('\n') : ''
  } finally {
    signal.removeEventListener('abort', stop)
    try { await handle.dispose() } finally { owned.delete(agent) }
  }
}

/**
 * Execute a single isolated, ephemeral tool-only turn on a router-capable Harness.
 * @param ctx - Host Cordis context.
 * @param runtime - Federated Harness runtime owning external providers.
 * @param cwd - Private working directory isolated from worker workspaces.
 * @param request - Turn parameters, tool schemas, and tool executor.
 * @returns Final assistant text from the isolated turn.
 */
export async function runIsolatedTurn(
  ctx: Context,
  runtime: FederatedHarnessRuntime,
  cwd: string,
  request: IsolatedTurnRequest,
): Promise<string> {
  const { harness, signal, model, effort, system, input, tools, execute } = request
  signal.throwIfAborted()
  if (!isRouterHarness(harness)) throw new Error(`No isolated Router session for ${harness}`)
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  if (harness === 'dsh') return runDshIsolated(ctx, cwd, request)
  const adapter = runtime.provider(harness)
  if (!adapter) throw new Error(`External router harness unavailable: ${harness}`)
  const dshSessionId = SessionId(randomUUID())
  const bridge = harness !== 'codex' && tools.length ? await openOrbitMcp(request, signal) : undefined
  let finalText = ''
  let streamedText = ''
  try {
    const outcome = await adapter.runTurn({
      dshSessionId,
      cwd,
      mode: 'default',
      allowSubagents: false,
      permission: { sandbox: 'read-only', approval: 'never', network: false, autoApprove: false },
      ...(model && { model }),
      ...(effort && { effort }),
      unifiedPrompt: system,
      prompt: input,
      orbit: { tools, execute, ...(bridge && { endpoint: bridge.entry }) },
      images: [],
      currentMessages: [],
      signal,
      steering: () => {},
      interaction: { approve: async () => false, ask: async () => ({ selected: [] }) },
      emit: event => {
        if (event.type === 'assistant-delta') {
          const type = event.channel === 'reasoning' ? 'reasoning' : 'text'
          if (type === 'text') streamedText += event.text
          request.onStream?.({ type, text: event.text })
        } else if (event.type === 'assistant') {
          finalText = event.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('')
          streamedText = ''
        }
      },
    })
    signal.throwIfAborted()
    if (outcome.status === 'interrupted') throw new Error(`Isolated turn: ${harness} interrupted`)
    return streamedText || finalText
  } finally {
    try { await bridge?.close() } finally { await adapter.closeSession?.(dshSessionId) }
  }
}
