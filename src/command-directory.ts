/** Human-only slash commands advertised by the current native conversation. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import type { ExternalHarnessId, FederatedSessionState } from './contracts.ts'
import { currentThread, type NativeCommand } from './session-commands.ts'

/** Only the command-injected plugin scope owns registrations; the key is the receiving agent. */
export class NativeCommandDirectory {
  private readonly active = new WeakMap<Agent, { scope: Scope; stamp: string }>()

  constructor(private readonly ctx: Context, private readonly read: (agent: Agent) => Promise<FederatedSessionState>,
    private readonly compact: (invocation: CommandInvocation, thread: string) => Promise<CommandResult>) {}

  /** Remove the old layer synchronously before a replacement can register. */
  clear(agent: Agent): void {
    const previous = this.active.get(agent)
    this.active.delete(agent)
    const disposing = previous?.scope.rawDispose()
    if (disposing) void disposing.catch(error => this.ctx.logger.warn('Together: command cleanup failed: %s', String(error)))
  }

  /** Publish only commands for a resumed, accepted thread. Never shadow a DSH command. */
  sync(agent: Agent, state: FederatedSessionState, nativeCompact: boolean): void {
    const harness = state.selected.harness
    if (harness === 'dsh') return this.clear(agent)
    const binding = currentThread(state, harness, Number(agent.session.seq))
    if (!binding || (!nativeCompact && !binding.commands?.length)) return this.clear(agent)
    const thread = binding.nativeSessionId
    const stamp = JSON.stringify([harness, thread, nativeCompact, binding.commands])
    if (this.active.get(agent)?.stamp === stamp) return
    this.clear(agent)
    const scope = createScope(this.ctx, agent)
    this.active.set(agent, { scope, stamp })
    const registry = scope.ctx.commands
    const prefix = `${harness}-`
    if (nativeCompact && !registry.find(agent, `${prefix}compact`)) registry.register({
      name: `${prefix}compact`, description: `${harness} · Compact this native thread in place`,
      handler: invocation => this.compact(invocation, thread),
    })
    const aliases = new Map<string, NativeCommand | null>()
    for (const row of binding.commands ?? []) {
      const name = prefix + row.name.replace(/[:.]/gu, '-').toLowerCase()
      aliases.set(name, aliases.has(name) ? null : row)
    }
    for (const [name, row] of aliases) {
      if (!row || registry.find(agent, name)) continue
      registry.register({
        name, description: `${harness} · ${row.description}`,
        // Picking a remote command edits the draft. Only a subsequent submit may start it.
        input: { hint: row.hint ?? '[args]' },
        handler: invocation => this.forward(invocation, harness, thread, row.name),
      })
    }
  }

  private async forward({ agent, signal, rawInput }: CommandInvocation, harness: ExternalHarnessId,
    session: string, name: string): Promise<CommandResult> {
    const binding = currentThread(await this.read(agent), harness, Number(agent.session.seq))
    signal.throwIfAborted()
    if (agent.status !== 'idle' || binding?.nativeSessionId !== session || !binding.commands?.some(row => row.name === name)) {
      return { kind: 'error', text: `/${name} is unavailable: wait for the current ${harness} thread to be idle and ready.` }
    }
    const text = `/${name}${rawInput}`
    agent.followup(createUserMessage({
      source: { kind: 'federated-command', harness, name, session, form: 'notice', summary: `${harness} · /${name}` },
      content: [{ type: 'text', text }],
    }))
    return { kind: 'success', text: `Queued /${name} for ${harness}.` }
  }
}
