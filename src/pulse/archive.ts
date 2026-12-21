/** Private, local history for closed tasks and visible Worker output. Never part of the Router's tool catalog. */
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { archivedTask, type ArchivedTask, type Ledger, type OutputPage, type TaskArchivePage, type TaskArchiveRequest } from './protocol.ts'

/** Flush at page boundaries, not on every token. Offsets are JS string indices. */
export const OUTPUT_PAGE = 8192

/** One SQLite file per local Orbit profile. The ledger remains authoritative over overlapping rows. */
export class PulseArchive {
  private db: DatabaseSync | undefined
  private readonly path: string
  private revision = 1
  private present: boolean | undefined
  constructor(private readonly directory: string) {
    this.path = join(directory, 'activity.v1.sqlite')
  }

  private open() {
    if (this.db) return this.db
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(this.path)
    try {
      chmodSync(this.path, 0o600)
      db.exec(`CREATE TABLE IF NOT EXISTS closed(id TEXT PRIMARY KEY, updated INTEGER NOT NULL, project TEXT NOT NULL,
        status TEXT NOT NULL, search TEXT NOT NULL, record TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS closed_order ON closed(updated DESC,id DESC);
        CREATE TABLE IF NOT EXISTS output(run TEXT NOT NULL, start INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(run,start)) WITHOUT ROWID;`)
      this.db = db
      return db
    } catch (error) { db.close(); throw error }
  }

  /** @param ids Input ids leaving the rolling view. Keep only idempotency keys, not another copy of message content. */
  remember(ids: string[]) {
    if (!ids.length) return
    this.open().prepare('INSERT OR IGNORE INTO receipts SELECT value FROM json_each(?)').run(JSON.stringify(ids))
  }

  /** @param id Source event key. @returns Whether this event already left the live ledger. */
  seen(id: string) {
    return existsSync(this.path) && Boolean(this.open().prepare('SELECT 1 FROM receipts WHERE id=?').get(id))
  }

  /** Changes only on eviction, not every streamed update. */
  get version() { return this.hasTasks ? this.revision : 0 }

  /** Keep a cheap availability flag for the live view, not the archive itself. */
  get hasTasks() {
    return this.present ??= existsSync(this.path) && Boolean(this.open().prepare('SELECT 1 FROM closed LIMIT 1').get())
  }

  /** @param items Closed tasks about to leave the rolling ledger, including their original requests. */
  save(items: ArchivedTask[]) {
    if (!items.length) return
    const db = this.open()
    db.exec('BEGIN IMMEDIATE')
    try {
      const insert = db.prepare('INSERT OR REPLACE INTO closed VALUES(?,?,?,?,?,?)')
      for (const item of items) {
        const { task, text } = archivedTask.parse(item)
        insert.run(task.id, task.updated, task.project ?? '', task.status, `${task.title ?? ''}\n${task.triggerName ?? ''}\n${text}\n${task.reason ?? ''}`.toLowerCase(), JSON.stringify(item))
      }
      db.exec('COMMIT')
      this.present = true
      this.revision++
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }

  /** @param id User-selected task. @returns A validated historical reference, never a runnable job. */
  find(id: string) {
    if (!this.hasTasks) return
    const row = this.open().prepare('SELECT record FROM closed WHERE id=?').get(id)
    if (row) return archivedTask.parse(JSON.parse(String(row.record)))
  }

  /** @param filter Local list filters. @param state Exclude records still in a committed snapshot after an interrupted save. @returns A descending keyset page. */
  tasks(filter: TaskArchiveRequest, state: Ledger): TaskArchivePage {
    const db = this.open()
    const query = filter.query?.toLowerCase() ?? ''
    const where = `id NOT IN (SELECT value FROM json_each(?))${query ? ' AND instr(search,?)>0' : ''}${filter.status ? ' AND status=?' : ''}`
    const params = [JSON.stringify((state.tasks ?? []).map(t => t.id)), ...(query ? [query] : []), ...(filter.status ? [filter.status] : [])]
    const key = filter.group === 'project' ? 'project' : "date(updated / 1000, 'unixepoch', 'localtime')"
    const groups = filter.before ? [] : db.prepare(`SELECT ${key} AS k, count(*) AS n, sum(status='completed') AS done FROM closed WHERE ${where} GROUP BY k`)
      .all(...params).map(row => ({ key: String(row.k), total: Number(row.n), done: Number(row.done) }))
    const cursor = filter.before
    const rows = db.prepare(`SELECT record FROM closed WHERE ${where}${cursor ? ' AND (updated,id) < (?,?)' : ''} ORDER BY updated DESC,id DESC LIMIT 41`)
      .all(...params, ...(cursor ? [cursor.updated, cursor.id] : []))
    const items = rows.slice(0, 40).map(row => archivedTask.parse(JSON.parse(String(row.record))))
    const last = items.at(-1)?.task
    return { items, groups, ...(rows.length > items.length && last && { next: { updated: last.updated, id: last.id } }) }
  }

  /** @param run Unique Worker invocation. @param start Offset of this page. @param body Visible output only. */
  write(run: string, start: number, body: string) {
    this.open().prepare('INSERT INTO output VALUES(?,?,?)').run(run, start, body)
  }

  /** @param run Authorized live or settled invocation. @param before Exclusive end. @returns One contiguous page. */
  output(run: string, before?: number): OutputPage {
    const row = this.open().prepare('SELECT start,body FROM output WHERE run=? AND start<? ORDER BY start DESC LIMIT 1').get(run, before ?? Number.MAX_SAFE_INTEGER)
    if (!row || typeof row.body !== 'string' || typeof row.start !== 'number' || (before !== undefined && row.start + row.body.length !== before)) throw new Error('Output page unavailable')
    return { offset: row.start, text: row.body }
  }

  /** @param runs Runs that still have a process disclosure or a live card. */
  prune(runs: string[]) {
    if (this.db || existsSync(this.path)) this.open().prepare('DELETE FROM output WHERE run NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(runs))
  }

  /** Release the local database when the scheduler shuts down. */
  close() { this.db?.close(); this.db = undefined }
}
