/** Session-local commands shared by the host registry and native adapters. */
import type { ExternalHarnessId, FederatedSessionState, HarnessBinding } from './contracts.ts'
import type { HandoffMode } from './handoff-v2.ts'

export const compactModes = ['auto', 'summary', 'notes', 'minimal'] as const satisfies readonly HandoffMode[]

/** @returns Whether an incoming command names a supported handoff strategy. */
export function isCompactMode(value: unknown): value is HandoffMode {
  return compactModes.some(mode => mode === value)
}

/** Strip one pending override without touching ordinary route history. */
export function clearCompaction(state: FederatedSessionState): FederatedSessionState {
  const { pendingCompaction, ...rest } = state
  return pendingCompaction ? rest : state
}

/** A native command is available only on the thread that advertised it. */
export interface NativeCommand {
  readonly name: string
  readonly description: string
  readonly hint?: string
  readonly kind?: 'skill'
}

/** Only aliases admitted by DSH, in the order advertised by the engine. */
export interface CommandDiscovery {
  readonly added: boolean
  readonly names: readonly string[]
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

function label(text: unknown, max: number): string {
  return typeof text === 'string' ? text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max) : ''
}

/** @returns Bounded, de-duplicated Claude SDK or ACP command descriptors. */
export function nativeCommands(rows: unknown, terminal: readonly string[] = [], skills?: ReadonlySet<string>): NativeCommand[] {
  const result = new Map<string, NativeCommand>()
  if (!Array.isArray(rows)) return []
  const hidden = new Set(terminal)
  for (const row of rows as readonly unknown[]) {
    if (result.size === 128) break
    const item = typeof row === 'string' ? { name: row } : object(row)
    if (typeof item?.name !== 'string') continue
    const name = item.name.replace(/^\//u, '')
    if (!/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,79}$/u.test(name) || hidden.has(name) || hidden.has(`/${name}`)) continue
    const hint = label(item.argumentHint ?? object(item.input)?.hint ?? item.hint, 120)
    const isSkill = item.kind === 'skill' || (item.builtin !== true && skills?.has(name))
    result.set(name, { name, ...(isSkill && { kind: 'skill' }), description: label(item.description, 240) || `/${name}`, ...(hint && { hint }) })
  }
  return [...result.values()]
}

/** @returns The selected command target, excluding a pending rotation or a rewound thread. */
export function commandBinding(state: FederatedSessionState, harness: ExternalHarnessId, seq: number): HarnessBinding | undefined {
  const binding = state.bindings[harness]
  if (state.selected.harness !== harness || state.pendingCompaction
    || (binding?.projectedEvents !== undefined && binding.projectedEvents > seq)) return undefined
  return binding
}

/** @returns A current, accepted thread; no handoff or pending rotation can intervene. */
export function currentThread(state: FederatedSessionState, harness: ExternalHarnessId, seq: number): HarnessBinding | undefined {
  if (state.lastRunHarness !== harness || state.handoffRequired) return undefined
  return commandBinding(state, harness, seq)
}
