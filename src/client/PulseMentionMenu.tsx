/** Composer @-mention autocomplete menu for harnesses, harness+model combos, modes, threads, and workspaces. */
import { useEffect, useRef } from 'react'
import {
  IconBranchOutlineRegular,
  IconFolderOpenRegular,
  IconSparkleRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { isHarness, type HARNESS_IDS } from '../harness-ids.ts'
type HarnessId = (typeof HARNESS_IDS)[number]
import type { PulseView } from '../pulse/protocol.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'

type Translate = (key: FederatedHarnessKey) => string

export interface ActiveMention {
  readonly start: number
  readonly end: number
  readonly query: string
}

export type MentionGroup = 'harnesses' | 'combos' | 'threads' | 'workspaces'

export interface MentionItem {
  readonly id: string
  readonly group: MentionGroup
  readonly insert: string
  readonly label: string
  readonly detail?: string | undefined
  readonly harness?: HarnessId | undefined
  readonly model?: string | undefined
  readonly badge?: string | undefined
  readonly badgeTone?: 'native' | 'plan' | 'quota' | 'active' | undefined
  readonly extraMeta?: string | undefined
  readonly searchText: string
}

/** Detect an active @token ending at `caret` in `text`. */
export function findActiveMention(text: string, caret: number): ActiveMention | null {
  if (caret < 1 || caret > text.length) return null
  const before = text.slice(0, caret)
  const match = /(?:^|[\s([{"'，。；：、])@([^\s@]*)$/u.exec(before)
  if (!match) return null
  const query = match[1] ?? ''
  const start = caret - query.length - 1
  if (start < 0 || text[start] !== '@') return null
  return { start, end: caret, query }
}

function quoteIfSpaces(value: string): string {
  return /\s/u.test(value) ? `"${value.replace(/"/gu, '')}"` : value
}

export function buildMentionItems(data: PulseView, query: string, t: Translate): MentionItem[] {
  const q = query.trim().toLowerCase()
  const items: MentionItem[] = []
  const workers = data.workers ?? []

  // 1. Harnesses & :plan mode
  for (const w of workers) {
    const harness = isHarness(w.id) ? w.id : undefined
    const metaParts: string[] = []
    if (w.activeThreads > 0) metaParts.push(t('pulse.mention.activeCount').replace('{n}', String(w.activeThreads)))
    if (w.quotaUsedPercent !== undefined) metaParts.push(t('pulse.mention.quotaUsed').replace('{n}', String(w.quotaUsedPercent)))
    const extraMeta = metaParts.join(' · ') || undefined
    items.push({
      id: `h:${w.id}`,
      group: 'harnesses',
      insert: `@${w.id}`,
      label: `@${w.id}`,
      detail: w.models[0]?.name,
      ...(harness ? { harness } : {}),
      ...(w.models[0]?.id ? { model: w.models[0].id } : {}),
      ...(extraMeta ? { extraMeta } : {}),
      searchText: `${w.id} ${w.label} harness`,
    })
    items.push({
      id: `hp:${w.id}:plan`,
      group: 'harnesses',
      insert: `@${w.id}:plan`,
      label: `@${w.id}:plan`,
      ...(harness ? { harness } : {}),
      badge: t('pulse.mention.planTag'),
      badgeTone: 'plan',
      ...(extraMeta ? { extraMeta } : {}),
      searchText: `${w.id}:plan ${w.id} plan 规划 只读`,
    })
  }

  // 2. Harness + model combinations
  const comboLimitPerWorker = q ? 12 : 2
  for (const w of workers) {
    const harness = isHarness(w.id) ? w.id : undefined
    let added = 0
    for (const m of w.models) {
      const insert = `@${w.id}/${m.id}`
      const searchText = `${w.id}/${m.id} ${w.id} ${m.id} ${m.name}`.toLowerCase()
      if (q && !searchText.includes(q)) continue
      items.push({
        id: `m:${w.id}/${m.id}`,
        group: 'combos',
        insert,
        label: `${w.id} / ${m.name}`,
        detail: m.name !== m.id ? m.id : undefined,
        ...(harness ? { harness } : {}),
        model: m.id,
        ...(m.native ? { badge: t('pulse.mention.nativeTag'), badgeTone: 'native' as const } : {}),
        searchText,
      })
      if (++added >= comboLimitPerWorker) break
    }
  }

  // 3. Recent / active threads
  const threads = data.threads.slice(0, 8)
  for (const th of threads) {
    const insert = `@thread:${quoteIfSpaces(th.title)}`
    const searchText = `thread ${th.title} ${th.id} ${th.route.worker} ${th.route.model ?? ''}`.toLowerCase()
    items.push({
      id: `t:${th.id}`,
      group: 'threads',
      insert,
      label: th.title,
      detail: [th.route.worker, th.route.model].filter(Boolean).join(' · '),
      ...(isHarness(th.route.worker) ? { harness: th.route.worker, model: th.route.model } : {}),
      badge: t(`pulse.${th.status}`),
      badgeTone: th.status === 'running' || th.status === 'queued' ? 'active' : undefined,
      searchText,
    })
  }

  // 4. Workspaces (only when multiple are open)
  if (data.projects.length > 1) {
    for (const p of data.projects) {
      const insert = `@ws:${quoteIfSpaces(p.name)}`
      items.push({
        id: `w:${p.id}`,
        group: 'workspaces',
        insert,
        label: p.name,
        detail: p.path,
        searchText: `ws workspace ${p.name} ${p.path}`.toLowerCase(),
      })
    }
  }

  const filtered = q
    ? items.filter(item =>
      item.insert.toLowerCase().includes(q)
      || item.label.toLowerCase().includes(q)
      || (item.detail?.toLowerCase().includes(q) ?? false)
      || item.searchText.toLowerCase().includes(q))
    : items

  // Keep menu crisp and fast
  return filtered.slice(0, 14)
}

interface Props {
  t: Translate
  items: readonly MentionItem[]
  activeIndex: number
  onHover: (index: number) => void
  onSelect: (item: MentionItem) => void
}

const GROUP_ORDER: readonly MentionGroup[] = ['harnesses', 'combos', 'threads', 'workspaces']

export function PulseMentionMenu({ t, items, activeIndex, onHover, onSelect }: Props) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-mention-idx="${activeIndex}"]`)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex])

  if (!items.length) return null

  let globalIndex = 0
  const sections: Array<{ group: MentionGroup; entries: Array<{ item: MentionItem; index: number }> }> = []
  for (const group of GROUP_ORDER) {
    const groupItems = items.filter(i => i.group === group)
    if (!groupItems.length) continue
    sections.push({
      group,
      entries: groupItems.map(item => ({ item, index: globalIndex++ })),
    })
  }

  return (
    <div
      className={css.mentionMenu}
      role="listbox"
      aria-label={t('pulse.mention.title')}
    >
      <div className={css.mentionHeader}>
        <span className={css.mentionTitle}>{t('pulse.mention.title')}</span>
        <span className={css.mentionHint}>{t('pulse.mention.hint')}</span>
      </div>
      <div ref={listRef} className={css.mentionList}>
        {sections.map(section => (
          <div key={section.group} className={css.mentionSection}>
            <div className={css.mentionGroupLabel}>{t(`pulse.mention.${section.group}`)}</div>
            {section.entries.map(({ item, index }) => {
              const active = index === activeIndex
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-mention-idx={index}
                  data-active={active || undefined}
                  className={css.mentionItem}
                  onMouseEnter={() => onHover(index)}
                  onMouseDown={e => {
                    e.preventDefault()
                    onSelect(item)
                  }}
                >
                  <span className={css.mentionIcon} aria-hidden="true">
                    {item.harness ? (
                      <HarnessModelMark harness={item.harness} model={item.model} />
                    ) : item.group === 'workspaces' ? (
                      <IconFolderOpenRegular size={14} />
                    ) : item.group === 'threads' ? (
                      <IconBranchOutlineRegular size={14} />
                    ) : (
                      <IconSparkleRegular size={14} />
                    )}
                  </span>
                  <span className={css.mentionText}>
                    <span className={css.mentionLabel}>{item.label}</span>
                    {item.detail && <span className={css.mentionDetail}>{item.detail}</span>}
                  </span>
                  <span className={css.mentionRight}>
                    {item.extraMeta && <span className={css.mentionMeta}>{item.extraMeta}</span>}
                    {item.badge && (
                      <span className={css.mentionBadge} data-tone={item.badgeTone}>
                        {item.badge}
                      </span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
