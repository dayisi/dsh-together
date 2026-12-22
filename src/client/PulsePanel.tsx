/** Local cross-workspace dispatch inbox with real-time SSE streaming and DSH-native UI. */
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import {
  IconAlarmClockOutlineRegular,
  IconBranchOutlineRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconListPenOutlineRegular,
  IconRightUpOutlineRegular,
  IconSendOutlineRegular,
  IconSparkleRegular,
  IconStopFillRegular,
  MarkdownText,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { postPulse } from './pulse-api.ts'
import { isHarness } from '../harness-ids.ts'
import { isPulseTimeout, PULSE_ROUTER_BUILD, PULSE_STREAM_PATH, type PulseCommand, type PulseEntry, type PulseLiveRouter, type PulseTask, type PulseView } from '../pulse/protocol.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import { TaskState, blockedReason, outstanding } from './PulseTasks.tsx'
import { OrbitTriggers } from './OrbitTriggers.tsx'
import { taskInputs } from '../pulse/tasks.ts'
import { PulseBoard } from './PulseBoard.tsx'
import { PulseRoutes } from './PulseRoutes.tsx'
import { PulseFocus, pickFocus } from './PulseFocus.tsx'
import { active, PulseLibrary } from './PulseLibrary.tsx'
import { buildMentionItems, findActiveMention, PulseMentionMenu, type MentionItem } from './PulseMentionMenu.tsx'
import { PulseModelPicker, PulseStrategyPicker } from './PulseModelPicker.tsx'
import { PulseGenuiSurface, type PulseGenuiBridge } from './pulse-genui.tsx'
import { LiveWorkerCard, ProcessDisclosure, SettledProcess } from './PulseProcess.tsx'
import { createPulseReadings, usePulseHistory } from './usePulseHistory.ts'
import css from './PulsePanel.module.css'

type Translate = (key: FederatedHarnessKey) => string
const evaluationAddress = '__evaluation__'
const pages = ['feed', 'tasks', 'threads', 'watches', 'notes', 'routes'] as const
type Page = typeof pages[number]
type Section = Exclude<Page, 'feed'>
type Thread = PulseView['threads'][number]
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function dayKey(at: number): string {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function formatDayDivider(at: number, t: Translate): string {
  const d = new Date(at)
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const targetDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((today - targetDay) / 86_400_000)
  const isEn = t('insight.language') === 'en'
  if (diffDays === 0) return isEn ? 'Today' : '今天'
  if (diffDays === 1) return isEn ? 'Yesterday' : '昨天'
  const sameYear = d.getFullYear() === now.getFullYear()
  return d.toLocaleDateString(isEn ? 'en-US' : 'zh-CN', sameYear
    ? { month: 'short', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' })
}

/** Highlight Orbit @mentions inside user bubbles while preserving verbatim textContent. */
function renderUserText(text: string): ReactNode {
  if (!text.includes('@')) return text
  const parts: ReactNode[] = []
  const re = /(^|[\s([{"'，。；：、])(@(?:(?:thread|ws):(?:"[^"\n]+"|[^\s@]+)|[a-z0-9_-]+(?:\/[a-z0-9._:-]+)?(?::plan)?))/giu
  let last = 0
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const prefix = match[1] ?? ''
    const token = match[2] ?? ''
    const tokenStart = match.index + prefix.length
    if (tokenStart > last) parts.push(text.slice(last, tokenStart))
    parts.push(<span key={tokenStart} className={css.inlineMention}>{token}</span>)
    last = tokenStart + token.length
  }
  if (last === 0) return text
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

function routerNotice(view: PulseView | undefined, t: Translate): string {
  if (!view) return ''
  const timeout = view.routerTimeout
  const runtime = view.routerRuntime
  if (runtime?.build !== PULSE_ROUTER_BUILD) {
    if (!view.error) return t('pulse.restartHost')
    if (timeout || isPulseTimeout(view.error)) return t('pulse.restartAfterTimeout')
  }
  if (!timeout || !runtime) return view.error ?? ''
  const phase = t(`pulse.timeoutPhase.${timeout.phase}`).replace('{step}', String(timeout.step))
  const message = timeout.kind === 'deadline' ? t('pulse.deadline') : t('pulse.upstreamTimeout')
  return message.replace('{phase}', phase).replace('{seconds}', String(Math.ceil(runtime.timeoutMs / 1000)))
}

function usePulse(t: Translate) {
  const [data, setData] = useState<PulseView>()
  const [offline, setOffline] = useState('')
  const [error, setError] = useState('')
  const [streamConnected, setStreamConnected] = useState(false)
  const generation = useRef(0)

  const applyView = useCallback((view: PulseView, fromStream: boolean, order?: number) => {
    setData(old => {
      if (!old) return view
      if (view.revision > old.revision) return view
      if (view.revision === old.revision) {
        if (fromStream || order === generation.current) {
          // Pure live tick: keep settled ledger array references stable so memoized rows don't re-render.
          return {
            ...view,
            entries: old.entries,
            threads: old.threads,
            notes: old.notes,
            rules: old.rules,
            focus: old.focus,
            tasks: old.tasks,
          }
        }
      }
      return old
    })
  }, [])

  const request = useCallback(async (command: PulseCommand) => {
    const order = ++generation.current
    try {
      const view = await postPulse(command, t)
      applyView(view, false, order)
      if (command.op !== 'view') setError('')
      else if (order === generation.current) setOffline('')
      return true
    } catch (e) {
      const message = isPulseTimeout(e) ? t('pulse.requestTimeout') : e instanceof Error ? e.message : t('pulse.error')
      if (command.op !== 'view') setError(message)
      else if (order === generation.current) setOffline(message)
      return false
    }
  }, [t, applyView])

  // Initial load + SSE real-time stream (with automatic polling fallback when SSE is unavailable).
  useEffect(() => {
    let live = true
    let pollTimer: ReturnType<typeof setTimeout> | undefined
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined
    let source: EventSource | undefined
    let sseOpen = false

    const schedulePoll = (delay: number) => {
      if (!live) return
      clearTimeout(pollTimer)
      pollTimer = setTimeout(async () => {
        if (!live) return
        if (!document.hidden && !sseOpen) await request({ op: 'view' })
        if (live && !sseOpen) schedulePoll(1800)
      }, delay)
    }

    const connectSse = () => {
      if (!live || typeof EventSource === 'undefined') {
        schedulePoll(1800)
        return
      }
      try {
        source = new EventSource(PULSE_STREAM_PATH)
        source.onopen = () => {
          if (!live) return
          sseOpen = true
          setStreamConnected(true)
          setOffline('')
          clearTimeout(pollTimer)
        }
        source.addEventListener('view', event => {
          if (!live) return
          try {
            const view: PulseView = JSON.parse((event as MessageEvent<string>).data)
            applyView(view, true)
            setOffline('')
          } catch { /* ignore malformed frame */ }
        })
        source.onerror = () => {
          if (!live) return
          sseOpen = false
          setStreamConnected(false)
          source?.close()
          source = undefined
          schedulePoll(1200)
          clearTimeout(reconnectTimer)
          reconnectTimer = setTimeout(connectSse, 4000)
        }
      } catch {
        schedulePoll(1800)
      }
    }

    void request({ op: 'view' })
    connectSse()

    return () => {
      live = false
      clearTimeout(pollTimer)
      clearTimeout(reconnectTimer)
      source?.close()
    }
  }, [request, applyView])

  return { data, request, error: error || offline, streamConnected, clear: () => { setError(''); setOffline('') } }
}

/** Drafts and reading locations survive a visit to a worker session. */
export interface PulseWorkspace {
  project?: string
  readings: ReturnType<typeof createPulseReadings>
  drafts: Map<string, string>
  pending: Map<string, { text: string; id: string }>
  /** Floating activity panel is opt-in at every viewport width. */
  focus?: boolean
}

/** Create the window's inbox and thread memory without persisting drafts. */
export function createPulseWorkspace(): PulseWorkspace {
  return { drafts: new Map(), pending: new Map(), readings: createPulseReadings() }
}

/** The Orbit glyph inherits the button's ink in every sidebar state.
 * @param props Host-provided icon size. @returns A decorative mark on the DSH 16-unit grid. */
export function OrbitMark({ size }: { size: number }) {
  return <svg className={css.orbitMark} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
    <path d="M10.08 1.8A7.28 5.55 -36 1 0 14.63 5.42" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
    <circle cx="8" cy="8" r="1.75" />
    <circle cx="13.08" cy="2.88" r="1.2" />
  </svg>
}

function Worker({ thread }: { thread: Thread }) {
  return isHarness(thread.route.worker)
    ? <HarnessModelMark harness={thread.route.worker} model={thread.route.model} />
    : <IconBranchOutlineRegular size={15} />
}

/** Compact segmented pill switcher inspired by DSH's sleek header view tabs. */
function HeaderTabs({ value, onChange, label, t, liveCount, openTaskCount }: {
  value: Page
  onChange: (next: Page) => void
  label: string
  t: Translate
  liveCount: number
  openTaskCount: number
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number
    switch (event.key) {
      case 'ArrowLeft': next = (index + pages.length - 1) % pages.length; break
      case 'ArrowRight': next = (index + 1) % pages.length; break
      case 'Home': next = 0; break
      case 'End': next = pages.length - 1; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    const list = event.currentTarget.parentElement
    const target = pages[next]
    if (!list || !target) return
    list.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next)?.focus()
    onChange(target)
  }

  return (
    <div role="tablist" aria-label={label} className={css.tabStrip}>
      {pages.map((key, index) => {
        const selected = key === value
        const tabLabel = t(key === 'feed' ? 'pulse.chat' : `pulse.${key}`)
        const badge = key === 'threads' ? liveCount : key === 'tasks' ? openTaskCount : 0
        return (
          <button
            key={key}
            id={`pulse-tab-${key}`}
            type="button"
            role="tab"
            className={css.tabBtn}
            aria-label={tabLabel}
            aria-selected={selected}
            aria-controls="pulse-page"
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(key)}
            onKeyDown={event => onKeyDown(event, index)}
          >
            <span>{tabLabel}</span>
            {badge > 0 && <span className={css.tabCount} data-live={key === 'threads' || undefined}>{badge}</span>}
          </button>
        )
      })}
    </div>
  )
}

function CopyButton({ text, t }: { text: string; t: Translate }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }
  return (
    <Tooltip label={t(copied ? 'pulse.copied' : 'pulse.copy')} side="top" portal>
      <button type="button" className={css.msgIconBtn} aria-label={t(copied ? 'pulse.copied' : 'pulse.copy')} onClick={copy}>
        {copied ? <IconCheckOutlineRegular size={13} /> : <IconCopyOutlineRegular size={13} />}
      </button>
    </Tooltip>
  )
}

/** Main panel. The cross-workspace router inbox and each explicit follow-up thread keep independent drafts. */
export function PulsePanel({ t, workspace, open, genui }: {
  t: Translate
  workspace: PulseWorkspace
  open: (id: string) => void
  genui?: PulseGenuiBridge | undefined
}) {
  const { data, request, error, clear } = usePulse(t)
  const [page, setPage] = useState<Page>('feed')
  const [evaluationId, setEvaluationId] = useState<string | null>(null)
  const fromRouting = evaluationId !== null
  const show = useCallback((next: Page) => {
    setEvaluationId(null)
    setPage(next)
  }, [])
  const [target, point] = useState('')
  const [, redraw] = useState(0)
  const [sending, setSending] = useState(false)
  const [reference, quote] = useState('')
  const [quotePreview, setQuotePreview] = useState('')
  const [caret, setCaret] = useState(0)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [dismissedMentionAt, setDismissedMentionAt] = useState<number | null>(null)
  const [dismissedServerError, setDismissedServerError] = useState('')
  const notice = routerNotice(data, t)

  useEffect(() => {
    setDismissedServerError('')
  }, [notice])

  const stageRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)

  // Keep the floating Focus rail strictly above the composer regardless of textarea auto-growth.
  useEffect(() => {
    const comp = composerRef.current
    const stage = stageRef.current
    if (!comp || !stage) return
    const syncHeight = () => {
      stage.style.setProperty('--pulse-composer-h', `${Math.ceil(comp.offsetHeight)}px`)
    }
    syncHeight()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(syncHeight)
    observer.observe(comp)
    return () => observer.disconnect()
  }, [page, data !== undefined])

  const projects = data?.projects ?? []
  const projectNames = useMemo(() => {
    const map = new Map<string, string>()
    for (const p of projects) {
      const dup = projects.some(q => p.name === q.name && p.id !== q.id)
      map.set(p.id, dup ? p.path : p.name)
    }
    return map
  }, [projects])
  const projectPaths = useMemo(() => new Map(projects.map(p => [p.id, p.path])), [projects])
  const multiProject = projects.length > 1

  const threads = data?.threads ?? []
  const byId = useMemo(() => new Map(threads.map(th => [th.id, th])), [threads])
  const current = byId.get(target)
  const entries = useMemo(() => {
    if (!data) return []
    const visible = data.entries.filter(e => e.source !== 'worker_ask' && (!e.automatic || e.source === 'router'))
    if (!target) return visible
    return visible.filter(e => e.thread === target || e.targets?.includes(target))
  }, [data?.entries, target])

  const liveThreads = useMemo(() => threads.filter(th => active(th.status)), [threads])
  const threadSummary = useMemo(() => (['running', 'queued', 'stopping'] as const).flatMap(status => {
    const count = liveThreads.filter(th => th.status === status).length
    return count ? [`${t(`pulse.${status}`)} ${count}`] : []
  }).join(' · '), [liveThreads, t])
  const activeInView = useMemo(() => {
    if (!target) return liveThreads
    return current && active(current.status) ? [current] : []
  }, [liveThreads, target, current])

  const selection = useMemo(() => data ? pickFocus(data, Date.now(), current?.project) : undefined, [
    data?.entries, data?.threads, data?.rules, data?.focus, current?.project,
  ])
  const empty = !entries.length && !target && !data?.busy && !data?.live?.router && activeInView.length === 0

  const focusOpen = Boolean(page === 'feed' && data && selection && workspace.focus)
  const quotedText = data && reference ? taskInputs(data).get(reference)?.text ?? quotePreview : quotePreview

  const setFocusOpen = useCallback((next: boolean) => {
    workspace.focus = next
    redraw(n => n + 1)
  }, [workspace])

  useEffect(() => {
    if (!focusOpen) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setFocusOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focusOpen, setFocusOpen])

  const historyAddress = target || '__router__'
  const address = fromRouting ? evaluationAddress + evaluationId : reference ? `task:${reference}` : historyAddress
  const draft = workspace.drafts.get(address) ?? ''
  const write = useCallback((text: string) => {
    if (text) workspace.drafts.set(address, text)
    else workspace.drafts.delete(address)
    redraw(n => n + 1)
  }, [workspace, address])

  const activeMention = useMemo(() => {
    if (fromRouting) return null
    const found = findActiveMention(draft, caret)
    if (!found || dismissedMentionAt === found.start) return null
    return found
  }, [draft, caret, dismissedMentionAt, fromRouting])

  const mentionItems = useMemo(
    () => (activeMention && data ? buildMentionItems(data, activeMention.query, t) : []),
    [activeMention, data, t],
  )

  useEffect(() => {
    setMentionIndex(0)
  }, [activeMention?.query, activeMention?.start])

  const applyMention = useCallback((item: MentionItem) => {
    if (!activeMention) return
    const before = draft.slice(0, activeMention.start)
    const after = draft.slice(activeMention.end)
    const insertion = `${item.insert} `
    const nextText = `${before}${insertion}${after}`
    const nextCaret = before.length + insertion.length
    write(nextText)
    setCaret(nextCaret)
    setDismissedMentionAt(null)
    requestAnimationFrame(() => {
      const el = input.current
      if (el) {
        el.focus()
        el.setSelectionRange(nextCaret, nextCaret)
      }
    })
  }, [activeMention, draft, write])

  const focus = useCallback((thread?: Thread) => {
    quote('')
    point(thread?.id ?? '')
    show('feed')
    input.current?.focus()
  }, [show])

  const draftEvaluation = useCallback((entry?: PulseEntry) => {
    const id = entry?.id ?? ''
    const key = evaluationAddress + id
    if (!workspace.drafts.has(key)) workspace.drafts.set(key, entry?.text ?? t('pulse.route.evaluationPrompt'))
    point('')
    quote('')
    setFocusOpen(false)
    setEvaluationId(id)
    setPage('feed')
  }, [workspace, t, setFocusOpen])

  const cancelEvaluation = () => {
    workspace.drafts.delete(address)
    workspace.pending.delete(address)
    setEvaluationId(null)
  }

  const discuss = (task: PulseTask, text = '') => {
    const original = data?.entries.find(e => e.id === (task.inputs?.[0] ?? task.id))
    if (original?.evaluation && task.status === 'blocked') return draftEvaluation(original)
    setFocusOpen(false)
    point('')
    quote(task.id)
    setQuotePreview(text)
    show('feed')
  }

  const stopThreadAction = useCallback((id: string) => {
    void request({ op: 'stop', id })
  }, [request])

  const fillDraftFromGenui = useCallback(async (text: string) => {
    const previous = fromRouting && workspace.drafts.get(historyAddress)
    const next = previous ? `${previous}\n${text}` : text
    if (fromRouting) {
      workspace.drafts.set(historyAddress, next)
      setEvaluationId(null)
    } else write(next)
    setCaret(next.length)
    input.current?.focus()
  }, [write, fromRouting, workspace, historyAddress])

  const sendDirectPrompt = useCallback(async (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    await request({
      op: 'send',
      id: crypto.randomUUID(),
      ...(current ? { project: current.project, thread: current.id } : {}),
      ...(reference && { task: reference }),
      text: trimmed,
    })
  }, [request, current, reference])

  useLayoutEffect(() => {
    const el = input.current
    if (!el || page !== 'feed') return
    el.focus({ preventScroll: true })
    if (fromRouting) el.setSelectionRange(el.value.length, el.value.length)
  }, [page, address, !!data, fromRouting])

  // Auto-grow textarea height smoothly up to its CSS max-height.
  useLayoutEffect(() => {
    const el = input.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }, [draft, page, empty])

  const send = async () => {
    const text = draft.trim()
    if (!text || sending || current?.status === 'stopping') return
    const item = workspace.pending.get(address)
    const submission = item?.text === text ? item : { text, id: crypto.randomUUID() }
    workspace.pending.set(address, submission)
    setSending(true)
    const ok = await request(fromRouting ? {
      op: 'trigger_system', systemEvent: 'evaluate_routes', language: t('insight.language') === 'en' ? 'en' : 'zh',
      id: submission.id, text, ...(evaluationId && { replaces: evaluationId }),
    } : {
      op: 'send', id: submission.id,
      ...(current ? { project: current.project, thread: current.id } : {}),
      ...(reference && { task: reference }),
      text,
    })
    setSending(false)
    if (ok) {
      workspace.pending.delete(address)
      if (workspace.drafts.get(address) === draft) write('')
      if (fromRouting) setEvaluationId(null)
      else quote(value => value === reference ? '' : value)
    }
  }

  const labels = useMemo(() => ({
    code: {
      copyLabel: t('pulse.copy'),
      copiedLabel: t('pulse.copied'),
      toolbarLabels: {
        codeLabel: t('pulse.code'),
        wrapLabel: t('pulse.wrap'),
        unwrapLabel: t('pulse.unwrap'),
      },
    },
    footnotes: t('pulse.footnotes'),
  }), [t])

  const intro = [
    ['sample', IconBranchOutlineRegular],
    ['timer', IconAlarmClockOutlineRegular],
    ['memory', IconListPenOutlineRegular],
  ] as const

  const sendLabel = t(fromRouting ? 'pulse.route.trigger' : 'pulse.send')
  const canSend = Boolean(draft.trim()) && !sending && current?.status !== 'stopping'
  const openTasks = data?.tasks?.filter(outstanding) ?? []
  const badgeCount = openTasks.length || selection?.liveCount || selection?.alertCount || 0
  const hasAlerts = openTasks.some(task => task.status === 'blocked') || Boolean(selection && selection.alertCount > 0 && selection.liveCount === 0)
  const hasLive = Boolean(selection && selection.liveCount > 0)

  return (
    <section className={css.panel} aria-label={t('pulse.title')}>
      <header className={css.header}>
        <div className={css.headerLeft}>
          {page === 'feed' && current ? (
            <button type="button" className={css.backBtn} onClick={() => focus()}>
              <IconChevronLeftOutlineRegular size={15} />
              <span className={css.backTitle}>{current.title}</span>
              {multiProject && projectNames.get(current.project) && (
                <span className={css.scopeTag}>{projectNames.get(current.project)}</span>
              )}
              <span className={css.statusPill} data-status={current.status}>{t(`pulse.${current.status}`)}</span>
            </button>
          ) : (
            <div className={css.brand}>
              <span className={css.brandMark}><OrbitMark size={18} /></span>
              <span className={css.brandName}>{t('pulse.brand')}</span>
            </div>
          )}
        </div>

        <div className={css.headerCenter}>
          <HeaderTabs
            value={page}
            onChange={next => { show(next); if (next !== 'feed') { point(''); quote(''); setFocusOpen(false) } }}
            label={t('pulse.title')}
            t={t}
            liveCount={liveThreads.length}
            openTaskCount={openTasks.length}
          />
        </div>

        <div className={css.headerRight}>
          {page === 'feed' && data && selection && (
            <Tooltip label={t(focusOpen ? 'pulse.hideFocus' : 'pulse.showFocus')} side="bottom" portal>
              <button
                type="button"
                className={css.focusToggle}
                aria-pressed={focusOpen}
                data-live={hasLive || undefined}
                data-alert={hasAlerts || undefined}
                aria-label={t(focusOpen ? 'pulse.hideFocus' : 'pulse.showFocus')}
                onClick={() => setFocusOpen(!focusOpen)}
              >
                {hasLive ? <span className={css.liveDot} aria-hidden="true" /> : <IconSparkleRegular size={14} />}
                <span>{t('pulse.task.activity')}</span>
                {badgeCount > 0 && (
                  <span
                    className={css.toggleBadge}
                    data-status={hasAlerts ? 'failed' : hasLive ? 'running' : undefined}
                  >
                    {badgeCount}
                  </span>
                )}
              </button>
            </Tooltip>
          )}
        </div>
      </header>

      {(error || (notice && notice !== dismissedServerError)) && (
        <div className={css.banner} role="alert" data-warning={!error && !data?.error || undefined}>
          <span>{error || notice}</span>
          <button
            type="button"
            className={css.iconBtn}
            aria-label={t('pulse.dismiss')}
            onClick={() => {
              if (error) clear()
              else setDismissedServerError(notice)
            }}
          >
            <IconCloseOutlineRegular size={14} />
          </button>
        </div>
      )}

      {!data ? (
        <div className={css.loading}>
          <OrbitMark size={26} />
        </div>
      ) : page !== 'feed' ? (
        <div key={page} id="pulse-page" role="tabpanel" aria-labelledby={`pulse-tab-${page}`} className={css.libraryWrap}>
          {page === 'tasks' ? <PulseBoard t={t} request={request} data={data} projectNames={projectNames} discuss={discuss} focus={focus} open={open} />
            : page === 'watches' ? <OrbitTriggers t={t} data={data} draftEvaluation={draftEvaluation} projectNames={projectNames} request={request} discuss={discuss} />
            : page === 'routes' ? <PulseRoutes t={t} data={data} request={request} onEvaluate={() => draftEvaluation()} />
            : <PulseLibrary
            t={t}
            page={page}
            data={data}
            projectNames={projectNames}
            request={request}
            open={open}
            focus={focus}
          />}
        </div>
      ) : (
        <div ref={stageRef} id="pulse-page" role="tabpanel" aria-labelledby="pulse-tab-feed" className={css.chatStage}>
          <div className={css.chatMain} data-empty={empty || undefined}>
            {!empty && (
              <Transcript
                key={historyAddress}
                address={historyAddress}
                readings={workspace.readings}
                t={t}
                entries={entries}
                byId={byId}
                activeInView={activeInView}
                data={data}
                target={target}
                projectNames={projectNames}
                projectPaths={projectPaths}
                multiProject={multiProject}
                labels={labels}
                genui={genui}
                draftEvaluation={draftEvaluation}
                fillDraft={fillDraftFromGenui}
                sendPrompt={sendDirectPrompt}
                request={request}
                show={show}
                focus={focus}
                stop={stopThreadAction}
                open={open}
              />
            )}

            <footer ref={composerRef} className={css.composerArea} data-hero={empty || undefined}>
              {empty && (
                <div className={css.hero}>
                  <span className={css.heroMark}><OrbitMark size={38} /></span>
                  <h1>{t('pulse.hello')}</h1>
                  <p className={css.heroSub}>{t('pulse.subtitle')}</p>
                  {((data.workers && data.workers.length > 0) || projects.length > 0) && (
                    <div className={css.heroReadiness}>
                      {data.workers && data.workers.length > 0 && (
                        <span className={css.heroEngines} aria-hidden="true">
                          {data.workers.filter(w => isHarness(w.id)).slice(0, 8).map(w => (
                            <span key={w.id} className={css.heroEngineDot} title={w.label}>
                              <HarnessModelMark harness={w.id as Parameters<typeof HarnessModelMark>[0]['harness']} />
                            </span>
                          ))}
                        </span>
                      )}
                      {projects.length > 0 && (
                        <span className={css.heroWsCount}>
                          {t('pulse.workspacesConnected').replace('{n}', String(projects.length))}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className={css.composerCard} data-focused-thread={Boolean(current) || undefined}>
                {mentionItems.length > 0 && (
                  <PulseMentionMenu
                    t={t}
                    items={mentionItems}
                    activeIndex={Math.min(mentionIndex, mentionItems.length - 1)}
                    onHover={setMentionIndex}
                    onSelect={applyMention}
                  />
                )}

                {current && (
                  <div className={css.threadContext}>
                    <span className={css.threadContextMain}>
                      <Worker thread={current} />
                      <strong className={css.threadContextTitle}>{current.title}</strong>
                      {multiProject && projectNames.get(current.project) && (
                        <span className={css.scopeTag}>{projectNames.get(current.project)}</span>
                      )}
                      <small className={css.statusPill} data-status={current.status}>{t(`pulse.${current.status}`)}</small>
                    </span>
                    <div className={css.threadContextActions}>
                      {active(current.status) && current.status !== 'stopping' && (
                        <button type="button" className={css.ghostBtn} onClick={() => stopThreadAction(current.id)}>
                          <IconStopFillRegular size={12} />
                          <span>{t('pulse.stop')}</span>
                        </button>
                      )}
                      {current.session && (
                        <button type="button" className={css.ghostBtn} onClick={() => open(current.session!)}>
                          <span>{t('pulse.open')}</span>
                          <IconRightUpOutlineRegular size={12} />
                        </button>
                      )}
                      <Tooltip label={t('pulse.unpin')} side="top" portal>
                        <button type="button" className={css.iconBtn} aria-label={t('pulse.unpin')} onClick={() => focus()}>
                          <IconCloseOutlineRegular size={14} />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                )}

                {fromRouting && (
                  <div className={css.threadContext}>
                    <span className={css.threadContextMain}>
                      <IconSparkleRegular size={14} />
                      <strong className={css.threadContextTitle}>{t('pulse.route.evaluationDraft')}</strong>
                    </span>
                    <button type="button" className={css.ghostBtn} disabled={sending} onClick={cancelEvaluation}>
                      {t('pulse.route.cancelEvaluation')}
                    </button>
                  </div>
                )}
                {reference && (
                  <div className={css.threadContext}>
                    <span className={css.threadContextMain}>
                      <IconListPenOutlineRegular size={14} />
                      <strong className={css.threadContextTitle}>{t('pulse.task.ref')} · {quotedText || reference}</strong>
                    </span>
                    <button type="button" className={css.iconBtn} aria-label={t('pulse.task.unquote')} onClick={() => quote('')}>
                      <IconCloseOutlineRegular size={14} />
                    </button>
                  </div>
                )}
                <div className={css.inputScroll}>
                  <textarea
                    ref={input}
                    rows={empty ? 2 : 1}
                    maxLength={6000}
                    disabled={sending || current?.status === 'stopping'}
                    aria-label={t(fromRouting ? 'pulse.route.evaluationDraft' : target ? 'pulse.reply' : 'pulse.input')}
                    placeholder={t(target ? 'pulse.reply' : 'pulse.input')}
                    value={draft}
                    onChange={e => {
                      write(e.target.value)
                      setCaret(e.target.selectionStart ?? e.target.value.length)
                      setDismissedMentionAt(null)
                    }}
                    onClick={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
                    onSelect={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
                    onKeyUp={e => setCaret(e.currentTarget.selectionStart ?? draft.length)}
                    onKeyDown={e => {
                      if (mentionItems.length > 0 && !e.nativeEvent.isComposing) {
                        if (e.key === 'ArrowDown') {
                          e.preventDefault()
                          setMentionIndex(i => (i + 1) % mentionItems.length)
                          return
                        }
                        if (e.key === 'ArrowUp') {
                          e.preventDefault()
                          setMentionIndex(i => (i - 1 + mentionItems.length) % mentionItems.length)
                          return
                        }
                        if (e.key === 'Enter' || e.key === 'Tab') {
                          e.preventDefault()
                          const picked = mentionItems[Math.min(mentionIndex, mentionItems.length - 1)]
                          if (picked) applyMention(picked)
                          return
                        }
                        if (e.key === 'Escape' && activeMention) {
                          e.preventDefault()
                          setDismissedMentionAt(activeMention.start)
                          return
                        }
                      }
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                  />
                </div>

                <div className={css.toolbar}>
                  <div className={css.toolbarLeft}>
                    {!target && (
                      <PulseStrategyPicker
                        t={t}
                        data={data}
                        disabled={sending}
                        request={request}
                      />
                    )}
                    {data.busy ? (
                      <span className={css.statusChip} aria-live="polite" data-status="running">
                        <span className={css.liveDot} aria-hidden="true" />
                        <span>{t('pulse.routing')} {data.step || 1}</span>
                      </span>
                    ) : !target && liveThreads.length > 0 ? (
                      <button type="button" className={css.liveChip} onClick={() => setFocusOpen(true)}>
                        {liveThreads.some(th => th.status === 'running') && <span className={css.liveDot} aria-hidden="true" />}
                        <span>{threadSummary}</span>
                      </button>
                    ) : null}
                  </div>

                  <div className={css.toolbarRight}>
                    {!target && (
                      <PulseModelPicker
                        t={t}
                        data={data}
                        disabled={sending}
                        request={request}
                      />
                    )}

                    <Tooltip label={sendLabel} side="top" portal>
                      <button
                        type="button"
                        className={css.sendBtn} data-system={fromRouting || undefined}
                        aria-label={sendLabel}
                        disabled={!canSend}
                        onClick={() => void send()}
                      >
                        {fromRouting ? <><IconSparkleRegular size={14} />{sendLabel}</> : <IconSendOutlineRegular size={16} />}
                      </button>
                    </Tooltip>
                  </div>
                </div>
              </div>

              {empty && !fromRouting && (
                <div className={css.examples}>
                  {intro.map(([k, Icon]) => (
                    <button
                      key={k}
                      type="button"
                      className={css.exampleChip}
                      disabled={Boolean(draft)}
                      onClick={() => { write(t(`pulse.${k}`)); input.current?.focus() }}
                    >
                      <Icon size={14} />
                      <span>{t(`pulse.${k}Label`)}</span>
                    </button>
                  ))}
                </div>
              )}
            </footer>
          </div>

          {focusOpen && selection && (
            <>
              <div className={css.focusScrim} aria-hidden="true" onClick={() => setFocusOpen(false)} />
              <div className={css.focusRail}>
                <PulseFocus
                  t={t}
                  data={data}
                  selection={selection}
                  projectNames={projectNames}
                  multiProject={multiProject}
                  focus={th => {
                    setFocusOpen(false)
                    focus(th)
                  }}
                  show={sec => {
                    setFocusOpen(false)
                    show(sec)
                  }}
                  open={open}
                  request={request}
                  discuss={discuss}
                  close={() => setFocusOpen(false)}
                />
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}

type LiveThreadsMap = NonNullable<PulseView['live']>['threads']

interface TranscriptLabels {
  code: { copyLabel: string; copiedLabel: string; toolbarLabels: { codeLabel: string; wrapLabel: string; unwrapLabel: string } }
  footnotes: string
}

/** Memoized per-message row so settled messages never re-render when another thread streams or user types. */
const MessageRow = memo(function MessageRow({
  t,
  entry: e,
  processing,
  goals,
  thread,
  visibleTargets,
  anchoredThreads,
  liveThreads,
  target,
  projectNames,
  cwd,
  multiProject,
  labels,
  genui,
  draftEvaluation,
  fillDraft,
  sendPrompt,
  request,
  show,
  focus,
  stop,
  open,
}: {
  t: Translate
  entry: PulseEntry
  goals?: PulseTask[] | undefined
  processing: boolean
  thread?: Thread | undefined
  visibleTargets: readonly Thread[]
  anchoredThreads?: readonly Thread[] | undefined
  liveThreads?: LiveThreadsMap | undefined
  target: string
  projectNames: Map<string, string>
  cwd?: string | undefined
  multiProject: boolean
  labels: TranscriptLabels
  genui?: PulseGenuiBridge | undefined
  draftEvaluation: (entry: PulseEntry) => void
  fillDraft: (text: string) => Promise<void>
  sendPrompt: (text: string) => Promise<void>
  request: (command: PulseCommand) => Promise<boolean>
  show: (section: Section) => void
  focus: (thread: Thread) => void
  stop: (id: string) => void
  open: (id: string) => void
}) {
  const user = e.source === 'user'
  const task = goals?.[0]
  const system = e.source === 'system'
  const isWorker = !user && !system && Boolean(thread)
  const role = user ? 'user' : system ? 'system' : isWorker ? 'worker' : 'router'
  const evaluationFailed = (system || user) && e.evaluation && e.state === 'failed'
  const activeGoals = !evaluationFailed ? (goals?.filter(outstanding) ?? []) : []
  const hasStatusMeta = Boolean(
    activeGoals.length
    || evaluationFailed
    || (e.evaluation && e.source === 'router')
    || (!evaluationFailed && task?.status === 'blocked' && task.reason)
    || (!task && e.state === 'pending')
    || (!evaluationFailed && e.state === 'failed')
    || e.receipts?.length,
  )
  const hasWorkerActions = Boolean(!user && !target && thread)
  const hasAnswerBody = Boolean(e.text.trim())

  const statusMeta = hasStatusMeta && (
    <div className={css.msgMetaRow} data-user={user}>
      {activeGoals.map(g => <TaskState key={g.id} task={g} t={t} named={goals!.length > 1} />)}
      {evaluationFailed && <button type="button" className={css.receiptChip} onClick={() => draftEvaluation(e)}>
        <IconListPenOutlineRegular size={13} /> {t('pulse.route.editEvaluation')}
      </button>}
      {e.evaluation && (e.source === 'router' || evaluationFailed) && <button type="button" className={css.receiptChip} onClick={() => show('routes')}>
        {t('pulse.route.viewEvaluation')} <IconRightUpOutlineRegular size={12} />
      </button>}
      {evaluationFailed && <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'dismiss', id: e.id })}>
        {t('pulse.route.closeEvaluation')}
      </button>}
      {!evaluationFailed && task?.status === 'blocked' && task.reason && (
        <small className={css.inlineReason} title={task.reason}>{blockedReason(task.reason, t)}</small>
      )}
      {!task && e.state === 'pending' && <small className={css.statusPill} data-status={processing ? 'running' : 'queued'}>{t(processing ? 'orbit.event.processing' : 'orbit.event.pending')}</small>}
      {!evaluationFailed && e.state === 'failed' && (
        <>
          {!task && <small className={css.statusPill} data-status="failed">{t('pulse.failed')}</small>}
          <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'retry', id: e.id })}>{t('pulse.retry')}</button>
          <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'dismiss', id: e.id })}>{t('pulse.dismiss')}</button>
        </>
      )}
      {e.receipts?.map(op => (
        <button
          key={op}
          type="button"
          className={css.receiptChip}
          onClick={() => show(
            op === 'write_config' || op === 'update_model'
              ? 'routes'
              : op === 'remember' ? 'notes'
                : op === 'stop' || op === 'steer' || op === 'manage_focus' ? 'threads' : 'watches',
          )}
        >
          <IconCheckOutlineRegular size={13} />
          <span>{t(`pulse.saved.${op}`)}</span>
        </button>
      ))}
    </div>
  )

  const dispatchedStrip = visibleTargets.length > 0 && (
    <div className={css.dispatchedRail} data-user={user}>
      {visibleTargets.map(th => (
        <button key={th.id} type="button" className={css.threadLink} onClick={() => focus(th)}>
          <span className={css.threadLinkIcon}><Worker thread={th} /></span>
          <span className={css.threadLinkTitle}>{th.title}</span>
          {multiProject && projectNames.get(th.project) && (
            <span className={css.scopeTag}>{projectNames.get(th.project)}</span>
          )}
          <small className={css.statusPill} data-status={th.status}>{t(`pulse.${th.status}`)}</small>
        </button>
      ))}
    </div>
  )

  return (
    <article
      className={css.message}
      data-user={user}
      data-role={role}
      data-entry-id={e.id}
      data-system={system || undefined}
    >
      {user ? (
        <>
          <div className={css.userBubble} title={time(e.at)}>{renderUserText(e.text)}</div>
          {anchoredThreads && anchoredThreads.length > 0 && (
            <div className={css.anchoredWorkers}>
              {anchoredThreads.map(th => (
                <LiveWorkerCard
                  key={th.id}
                  t={t}
                  thread={th}
                  live={liveThreads?.[th.id]}
                  workspaceName={projectNames.get(th.project)}
                  multiProject={multiProject}
                  anchored
                  labels={labels}
                  focus={focus}
                  stop={stop}
                  open={open}
                />
              ))}
            </div>
          )}
          {evaluationFailed && (
            <div className={css.evaluationFailure} role="status">
              <strong>{t('pulse.route.evaluationFailed')}</strong>
              <span>{task?.reason ? blockedReason(task.reason, t) : e.failure || t('pulse.route.legacyFailure')}</span>
            </div>
          )}
          {dispatchedStrip}
          {statusMeta}
          <div className={css.userFoot}>
            <time className={css.userTime}>{time(e.at)}</time>
            <CopyButton text={e.text} t={t} />
          </div>
        </>
      ) : (
        <div className={isWorker ? css.workerCard : system ? css.systemCard : css.routerTurn}>
          <div className={css.sender}>
            <span className={css.senderIcon} data-worker={isWorker || undefined} data-system={system || undefined}>
              {thread ? <Worker thread={thread} /> : system ? <IconSparkleRegular size={14} /> : <OrbitMark size={16} />}
            </span>
            {thread && !target ? (
              <button type="button" className={css.senderTitleBtn} onClick={() => focus(thread)}>
                <strong className={css.senderName}>{thread.title}</strong>
              </button>
            ) : (
              <strong className={css.senderName}>{thread?.title ?? (system ? t('orbit.system') : e.source === 'router' ? t('pulse.brand') : e.source)}</strong>
            )}
            {system && <span className={css.scopeTag}>{t(e.systemEvent === 'initialize_routes' ? 'orbit.initialize' : 'pulse.route.refresh')}</span>}
            {thread?.route.model ? (
              <span className={css.senderModel}>{thread.route.model}</span>
            ) : !system && e.process?.model ? (
              <span className={css.senderModel}>{e.process.model}</span>
            ) : null}
            {multiProject && thread && projectNames.get(thread.project) && (
              <span className={css.scopeTag}>{projectNames.get(thread.project)}</span>
            )}
            {isWorker && thread && (
              <span className={css.statusPill} data-status={thread.status}>{t(`pulse.${thread.status}`)}</span>
            )}
            <time className={css.senderTime}>{time(e.at)}</time>
          </div>

          {e.process && <SettledProcess t={t} process={e.process} labels={labels} />}

          {hasAnswerBody && (
            system || e.automatic ? (
              <div className={css.answer} data-plain="true">{e.text}</div>
            ) : (
              <PulseGenuiSurface
                bridge={genui}
                threadId={e.thread ?? 'pulse:router'}
                entryId={e.id}
                text={e.text}
                cwd={cwd}
                fillDraft={fillDraft}
                sendPrompt={sendPrompt}
                className={css.answer}
              >
                <MarkdownText text={e.text} labels={labels} />
              </PulseGenuiSurface>
            )
          )}

          {anchoredThreads && anchoredThreads.length > 0 && (
            <div className={css.anchoredWorkers}>
              {anchoredThreads.map(th => (
                <LiveWorkerCard
                  key={th.id}
                  t={t}
                  thread={th}
                  live={liveThreads?.[th.id]}
                  workspaceName={projectNames.get(th.project)}
                  multiProject={multiProject}
                  anchored
                  labels={labels}
                  focus={focus}
                  stop={stop}
                  open={open}
                />
              ))}
            </div>
          )}

          {evaluationFailed && (
            <div className={css.evaluationFailure} role="status">
              <strong>{t('pulse.route.evaluationFailed')}</strong>
              <span>{task?.reason ? blockedReason(task.reason, t) : e.failure || t('pulse.route.legacyFailure')}</span>
            </div>
          )}

          {dispatchedStrip}
          {statusMeta}

          {(hasWorkerActions || hasAnswerBody) && (
            <div className={css.msgActions} data-user="false" data-has-controls={hasWorkerActions || undefined}>
              {hasWorkerActions && thread && (
                <button type="button" className={css.ghostBtn} onClick={() => focus(thread)}>{t('pulse.follow')}</button>
              )}
              {hasWorkerActions && thread && active(thread.status) && thread.status !== 'stopping' && (
                <button type="button" className={css.ghostBtn} onClick={() => stop(thread.id)}>{t('pulse.stop')}</button>
              )}
              {hasWorkerActions && thread?.session && (
                <button type="button" className={css.ghostBtn} onClick={() => open(thread.session!)}>
                  <span>{t('pulse.open')}</span>
                  <IconRightUpOutlineRegular size={13} />
                </button>
              )}
              {hasAnswerBody && (
                <span className={css.hoverActions}>
                  <CopyButton text={e.text} t={t} />
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </article>
  )
})

function LiveRouterTurn({ t, labels, live, fallback }: {
  t: Translate
  labels: TranscriptLabels
  live: PulseLiveRouter | undefined
  fallback?: PulseView['activeRouter']
}) {
  const modelName = live?.model ?? fallback?.name
  return (
    <article className={css.message} data-user="false" data-role="router" data-streaming="true">
      <div className={css.routerTurn}>
        <div className={css.sender}>
          <span className={css.senderIcon} data-live="true"><OrbitMark size={16} /></span>
          <strong className={css.senderName}>{t('pulse.brand')}</strong>
          {modelName && <span className={css.senderModel}>{modelName}</span>}
          <span className={css.liveTag}>
            <span className={css.liveDot} aria-hidden="true" />
            {t('pulse.liveStream')}
          </span>
        </div>
        <ProcessDisclosure
          t={t}
          running
          startedAt={live?.startedAt}
          phase={live?.phase ?? 'thinking'}
          reasoning={live?.reasoning ?? ''}
          steps={live?.steps ?? []}
          model={live?.model ?? fallback?.name}
          effort={live?.effort ?? fallback?.effort}
          labels={labels}
        />
        {live?.replyPreview ? (
          <div className={css.answer}>
            <MarkdownText text={live.replyPreview} streaming labels={labels} />
          </div>
        ) : null}
      </div>
    </article>
  )
}

const EMPTY_THREADS: readonly Thread[] = []

// The composer updates on every keystroke without rebuilding the entire transcript.
const Transcript = memo(function Transcript({
  t,
  entries: history,
  address,
  readings,
  byId,
  activeInView,
  data,
  target,
  projectNames,
  projectPaths,
  multiProject,
  labels,
  genui,
  draftEvaluation,
  fillDraft,
  sendPrompt,
  request,
  show,
  focus,
  stop,
  open,
}: {
  t: Translate
  entries: PulseEntry[]
  address: string
  readings: PulseWorkspace['readings']
  byId: Map<string, Thread>
  activeInView: Thread[]
  data: PulseView
  target: string
  projectNames: Map<string, string>
  projectPaths: Map<string, string>
  multiProject: boolean
  labels: TranscriptLabels
  genui?: PulseGenuiBridge | undefined
  draftEvaluation: (entry: PulseEntry) => void
  fillDraft: (text: string) => Promise<void>
  sendPrompt: (text: string) => Promise<void>
  request: (command: PulseCommand) => Promise<boolean>
  show: (section: Section) => void
  focus: (thread: Thread) => void
  stop: (id: string) => void
  open: (id: string) => void
}) {
  const goals = useMemo(() => {
    const byEvent = new Map<string, PulseTask[]>()
    for (const task of data.tasks ?? []) for (const id of task.inputs ?? [task.id]) {
      const list = byEvent.get(id) ?? []
      list.push(task)
      byEvent.set(id, list)
    }
    return byEvent
  }, [data.tasks])
  const { list, column, visibleEntries: entries, hiddenCount, loadEarlier, atBottom, scrollToBottom } = usePulseHistory(history, address, readings)
  const liveThreads = data.live?.threads
  // Anchor each active worker thread inline at the message where it was created instead of stacking at the bottom.
  const { anchoredByEntry, unanchoredActive } = useMemo(() => {
    const anchored = new Map<string, Thread[]>()
    const unanchored: Thread[] = []
    if (!activeInView.length) return { anchoredByEntry: anchored, unanchoredActive: unanchored }
    if (target) {
      return { anchoredByEntry: anchored, unanchoredActive: activeInView }
    }
    for (const th of activeInView) {
      const anchor = entries.find(e => e.source === 'router' && e.targets?.includes(th.id))
        ?? entries.find(e => e.source === 'user' && e.targets?.includes(th.id))
      if (anchor) {
        const group = anchored.get(anchor.id)
        if (group) group.push(th)
        else anchored.set(anchor.id, [th])
      } else {
        unanchored.push(th)
      }
    }
    return { anchoredByEntry: anchored, unanchoredActive: unanchored }
  }, [activeInView, target, entries])

  const targetsByEntry = useMemo(() => {
    const map = new Map<string, readonly Thread[]>()
    if (target) return map
    const routerMentioned = new Set<string>()
    for (const e of entries) {
      if (e.source === 'router' && e.targets) {
        for (const id of e.targets) routerMentioned.add(id)
      }
    }
    const anchoredIds = new Set<string>()
    for (const group of anchoredByEntry.values()) {
      for (const th of group) anchoredIds.add(th.id)
    }
    for (const e of entries) {
      if (!e.targets?.length) continue
      const user = e.source === 'user'
      const resolved = e.targets
        .filter(id => !(user && routerMentioned.has(id)) && !anchoredIds.has(id))
        .map(id => byId.get(id))
        .filter((th): th is Thread => Boolean(th))
      if (resolved.length) map.set(e.id, resolved)
    }
    return map
  }, [entries, target, anchoredByEntry, byId])

  return (
    <>
      <div ref={list} className={css.scroller}>
        <div ref={column}>
          <div className={css.transcript}>
            {hiddenCount > 0 && (
              <div className={css.loadEarlierWrap}>
                <button type="button" className={css.loadEarlierBtn} onClick={loadEarlier}>
                  {t('pulse.loadEarlier').replace('{n}', String(hiddenCount))}
                </button>
              </div>
            )}
            {!entries.length && <p className={css.blank}>{t('pulse.noHistory')}</p>}
            {entries.map((e, index) => {
              const prev = index > 0 ? entries[index - 1] : undefined
              const showDateDivider = prev && dayKey(e.at) !== dayKey(prev.at)
              const thread = e.thread ? byId.get(e.thread) : undefined
              const anchoredThreads = anchoredByEntry.get(e.id)
              const visibleTargets = targetsByEntry.get(e.id) ?? EMPTY_THREADS
              const cwd = (e.project ? projectPaths.get(e.project) : undefined)
                ?? (thread?.project ? projectPaths.get(thread.project) : undefined)
              return (
                <Fragment key={e.id}>
                  {showDateDivider && (
                    <div className={css.dayDivider} role="separator" aria-label={formatDayDivider(e.at, t)}>
                      <span>{formatDayDivider(e.at, t)}</span>
                    </div>
                  )}
                  <MessageRow
                    t={t}
                    entry={e}
                    draftEvaluation={draftEvaluation}
                    goals={goals.get(e.id)}
                    processing={Boolean(data.processing?.includes(e.id))}
                    thread={e.source === 'router' ? undefined : thread}
                    visibleTargets={visibleTargets}
                    anchoredThreads={anchoredThreads}
                    liveThreads={anchoredThreads?.length ? liveThreads : undefined}
                    target={target}
                    projectNames={projectNames}
                    cwd={cwd}
                    multiProject={multiProject}
                    labels={labels}
                    genui={genui}
                    fillDraft={fillDraft}
                    sendPrompt={sendPrompt}
                    request={request}
                    show={show}
                    focus={focus}
                    stop={stop}
                    open={open}
                  />
                  {e.source === 'user' && e.evaluation && e.state === 'failed' && e.process && (
                    <article className={css.message} data-user="false"><SettledProcess t={t} labels={labels} process={e.process} /></article>
                  )}
                </Fragment>
              )
            })}
          </div>

          {(data.live?.router || data.busy) && (
            <div className={css.liveRegion}>
              <LiveRouterTurn t={t} labels={labels} live={data.live?.router} fallback={data.activeRouter} />
            </div>
          )}

          {/* Fallback live worker cards only for focused single-thread view or threads outside the visible page window */}
          {unanchoredActive.length > 0 && (
            <div className={css.liveWorkersStack}>
              {unanchoredActive.map(th => (
                <LiveWorkerCard
                  key={th.id}
                  t={t}
                  thread={th}
                  live={data.live?.threads?.[th.id]}
                  workspaceName={projectNames.get(th.project)}
                  multiProject={multiProject}
                  labels={labels}
                  focus={focus}
                  stop={stop}
                  open={open}
                />
              ))}
            </div>
          )}
        </div>
      </div>
      {!atBottom && (
        <div className={css.scrollBtnWrap}>
          <Tooltip label={t('pulse.scrollBottom')} side="top" portal>
            <button
              type="button"
              className={css.scrollBtn}
              aria-label={t('pulse.scrollBottom')}
              onClick={scrollToBottom}
            >
              <IconChevronDownOutlineRegular size={16} />
            </button>
          </Tooltip>
        </div>
      )}
    </>
  )
})
