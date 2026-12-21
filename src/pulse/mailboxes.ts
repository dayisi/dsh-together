/** Profile-local mailbox lifetimes. Secrets live in the Host credential service, not the Orbit ledger. */
import { createHash } from 'node:crypto'
import { credentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import { bounded } from './bounded.ts'
import { authorize, refreshed } from './mail-oauth.ts'
import { MailError, syncApi, syncImap, type SyncPage } from './mail-sync.ts'
import type { PulseRule } from './protocol.ts'
import type { PulseStore } from './store.ts'
import { bindMailbox, type MailBinding } from './trigger-schema.ts'
import { enqueueEvent } from './triggers.ts'

export type MailCredentials = Pick<CredentialProvider, 'modifyRecord' | 'deleteRecord' | 'readRecord'>
const [imap, app] = bindMailbox.shape.connection.options
const account = z.union([imap, app.extend({ access: z.string().min(1), refresh: z.string().min(1), expires: z.number() })])
const key = (id: string) => credentialKey('dsh-harness-together', `mail-${id}`)
const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim().slice(0, 512)

/** @param store Live ledger. @param id Trigger id. @param page Metadata and successor cursor. @param now Completion time. */
export function commitMail(store: PulseStore, id: string, page: SyncPage, now: number) {
  store.commit(s => {
    const rule = s.rules.find(r => r.id === id && r.enabled && r.bound)
    const spec = rule?.spec
    if (!rule || spec?.kind !== 'mail') throw new Error('Mailbox no longer active')
    for (const row of page.messages) {
      const from = clean(row.from), subject = clean(row.subject)
      const address = /<([^<>]+)>$/u.exec(from)?.[1] ?? from
      if (spec.from && address.toLowerCase() !== spec.from.toLowerCase()) continue
      if (spec.subject && !subject.toLowerCase().includes(spec.subject.toLowerCase())) continue
      const event = `mail:${id}:${createHash('sha256').update(row.key).digest('hex')}`
      if (!store.history.seen(event)) enqueueEvent(s, rule, now, { from, subject }, event)
    }
    ;(s.mailCursors ??= {})[id] = page.cursor
    rule.initializing = Boolean(page.cursor.initializing)
    rule.checked = now
    delete rule.health
  })
}

/** One in-flight operation per account; loading a profile never launches an authorization flow. */
export class Mailboxes {
  private readonly disconnecting = new Map<string, Promise<void>>()
  private readonly active = new Map<string, AbortController>()
  private readonly jobs = new Set<Promise<void>>()
  private readonly next = new Map<string, { at: number; attempts: number }>()
  constructor(private readonly store: PulseStore, private readonly credentials: () => MailCredentials | undefined, private readonly changed: () => void) {
    if (store.state.rules.some(r => r.health === 'authorizing')) store.commit(s => {
      for (const r of s.rules) if (r.health === 'authorizing') { r.enabled = false; r.health = 'auth' }
    })
  }

  private update(id: string, change: (rule: PulseRule) => void) {
    this.store.commit(s => {
      const rule = s.rules.find(r => r.id === id && r.spec?.kind === 'mail')
      if (!rule) throw new Error('Mailbox removed')
      change(rule)
      if (rule.initializing && !rule.checked && s.mailCursors) delete s.mailCursors[id]
    })
    this.changed()
  }

  private track(id: string, controller: AbortController, work: Promise<void>) {
    const task = work.catch(error => {
      if (controller.signal.aborted) return
      const health = error instanceof MailError ? error.health : 'connection'
      const attempts = Math.min(5, (this.next.get(id)?.attempts ?? 0) + 1)
      this.next.set(id, { at: Date.now() + 30000 * 2 ** attempts, attempts })
      this.update(id, r => {
        r.health = health
        if (health !== 'connection' || !r.bound) r.enabled = false
      })
    }).finally(() => {
      if (this.active.get(id) === controller) this.active.delete(id)
      this.jobs.delete(task)
    })
    this.jobs.add(task)
    void task.catch(() => { /* If the ledger is unavailable, no cursor advances; retry after backoff. */ })
  }

  /** @param binding Validated, authenticated form. @returns Browser consent URL for OAuth, never an access token. */
  async bind({ id, connection }: MailBinding) {
    const service = this.credentials()
    const rule = this.store.state.rules.find(r => r.id === id)
    if (!service || rule?.spec?.kind !== 'mail' || rule.spec.provider !== connection.provider || rule.enabled || this.disconnecting.has(id) || this.active.has(id) || this.active.size >= 4) throw new Error('Cannot bind this mailbox')
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)])
    this.active.set(id, controller)
    try {
      this.update(id, r => { r.health = 'authorizing'; r.bound = false; delete r.checked; r.initializing = true })
      const flow = connection.provider === 'imap' ? { result: Promise.resolve(connection), url: undefined } : await authorize(connection, signal)
      this.track(id, controller, flow.result.then(async grant => {
        signal.throwIfAborted()
        await service.modifyRecord(key(id), async () => { signal.throwIfAborted(); return { kind: 'grant', payload: grant } })
        signal.throwIfAborted()
        this.next.delete(id)
        this.update(id, r => { r.bound = r.enabled = r.initializing = true; delete r.checked; delete r.health })
      }))
      return flow.url ? { url: flow.url } : {}
    } catch (error) {
      this.active.delete(id)
      if (!controller.signal.aborted) this.update(id, r => { r.health = 'auth' })
      throw error
    }
  }

  private async poll(id: string, provider: string, signal: AbortSignal) {
    const service = this.credentials()
    if (!service) throw new MailError('connection')
    const record = await service.readRecord(key(id))
    const saved = account.safeParse(record?.kind === 'grant' && record.payload)
    if (!saved.success || saved.data.provider !== provider) throw new MailError('auth')
    signal.throwIfAborted()
    const cursor = this.store.state.mailCursors?.[id]
    const grant = saved.data
    let page: SyncPage
    if (grant.provider === 'imap') page = await syncImap(grant, cursor, signal)
    else {
      let token = grant.access
      if (grant.expires <= Date.now() + 60000) {
        await service.modifyRecord(key(id), async current => {
          const live = account.safeParse(current?.kind === 'grant' && current.payload)
          if (!live.success || live.data.provider !== grant.provider) throw new MailError('auth')
          signal.throwIfAborted()
          const rotated = await refreshed(live.data, signal)
          token = rotated.access
          return { kind: 'grant', payload: rotated }
        })
      }
      signal.throwIfAborted()
      page = await syncApi(grant.provider, token, cursor, signal)
    }
    signal.throwIfAborted()
    const now = Date.now()
    commitMail(this.store, id, page, now)
    this.next.set(id, { at: now + (page.more ? 1000 : 60000), attempts: 0 })
    this.changed()
  }

  /** @param now Local scheduler tick. Apply backpressure before fetching the next page. */
  tick(now: number) {
    const enabled = new Set(this.store.state.rules.filter(r => r.enabled && r.spec?.kind === 'mail').map(r => r.id))
    if (!enabled.size || this.store.state.entries.filter(e => e.triggerId && enabled.has(e.triggerId) && e.state === 'pending').length >= 64) return
    for (const rule of this.store.state.rules) {
      const { id, spec } = rule
      if (this.active.size >= 4) return
      if (spec?.kind !== 'mail' || !rule.enabled || !rule.bound || this.active.has(id) || (this.next.get(id)?.at ?? 0) > now) continue
      const controller = new AbortController()
      this.active.set(id, controller)
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)])
      this.track(id, controller, bounded(this.poll(id, spec.provider, signal), signal))
    }
  }

  /** @param id Account to pause. */
  cancel(id: string) { this.active.get(id)?.abort(); this.next.delete(id) }

  /** @param id Remove the grant before forgetting the definition so a failed delete can be retried. */
  async disconnect(id: string) {
    const service = this.credentials()
    if (!service) throw new Error('Credential store unavailable')
    if (this.disconnecting.has(id)) throw new Error('Mailbox disconnecting')
    const deleting = Promise.resolve().then(async () => {
      this.cancel(id)
      this.update(id, r => { r.enabled = r.bound = false; r.health = 'auth' })
      await service.deleteRecord(key(id))
      this.update(id, r => { r.health = 'unbound' })
    })
    this.disconnecting.set(id, deleting)
    try { await deleting } finally { this.disconnecting.delete(id) }
  }

  /** Cancel all network operations and finish the tracked credential writes. */
  async dispose() {
    for (const c of this.active.values()) c.abort()
    await Promise.allSettled([...this.jobs, ...this.disconnecting.values()])
  }
}
