import { describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { HarnessId } from '../src/contracts.ts'
import { createSlashDirectory, sectionSlashMenu } from '../src/client/SlashMenu.ts'
import { zh, type FederatedHarnessKey } from '../src/client/locales.ts'
import { nativeCommands } from '../src/session-commands.ts'
import type { CommandDiscovery } from '../src/session-commands.ts'

const t = (key: FederatedHarnessKey) => zh[key]
const menu = {
  open: true, hit: { trigger: '/', query: '' }, highlight: { source: 'command', index: 0 },
  groups: [
    { source: 'command', status: 'ready', items: [
      { name: 'claude-review', description: 'claude · Skill · Review', hint: '<file>' },
      { name: 'compact', label: '压缩', section: '命令' }, { name: 'hcompact', hint: '[mode]' },
      { name: 'claude-fix', description: 'claude · Fix', hint: '[args]' },
      { name: 'codex-compact', description: 'codex · Compact' },
      { name: 'claude-user-action', description: 'Another plugin' },
    ] },
    { source: 'skill', status: 'ready', items: [{ name: 'local-dsh' }] },
    { source: 'subagent', status: 'ready', items: [{ name: 'helper' }] },
  ],
} as const

describe('ordinary composer slash menu', () => {
  it('keeps DSH commands at the top, preserves host picks and third-party rows, and avoids duplicate Skills headings', () => {
    const result = sectionSlashMenu(menu, 'claude', t, 'ready', 'claude-review')
    expect(result.groups[0]?.items).toMatchInlineSnapshot(`
      [
        {
          "label": "压缩",
          "name": "compact",
          "section": "DSH",
        },
        {
          "description": "Another plugin",
          "name": "claude-user-action",
          "section": "DSH",
        },
        {
          "description": "选择当前会话的压缩方式",
          "hint": "[mode]",
          "name": "hcompact",
          "section": "Harness",
        },
        {
          "description": "claude · Fix",
          "hint": "[args]",
          "name": "claude-fix",
          "section": "Harness",
        },
        {
          "description": "claude · Skill · Review",
          "hint": "<file>",
          "name": "claude-review",
          "section": "Skills",
        },
      ]
    `)
    expect(result.highlight).toEqual({ source: 'command', index: 4 })
    expect(result.groups[1]).toEqual({
      source: 'skill',
      status: 'ready',
      showGroupTitle: false,
      items: [{ name: 'local-dsh' }],
    })
    expect(result.groups[2]).toBe(menu.groups[2])
    expect(sectionSlashMenu(result, 'claude', t)).toBe(result)
  })

  it('retains DSH skills on every harness and filters duplicate skills advertised by Claude, ACP, and Codex', () => {
    const dsh = sectionSlashMenu(menu, 'dsh', t)
    expect(dsh.groups[1]?.items).toEqual([{ name: 'local-dsh', section: 'Skills' }])
    expect(dsh.highlight).toEqual({ source: 'command', index: 0 })

    const codexMenu = {
      ...menu,
      groups: [
        menu.groups[0],
        menu.groups[1],
        {
          source: 'togetherSkills',
          status: 'ready' as const,
          showGroupTitle: false,
          items: [
            { name: 'local-dsh', description: 'Codex copy', section: 'Skills' },
            { name: 'codex-only', description: 'Only in Codex', section: 'Skills' },
          ],
        },
        menu.groups[2],
      ],
    }
    const codex = sectionSlashMenu(codexMenu, 'codex', t)
    expect(codex.groups[0]?.items.map(row => [row.name, row.section])).toEqual([
      ['compact', 'DSH'],
      ['claude-user-action', 'DSH'],
      ['hcompact', 'Harness'],
      ['codex-compact', 'Harness'],
    ])
    expect(codex.groups[1]?.items).toEqual([{ name: 'local-dsh', section: 'Skills' }])
    expect(codex.groups[2]?.items).toEqual([{ name: 'codex-only', description: 'Only in Codex' }])
    expect(sectionSlashMenu(codex, 'codex', t)).toBe(codex)

    const duplicateMenu = {
      ...menu,
      groups: [
        {
          source: 'command',
          status: 'ready' as const,
          items: [
            { name: 'compact', label: '压缩' },
            { name: 'claude-local-dsh', description: 'claude · Skill · Duplicate local skill' },
            { name: 'claude-fix', description: 'claude · Fix' },
            { name: 'antigravity-local-dsh', description: 'antigravity · Duplicate local skill' },
            { name: 'antigravity-goal', description: 'antigravity · Goal' },
          ],
        },
        { source: 'skill', status: 'ready' as const, items: [{ name: 'local-dsh' }] },
      ],
    }
    const claudeDup = sectionSlashMenu(duplicateMenu, 'claude', t)
    expect(claudeDup.groups[0]?.items.map(row => row.name)).toEqual(['compact', 'claude-fix'])
    expect(claudeDup.groups[1]?.items).toEqual([{ name: 'local-dsh', section: 'Skills' }])

    const acpDup = sectionSlashMenu(duplicateMenu, 'antigravity', t)
    expect(acpDup.groups[0]?.items.map(row => row.name)).toEqual(['compact', 'antigravity-goal'])
    expect(acpDup.groups[1]?.items).toEqual([{ name: 'local-dsh', section: 'Skills' }])

    const refs = { ...menu, hit: { trigger: '@', query: '' } }
    expect(sectionSlashMenu(refs, 'codex', t)).toBe(refs)
  })

  it('retains explicit skill classification on reload, excluding terminal commands and Claude built-ins', () => {
    const rows = nativeCommands([{ name: 'status', builtin: true }, 'fix', 'exit'], ['exit'], new Set(['status', 'fix', 'exit']))
    expect(nativeCommands(rows)).toEqual([{ name: 'status', description: '/status' }, { name: 'fix', kind: 'skill', description: '/fix' }])
  })

  function preview() {
    const session = { sessionId: SessionId('new') }
    const listeners = new Set<() => void>()
    const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
    let state: ReturnType<typeof sectionSlashMenu> = { ...menu, groups: [
      { source: 'command', status: 'ready', items: [{ name: 'file' }, { name: 'harness' }, { name: 'hcompact' }] },
      { source: 'togetherSkills', status: 'pending', items: [] },
    ] }
    const set = (next: typeof state) => { state = next; for (const fn of listeners) fn() }
    const controller = { menu: { getSnapshot: () => state, subscribe, set },
      refreshOpenMenu: vi.fn(), dismiss: () => set({ ...state, open: false }) }
    const discover = vi.fn(async (): Promise<CommandDiscovery | null> => ({ added: true, names: ['antigravity-usage'] }))
    const read = vi.fn(async () => {})
    const directory = createSlashDirectory(t, () => ({ controller, selected: () => 'antigravity', subscribe }), vi.fn(), discover, read)
    const run = (query: string, position = 'leading') => directory.source.candidates(session, {
      query, position, signal: new AbortController().signal,
    })
    return { directory, run, controller, discover, read, session, state: () => state }
  }

  it('restores the cached engine order without changing the highlighted row or DSH search ranking', async () => {
    const f = preview()
    const names = ['antigravity-goal', 'antigravity-compact', 'antigravity-a']
    f.discover.mockResolvedValueOnce({ added: false, names })
    const items = [...names].reverse().map(name => ({ name, description: `antigravity · ${name}` }))
    const pending = f.run('')
    f.controller.menu.set({ ...f.state(), groups: [{ source: 'command', status: 'ready', items }] })
    f.controller.menu.set({ ...f.state(), highlight: { source: 'command', index: 0 } })
    await pending
    expect(f.state().groups[0]?.items.map(row => row.name)).toEqual(names)
    expect(f.state().highlight).toEqual({ source: 'command', index: 2 })
    expect(f.read).not.toHaveBeenCalled()
    f.controller.menu.set({ ...f.state(), hit: { trigger: '/', query: 'a' }, groups: [{ source: 'command', status: 'ready', items }] })
    expect(f.state().groups[0]?.items.map(row => row.name)).toEqual(items.map(row => row.name))
    f.directory.dispose()
  })

  it('keeps an open fast-prefix search pending until the registered host catalog can be read', async () => {
    const f = preview()
    const catalog = Promise.withResolvers<void>()
    f.read.mockReturnValueOnce(catalog.promise)
    await f.run('', 'inline')
    expect(f.discover).not.toHaveBeenCalled()
    const first = f.run(''), second = f.run('antigravity-us')
    expect(f.discover).toHaveBeenCalledExactlyOnceWith(f.session.sessionId, 'antigravity')
    expect(f.state().groups[0]?.items[1]).toMatchObject({ name: 'harness', description: expect.stringContaining('正在读取指令') })
    await vi.waitFor(() => expect(f.read).toHaveBeenCalledExactlyOnceWith(f.session.sessionId))
    expect(f.controller.refreshOpenMenu).not.toHaveBeenCalled()
    catalog.resolve()
    expect(await Promise.all([first, second])).toEqual([[], []])
    expect(f.controller.refreshOpenMenu).toHaveBeenCalledOnce()
    const rows = [{ name: 'antigravity-usage', description: 'antigravity · Usage', hint: '[args]' }, ...f.state().groups[0]!.items]
    f.controller.menu.set({ ...f.state(), groups: [{ source: 'command', status: 'ready', items: rows }] })
    expect(f.state().groups[0]?.items.map(row => row.name)).toEqual(['file', 'harness', 'hcompact', 'antigravity-usage'])
    expect(f.state().groups[0]?.items[1]?.description).toBe(t('slash.select'))
    expect(f.directory.source.onPick({ session: f.session, candidate: rows[0]! })).toBeUndefined()
    f.directory.dispose()
  })

  it('ignores a late preview after dismissal or a change of account', async () => {
    const f = preview()
    const pending = Promise.withResolvers<CommandDiscovery | null>()
    f.discover.mockReturnValueOnce(pending.promise)
    const result = f.run('us')
    f.directory.invalidate('antigravity')
    pending.resolve({ added: true, names: ['antigravity-usage'] })
    expect(await result).toEqual([])
    expect(f.read).not.toHaveBeenCalled()
    expect(f.controller.refreshOpenMenu).not.toHaveBeenCalled()
    f.directory.dispose()
  })

  it.each([true, false])('keeps ordinary commands usable without an advertised directory (failure: %s)', async failed => {
    const f = preview()
    if (failed) f.discover.mockRejectedValueOnce(new Error('offline'))
    else f.discover.mockResolvedValueOnce(null)
    expect(await f.run('')).toEqual([])
    expect(f.state().groups[0]?.items.map(row => row.name)).toEqual(['file', 'harness', 'hcompact'])
    expect(f.state().groups[0]?.items[1]?.description).toContain(t(failed ? 'slash.failed' : 'slash.empty'))
    expect(f.read).not.toHaveBeenCalled()
    f.directory.dispose()
  })

  it('queries once per open menu, ignores stale results, and inserts a draft rather than starting a turn', async () => {
    let harness: HarnessId = 'codex'
    const session = { sessionId: SessionId('a') }
    const listeners = new Set<() => void>()
    function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } }
    let state: ReturnType<typeof sectionSlashMenu> = { ...menu, groups: [] }
    const controller = {
      menu: { subscribe, getSnapshot: () => state, set: (next: typeof state) => { state = next } },
      hover: vi.fn(), refreshOpenMenu: vi.fn(),
      dismiss: () => { state = { ...state, open: false }; for (const fn of listeners) fn() },
    }
    const first = Promise.withResolvers<{ name: string; description: string }[]>()
    const load = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue([
      { name: 'local-dsh', description: 'Duplicate in Codex' },
      { name: 'review', description: 'Code review' },
    ])
    const directory = createSlashDirectory(t, () => ({ controller, selected: () => harness, subscribe }), load, vi.fn(), vi.fn())
    const { source } = directory
    const run = (query: string) => source.candidates(session, { query, signal: new AbortController().signal, position: 'leading' })
    const a = run('r'), b = run('re')
    expect(load).toHaveBeenCalledOnce()
    harness = 'dsh'
    for (const fn of listeners) fn()
    first.resolve([{ name: 'retired', description: 'Other account' }])
    expect(await Promise.all([a, b])).toEqual([[], []])
    expect(source.onPick({ session, candidate: { name: 'retired' } })).toBeUndefined()
    harness = 'codex'
    state = { ...menu, open: true, groups: [{ source: 'skill', status: 'ready', items: [{ name: 'local-dsh' }] }] }
    const rows = await run('rvw')
    expect(rows).toEqual([{ name: 'review', description: 'Code review', section: 'Skills' }])
    expect(await run('')).toEqual([{ name: 'review', description: 'Code review', section: 'Skills' }])
    expect(source.onPick({ session, candidate: rows[0]! })).toEqual({ text: '$review ' })
    directory.changed()
    directory.changed()
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(controller.refreshOpenMenu).toHaveBeenCalledOnce()
    directory.invalidate('claude')
    expect(state.open).toBe(true)
    directory.invalidate('codex')
    expect(state.open).toBe(false)
    expect(listeners.size).toBe(0)
    expect(source.onPick({ session, candidate: rows[0]! })).toBeUndefined()
    expect(load).toHaveBeenCalledTimes(2)
    directory.dispose()
  })
})
