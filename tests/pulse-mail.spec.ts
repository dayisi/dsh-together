import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { authorize, refreshed } from '../src/pulse/mail-oauth.ts'
import { imapRange, syncApi } from '../src/pulse/mail-sync.ts'
import { commitMail, Mailboxes, type MailCredentials } from '../src/pulse/mailboxes.ts'
import { openPulseStore } from '../src/pulse/store.ts'
import { addTrigger } from '../src/pulse/triggers.ts'

const signal = () => AbortSignal.timeout(3000)
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn()
  vi.unstubAllGlobals()
})
const wait = (fn: () => void) => vi.waitFor(fn, { interval: 10, timeout: 1200 })
const remote = (data: unknown) => new Response(JSON.stringify(data))
const grant = { provider: 'gmail' as const, clientId: 'app', access: 'example-access', refresh: 'example-refresh', expires: 0 }
const id = '01234567-89ab-4cde-b012-3456789abcde'
function fixture(provider: 'gmail' | 'imap' = 'gmail') {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-mail-'))
  const store = openPulseStore(dir)
  store.commit(s => addTrigger(s, { op: 'create_trigger', id, mode: 'notify', name: 'Incoming', instruction: 'Notify me',
    spec: { kind: 'mail', provider, from: 'alice@example.com', subject: 'plan' } }, [], 1))
  type Record = Awaited<ReturnType<MailCredentials['readRecord']>>
  const records = new Map<string, Record>()
  const credentials: MailCredentials = {
    async modifyRecord(key, change) { const record = await change(records.get(key)); records.set(key, record); return record },
    async readRecord(key) { return records.get(key) },
    async deleteRecord(key) { records.delete(key) },
  }
  const boxes = new Mailboxes(store, () => credentials, () => {})
  cleanup.push(async () => { await boxes.dispose(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, store, records, credentials, boxes, rule: () => store.state.rules[0]! }
}

it('waits for pending credential removal before closing the Orbit store', async () => {
  const { boxes, credentials, rule } = fixture()
  const deletion = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  credentials.deleteRecord = async () => { started.resolve(); await deletion.promise }
  const removing = boxes.disconnect(id)
  await started.promise
  const events: string[] = []
  const draining = boxes.dispose().then(() => { events.push(rule().health ?? '') })
  await Promise.resolve()
  await Promise.resolve()
  expect(events).toEqual([])
  deletion.resolve()
  await Promise.all([draining, removing])
  expect(events).toEqual(['unbound'])
})

it('baselines Gmail silently, keeps the start history across pages and requests only the selected headers', async () => {
  const api = vi.fn().mockResolvedValueOnce(remote({ historyId: '80' }))
    .mockResolvedValueOnce(remote({ historyId: '100', nextPageToken: 'part2', history: [{ messagesAdded: ['11', '11', '12'].map(id => ({ message: { id } })) }] }))
    .mockResolvedValueOnce(remote({ payload: { headers: [{ name: 'FROM', value: 'test' }, { name: 'subject', value: 'header' }] } }))
    .mockResolvedValueOnce(new Response(null, { status: 404 })).mockResolvedValueOnce(remote({ historyId: '105' }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
  vi.stubGlobal('fetch', api)
  const start = await syncApi('gmail', 'token', undefined, signal())
  expect(start).toEqual({ messages: [], cursor: { value: '80' } })
  const page = await syncApi('gmail', 'token', start.cursor, signal())
  expect(page).toEqual({ messages: [{ key: '11', from: 'test', subject: 'header' }], more: true, cursor: { value: '80', page: 'part2' } })
  const end = await syncApi('gmail', 'token', page.cursor, signal())
  expect(end.cursor).toEqual({ value: '105' })
  expect(api.mock.calls[2]![0].searchParams.get('format')).toBe('metadata')
  expect(api.mock.calls[2]![0].searchParams.getAll('metadataHeaders')).toEqual(['From', 'Subject'])
  expect(api.mock.calls[4]![0].searchParams.get('startHistoryId')).toBe('80')
  expect(api.mock.calls[4]![0].searchParams.get('pageToken')).toBe('part2')
  await expect(syncApi('gmail', 'token', end.cursor, signal())).rejects.toMatchObject({ health: 'cursor' })
})

it('ignores all initial Outlook pages, handles removals and null senders and refuses off-origin cursors', async () => {
  const next = 'https://graph.microsoft.com/page', delta = 'https://graph.microsoft.com/delta'
  const api = vi.fn().mockResolvedValueOnce(remote({ '@odata.nextLink': next, value: [{ id: 'old' }] }))
    .mockResolvedValueOnce(remote({ '@odata.deltaLink': delta, value: [{ id: 'older' }] }))
    .mockResolvedValueOnce(remote({ '@odata.deltaLink': delta, value: [{ id: 'gone', '@removed': {} }, { id: 'new', from: { emailAddress: null } }] }))
    .mockResolvedValueOnce(remote({ '@odata.nextLink': 'https://example.com/secret', value: [] }))
  vi.stubGlobal('fetch', api)
  const start = await syncApi('outlook', 'token', undefined, signal())
  expect(start.messages).toEqual([]); expect(start.cursor.initializing).toBe(true)
  const ready = await syncApi('outlook', 'token', start.cursor, signal())
  expect(ready.messages).toEqual([]); expect(ready.cursor.initializing).toBe(false)
  const page = await syncApi('outlook', 'token', ready.cursor, signal())
  expect(page.messages).toEqual([{ key: 'new', from: '', subject: '' }])
  for (const cursor of [page.cursor, { value: 'https://example.com/delta' }]) {
    await expect(syncApi('outlook', 'token', cursor, signal())).rejects.toMatchObject({ health: 'cursor' })
  }
  expect(api).toHaveBeenCalledTimes(4)
  expect(api.mock.calls[0]![0].searchParams.get('$select')).not.toMatch(/body|attachments/iu)
})

it('reads bounded IMAP UID ranges and never guesses a replacement cursor after a UIDVALIDITY change', () => {
  expect(imapRange(8n, 77)).toMatchObject({ cursor: { value: '8:77' }, more: false, range: undefined })
  expect(imapRange(8n, 126, { value: '8:77' })).toEqual({ cursor: { value: '8:97' }, more: true, range: '77:96' })
  expect(imapRange(8n, 99, { value: '8:97' }).range).toBe('97:98')
  expect(() => imapRange(9n, 99, { value: '8:97' })).toThrow('cursor')
  expect(() => imapRange(9n, 10, { value: '9:11' })).toThrow('cursor')
})

it('commits filtered mail with its cursor, rejects late writes and remembers retired messages across restarts', () => {
  const { dir, store } = fixture()
  store.commit(s => { s.rules[0]!.enabled = s.rules[0]!.bound = true })
  const first = { key: '1', from: 'Alice <ALICE@example.com>', subject: 'Plan\nA' }
  const page = { cursor: { value: 'updated' }, messages: [first, first, { ...first, key: '2', from: 'other@example.com' }, { ...first, key: '3', subject: 'hi' }] }
  commitMail(store, id, page, 50)
  expect(store.state.entries).toMatchObject([{ state: 'pending', mail: { from: first.from, subject: 'Plan A' } }])
  expect(store.state.mailCursors?.[id]).toEqual(page.cursor)
  store.commit(s => {
    s.entries[0]!.state = 'handled'
    for (let n = 0; n < 300; n++) s.entries.push({ id: `r${n}`, text: 'hi', source: 'router', state: 'notice', at: 55 })
  })
  const reopened = openPulseStore(dir)
  commitMail(reopened, id, page, 60)
  expect(reopened.state.entries.some(e => e.mail)).toBe(false)
  reopened.commit(s => { s.rules[0]!.enabled = false })
  expect(() => commitMail(reopened, id, { ...page, cursor: { value: 'later' } }, 70)).toThrow()
  expect(reopened.state.mailCursors?.[id]?.value).toBe('updated')
})

it('keeps numeric-leading account ids valid, resets old cursors and stores passwords only in the credential service', async () => {
  const { store, boxes, records, rule, credentials } = fixture('imap')
  store.commit(s => { s.mailCursors = { [id]: { value: 'stale' } } })
  await boxes.bind({ op: 'bind_mailbox', id, connection: { provider: 'imap', host: 'imap.example.com', port: 993, user: 'test', password: 'secret-test' } })
  await wait(() => expect(rule().enabled).toBe(true))
  expect([...records.keys()]).toEqual([`dsh-harness-together/mail-${id}`])
  expect(store.state.mailCursors?.[id]).toBeUndefined()
  expect(JSON.stringify(store.state)).not.toContain('secret-test')
  const remove = credentials.deleteRecord
  credentials.deleteRecord = async () => { throw new Error('temporarily locked') }
  await expect(boxes.disconnect(id)).rejects.toThrow('locked')
  expect(rule().health).not.toBe('unbound')
  credentials.deleteRecord = remove
  await boxes.disconnect(id)
  expect(rule()).toMatchObject({ health: 'unbound', enabled: false, bound: false }); expect(records.size).toBe(0)
})

it('rotates OAuth grants once per poll and resumes with the saved history, not the secret', async () => {
  const { store, boxes, records, rule } = fixture()
  records.set(`dsh-harness-together/mail-${id}`, { kind: 'grant', payload: grant })
  store.commit(s => { s.rules[0]!.enabled = s.rules[0]!.bound = true; delete s.rules[0]!.health })
  const api = vi.fn().mockResolvedValueOnce(remote({ access_token: 'rotated', refresh_token: 'new-refresh' }))
    .mockResolvedValueOnce(remote({ historyId: '10' })).mockResolvedValueOnce(new Response(null, { status: 401 }))
  vi.stubGlobal('fetch', api)
  boxes.tick(Date.now()); boxes.tick(Date.now())
  await wait(() => expect(rule().checked).toBeDefined())
  expect(api).toHaveBeenCalledTimes(2)
  expect(api.mock.calls[1]![1].headers.Authorization).toBe('Bearer rotated')
  expect([...records.values()][0]).toMatchObject({ payload: { refresh: 'new-refresh' } })
  expect(JSON.stringify(store.state)).not.toMatch(/rotated|refresh|example-access/)
  boxes.tick(Date.now() + 61000)
  await wait(() => expect(rule().health).toBe('auth'))
  expect(rule().enabled).toBe(false); expect(store.state.mailCursors?.[id]?.value).toBe('10')
})

it('does not refresh a current grant and keeps the original refresh token when not rotated', async () => {
  const api = vi.fn().mockResolvedValueOnce(remote({ access_token: 'new' }))
  vi.stubGlobal('fetch', api)
  const rotated = await refreshed(grant, signal())
  expect(rotated.refresh).toBe(grant.refresh)
  expect(await refreshed(rotated, signal())).toBe(rotated); expect(api).toHaveBeenCalledOnce()
})

it('accepts only the matching one-use loopback callback and cancels an abandoned OAuth binding', async () => {
  const local = globalThis.fetch
  const api = vi.fn().mockResolvedValueOnce(remote({ access_token: 'a', refresh_token: 'b' }))
  vi.stubGlobal('fetch', api)
  const abort = new AbortController()
  const flow = await authorize({ provider: 'gmail', clientId: 'client', clientSecret: 'private-test' }, abort.signal)
  const params = new URL(flow.url).searchParams
  expect(params.get('code_challenge_method')).toBe('S256')
  expect(flow.url).not.toContain('private-test')
  const base = params.get('redirect_uri')!
  expect(new URL(base).hostname).toBe('127.0.0.1')
  try {
    expect((await local(`${base}?code=test&state=wrong`, { signal: signal() })).status).toBe(400)
    expect(api).not.toHaveBeenCalled()
    expect((await local(`${base}?code=test&state=${params.get('state')}`, { signal: signal() })).status).toBe(200)
    expect(await flow.result).toMatchObject({ access: 'a', refresh: 'b' })
    expect(api.mock.calls[0]![1].body.get('redirect_uri')).toBe(base)
    expect(api.mock.calls[0]![1].body.has('code_verifier')).toBe(true)
  } finally { abort.abort(); await Promise.allSettled([flow.result]) }
  const cancel = new AbortController()
  const pending = await authorize({ provider: 'outlook', clientId: 'client' }, cancel.signal)
  cancel.abort()
  await expect(pending.result).rejects.toThrow('auth')
  expect(api).toHaveBeenCalledOnce()
})
