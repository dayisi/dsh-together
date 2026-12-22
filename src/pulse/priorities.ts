/** Profile-local recommendations. No model or network work runs on a catalog read. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { RouterPrepareResult } from './engine.ts'
import { dutiesFor, dutyRoute, localScore, meaning, type DispatchDuty } from './duties.ts'
import { recommendedEffort } from './worker-effort.ts'
import type { Duty, DutyOrder, Ledger, ProfileOrder, PulseStrategyMode, RouteCandidate, RoutingPage } from './protocol.ts'
import { activeStrategy, preferences, routeKey, strategyList } from './route-policy.ts'
import type { PulseStore } from './store.ts'

export interface PriorityCatalog { candidates: RouteCandidate[]; catalogDate: string }
const rating = z.number().min(0).max(100)
const level = z.string().min(1).max(256)
const scores = z.union([z.tuple([rating, rating, rating]), z.tuple([rating, rating, rating, level, level, level])])
const source = z.object({ title: z.string().max(160), url: z.url({ protocol: /^https?$/ }).max(640) })
const picks = z.array(z.object({ index: z.int().nonnegative(), effort: level.optional() })).min(1).max(16)
export type RoutePicks = z.infer<typeof picks>
const cacheEntry = z.object({
  // Older v2 caches contain only ratings; explicit picks supersede them one strategy at a time.
  picks: z.record(z.string().regex(/^[a-f0-9]{64}:(smart|balanced|efficient)$/u), picks).optional(),
  // Do not keep re-running the same partial assessment after every chat turn or restart.
  remaining: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  key: z.string().regex(/^[a-f0-9]{64}$/), updated: z.int().nonnegative(), model: z.string().max(256),
  catalogDate: z.string(), web: z.boolean(), sources: z.array(source).max(5), ratings: z.record(z.string().regex(/^[a-f0-9]{64}$/u), z.array(scores)),
})
type CacheEntry = z.infer<typeof cacheEntry>
const maxLists = 32
const maxCacheBytes = 8 * 1024 * 1024
const digest = (value: object) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const scoreColumn = { smart: 0, balanced: 1, efficient: 2 } as const
const signature = (d: Duty) => digest(meaning(d))

function recommendations(state: Ledger, entry: CacheEntry | undefined, missingOnly: boolean) {
  const duties = new Map<string, { duty: Duty; modes: Set<PulseStrategyMode> }>()
  for (const { id, base, enabled } of strategyList(state.config)) {
    if (!enabled) continue
    for (const duty of dutiesFor(state, id)) {
      if (duty.disabled) continue
      const hash = signature(duty)
      if (missingOnly && (entry?.ratings[hash] || entry?.picks?.[`${hash}:${base}`])) continue
      const group = duties.get(hash) ?? { duty, modes: new Set<PulseStrategyMode>() }
      group.modes.add(base)
      duties.set(hash, group)
    }
  }
  return [...duties].map(([hash, { duty, modes }], i) => ({ ref: `d${i + 1}`, hash, ...meaning(duty), modes: [...modes] }))
}

function ordersFor(candidates: RouteCandidate[], state: Ledger, entry?: CacheEntry) {
  const orders: Record<string, ProfileOrder> = {}
  const duties: Record<string, DutyOrder[]> = {}
  const keys = candidates.map(routeKey)
  const available = new Set(keys)
  const memo = new Map<string, string[]>()
  for (const { id, base } of strategyList(state.config)) {
    duties[id] = dutiesFor(state, id).map(d => {
      const hash = signature(d)
      const ratings = entry?.ratings[hash]
      const automatic = (mode: typeof base) => {
        const cacheKey = `${mode}:${hash}`
        const previous = memo.get(cacheKey)
        if (previous) return previous
        const column = scoreColumn[mode]
        const rank = new Map(entry?.picks?.[`${hash}:${mode}`]?.map((item, i) => [item.index, i]))
        const result = candidates.map((c, i) => ({ key: keys[i]!, position: rank.get(i) ?? Infinity, preferred: Number(c.action === 'prefer'),
          value: ratings?.[i]?.[column] ?? localScore(d, c, mode) }))
          .sort((a, b) => b.preferred - a.preferred || a.position - b.position || b.value - a.value).map(c => c.key)
        memo.set(cacheKey, result)
        return result
      }
      const { override, efforts: savedEfforts, ...definition } = d
      const recommended: Record<string, string> = {}
      const efforts: Record<string, string> = {}
      const column = scoreColumn[base]
      const chosen = entry?.picks?.[`${hash}:${base}`]
      candidates.forEach((c, i) => {
        if (!c.efforts?.length) return
        const key = keys[i]!
        const suggested = chosen?.find(item => item.index === i)?.effort ?? ratings?.[i]?.[3 + column]
        const auto = recommendedEffort(c, d, base, typeof suggested === 'string' ? suggested : undefined)
        if (auto) recommended[key] = auto
        const saved = savedEfforts?.[key]
        if (saved && c.efforts.some(e => e.id === saved)) efforts[key] = saved
      })
      const saved = override?.order.filter(k => available.has(k)) ?? []
      const order = saved.length ? [...new Set([...saved, ...automatic(base)])] : automatic(base)
      return { ...definition, order, skip: override?.skip.filter(k => available.has(k)) ?? [], smart: automatic('smart'),
        ...(Object.keys(recommended).length && { recommended }), ...(Object.keys(efforts).length && { efforts }),
        manual: !!override?.order.length, calibrated: !!chosen || !!ratings }
    })
    // Old panels used this single order. New dispatch always uses the complete duty directory.
    const { order, skip } = duties[id]!.find(d => d.id === 'general')!
    orders[id] = { order, skip }
  }
  return { orders, duties }
}

function sortedCatalog(catalog: PriorityCatalog) {
  const candidates = [...catalog.candidates].sort((a, b) => routeKey(a) < routeKey(b) ? -1 : routeKey(a) > routeKey(b) ? 1 : 0)
  const key = digest(candidates.map(c => [routeKey(c), c.info?.resolvedModel,
    ...(c.efforts?.length ? [c.efforts.map(e => e.id).sort(), c.defaultEffort] : [])]))
  return { key, candidates }
}

type PriorityPage = Required<Pick<RoutingPage, 'orders' | 'duties' | 'snapshot' | 'initialization'>>

/** Reuse the same recommendations across catalog reordering and restarts. */
export class PulsePriorities {
  private readonly file: string
  private cache = new Map<string, CacheEntry>()
  private lastFailure: string | undefined
  version = 0
  page: (PriorityPage & Pick<RoutingPage, 'candidates'>) | undefined

  constructor(private readonly store: PulseStore) {
    this.file = join(store.directory, 'worker-priorities.v2.json')
    try {
      if (!existsSync(this.file) || statSync(this.file).size > maxCacheBytes) return
      for (const v of z.array(z.unknown()).max(maxLists).parse(JSON.parse(readFileSync(this.file, 'utf8')))) {
        const parsed = cacheEntry.safeParse(v)
        if (parsed.success) this.cache.set(parsed.data.key, parsed.data)
      }
    } catch (error) { console.warn('Orbit priority cache unavailable', error) }
  }

  private save(entry: CacheEntry) {
    const next = new Map(this.cache)
    next.delete(entry.key)
    next.set(entry.key, entry)
    const records = [...next.values()].map(item => JSON.stringify(item))
    let bytes = 1 + records.reduce((total, record) => total + Buffer.byteLength(record) + 1, 0)
    while (records.length > maxLists || bytes > maxCacheBytes) {
      if (records.length === 1) throw new Error('Priority result exceeds cache limit')
      bytes -= Buffer.byteLength(records.shift()!) + 1
      next.delete(next.keys().next().value!)
    }
    mkdirSync(this.store.directory, { mode: 0o700, recursive: true })
    const tmp = `${this.file}.${randomUUID()}.tmp`
    try {
      writeFileSync(tmp, `[${records.join(',')}]`, { mode: 0o600, flag: 'wx' })
      renameSync(tmp, this.file)
      this.cache = next
    } finally { rmSync(tmp, { force: true }) }
  }

  private catalog(catalog: PriorityCatalog) {
    const { key, candidates } = sortedCatalog(catalog)
    const entry = this.cache.get(key)
    if (entry) {
      for (const [hash, rows] of Object.entries(entry.ratings)) if (rows.length !== candidates.length) delete entry.ratings[hash]
      for (const [id, list] of Object.entries(entry.picks ?? {})) {
        if (list.some(item => !candidates[item.index]) || new Set(list.map(item => item.index)).size !== list.length) delete entry.picks![id]
      }
    }
    return { key, candidates, entry }
  }

  /** @param prepared Router turn snapshot. @param missingOnly Automatic events leave existing recommendations alone.
   * @returns A bounded catalog writer tied to this exact model list, with no access to manual settings. */
  begin(prepared: RouterPrepareResult, missingOnly: boolean) {
    if (!prepared.priorityCatalog) return
    const { key, candidates, entry } = this.catalog(prepared.priorityCatalog)
    const { catalogDate } = prepared.priorityCatalog
    const duties = recommendations(this.store.state, entry, missingOnly)
    if (!canRank(candidates) || !duties.length) return
    return {
      key, candidates, catalogDate, duties,
      publish: (updates: Record<string, RoutePicks>, web: boolean, sources: CacheEntry['sources']) => {
        const next = cacheEntry.parse({ key, updated: Date.now(), catalogDate, web, sources, model: prepared.model,
          ratings: entry?.ratings ?? {}, picks: { ...entry?.picks, ...updates } })
        const missing = recommendations(this.store.state, next, true)
        if (missing.length) next.remaining = digest(missing)
        this.save(next)
        this.lastFailure = undefined
        this.page = undefined
        this.version++
      },
    }
  }

  /** Do not automatically resubmit an unsuccessful event on every subsequent chat turn. */
  failed(key: string | undefined) {
    this.lastFailure = key
    this.version++
  }

  /** @param prepared This turn's model list. @returns A private draft projection unaffected by UI previews or later calibrations. */
  editor(prepared: RouterPrepareResult) {
    let catalog: ReturnType<typeof sortedCatalog> | undefined
    return (draft: Ledger) => {
      const { key, candidates } = catalog ??= sortedCatalog(prepared.priorityCatalog ?? { candidates: prepared.candidates ?? [], catalogDate: '' })
      const entry = this.cache.get(key)
      const rules = preferences(draft.config)
      const rows: RouteCandidate[] = candidates.map(({ action: _action, ...row }) => {
        const action = rules.get(routeKey(row))
        return action ? { ...row, action } : row
      })
      return { snapshot: key, candidates: rows, duties: ordersFor(rows, draft, entry).duties }
    }
  }

  /** @param prepared Current Router and Worker list. @returns Saved and fallback orders without starting an evaluation. */
  resolve(prepared: RouterPrepareResult): PriorityPage | undefined {
    if (!prepared.priorityCatalog) return
    const { candidates, key, entry } = this.catalog(prepared.priorityCatalog)
    const missing = recommendations(this.store.state, entry, true)
    const pending = this.store.state.entries.some(e => e.source === 'system' && e.systemEvent && e.state === 'pending')
    const paused = this.lastFailure === key || (entry?.remaining && entry.remaining === digest(missing))
    const { orders, duties } = ordersFor(candidates, this.store.state, entry)
    const page: PriorityPage = { orders, duties, snapshot: digest([key, duties]), initialization: {
      state: !canRank(candidates) ? 'single' : pending ? 'ranking' : !missing.length ? 'ready' : paused ? 'fallback' : 'pending',
      ...(entry && { model: entry.model, updated: entry.updated, sources: entry.sources, web: entry.web,
        catalogDate: entry.catalogDate, stale: this.lastFailure === key }),
    } }
    this.page = { ...page, candidates }
    return page
  }
}

function canRank(candidates: RouteCandidate[]) {
  const available = candidates.filter(c => c.action !== 'exclude')
  return available.length > 1 || (available[0]?.efforts?.length ?? 0) > 1
}

/** @param prepared Fresh route snapshot. @param state Active user settings. @param page Matching strategy orders.
 * @param review Restrict a review to the strategy and duty recorded on its task.
 * @returns A single consistent index space for dispatch, model search, review and plan validation. */
export function prioritize(prepared: RouterPrepareResult, state: Ledger, page?: Pick<RoutingPage, 'duties'>,
  review?: { profile: string; id: string }): RouterPrepareResult {
  if (!page?.duties) return prepared
  const selected = review ? strategyList(state.config).find(p => p.id === review.profile && p.enabled) : activeStrategy(state.config)
  const enabled = selected ? page.duties[selected.id]!.filter(d => !d.disabled && (!review || review.id === d.id)) : []
  const known = new Set(prepared.priorityCatalog?.candidates.map(routeKey))
  const allowed = new Set<string>()
  const plans = enabled.map(d => {
    const skip = new Set(d.skip)
    const order = d.order.filter(k => !skip.has(k))
    for (const k of order) allowed.add(k)
    return { d, order, smart: d.smart.filter(k => !skip.has(k)) }
  })
  const base = plans.find(p => p.d.id === 'general') ?? plans[0]
  const positions = new Map(base?.order.map((k, i) => [k, i]))
  const ordered = prepared.routes.map((route, i) => ({ route, hint: prepared.hints[i], key: routeKey(route) }))
    .filter(({ key }) => allowed.has(key) || (!review && !known.has(key)))
    .sort((a, b) => (positions.get(a.key) ?? Infinity) - (positions.get(b.key) ?? Infinity))
  const index = new Map(ordered.map(({ key }, i) => [key, i]))
  const indices = (keys: string[]) => keys.flatMap(k => index.get(k) ?? [])
  const duties: DispatchDuty[] = plans.map(({ d, order, smart }) => {
    const efforts: Record<number, string> = {}
    for (const key of order) {
      const i = index.get(key)
      const value = d.efforts?.[key] ?? d.recommended?.[key]
      if (i !== undefined && value) efforts[i] = value
    }
    return { id: d.id, ...(d.name && { name: d.name }), ...(d.description && { description: d.description }),
      profile: selected!.id, manual: d.manual, efforts, indices: indices(order), smart: indices(smart) }
  })
  const leaders = new Set<number>()
  for (let n = 0; n < 3; n++) for (const d of duties) if (d.indices[n] !== undefined) leaders.add(d.indices[n]!)
  const hints = ordered.map(({ hint }, i) => ({ ...hint, i }))
  const routes = ordered.map(({ route }, i) => review ? dutyRoute(duties[0], route, i) : route)
  return { ...prepared, ...(selected && { strategy: selected.base }), routes, hints, leaders: [...leaders], duties }
}
