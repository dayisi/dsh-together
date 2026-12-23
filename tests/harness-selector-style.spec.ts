import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Harness selector menu material', () => {
  it('pairs the official menu fill with its backdrop filter in both themes', () => {
    const stylesheet = readFileSync(new URL('../src/client/HarnessSelector.module.css', import.meta.url), 'utf8')
    const menu = stylesheet.match(/\.menu\s*\{([^}]+)\}/u)?.[1]
    expect(menu).toBeDefined()
    expect(menu).toContain('background: var(--dsw-specific-menu);')
    expect(menu).toContain('backdrop-filter: var(--dsw-menu-backdrop-filter);')
    expect(menu).toContain('--dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);')
    expect(menu).toContain('--dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);')
  })

  it('hides the unreliable native model list scrollbar and styles the trackless hover-expanding pill with scroll-aware edge fades', () => {
    const stylesheet = readFileSync(new URL('../src/client/HarnessSelector.module.css', import.meta.url), 'utf8')
    expect(stylesheet).not.toContain(':is(.harnessPane, .list)')
    expect(stylesheet).toContain(".menu[role='dialog'] .pickerBody .modelPane .list {\n  scrollbar-width: none !important;\n}")
    expect(stylesheet).toContain(".menu[role='dialog'] .pickerBody .modelPane .list::-webkit-scrollbar")
    expect(stylesheet).toContain(".list[data-fade-bottom='true']:not([data-fade-top='true'])")
    expect(stylesheet).toContain('.scrollbarTrack[data-visible=\'true\']')
    expect(stylesheet).toContain('.scrollbarThumb::after')
    expect(stylesheet).toContain('.scrollbarTrack:hover .scrollbarThumb::after')
  })

  it('hides the compact effort track at rest and reveals it on hover, focus, or drag', () => {
    const stylesheet = readFileSync(new URL('../src/client/HarnessSelector.module.css', import.meta.url), 'utf8')
    expect(stylesheet).toContain(".menu[data-picker-style='compact'] .slider .track {\n  display: none;")
    expect(stylesheet).toContain(".menu[data-picker-style='compact'] .modelRow:hover .slider .track")
    expect(stylesheet).toContain(".menu[data-picker-style='compact'] .modelRow:focus-within .slider .track")
    expect(stylesheet).toContain(".menu[data-picker-style='compact'] .slider[data-dragging='true'] .track")
  })
})
