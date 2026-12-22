/** Human-only slash commands advertised by the current native conversation. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createScope, type Scope } from '@deepseek-ai/dsh-scope'
import type { ExternalHarnessId, FederatedSessionState } from './contracts.ts'
import { commandBinding, currentThread, type CommandDiscovery, type NativeCommand } from './session-commands.ts'

interface Preview {
  readonly state: FederatedSessionState
  readonly id: string
  readonly rows: readonly NativeCommand[]
}

/** Only the command-injected plugin scope owns registrations; the key is the receiving agent. */
export class NativeCommandDirectory {
  private readonly active = new Map<Agent, { scope: Scope; removers: (() => void)[]; names: string[]; stamp: string; preview?: Preview }>()
  private readonly probes = new Map<Agent, { harness: ExternalHarnessId; controller: AbortController; done: Promise<CommandDiscovery | null> }>()

  constructor(private readonly ctx: Context, private readonly read: (agent: Agent) => Promise<FederatedSessionState>,
    private readonly compact: (invocation: CommandInvocation, thread: string) => Promise<CommandResult>) {
    ctx.effect(() => async () => {
      const probes = [...this.probes.values()]
      for (const probe of probes) probe.controller.abort()
      for (const agent of this.active.keys()) this.clear(agent)
      await Promise.allSettled(probes.map(probe => probe.done))
    })
  }

  /** Drop only in-memory previews when the account or CLI providing them changes. */
  invalidatePreviews(harness: ExternalHarnessId): void {
    for (const [agent, probe] of this.probes) if (probe.harness === harness) this.clear(agent)
    for (const [agent, entry] of this.active) if (entry.preview?.state.selected.harness === harness) this.clear(agent)
  }

  /** Remove the old layer synchronously before a replacement can register. */
  clear(agent: Agent): void {
    this.probes.get(agent)?.controller.abort()
    this.probes.delete(agent)
    const previous = this.active.get(agent)
    this.active.delete(agent)
    if (!previous) return
    // Scope teardown may yield between effects. Free all names before checking the new layer for collisions.
    for (const remove of previous.removers) remove()
    const disposing = previous.scope.rawDispose()
    if (disposing) void disposing.catch(error => this.ctx.logger.warn('Together: command cleanup failed: %s', String(error)))
  }

  /** @returns The current command order, or null if this session has no available directory. */
  async discover(agent: Agent, state: FederatedSessionState, load: (signal: AbortSignal) => Promise<readonly NativeCommand[]>): Promise<CommandDiscovery | null> {
    const harness = state.selected.harness
    if (harness === 'dsh' || state.pendingCompaction) return null
    const binding = commandBinding(state, harness, Number(agent.session.seq))
    if (state.bindings[harness] && !binding) return null
    const cached = this.active.get(agent)
    if (binding?.commands !== undefined || cached?.preview?.state === state) {
      return cached?.names.length ? { added: false, names: cached.names } : null
    }
    if (agent.status !== 'idle') return null
    if (cached?.preview) this.clear(agent)
    const current = this.probes.get(agent)
    if (current) return current.done
    const controller = new AbortController()
    const done = (async () => {
      const rows = await load(controller.signal)
      if (!rows.length || await this.read(agent) !== state || agent.status !== 'idle' || controller.signal.aborted) return null
      this.probes.delete(agent)
      this.sync(agent, state, false, { state, id: `preview:${randomUUID()}`, rows })
      const names = this.active.get(agent)?.names
      return names?.length ? { added: true, names } : null
    })()
    this.probes.set(agent, { harness, controller, done })
    try { return await done }
    finally { if (this.probes.get(agent)?.controller === controller) this.probes.delete(agent) }
  }

  /** @returns Whether a queued command still belongs to the same preview or native thread. */
  accepts(agent: Agent, state: FederatedSessionState, harness: ExternalHarnessId, session: string, name: string): boolean {
    if (state.selected.harness !== harness || state.pendingCompaction) return false
    const binding = commandBinding(state, harness, Number(agent.session.seq))
    if (binding?.nativeSessionId === session) return binding.commands?.some(row => row.name === name) === true
    const preview = this.active.get(agent)?.preview
    return preview?.id === session && preview.state === state && preview.rows.some(row => row.name === name)
      && (!state.bindings[harness] || !!binding)
  }

  /** Publish native commands separately from operations requiring an accepted, current thread. */
  sync(agent: Agent, state: FederatedSessionState, canCompact: boolean, preview?: Preview): void {
    const harness = state.selected.harness
    if (harness === 'dsh') return this.clear(agent)
    const seq = Number(agent.session.seq)
    const binding = commandBinding(state, harness, seq)
    const nativeCompact = canCompact && !!currentThread(state, harness, seq)
    const commands = preview?.rows ?? binding?.commands ?? []
    const thread = preview?.id ?? binding?.nativeSessionId
    if (!thread || (!nativeCompact && !commands.length)) return this.clear(agent)
    const stamp = JSON.stringify([harness, thread, nativeCompact, commands])
    if (this.active.get(agent)?.stamp === stamp) return
    this.clear(agent)
    const scope = createScope(this.ctx, agent)
    const removers: (() => void)[] = []
    const names: string[] = []
    this.active.set(agent, { scope, removers, names, stamp, ...(preview && { preview }) })
    const registry = scope.ctx.commands
    const prefix = `${harness}-`
    if (nativeCompact && !registry.find(agent, `${prefix}compact`)) removers.push(registry.register({
      name: `${prefix}compact`, description: `${harness} · Compact this native thread in place`,
      handler: invocation => this.compact(invocation, thread),
    }))
    const aliases = new Map<string, NativeCommand | null>()
    for (const row of commands) {
      const name = prefix + row.name.replace(/[:.]/gu, '-').toLowerCase()
      aliases.set(name, aliases.has(name) ? null : row)
    }
    for (const [name, row] of aliases) {
      if (!row || registry.find(agent, name)) continue
      removers.push(registry.register({
        name, description: `${harness} · ${row.kind === 'skill' ? 'Skill · ' : ''}${row.description}`,
        // Picking a remote command edits the draft. Only a subsequent submit may start it.
        input: { hint: row.hint ?? '[args]' },
        handler: invocation => this.forward(invocation, harness, thread, row.name),
      }))
      names.push(name)
    }
  }

  private async forward({ agent, signal, rawInput }: CommandInvocation, harness: ExternalHarnessId,
    session: string, name: string): Promise<CommandResult> {
    const state = await this.read(agent)
    signal.throwIfAborted()
    if (agent.status !== 'idle' || !this.accepts(agent, state, harness, session, name)) {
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
