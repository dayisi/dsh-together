/** Local Orbit transcript and rebuildable text index. No agent prompts, tool payloads or reasoning. */
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { z } from 'zod'
import type { Ledger, PulseEntry, PulseThread, RecallHit, RecallPage, RecallRequest } from './protocol.ts'

interface Document {
  ref: string; source: RecallHit['source']; at: number; body: string; session?: string; seq?: number
}
const resultRow = z.object({
  id: z.number(), ref: z.string(), source: z.enum(['user', 'router', 'worker']), at: z.number(),
  body: z.string(), thread: z.string(), project: z.string(), session: z.string().nullable(), seq: z.number().nullable(),
})
type Row = z.infer<typeof resultRow>
export interface HistoryMessage { seq: number; source: 'user' | 'worker'; at: number; body: string; request?: string }
type Scope = { thread: string; project: string }
const fold = (s: string) => s.toLowerCase()
// A single scalar now spans three tokens' input characters. Quote MATCH as a phrase, then verify literal text.
function tokens(s: string) { return `\x01${Array.from(fold(s).replaceAll('\0', ' ')).join('\x01')}\x01` }

function snippet(body: string, query: string, size: number) {
  const hit = query ? fold(body).indexOf(query) : -1
  let start = Math.max(0, hit - 54)
  if (start && /[\uDC00-\uDFFF]/u.test(body[start]!)) start--
  let end = Math.min(body.length, start + size)
  if (end < body.length && /[\uD800-\uDBFF]/u.test(body[end - 1]!)) end--
  return { excerpt: (start ? '…' : '') + body.slice(start, end) + (end < body.length ? '…' : ''), truncated: start > 0 || end < body.length }
}

function readCursor(raw: string, key: string): [number, number, number] {
  try {
    const values: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString())
    if (Array.isArray(values) && values.length === 4 && values[0] === key && values.slice(1).every(n => Number.isSafeInteger(n) && n >= 0)) {
      return [values[1], values[2], values[3]]
    }
  } catch (error) { void error /* Malformed and mismatched cursors share a public error. */ }
  throw new Error('Invalid recall cursor; repeat the same filters or restart the search')
}

/** Orbit owns the archive. DSH-only rows are a cache, hidden until their binding and revision are verified. */
export class RecallIndex {
  private readonly db: DatabaseSync
  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'recall.v1.sqlite')
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = this.db = new DatabaseSync(path)
    try {
      chmodSync(path, 0o600)
      db.exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS messages(
          id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT UNIQUE NOT NULL, source TEXT NOT NULL,
          at INTEGER NOT NULL, body TEXT NOT NULL, session TEXT, seq INTEGER);
        CREATE INDEX IF NOT EXISTS timeline ON messages(at DESC,id DESC);
        CREATE INDEX IF NOT EXISTS origin ON messages(session,seq);
        CREATE TABLE IF NOT EXISTS links(doc INTEGER REFERENCES messages ON DELETE CASCADE,
          thread TEXT NOT NULL, project TEXT NOT NULL, PRIMARY KEY(doc,thread));
        CREATE INDEX IF NOT EXISTS by_thread ON links(thread,doc);
        CREATE TABLE IF NOT EXISTS expanded(short INTEGER REFERENCES messages ON DELETE CASCADE,
          full INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE);
        CREATE INDEX IF NOT EXISTS by_short ON expanded(short);
        CREATE TABLE IF NOT EXISTS prompts(request TEXT PRIMARY KEY, thread TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions(session TEXT PRIMARY KEY, thread TEXT NOT NULL, project TEXT NOT NULL, revision TEXT NOT NULL);
        CREATE TEMP TABLE verified(session TEXT PRIMARY KEY);
        CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(tokens,content='',contentless_delete=1,tokenize='trigram case_sensitive 1');
        CREATE TRIGGER IF NOT EXISTS unindex AFTER DELETE ON messages BEGIN DELETE FROM words WHERE rowid=old.id; END;`)
      db.function('contains_literal', (body, query) => Number(fold(String(body)).includes(String(query))))
      if (db.prepare('PRAGMA user_version').get()?.user_version === 0) this.rebuild()
    } catch (error) { db.close(); throw error }
  }

  private write(run: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try { run(); this.db.exec('COMMIT') }
    catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  /** Rebuild the disposable text index without rewriting original messages. */
  rebuild() {
    this.write(() => {
      this.db.exec("INSERT INTO words(words) VALUES('delete-all')")
      const insert = this.db.prepare('INSERT INTO words(rowid,tokens) VALUES(?,?)')
      for (const row of this.db.prepare('SELECT id,body FROM messages').iterate()) insert.run(row.id!, tokens(String(row.body)))
      this.db.exec('PRAGMA user_version=1')
    })
  }

  private put(doc: Document, links: Scope[]) {
    const { ref, at, body, source, session, seq } = doc
    const row = this.db.prepare('SELECT id,body,at,source FROM messages WHERE ref=?').get(ref)
    let id = Number(row?.id)
    if (!row || row.body !== body || row.at !== at || row.source !== source) {
      if (row) this.db.prepare('DELETE FROM messages WHERE id=?').run(id)
      id = Number(this.db.prepare('INSERT INTO messages(ref,source,at,body,session,seq) VALUES(?,?,?,?,?,?)')
        .run(ref, source, at, body, session ?? null, seq ?? null).lastInsertRowid)
      this.db.prepare('INSERT INTO words(rowid,tokens) VALUES(?,?)').run(id, tokens(body))
    } else {
      const old = this.db.prepare('SELECT thread,project FROM links WHERE doc=?').all(id)
      if (old.length === links.length && links.every(l => old.some(o => o.thread === l.thread && o.project === l.project))) return id
      this.db.prepare('DELETE FROM links WHERE doc=?').run(id)
    }
    const link = this.db.prepare('INSERT INTO links VALUES(?,?,?)')
    for (const l of links) link.run(id, l.thread, l.project)
    return id
  }

  /** @param entries Newly committed or retargeted entries including those about to leave the rolling view. @param threads Current thread ownership. */
  archive(entries: PulseEntry[], threads: PulseThread[]) {
    if (!entries.length) return
    const projects = new Map(threads.map(t => [t.id, t.project]))
    this.write(() => {
      for (const e of entries) {
        if (e.automatic && e.responseTo) continue
        if (e.source !== 'user' && e.source !== 'router' && !(e.source === 'worker' && e.state === 'notice')) continue
        const ids = new Set([...(e.targets ?? []), ...(e.thread ? [e.thread] : [])])
        const links = Array.from(ids, thread => ({ thread, project: projects.get(thread) ?? e.project ?? '' }))
        if (!links.length) links.push({ thread: '', project: e.project ?? '' })
        this.put({ ref: `p:${e.id}`, source: e.source, at: e.at, body: e.text }, links)
      }
    })
  }

  /** @param thread Owning thread. @param request Generated request id, not the internal dispatch brief. */
  sent(thread: string, request: string) {
    this.db.prepare('INSERT OR IGNORE INTO prompts VALUES(?,?)').run(request, thread)
  }

  /** @param session Session to withhold until the new revision has been checked. */
  hide(session: string) { this.db.prepare('DELETE FROM verified WHERE session=?').run(session) }

  /** @param session Recheck mirrors after the Orbit copy arrived, even if the host revision did not change. */
  invalidate(session: string) { this.db.prepare('DELETE FROM sessions WHERE session=?').run(session) }

  /** @param session Deleted, unreadable or unbound source. Orbit's own timeline is independent. */
  purge(session: string) {
    this.write(() => {
      this.hide(session)
      this.db.prepare('DELETE FROM messages WHERE session=?').run(session)
      this.db.prepare('DELETE FROM sessions WHERE session=?').run(session)
    })
  }

  /** @param sessions Orbit-owned bindings. Discard stale caches after state restoration. */
  prune(sessions: Set<string>) {
    for (const row of this.db.prepare('SELECT DISTINCT session FROM messages WHERE session IS NOT NULL UNION SELECT session FROM sessions').all()) {
      if (!sessions.has(String(row.session))) this.purge(String(row.session))
    }
  }

  /** @param session Verified source. @param scope Current binding. @param revision Host change token. @returns Whether the stored cache is current. */
  reuse(session: string, scope: Scope, revision: string) {
    if (!revision || !this.db.prepare('SELECT 1 FROM sessions WHERE session=? AND thread=? AND project=? AND revision=?')
      .get(session, scope.thread, scope.project, revision)) return false
    this.db.prepare('INSERT OR IGNORE INTO verified VALUES(?)').run(session)
    return true
  }

  /** @param session Host session. @param scope Current binding. @returns Incremental writer, invisible until finish. */
  sync(session: string, scope: Scope) {
    this.hide(session)
    this.invalidate(session)
    this.db.prepare('DELETE FROM expanded WHERE full IN (SELECT id FROM messages WHERE session=?)').run(session)
    const stale = new Set(this.db.prepare('SELECT seq FROM messages WHERE session=?').all(session).map(r => Number(r.seq)))
    const prompts = new Set(this.db.prepare('SELECT request FROM prompts WHERE thread=?').all(scope.thread).map(r => r.request))
    // Match copies within the same thread, never collapse repeated independent turns in a session.
    const mirrors = new Map<string, number[]>()
    const fingerprint = (source: string, body: string) => source + createHash('sha256').update(body.trim().slice(0, 6000).trimEnd()).digest('base64url')
    for (const r of this.db.prepare(`SELECT m.id,m.body,m.source FROM links l JOIN messages m ON m.id=l.doc
      WHERE l.thread=? AND m.session IS NULL AND m.source IN ('user','worker')`).iterate(scope.thread)) {
      const key = fingerprint(String(r.source), String(r.body))
      const copies = mirrors.get(key) ?? []
      copies.push(Number(r.id))
      mirrors.set(key, copies)
    }
    return {
      add: (messages: HistoryMessage[]) => this.write(() => {
        for (const row of messages) {
          const short = mirrors.get(fingerprint(row.source, row.body))?.pop()
          if (row.source === 'user' && ((row.request && prompts.has(row.request)) || /^\[(?:Pulse|Orbit)(?::| context\]| steer\])/u.test(row.body))) continue
          if (short && row.body.length <= 6000) continue
          stale.delete(row.seq)
          const id = this.put({ ref: `s:${session}:${row.seq}`, source: row.source, at: row.at, body: row.body, session, seq: row.seq }, [scope])
          if (short) this.db.prepare('INSERT INTO expanded VALUES(?,?)').run(short, id)
        }
      }),
      finish: (revision: string) => this.write(() => {
        const remove = this.db.prepare('DELETE FROM messages WHERE session=? AND seq=?')
        for (const seq of stale) remove.run(session, seq)
        this.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(session, scope.thread, scope.project, revision)
        this.db.prepare('INSERT OR IGNORE INTO verified VALUES(?)').run(session)
      }),
    }
  }

  /** @param input Validated filters. @param state Orbit thread titles. @returns A private, bounded page. */
  query(input: RecallRequest, state: Ledger): Omit<RecallPage, 'coverage'> {
    const { action, role = 'all', from = 0, to = Number.MAX_SAFE_INTEGER, limit = 5, project, thread, ref, cursor } = input
    const query = fold(input.query ?? '')
    if (from >= to) throw new Error('Recall requires from < to')
    const filters: string[] = []
    const parameters: SQLInputValue[] = []
    if (project) { filters.push('project=?'); parameters.push(project) }
    if (thread) { filters.push('thread=?'); parameters.push(thread) }
    const read = (where: string, values: SQLInputValue[], count: number, order = 'DESC', match = false, recent?: SQLInputValue[]): Row[] => {
      const clauses = filters.map(f => ` AND ${f}`).join('')
      const source = recent ? `(SELECT * FROM messages WHERE at>=? AND (at,id)<(?,?) ORDER BY at DESC,id DESC LIMIT 64) m`
        : match ? 'words CROSS JOIN messages m ON words.rowid=m.id' : 'messages m'
      const sql = `SELECT m.*,l.project,l.thread FROM ${source}
        CROSS JOIN links l ON l.rowid=(SELECT rowid FROM links WHERE doc=m.id${clauses} ORDER BY rowid LIMIT 1)
        WHERE CASE WHEN m.session IS NULL THEN NOT EXISTS (
          SELECT 1 FROM expanded x JOIN messages f ON f.id=x.full WHERE x.short=m.id AND f.session IN verified
        ) ELSE m.session IN verified END AND ${where} ORDER BY m.at ${order},m.id ${order} LIMIT ?`
      return this.db.prepare(sql).all(...(recent ?? []), ...parameters, ...values, count).map(row => resultRow.parse(row))
    }
    let rows: Row[]
    let nextCursor: string | undefined
    if (action === 'context') {
      if (!ref || cursor || input.from !== undefined || input.to !== undefined || input.role || input.limit) throw new Error('Context needs ref and optional thread, project and query only')
      const hit = read('m.ref=?', [ref], 1)[0]
      if (!hit) throw new Error('Recall message unavailable')
      filters.push('thread=?', 'project=?'); parameters.push(hit.thread, hit.project)
      const edge = [hit.at, hit.id]
      rows = [...read('(m.at,m.id)<(?,?)', edge, 2).reverse(), hit, ...read('(m.at,m.id)>(?,?)', edge, 2, 'ASC')]
    } else {
      if (ref) throw new Error('Use ref with context only')
      const key = createHash('sha256').update(JSON.stringify([project, thread, role, query, from, to])).digest('base64url')
      const [ceiling, at, id] = cursor ? readCursor(cursor, key) : [Number(this.db.prepare('SELECT max(id) AS n FROM messages').get()?.n ?? 0), to, 0]
      let where = 'm.id<=? AND m.at>=? AND m.at<? AND (m.at,m.id)<(?,?)'
      const values: SQLInputValue[] = [ceiling, from, to, at, id]
      if (role === 'assistant') where += " AND m.source IN ('router','worker')"
      else if (role !== 'all') { where += ' AND m.source=?'; values.push(role) }
      if (query) {
        // Frequent words can have more postings than a timeline window. Only skip FTS for a full page.
        rows = read(`${where} AND contains_literal(m.body,?)`, [...values, query], limit + 1, 'DESC', false, [from, at, id])
        if (rows.length <= limit) {
          const phrase = `"${tokens(query).replaceAll('"', '""')}"`
          rows = read(`${where} AND words MATCH ? AND contains_literal(m.body,?)`, [...values, phrase, query], limit + 1, 'DESC', true)
        }
      } else rows = read(where, values, limit + 1)
      if (rows.length > limit) {
        rows.pop()
        const last = rows.at(-1)!
        nextCursor = Buffer.from(JSON.stringify([key, ceiling, last.at, last.id])).toString('base64url')
      }
    }
    const items = rows.map(row => {
      const title = state.threads.find(t => t.id === row.thread)?.title
      return { ref: row.ref, source: row.source, at: row.at, ...snippet(row.body, query, action === 'context' ? 650 : 240),
        ...(row.thread && { thread: row.thread }), ...(row.project && { project: row.project }), ...(title && { title }),
        ...(row.session && row.seq !== null && { session: row.session, seq: row.seq }) }
    })
    return { items, ...(nextCursor && { nextCursor }) }
  }

  /** Release the plugin-owned database. */
  close() { this.db.close() }
}
