/** Floating "what needs attention" card on the Orbit conversation page (Codex/Orca-style). */
import { useState } from 'react'
import { PulseTasks, outstanding } from './PulseTasks.tsx'
import {
  IconAlarmClockOutlineRegular,
  IconBranchOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconDeliverDocRegular,
  IconPauseOutlineRegular,
  IconPlayOutlineRegular,
  IconPinFillRegular,
  IconPinOutlineRegular,
  IconRightUpOutlineRegular,
  IconStopFillRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { isHarness } from '../harness-ids.ts'
import type { PulseCommand, PulseEntry, PulseLiveThread, PulseRule, PulseTask, PulseView } from '../pulse/protocol.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import { active } from './PulseLibrary.tsx'
import { formatDuration } from './PulseProcess.tsx'
import css from './PulsePanel.module.css'

type Thread = PulseView['threads'][number]
type Translate = (key: FederatedHarnessKey) => string
const HOUR = 3_600_000
const DAY = 86_400_000

/** Strip common Markdown syntax so output previews read as clean plain text. */
export function summarizeOutput(raw: string): { headline: string; artifacts: string[] } {
  const artifacts: string[] = []
  const seen = new Set<string>()
  for (const match of raw.matchAll(/`([^`\n]{2,64})`/gu)) {
    const token = match[1]!.trim()
    if ((/[./\\]/u.test(token) || /\.[a-z0-9]{1,8}$/iu.test(token)) && !/\s/u.test(token) && !seen.has(token)) {
      seen.add(token)
      artifacts.push(token)
      if (artifacts.length >= 2) break
    }
  }
  const clean = raw
    .replace(/```[\s\S]*?```/gu, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/^[-*+]\s+/gmu, '')
    .replace(/^\d+\.\s+/gmu, '')
    .replace(/[*_~`>]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  return { headline: clean.slice(0, 96), artifacts }
}

/** Format a compact relative label for upcoming triggers or recent completions. */
export function formatRelative(at: number, now: number, t: Translate): string {
  const diff = at - now
  const absMin = Math.round(Math.abs(diff) / 60_000)
  if (diff >= 0) {
    if (absMin <= 0) return t('pulse.soon')
    if (absMin < 60) return t('pulse.inMin').replace('{n}', String(absMin))
    const hours = Math.round(absMin / 60)
    if (hours < 24) return t('pulse.inHour').replace('{n}', String(hours))
    return new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  }
  if (absMin <= 0) return t('pulse.justNow')
  if (absMin < 60) return t('pulse.agoMin').replace('{n}', String(absMin))
  const hours = Math.round(absMin / 60)
  if (hours < 24) return t('pulse.agoHour').replace('{n}', String(hours))
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export interface FocusSelection {
  threads: Thread[]
  pinned: Thread[]
  suggested: Thread[]
  triggers: PulseRule[]
  outputs: Array<{ entry: PulseEntry; thread?: Thread; headline: string; artifacts: string[] }>
  liveCount: number
  alertCount: number
  total: number
}

/**
 * @param data Current Orbit snapshot. @param now Local clock in milliseconds.
 * @param preferredProject Workspace of the current thread. @returns Independent system, user and Router groups.
 */
export function pickFocus(data: PulseView, now = Date.now(), preferredProject?: string): FocusSelection {
  const hidden = new Set(data.focus?.hidden)
  const byId = new Map(data.threads.filter(th => !hidden.has(th.id)).map(th => [th.id, th]))
  const pinned = (data.focus?.pins ?? []).flatMap(id => byId.get(id) ?? [])
  const pins = new Set(pinned.map(th => th.id))
  const visible = [...byId.values()]
  const projectRank = (project?: string) => (preferredProject && project === preferredProject ? 0 : 1)
  const live = visible
    .filter(th => active(th.status))
    .sort((a, b) => {
      const stateRank = (s: Thread['status']) => (s === 'running' || s === 'stopping' ? 0 : 1)
      return stateRank(a.status) - stateRank(b.status) || projectRank(a.project) - projectRank(b.project) || b.updated - a.updated
    })
  const alerts = visible
    .filter(th => (th.status === 'failed' || th.status === 'interrupted') && now - th.updated < DAY)
    .sort((a, b) => projectRank(a.project) - projectRank(b.project) || b.updated - a.updated)
  const warnings = alerts.filter(th => !pins.has(th.id))
  const urgent = [...live.filter(th => !pins.has(th.id)).slice(0, Math.max(0, 4 - warnings.length)), ...warnings]
  const shown = new Set([...pins, ...urgent.map(th => th.id)])
  const rank = { high: 0, normal: 1, low: 2 }
  const suggested = (data.focus?.suggestions ?? [])
    .filter(s => s.expiresAt > now && !shown.has(s.thread))
    .sort((a, b) => rank[a.priority] - rank[b.priority] || b.updated - a.updated)
    .flatMap(s => byId.get(s.thread) ?? [])
  for (const th of suggested) shown.add(th.id)
  const freshDone = visible.filter(th => !shown.has(th.id) && th.status === 'done' && now - th.updated < 2 * HOUR)
    .sort((a, b) => b.updated - a.updated).slice(0, Math.max(0, 2 - shown.size))
  const threads = [...urgent, ...freshDone]

  const armed = data.rules
    .filter(r => r.enabled && !(r.fired && !r.repeat))
    .sort((a, b) => {
      const dueA = a.due ?? Infinity
      const dueB = b.due ?? Infinity
      return dueA - dueB || projectRank(a.project) - projectRank(b.project)
    })
  const recentFired = data.rules
    .filter(r => r.fired && !r.repeat && now - r.fired < 30 * 60_000)
    .sort((a, b) => (b.fired ?? 0) - (a.fired ?? 0))
  const triggers = [...armed, ...recentFired].slice(0, 3)

  const seenThreads = new Set<string>()
  const outputs: FocusSelection['outputs'] = []
  for (let i = data.entries.length - 1; i >= 0 && outputs.length < 3; i--) {
    const entry = data.entries[i]!
    if (entry.source !== 'worker' || entry.state !== 'notice') continue
    if (entry.thread && (hidden.has(entry.thread) || seenThreads.has(entry.thread))) continue
    const summary = summarizeOutput(entry.text)
    if (!summary.headline) continue
    if (entry.thread) seenThreads.add(entry.thread)
    const thread = entry.thread ? byId.get(entry.thread) : undefined
    outputs.push({
      entry,
      ...(thread ? { thread } : {}),
      headline: summary.headline,
      artifacts: summary.artifacts,
    })
  }

  return {
    threads, pinned, suggested,
    triggers,
    outputs,
    liveCount: live.length,
    alertCount: alerts.length,
    total: threads.length + pinned.length + suggested.length + triggers.length + outputs.length,
  }
}

function liveActivityHint(live: PulseLiveThread | undefined, now: number, t: Translate): string | undefined {
  if (!live) return undefined
  const activeStep = [...live.steps].reverse().find(s => s.state === 'running')
  const dur = formatDuration(Math.max(1000, now - live.startedAt))
  if (activeStep) return `${activeStep.label}${activeStep.detail ? ` · ${activeStep.detail}` : ''} (${dur})`
  if (live.text.trim()) return summarizeOutput(live.text).headline
  if (live.reasoning.trim()) return `${t('pulse.thinking')} · ${dur}`
  return `${t('pulse.workingFor').replace('{duration}', dur)}`
}

interface Props {
  t: Translate
  data: PulseView
  selection: FocusSelection
  projectNames: Map<string, string>
  multiProject: boolean
  focus: (thread: Thread) => void
  show: (section: 'threads' | 'watches' | 'notes') => void
  open: (sessionId: string) => void
  request: (command: PulseCommand) => Promise<boolean>
  discuss: (task: PulseTask) => void
  close: () => void
}

export function PulseFocus({ t, data, selection, projectNames, multiProject, focus, show, open, request, close, discuss }: Props) {
  const [tasks, setTasks] = useState(Boolean(data.tasks?.length))
  const count = data.tasks?.filter(outstanding).length ?? 0
  const { threads, pinned, suggested, triggers, outputs, total } = selection
  const now = Date.now()

  return (
    <aside className={css.focusCard} aria-label={t('pulse.task.activity')}>
      <div className={css.focusHead}>
        <div className={css.activitySwitch}>
          <button type="button" aria-pressed={tasks} onClick={() => setTasks(true)}>
            {t('pulse.task.tasks')}{count > 0 && <small>{count}</small>}
          </button>
          <button type="button" aria-pressed={!tasks} onClick={() => setTasks(false)}>
            {t('pulse.focus')}{total > 0 && <small>{total}</small>}
          </button>
        </div>
        <Tooltip label={t('pulse.hideFocus')} side="bottom" portal>
          <button type="button" className={css.iconBtn} aria-label={t('pulse.hideFocus')} onClick={close}>
            <IconCloseOutlineRegular size={14} />
          </button>
        </Tooltip>
      </div>

      {tasks ? <PulseTasks data={data} t={t} request={request} projectNames={projectNames} focus={focus} discuss={discuss} /> : (
      <div className={css.focusBody}>
        {total === 0 && (
          <div className={css.focusEmpty}>{t('pulse.focusEmpty')}</div>
        )}

        {([
          ['pulse.threads', threads], ['pulse.focus.pinned', pinned], ['pulse.focus.suggested', suggested],
        ] as const).map(([label, items]) => items.length > 0 && (
          <section key={label} className={css.focusSection}>
            <button type="button" className={css.focusSectionHead} onClick={() => show('threads')}>
              <span>{t(label)}</span>
              <span className={css.focusSectionCount}>{items.length}</span>
              <IconChevronRightOutlineRegular size={12} />
            </button>
            {items.map(th => {
              const pinnedHere = label === 'pulse.focus.pinned'
              const suggestion = data.focus?.suggestions.find(s => s.thread === th.id && s.expiresAt > now)
              const pinLabel = t(pinnedHere ? 'pulse.focus.unpin' : 'pulse.focus.pin')
              const liveInfo = data.live?.threads?.[th.id]
              const activity = active(th.status) ? liveActivityHint(liveInfo, now, t) : undefined
              const model = th.route.model || th.route.worker
              const ws = multiProject ? projectNames.get(th.project) : undefined
              return (
                <div key={th.id} className={css.focusRowWrap} data-active={active(th.status) || undefined}>
                  <button type="button" className={css.focusRow} disabled={!projectNames.has(th.project)} onClick={() => focus(th)}>
                    <span className={css.focusRowIcon}>
                      {isHarness(th.route.worker)
                        ? <HarnessModelMark harness={th.route.worker} model={th.route.model} />
                        : <IconBranchOutlineRegular size={14} />}
                    </span>
                    <span className={css.focusRowText}>
                      <span className={css.focusRowPrimary}>{th.title}</span>
                      <span className={css.focusRowMeta}>
                        <span className={css.dot} data-status={th.status} aria-hidden="true" />
                        <span>{t(`pulse.${th.status}`)}</span>
                        {ws && <span>· {ws}</span>}
                        {model && <span>· {model}</span>}
                      </span>
                      {suggestion && (
                        <span className={css.focusReason}>
                          {label !== 'pulse.focus.suggested' && <span>{t('pulse.focus.suggested')} · </span>}
                          {suggestion.reason}
                          <small>{t(`pulse.focus.${suggestion.priority}`)} · {t('pulse.focus.expires').replace('{time}', new Date(suggestion.expiresAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</small>
                        </span>
                      )}
                      {activity && <span className={css.focusLiveSnippet}>{activity}</span>}
                    </span>
                  </button>
                  <div className={css.focusRowTools}>
                    <Tooltip label={pinLabel} side="top" portal>
                      <button type="button" className={css.miniBtn} aria-label={pinLabel} onClick={() => void request({ op: 'focus', thread: th.id, action: pinnedHere ? 'unpin' : 'pin' })}>
                        {pinnedHere ? <IconPinFillRegular size={13} /> : <IconPinOutlineRegular size={13} />}
                      </button>
                    </Tooltip>
                    {!pinnedHere && (
                      <Tooltip label={t('pulse.focus.hide')} side="top" portal>
                        <button type="button" className={css.miniBtn} aria-label={t('pulse.focus.hide')} onClick={() => void request({ op: 'focus', thread: th.id, action: 'hide' })}>
                          <IconCloseOutlineRegular size={12} />
                        </button>
                      </Tooltip>
                    )}
                    {active(th.status) && th.status !== 'stopping' && (
                      <Tooltip label={t('pulse.stop')} side="top" portal>
                        <button type="button" className={css.miniBtn} aria-label={t('pulse.stop')} onClick={() => void request({ op: 'stop', id: th.id })}>
                          <IconStopFillRegular size={12} />
                        </button>
                      </Tooltip>
                    )}
                    {th.session && (
                      <Tooltip label={t('pulse.open')} side="top" portal>
                        <button type="button" className={css.miniBtn} aria-label={t('pulse.open')} onClick={() => open(th.session!)}>
                          <IconRightUpOutlineRegular size={12} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>
              )
            })}
          </section>
        ))}

        {triggers.length > 0 && (
          <section className={css.focusSection}>
            <button type="button" className={css.focusSectionHead} onClick={() => show('watches')}>
              <span>{t('pulse.watches')}</span>
              <span className={css.focusSectionCount}>{triggers.length}</span>
              <IconChevronRightOutlineRegular size={12} />
            </button>
            {triggers.map(r => {
              const threadTitle = r.thread ? data.threads.find(th => th.id === r.thread)?.title : undefined
              const meta = r.fired && !r.repeat
                ? t('pulse.fired')
                : r.due
                  ? formatRelative(r.due, now, t)
                  : threadTitle ?? (r.repeat ? t('pulse.repeat') : r.source)
              return (
                <div key={r.id} className={css.focusRowWrap}>
                  <button type="button" className={css.focusRow} onClick={() => show('watches')}>
                    <span className={css.focusRowIcon}><IconAlarmClockOutlineRegular size={14} /></span>
                    <span className={css.focusRowText}>
                      <span className={css.focusRowPrimary}>{r.name ?? r.instruction}</span>
                      <span className={css.focusRowMeta}>
                        <span>{meta}</span>
                        {r.repeat && !r.spec && <span>· {t('pulse.repeat')}</span>}
                      </span>
                    </span>
                  </button>
                  {!(r.fired && !r.repeat) && !(r.spec?.kind === 'mail' && (!r.bound || r.health === 'auth' || r.health === 'cursor')) && (
                    <div className={css.focusRowTools}>
                      <Tooltip label={t(r.enabled ? 'pulse.pause' : 'pulse.resume')} side="top" portal>
                        <button
                          type="button"
                          className={css.miniBtn}
                          aria-label={t(r.enabled ? 'pulse.pause' : 'pulse.resume')}
                          onClick={() => void request({ op: 'toggle', id: r.id, enabled: !r.enabled })}
                        >
                          {r.enabled ? <IconPauseOutlineRegular size={12} /> : <IconPlayOutlineRegular size={12} />}
                        </button>
                      </Tooltip>
                    </div>
                  )}
                </div>
              )
            })}
          </section>
        )}

        {outputs.length > 0 && (
          <section className={css.focusSection}>
            <div className={css.focusSectionLabel}>
              <span>{t('pulse.outputs')}</span>
              <span className={css.focusSectionCount}>{outputs.length}</span>
            </div>
            {outputs.map(({ entry, thread, headline, artifacts }) => (
              <div key={entry.id} className={css.focusRowWrap}>
                <button type="button" className={css.focusRow} disabled={!thread} onClick={() => thread && focus(thread)}>
                  <span className={css.focusRowIcon}><IconDeliverDocRegular size={14} /></span>
                  <span className={css.focusRowText}>
                    <span className={css.focusRowPrimary}>{headline}</span>
                    <span className={css.focusRowMeta}>
                      {thread && <span className={css.focusMetaTitle}>{thread.title}</span>}
                      <span>{formatRelative(entry.at, now, t)}</span>
                    </span>
                    {artifacts.length > 0 && (
                      <span className={css.focusArtifacts}>
                        {artifacts.map(a => <code key={a}>{a}</code>)}
                      </span>
                    )}
                  </span>
                </button>
                {thread?.session && (
                  <div className={css.focusRowTools}>
                    <Tooltip label={t('pulse.open')} side="top" portal>
                      <button type="button" className={css.miniBtn} aria-label={t('pulse.open')} onClick={() => open(thread.session!)}>
                        <IconRightUpOutlineRegular size={12} />
                      </button>
                    </Tooltip>
                  </div>
                )}
              </div>
            ))}
          </section>
        )}
      </div>
      )}
    </aside>
  )
}
