/** One local Orbit session per profile. Never replay an uncertain worker launch. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { PulseArchive } from './archive.ts'
import { reconcileTasks } from './tasks.ts'
import { ledger, type ArchivedTask, type Ledger, type PulseEntry } from './protocol.ts'

export function openPulseStore(root: string) {
  const directory = join(root, 'pulse')
  const path = join(directory, 'state.v1.json')
  const initial: Ledger = existsSync(path) ? ledger.parse(JSON.parse(readFileSync(path, 'utf8')))
    : { version: 1, entries: [], rules: [], notes: [], threads: [], revision: 0 }
  const history = new PulseArchive(directory)
  let state = initial
  let archive: ((entries: PulseEntry[]) => void) | undefined
  return {
    directory, history,
    /** Only committed changes are published, including entries evicted in that same transaction. */
    onArchive(listener: (entries: PulseEntry[]) => void) {
      archive = listener
      return () => { if (archive === listener) archive = undefined }
    },
    get state() { return state },
    commit(change: (draft: Ledger) => void) {
      const next = structuredClone(state)
      change(next)
      const closing: ArchivedTask[] = []
      const keep = reconcileTasks(next, items => closing.push(...items))
      next.revision++
      const previous = new Map(state.entries.map(e => [e.id, e]))
      const changed = next.entries.filter(e => {
        const old = previous.get(e.id)
        return !old || (e.source === 'worker' && e.state !== old.state) || old.text !== e.text || old.thread !== e.thread || old.project !== e.project
          || old.targets?.join('\0') !== e.targets?.join('\0')
      })
      const tail = next.entries.length - 300
      next.entries = next.entries.filter((e, i) => i >= tail || keep?.has(e.id) || e.state === 'pending' || e.state === 'failed')
      ledger.parse(next)
      const retained = new Set(next.entries.map(e => e.id))
      history.remember(state.entries.filter(e => !retained.has(e.id) && (e.triggerId || e.source === 'user')).map(e => e.id))
      history.save(closing)
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const tmp = `${path}.${randomUUID()}.tmp`
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' })
      try { renameSync(tmp, path) }
      finally { rmSync(tmp, { force: true }) }
      state = next
      if (changed.length) archive?.(changed)
    },
    /** Separate from the rolling UI snapshot, and never fed back as context. */
    record(event: object) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      const log = join(directory, 'router.session.jsonl')
      if ((statSync(log, { throwIfNoEntry: false })?.size ?? 0) > 16 * 1024 * 1024) renameSync(log, `${log}.1`)
      appendFileSync(log, JSON.stringify({ at: Date.now(), ...event }) + '\n', { mode: 0o600 })
    },
  }
}
export type PulseStore = ReturnType<typeof openPulseStore>
