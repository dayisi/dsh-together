/** Local Router-learned model metadata persisted beside Orbit state. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const overrideRecord = z.object({
  model: z.string().trim().min(1).max(256),
  summary: z.string().trim().min(1).max(300).optional(),
  tags: z.array(z.enum(['reasoning', 'tools', 'vision', 'audio', 'video', 'openWeights'])).max(6).optional(),
  pricePerMillion: z.object({
    input: z.number().finite().min(0).max(1000),
    output: z.number().finite().min(0).max(1000),
  }).optional(),
  benchmarkNote: z.string().trim().min(1).max(240).optional(),
  rankHint: z.number().int().min(1).max(500).optional(),
  updatedAt: z.number().int().nonnegative(),
})

const storeSchema = z.object({
  version: z.literal(1),
  models: z.record(z.string(), overrideRecord),
})

export type LocalModelOverride = z.infer<typeof overrideRecord>

export interface LocalModelOverridePatch {
  readonly model: string
  readonly summary?: string | undefined
  readonly tags?: readonly ('reasoning' | 'tools' | 'vision' | 'audio' | 'video' | 'openWeights')[] | undefined
  readonly priceInput?: number | undefined
  readonly priceOutput?: number | undefined
  readonly benchmarkNote?: string | undefined
  readonly rankHint?: number | undefined
}

function normalizeModelKey(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/@effort$/u, '').replace(/^[^/]+\//u, '').replace(/[\s_]+/gu, '-')
}

export function openLocalModelOverrides(root: string) {
  const dir = join(root, 'pulse')
  const path = join(dir, 'model-insights-local.json')
  let map = new Map<string, LocalModelOverride>()
  try {
    if (existsSync(path)) {
      const parsed = storeSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
      if (parsed.success) {
        map = new Map(Object.entries(parsed.data.models))
      }
    }
  } catch { /* ignore damaged local overrides; recreated on next save */ }

  const persist = () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${path}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify({ version: 1, models: Object.fromEntries(map) }, null, 2), { mode: 0o600, flag: 'wx' })
    try { renameSync(tmp, path) }
    finally { rmSync(tmp, { force: true }) }
  }

  return {
    get(modelId: string): LocalModelOverride | undefined {
      return map.get(normalizeModelKey(modelId)) ?? map.get(modelId.trim().toLowerCase())
    },
    upsert(patch: LocalModelOverridePatch): LocalModelOverride {
      const key = normalizeModelKey(patch.model)
      const prev = map.get(key)
      const nextPrice = patch.priceInput !== undefined || patch.priceOutput !== undefined
        ? {
            input: patch.priceInput ?? prev?.pricePerMillion?.input ?? 0,
            output: patch.priceOutput ?? prev?.pricePerMillion?.output ?? 0,
          }
        : prev?.pricePerMillion
      const next: LocalModelOverride = {
        model: patch.model.trim(),
        ...(patch.summary !== undefined ? { summary: patch.summary } : prev?.summary !== undefined ? { summary: prev.summary } : {}),
        ...(patch.tags !== undefined ? { tags: [...patch.tags] } : prev?.tags !== undefined ? { tags: prev.tags } : {}),
        ...(nextPrice !== undefined ? { pricePerMillion: nextPrice } : {}),
        ...(patch.benchmarkNote !== undefined ? { benchmarkNote: patch.benchmarkNote } : prev?.benchmarkNote !== undefined ? { benchmarkNote: prev.benchmarkNote } : {}),
        ...(patch.rankHint !== undefined ? { rankHint: patch.rankHint } : prev?.rankHint !== undefined ? { rankHint: prev.rankHint } : {}),
        updatedAt: Date.now(),
      }
      map.set(key, next)
      persist()
      return next
    },
  }
}

export type LocalModelOverrideStore = ReturnType<typeof openLocalModelOverrides>
