import type { Agent } from '@deepseek-ai/dsh-agent'

/** Public protocol implemented by the local automatic-policy backend only. */
export interface AutomaticCompactionBackend {
  readonly automaticCompactionPolicy: 'dsh-lab/v1'
  readonly automaticCompactionPolicyScope: { readonly active: boolean }
}

export interface AutomaticPolicyPayload<PreStep> {
  readonly agent: Agent
  readonly signal: AbortSignal
  readonly trigger: 'model-switch' | 'pressure' | 'context-overflow'
  readonly preStep?: PreStep
  readonly backend: AutomaticCompactionBackend
}

export type AutomaticPolicyDecision = { kind: 'run' } | {
  kind: 'skip'
  reason: 'external-harness' | 'handoff-managed'
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'dsh-lab/compaction/automatic-policy': (
      payload: AutomaticPolicyPayload<unknown>,
      next: () => Promise<AutomaticPolicyDecision>,
    ) => Promise<AutomaticPolicyDecision>
  }
}

/** Capability leases belong to the exact Agent, Session, step signal and backend scope. */
export class AutomaticCompactionCapabilities {
  private readonly records = new Map<string, {
    agent: Agent
    signal: AbortSignal
    backend: AutomaticCompactionBackend
  }>()

  observe(payload: AutomaticPolicyPayload<unknown>): boolean {
    const { agent, signal, backend } = payload
    if (signal.aborted || backend?.automaticCompactionPolicy !== 'dsh-lab/v1'
      || backend.automaticCompactionPolicyScope?.active !== true) return false
    // A Host Together instance cannot read the preset's isolated service directly.
    const registry = agent.ctx.get('agentPresets') as
      | { serviceFor(agent: Agent, name: 'compaction'): AutomaticCompactionBackend | undefined }
      | undefined
    const actual = (registry?.serviceFor(agent, 'compaction')
      ?? agent.ctx.get('compaction')) as AutomaticCompactionBackend | undefined
    if (actual?.automaticCompactionPolicyScope !== backend.automaticCompactionPolicyScope) return false
    this.records.set(String(agent.session.id), { agent, signal, backend })
    return true
  }

  active(sessionId: string, signal: AbortSignal): boolean {
    const record = this.records.get(sessionId)
    return record !== undefined && record.agent.session.id === sessionId
      && record.signal === signal && !signal.aborted
      && record.backend.automaticCompactionPolicyScope.active
  }

  clear(sessionId: string): void { this.records.delete(sessionId) }
}
