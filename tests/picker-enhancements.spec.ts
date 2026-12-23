// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Tooltip: ({ children, label }: { children: ReactNode; label: string }) =>
    createElement('span', { 'data-tooltip': label }, children),
  Switch: ({ checked, label, onChange, disabled }: {
    checked: boolean
    label: string
    disabled?: boolean
    onChange: (value: boolean) => void
  }) => createElement('button', {
    type: 'button',
    role: 'switch',
    'aria-label': label,
    'aria-checked': checked,
    disabled,
    onClick: () => onChange(!checked),
  }),
  IconRefreshOutlineRegular: () => createElement('span', { 'data-icon-refresh': true }),
}))

import { DEFAULT_APPEARANCE, appearanceSchema, mergeAppearance, resolveAppearance } from '../src/appearance.ts'
import { HarnessAppearancePanel } from '../src/client/HarnessAppearancePanel.tsx'
import {
  HarnessSelector,
  computeStackedHarnessRowWidth,
  groupPickerRows,
  matchesModelSearch,
  pickerSizeBucket,
  resolveStoredPickerSize,
  scoreModelSearch,
} from '../src/client/HarnessSelector.tsx'
import { PICKER_SIZE_STORAGE } from '../src/client/picker-helpers.ts'
import { en, zh, type FederatedHarnessKey } from '../src/client/locales.ts'
import { BRIDGE_SETTINGS_ROUTE } from '../src/invocations.ts'
import { MODEL_INSIGHTS_ROUTE } from '../src/model-insights.ts'
import type { RemoteBridgeSettings } from '../src/remote-bridge.ts'
import type { HarnessSettingsModel } from '../src/client/settingsState.ts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  window.localStorage.clear()
})

afterEach(() => {
  if (root !== null) {
    act(() => { root!.unmount() })
    root = null
  }
  host?.remove()
  host = null
  vi.restoreAllMocks()
})

function mount(element: ReactNode): HTMLDivElement {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => { root!.render(element) })
  return host
}

const tZh = ((key: FederatedHarnessKey) => zh[key]) as (key: FederatedHarnessKey) => string

function settingsModel(overrides: Partial<RemoteBridgeSettings> = {}, save = vi.fn()): HarnessSettingsModel {
  return {
    settings: { dshRemoteMode: 'native', ...overrides },
    loading: false,
    saving: false,
    saved: false,
    error: undefined,
    reload: vi.fn(),
    refreshDiscovery: vi.fn(async () => {}),
    save,
    saveSoon: vi.fn(),
    flush: vi.fn(),
    retry: vi.fn(),
  }
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const multiProviderDshGroups = [
  {
    id: 'llama-local',
    name: '本地 llama.cpp',
    models: [
      {
        id: 'qwen3-32b',
        name: 'Qwen3 32B',
        reasoning: {
          defaultEffort: 'medium',
          efforts: [{ id: 'off', name: 'Off' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
        },
      },
      { id: 'gemma-3-27b', name: 'Gemma 3 27B' },
    ],
  },
  {
    id: 'opencode-go',
    name: 'opencode-go',
    models: [
      { id: 'deepseek-r1', name: 'DeepSeek R1' },
      { id: 'claude-sonnet-4', name: 'Claude Sonnet 4' },
    ],
  },
] as const

describe('Model picker density, search, and provider grouping', () => {
  it('validates and defaults pickerStyle and showPickerSearch in appearance schema', () => {
    expect(DEFAULT_APPEARANCE.pickerStyle).toBe('standard')
    expect(DEFAULT_APPEARANCE.showPickerSearch).toBe(true)
    expect(resolveAppearance()).toMatchObject({ pickerStyle: 'standard', showPickerSearch: true })
    expect(resolveAppearance({ pickerStyle: 'compact', showPickerSearch: false })).toMatchObject({
      pickerStyle: 'compact',
      showPickerSearch: false,
    })
    expect(mergeAppearance({ pickerLayout: 'sidebar' }, { pickerStyle: 'compact', showPickerSearch: false })).toEqual({
      pickerLayout: 'sidebar',
      pickerStyle: 'compact',
      showPickerSearch: false,
    })
    expect(appearanceSchema.safeParse({ pickerStyle: 'compact', showPickerSearch: true }).success).toBe(true)
    expect(appearanceSchema.safeParse({ pickerStyle: 'tiny' }).success).toBe(false)
    expect(appearanceSchema.safeParse({ showPickerSearch: 'on' }).success).toBe(false)
    expect(zh['appearance.pickerStyle']).toBe('模型列表风格')
    expect(en['appearance.pickerStyle']).toBe('Model list style')
  })

  it('exposes pickerStyle (standard/compact) and omits the retired showPickerSearch toggle in HarnessAppearancePanel', () => {
    const save = vi.fn()
    const container = mount(createElement(HarnessAppearancePanel, {
      model: settingsModel({}, save),
      t: tZh,
    }))

    expect(container.querySelectorAll('[data-preview-style]')).toHaveLength(2)
    const standardBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${zh['appearance.standard']}"]`)
    const compactBtn = container.querySelector<HTMLButtonElement>(`button[aria-label="${zh['appearance.compact']}"]`)
    expect(standardBtn?.getAttribute('aria-pressed')).toBe('true')
    expect(compactBtn?.getAttribute('aria-pressed')).toBe('false')

    act(() => { compactBtn!.click() })
    expect(save).toHaveBeenCalledWith({ appearance: { pickerStyle: 'compact' } })

    const searchSwitch = container.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${zh['appearance.showPickerSearch']}"]`)
    expect(searchSwitch).toBeNull()
  })

  it('supports pure fuzzy search matching across model/provider/Harness, grouping, stacked tab balancing, and viewport-aware resize persistence', () => {
    const rows = [
      { harness: 'dsh' as const, model: { id: 'qwen3-32b', name: 'Qwen3 32B', provider: { id: 'llama-local', name: '本地 llama.cpp' } } },
      { harness: 'dsh' as const, model: { id: 'deepseek-r1', name: 'DeepSeek R1', provider: { id: 'opencode-go', name: 'opencode-go' } } },
      { harness: 'claude' as const, model: { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' } },
      { harness: 'codex' as const, model: { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' } },
    ]
    expect(matchesModelSearch(rows[0]!, 'llama qwen')).toBe(true)
    expect(matchesModelSearch(rows[0]!, 'qwen3-32b')).toBe(true)
    expect(matchesModelSearch(rows[0]!, 'opencode')).toBe(false)
    expect(matchesModelSearch(rows[1]!, 'opencode r1')).toBe(true)
    // Fuzzy matching by Harness id/alias/subsequence.
    expect(matchesModelSearch(rows[2]!, 'clde', 'Claude Code')).toBe(true)
    expect(matchesModelSearch(rows[2]!, 'cc sonnet', 'Claude Code')).toBe(true)
    expect(matchesModelSearch(rows[3]!, 'cdx sol', 'Codex')).toBe(true)
    expect(scoreModelSearch(rows[3]!, 'sol', 'Codex')).toBeGreaterThan(scoreModelSearch(rows[2]!, 'clde', 'Claude Code'))

    const grouped = groupPickerRows('dsh', rows.slice(0, 2), rows.slice(0, 2))
    expect(grouped.grouped).toBe(true)
    expect(grouped.groups.map(g => g.id)).toEqual(['llama-local', 'opencode-go'])

    const singleProvider = groupPickerRows('dsh', [rows[0]!], [rows[0]!])
    expect(singleProvider.grouped).toBe(false)

    // External harnesses with multiple providerIds (such as ZCode) also group by provider.
    const zcodeRows = [
      { harness: 'zcode' as const, model: { id: 'p1/glm-5', name: 'GLM-5', providerId: 'p1', description: 'BigModel' } },
      { harness: 'zcode' as const, model: { id: 'p2/glm-5', name: 'GLM-5', providerId: 'p2', description: 'Z.AI' } },
    ]
    const zcodeGrouped = groupPickerRows('zcode', zcodeRows, zcodeRows)
    expect(zcodeGrouped.grouped).toBe(true)
    expect(zcodeGrouped.groups.map(g => g.name)).toEqual(['BigModel', 'Z.AI'])

    // Small stacked harness set (5 harnesses + Favorites = 6 tabs) stays on a single row.
    expect(computeStackedHarnessRowWidth(312, 6, true)).toBeUndefined()
    expect(computeStackedHarnessRowWidth(280, 6, true)).toBeUndefined()
    // Larger set that truly exceeds one row balances evenly across 2 rows.
    expect(computeStackedHarnessRowWidth(320, 10, true)).toBe(206)

    // Device/surface/layout buckets stay independent.
    expect(pickerSizeBucket(390, 'stacked', 'compact', false)).toBe('web:mobile:stacked:compact')
    expect(pickerSizeBucket(820, 'sidebar', 'standard', false)).toBe('web:tablet:sidebar:standard')
    expect(pickerSizeBucket(1440, 'sidebar', 'compact', true)).toBe('desktop-app:desktop:sidebar:compact')

    // Stored ratios resolve within bounds and fall back to defaults when out of range or obscured.
    expect(resolveStoredPickerSize(
      { widthRatio: 0.3, heightRatio: 0.45 },
      { width: 1200, height: 800, maxVisibleHeight: 500 },
    )).toEqual({ width: 360, height: 360 })
    // Exceeding max ratio falls back to default (undefined).
    expect(resolveStoredPickerSize(
      { widthRatio: 0.85, heightRatio: 0.45 },
      { width: 1200, height: 800, maxVisibleHeight: 500 },
    )).toBeUndefined()
    // Exceeding available vertical clearance (would be clipped by window) falls back to default.
    expect(resolveStoredPickerSize(
      { widthRatio: 0.3, heightRatio: 0.6 },
      { width: 1200, height: 800, maxVisibleHeight: 350 },
    )).toBeUndefined()
    // Too small on narrow mobile viewport falls back to default.
    expect(resolveStoredPickerSize(
      { widthRatio: 0.3, heightRatio: 0.3 },
      { width: 390, height: 600, maxVisibleHeight: 500 },
    )).toBeUndefined()
  })

  it('groups multi-provider DSH models, persists collapsed state, filters via search, and respects Escape layering', async () => {
    const storedSettings: RemoteBridgeSettings = {
      dshRemoteMode: 'native',
      appearance: { pickerStyle: 'standard', showPickerSearch: true },
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      const target = String(url)
      if (target === BRIDGE_SETTINGS_ROUTE) {
        return new Response(JSON.stringify({ settings: storedSettings }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target === MODEL_INSIGHTS_ROUTE) {
        return new Response(JSON.stringify({ version: 1, generatedAt: '2026-12-10T00:00:00Z', models: [] }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }))

    const directoryState = {
      status: 'ready' as const,
      current: { provider: 'llama-local', model: 'qwen3-32b', reasoningEffort: 'medium' },
      groups: multiProviderDshGroups,
    }
    const renderPicker = () => mount(createElement(HarnessSelector, {
      locked: false,
      sessionId: 'session-grouped' as never,
      useProjection: (() => ({
        selected: { harness: 'dsh', mode: 'default' },
        providers: [],
      })) as never,
      directory: {
        store: { getSnapshot: () => directoryState, subscribe: () => () => {} },
        load: async () => directoryState,
        select: vi.fn(async () => ({ ok: true as const, value: undefined })),
      },
      command: async () => true,
      loadModels: async () => ({ ok: true, models: [] }),
      modelEfforts: {},
      t: tZh as never,
    }))

    renderPicker()
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="选择 Harness、模式和模型"]')!
    await act(async () => {
      trigger.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.getAttribute('data-picker-style')).toBe('standard')

    // Search bar is rendered and auto-focused on open.
    const searchInput = dialog.querySelector<HTMLInputElement>('input[role="searchbox"]')!
    expect(searchInput).not.toBeNull()
    expect(document.activeElement).toBe(searchInput)

    // Both provider groups render with counts, and model rows omit duplicated provider subtitles.
    const groups = [...dialog.querySelectorAll<HTMLElement>('[data-provider-group]')]
    expect(groups.map(group => group.getAttribute('data-provider-group'))).toEqual(['llama-local', 'opencode-go'])
    const qwenBtn = dialog.querySelector('[data-model-id="qwen3-32b"]')!
    expect(qwenBtn.textContent).toContain('Qwen3 32B')
    expect(qwenBtn.textContent).not.toContain('本地 llama.cpp')

    // Collapse the second provider group and confirm its rows hide and state persists in localStorage.
    const opencodeHeader = groups[1]!.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(opencodeHeader.getAttribute('aria-expanded')).toBe('true')
    act(() => { opencodeHeader.click() })
    expect(opencodeHeader.getAttribute('aria-expanded')).toBe('false')
    expect(dialog.querySelector('[data-model-id="deepseek-r1"]')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem('dsh-together.picker-collapsed-groups') ?? '[]')).toContain('dsh:opencode-go')

    // Searching temporarily expands collapsed groups containing matches.
    act(() => { setInputValue(searchInput, 'r1') })
    expect(dialog.querySelector('[data-model-id="deepseek-r1"]')).not.toBeNull()
    expect(dialog.querySelector('[data-model-id="qwen3-32b"]')).toBeNull()

    // No-match query displays empty search status.
    act(() => { setInputValue(searchInput, 'non-existent-model-xyz') })
    expect(dialog.textContent).toContain(zh['menu.searchNoMatch'])

    // First Escape clears the search query without closing the dialog, restoring collapsed state.
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(searchInput.value).toBe('')
    expect(dialog.querySelector('[data-model-id="deepseek-r1"]')).toBeNull()

    // Second Escape closes the dialog.
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(document.querySelector('[role="dialog"]')).toBeNull()

    // Remounting preserves the collapsed provider group from localStorage.
    act(() => { root!.unmount() })
    root = null
    host?.remove()
    host = null
    renderPicker()
    const trigger2 = document.querySelector<HTMLButtonElement>('button[aria-label="选择 Harness、模式和模型"]')!
    await act(async () => {
      trigger2.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    const dialog2 = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog2.querySelector('[data-model-id="deepseek-r1"]')).toBeNull()
    expect(dialog2.querySelector('[data-model-id="qwen3-32b"]')).not.toBeNull()
  })

  it('applies compact pickerStyle, keeps search always visible, supports cross-Harness search hiding the tab rail, and persists resize ratios', async () => {
    const storedSettings: RemoteBridgeSettings = {
      dshRemoteMode: 'native',
      // Legacy showPickerSearch: false is ignored now that search is always visible.
      appearance: { pickerStyle: 'compact', showPickerSearch: false },
    }
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
      const target = String(url)
      if (target === BRIDGE_SETTINGS_ROUTE) {
        return new Response(JSON.stringify({ settings: storedSettings }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (target === MODEL_INSIGHTS_ROUTE) {
        return new Response(JSON.stringify({
          version: 1,
          generatedAt: '2026-12-10T00:00:00Z',
          models: [{
            id: 'deepseek-r1',
            name: 'DeepSeek R1',
            aliases: ['deepseek-r1'],
            publisher: { zh: 'DeepSeek', en: 'DeepSeek' },
            description: { zh: '长描述文本在紧凑模式下不应换行占高', en: 'Long description hidden in compact mode' },
            tags: ['reasoning'],
            scores: [],
          }],
        }), { status: 200 })
      }
      return new Response('{}', { status: 404 })
    }))

    const directoryState = {
      status: 'ready' as const,
      current: { provider: 'llama-local', model: 'qwen3-32b', reasoningEffort: 'medium' },
      groups: multiProviderDshGroups,
    }
    const loadModels = vi.fn(async (harness: string) => {
      if (harness === 'codex') {
        return {
          ok: true,
          models: [
            { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' },
            { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' },
          ],
        }
      }
      if (harness === 'claude') {
        return {
          ok: true,
          models: [{ id: 'claude-sonnet-5.6', name: 'Claude Sonnet 5.6' }],
        }
      }
      return { ok: true, models: [] }
    })
    mount(createElement(HarnessSelector, {
      locked: false,
      sessionId: 'session-compact' as never,
      useProjection: (() => ({
        selected: { harness: 'dsh', mode: 'default' },
        providers: [
          { id: 'codex', available: true, models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol' }] },
          { id: 'claude', available: true, models: [{ id: 'claude-sonnet-5.6', name: 'Claude Sonnet 5.6' }] },
        ],
      })) as never,
      directory: {
        store: { getSnapshot: () => directoryState, subscribe: () => () => {} },
        load: async () => directoryState,
        select: vi.fn(async () => ({ ok: true as const, value: undefined })),
      },
      command: async () => true,
      loadModels,
      modelEfforts: {},
      t: tZh as never,
    }))

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="选择 Harness、模式和模型"]')!
    await act(async () => {
      trigger.click()
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.getAttribute('data-picker-style')).toBe('compact')
    const searchInput = dialog.querySelector<HTMLInputElement>('input[role="searchbox"]')!
    expect(searchInput).not.toBeNull()
    // Harness tab list is visible when not searching.
    expect(dialog.querySelector('[role="tablist"]')).not.toBeNull()
    // Grouping remains active in compact style and long insight description is omitted to keep rows single-line.
    expect(dialog.querySelectorAll('[data-provider-group]')).toHaveLength(2)
    expect(dialog.textContent).not.toContain('长描述文本在紧凑模式下不应换行占高')
    // EffortSlider exposes data-dragging for compact hover/drag expansion.
    expect(dialog.querySelector('[data-dragging="false"]')).not.toBeNull()

    // Cross-Harness search hides the Harness selector, loads unloaded Harnesses, and shows matches across Harnesses with badges.
    await act(async () => {
      setInputValue(searchInput, 'so')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(dialog.getAttribute('data-searching')).toBe('true')
    expect(dialog.querySelector('[role="tablist"]')).toBeNull()
    expect(loadModels).toHaveBeenCalledWith('codex', false)
    expect(loadModels).toHaveBeenCalledWith('claude', false)
    expect(dialog.querySelector('[data-model-id="gpt-6.2-sol"]')).not.toBeNull()
    expect(dialog.querySelector('[data-model-id="claude-sonnet-5.6"]')).not.toBeNull()
    expect(dialog.querySelector('[data-model-id="claude-sonnet-4"]')).not.toBeNull()
    expect(dialog.querySelector('[data-favorite-harness="codex"]')).not.toBeNull()
    expect(dialog.querySelector('[data-favorite-harness="claude"]')).not.toBeNull()

    // Fuzzy Harness search finds Codex models when typing "cdx".
    act(() => { setInputValue(searchInput, 'cdx') })
    expect(dialog.querySelector('[data-model-id="gpt-6.2-sol"]')).not.toBeNull()
    expect(dialog.querySelector('[data-model-id="claude-sonnet-5.6"]')).toBeNull()

    // Escape clears search and restores the Harness tab rail.
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(dialog.getAttribute('data-searching')).toBe('false')
    expect(dialog.querySelector('[role="tablist"]')).not.toBeNull()

    // Dragging a resize handle persists viewport-relative size ratio and double-clicking resets it.
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      x: 400, y: 200, left: 400, top: 200, right: 720, bottom: 560, width: 320, height: 360, toJSON: () => ({}),
    })
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      x: 500, y: 600, left: 500, top: 600, right: 620, bottom: 628, width: 120, height: 28, toJSON: () => ({}),
    })
    const topRightHandle = dialog.querySelector<HTMLDivElement>('[data-resize-handle="top-right"]')!
    expect(topRightHandle).not.toBeNull()
    act(() => {
      topRightHandle.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 720, clientY: 200, bubbles: true }))
      topRightHandle.dispatchEvent(new MouseEvent('pointermove', { clientX: 800, clientY: 140, bubbles: true }))
      topRightHandle.dispatchEvent(new MouseEvent('pointerup', { clientX: 800, clientY: 140, bubbles: true }))
    })
    const storedMap = JSON.parse(window.localStorage.getItem(PICKER_SIZE_STORAGE) ?? '{}') as Record<string, { widthRatio: number; heightRatio: number }>
    const bucket = pickerSizeBucket(1200, 'sidebar', 'compact', false)
    expect(storedMap[bucket]).toEqual({
      widthRatio: Number((400 / 1200).toFixed(4)),
      heightRatio: Number((420 / 800).toFixed(4)),
    })

    // Double-clicking a resize handle resets the persisted ratio.
    act(() => {
      topRightHandle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    const afterReset = JSON.parse(window.localStorage.getItem(PICKER_SIZE_STORAGE) ?? '{}') as Record<string, unknown>
    expect(afterReset[bucket]).toBeUndefined()

    // Custom scrollbar track reflects overflow state and thumb drag updates scrollTop.
    const track = dialog.querySelector<HTMLDivElement>('[data-picker-scrollbar="true"]')!
    const thumb = dialog.querySelector<HTMLDivElement>('[data-picker-scrollbar-thumb="true"]')!
    const list = track.previousElementSibling as HTMLDivElement
    expect(track).not.toBeNull()
    expect(thumb).not.toBeNull()
    Object.defineProperty(list, 'scrollHeight', { value: 500, configurable: true })
    Object.defineProperty(list, 'clientHeight', { value: 250, configurable: true })
    Object.defineProperty(track, 'clientHeight', { value: 200, configurable: true })
    Object.defineProperty(thumb, 'offsetHeight', { value: 100, configurable: true })
    list.scrollTop = 0
    act(() => { list.dispatchEvent(new Event('scroll')) })
    expect(track.dataset.visible).toBe('true')
    expect(track.dataset.scrolling).toBe('true')
    expect(list.dataset.scrollable).toBe('true')
    expect(list.dataset.fadeTop).toBe('false')
    expect(list.dataset.fadeBottom).toBe('true')
    expect(thumb.style.height).toBe('100px')
    expect(thumb.style.transform).toBe('translateY(0px)')

    act(() => {
      thumb.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientY: 100, bubbles: true }))
      thumb.dispatchEvent(new MouseEvent('pointermove', { clientY: 150, bubbles: true }))
      thumb.dispatchEvent(new MouseEvent('pointerup', { clientY: 150, bubbles: true }))
    })
    expect(list.scrollTop).toBe(125)
    expect(thumb.style.transform).toBe('translateY(50px)')
    expect(list.dataset.fadeBottom).toBe('true')

    // Scrolling to the very bottom clears the bottom edge fade.
    list.scrollTop = 250
    act(() => { list.dispatchEvent(new Event('scroll')) })
    expect(list.dataset.fadeBottom).toBe('false')

    Object.defineProperty(list, 'scrollHeight', { value: 200, configurable: true })
    act(() => { list.dispatchEvent(new Event('scroll')) })
    expect(track.dataset.visible).toBe('false')
    expect(list.dataset.fadeBottom).toBe('false')
  })
})
