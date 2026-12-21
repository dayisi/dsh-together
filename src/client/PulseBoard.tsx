/** A project or calendar view of Orbit's task ledger, independent of the activity overlay. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconAlarmClockOutlineRegular, IconChevronDownOutlineRegular, IconFolderOpenRegular, IconRightUpOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { taskInputs } from '../pulse/tasks.ts'
import type { PulseCommand, ArchivedTask, PulseTask, PulseView, TaskArchivePage, TaskArchiveRequest } from '../pulse/protocol.ts'
import { dutyLabel } from './OrbitDuties.tsx'
import { postPulse } from './pulse-api.ts'
import { harnessDisplayName } from './PulseModelPicker.tsx'
import { ApprovalDetails, blockedReason, outstanding, taskLabel, taskSource } from './PulseTasks.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'
import ui from './PulsePages.module.css'

type Translate = (key: FederatedHarnessKey) => string
type Thread = PulseView['threads'][number]
type Group = TaskArchiveRequest['group']
const filters = ['all', 'open', 'blocked', 'completed', 'dismissed'] as const
type Filter = typeof filters[number]
const two = (value: number) => String(value).padStart(2, '0')
const day = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
const emptyPage: TaskArchivePage = { items: [], groups: [] }

// A new closed task usually moves from the live list to the first archive page. Keep the
// older pages and their cursor when the new head accounts for every addition.
function refreshArchive(old: TaskArchivePage, head: TaskArchivePage): TaskArchivePage {
  if (!head.next || old.items.length <= head.items.length) return head
  const byId = new Map(old.items.map(item => [item.task.id, item]))
  for (const item of head.items) byId.set(item.task.id, item)
  const count = (page: TaskArchivePage) => page.groups.reduce((total, g) => total + g.total, 0)
  if (count(head) - count(old) !== byId.size - old.items.length) return head
  return { ...old, groups: head.groups, items: [...byId.values()] }
}

function useArchive(t: Translate, version: number, group: Group, status: Filter, query: string) {
  const [page, setPage] = useState(emptyPage)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const request = useRef<AbortController>()
  const load = useCallback(async (before?: TaskArchiveRequest['before']) => {
    request.current?.abort()
    const controller = request.current = new AbortController()
    setLoading(true)
    setError(false)
    try {
      const result = await postPulse({ op: 'task_archive', group, query, before,
        ...(status === 'completed' || status === 'dismissed' ? { status } : {}) }, t, controller.signal)
      if (controller.signal.aborted) return
      setPage(old => before ? { ...result, groups: old.groups, items: [...old.items, ...result.items] } : refreshArchive(old, result))
    } catch (error) {
      if (!controller.signal.aborted) setError(true)
    } finally { if (!controller.signal.aborted) setLoading(false) }
  }, [group, query, status, t])
  useEffect(() => {
    setPage(emptyPage)
    setError(false)
    setLoading(false)
  }, [load])
  useEffect(() => {
    if (!version || status === 'open' || status === 'blocked') return
    const timer = setTimeout(() => void load(), query ? 180 : 0)
    return () => { clearTimeout(timer); request.current?.abort() }
  }, [load, version, status, query])
  return { page, loading, error, more: () => void load(page.next) }
}

function StatusMark({ state }: { state: PulseTask['status'] | 'verifying' | 'confirm' }) {
  return <svg className={ui.statusMark} width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {state === 'verifying' || state === 'review' ? <path d="M10 2 17 5v5q0 5-7 8-7-3-7-8V5z M7.5 10l2 2 3-4" />
      : state === 'waiting' ? <><path d="M5 3v11m0 0c0-5 10-2 10-8" /><circle cx="5" cy="16" r="1.6"/><circle cx="15" cy="4" r="1.6"/></>
      : <><circle cx="10" cy="10" r="7.6" opacity={state === 'running' || state === 'analyzing' ? .28 : 1} />
        {state === 'completed' && <path d="m6.5 10 2.5 2.6 4.7-5.8"/>}
        {(state === 'running' || state === 'analyzing') && <path d="M10 2.4a7.6 7.6 0 1 1-7.5 9"/>}
        {(state === 'queued' || state === 'confirm') && <path d="M10 5.6v4.6l3 2"/>}
        {state === 'blocked' && <path d="M10 6v5m0 3v.1"/>}
        {state === 'dismissed' && <path d="M7 10h6"/>}</>}
  </svg>
}

function progress(t: Translate, task: PulseTask, data: PulseView, prior?: string) {
  if (task.status === 'blocked' && task.reason) return blockedReason(task.reason, t)
  if (task.status === 'waiting' && prior) return `${t('pulse.task.after')} · ${prior}`
  const active = task.links.find(link => link.state === 'running')
  const live = active && data.live?.threads[active.thread]
  const tool = live?.steps.findLast(step => step.state === 'running')
  if (tool) return t('pulse.toolRunning').replace('{name}', tool.label)
  const latest = live?.text.trim().split('\n').at(-1)
  if (latest) return latest
  if (active?.verifier) return t('pulse.board.verifying')
  if (task.reason) return task.reason
  if (task.links.some(link => link.state === 'asking')) return t('pulse.workerAskBadge')
  return t(`pulse.board.${task.status}`)
}

/** The title quotes a task. Thread links and session links have separate destinations. */
export function PulseBoard({ t, data, projectNames, discuss, focus, open, request }: {
  request: (command: PulseCommand) => Promise<boolean>
  t: Translate; data: PulseView; projectNames: Map<string, string>
  discuss: (task: PulseTask, text: string) => void; focus: (thread: Thread) => void; open: (id: string) => void
}) {
  const [group, setGroup] = useState<Group>('project')
  const [filter, setFilter] = useState<Filter>('all')
  const [query, search] = useState('')
  const [collapsed, collapse] = useState(new Set<string>())
  const needle = query.trim().toLowerCase()
  const { page, loading, error, more } = useArchive(t, data.archiveVersion ?? 0, group, filter, needle)
  const entries = useMemo(() => taskInputs(data), [data.entries, data.tasks])
  const threads = useMemo(() => new Map(data.threads.map(th => [th.id, th])), [data.threads])
  const groups = useMemo(() => {
    const counts = new Map(page.groups.map(g => [g.key, { done: g.done, total: g.total }]))
    const visible: ArchivedTask[] = [...page.items]
    const keyOf = (task: PulseTask) => group === 'project' ? task.project ?? '' : day(new Date(task.updated))
    for (const task of data.tasks ?? []) {
      if (filter === 'open' ? !outstanding(task) : filter !== 'all' && task.status !== filter) continue
      const text = entries.get(task.id)?.text
      if (!text || (needle && !`${task.title ?? ''}\n${task.triggerName ?? ''}\n${text}\n${task.reason ?? ''}`.toLowerCase().includes(needle))) continue
      const key = keyOf(task)
      const count = counts.get(key) ?? { done: 0, total: 0 }
      count.total++
      if (task.status === 'completed') count.done++
      counts.set(key, count)
      visible.push({ task, text, at: task.updated })
    }
    const buckets = new Map<string, ArchivedTask[]>()
    for (const item of visible.sort((a, b) => b.task.updated - a.task.updated || b.task.id.localeCompare(a.task.id))) {
      const key = keyOf(item.task)
      const bucket = buckets.get(key) ?? []
      bucket.push(item)
      buckets.set(key, bucket)
    }
    return Array.from(buckets, ([key, items]) => ({ key, items, ...counts.get(key)! }))
  }, [data.tasks, entries, page, needle, group, filter])
  const projectLabel = (id?: string) => id ? projectNames.get(id) ?? id : t('pulse.board.unassigned')
  const row = ({ task, text }: ArchivedTask) => {
    const links = task.links.flatMap(link => threads.get(link.thread) ?? [])
    const routeName = (id: string) => {
      const route = threads.get(id)?.route
      return route ? [harnessDisplayName(route.worker), route.provider, route.model].filter(Boolean).join(' · ') : id.slice(0, 8)
    }
    const changes = task.links.flatMap((link, i) => {
      const next = task.links[i + 1]
      return link.replaced && next ? [{ from: link.thread, to: next.thread, reason: link.replaced }] : []
    })
    const date = new Date(task.updated)
    const time = `${two(date.getHours())}:${two(date.getMinutes())}`
    const evaluation = entries.get(task.id)?.evaluation && task.status === 'blocked'
    const label = evaluation ? t('pulse.route.evaluationFailed') : taskLabel(task, t)
    const verifying = task.links.some(link => link.verifier && link.state === 'running') && task.status === 'running'
    const confirming = task.confirmation === 'required' && task.status === 'blocked'
    const state = confirming ? 'confirm' : verifying ? 'verifying' : task.status
    const summary = progress(t, task, data, task.after ? entries.get(task.after)?.text : undefined)
    const source = taskSource(task, entries.get(task.id), t)
    const title = task.title || text.trim().split('\n')[0] || text
    return <li key={task.id} className={ui.task} data-task-id={task.id} data-status={state}>
      <button type="button" className={ui.discuss} onClick={() => discuss(task, text)} title={text}
        aria-label={`${t(evaluation ? 'pulse.route.editEvaluation' : 'pulse.task.discuss')} · ${title.slice(0, 100)}`}>
        <StatusMark state={state} />
        <span className={ui.taskCopy}><strong>{title}</strong><span title={summary === label ? source : summary}>{summary === label ? source : summary}</span></span>
        <span className={ui.taskWhen}><span>{label}</span><time dateTime={date.toISOString()} title={date.toLocaleString()}>
          {group === 'project' ? `${day(date).slice(5)} ${time}` : time}
        </time></span>
      </button>
      {task.links.map(l => l.duty?.why && <p key={l.thread} className={ui.changes}>{dutyLabel(l.duty, t)} · {l.duty.why}</p>)}
      {(summary !== label || group === 'time' || task.links.length > 0) && <div className={ui.links}>
        {summary !== label && <span>{source}</span>}
        {group === 'time' && <span>{projectLabel(task.project)}</span>}
        {[...new Set(task.links.flatMap(l => l.duty ? [dutyLabel(l.duty, t)] : []))].map(name => <span key={name}>{name}</span>)}
        {links.map(th => <span key={th.id} className={ui.delivery}>
          <button type="button" title={th.title} onClick={() => focus(th)} disabled={!projectNames.has(th.project)}>
            {harnessDisplayName(th.route.worker)}
          </button>
          {th.session && <button type="button" onClick={() => open(th.session!)} title={`${t('pulse.open')} · ${th.session}`}>
            · {th.session.replace(/^session-/u, '').slice(0, 8)} <IconRightUpOutlineRegular size={11} />
          </button>}
        </span>)}
      </div>}
      {confirming && <div className={ui.changes}>
        <ApprovalDetails instruction={text} mail={entries.get(task.id)?.mail} t={t} />
        <button type="button" className={css.primaryChipBtn} disabled={!task.project || !projectNames.has(task.project) || !data.rules.some(r => r.id === task.triggerId && r.enabled)}
          onClick={() => void request({ op: 'confirm_task', id: task.id })}>{t('orbit.approve')}</button>
        <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'dismiss', id: task.id })}>{t('orbit.close')}</button>
      </div>}
      {changes.length > 0 && <details className={ui.changes}>
        <summary>{t('pulse.board.reroutes')} · {changes.length}</summary>
        {changes.map(({ from, to, reason }) => <p key={from}>
          <span>{routeName(from)} → {routeName(to)}</span>{reason}
        </p>)}
      </details>}
    </li>
  }
  return <div className={css.library}><div className={css.libraryInner}>
    <div className={ui.titleRow}>
      <h1>{t('pulse.board.title')}</h1>
      <div className={css.tabStrip} role="group" aria-label={t('pulse.board.group')}>
        {(['project', 'time'] as const).map(mode => <button type="button" className={css.tabBtn} key={mode}
          aria-pressed={group === mode} onClick={() => setGroup(mode)}>{t(`pulse.board.by.${mode}`)}</button>)}
      </div>
    </div>
    <div className={ui.tools}>
      <label className={css.searchBox}><IconSearchOutlineRegular size={15} />
        <input type="search" maxLength={200} value={query} onChange={e => search(e.target.value)} placeholder={t('pulse.board.search')} aria-label={t('pulse.board.search')} />
      </label>
      <select aria-label={t('pulse.board.filter')} value={filter} onChange={e => setFilter(e.target.value as Filter)}>
        {filters.map(f => <option key={f} value={f}>{t(f === 'all' || f === 'open' ? `pulse.board.filter.${f}` : `pulse.task.${f}`)}</option>)}
      </select>
    </div>
    {groups.map(({ key, items, total, done }) => {
      const id = `${group}:${key}`
      const hidden = collapsed.has(id)
      return <section className={ui.group} key={id}>
        <button type="button" className={ui.groupTitle} aria-expanded={!hidden} onClick={() => collapse(old => {
          const next = new Set(old)
          if (hidden) next.delete(id); else next.add(id)
          return next
        })}>
          <IconChevronDownOutlineRegular size={13} />
          {group === 'project' ? <IconFolderOpenRegular size={16} /> : <IconAlarmClockOutlineRegular size={16} />}
          <strong>{group === 'project' ? projectLabel(key) : key}</strong>
          <span>{total}</span>
          <span className={ui.ratio}>{t('pulse.board.done').replace('{n}', `${done}/${total}`)}</span>
          <span className={ui.meter} aria-hidden="true"><i style={{ width: `${done / total * 100}%` }}/></span>
        </button>
        {!hidden && <ul className={ui.slab}>{items.map(row)}</ul>}
      </section>
    })}
    {!groups.length && !loading && !error && <p className={css.blank}>{t(needle || filter !== 'all' ? 'pulse.noMatch' : 'pulse.task.empty')}</p>}
    {(page.next || loading || error) && <button type="button" className={ui.more} onClick={more} disabled={loading}>
      {t(loading ? 'pulse.progress.loading' : error ? 'pulse.board.retry' : 'pulse.board.older')}
    </button>}
  </div></div>
}
