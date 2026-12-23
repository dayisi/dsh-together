/**
 * Pure search, provider grouping, resize-ratio persistence, and stacked-tab
 * layout helpers for the Together model picker.
 * @module dsh-federated-harness/client/picker-helpers
 */

import type { HarnessId, HarnessModelInfo } from '../contracts.ts'

/** Model entry enriched with an optional DSH provider identity. */
export interface PickerModel extends HarnessModelInfo {
  readonly provider?: { readonly id: string; readonly name: string }
}

/** One renderable model row paired with its owning Harness. */
export interface PickerRow {
  readonly harness: HarnessId
  readonly model: PickerModel
}

/** Models grouped under one provider header. */
export interface ProviderGroup {
  readonly key: string
  readonly id: string
  readonly name: string
  readonly rows: readonly PickerRow[]
}

/** Persisted picker dimensions expressed as ratios of the viewport. */
export interface PickerSizeRatio {
  readonly widthRatio: number
  readonly heightRatio: number
}

/** Resolved pixel dimensions for a stored picker ratio, or undefined to use defaults. */
export interface ResolvedPickerSize {
  readonly width: number
  readonly height: number
}

export const PICKER_SIZE_STORAGE = 'dsh-together.picker-size-ratios'
export const MIN_PICKER_WIDTH = 240
export const MIN_PICKER_HEIGHT = 200
export const MAX_PICKER_WIDTH_RATIO = 0.72
export const MAX_PICKER_HEIGHT_RATIO = 0.8

/** Common shorthand aliases users type when fuzzy-searching Harnesses. */
const HARNESS_SEARCH_ALIASES: Readonly<Record<HarnessId, readonly string[]>> = {
  dsh: ['dsh', 'deepseek', 'harness', 'native'],
  codex: ['codex', 'openai', 'oai'],
  claude: ['claude', 'cc', 'anthropic', 'claudecode'],
  zcode: ['zcode', 'zhipu', 'glm', 'zai', 'bigmodel'],
  copilot: ['copilot', 'github', 'gh'],
  opencode: ['opencode', 'oc'],
  antigravity: ['antigravity', 'agy', 'ag', 'google', 'gemini'],
  cursor: ['cursor'],
  grok: ['grok', 'xai'],
  kimi: ['kimi', 'moonshot'],
}

/** Resolve the provider identity attached to a picker model row, if any. */
export function resolveModelProvider(model: PickerModel): { readonly id: string; readonly name: string } | undefined {
  if (model.provider !== undefined) return model.provider
  if (model.providerId !== undefined && model.providerId !== '') {
    return { id: model.providerId, name: model.description ?? model.providerId }
  }
  return undefined
}

/**
 * Score how well one token matches a lowercased field.
 * Returns 0 when unmatched; higher numbers mean closer matches (exact > prefix > substring > fuzzy subsequence).
 */
function scoreFieldToken(field: string, token: string): number {
  if (field === '' || token === '') return 0
  if (field === token) return 100
  if (field.startsWith(token)) return 80
  const idx = field.indexOf(token)
  if (idx !== -1) {
    // Word-boundary substring matches rank slightly above mid-word matches.
    const boundary = idx === 0 || /[\s\-_/.:]/u.test(field[idx - 1]!)
    return boundary ? 65 : 50
  }
  // Subsequence fuzzy match (e.g. "clde" -> "claude", "ds" -> "deepseek").
  if (token.length < 2) return 0
  let cursor = 0
  let consecutive = 0
  let bestRun = 0
  for (let i = 0; i < field.length && cursor < token.length; i += 1) {
    if (field[i] === token[cursor]) {
      cursor += 1
      consecutive += 1
      if (consecutive > bestRun) bestRun = consecutive
    } else {
      consecutive = 0
    }
  }
  if (cursor < token.length) return 0
  return 15 + Math.min(20, bestRun * 5)
}

/**
 * Score a picker row against a whitespace-separated search query across model name,
 * model id, resolved wire model, provider name/id, and Harness name/id/aliases.
 * Returns 0 when any query token fails to match.
 */
export function scoreModelSearch(
  row: PickerRow,
  query: string,
  harnessName?: string,
): number {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  if (tokens.length === 0) return 1
  const provider = resolveModelProvider(row.model)
  const fields: readonly { readonly text: string; readonly weight: number }[] = [
    { text: row.model.name.toLowerCase(), weight: 3 },
    { text: row.model.id.toLowerCase(), weight: 2.5 },
    ...(row.model.resolvedModel ? [{ text: row.model.resolvedModel.toLowerCase(), weight: 2 }] : []),
    ...(provider?.name ? [{ text: provider.name.toLowerCase(), weight: 1.8 }] : []),
    ...(provider?.id ? [{ text: provider.id.toLowerCase(), weight: 1.5 }] : []),
    { text: row.harness.toLowerCase(), weight: 1.6 },
    ...(harnessName ? [{ text: harnessName.toLowerCase(), weight: 1.6 }] : []),
    ...HARNESS_SEARCH_ALIASES[row.harness].map(alias => ({ text: alias, weight: 1.2 })),
  ]
  let total = 0
  for (const token of tokens) {
    let best = 0
    for (const field of fields) {
      const score = scoreFieldToken(field.text, token) * field.weight
      if (score > best) best = score
    }
    if (best === 0) return 0
    total += best
  }
  return total
}

/** Match a picker row against a whitespace-separated case-insensitive search query. */
export function matchesModelSearch(
  row: PickerRow,
  query: string,
  harnessName?: string,
): boolean {
  return scoreModelSearch(row, query, harnessName) > 0
}

/**
 * Group filtered rows by provider whenever the unfiltered tab spans multiple providers.
 * Preserves first-seen provider order and existing per-provider row order.
 */
export function groupPickerRows(
  harness: HarnessId,
  unfilteredRows: readonly PickerRow[],
  filteredRows: readonly PickerRow[],
): { readonly grouped: boolean; readonly groups: readonly ProviderGroup[] } {
  const providerIds = new Set<string>()
  for (const { model } of unfilteredRows) {
    const provider = resolveModelProvider(model)
    if (provider !== undefined) providerIds.add(provider.id)
  }
  if (providerIds.size <= 1) return { grouped: false, groups: [] }
  const order: string[] = []
  const buckets = new Map<string, { readonly id: string; readonly name: string; readonly rows: PickerRow[] }>()
  for (const row of filteredRows) {
    const provider = resolveModelProvider(row.model) ?? { id: '__other__', name: harness }
    let bucket = buckets.get(provider.id)
    if (bucket === undefined) {
      bucket = { id: provider.id, name: provider.name || provider.id, rows: [] }
      buckets.set(provider.id, bucket)
      order.push(provider.id)
    }
    bucket.rows.push(row)
  }
  return {
    grouped: true,
    groups: order.map(id => {
      const bucket = buckets.get(id)!
      return { key: `${harness}:${bucket.id}`, id: bucket.id, name: bucket.name, rows: bucket.rows }
    }),
  }
}

/**
 * Compute `--harness-row-width` for stacked layout so a small set of tabs stays on
 * one row (including the Favorites divider) and larger sets balance evenly.
 * Returns `undefined` when all tabs fit on a single row.
 */
export function computeStackedHarnessRowWidth(
  menuWidth: number,
  tabCount: number,
  hasFavorites: boolean,
): number | undefined {
  if (menuWidth <= 0 || tabCount <= 0) return undefined
  const tabSlot = 40 // 36px tab + 4px gap
  const dividerExtra = hasFavorites ? 10 : 0 // 1px divider + 4px inline margin + 4px extra gap (+1px rounding)
  const innerWidth = Math.max(0, menuWidth - 20)
  const singleRowWidth = tabCount * tabSlot - 4 + dividerExtra
  if (singleRowWidth <= innerWidth) return undefined
  const capacity = Math.max(1, Math.floor((innerWidth - dividerExtra + 4) / tabSlot))
  const rows = Math.ceil(tabCount / capacity)
  const columns = Math.ceil(tabCount / rows)
  return columns * tabSlot - 4 + dividerExtra
}

/** Classify the current client form factor + layout so saved picker ratios stay device-aware. */
export function pickerSizeBucket(
  viewportWidth: number,
  pickerLayout: 'stacked' | 'sidebar',
  pickerStyle: 'standard' | 'compact',
  isElectron = false,
): string {
  const form = viewportWidth < 640 ? 'mobile' : viewportWidth < 1024 ? 'tablet' : 'desktop'
  const surface = isElectron ? 'desktop-app' : 'web'
  return `${surface}:${form}:${pickerLayout}:${pickerStyle}`
}

/**
 * Resolve a stored viewport ratio into pixel dimensions, or return `undefined`
 * (falling back to default CSS sizing) when the ratio exceeds bounds or would be
 * obscured by the current window/clearance.
 */
export function resolveStoredPickerSize(
  ratio: PickerSizeRatio | undefined,
  viewport: { readonly width: number; readonly height: number; readonly maxVisibleHeight: number },
): ResolvedPickerSize | undefined {
  if (ratio === undefined) return undefined
  const { widthRatio, heightRatio } = ratio
  if (!Number.isFinite(widthRatio) || !Number.isFinite(heightRatio)) return undefined
  if (widthRatio <= 0 || widthRatio > MAX_PICKER_WIDTH_RATIO) return undefined
  if (heightRatio <= 0 || heightRatio > MAX_PICKER_HEIGHT_RATIO) return undefined
  const width = Math.round(widthRatio * viewport.width)
  const height = Math.round(heightRatio * viewport.height)
  const maxWidth = viewport.width - 16
  if (width < MIN_PICKER_WIDTH || height < MIN_PICKER_HEIGHT) return undefined
  if (width > maxWidth || height > viewport.maxVisibleHeight) return undefined
  return { width, height }
}

/** Read all stored per-bucket picker size ratios from localStorage. */
export function readPickerSizeMap(): Record<string, PickerSizeRatio> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(PICKER_SIZE_STORAGE)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const result: Record<string, PickerSizeRatio> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== 'object' || value === null) continue
      const { widthRatio, heightRatio } = value as { widthRatio?: unknown; heightRatio?: unknown }
      if (typeof widthRatio === 'number' && typeof heightRatio === 'number'
        && Number.isFinite(widthRatio) && Number.isFinite(heightRatio)) {
        result[key] = { widthRatio, heightRatio }
      }
    }
    return result
  } catch (error) {
    // Storage can be unavailable in hardened renderers; fall back to default sizing.
    void error
    return {}
  }
}

/** Persist one bucket's picker size ratio (or remove it when `ratio` is `undefined`). */
export function writePickerSizeRatio(bucket: string, ratio: PickerSizeRatio | undefined): void {
  if (typeof window === 'undefined') return
  try {
    const map = readPickerSizeMap()
    if (ratio === undefined) delete map[bucket]
    else map[bucket] = ratio
    window.localStorage.setItem(PICKER_SIZE_STORAGE, JSON.stringify(map))
  } catch (error) {
    // Storage can be unavailable in hardened renderers; keep the in-memory resize only.
    void error
  }
}
