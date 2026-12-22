/** Descriptions classify work, not agents. Only overrides are persisted. */
import type { Duty, Ledger, PulseRoute, RouteCandidate, PulseStrategyMode } from './protocol.ts'
import { routeWeights } from './route-policy.ts'

export const presetIds = ['routine', 'writing', 'code', 'ui', 'research', 'data', 'general'] as const
export type PresetId = typeof presetIds[number]
/** Preset labels in the Chinese routing editor. */
export const zhDutyNames: Record<PresetId, string> = {
  routine: '轻量事务', writing: '文案写作', code: '软件开发', ui: 'UI 设计', research: '深度调研', data: '数据分析', general: '通用兜底',
}
export const maxDuties = 16
export const dutyDescriptionLimit = 320
export const defaults = {
  routine: ['Routine work', 'Quick lookups, initial fact checks, routine tests and reviews, extraction and repetitive batch work. Prefer inexpensive, fast, reliable tools.'],
  writing: ['Writing & editing', 'Draft, rewrite, translate or polish prose and documentation. Prioritize language, voice, clarity and faithful editing.'],
  code: ['Software development', 'Implement features, diagnose failures, refactor, design architecture or conduct complex code reviews. Prioritize coding and tool use.'],
  ui: ['UI design', 'Design or implement interfaces, layouts, interaction and visual systems. Prioritize visual judgment, frontend coding and image understanding.'],
  research: ['Deep research', 'Investigate difficult questions, compare sources, plan or reason across evidence. Prioritize reasoning, long context and reliable tool use, not simple lookups.'],
  data: ['Data analysis', 'Analyze datasets, statistics, calculations and visualizations. Prioritize quantitative reasoning, code and reproducible analysis.'],
  general: ['General', 'Fallback only for work that does not fit a more specific enabled duty. Consider overall ability, reliability and cost.'],
} as const

/** @param id A persisted duty id. @returns The preset key if this is not a user-defined role. */
export function preset(id: string) { return presetIds.find(key => key === id) }

/** @param d Duty definition. @returns Only the classification data shared with the Router. */
export function meaning(d: Pick<Duty, 'id' | 'name' | 'description'>) {
  const builtin = defaults[preset(d.id) ?? 'general']
  return { name: d.name ?? builtin[0], description: d.description ?? builtin[1] }
}

/** @param s Current ledger. @param profile Strategy id. @returns Legacy manual choices inherited until the first duty edit. */
export function dutiesFor(s: Ledger, profile: string): Duty[] {
  return s.duties?.[profile] ?? presetIds.map(id => ({ id, override: s.orders?.[profile] }))
}

/** One role shares route indices with the other roles, not their priorities or exclusions. */
export interface DispatchDuty {
  id: string; profile: string; name?: string; description?: string; manual: boolean; indices: number[]; smart: number[]
  efforts?: Record<number, string>
}

/** @param plan Selected duty. @param route Shared candidate. @param index Absolute route index.
 * @returns A thread-local selection. The Router's own effort is never a Worker default. */
export function dutyRoute(plan: DispatchDuty | undefined, route: PulseRoute, index: number): PulseRoute {
  const effort = plan?.efforts?.[index]
  return effort ? { ...route, effort } : route
}

/** @param plans Duty-local indices. @returns A bounded catalog; models() supplies further choices. */
export function dutyDirectory(plans?: DispatchDuty[]) {
  return plans?.map(d => ({ id: d.id, ...meaning(d), manual: d.manual, first: d.indices.slice(0, 3), total: d.indices.length }))
}

/** @param plans Active duties. @param id Requested duty. @param index Absolute index supplied by the Router.
 * @param why Reason for departing from the first choice. @returns The duty to persist. A registered program is not a model candidate. */
export function validateDuty(plans: DispatchDuty[] | undefined, id: string | undefined, index: number, why?: string) {
  if (!plans) return
  if (!id && !plans.some(d => d.indices.includes(index))) return
  const duty = plans.find(d => d.id === id)
  if (!duty) throw new Error('Select an enabled duty id from duties for this task')
  if (!duty.indices.includes(index)) throw new Error('Route unavailable for this duty; use its first indices or models with duty')
  if (index !== duty.indices[0] && !why) throw new Error('Use the first route for this duty or supply why for an exception')
  return { profile: duty.profile, id: duty.id, name: duty.name, why }
}

/** @param plan Selected role. @param routes Current snapshot. @param hints Corresponding route metadata.
 * @returns Resolution for models() and review, retaining original indices until the review is scoped. */
export function dutyChoices(plan: DispatchDuty, routes: PulseRoute[], hints: object[]) {
  const smart = new Map(plan.smart.map((i, j) => [i, j + 1]))
  return plan.indices.map((i, j) => {
    const route = dutyRoute(plan, routes[i]!, i)
    return { route, hint: { ...hints[i], i, priority: j + 1, smartPriority: smart.get(i), ...(route.effort && { effort: route.effort }) } }
  })
}

/** @param d Role to rank. @param candidate Action catalog record. @param mode Objective.
 * @returns Temporary, non-persisted priority before model calibration. */
export function localScore(d: Duty, candidate: RouteCandidate, mode: PulseStrategyMode) {
  const weight = routeWeights[mode]
  const role = d.id
  const metric = role === 'writing' ? 'arena-text' : role === 'ui' ? 'arena-web' : role === 'code' ? 'arena-agent' : 'epoch-eci'
  const rank = candidate.info?.ranks?.find(r => r.metric === metric)
  const fit = rank?.total ? 100 * (1 - (rank.rank - 1) / rank.total) : candidate.qualityScore
  const quality = (role === 'general' ? candidate.qualityScore : fit * .75 + candidate.qualityScore * .25)
    + (role === 'ui' && candidate.info?.tags?.includes('vision') ? 10 : 0)
    + (role === 'code' && candidate.info?.tags?.includes('tools') ? 6 : 0)
  const cost = role === 'routine' && mode !== 'smart' ? weight.cost + 65 : weight.cost
  return (weight.quality * quality + cost * candidate.costEfficiency) / 100
}
