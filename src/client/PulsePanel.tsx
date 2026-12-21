/** Local cross-workspace dispatch inbox with real-time SSE streaming and DSH-native UI. */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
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
import { isPulseTimeout, PULSE_ROUTER_BUILD, PULSE_STREAM_PATH, type PulseCommand, type PulseEntry, type PulseTask, type PulseView } from '../pulse/protocol.ts'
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
function HeaderTabs({ value, onChange, label, t, liveCount }: {
  value: Page
  onChange: (next: Page) => void
  label: string
  t: Translate
  liveCount: number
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
            {key === 'threads' && liveCount > 0 && <span className={css.tabCount}>{liveCount}</span>}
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
  const evaluating = evaluationId !== null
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
  const address = evaluating ? evaluationAddress + evaluationId : reference ? `task:${reference}` : historyAddress
  const draft = workspace.drafts.get(address) ?? ''
  const write = useCallback((text: string) => {
    if (text) workspace.drafts.set(address, text)
    else workspace.drafts.delete(address)
    redraw(n => n + 1)
  }, [workspace, address])

  const activeMention = useMemo(() => {
    if (evaluating) return null
    const found = findActiveMention(draft, caret)
    if (!found || dismissedMentionAt === found.start) return null
    return found
  }, [draft, caret, dismissedMentionAt, evaluating])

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
    const previous = evaluating && workspace.drafts.get(historyAddress)
    const next = previous ? `${previous}\n${text}` : text
    if (evaluating) {
      workspace.drafts.set(historyAddress, next)
      setEvaluationId(null)
    } else write(next)
    setCaret(next.length)
    input.current?.focus()
  }, [write, evaluating, workspace, historyAddress])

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
    if (evaluating) el.setSelectionRange(el.value.length, el.value.length)
  }, [page, address, !!data, evaluating])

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
    const ok = await request(evaluating ? {
      ...(evaluationId && data?.entries.some(e => e.id === evaluationId && e.state === 'failed') && { replaces: evaluationId }),
      op: 'evaluate', id: submission.id, evaluation: t('insight.language') === 'zh' ? 'zh' : 'en', text,
    } : {
      op: 'send',
      id: submission.id,
      ...(current ? { project: current.project, thread: current.id } : {}),
      ...(reference && { task: reference }),
      text,
    })
    setSending(false)
    if (ok) {
      workspace.pending.delete(address)
      if (workspace.drafts.get(address) === draft) write('')
      if (evaluating) setEvaluationId(null)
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

  const sendLabel = t(evaluating ? 'pulse.route.sendEvaluation' : 'pulse.send')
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
              <OrbitMark size={20} />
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
          />
        </div>

        <div className={css.headerRight}>
          {page === 'feed' && data && selection && (
            <Tooltip label={t(focusOpen ? 'pulse.hideFocus' : 'pulse.showFocus')} side="bottom" portal>
              <button
                type="button"
                className={css.focusToggle}
                aria-pressed={focusOpen}
                aria-label={t(focusOpen ? 'pulse.hideFocus' : 'pulse.showFocus')}
                onClick={() => setFocusOpen(!focusOpen)}
              >
                <IconSparkleRegular size={14} />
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
            : page === 'watches' ? <OrbitTriggers t={t} data={data} projectNames={projectNames} request={request} discuss={discuss} />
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
                  <span className={css.heroMark}><OrbitMark size={40} /></span>
                  <h1>{t('pulse.hello')}</h1>
                  <p className={css.heroSub}>{t('pulse.subtitle')}</p>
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

                {evaluating && (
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
                    aria-label={t(target ? 'pulse.reply' : 'pulse.input')}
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
                    {!target && !evaluating && (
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
                    ) : !target && projects.length > 0 && empty ? (
                      <span className={css.workspaceHint}>
                        {t('pulse.workspacesConnected').replace('{n}', String(projects.length))}
                      </span>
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
                        className={css.sendBtn}
                        aria-label={sendLabel}
                        disabled={!canSend}
                        onClick={() => void send()}
                      >
                        <IconSendOutlineRegular size={16} />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              </div>

              {empty && !evaluating && (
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
  progress,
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
  progress?: PulseView['evaluationProgress']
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
  const evaluationFailed = user && e.evaluation && e.state === 'failed'
  const hasFooter = Boolean(
    e.state === 'pending'
    || e.state === 'failed'
    || e.receipts?.length
    || visibleTargets.length
    || (!user && !target && thread)
    || !user
    || user,
  )

  return (
    <article className={css.message} data-user={user} data-entry-id={e.id}>
      {!user && (
        <div className={css.sender}>
          <span className={css.senderIcon} data-worker={thread ? true : undefined}>{thread ? <Worker thread={thread} /> : <OrbitMark size={17} />}</span>
          <strong className={css.senderName}>{thread?.title ?? (e.source === 'router' ? t('pulse.brand') : e.source)}</strong>
          {thread?.route.model && <span className={css.senderModel}>{thread.route.model}</span>}
          {multiProject && thread && projectNames.get(thread.project) && (
            <span className={css.scopeTag}>{projectNames.get(thread.project)}</span>
          )}
          <time className={css.senderTime}>{time(e.at)}</time>
        </div>
      )}

      {!user && e.process && <SettledProcess t={t} process={e.process} labels={labels} />}

      {user ? (
        <div className={css.userBubble} title={time(e.at)}>{e.text}</div>
      ) : e.automatic ? <div className={css.answer} style={{ whiteSpace: 'pre-wrap' }}>{e.text}</div> : (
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
          <span>{task?.reason ? blockedReason(task.reason, t) : t('pulse.route.legacyFailure')}</span>
        </div>
      )}

      {hasFooter && (
        <div className={css.msgActions} data-user={user}>
          {e.evaluation && task?.status === 'analyzing'
            ? <small role="status" className={css.statusPill} data-status="running">
              {progress && progress.batches > 1
                ? t('pulse.route.evaluationBatch').replace('{i}', String(progress.batch)).replace('{n}', String(progress.batches))
                : t('pulse.route.evaluating')}
            </small>
            : !evaluationFailed && goals?.filter(outstanding).map(g => <TaskState key={g.id} task={g} t={t} named={goals.length > 1} />)}
          {evaluationFailed && <button type="button" className={css.receiptChip} onClick={() => draftEvaluation(e)}>
            <IconListPenOutlineRegular size={13} /> {t('pulse.route.editEvaluation')}
          </button>}
          {e.evaluation && (!user || evaluationFailed) && <button type="button" className={css.receiptChip} onClick={() => show('routes')}>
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
          {visibleTargets.map(th => (
            <button key={th.id} type="button" className={css.threadLink} onClick={() => focus(th)}>
              <Worker thread={th} />
              <span className={css.threadLinkTitle}>{th.title}</span>
              {multiProject && projectNames.get(th.project) && (
                <span className={css.scopeTag}>{projectNames.get(th.project)}</span>
              )}
              <small className={css.statusPill} data-status={th.status}>{t(`pulse.${th.status}`)}</small>
            </button>
          ))}
          {!user && !target && thread && (
            <button type="button" className={css.ghostBtn} onClick={() => focus(thread)}>{t('pulse.follow')}</button>
          )}
          {!user && !target && thread && active(thread.status) && thread.status !== 'stopping' && (
            <button type="button" className={css.ghostBtn} onClick={() => stop(thread.id)}>{t('pulse.stop')}</button>
          )}
          {!user && !target && thread?.session && (
            <button type="button" className={css.ghostBtn} onClick={() => open(thread.session!)}>
              <span>{t('pulse.open')}</span>
              <IconRightUpOutlineRegular size={13} />
            </button>
          )}
          <span className={css.hoverActions}>
            <CopyButton text={e.text} t={t} />
          </span>
        </div>
      )}
    </article>
  )
})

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
            {entries.map(e => {
              const thread = e.thread ? byId.get(e.thread) : undefined
              const anchoredThreads = anchoredByEntry.get(e.id)
              const visibleTargets = targetsByEntry.get(e.id) ?? EMPTY_THREADS
              const cwd = (e.project ? projectPaths.get(e.project) : undefined)
                ?? (thread?.project ? projectPaths.get(thread.project) : undefined)
              return (
                <MessageRow
                  key={e.id}
                  t={t}
                  entry={e}
                  progress={data.evaluationProgress?.id === e.id ? data.evaluationProgress : undefined}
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
              )
            })}
          </div>

          {/* Live Router streaming turn (thinking + find/models/inspect/research steps + streaming reply) */}
          {(data.busy || data.live?.router) && (
            <div className={css.liveRegion}>
              <article className={css.message} data-user="false" data-streaming="true">
                <div className={css.sender}>
                  <span className={css.senderIcon}><OrbitMark size={17} /></span>
                  <strong className={css.senderName}>{t('pulse.brand')}</strong>
                  <span className={css.liveTag}>{t('pulse.liveStream')}</span>
                </div>
                <ProcessDisclosure
                  t={t}
                  running
                  startedAt={data.live?.router?.startedAt}
                  phase={data.live?.router?.phase ?? 'thinking'}
                  reasoning={data.live?.router?.reasoning ?? ''}
                  steps={data.live?.router?.steps ?? []}
                  model={data.live?.router?.model ?? data.activeRouter?.name}
                  effort={data.live?.router?.effort ?? data.activeRouter?.effort}
                  labels={labels}
                />
                {data.live?.router?.replyPreview ? (
                  <div className={css.answer}>
                    <MarkdownText text={data.live.router.replyPreview} streaming labels={labels} />
                  </div>
                ) : null}
              </article>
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
