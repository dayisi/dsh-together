import { mkdtempSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { RecallIndex } from '../src/pulse/recall-index.ts'
import { PulseRecall, pulseHistorySource, type PulseHistorySource } from '../src/pulse/recall.ts'
import { recall, type PulseEntry, type PulseThread, type RecallRequest } from '../src/pulse/protocol.ts'
import { openPulseStore } from '../src/pulse/store.ts'

const roots: string[] = []
const readers: PulseRecall[] = []
const projects = () => [{ id: 'a', path: '/A', name: 'A' }, { id: 'b', path: '/B', name: 'B' }]
const thread = (id: string, project = 'a', session?: string, worker = 'dsh'): PulseThread => ({
  id, title: `Thread ${id}`, project, session, status: 'done', revision: 1, updated: 1, messages: [], route: { worker },
})
const msg = (id: string, text: string, at = 100, thread = 'T', source = 'user'): PulseEntry => ({
  id, text, at, source, state: source === 'user' ? 'handled' : 'notice', thread,
})
const search = (options: Partial<RecallRequest> = {}): RecallRequest => ({ op: 'recall', action: 'search', ...options })
function setup(...threads: PulseThread[]) {
  const root = mkdtempSync(join(tmpdir(), 'pulse-recall-'))
  roots.push(root)
  const store = openPulseStore(root)
  store.commit(s => { s.threads.push(...threads) })
  const open = (source?: PulseHistorySource, list = projects) => {
    const reader = new PulseRecall(store, list, source)
    readers.push(reader)
    return reader
  }
  return { root, store, open }
}
afterEach(async () => {
  for (const reader of readers.splice(0)) await reader.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('keeps evicted messages through restart and FTS rebuild, including one scalar and literal punctuation', async () => {
  const { store, root, open } = setup(thread('T'))
  const reader = open()
  store.commit(s => {
    s.entries.push(msg('old', '静'.repeat(399) + '仿真 "SaMple" 🦉 a*b (hi) OR * ' + '静'.repeat(320)))
    for (let i = 0; i < 310; i++) s.entries.push(msg(`other${i}`, `unrelated ${i}`, i + 200))
  })
  expect(store.state.entries).toHaveLength(300)
  expect(store.state.entries.find(e => e.id === 'old')).toBeUndefined()
  await reader.dispose()
  const db = new RecallIndex(store.directory)
  try { db.rebuild() } finally { db.close() }
  if (process.platform !== 'win32') expect(statSync(join(store.directory, 'recall.v1.sqlite')).mode & 0o777).toBe(0o600)
  const restart = new PulseRecall(openPulseStore(root), projects)
  readers.push(restart)
  for (const query of ['仿真', '真', '"sample"', '🦉', 'a*b', '(hi) OR *']) {
    const { items } = await restart.query(search({ query }))
    expect(items, query).toHaveLength(1)
    expect(items[0]).toMatchObject({ ref: 'p:old', thread: 'T', project: 'a', title: 'Thread T', truncated: true })
    expect(items[0].excerpt.toLowerCase()).toContain(query.toLowerCase())
    expect(items[0].excerpt.length).toBeLessThanOrEqual(242)
  }
  expect((await restart.query(search({ query: 'NOT unseen*' }))).items).toEqual([])
})

it('paginates a fixed time/id cut and restricts role, workspace, thread and half-open times', async () => {
  const { store, open } = setup(thread('T'), thread('U', 'b'))
  const reader = open()
  store.commit(s => {
    for (let i = 0; i < 15; i++) s.entries.push(msg(`${i}`, 'test 测试', 500))
    s.entries.push(msg('early', 'test', 499), msg('late', 'test', 501), msg('U', 'test', 500, 'U'),
      msg('output', 'test', 500, 'T', 'worker'), msg('answer', 'test', 500, 'T', 'router'))
  })
  const filter = search({ query: 'TEST', from: 500, to: 501, role: 'user', thread: 'T', limit: 5 })
  let page = await reader.query(filter, 'a')
  const ids = page.items.map(item => item.ref)
  store.commit(s => s.entries.push(msg('new-backfill', 'test', 500)))
  await expect(reader.query({ ...filter, from: 499, cursor: page.nextCursor }, 'a')).rejects.toThrow('cursor')
  await expect(reader.query({ ...filter, cursor: 'bad' })).rejects.toThrow('cursor')
  await expect(reader.query(search({ project: 'b' }), 'a')).rejects.toThrow('workspace')
  await expect(reader.query(search({ from: 600, to: 600 }))).rejects.toThrow('from')
  while (page.nextCursor) {
    page = await reader.query({ ...filter, cursor: page.nextCursor }, 'a')
    ids.push(...page.items.map(item => item.ref))
  }
  expect(ids).toEqual(Array.from({ length: 15 }, (_, i) => `p:${14 - i}`))
  expect((await reader.query(search({ role: 'assistant' }))).items.map(r => r.source)).toEqual(['router', 'worker'])
  expect((await reader.query(search({ role: 'router' }))).items.map(r => r.source)).toEqual(['router'])
  expect((await reader.query(search({ thread: 'U' }), 'a')).items).toEqual([])
  expect(recall.safeParse(search({ limit: 11 })).success).toBe(false)
  expect(recall.safeParse(search({ query: 'a'.repeat(161) })).success).toBe(false)
})

it('relinks a multi-target message once, and shows at most two neighbors on each side in its selected thread', async () => {
  const { store, open } = setup(thread('T'), thread('U', 'b'))
  const reader = open()
  store.commit(s => {
    for (let i = 0; i < 7; i++) s.entries.push(msg(`m${i}`, `nearby-${i}`, 10 + i, 'U'))
    s.entries.push({ id: 'shared', at: 13, source: 'user', state: 'pending', text: 'needle' },
      msg('secret', 'secret', 13), msg('internal', 'secret', 13, 'U', 'worker_ask'), msg('tool', 'secret', 14, 'U', 'tool'))
  })
  store.commit(s => { const e = s.entries.find(r => r.id === 'shared')!; e.targets = ['T', 'U']; e.state = 'handled' })
  expect((await reader.query(search({ query: 'needle' }))).items).toHaveLength(1)
  const hit = (await reader.query(search({ query: 'needle' }), 'b')).items[0]
  expect(hit).toMatchObject({ ref: 'p:shared', project: 'b', thread: 'U' })
  const nearby = await reader.query(search({ action: 'context', ref: hit.ref, thread: 'U' }), 'b')
  expect(nearby.items.map(e => e.ref)).toEqual(['p:m2', 'p:m3', 'p:shared', 'p:m4', 'p:m5'])
  await expect(reader.query(search({ action: 'context', ref: 'p:secret' }), 'b')).rejects.toThrow('unavailable')
  expect((await reader.query(search({ query: 'secret' }), 'b')).items).toEqual([])
})

const user = (seq: number, text: string, rpcId?: string) => ({ type: 'user/message', seq, time: 200 + seq, surfaceOp: 'append',
  data: { content: [{ type: 'text', text }], source: { kind: 'user', rpcId } } })
const assistant = (seq: number, text: string) => ({ type: 'assistant/message', seq, time: 200 + seq, surfaceOp: 'append',
  data: { message: { content: [{ type: 'text', text }, { type: 'reasoning', text: 'private reasoning' }, { type: 'tool-call', arguments: 'private arguments' }] } } })
function fixture(events: object[]) {
  const release = vi.fn()
  const header = { id: 's', cwd: '/A' }
  let revision: string | undefined = 'r1'
  let notify: ((session: string) => void) | undefined
  const stat = vi.fn(async () => revision ? { header, revision } : undefined)
  const observe = vi.fn(async () => ({ header, events, inheritedEventCount: 1, [Symbol.dispose]: release }))
  const source: PulseHistorySource = { stat, observe: observe as PulseHistorySource['observe'],
    listen(listener) { notify = listener; return () => { notify = undefined } } }
  return { release, stat, observe, source, header, set: (r?: string) => { revision = r }, notify: (id = 's') => notify?.(id) }
}

it('indexes only verified Harness bindings; removes replaced rows, prompts and mirrors but keeps the full long reply', async () => {
  const { store, open } = setup(thread('T', 'a', 's'), thread('P', 'a', 'program-session', 'inventory'))
  const long = 'A'.repeat(6000) + 'full ending'
  const f = fixture([user(0, 'private inherited'), user(1, 'private replaced'), { ...user(2, 'visible correction'),
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, sourceEventSeqs: [1] },
    user(3, '[Pulse context] private dispatch'), user(4, 'private generated', 'rpc'), assistant(5, 'worker mirror'),
    assistant(6, long), assistant(7, 'direct response'), { type: 'tool/result', seq: 8, surfaceOp: 'append', data: 'private tool' }])
  store.commit(s => s.entries.push(msg('worker', 'worker mirror', 205, 'T', 'worker'), msg('long', long.slice(0, 6000), 206, 'T', 'worker')))
  const reader = open(f.source)
  reader.sent('T', 'rpc')
  expect((await reader.query(search())).coverage.pending).toBe(1)
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledOnce())
  const page = await reader.query(search({ limit: 10 }))
  expect(page.coverage).toEqual({ pending: 0, unavailable: 0, indexed: 1 })
  expect(page.items.map(e => e.ref)).toEqual(['s:s:7', 's:s:6', 'p:worker', 's:s:2'])
  expect((await reader.query(search({ query: 'ending' }))).items[0].excerpt).toContain('full ending')
  expect((await reader.query(search({ query: 'private' }))).items).toEqual([])
  expect(f.stat.mock.calls.every(args => args[0] === 's')).toBe(true)
  f.notify('ordinary-session')
  await reader.dispose()
  const restart = open(f.source)
  await vi.waitFor(async () => expect((await restart.query(search())).coverage.indexed).toBe(1))
  expect(f.observe).toHaveBeenCalledOnce()
  f.set(undefined)
  expect((await restart.query(search({ query: 'direct' }))).items).toEqual([])
  await vi.waitFor(async () => expect((await restart.query(search())).coverage.unavailable).toBe(1))
  expect((await restart.query(search())).items.map(e => e.ref)).toEqual(['p:long', 'p:worker'])
})

it('retains cited but unmodified messages in a replacement and excludes shadowed content', async () => {
  const { open } = setup(thread('T', 'a', 's'))
  const f = fixture([user(0, 'inherited'), user(1, 'related source'), user(2, 'superseded'), {
    ...user(3, 'correction'), surfaceOp: { op: 'replace', startSeq: 2, endSeq: 2 }, sourceEventSeqs: [1, 2],
  }])
  const reader = open(f.source)
  await vi.waitFor(() => expect(f.release).toHaveBeenCalledOnce())
  expect((await reader.query(search())).items.map(r => r.excerpt)).toEqual(['correction', 'related source'])
})

it('withholds stale text during changes and after project moves, rechecks reopened projects, and releases leases', async () => {
  const { open } = setup(thread('T', 'a', 's'))
  const events = [user(0, 'inherited'), user(1, 'first')]
  const f = fixture(events)
  let opened = false
  const reader = open(f.source, () => opened ? projects() : [])
  await vi.waitFor(async () => expect((await reader.query(search())).coverage.unavailable).toBe(1))
  opened = true
  await vi.waitFor(async () => expect((await reader.query(search())).items[0]?.excerpt).toBe('first'))
  events[1] = user(1, 'second')
  f.set('r2'); f.notify()
  expect((await reader.query(search())).items).toHaveLength(0)
  await vi.waitFor(async () => expect((await reader.query(search())).items[0]?.excerpt).toBe('second'))
  f.header.cwd = '/B'
  expect((await reader.query(search())).items).toEqual([])
  expect(f.release).toHaveBeenCalledTimes(2)
  await reader.dispose()
  await expect(reader.query(search())).rejects.toThrow()
})

it('closes read-only persistence handles when the official query service is not mounted', async () => {
  const close = vi.fn()
  const open = vi.fn(async () => ({ header: { id: 's', cwd: '/A' }, inheritedEventCount: 0, read: async () => ({ events: [user(0, 'direct')] }), close }))
  const source = pulseHistorySource({ get: (name: string) => name === 'sessionPersistence' ? { open } : undefined } as never)
  const signal = new AbortController().signal
  const observation = await source.observe('s', signal)
  expect(open).toHaveBeenCalledWith('s', 'read', { signal })
  expect(observation.events).toHaveLength(1)
  expect(close).toHaveBeenCalledOnce()
  observation[Symbol.dispose]()
})

it('keeps Pulse commits operational even if the private SQLite path is unavailable', async () => {
  const { store, open } = setup(thread('T'))
  mkdirSync(join(store.directory, 'recall.v1.sqlite'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const reader = open()
  store.commit(s => s.entries.push(msg('safe', 'stay available')))
  expect(store.state.entries.at(-1)?.text).toBe('stay available')
  await expect(reader.query(search())).rejects.toThrow('storage unavailable')
})
