// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Simulate } from 'react-dom/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPulseWorkspace, OrbitMark, PulsePanel, type PulseWorkspace } from '../src/client/PulsePanel.tsx'
import css from '../src/client/PulsePanel.module.css'
import { formatRelative, pickFocus, summarizeOutput } from '../src/client/PulseFocus.tsx'
import { createPulseGenuiBridge, normalizeFenceTextForGenui } from '../src/client/pulse-genui.tsx'
import { zh } from '../src/client/locales.ts'
import { routeKey } from '../src/pulse/route-policy.ts'
import { PULSE_ROUTER_BUILD, type PulseCommand, type PulseView } from '../src/pulse/protocol.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => {
  const { createElement: h } = await import('react')
  const icon = () => h('span', { 'aria-hidden': true })
  return {
    Switch: ({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) =>
      h('button', { role: 'switch', 'aria-label': label, disabled, onClick: () => onChange(!checked) }),
    Tooltip: ({ children }: { children: ReactNode }) => children,
    MarkdownText: ({ text }: { text: string }) => h('div', { 'data-markdown': true }, text),
    IconAlarmClockOutlineRegular: icon,
    IconBranchOutlineRegular: icon,
    IconCheckOutlineRegular: icon,
    IconChevronDownOutlineRegular: icon,
    IconChevronLeftOutlineRegular: icon,
    IconChevronRightOutlineRegular: icon,
    IconCloseOutlineRegular: icon,
    IconCopyOutlineRegular: icon,
    IconDeliverDocRegular: icon,
    IconEditOutlineRegular: icon,
    IconFolderOpenRegular: icon,
    IconListPenOutlineRegular: icon,
    IconLoadingOutlineRegular: icon,
    IconPauseOutlineRegular: icon,
    IconPlayOutlineRegular: icon,
    IconPinFillRegular: icon,
    IconRefreshOutlineRegular: icon,
    IconPinOutlineRegular: icon,
    IconRightUpOutlineRegular: icon,
    IconSearchOutlineRegular: icon,
    IconSendOutlineRegular: icon,
    IconSparkleRegular: icon,
    IconStopFillRegular: icon,
    IconThinkOutlineRegular: icon,
    IconTrashOutlineRegular: icon,
  }
})

const t = (key: keyof typeof zh) => zh[key]
const open = vi.fn()
let container: HTMLElement
let root: Root
let workspace: PulseWorkspace
let view: PulseView
let commands: PulseCommand[]
let failSend: boolean
let genuiBridge: ReturnType<typeof createPulseGenuiBridge> | undefined
const render = async () => { await act(async () => { root.render(createElement(PulsePanel, { t, workspace, open, genui: genuiBridge })) }) }
const click = async (name: string) => {
  const button = [...container.querySelectorAll('button')].find(b => {
    const label = b.getAttribute('aria-label')
    const text = b.textContent?.trim()
    return label === name || text === name
  })
  expect(button, name).toBeDefined()
  await act(async () => { button!.click() })
}
const input = () => container.querySelector('textarea')!
const change = async (selector: string, value: string) => {
  const field = container.querySelector<HTMLInputElement>(selector)!
  await act(async () => { field.value = value; Simulate.change(field) })
}

beforeEach(async () => {
  const now = Date.now()
  view = {
    version: 1, revision: 1, sources: [], rules: [], notes: [], busy: false, step: 0,
    routerRuntime: { build: PULSE_ROUTER_BUILD, timeoutMs: 180000 },
    projects: [{ id: 'p', name: 'one', path: '/one' }, { id: 'q', name: 'two', path: '/two' }],
    threads: [
      { id: 'a', project: 'p', route: { worker: 'test' }, status: 'done', title: '整理记录', revision: 1, updated: now - 60_000 },
      { id: 'b', project: 'q', route: { worker: 'test' }, status: 'running', title: '分析依赖', revision: 1, updated: now - 10_000, session: 'session-b' },
    ],
    entries: [
      { id: '1', project: 'q', source: 'user', state: 'handled', text: '检查依赖', targets: ['b'], at: now - 30_000 },
      { id: '2', project: 'q', source: 'worker', state: 'notice', text: '**模块** 检查了 `src/app.ts`', thread: 'b', at: now - 5_000 },
      { id: '3', project: 'q', source: 'user', state: 'handled', text: '另一个任务', at: now - 2_000 },
    ],
  }
  workspace = createPulseWorkspace()
  commands = []
  failSend = false
  genuiBridge = undefined
  open.mockClear()
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const command: PulseCommand = JSON.parse(String(init.body))
    if (command.op !== 'view') commands.push(command)
    if (command.op === 'send' && failSend) return new Response(null, { status: 503 })
    return Response.json(view)
  }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await render()
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([16, 18])('uses the host button ink and size for a %ipx Orbit navigation glyph', async size => {
  await act(async () => { root.render(createElement(OrbitMark, { size })) })
  const mark = container.querySelector('svg')!
  expect(mark.getAttribute('width')).toBe(String(size))
  expect(mark.getAttribute('height')).toBe(String(size))
  expect(mark.getAttribute('aria-hidden')).toBe('true')
  expect(mark.getAttribute('fill')).toBe('currentColor')
  expect(mark.querySelector('path')?.getAttribute('stroke')).toBe('currentColor')
  expect(mark.querySelectorAll('circle')).toHaveLength(2)
  expect(mark.querySelector('[color], [style], [fill]:not([fill="none"]):not([fill="currentColor"])')).toBeNull()
})

it('keeps activity opt-in, shows blockers, updates capacity and preserves the inbox draft across task discussions', async () => {
  view.tasks = [
    { id: '1', project: 'q', updated: 1, status: 'running', links: [{ thread: 'b', state: 'running' }] },
    { id: '3', project: 'q', updated: 2, status: 'blocked', reason: '请确认导出格式', links: [] },
  ]
  view.capacity = { used: 1, limit: 4, auto: 4 }
  await act(async () => { root.render(null) })
  await render()
  const activity = () => container.querySelector('aside')
  expect(activity()).toBeNull()
  await change('textarea', '另一个工作区的草稿')
  await click(zh['pulse.showFocus'])
  const row = activity()!.querySelector('[data-task-id="3"]')!
  expect(row.textContent).toContain(zh['pulse.task.blocked'])
  expect(row.textContent).toContain('请确认导出格式')
  expect(activity()!.querySelector('[data-task-id="1"]')!.textContent).toContain('分析依赖')
  expect(activity()!.querySelector('select')!.textContent).toContain('自动 (4)')
  await change('aside select', '2')
  expect(commands.at(-1)).toEqual({ op: 'configure', workers: 2 })
  const switcher = activity()!.querySelectorAll<HTMLButtonElement>(`.${css.activitySwitch} button`)
  await act(async () => { switcher[1]!.click() })
  expect(activity()!.querySelector('select')).toBeNull()
  await act(async () => { switcher[0]!.click() })
  expect(activity()!.querySelector('select')).not.toBeNull()
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
  expect(activity()).toBeNull()
  await click(zh['pulse.showFocus'])
  await click('继续讨论 · 另一个任务')
  expect(activity()).toBeNull()
  expect(input().value).toBe('')
  await change('textarea', '请导出 SVG')
  await click(zh['pulse.task.unquote'])
  expect(input().value).toBe('另一个工作区的草稿')
  await click(zh['pulse.showFocus'])
  await click('继续讨论 · 另一个任务')
  expect(input().value).toBe('请导出 SVG')
  await click(zh['pulse.send'])
  expect(commands.at(-1)).toMatchObject({ op: 'send', task: '3', text: '请导出 SVG' })
  expect(commands.at(-1)).not.toHaveProperty('thread')
  expect(input().value).toBe('另一个工作区的草稿')
})

it('separates queued, running and returned threads from the task acceptance state', async () => {
  view.threads.push({ ...view.threads[0]!, id: 'c', status: 'queued', title: '等待导出' })
  view.entries[2]!.targets = ['a', 'c']
  view.tasks = [{ id: '1', project: 'q', updated: 1, status: 'review', links: [{ thread: 'b', state: 'returned' }] }]
  await act(async () => { root.render(null) })
  await render()
  expect(container.querySelector(`.${css.liveChip}`)?.textContent).toBe('运行中 1 · 排队中 1')
  const queued = container.querySelector('[data-thread-id="c"]')!
  expect(queued.textContent).toContain(zh['pulse.queued'])
  expect(queued.querySelector(`.${css.liveWorkerBody}`)).toBeNull()
  expect(container.textContent).toContain(zh['pulse.done'])
  expect(container.textContent).toContain(zh['pulse.task.review'])
  expect(container.textContent).not.toContain(zh['pulse.task.completed'])
})

it('offers a scoped recheck without silently resending stopped work', async () => {
  view.entries[2]!.task = '1'
  view.tasks = [
    { id: '1', project: 'q', updated: 1, status: 'blocked', reason: 'Stopped by user', links: [{ thread: 'b', state: 'running' }] },
    { id: '3', project: 'q', updated: 2, status: 'completed', reason: '已核查', links: [] },
  ]
  await act(async () => { root.render(null) })
  await render()
  await click(zh['pulse.showFocus'])
  expect(container.querySelector('aside')!.textContent).not.toContain(zh['pulse.task.recheck'])
  await click(zh['pulse.hideFocus'])
  view.threads[1]!.status = 'stopped'
  await act(async () => { root.render(null) })
  await render()
  await click(zh['pulse.showFocus'])
  const row = container.querySelector('[data-task-id="1"]')!
  expect(row.textContent).toContain(zh['pulse.task.stopReason'])
  expect(row.textContent).not.toContain(zh['pulse.retry'])
  expect(commands).toEqual([])
  await click('用追问结果复验 · 另一个任务')
  expect(commands).toEqual([{ op: 'recheck', id: '1', supplement: '3' }])
})

// JSDOM has no layout. Give each entry 100px and the pagination button 40px.
async function openHistory() {
  await act(async () => { root.render(null) })
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key),
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  let stream: EventTarget
  vi.stubGlobal('EventSource', class extends EventTarget {
    constructor() { super(); stream = this }
    close() {}
  })
  const resizes = new Set<() => void>()
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly resize: () => void) {}
    observe() { resizes.add(this.resize) }
    disconnect() { resizes.delete(this.resize) }
  })
  const list = () => container.querySelector<HTMLElement>(`.${css.scroller}`)!
  const rows = (el: Element) => [...el.querySelectorAll('[data-entry-id]')]
  let extraAbove = 0
  const start = (el: Element) => extraAbove + (el.querySelector(`.${css.loadEarlierBtn}`) ? 40 : 0)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains(css.scroller) ? 250 : 0
  })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains(css.scroller) ? start(this) + rows(this).length * 100 : 0
  })
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (!this.hasAttribute('data-entry-id')) return new DOMRect()
    return new DOMRect(0, start(list()) + rows(list()).indexOf(this) * 100 - list().scrollTop, 300, 100)
  })
  view.entries = [
    ...Array.from({ length: 87 }, (_, i) => ({
      id: `old-${i}`, text: `private text ${i}`, at: i + 1, source: 'user', state: 'handled' as const,
      ...(i % 3 === 0 ? { targets: ['b'] } : {}),
    })),
    ...view.entries,
  ]
  workspace = createPulseWorkspace()
  await render()
  return {
    list, storage,
    floor: () => list().scrollHeight - list().clientHeight,
    offset: (id: string) => list().querySelector(`[data-entry-id="${id}"]`)!.getBoundingClientRect().top,
    scroll: (top: number) => act(async () => {
      list().scrollTop = top
      list().dispatchEvent(new Event('scroll'))
    }),
    grow: (height: number) => act(async () => {
      extraAbove += height
      for (const resize of resizes) resize()
    }),
    push: (entries: PulseView['entries']) => act(async () => {
      view = { ...view, entries, revision: view.revision + 1 }
      stream.dispatchEvent(new MessageEvent('view', { data: JSON.stringify(view) }))
    }),
    reload: async () => {
      await act(async () => { root.render(null) })
      workspace = createPulseWorkspace()
      await render()
    },
  }
}

it('follows the latest message until the reader moves, including delayed layout changes', async () => {
  const h = await openHistory()
  expect(h.list().scrollTop).toBe(h.floor())
  await h.grow(95)
  expect(h.list().scrollTop).toBe(h.floor())
  await h.scroll(160)
  expect(h.offset('old-30')).toBe(-25)
  await h.push([...view.entries, { id: 'new', source: 'router', text: '新消息', state: 'notice', at: Date.now() }])
  expect(h.offset('old-30')).toBe(-25)
  await h.grow(120)
  expect(h.offset('old-30')).toBe(-25)
  await click(zh['pulse.notes'])
  await click(zh['pulse.chat'])
  expect(h.offset('old-30')).toBe(-25)
  await h.scroll(h.floor())
  await h.reload()
  expect(h.list().scrollTop).toBe(h.floor())
  expect(h.storage.size).toBe(0)
})

it('keeps the same message through prepend, window reload and thread changes; the down arrow clears only this position', async () => {
  const h = await openHistory()
  await h.scroll(0)
  expect(h.offset('old-30')).toBe(40)
  await act(async () => { h.list().querySelector<HTMLButtonElement>(`.${css.loadEarlierBtn}`)!.click() })
  expect(h.offset('old-30')).toBe(40)
  await h.scroll(550)
  await click('追问')
  expect(h.list().scrollTop).toBe(h.floor())
  await h.scroll(225)
  await click(zh['pulse.unpin'])
  expect(h.offset('old-5')).toBe(-50)
  await h.reload()
  expect(h.offset('old-5')).toBe(-50)
  expect([...h.storage.values()].join()).not.toContain('private text')
  await click(zh['pulse.scrollBottom'])
  expect(h.list().scrollTop).toBe(h.floor())
  await h.reload()
  expect(h.list().scrollTop).toBe(h.floor())
  await click('追问')
  expect(h.list().scrollTop).toBe(225)
})

it('does not jump on send and follows latest again when the rolling ledger drops the bookmark', async () => {
  const h = await openHistory()
  await h.scroll(85)
  view = { ...view, revision: 2, entries: [...view.entries, { ...view.entries[0]!, id: 'sent' }] }
  await change('textarea', '新问题')
  await click(zh['pulse.send'])
  expect(h.offset('old-30')).toBe(-45)
  await h.push(view.entries.slice(31))
  expect(h.list().scrollTop).toBe(h.floor())
  expect(h.list().querySelector('[data-entry-id="sent"]')).not.toBeNull()
  await h.reload()
  expect(h.list().scrollTop).toBe(h.floor())
})

it('warns about a stale host before sending and replaces legacy timeout text without resending', async () => {
  expect(container.querySelector('[role=alert]')).toBeNull()
  delete view.routerRuntime
  await act(async () => { root.render(null) })
  await render()
  expect(container.querySelector('[role=alert]')?.textContent).toBe(zh['pulse.restartHost'])
  await click('忽略')
  expect(container.querySelector('[role=alert]')).toBeNull()
  view.routerRuntime = { build: 'previous', timeoutMs: 60000 }
  view.error = 'The operation was aborted due to timeout'
  await act(async () => { root.render(null) })
  await render()
  expect(container.querySelector('[role=alert]')?.textContent).toBe(zh['pulse.restartAfterTimeout'])
  expect(commands).toEqual([])
})

it('shows the running router deadline and failing stage separately from upstream timeouts', async () => {
  view.error = 'timeout'
  view.routerTimeout = { kind: 'deadline', phase: 'model', step: 5, elapsedMs: 180003 }
  await act(async () => { root.render(null) })
  await render()
  expect(container.querySelector('[role=alert]')?.textContent).toContain('180 秒上限，停在第 5 轮模型响应')
  view.routerTimeout = { kind: 'upstream', phase: 'tool', step: 2, elapsedMs: 12000 }
  await act(async () => { root.render(null) })
  await render()
  expect(container.querySelector('[role=alert]')?.textContent).toContain('第 2 轮工具执行超时')
  expect(container.textContent).not.toContain('180 秒上限')
})

it('omits workspace picker from router composer, isolates drafts and restores inbox after a worker visit', async () => {
  expect(container.querySelector('select')).toBeNull()
  expect(input().disabled).toBe(false)
  await change('textarea', '总入口草稿')
  await click('追问')
  expect(container.textContent).toContain('检查依赖')
  expect(container.textContent).not.toContain('另一个任务')
  expect(container.querySelector('[data-markdown]')?.textContent).toBe('**模块** 检查了 `src/app.ts`')
  expect(input().value).toBe('')
  await change('textarea', '线程草稿')
  await click('打开会话')
  expect(open).toHaveBeenCalledWith('session-b')
  await act(async () => { root.render(null) })
  await render()
  expect(input().value).toBe('总入口草稿')
  await click('追问')
  expect(input().value).toBe('线程草稿')
  await click(zh['pulse.unpin'])
  expect(input().value).toBe('总入口草稿')
})

it('searches across all workspaces and sends follow-ups scoped to the selected thread', async () => {
  await click('线程')
  const rows = () => [...container.querySelectorAll('article strong')].map(n => n.textContent)
  expect(rows()).toEqual(['分析依赖', '整理记录'])
  await change('[type=search]', 'two')
  expect(rows()).toEqual(['分析依赖'])
  await click('停止')
  await click('追问')
  await change('textarea', '不要改文件')
  await act(async () => { Simulate.keyDown(input(), { key: 'Enter', shiftKey: true }) })
  expect(commands).toEqual([{ op: 'stop', id: 'b' }])
  await click('发送')
  expect(commands[1]).toMatchObject({ op: 'send', project: 'q', thread: 'b', text: '不要改文件' })
  expect(input().value).toBe('')
})

it('sends top-level router messages without a workspace and reuses the submission id only for retry', async () => {
  await change('textarea', '检查测试')
  failSend = true
  await click('发送')
  expect(input().value).toBe('检查测试')
  expect(container.querySelector('[role=alert]')?.textContent).toContain(zh['pulse.error'])
  failSend = false
  await click('发送')
  expect(commands[1]).toEqual(commands[0])
  expect(commands[0]).not.toHaveProperty('project')
  expect(commands[0]).not.toHaveProperty('thread')
  await change('textarea', '检查测试')
  await click('发送')
  expect(commands[2]).not.toEqual(commands[1])
  expect(commands[2]).not.toHaveProperty('project')
  expect(commands[2]).not.toHaveProperty('thread')
})

it('populates example prompts on an empty inbox without requiring workspace selection', async () => {
  view = { ...view, entries: [], threads: [] }
  await act(async () => { root.render(null) })
  await render()
  expect(container.querySelector('select')).toBeNull()
  await click('并行任务')
  expect(input().value).toBe(zh['pulse.sample'])
  expect(commands).toEqual([])
})

it('focus card ranks live/alert threads, sorts triggers by due time, strips markdown and extracts artifacts', async () => {
  const now = Date.now()
  const picked = pickFocus({
    ...view,
    threads: [
      { id: 'done-old', project: 'p', route: { worker: 'test' }, status: 'done', title: '很久之前', revision: 1, updated: now - 10 * 3_600_000 },
      { id: 'fail-1', project: 'p', route: { worker: 'test' }, status: 'failed', title: '失败任务', revision: 1, updated: now - 1000 },
      { id: 'q-1', project: 'q', route: { worker: 'test' }, status: 'queued', title: '排队任务', revision: 1, updated: now - 500 },
      { id: 'r-1', project: 'p', route: { worker: 'test' }, status: 'running', title: '运行任务', revision: 1, updated: now - 2000 },
    ],
    rules: [
      { id: 'late', project: 'p', source: 'timer', instruction: '稍后', enabled: true, due: now + 9e6 },
      { id: 'soon', project: 'p', source: 'timer', instruction: '很快', enabled: true, due: now + 1e3 },
      { id: 'off', project: 'p', source: 'timer', instruction: '关闭', enabled: false, due: now },
    ],
  }, now)
  expect(picked.threads.map(th => th.id)).toEqual(['r-1', 'q-1', 'fail-1'])
  expect(picked.liveCount).toBe(2)
  expect(picked.alertCount).toBe(1)
  expect(picked.triggers.map(r => r.id)).toEqual(['soon', 'late'])
  expect(picked.outputs[0]?.headline).toBe('模块 检查了 src/app.ts')
  expect(picked.outputs[0]?.artifacts).toEqual(['src/app.ts'])
  expect(summarizeOutput('## 标题\n- 修改了 `a/b.ts` 和 `c.json`').artifacts).toEqual(['a/b.ts', 'c.json'])
  expect(formatRelative(now + 10 * 60_000, now, t)).toBe('10 分钟后')
  expect(formatRelative(now - 5 * 60_000, now, t)).toBe('5 分钟前')
})

it('renders model/effort picker, dispatches configure commands, and shows live router & worker streaming process', async () => {
  const now = Date.now()
  view = {
    ...view,
    busy: true,
    activeRouter: { provider: 'deepseek', model: 'deepseek-reasoner', name: 'DeepSeek R1', effort: 'low' },
    models: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        models: [{
          id: 'deepseek-reasoner',
          name: 'DeepSeek R1',
          defaultEffort: 'medium',
          efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        }],
      },
      {
        id: 'anthropic',
        name: 'Anthropic',
        models: [{
          id: 'claude-4',
          name: 'Claude 4',
          defaultEffort: 'high',
          efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }],
        }],
      },
    ],
    entries: [
      ...view.entries,
      { id: 'ask-1', project: 'q', source: 'worker_ask', state: 'queued', text: '内部询问不应展示', thread: 'b', at: now - 1000 },
    ],
    live: {
      router: {
        startedAt: now - 2000,
        phase: 'replying',
        reasoning: '先判断任务是否需要工作区，再组织回答。',
        replyPreview: '这是流式回复预览',
        steps: [{ id: 's1', kind: 'find', label: '搜索上下文', state: 'done', at: now - 1500 }],
      },
      threads: {
        b: {
          thread: 'b',
          startedAt: now - 3000,
          phase: 'writing',
          reasoning: '检查 src/app.ts 依赖图',
          text: '正在输出流式分析结果...',
          steps: [{ id: 't1', kind: 'tool', label: 'read_file', detail: 'src/app.ts', state: 'done', at: now - 2500 }],
        },
      },
    },
  }
  await act(async () => { root.render(null) })
  await render()

  // Internal worker_ask entries are hidden from chat stream, while live router & worker streams show up
  expect(container.textContent).not.toContain('内部询问不应展示')
  expect(container.textContent).toContain('这是流式回复预览')
  expect(container.textContent).toContain('正在输出流式分析结果...')

  // Expanding live ProcessDisclosure rows reveals their step timelines
  const disclosures = [...container.querySelectorAll('button[aria-expanded="false"]')].filter(b => !b.hasAttribute('aria-haspopup')) as HTMLButtonElement[]
  expect(disclosures.length).toBeGreaterThanOrEqual(2)
  for (const toggle of disclosures) await act(async () => { toggle.click() })
  expect(container.textContent).toContain('搜索上下文')
  expect(container.textContent).toContain('read_file')

  await click(zh['pulse.model'])
  const menu = document.body.querySelector('[role=dialog][data-picker-layout]')!
  const slider = menu.querySelector<HTMLInputElement>('input[type=range]')!
  expect(slider.getAttribute('aria-valuetext')).toBe('Low')
  await act(async () => { slider.value = '1'; Simulate.change(slider) })
  await act(async () => { Simulate.keyUp(slider, { key: 'End' }) })
  expect(commands[0]).toEqual({ op: 'configure', harness: 'dsh', provider: 'deepseek', model: 'deepseek-reasoner', effort: 'high' })
  const other = [...menu.querySelectorAll('button')].find(el => el.textContent?.includes('Claude 4'))!
  await act(async () => { other.click() })
  expect(commands[1]).toEqual({ op: 'configure', harness: 'dsh', provider: 'anthropic', model: 'claude-4', effort: 'high' })
  expect(document.body.querySelector('[data-picker-layout]')).toBeNull()
})

it('renders strategy mode selector, @ autocomplete menu, inline anchored live worker cards, pagination, and Intelligent UI bridge', async () => {
  const now = Date.now()
  const mountedSurfaces: Array<{ source: string; text: string; threadId: string }> = []
  genuiBridge = createPulseGenuiBridge()
  genuiBridge.service.registerSidechatSurfaceAdapter({
    id: 'test-genui',
    mount(surface) {
      mountedSurfaces.push({ source: surface.source, text: surface.text, threadId: surface.threadId })
      return () => {}
    },
  })

  const olderEntries = Array.from({ length: 65 }, (_, idx) => ({
    id: `old-${idx}`,
    project: 'q',
    source: 'user' as const,
    state: 'handled' as const,
    text: `历史消息 ${idx}`,
    at: now - (100 - idx) * 1000,
  }))

  view = {
    ...view,
    strategy: 'balanced',
    workers: [
      {
        id: 'codex',
        label: 'codex',
        models: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', native: true }],
        activeThreads: 0,
        monthlyDispatches: 2,
        quotaUsedPercent: 18,
        quotaWindow: '7d',
      },
      {
        id: 'dsh',
        label: 'dsh',
        models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', native: true }],
        activeThreads: 1,
        monthlyDispatches: 5,
      },
    ],
    entries: [
      ...olderEntries,
      { id: 'u-start', project: 'q', source: 'user', state: 'handled', text: '启动分析任务', targets: ['b'], at: now - 30_000 },
      { id: 'r-start', project: 'q', source: 'router', state: 'notice', text: '已委派分析任务。\n\n```\n<svg viewBox="0 0 100 40"><rect width="100" height="40"/></svg>\n```', targets: ['b'], at: now - 29_000 },
      { id: 'u-later', project: 'q', source: 'user', state: 'handled', text: '后续聊点别的', at: now - 5_000 },
    ],
    live: {
      threads: {
        b: {
          thread: 'b',
          startedAt: now - 28_000,
          phase: 'writing',
          reasoning: '',
          text: '内联锚定线程的实时输出',
          steps: [],
        },
      },
    },
  }
  await act(async () => { root.render(null) })
  await render()

  // 1. Strategy selector dispatches configure { mode }
  await click(zh['pulse.strategy.smart'])
  expect(commands[0]).toEqual({ op: 'configure', mode: 'smart' })
  await click(zh['pulse.strategy.efficient'])
  expect(commands[1]).toEqual({ op: 'configure', mode: 'efficient' })

  // 2. Active thread card is anchored inline inside its creation router entry, NOT stacked after later messages
  const anchorArticle = container.querySelector('[data-entry-id="r-start"]')
  expect(anchorArticle?.querySelector('[data-anchored="true"][data-thread-id="b"]')).not.toBeNull()
  expect(container.querySelector('[data-entry-id="u-later"] [data-anchored="true"]')).toBeNull()

  // 3. Pagination hides older entries until clicked
  expect(container.textContent).not.toContain('历史消息 0')
  const loadBtn = [...container.querySelectorAll('button')].find(b => b.textContent?.includes('加载更早'))
  expect(loadBtn).toBeDefined()
  await act(async () => { loadBtn!.click() })
  expect(container.textContent).toContain('历史消息 0')

  // 4. Intelligent UI surface adapter mounted with untagged <svg> promoted to ```svg
  expect(mountedSurfaces.some(s => s.source === 'dsh-together/pulse' && s.text.includes('```svg\n<svg'))).toBe(true)
  expect(normalizeFenceTextForGenui('```\n<svg><g/></svg>\n```')).toBe('```svg\n<svg><g/></svg>\n```')

  // 5. Typing @ opens autocomplete popover and Enter inserts the selected harness/model combo
  const ta = input()
  await act(async () => {
    ta.value = '帮我用 @codex/'
    ta.selectionStart = ta.value.length
    ta.selectionEnd = ta.value.length
    Simulate.change(ta)
  })
  expect(container.querySelector('[role="listbox"]')).not.toBeNull()
  await act(async () => { Simulate.keyDown(ta, { key: 'Enter' }) })
  expect(ta.value).toBe('帮我用 @codex/gpt-6.3-astra ')
})

it('lets the user switch the Pulse Router to an external Harness + model + reasoning effort', async () => {
  let stream: EventTarget
  vi.stubGlobal('EventSource', class extends EventTarget { constructor() { super(); stream = this } close() {} })
  view = {
    ...view,
    activeRouter: { harness: 'dsh', provider: 'deepseek-official', model: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
    models: [
      {
        id: 'deepseek-official',
        name: 'DeepSeek Official',
        models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' }],
      },
    ],
    workers: [
      {
        id: 'dsh',
        label: 'dsh',
        models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', native: true }],
        activeThreads: 0,
        monthlyDispatches: 1,
      },
      {
        id: 'codex',
        label: 'codex',
        models: [
          {
            id: 'gpt-5.6-luna',
            name: 'GPT-5.6 Luna',
            native: true,
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
            ],
            defaultEffort: 'medium',
          },
        ],
        activeThreads: 0,
        monthlyDispatches: 0,
      },
    ],
  }
  await act(async () => { root.render(null) })
  await render()

  // Open Router Harness & model picker
  const trigger = [...container.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === zh['pulse.model'])
  expect(trigger).toBeDefined()
  await act(async () => { trigger!.click() })

  // Switch tab to Codex harness
  const codexTab = [...document.body.querySelectorAll('[role="tab"]')].find(b => b.getAttribute('aria-label')?.includes('Codex')) as HTMLButtonElement | undefined
  expect(codexTab).toBeDefined()
  await act(async () => { codexTab!.click() })

  // An incoming update should neither close the menu nor reset its tab to DSH.
  view.revision++
  await act(async () => { stream.dispatchEvent(new MessageEvent('view', { data: JSON.stringify(view) })) })
  expect(codexTab!.getAttribute('aria-selected')).toBe('true')
  expect(document.body.querySelector('[data-picker-layout]')?.textContent).toContain(zh['pulse.modelAuto'])

  // Select GPT-5.6 Luna on Codex
  const codexModel = [...document.body.querySelectorAll('[data-picker-layout] button')].find(b => b.textContent?.includes('GPT-5.6 Luna')) as HTMLButtonElement | undefined
  expect(codexModel).toBeDefined()
  await act(async () => { codexModel!.click() })
  expect(commands[0]).toEqual({
    op: 'configure',
    harness: 'codex',
    provider: '',
    model: 'gpt-5.6-luna',
    effort: 'medium',
  })
})

it('filters a private transcript, traverses cursors and context, and opens or continues the matching thread', async () => {
  const requests: Array<Record<string, string>> = []
  const hit = { ref: 'p:2', source: 'worker', title: '分析依赖', thread: 'b', project: 'q', at: 10, excerpt: '<b>依赖</b> 结果', truncated: false }
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const command = JSON.parse(String(init.body))
    if (command.op !== 'recall') return Response.json(view)
    requests.push(command)
    const items = command.action === 'context' ? [{ ...hit, ref: 'p:1', source: 'user', excerpt: '上下文里的问题' }, hit]
      : command.cursor ? [{ ...hit, ref: 'p:0', excerpt: '更早的答复' }] : [hit]
    return Response.json({ items, nextCursor: command.cursor ? undefined : 'opaque', coverage: { pending: 1, unavailable: 2, indexed: 3 } })
  }))
  await click('线程'); await click('聊天记录')
  expect(container.textContent).toContain('还有 1 个会话正在索引')
  expect(container.textContent).toContain('有 2 个关联会话暂时无法读取')
  await change('[type=search]', '依赖')
  await change('select[aria-label="选择工作区"]', 'q')
  await change('select[aria-label="全部线程"]', 'b')
  await change('select[aria-label="全部角色"]', 'worker')
  await change('[aria-label="开始日期"]', '2026-03-08')
  await change('[aria-label="结束日期"]', '2026-03-08')
  expect(requests.at(-1)).toMatchObject({ query: '依赖', project: 'q', thread: 'b', role: 'worker',
    from: new Date(2026, 2, 8).getTime(), to: new Date(2026, 2, 9).getTime() })
  expect(container.querySelector('article mark')?.textContent).toBe('依赖')
  expect(container.querySelector('article b')).toBeNull()
  await click('下一页')
  expect(requests.at(-1)?.cursor).toBe('opaque')
  expect(container.textContent).toContain('更早的答复')
  await click('上一页')
  expect(requests.at(-1)?.cursor).toBeUndefined()
  await click('查看上下文')
  expect(requests.at(-1)).toEqual({ op: 'recall', action: 'context', query: '依赖', project: 'q', thread: 'b', ref: 'p:2' })
  expect(container.textContent).toContain('上下文里的问题')
  await click('收起上下文')
  expect(container.textContent).not.toContain('上下文里的问题')
  await click('打开会话')
  expect(open).toHaveBeenCalledWith('session-b')
  await click('下一页')
  await change('[aria-label="开始日期"]', '2026-03-10')
  expect(container.textContent).toContain(zh['pulse.history.invalid'])
  await click('重置筛选')
  expect(requests.at(-1)).toEqual({ op: 'recall', action: 'search', role: 'all', limit: 10 })
  await click('追问')
  expect(container.textContent).toContain('检查依赖')
  expect(container.textContent).not.toContain('另一个任务')
})

it('cancels superseded history requests, ignores late pages, and retries failed reads without losing the feed', async () => {
  const pending = Promise.withResolvers<Response>()
  let signal: AbortSignal | undefined
  let count = 0
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    if (JSON.parse(String(init.body)).op !== 'recall') return Response.json(view)
    count++
    if (count === 1) { signal = init.signal!; return pending.promise }
    if (count === 2) return new Response(null, { status: 409 })
    return Response.json({ items: [], coverage: { indexed: 0, pending: 0, unavailable: 0 } })
  }))
  await click('线程'); await click('聊天记录')
  await change('select[aria-label="全部角色"]', 'router')
  expect(signal?.aborted).toBe(true)
  expect(container.textContent).toContain(zh['pulse.history.error'])
  await click('刷新结果')
  await act(async () => pending.resolve(Response.json({ items: [{ ref: 'old', excerpt: '过时的内容' }] })))
  expect(container.textContent).toContain(zh['pulse.history.empty'])
  expect(container.textContent).not.toContain('过时的内容')
  await click('线程列表')
  expect(container.textContent).toContain('分析依赖')
})

it('separates user pins and ranked suggestions, leaving failures visible and hidden threads out of outputs', async () => {
  const now = Date.now()
  const more = ['urgent', 'high', 'low', 'past'].map(id => ({ ...view.threads[0], id, title: id,
    status: id === 'urgent' ? 'interrupted' as const : 'done' as const }))
  view.threads.push(...more)
  view.focus = { pins: ['a'], hidden: ['b'], suggestions: ['low', 'high', 'past', 'urgent'].map(thread => ({
    thread, reason: `原因 ${thread}`, priority: thread === 'high' ? 'high' : 'low', updated: now,
    expiresAt: thread === 'past' ? now - 1 : now + 60_000,
  })) }
  const selection = pickFocus(view, now)
  expect(selection.threads.map(th => th.id)).toEqual(['urgent'])
  expect(selection.pinned.map(th => th.id)).toEqual(['a'])
  expect(selection.suggested.map(th => th.id)).toEqual(['high', 'low'])
  expect(selection.outputs).toEqual([])
  await act(async () => { root.render(null) })
  workspace.focus = true
  await render()
  const panel = container.querySelector('aside')!
  expect(panel.textContent).toContain('我固定的')
  expect(panel.textContent).toContain('Router 推荐')
  expect(panel.textContent).toContain('原因 high')
  expect(panel.textContent).toContain('高优先级')
  expect(panel.textContent).not.toContain('原因 past')
  await click('取消固定')
  await click('从关注中隐藏')
  await click('线程'); await click('恢复关注'); await click('固定关注')
  expect(commands.slice(0, 3)).toEqual([{ op: 'focus', thread: 'a', action: 'unpin' },
    { op: 'focus', thread: 'urgent', action: 'hide' }, { op: 'focus', thread: 'b', action: 'restore' }])
  expect(commands.at(-1)).toMatchObject({ op: 'focus', action: 'pin' })
})

it('groups all tasks by project or local update date, filters, and opens linked sessions independently from discussion', async () => {
  const at = new Date(2026, 11, 21, 16, 30).getTime()
  view.tasks = [
    { id: '3', status: 'completed', project: 'q', updated: at - 86_400_000, reason: '记录核对通过', links: [] },
    { id: '1', status: 'running', project: 'q', updated: at, links: [{ state: 'running', thread: 'b', verifier: true }] },
  ]
  await act(async () => { root.render(null) }); await render()
  await click(zh['pulse.tasks'])
  expect(container.querySelector('aside')).toBeNull()
  const board = () => container.querySelector('[role="tabpanel"]')!
  expect(board().textContent).toContain('1/2 完成')
  expect(board().textContent).toContain('独立复核中')
  const group = board().querySelector<HTMLButtonElement>('button[aria-expanded]')!
  await act(async () => { group.click() })
  expect(board().querySelectorAll('li')).toHaveLength(0)
  await act(async () => { group.click() })
  await act(async () => { board().querySelector<HTMLButtonElement>('[data-task-id="1"] [title*="session-b"]')!.click() })
  expect(open).toHaveBeenCalledWith('session-b')
  await click('按时间')
  expect(board().textContent).toContain('2026-12-21')
  expect(board().textContent).toContain('2026-12-20')
  await change('input[type="search"]', '核对通过')
  expect(board().querySelectorAll('[data-task-id]')).toHaveLength(1)
  await change('input[type="search"]', '')
  await change('select[aria-label="筛选任务状态"]', 'open')
  expect(board().textContent).not.toContain('记录核对通过')
  await click('继续讨论 · 检查依赖')
  expect(container.textContent).toContain('引用任务 · 检查依赖')
  await change('textarea', '补充技术细节'); await click(zh['pulse.send'])
  expect(commands.at(-1)).toMatchObject({ op: 'send', task: '1' })
})

it('loads older tasks privately, keeps full counts and quotes an item outside the feed', async () => {
  let stream: EventTarget
  vi.stubGlobal('EventSource', class extends EventTarget { constructor() { super(); stream = this } close() {} })
  view.archiveVersion = 1
  const calls: object[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body))
    if (cmd.op !== 'task_archive') return Response.json(view)
    calls.push(cmd)
    const id = cmd.before ? 'old' : view.archiveVersion === 1 ? 'recent' : 'added'
    return Response.json({ items: [{ task: { id, project: 'p', status: 'completed', links: id === 'old' ? [
      { thread: 'previous', state: 'returned', replaced: '未完成文档核对' }, { thread: 'next', state: 'returned' },
    ] : [], updated: 1 }, text: `旧任务 ${id}`, at: 1 }],
      ...(!cmd.before ? { groups: [{ key: 'p', done: view.archiveVersion! + 1, total: view.archiveVersion! + 1 }], next: { id, updated: 1 } } : { groups: [] }) })
  }))
  await act(async () => { root.render(null) }); await render()
  expect(calls).toHaveLength(0)
  await click(zh['pulse.tasks'])
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(container.textContent).toContain('2/2 完成')
  await click(zh['pulse.board.older'])
  expect(calls[1]).toMatchObject({ before: { updated: 1, id: 'recent' } })
  expect(container.textContent).toContain('2/2 完成')
  view.archiveVersion = 2
  view.revision++
  await act(async () => { stream.dispatchEvent(new MessageEvent('view', { data: JSON.stringify(view) })) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  expect(calls).toHaveLength(3)
  expect(container.textContent).toContain('3/3 完成')
  expect(container.textContent).toContain('旧任务 added')
  expect(container.textContent).toContain('旧任务 recent')
  expect(container.querySelector('details summary')?.textContent).toContain('改派记录 · 1')
  expect(container.textContent).toContain('未完成文档核对')
  await click('继续讨论 · 旧任务 old')
  expect(container.textContent).toContain('引用任务 · 旧任务 old')
})

it('previews rankings without activating them, exposes catalog details and sends exact route identities', async () => {
  const model = 'deepseek-v4.1-flash'
  const route = { worker: 'dsh', model, provider: 'deepseek-official' }
  const other = { worker: 'codex', model: 'gpt-5.6-luna' }
  const balanced = { order: [routeKey(route), routeKey(other)], skip: [] }
  const smart = { order: [...balanced.order].reverse(), skip: [] }
  const reads: object[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body))
    if (cmd.op === 'routing') {
      reads.push(cmd)
      return Response.json({ router: { harness: 'dsh', provider: route.provider, model, effort: 'medium' }, snapshot: 'catalog',
        orders: { balanced, smart, efficient: balanced }, initialization: { state: 'ready', web: true, model },
        candidates: [route, other].map(r => ({ ...r, activeOnHarness: 1, monthlyDispatches: 0,
          info: { ranks: [{ metric: 'arena-agent', rank: 3, total: 88, value: 123, date: '2026-10-01' }],
            context: 128000, output: 4096, price: { input: 0.2, output: 1 } }, action: r === other && view.config?.preferences?.[0]?.action })) })
    }
    if (cmd.op === 'configure' || cmd.op === 'strategy') {
      commands.push(cmd)
      view = { ...view, revision: view.revision + 1, config: { ...view.config, ...(cmd.edit ? { mode: cmd.edit.id } : { preferences: [cmd.preference] }) } }
    }
    return Response.json(view)
  }))
  expect(reads).toHaveLength(0)
  await click(zh['pulse.routes'])
  expect(container.textContent).toContain(`当前生效 · DSH · deepseek-official · ${model} · medium`)
  expect(container.textContent).toContain(zh['pulse.route.web'])
  const first = () => container.querySelector<HTMLButtonElement>('li button[aria-expanded]')!
  expect(first().textContent).toContain(model)
  await act(async () => { first().click() })
  for (const detail of ['#3 / 88', '2026-10-01', '128,000', '4,096', '$0.2 / $1']) expect(container.textContent).toContain(detail)
  await click(zh['pulse.strategy.smart'])
  expect(first().textContent).toContain(other.model)
  expect(commands).toHaveLength(0)
  await click(zh['pulse.route.activate'])
  expect(commands.at(-1)).toMatchObject({ op: 'strategy', revision: 0, edit: { action: 'select', id: 'smart' } })
  await change('li select', 'exclude')
  expect(commands.at(-1)).toEqual({ op: 'configure', preference: { ...other, action: 'exclude' } })
  expect(first().textContent).toContain('—')
  await change('input[type="search"]', 'no-such-model')
  expect(container.textContent).toContain(zh['pulse.noMatch'])
  const before = vi.mocked(fetch).mock.calls.length
  await click(zh['pulse.route.refresh'])
  expect(fetch).toHaveBeenCalledTimes(before)
  expect(reads.every(r => JSON.stringify(r) === '{"op":"routing"}')).toBe(true)
  expect(input().value).toBe(zh['pulse.route.evaluationPrompt'])
})

it('shows the Orbit mark and scopes model and description edits to the selected built-in duty', async () => {
  const a = { worker: 'dsh', model: 'deepseek-v4.1-flash', provider: 'deepseek-official' }
  const b = { worker: 'codex', model: 'gpt-5.6-luna' }
  const duties = [{ id: 'routine', order: [a, b] }, { id: 'writing', order: [b, a] }].map(d => ({
    id: d.id, order: d.order.map(routeKey), calibrated: true, manual: false, skip: [], smart: d.order.map(routeKey),
    recommended: { [routeKey(b)]: 'low' }, ...(d.id === 'writing' && { efforts: { [routeKey(b)]: 'high' } }),
  }))
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body))
    if (cmd.op === 'routing') return Response.json({ snapshot: 'role-catalog', duties: { balanced: duties },
      router: { harness: 'dsh', provider: a.provider, model: a.model }, candidates: [a, b].map(c => ({ ...c, activeOnHarness: 0, monthlyDispatches: 0,
        ...(c === b && { efforts: ['low', 'high'].map(id => ({ id, name: id })) }) })) })
    if (cmd.op === 'strategy') commands.push(cmd)
    return Response.json(view)
  }))
  expect(container.textContent).toContain('Together Orbit')
  expect(container.querySelector(`.${css.orbitMark} circle`)).not.toBeNull()
  await click(zh['pulse.routes'])
  const first = () => container.querySelector('li button[aria-expanded]')?.textContent
  expect(first()).toContain(a.model)
  const group = container.querySelector(`[role="group"][aria-label="${zh['pulse.route.duties']}"]`)!
  const writing = group.querySelectorAll('button')[1]!
  await act(async () => { writing.click() })
  expect(writing.getAttribute('aria-pressed')).toBe('true')
  expect(first()).toContain(b.model)
  expect(commands).toHaveLength(0)
  const selector = `li select[aria-label^="${zh['pulse.effort']}"]`
  expect(container.querySelectorAll(selector)).toHaveLength(1)
  const effort = container.querySelector<HTMLSelectElement>(selector)!
  expect(effort.value).toBe('high')
  expect([...effort.options].map(o => o.value)).toEqual(['', 'low', 'high'])
  expect(effort.options[0]?.text).toContain(zh['effort.low'])
  expect(container.textContent).toContain(zh['pulse.route.resetDuty'])
  await change(selector, '')
  expect(commands.at(-1)).toMatchObject({ edit: { action: 'effort', id: 'balanced', duty: 'writing', route: b, effort: null } })
  await change(selector, 'low')
  expect(commands.at(-1)).toMatchObject({ edit: { action: 'effort', id: 'balanced', duty: 'writing', route: b, effort: 'low' } })
  await click(zh['pulse.route.skip'])
  expect(commands.at(-1)).toMatchObject({ op: 'strategy', revision: 0, snapshot: 'role-catalog',
    edit: { action: 'skip', id: 'balanced', duty: 'writing', route: b, skip: true } })
  await click(zh['pulse.route.editDuty'])
  await change('form input', zh['pulse.duty.routine.name'])
  expect(container.querySelector('form button[type="submit"]')?.hasAttribute('disabled')).toBe(true)
  await change('form input', '技术文档')
  await change('form textarea', '编写面向开发者的技术手册')
  await act(async () => { container.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click() })
  expect(commands.at(-1)).toMatchObject({ op: 'strategy', edit: { action: 'editDuty', id: 'balanced', duty: 'writing',
    name: '技术文档', description: '编写面向开发者的技术手册' } })
})

it('only exposes enabled strategies to the composer, including named copies', async () => {
  const id = crypto.randomUUID()
  view = { ...view, revision: 2, config: { strategyRevision: 3, disabled: ['smart'], custom: [{ id, name: '项目 A', base: 'balanced' }] } }
  await act(async () => { root.render(null) })
  await render()
  const selector = `select[aria-label="${zh['pulse.strategy']}"]`
  expect([...container.querySelectorAll(`${selector} option`)].map(o => o.textContent)).toEqual(['均衡', '高效', '项目 A'])
  await change(selector, id)
  expect(commands.at(-1)).toEqual({ op: 'strategy', revision: 3, edit: { action: 'select', id } })
})

it('holds a scrolled progress preview across incoming messages and tail rotation; reaches earlier pages only on demand', async () => {
  let stream: EventTarget
  vi.stubGlobal('EventSource', class extends EventTarget { constructor() { super(); stream = this } close() {} })
  const live = { thread: 'b', run: crypto.randomUUID(), offset: 9, text: 'current tail', startedAt: Date.now(), phase: 'writing' as const, steps: [], reasoning: '' }
  view.live = { threads: { b: live } }
  const pages: object[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body))
    if (cmd.op !== 'output_page') return Response.json(view)
    pages.push(cmd)
    return Response.json({ text: 'previous ', offset: 0 })
  }))
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains(css.liveWorkerStream) ? 80 : 0
  })
  vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
    return this.classList.contains(css.liveWorkerStream) ? (this.textContent?.startsWith('previous') ? 900 : 500) : 0
  })
  await act(async () => { root.render(null) }); await render()
  const el = container.querySelector<HTMLElement>(`.${css.liveWorkerStream}`)!
  expect(el.scrollTop).toBe(500)
  const scroll = (top: number) => act(async () => { el.scrollTop = top; el.dispatchEvent(new Event('scroll')) })
  await scroll(128)
  await click('展开进度')
  expect(pages).toHaveLength(0)
  live.text = 'fresh output'; live.offset = 8192
  view.entries.push({ id: 'later', source: 'user', text: '新消息', state: 'handled', at: Date.now() })
  view.revision++
  await act(async () => { stream.dispatchEvent(new MessageEvent('view', { data: JSON.stringify(view) })) })
  expect(el.scrollTop).toBe(128)
  expect(el.textContent).toBe('current tail')
  await click(zh['pulse.progress.earlier'])
  expect(pages).toEqual([{ op: 'output_page', run: live.run, before: 9 }])
  expect(el.textContent).toBe('previous current tail')
  expect(el.scrollTop).toBe(528)
  await scroll(820)
  expect(el.textContent).toBe('fresh output')
  await scroll(24)
  await click(zh['pulse.progress.latest'])
  expect(el.scrollTop).toBe(500)
})

it('opens an editable evaluation draft without posting, preserves the inbox, and submits only on explicit send', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const cmd = JSON.parse(String(init.body))
    if (cmd.op === 'routing') return Response.json({ router: { harness: 'dsh', model: 'deepseek-v4.1-flash' },
      candidates: [{ worker: 'dsh', model: 'deepseek-v4.1-flash', efforts: [{ id: 'off' }, { id: 'high' }] }],
      initialization: { state: 'pending' } })
    if (cmd.op !== 'view') commands.push(cmd)
    return failSend ? new Response('', { status: 503 }) : Response.json(view)
  }))
  const launch = async () => {
    await click(zh['pulse.routes'])
    const before = vi.mocked(fetch).mock.calls.length
    await click(zh['pulse.route.refresh'])
    expect(fetch).toHaveBeenCalledTimes(before)
    expect(document.activeElement).toBe(input())
    expect(input().selectionStart).toBe(input().value.length)
    expect(container.textContent).toContain(zh['pulse.route.evaluationDraft'])
  }
  let fill: ((text: string) => Promise<void>) | undefined
  genuiBridge = createPulseGenuiBridge()
  genuiBridge.service.registerSidechatSurfaceAdapter({
    id: 'draft',
    mount(surface) { fill = surface.fillDraft; return () => { fill = undefined } },
  })
  view.entries.push({ id: 'card', source: 'router', state: 'notice', at: Date.now(), text: '```svg\n<svg/>\n```' })
  await act(async () => { root.render(null) })
  await render()
  await change('textarea', '尚未发送的普通消息')
  await launch()
  expect(input().value).toBe(zh['pulse.route.evaluationPrompt'])
  await change('textarea', '优先考虑速度')
  await act(async () => { await fill!('补充说明') })
  expect(input().value).toBe('尚未发送的普通消息\n补充说明')
  expect(container.textContent).not.toContain(zh['pulse.route.evaluationDraft'])
  await change('textarea', '尚未发送的普通消息')
  await launch()
  expect(input().value).toBe('优先考虑速度')
  await click(zh['pulse.route.cancelEvaluation'])
  expect(input().value).toBe('尚未发送的普通消息')
  await launch()
  expect(input().value).toBe(zh['pulse.route.evaluationPrompt'])
  await change('textarea', '')
  expect(container.querySelector(`button[aria-label="${zh['pulse.route.trigger']}"]`)?.hasAttribute('disabled')).toBe(true)
  await change('textarea', '重视代码质量')
  expect(commands).toHaveLength(0)
  failSend = true
  await click(zh['pulse.route.trigger'])
  expect(input().value).toBe('重视代码质量')
  expect(commands[0]).toEqual({ op: 'trigger_system', systemEvent: 'evaluate_routes', language: 'zh', id: expect.any(String), text: '重视代码质量' })
  failSend = false
  await act(async () => { Simulate.keyDown(input(), { key: 'Enter' }) })
  expect(commands[1]).toEqual(commands[0])
  expect(input().value).toBe('尚未发送的普通消息')
  await change('textarea', zh['pulse.route.evaluationPrompt'])
  await click(zh['pulse.send'])
  expect(commands.at(-1)?.op).toBe('send')
})

it('shows a full evaluation notice, reopens the exact request without a call, and keeps the ordinary draft', async () => {
  const reason = '第 2/4 批：模型服务限制了请求频率，请稍后再评估。 (HTTP 429) 原有设置未变。'
  const text = '先比较编程能力，再考虑延迟'
  view.entries.push({ id: 'bad', at: 10, state: 'failed', evaluation: 'zh', source: 'user', text })
  view.tasks = [{ id: 'bad', status: 'blocked', reason, links: [], updated: 12 }]
  await act(async () => { root.render(null) })
  await render()
  const row = container.querySelector('[data-entry-id="bad"]')!
  expect(row.querySelector(`.${css.inlineReason}`)).toBeNull()
  expect(row.querySelector('[role="status"]')!.textContent).toContain(reason)
  expect(row.textContent).not.toContain(zh['pulse.retry'])
  expect(row.textContent).not.toContain(zh['pulse.task.blocked'])
  await change('textarea', '还有个普通问题')
  await click(zh['pulse.route.editEvaluation'])
  expect(input().value).toBe(text)
  await click(zh['pulse.route.cancelEvaluation'])
  expect(input().value).toBe('还有个普通问题')
  await click(zh['pulse.showFocus'])
  const activity = container.querySelector('aside [data-task-id="bad"]')!
  expect(activity.textContent).not.toContain(zh['pulse.retry'])
  await act(async () => { activity.querySelector('button')!.click() })
  expect(input().value).toBe(text)
  expect(commands).toHaveLength(0)
  await change('textarea', '改为优先考虑速度')
  await click(zh['pulse.route.trigger'])
  expect(commands).toEqual([{ op: 'trigger_system', systemEvent: 'evaluate_routes', language: 'zh', id: expect.any(String), replaces: 'bad', text: '改为优先考虑速度' }])
  expect(input().value).toBe('还有个普通问题')
})

it('keeps legacy failure messages while showing a current system event outside user bubbles with the default live Router', async () => {
  view.entries.push({ id: 'old', at: 1, state: 'failed', evaluation: 'zh', source: 'user', text: '旧请求' },
    { id: 'new', at: 2, state: 'pending', evaluation: 'zh', source: 'system', triggerId: 'system', systemEvent: 'evaluate_routes', text: '新请求' })
  view.tasks = [{ id: 'old', status: 'blocked', links: [], updated: 1,
    reason: '这次评估未完成，已保留原设置。请检查可选模型和 Router，再重试。' }]
  view.processing = ['new']
  view.live = { threads: {}, router: { startedAt: Date.now(), step: 2, phase: 'tool', model: 'deepseek-v4.1-flash', reasoning: '', replyPreview: '',
    steps: [{ id: 'a', kind: 'models', at: Date.now(), label: 'read_route_catalog', detail: '目录', state: 'done' },
      { id: 'b', kind: 'tool', at: Date.now(), label: 'recommend_routes', state: 'running' }] } }
  await act(async () => { root.render(null) })
  await render()
  expect(container.querySelector('[data-entry-id="old"]')!.textContent).toContain(zh['pulse.route.legacyFailure'])
  expect(container.textContent).not.toContain('请检查可选模型')
  const item = container.querySelector('[data-entry-id="new"][data-system="true"][data-user="false"]')!
  expect(item.textContent).toContain(zh['orbit.system'])
  expect(item.textContent).toContain(zh['pulse.route.refresh'])
  expect(item.querySelector(`.${css.userBubble}`)).toBeNull()
  const response = container.querySelector('[data-streaming="true"]')!
  expect(response.textContent).toContain(zh['orbit.recommendRoutes'])
  await act(async () => { response.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click() })
  expect(response.textContent).toContain(zh['orbit.readCatalog'])
})

it('lists system events as a separate always-on source and reopens failures without sending a message', async () => {
  view.entries.push({ id: 'sys', at: 2, state: 'failed', evaluation: 'zh', source: 'system', triggerId: 'system',
    systemEvent: 'evaluate_routes', text: '按职责调整', failure: '未提交有效推荐' })
  await act(async () => { root.render(null) })
  await render()
  await change('textarea', '普通草稿')
  await click(zh['pulse.watches'])
  const row = container.querySelector('[data-trigger="system"]')!
  expect(row.textContent).toContain(zh['orbit.always'])
  expect(row.textContent).toContain(zh['orbit.system'])
  await act(async () => { row.querySelector('button')!.click() })
  expect(row.querySelectorAll('button')).toHaveLength(1)
  expect(container.querySelectorAll('[data-event]')).toHaveLength(1)
  expect(container.querySelector('[data-event="sys"]')!.textContent).toContain('未提交有效推荐')
  await click(zh['pulse.route.editEvaluation'])
  expect(input().value).toBe('按职责调整')
  expect(commands).toEqual([])
  await click(zh['pulse.route.trigger'])
  expect(commands).toEqual([{ op: 'trigger_system', systemEvent: 'evaluate_routes', language: 'zh', id: expect.any(String), replaces: 'sys', text: '按职责调整' }])
  expect(input().value).toBe('普通草稿')
})

it('renders day dividers, inline @mentions, and distinct router/worker/system message surfaces', async () => {
  const now = Date.now()
  const yesterday = now - 86_400_000
  view = {
    ...view,
    threads: [
      { id: 'th-w', project: 'p', route: { worker: 'codex', model: 'gpt-5.4' }, status: 'done', title: '修复样式', revision: 1, updated: now },
    ],
    entries: [
      { id: 'u-old', at: yesterday, state: 'notice', source: 'user', text: '请让 @codex 检查 @ws:alpha 的样式' },
      { id: 'r-empty', at: yesterday + 1000, state: 'notice', source: 'router', text: '', targets: ['th-w'] },
      { id: 'r-now', at: now - 2000, state: 'notice', source: 'router', text: '已派发给 Codex 处理。' },
      { id: 'w-now', at: now - 1000, state: 'notice', source: 'worker', thread: 'th-w', text: '样式已更新。' },
      { id: 's-now', at: now, state: 'notice', source: 'system', triggerId: 'system', systemEvent: 'evaluate_routes', text: '路由已更新' },
    ],
  }
  await act(async () => { root.render(null) })
  await render()
  const dividers = container.querySelectorAll(`.${css.dayDivider}`)
  expect(dividers).toHaveLength(1)
  const userBubble = container.querySelector('[data-entry-id="u-old"] .' + css.userBubble)!
  expect(userBubble.textContent).toBe('请让 @codex 检查 @ws:alpha 的样式')
  expect([...userBubble.querySelectorAll(`.${css.inlineMention}`)].map(n => n.textContent)).toEqual(['@codex', '@ws:alpha'])
  expect(container.querySelector('[data-entry-id="r-empty"] .' + css.msgActions)).toBeNull()
  expect(container.querySelector('[data-entry-id="r-now"][data-role="router"] .' + css.routerTurn)).not.toBeNull()
  const workerRow = container.querySelector('[data-entry-id="w-now"][data-role="worker"]')!
  expect(workerRow.querySelector(`.${css.workerCard}`)).not.toBeNull()
  expect(workerRow.querySelector(`.${css.statusPill}`)!.textContent).toBe(zh['pulse.done'])
  expect(container.querySelector('[data-entry-id="s-now"][data-role="system"] .' + css.systemCard)).not.toBeNull()
})
