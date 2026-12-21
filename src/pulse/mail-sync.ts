/** Read inbox metadata only. Every page returns its successor alongside the events it covers. */
import { lookup } from 'node:dns/promises'
import { ImapFlow } from 'imapflow'
import { z } from 'zod'
import type { Ledger } from './protocol.ts'
import type { MailBinding } from './trigger-schema.ts'
import { bounded } from './bounded.ts'

export type Cursor = NonNullable<Ledger['mailCursors']>[string]
export type Connection = MailBinding['connection']
export type Imap = Extract<Connection, { provider: 'imap' }>
export type OAuth = Exclude<Connection, Imap>
export interface Header { key: string; from: string; subject: string }
export interface SyncPage { cursor: Cursor; messages: Header[]; more?: boolean }
export class MailError extends Error {
  constructor(readonly health: 'auth' | 'cursor' | 'connection') { super(health) }
}

const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me'
const graph = 'https://graph.microsoft.com'
const limit = 20
const historySchema = z.object({ historyId: z.string().min(1), nextPageToken: z.string().optional(), history: z.array(z.object({
  messagesAdded: z.array(z.object({ message: z.object({ id: z.string().min(1) }) })).optional(),
})).optional() })
const metadata = z.object({ payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }) })
const delta = z.object({ '@odata.nextLink': z.string().optional(), '@odata.deltaLink': z.string().optional(), value: z.array(z.object({
  id: z.string().min(1), '@removed': z.object({}).optional(), subject: z.string().nullish(),
  from: z.object({ emailAddress: z.object({ address: z.string().nullish() }).nullish() }).nullish(),
})) })

/** @param provider Fixed mailbox API. @param token Ephemeral bearer token. @param cursor Last committed page. @param signal Poll deadline. @returns One bounded incremental page or an initial baseline. */
export async function syncApi(provider: OAuth['provider'], token: string, cursor: Cursor | undefined, signal: AbortSignal): Promise<SyncPage> {
  const get = async (url: string, message = false): Promise<unknown> => {
    const target = new URL(url)
    if (target.origin !== (provider === 'gmail' ? new URL(gmail).origin : graph) || target.username || target.password) throw new MailError('cursor')
    const response = await fetch(target, { signal, redirect: 'error', headers: { Authorization: `Bearer ${token}`, Prefer: `odata.maxpagesize=${limit}` } })
    if (response.status === 404 && message) return null
    if (response.status === 404 || response.status === 410) throw new MailError('cursor')
    if (response.status === 401 || response.status === 403) throw new MailError('auth')
    if (!response.ok) throw new MailError('connection')
    return response.json()
  }
  if (provider === 'outlook') {
    const page = delta.parse(await get(cursor?.value ?? `${graph}/v1.0/me/mailFolders/inbox/messages/delta?changeType=created&$select=id,subject,from,receivedDateTime`))
    const next = page['@odata.nextLink']
    const value = next ?? page['@odata.deltaLink']
    if (!value || new URL(value).origin !== graph) throw new MailError('cursor')
    const initializing = !cursor || cursor.initializing
    return { cursor: { value, initializing: Boolean(initializing && next) }, more: Boolean(next),
      messages: initializing ? [] : page.value.filter(m => !m['@removed']).map(m => ({ key: m.id, from: m.from?.emailAddress?.address ?? '', subject: m.subject ?? '' })) }
  }
  if (!cursor) {
    const { historyId } = historySchema.parse(await get(`${gmail}/profile`))
    return { cursor: { value: historyId }, messages: [] }
  }
  const query = new URLSearchParams({ historyTypes: 'messageAdded', labelId: 'INBOX', startHistoryId: cursor.value, maxResults: String(limit) })
  if (cursor.page) query.set('pageToken', cursor.page)
  const page = historySchema.parse(await get(`${gmail}/history?${query}`))
  const ids = [...new Set(page.history?.flatMap(h => h.messagesAdded?.map(item => item.message.id) ?? []))]
  const messages: Header[] = []
  for (let i = 0; i < ids.length; i += 4) {
    await Promise.all(ids.slice(i, i + 4).map(async key => {
      const body = await get(`${gmail}/messages/${encodeURIComponent(key)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`, true)
      if (body === null) return
      const headers = metadata.parse(body).payload.headers
      const read = (name: string) => headers?.find(h => h.name.toLowerCase() === name)?.value ?? ''
      messages.push({ key, from: read('from'), subject: read('subject') })
    }))
  }
  return { cursor: page.nextPageToken ? { value: cursor.value, page: page.nextPageToken } : { value: page.historyId }, more: Boolean(page.nextPageToken), messages }
}

/** @param validity Server UID namespace. @param next First unused UID. @param cursor Last committed UID. @returns A forward-only, bounded UID range. */
export function imapRange(validity: bigint, next: number, cursor?: Cursor) {
  const [epoch, uid] = cursor?.value.split(':') ?? []
  const start = cursor ? Number(uid) : next
  if (!validity || (cursor && epoch !== String(validity)) || !Number.isSafeInteger(start) || !Number.isSafeInteger(next) || start < 1 || next < start) throw new MailError('cursor')
  const end = Math.min(next, start + limit)
  return { range: end > start ? `${start}:${end - 1}` : undefined, more: end < next, cursor: { value: `${validity}:${end}` } }
}

/** @param connection Explicit IMAP credentials. @param cursor UIDVALIDITY and next UID. @param signal Poll deadline. @returns Envelopes only, without marking messages read. */
export async function syncImap(connection: Imap, cursor: Cursor | undefined, signal: AbortSignal): Promise<SyncPage> {
  const { host, port, user, password } = connection
  const { address } = await bounded(lookup(host, { family: 4 }), signal)
  if (/^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.168|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[3-5]\d)\./u.test(address)) throw new MailError('connection')
  signal.throwIfAborted()
  const client = new ImapFlow({ host: address, servername: host, port, secure: true, auth: { user, pass: password }, logger: false,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }, disableAutoIdle: true, disableCompression: true,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000, maxLineLength: 262144, maxResponseSize: 1048576, maxLiteralSize: 262144 })
  const close = () => client.close()
  client.on('error', close)
  signal.addEventListener('abort', close, { once: true })
  try {
    await client.connect()
    const box = await client.mailboxOpen('INBOX', { readOnly: true })
    const { range, ...page } = imapRange(box.uidValidity, box.uidNext, cursor)
    const rows = range ? await client.fetchAll(range, { uid: true, envelope: true }, { uid: true }) : []
    return { ...page, messages: rows.map(row => ({ key: `${box.uidValidity}:${row.uid}`, from: row.envelope?.from?.[0]?.address ?? '', subject: row.envelope?.subject ?? '' })) }
  } catch (error) {
    if (error && typeof error === 'object' && 'authenticationFailed' in error && error.authenticationFailed) throw new MailError('auth')
    throw error
  } finally { signal.removeEventListener('abort', close); close() }
}
