/** Worker selections belong to the thread, not the user's last-used chat defaults. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Duty, PulseStrategyMode, RouteCandidate } from './protocol.ts'

const workers = new WeakSet<Agent['session']>()

/** @param session Session being selected or run. @returns Whether to suppress per-model preference writes. */
export function usesWorkerEffort(session: Agent['session']) {
  return workers.has(session)
}

/** @param session Resolved idle session. @param run Selection and prompt through whenIdle.
 * @returns The Worker result, without changing the next interactive conversation. */
export async function withWorkerEffort<T>(session: Agent['session'], run: () => Promise<T>): Promise<T> {
  if (workers.has(session)) throw new Error('Worker selection already in use')
  workers.add(session)
  try { return await run() } finally { workers.delete(session) }
}

/** @param candidate Current provider-specific catalog row. @param duty Selected responsibility.
 * @param mode Strategy objective. @param suggested Cached Router recommendation, if any.
 * @returns Only an advertised level; unknown vocabularies retain the provider default. */
export function recommendedEffort(candidate: RouteCandidate, duty: Duty, mode: PulseStrategyMode, suggested?: string) {
  const { efforts, defaultEffort } = candidate
  if (!efforts?.length) return
  if (suggested && efforts.some(e => e.id === suggested)) return suggested
  const complex = ['research', 'code', 'data'].includes(duty.id)
  const levels = duty.id === 'routine' || (mode === 'efficient' && !complex) ? ['low', 'minimal', 'off', 'medium']
    : mode === 'smart' || (complex && mode === 'balanced') ? ['high', 'medium', 'on', 'low']
      : ['medium', 'balanced', 'low', 'high', 'on']
  for (const level of levels) {
    const match = efforts.find(e => e.id.toLowerCase() === level)
    if (match) return match.id
  }
  return efforts.find(e => e.id === defaultEffort)?.id
}
