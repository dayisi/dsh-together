/** DSH + Orca streaming thinking/process disclosure and live inline worker execution cards. */
import { memo, useEffect, useMemo, useState } from 'react'
import {
  IconBranchOutlineRegular,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconCloseOutlineRegular,
  IconFolderOpenRegular,
  IconLoadingOutlineRegular,
  IconRightUpOutlineRegular,
  IconSearchOutlineRegular,
  IconStopFillRegular,
  IconThinkOutlineRegular,
  MarkdownText,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { isHarness } from '../harness-ids.ts'
import type {
  PulseLiveStep,
  PulseLiveThread,
  PulseProcessMeta,
  PulseProcessStep,
  PulseView,
} from '../pulse/protocol.ts'
import { PulseOutput } from './PulseOutput.tsx'
import { effortLabel } from './effort-label.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'

type Translate = (key: FederatedHarnessKey) => string
type Thread = PulseView['threads'][number]

export function formatDuration(ms: number): string {
  const sec = Math.max(1, Math.round(ms / 1000))
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  return rem > 0 ? `${min}m ${rem}s` : `${min}m`
}

function previewLine(text: string, streaming: boolean): string {
  const clean = text.replace(/\*\*/gu, '').trim()
  if (!clean) return ''
  const lines = clean.split(/\r?\n/u).map(l => l.trim()).filter(Boolean)
  if (!lines.length) return ''
  return streaming ? lines[lines.length - 1]! : lines[0]!
}

type StepItem = PulseLiveStep | PulseProcessStep

function stepLabel(label: string, t: Translate) {
  switch (label) {
    case 'read_route_catalog': return t('orbit.readCatalog')
    case 'research_model': return t('orbit.researchModel')
    case 'request_recommendations': return t('orbit.requestRecommendations')
    case 'recommend_routes': return t('orbit.recommendRoutes')
    default: return label
  }
}

interface ProcessProps {
  t: Translate
  running: boolean
  startedAt?: number | undefined
  durationMs?: number | undefined
  phase?: 'preparing' | 'starting' | 'thinking' | 'tool' | 'replying' | 'writing' | undefined
  reasoning?: string | undefined
  steps?: readonly StepItem[] | undefined
  model?: string | undefined
  effort?: string | undefined
  output?: string | undefined
  defaultExpanded?: boolean | undefined
  labels: {
    code: { copyLabel: string; copiedLabel: string; toolbarLabels: { codeLabel: string; wrapLabel: string; unwrapLabel: string } }
    footnotes: string
  }
}

/**
 * Collapsible DSH-native thinking & tool process row with live ticking duration,
 * shimmer sweep, streaming preview line, and expandable step timeline + reasoning.
 */
export const ProcessDisclosure = memo(function ProcessDisclosure({
  t,
  running,
  startedAt,
  durationMs,
  phase,
  reasoning = '',
  steps = [],
  model,
  effort,
  defaultExpanded = false,
  output,
  labels,
}: ProcessProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    if (!running || !startedAt) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running, startedAt])

  const elapsed = running && startedAt
    ? Math.max(1000, now - startedAt)
    : durationMs

  const activeTool = useMemo(
    () => [...steps].reverse().find(s => s.state === 'running'),
    [steps],
  )

  const hasBody = Boolean(output || reasoning.trim() || steps.length > 0)

  const headline = useMemo(() => {
    if (running) {
      const dur = elapsed ? formatDuration(elapsed) : ''
      if (activeTool) {
        const base = t('pulse.toolRunning').replace('{name}', stepLabel(activeTool.label, t))
        return dur ? `${base} · ${dur}` : base
      }
      if (phase === 'preparing' || phase === 'starting') return t('pulse.preparing')
      if (phase === 'replying') return t('pulse.replying')
      if (phase === 'writing') return dur ? `${t('pulse.writing')} ${dur}` : t('pulse.writing')
      return dur ? `${t('pulse.thinking')} · ${dur}` : t('pulse.thinking')
    }
    const dur = elapsed ? formatDuration(elapsed) : ''
    if (reasoning.trim()) {
      const base = dur ? t('pulse.thoughtFor').replace('{duration}', dur) : t('pulse.thought')
      return steps.length > 0 ? `${base} · ${t('pulse.stepsCount').replace('{n}', String(steps.length))}` : base
    }
    if (dur) {
      const base = t('pulse.workedFor').replace('{duration}', dur)
      return steps.length > 0 ? `${base} · ${t('pulse.stepsCount').replace('{n}', String(steps.length))}` : base
    }
    return steps.length > 0 ? t('pulse.stepsCount').replace('{n}', String(steps.length)) : t('pulse.thought')
  }, [running, elapsed, activeTool, phase, reasoning, steps.length, t])

  const collapsedSummary = useMemo(() => {
    if (expanded) return ''
    if (activeTool?.detail) return activeTool.detail
    const line = previewLine(reasoning, running)
    if (line) return line
    const lastStep = steps[steps.length - 1]
    if (lastStep) return [stepLabel(lastStep.label, t), lastStep.detail].filter(Boolean).join(' · ')
    return ''
  }, [expanded, activeTool, reasoning, running, steps, t])

  const metaTag = useMemo(() => {
    const parts: string[] = []
    if (model) parts.push(model)
    if (effort) parts.push(effortLabel(effort, t, effort))
    return parts.join(' · ')
  }, [model, effort, t])

  return (
    <div
      className={css.processBox}
      data-running={running || undefined}
      data-expanded={expanded || undefined}
    >
      <button
        type="button"
        className={css.processHead}
        aria-expanded={hasBody ? expanded : undefined}
        disabled={!hasBody}
        onClick={() => hasBody && setExpanded(v => !v)}
      >
        <span className={css.processLead} aria-hidden="true">
          <span className={css.processLeadIdle}>
            {running ? <IconLoadingOutlineRegular size={14} className={css.spinIcon} /> : <IconThinkOutlineRegular size={14} />}
          </span>
          {hasBody && (
            <span className={css.processLeadHover}>
              <IconChevronDownOutlineRegular size={13} className={css.processChevronInline} data-open={expanded || undefined} />
            </span>
          )}
        </span>
        <span className={css.processTitle}>{headline}</span>
        {collapsedSummary && (
          <>
            <span className={css.processDot} aria-hidden="true" />
            <span className={css.processSummary} data-streaming={running || undefined}>
              {collapsedSummary}
            </span>
          </>
        )}
        {metaTag && !collapsedSummary && <span className={css.processMetaTag}>{metaTag}</span>}
        {hasBody && (
          <IconChevronDownOutlineRegular size={13} className={css.processChevron} data-open={expanded || undefined} />
        )}
      </button>

      {expanded && hasBody && (
        <div className={css.processBody}>
          {steps.length > 0 && (
            <ol className={css.stepList}>
              {steps.map(step => (
                <li key={step.id} className={css.stepItem} data-state={step.state}>
                  <span className={css.stepStateIcon} aria-hidden="true">
                    {step.state === 'running' ? (
                      <IconLoadingOutlineRegular size={11} className={css.spinIcon} />
                    ) : step.state === 'error' ? (
                      <IconCloseOutlineRegular size={11} />
                    ) : step.kind === 'project' ? (
                      <IconFolderOpenRegular size={11} />
                    ) : step.kind === 'find' || step.kind === 'models' || step.kind === 'inspect' || step.kind === 'research' ? (
                      <IconSearchOutlineRegular size={11} />
                    ) : step.kind === 'steer' ? (
                      <IconBranchOutlineRegular size={11} />
                    ) : (
                      <IconCheckOutlineRegular size={11} />
                    )}
                  </span>
                  <span className={css.stepLabel} title={step.label}>{stepLabel(step.label, t)}</span>
                  {step.detail && <span className={css.stepDetail} title={step.detail}>{step.detail}</span>}
                </li>
              ))}
            </ol>
          )}
          {output && <PulseOutput key={output} run={output} labels={labels} t={t} />}
          {reasoning.trim() && (
            <div className={css.reasoningBody}>
              <MarkdownText text={reasoning} streaming={running} labels={labels} variant="compact" />
            </div>
          )}
        </div>
      )}
    </div>
  )
})

interface LiveWorkerCardProps {
  t: Translate
  thread: Thread
  live?: PulseLiveThread | undefined
  workspaceName?: string | undefined
  multiProject: boolean
  anchored?: boolean | undefined
  labels: ProcessProps['labels']
  focus: (thread: Thread) => void
  stop: (threadId: string) => void
  open: (sessionId: string) => void
}

/** Orca-style inline streaming execution card for an active worker thread. */
export const LiveWorkerCard = memo(function LiveWorkerCard({
  t,
  thread,
  live,
  workspaceName,
  multiProject,
  anchored,
  labels,
  focus,
  stop,
  open,
}: LiveWorkerCardProps) {
  const [bodyCollapsed, setBodyCollapsed] = useState(false)
  const started = thread.status === 'running' || thread.status === 'stopping'
  const modelText = [thread.route.worker, thread.route.model].filter(Boolean).join(' · ')

  return (
    <article
      className={css.liveWorkerCard}
      data-status={thread.status}
      data-anchored={anchored || undefined}
      data-thread-id={thread.id}
    >
      <header className={css.liveWorkerHead}>
        <button type="button" className={css.liveWorkerTitleBtn} onClick={() => focus(thread)}>
          <span className={css.liveWorkerIcon}>
            {isHarness(thread.route.worker)
              ? <HarnessModelMark harness={thread.route.worker} model={thread.route.model} />
              : <IconBranchOutlineRegular size={15} />}
          </span>
          <strong className={css.liveWorkerTitle}>{thread.title}</strong>
          {multiProject && workspaceName && <span className={css.scopeTag}>{workspaceName}</span>}
          <span className={css.statusPill} data-status={thread.status}>
            <span className={css.liveCardDot} aria-hidden="true" />
            {t(`pulse.${thread.status}`)}
          </span>
        </button>

        <div className={css.liveWorkerActions}>
          {modelText && <span className={css.liveWorkerModel}>{modelText}</span>}
          {started && (
            <Tooltip label={t(bodyCollapsed ? 'pulse.expandOutput' : 'pulse.collapseOutput')} side="top" portal>
              <button
                type="button"
                className={css.miniBtn}
                aria-label={t(bodyCollapsed ? 'pulse.expandOutput' : 'pulse.collapseOutput')}
                aria-expanded={!bodyCollapsed}
                onClick={() => setBodyCollapsed(v => !v)}
              >
                <IconChevronDownOutlineRegular size={12} className={css.processChevron} data-open={!bodyCollapsed || undefined} />
              </button>
            </Tooltip>
          )}
          {thread.status !== 'stopping' && (
            <Tooltip label={t('pulse.stop')} side="top" portal>
              <button type="button" className={css.miniBtn} aria-label={t('pulse.stop')} onClick={() => stop(thread.id)}>
                <IconStopFillRegular size={12} />
              </button>
            </Tooltip>
          )}
          {thread.session && (
            <Tooltip label={t('pulse.open')} side="top" portal>
              <button type="button" className={css.miniBtn} aria-label={t('pulse.open')} onClick={() => open(thread.session!)}>
                <IconRightUpOutlineRegular size={12} />
              </button>
            </Tooltip>
          )}
        </div>
      </header>

      {started && !bodyCollapsed && (
        <div className={css.liveWorkerBody}>
          <ProcessDisclosure
            t={t}
            running
            startedAt={live?.startedAt ?? thread.updated}
            phase={live?.phase ?? 'thinking'}
            reasoning={live?.reasoning ?? ''}
            steps={live?.steps ?? []}
            model={thread.route.model}
            effort={thread.route.effort}
            labels={labels}
          />

          {live?.text ? (
            <PulseOutput key={live.run ?? live.startedAt} run={live.run} live={live} t={t} labels={labels} />
          ) : null}
        </div>
      )}
    </article>
  )
})

/** Render settled process disclosure from a completed router or worker entry. */
export function SettledProcess({
  t,
  process,
  labels,
}: {
  t: Translate
  process: PulseProcessMeta
  labels: ProcessProps['labels']
}) {
  if (!process.output && !process.reasoning?.trim() && !process.steps?.length && !process.durationMs) return null
  return (
    <ProcessDisclosure
      t={t}
      running={false}
      output={process.output}
      durationMs={process.durationMs}
      reasoning={process.reasoning}
      steps={process.steps}
      model={process.model}
      effort={process.effort}
      labels={labels}
    />
  )
}
