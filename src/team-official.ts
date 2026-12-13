/** Public service vocabulary shared with the official activation-based runtime. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { TeamPermissionMode } from './team-settings.ts'
import type { ApprovalPolicy, SandboxMode } from './permissions.ts'

interface MemberPermissionPresets {
  resolve(name: string): { sandbox: SandboxMode; approval: ApprovalPolicy }
  set(session: Agent['session'], name: string): void
  /** Available preset ids; DSH 0.3 also lists the live `auto` integration here. */
  readonly names?: readonly string[]
}

/** Pin a new member's user-selected mode after the official delegation seed.
 * @param agent The new member, before its first turn.
 * @param mode The trusted saved selection, absent for legacy templates.
 */
export function applyMemberPermission(agent: Agent, mode: TeamPermissionMode | undefined): void {
  if (mode === undefined) return
  if (mode === 'auto-approve') {
    const lookup = agent.ctx as { get(name: string): unknown }
    const presets = lookup.get('permissionPresets') as MemberPermissionPresets | undefined
    // `resolve()` throws for an id the table does not hold, so look the id up in
    // `names` first: this bundle contributes `auto-approve` through a config hook
    // on the `permission` row, and a profile that resolved that row's config
    // before this row activated cannot see it.
    if (presets !== undefined && presets.names?.includes(mode) === true) {
      const spec = presets.resolve(mode)
      if (spec?.sandbox === 'workspace-write' && spec.approval === 'ask') {
        presets.set(agent.session, mode)
        return
      }
    }
    // Pin the same execution bundle the preset names: workspace-write keeps the
    // file sandbox, and `ask` keeps the approval waterfall reachable, which is
    // the seam where this bundle approves a member's calls. Never widen this to
    // `auto` (danger-full-access) just because the id is missing.
    agent.session.append('sandbox/mode', { mode: 'workspace-write', source: 'delegation' })
    agent.session.append('approval/policy', { policy: 'ask', source: 'delegation' })
    return
  }
  agent.session.append('sandbox/mode', { mode, source: 'delegation' })
  agent.session.append('approval/policy', { policy: 'never', source: 'delegation' })
}

/** @param agent Unpublished official child. @param selection Model route fixed before step preparation. */
export function selectMemberModel(agent: Agent, selection: { provider: string; model: string; reasoningEffort?: ReasoningEffortId }): void {
  const child = agent as Agent & { readonly model?: { select(value: typeof selection): void } }
  if (typeof child.model?.select !== 'function') throw new Error('Configured members require the official Agent model selection API (DSH 0.2.2 or newer).')
  child.model.select(selection)
}

/** The released activation API differs from the reference checkout's one-shot API. */
interface MemberActivation {
  provider: string
  label: string
  delivery: 'parent'
  signal: AbortSignal
}

interface MemberActivationRequest {
  parent: Agent
  prompt: { type: 'text'; text: string }[]
  maxDepth: number
}

export interface MemberSubagents {
  rootOf?(parent: Agent): Agent
  interrupt(target: SessionId, authority: { kind: 'ancestor'; agent: Agent }): void
  registerProvider(provider: {
    name: string
    capabilities: { agentOptions: boolean; agentPreset: boolean; cwd: boolean; outputSchema: boolean; depthLimit: boolean }
    inheritsParentContext: boolean
    /** DSH 0.3+ creates this provider's child itself; the removed `prepareContinuable()` hook has no replacement. */
    continuable: true
  }): () => void
  startActivation(spec: MemberActivation & ({ request: MemberActivationRequest } | (MemberActivationRequest & { name: string }))):
    Promise<{ childId: SessionId; name?: string }>
}

/** Only public Team operations are used; no roster or lifecycle internals are patched. */
export interface MemberTeams {
  tryMembership(agent: Agent): { role: 'lead' | 'teammate' } | undefined
  spawnTeammate(agent: Agent, request: {
    name: string
    description: string
    prompt: { type: 'text'; text: string }[]
    provider: string
    context: 'fresh'
    signal: AbortSignal
  }): Promise<{ member: { id: SessionId; name: string } }>
}

/** @param ctx Plugin scope. @returns Released services or an actionable version error. */
export function officialMemberServices(ctx: Context): { subagents: MemberSubagents; teams: MemberTeams | undefined } {
  const lookup = ctx as { get(name: string): unknown }
  const subagents = lookup.get('subagents') as MemberSubagents | undefined
  const teams = lookup.get('agentTeams') as MemberTeams | undefined
  if (typeof subagents?.startActivation !== 'function' || typeof subagents.registerProvider !== 'function') {
    throw new Error('Configured members require the official activation-based subagent service (DSH 0.2.2 or newer).')
  }
  if (teams !== undefined && (typeof teams.tryMembership !== 'function' || typeof teams.spawnTeammate !== 'function')) {
    if (typeof subagents.rootOf === 'function') return { subagents, teams: undefined }
    throw new Error('The installed Agent Teams service does not support configured members.')
  }
  return { subagents, teams }
}
