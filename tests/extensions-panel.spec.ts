// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExtensionsPanel } from '../src/client/ExtensionsPanel.tsx'
import { extensions, isExperimentalExtension } from '../src/client/extension-manager.ts'
import { en, zh } from '../src/client/locales.ts'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Button: ({ children, onClick, disabled, type = 'button', ...rest }: Record<string, unknown>) =>
    createElement('button', { type, onClick, disabled, ...rest }, children as never),
  Switch: ({ checked, disabled, label, onChange }: { checked?: boolean; disabled?: boolean; label?: string; onChange?: (v: boolean) => void }) =>
    createElement('input', {
      type: 'checkbox',
      role: 'switch',
      'aria-label': label,
      checked: Boolean(checked),
      disabled: Boolean(disabled),
      onChange: (event: { target: { checked: boolean } }) => onChange?.(event.target.checked),
    }),
}))

type LocaleKey = keyof typeof zh
function makeT(dict: Record<string, string>) {
  return (key: LocaleKey) => dict[key] ?? key
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  vi.unstubAllGlobals()
})

async function click(el: Element) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
}

function overviewButtons(label: string, expEnabled = false) {
  const expected = expEnabled ? extensions : extensions.filter(name => !isExperimentalExtension(name))
  const buttons = [...container.querySelectorAll('button')].filter(button => button.textContent === label)
  expect(buttons).toHaveLength(expected.length)
  return new Map(expected.map(name => {
    const row = container.querySelector(`[title="${name}"], [title^="${name} · "]`)?.parentElement
    const matches = buttons.filter(button => row?.contains(button))
    expect(matches, name).toHaveLength(1)
    return [name, matches[0]!] as const
  }))
}

describe('ExtensionsPanel curated list and rich-text introductions', () => {
  it('lists Side Chat, Smart Titles, and Goal Plus, probes /api/dsh-goal-plus/status, and renders rich intros with illustrations', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/dsh-goal-plus/status') {
        return new Response(JSON.stringify({ ok: true, apiVersion: 1, name: 'goal-plus' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }))

    const manager = { listBundles: async () => ({ ok: true as const, value: [] }) }
    await act(async () => {
      root.render(createElement(ExtensionsPanel, {
        t: makeT(zh) as never,
        loadExtensions: async () => ({
          manager,
          bundles: [
            { name: 'dsh-goal-plus', enabled: true, version: '0.1.1', source: 'link:/dev/dsh-goal-plus' },
          ],
        }),
      }))
    })
    await act(async () => { await Promise.resolve() })

    expect(container.textContent).toContain('侧边对话')
    expect(container.textContent).toContain('智能标题')
    expect(container.textContent).toContain('增强目标')

    // Open Goal Plus rich-text intro
    await click(overviewButtons('介绍').get('dsh-goal-plus')!)
    const intro = container.querySelector<HTMLElement>('[data-extension-intro="dsh-goal-plus"]')
    expect(intro).not.toBeNull()
    expect(intro?.textContent).toContain('常用命令速查')
    expect(intro?.querySelectorAll('code').length).toBeGreaterThan(3)
    expect(intro?.querySelectorAll('table').length).toBe(1)
    expect(intro?.querySelector('svg[role="img"]')).not.toBeNull()

    // Switch gallery figure tab and open/close zoom lightbox
    const galleryTabs = [...(intro?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])]
    expect(galleryTabs).toHaveLength(2)
    await click(galleryTabs[1]!)
    expect(galleryTabs[1]?.getAttribute('aria-selected')).toBe('true')
    const zoomBtn = [...(intro?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(b => b.textContent === '放大查看')!
    await click(zoomBtn)
    const dialog = intro?.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const closeBtn = [...(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(b => b.textContent === '关闭预览')!
    await click(closeBtn)
    expect(intro?.querySelector('[role="dialog"]')).toBeNull()

    // Back to list and open Side Chat & Smart Titles intros too
    const backBtn = intro?.querySelector<HTMLButtonElement>('button[aria-label="返回扩展列表"]')!
    await click(backBtn)
    expect(container.querySelector('[data-extension-intro]')).toBeNull()

    await click(overviewButtons('介绍').get('dsh-side-chat')!)
    expect(container.querySelector('[data-extension-intro="dsh-side-chat"] svg[role="img"]')).not.toBeNull()
    expect(container.textContent).toContain('main_session_records')

    await click(container.querySelector<HTMLButtonElement>('button[aria-label="返回扩展列表"]')!)
    expect(container.textContent).toContain('外观风格')
    await click(overviewButtons('介绍').get('dsh-style-plus')!)
    expect(container.querySelector('[data-extension-intro="dsh-style-plus"] svg[role="img"]')).not.toBeNull()
    expect(container.textContent).toContain('磨砂玻璃')
  })

  it('localizes the gallery and keeps each simulation interactive when enlarged', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
    const manager = { listBundles: async () => ({ ok: true as const, value: [] }) }
    await act(async () => {
      root.render(createElement(ExtensionsPanel, {
        t: makeT(zh) as never,
        loadExtensions: async () => ({ manager, bundles: [] }),
      }))
    })
    expect(container.textContent).toContain('智能界面')
    await click(overviewButtons('介绍').get('dsh-intelligent-ui')!)
    const intro = container.querySelector('[data-extension-intro-body="dsh-intelligent-ui"]')!
    const tabs = [...intro.querySelectorAll('button[role="tab"]')]
    expect(tabs.map(b => b.textContent)).toEqual(['趋势对比', '预算分配', '月相变化', '抛射模拟'])
    for (const tab of tabs) {
      await click(tab)
      expect(intro.querySelector('svg[role="img"]')?.getAttribute('aria-label')).toBe(tab.textContent)
    }
    const angle = intro.querySelector('input[type="range"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(angle, '45')
      angle.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(intro.textContent).toContain('40.8 m')
    await click([...intro.querySelectorAll('button')].find(b => b.textContent === '放大查看')!)
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input[type="range"]')?.value).toBe('45')
  })

  it('renders English rich-text introduction and illustrations cleanly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
    const manager = { listBundles: async () => ({ ok: true as const, value: [] }) }
    await act(async () => {
      root.render(createElement(ExtensionsPanel, {
        t: makeT(en) as never,
        loadExtensions: async () => ({ manager, bundles: [] }),
      }))
    })
    await act(async () => { await Promise.resolve() })

    expect(container.textContent).toContain('Intelligent UI')
    await click(overviewButtons('Overview').get('dsh-smart-titles')!)
    const intro = container.querySelector<HTMLElement>('[data-extension-intro="dsh-smart-titles"]')
    expect(intro).not.toBeNull()
    expect(intro?.textContent).toContain('Key settings')
    expect(intro?.querySelector('svg[role="img"]')).not.toBeNull()
  })

  it('gates Orbit behind expEnabled, skips probing when off, and displays an experimental tag when on', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/dsh-orbit/status') {
        return new Response(JSON.stringify({ ok: true, apiVersion: 1, name: '@harness-together/orbit' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const manager = { listBundles: async () => ({ ok: true as const, value: [] }) }
    const loadExtensions = async () => ({ manager, bundles: [] })

    await act(async () => {
      root.render(createElement(ExtensionsPanel, {
        t: makeT(zh) as never,
        loadExtensions,
        expEnabled: false,
      }))
    })
    await act(async () => { await Promise.resolve() })

    expect(container.textContent).not.toContain('Orbit 调度台')
    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/dsh-orbit/status')).toBe(false)

    await act(async () => {
      root.render(createElement(ExtensionsPanel, {
        t: makeT(zh) as never,
        loadExtensions,
        expEnabled: true,
      }))
    })
    await act(async () => { await Promise.resolve() })

    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/api/dsh-orbit/status')).toBe(true)
    const orbitRow = container.querySelector('[title="dsh-orbit"], [title^="dsh-orbit · "]')
    expect(orbitRow).not.toBeNull()
    expect(orbitRow?.textContent).toContain('Orbit 调度台')
    expect(orbitRow?.textContent).toContain(zh['settings.experiments.tag'])

    // Open Orbit intro and confirm the experimental tag appears in the intro header too
    await click(overviewButtons('介绍', true).get('dsh-orbit')!)
    const intro = container.querySelector<HTMLElement>('[data-extension-intro="dsh-orbit"]')
    expect(intro).not.toBeNull()
    expect(intro?.textContent).toContain(zh['settings.experiments.tag'])

    // Turning expEnabled back off closes Orbit intro and hides Orbit
    await act(async () => {
      root.render(createElement(ExtensionsPanel, {
        t: makeT(zh) as never,
        loadExtensions,
        expEnabled: false,
      }))
    })
    expect(container.querySelector('[data-extension-intro="dsh-orbit"]')).toBeNull()
    expect(container.textContent).not.toContain('Orbit 调度台')
  })
})
