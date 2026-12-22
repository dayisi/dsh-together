/** Reconcile only Orbit-owned DSH sessions. Searches never enumerate the host's ordinary conversations. */
import { randomUUID } from 'node:crypto'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import * as sessionModule from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { currentSessionMessageProjections } from '@deepseek-ai/dsh-session-format-catalog/message-projections'

type FoldSurfaceFn = (events: readonly SessionEvent[], projections: unknown) => { readonly nodes: readonly number[] }

let cachedFoldSurface: Promise<FoldSurfaceFn> | undefined

async function resolveFoldSurface(): Promise<FoldSurfaceFn> {
  const fromSession = (sessionModule as { readonly foldSurface?: unknown }).foldSurface
  if (typeof fromSession === 'function') return fromSession as FoldSurfaceFn
  // DSH 0.3 moved `foldSurface` from `@deepseek-ai/dsh-session` to `@deepseek-ai/dsh-session-store`.
  const storePkg = '@deepseek-ai/dsh-session-store'
  const store = await import(storePkg) as { readonly foldSurface?: unknown }
  if (typeof store.foldSurface === 'function') return store.foldSurface as FoldSurfaceFn
  throw new Error('foldSurface is unavailable in this DSH runtime')
}

function getFoldSurface(): Promise<FoldSurfaceFn> {
  cachedFoldSurface ??= resolveFoldSurface()
  return cachedFoldSurface
}
import { isHarness } from '../harness-ids.ts'
import type { Project, PulseThread, RecallPage, RecallRequest } from './protocol.ts'
import { RecallIndex, type HistoryMessage } from './recall-index.ts'
import type { PulseStore } from './store.ts'

interface Header { id: string; cwd?: string }
interface Observation extends Disposable {
  header: Header; events: readonly SessionEvent[]; inheritedEventCount?: number
}
export interface PulseHistorySource {
  stat(session: string, signal: AbortSignal): Promise<{ header: Header; revision: string } | undefined>
  observe(session: string, signal: AbortSignal): Promise<Observation>
  listen(listener: (session: string) => void): () => void
}

/** @param ctx Official host services. @returns Exact-id observations, without enabling host-wide indexing. */
export function pulseHistorySource(ctx: Context): PulseHistorySource {
  const services: { get(name: string): unknown } = ctx
  const instance = randomUUID()
  return {
    async stat(id, signal) {
      const live = (services.get('sessions') as { get(id: string): Session | undefined } | undefined)?.get(id)
      if (live) return { header: live.header, revision: `${instance}:${live.seq}` }
      const persistence = services.get('sessionPersistence') as {
        stat(id: string, opts: { signal: AbortSignal }): Promise<{ header: Header; revision: string } | undefined>
      } | undefined
      if (!persistence?.stat) throw new Error('Session metadata unavailable')
      return persistence.stat(id, { signal })
    },
    async observe(id, signal) {
      const query = services.get('sessionQuery') as {
        observeSession(id: string, opts: { signal: AbortSignal; projectionMode: 'none' }): Promise<Observation>
      } | undefined
      if (query?.observeSession) return query.observeSession(id, { signal, projectionMode: 'none' })
      // Some profiles mount persistence but not the optional search service.
      const live = (services.get('sessions') as { get(id: string): Session | undefined } | undefined)?.get(id)
      if (live) return { header: live.header, inheritedEventCount: live.inheritedEventCount, events: live.snapshotEvents(), [Symbol.dispose]() {} }
      const persistence = services.get('sessionPersistence') as {
        open(id: string, access: 'read', opts: { signal: AbortSignal }): Promise<{
          header: Header; inheritedEventCount: number
          read(start: number, end: undefined, opts: { signal: AbortSignal }): Promise<{ events: readonly SessionEvent[] }>
          close(): Promise<void>
        }>
      } | undefined
      if (!persistence?.open) throw new Error('Session history unavailable')
      const handle = await persistence.open(id, 'read', { signal })
      try {
        const { events } = await handle.read(0, undefined, { signal })
        return { header: handle.header, inheritedEventCount: handle.inheritedEventCount, events, [Symbol.dispose]() {} }
      } finally { await handle.close() }
    },
    listen(listener) {
      return ctx.on('session/event', (session, event) => {
        if (event.type === 'turn/end' || typeof event.surfaceOp === 'object') listener(session.id)
      })
    },
  }
}

function message(event: SessionEvent): HistoryMessage | undefined {
  const user = event.type === 'user/message' && event.data.source.kind === 'user' ? event.data : undefined
  const visible = user ?? (event.type === 'assistant/message' ? event.data.message : undefined)
  if (!visible) return
  const body = visible.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n').trim()
  if (!body) return
  const request = user && 'rpcId' in user.source ? user.source.rpcId : undefined
  return { seq: event.seq, at: event.time, source: user ? 'user' : 'worker', body,
    ...(typeof request === 'string' && { request }) }
}

/** One bounded background reader per Orbit store. A failed archive never prevents dispatch. */
export class PulseRecall {
  private index: RecallIndex | undefined
  private fault = false
  private readonly queued = new Set<string>()
  private readonly checked = new Map<string, string>()
  private readonly missing = new Set<string>()
  private readonly waitingForProject = new Set<string>()
  private readonly abort = new AbortController()
  private readonly off: (() => void)[] = []
  private running: Promise<void> | undefined

  constructor(private readonly store: PulseStore, private readonly projects: () => Project[],
    private readonly source?: PulseHistorySource) {
    try {
      const db = this.index = new RecallIndex(store.directory)
      db.archive(store.state.entries, store.state.threads)
      const ids = new Set(store.state.threads.flatMap(t => isHarness(t.route.worker) && t.session ? [t.session] : []))
      db.prune(ids)
      this.off.push(store.onArchive(entries => {
        try {
          db.archive(entries, store.state.threads)
          for (const e of entries) if (e.source === 'worker' && e.state === 'notice') {
            const session = store.state.threads.find(t => t.id === e.thread && isHarness(t.route.worker))?.session
            if (session) {
              db.invalidate(session)
              this.schedule(session)
            }
          }
        } catch (error) { this.fail(error) }
      }))
      if (source) this.off.push(source.listen(id => {
        if (store.state.threads.some(t => t.session === id && isHarness(t.route.worker))) this.schedule(id)
      }))
      for (const id of ids) this.schedule(id)
    } catch (error) { this.fail(error) }
  }

  private fail(error: unknown) {
    if (!this.fault) console.warn('Orbit Recall unavailable:', error instanceof Error ? error.name : 'storage error')
    this.fault = true
  }

  /** @param thread Dispatch owner. @param request Avoid reindexing a generated brief as human speech. */
  sent(thread: string, request: string) {
    try { this.index?.sent(thread, request) } catch (error) { this.fail(error) }
  }

  /** @param session Newly bound Harness session. @param previous Previous binding, if replaced. */
  bind(session: string, previous?: string) {
    if (previous === session) return
    if (previous) this.schedule(previous)
    this.schedule(session)
  }

  private schedule(session: string) {
    if (this.abort.signal.aborted || this.fault || !this.index) return
    try {
      this.index.hide(session)
      this.checked.delete(session)
      this.waitingForProject.delete(session)
      if (!this.source) { this.missing.add(session); return }
      this.missing.delete(session)
      this.queued.add(session)
      this.start()
    } catch (error) { this.fail(error) }
  }

  private start() {
    if (this.running || this.abort.signal.aborted || this.fault) return
    this.running = this.drain().catch(error => this.fail(error)).finally(() => {
      this.running = undefined
      if (this.queued.size) this.start()
    })
  }

  private async revision(thread: PulseThread, signal: AbortSignal) {
    const id = thread.session!
    const project = this.projects().find(p => p.id === thread.project)
    if (!project) return
    const meta = await this.source!.stat(id, signal)
    if (meta?.header.id === id && meta.header.cwd === project.path && this.store.state.threads.some(t =>
      t.id === thread.id && t.session === id && t.project === project.id && isHarness(t.route.worker))) return meta.revision
  }

  private async drain() {
    const signal = this.abort.signal
    const index = this.index!
    const retried = new Set<string>()
    for (const session of this.queued) {
      await yieldToHost()
      if (signal.aborted || this.fault) return
      this.queued.delete(session)
      const thread = this.store.state.threads.find(t => t.session === session && isHarness(t.route.worker))
      try {
        if (thread && !this.projects().some(p => p.id === thread.project)) this.waitingForProject.add(session)
        const rev = thread && await this.revision(thread, signal)
        if (signal.aborted) return
        if (!rev || !thread) throw new Error('Unavailable session')
        const scope = { thread: thread.id, project: thread.project }
        if (!index.reuse(session, scope, rev)) {
          const obs = await this.source!.observe(session, signal)
          try {
            signal.throwIfAborted()
            const project = this.projects().find(p => p.id === thread.project)
            if (!project || obs.header.id !== session || obs.header.cwd !== project.path) throw new Error('Session moved')
            const writer = index.sync(session, scope)
            const events = obs.events
            // A replacement may cite extra sources that are still visible.
            const foldSurface = await getFoldSurface()
            const { nodes } = foldSurface(events, currentSessionMessageProjections)
            let rows: HistoryMessage[] = []
            let chars = 0
            for (const [i, seq] of nodes.entries()) {
              if (seq < (obs.inheritedEventCount ?? 0)) continue
              const row = message(events[seq]!)
              if (row) { rows.push(row); chars += row.body.length }
              if (rows.length >= 32 || chars >= 64_000 || i % 1024 === 1023) {
                if (rows.length) writer.add(rows)
                rows = []; chars = 0
                await yieldToHost()
                signal.throwIfAborted()
              }
            }
            if (rows.length) writer.add(rows)
            const last = await this.revision(thread, signal)
            signal.throwIfAborted()
            if (last !== rev) {
              if (!last || retried.has(session)) throw new Error('Session changed during indexing')
              retried.add(session)
              this.schedule(session)
              continue
            }
            writer.finish(rev)
          } finally { obs[Symbol.dispose]() }
        }
        if (this.queued.has(session)) index.hide(session)
        else this.checked.set(session, rev)
      } catch (error) {
        if (signal.aborted) return
        // A missing or corrupt binding must not leak the previous revision or invalidate other threads.
        index.purge(session)
        if (!this.queued.has(session)) this.missing.add(session)
      }
    }
  }

  /** @param request Validated private query. @param scope Hard project restriction of the incoming user batch. @param signal Router deadline. @returns Scoped, verified matches. */
  async query(request: RecallRequest, scope?: string, signal = this.abort.signal): Promise<RecallPage> {
    signal.throwIfAborted()
    this.abort.signal.throwIfAborted()
    if (this.fault || !this.index) throw new Error('Orbit Recall storage unavailable')
    if (scope && request.project && request.project !== scope) throw new Error('Recall outside requested workspace')
    const project = scope ?? request.project
    const scoped = { ...request, ...(project && { project }) }
    const bindings = this.store.state.threads.filter(t => isHarness(t.route.worker) && t.session && (!project || t.project === project) && (!request.thread || request.thread === t.id))
    if (this.waitingForProject.size) {
      const open = new Set(this.projects().map(p => p.id))
      for (const t of bindings) if (this.waitingForProject.has(t.session!) && open.has(t.project)) this.schedule(t.session!)
    }
    const page = this.index.query(scoped, this.store.state)
    const sessions = new Map(page.items.flatMap(hit => hit.session ? [[hit.session, this.checked.get(hit.session)] as const] : []))
    // Revalidate only hits. A deleted source cannot survive until the next restart.
    await Promise.all(Array.from(sessions, async ([id, expected]) => {
      const thread = bindings.find(t => t.session === id)
      const revision = thread && await this.revision(thread, signal).catch(() => undefined)
      signal.throwIfAborted()
      this.abort.signal.throwIfAborted()
      if (!revision || revision !== expected) {
        sessions.delete(id)
        if (this.checked.get(id) === expected) this.schedule(id)
      }
    }))
    page.items = page.items.filter(hit => !hit.session || (sessions.has(hit.session) && this.checked.get(hit.session) === sessions.get(hit.session)))
    if (request.action === 'context' && !page.items.some(hit => hit.ref === request.ref)) throw new Error('Recall message unavailable')
    const unavailable = bindings.filter(t => this.missing.has(t.session!)).length
    const indexed = bindings.filter(t => this.checked.has(t.session!)).length
    return { ...page, coverage: { pending: bindings.length - unavailable - indexed, unavailable, indexed } }
  }

  /** Stop scheduling before releasing observations and closing the database. */
  async dispose() {
    for (const off of this.off.splice(0)) off()
    this.abort.abort()
    await this.running
    this.index?.close()
    this.index = undefined
  }
}
