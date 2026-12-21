/** Private, paged history. Excerpts are plain text, never Markdown, tool calls or embedded apps. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { IconRightUpOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PulseView, RecallHit, RecallPage, RecallRequest } from '../pulse/protocol.ts'
import type { FederatedHarnessKey } from './locales.ts'
import { postPulse } from './pulse-api.ts'
import css from './PulsePanel.module.css'

type Thread = PulseView['threads'][number]
type Translate = (key: FederatedHarnessKey) => string
interface Props {
  t: Translate
  data: PulseView
  projectNames: Map<string, string>
  open: (id: string) => void
  focus: (thread: Thread) => void
}
const roles = ['all', 'user', 'router', 'worker', 'assistant'] as const
interface Filters { query: string; project: string; thread: string; role: typeof roles[number]; from: string; to: string }
const initial: Filters = { query: '', project: '', thread: '', role: 'all', from: '', to: '' }

// Advance the calendar date, not 24 hours: a local day can cross a DST transition.
function midnight(date: string, next = false) {
  const d = new Date(`${date}T00:00:00`)
  if (next) d.setDate(d.getDate() + 1)
  return d.getTime()
}

function excerpt(text: string, query: string) {
  if (!query) return text
  const pattern = new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')})`, 'igu')
  return text.split(pattern).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)
}

function usePage(input: RecallRequest | undefined, t: Translate, delay = 0) {
  const [result, setResult] = useState<{ request: RecallRequest; page?: RecallPage; error?: string }>()
  useEffect(() => {
    if (!input) return
    const controller = new AbortController()
    const load = async () => {
      try {
        const page = await postPulse(input, t, controller.signal)
        if (!controller.signal.aborted) setResult({ request: input, page })
      } catch (error) {
        if (!controller.signal.aborted) setResult({ request: input, error: t(error instanceof Error && error.message === t('pulse.local') ? 'pulse.local' : 'pulse.history.error') })
      }
    }
    const timer = delay ? setTimeout(load, delay) : undefined
    if (!timer) void load()
    return () => { clearTimeout(timer); controller.abort() }
  }, [input, t, delay])
  return result?.request === input ? result : undefined
}

function Context({ hit, query, t }: { hit: RecallHit; query: string; t: Translate }) {
  const input = useMemo<RecallRequest>(() => ({ op: 'recall', action: 'context', ref: hit.ref,
    project: hit.project, thread: hit.thread, query: query || undefined }), [hit, query])
  const result = usePage(input, t)
  if (!result?.page) return <div role="status" className={css.itemMeta}>{result?.error ?? t('pulse.history.loading')}</div>
  return (
    <ol className={css.historyContext}>
      {result.page.items.map(item => (
        <li key={item.ref} data-match={item.ref === hit.ref || undefined}>
          <div className={css.itemMeta}>{t(`pulse.history.${item.source}`)} · {new Date(item.at).toLocaleString()}</div>
          <div className={css.historyText}>{excerpt(item.excerpt, query)}</div>
        </li>
      ))}
    </ol>
  )
}

/** @param props Thread navigation and the current workspace catalog. @returns A private search view. */
export function PulseRecall({ t, data, projectNames, open, focus }: Props) {
  const [filters, setFilters] = useState(initial)
  const [pages, setPages] = useState<string[]>([])
  const [expanded, expand] = useState('')
  const [typing, setTyping] = useState(false)
  const top = useRef<HTMLDivElement>(null)
  const { project, thread, role, from, to } = filters
  const query = filters.query.trim()
  const update = (patch: Partial<Filters>) => {
    setFilters(old => ({ ...old, ...patch }))
    setTyping(Boolean(patch.query))
    setPages([])
    expand('')
  }
  const flip = (next: string[]) => {
    setTyping(false)
    setPages(next)
    expand('')
    top.current?.scrollIntoView?.({ block: 'nearest' })
  }
  const input = useMemo<RecallRequest | undefined>(() => {
    if (from && to && from > to) return
    return {
      op: 'recall', action: 'search', limit: 10, cursor: pages.at(-1), role,
      query: query || undefined, project: project || undefined, thread: thread || undefined,
      from: from ? midnight(from) : undefined, to: to ? midnight(to, true) : undefined,
    }
  }, [pages, query, project, thread, role, from, to])
  const result = usePage(input, t, typing ? 200 : 0)
  const page = result?.page
  const coverage = page?.coverage
  const byId = useMemo(() => new Map(data.threads.map(th => [th.id, th])), [data.threads])
  return (
    <>
      <div className={css.libraryToolbar} ref={top}>
        <label className={css.searchBox}>
          <IconSearchOutlineRegular size={14} />
          <input type="search" value={filters.query} maxLength={160} placeholder={t('pulse.history.search')}
            aria-label={t('pulse.history.search')} onChange={e => update({ query: e.target.value })}
            onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) update({}) }} />
        </label>
        <div className={css.historyFilters}>
          <select aria-label={t('pulse.project')} value={project} onChange={e => update({ project: e.target.value, thread: '' })}>
            <option value="">{t('pulse.allProjects')}</option>
            {[...projectNames].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select aria-label={t('pulse.history.allThreads')} value={thread} onChange={e => update({ thread: e.target.value })}>
            <option value="">{t('pulse.history.allThreads')}</option>
            {data.threads.filter(th => !project || th.project === project).map(th => <option key={th.id} value={th.id}>{th.title}</option>)}
          </select>
          <select aria-label={t('pulse.history.all')} value={role} onChange={e => update({ role: roles[e.target.selectedIndex] ?? 'all' })}>
            {roles.map(r => <option key={r} value={r}>{t(`pulse.history.${r}`)}</option>)}
          </select>
          <div className={css.historyDates}>
            <input type="date" aria-label={t('pulse.history.from')} title={t('pulse.history.from')} value={from} onChange={e => update({ from: e.target.value })} />
            <span aria-hidden="true">–</span>
            <input type="date" aria-label={t('pulse.history.to')} title={t('pulse.history.to')} value={to} onChange={e => update({ to: e.target.value })} />
          </div>
        </div>
        <div className={css.itemFooter}>
          <div className={css.itemMeta} role="status">
            {!input ? t('pulse.history.invalid') : !result ? t('pulse.history.loading') : result.error ?? (
              <>
                {coverage?.pending ? t('pulse.history.pending').replace('{n}', String(coverage.pending)) : null}
                {coverage?.unavailable ? t('pulse.history.unavailable').replace('{n}', String(coverage.unavailable)) : null}
                {!coverage?.pending && !coverage?.unavailable && t('pulse.history.page').replace('{n}', String(pages.length + 1))}
              </>
            )}
          </div>
          <div className={css.itemActions}>
            <button className={css.ghostBtn} type="button" onClick={() => update(initial)}>{t('pulse.history.clear')}</button>
            <button className={css.ghostBtn} type="button" onClick={() => update({})}>{t('pulse.history.refresh')}</button>
          </div>
        </div>
      </div>
      {page?.items.length === 0 && <div className={css.emptyState}>{t('pulse.history.empty')}</div>}
      <div className={css.historyResults}>
        {page?.items.map(hit => {
          const th = hit.thread ? byId.get(hit.thread) : undefined
          const session = hit.session ?? th?.session
          const showing = expanded === hit.ref
          return (
            <article key={hit.ref} className={css.historyHit}>
              <div className={css.itemStaticHead}>
                <strong className={css.itemTitle}>{hit.title ?? t('pulse.history.inbox')}</strong>
                <span className={css.scopeTag}>{t(`pulse.history.${hit.source}`)}</span>
              </div>
              {showing ? <Context hit={hit} query={query} t={t} /> : <div className={css.historyText}>{excerpt(hit.excerpt, query)}</div>}
              <div className={css.itemFooter}>
                <span className={css.itemMeta}>{[hit.project && (projectNames.get(hit.project) ?? t('pulse.missing')), new Date(hit.at).toLocaleString()].filter(Boolean).join(' · ')}</span>
                <div className={css.itemActions}>
                  <button type="button" className={css.ghostBtn} aria-expanded={showing} onClick={() => expand(showing ? '' : hit.ref)}>
                    {t(showing ? 'pulse.history.collapse' : 'pulse.history.context')}
                  </button>
                  {th && projectNames.has(th.project) && <button type="button" className={css.ghostBtn} onClick={() => focus(th)}>{t('pulse.follow')}</button>}
                  {session && <button type="button" className={css.ghostBtn} onClick={() => open(session)}>{t('pulse.open')}<IconRightUpOutlineRegular size={13} /></button>}
                </div>
              </div>
            </article>
          )
        })}
      </div>
      {(pages.length > 0 || page?.nextCursor) && (
        <div className={css.historyPager}>
          <button className={css.ghostBtn} type="button" disabled={!pages.length} onClick={() => flip(pages.slice(0, -1))}>{t('pulse.history.prev')}</button>
          <span>{t('pulse.history.page').replace('{n}', String(pages.length + 1))}</span>
          <button className={css.ghostBtn} type="button" disabled={!page?.nextCursor} onClick={() => page?.nextCursor && flip([...pages, page.nextCursor])}>{t('pulse.history.next')}</button>
        </div>
      )}
    </>
  )
}
