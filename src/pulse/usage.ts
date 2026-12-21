/** Lightweight monthly per-harness dispatch counter persisted beside Orbit state. */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'

const usageSchema = z.object({
  version: z.literal(1),
  months: z.record(z.string(), z.record(z.string(), z.number().int().nonnegative())),
})

export function currentMonthKey(now = Date.now()): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function openPulseUsageStore(root: string) {
  const dir = join(root, 'pulse')
  const path = join(dir, 'usage.v1.json')
  let months: Record<string, Record<string, number>> = {}
  try {
    if (existsSync(path)) {
      const parsed = usageSchema.safeParse(JSON.parse(readFileSync(path, 'utf8')))
      if (parsed.success) months = parsed.data.months
    }
  } catch { /* ignore damaged usage file */ }

  const persist = () => {
    // Keep the most recent 6 months only so the file stays tiny forever.
    const keys = Object.keys(months).sort().slice(-6)
    const trimmed: Record<string, Record<string, number>> = {}
    for (const k of keys) trimmed[k] = months[k]!
    months = trimmed
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${path}.${randomUUID()}.tmp`
    writeFileSync(tmp, JSON.stringify({ version: 1, months }), { mode: 0o600, flag: 'wx' })
    try { renameSync(tmp, path) }
    finally { rmSync(tmp, { force: true }) }
  }

  return {
    snapshot(now = Date.now()): Readonly<Record<string, number>> {
      const m = currentMonthKey(now)
      return { ...(months[m] ?? {}) }
    },
    record(worker: string, now = Date.now()): void {
      const m = currentMonthKey(now)
      months[m] ??= {}
      months[m]![worker] = (months[m]![worker] ?? 0) + 1
      try { persist() } catch { /* usage telemetry must never block dispatch */ }
    },
  }
}

export type PulseUsageStore = ReturnType<typeof openPulseUsageStore>
