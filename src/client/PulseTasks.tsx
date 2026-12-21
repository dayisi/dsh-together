/** Compact, actionable task list for the floating Orbit activity panel. */
import { useMemo } from 'react'
import { IconBranchOutlineRegular, IconCheckOutlineRegular, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PulseCommand, PulseEntry, PulseTask, PulseView } from '../pulse/protocol.ts'
import { hasPendingDelivery, taskInputs } from '../pulse/tasks.ts'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'

type Translate = (key: FederatedHarnessKey) => string
type Thread = PulseView['threads'][number]

/** @param props Trusted rule text and separately labelled, untrusted metadata. @returns Full details before dispatch. */
export function ApprovalDetails({ instruction, mail, t }: { instruction: string; mail?: PulseEntry['mail']; t: Translate }) {
  return <div className={css.approval}>
    {mail && <div>{t('orbit.mailSource')} · <bdi>{mail.from}</bdi> · <bdi>{mail.subject}</bdi></div>}
    <div>{t('orbit.approvedInstruction')}</div><strong>{instruction}</strong>
  </div>
}

const reasonKeys = new Map<string, FederatedHarnessKey>([
  ['这次评估未完成，已保留原设置。请检查可选模型和 Router，再重试。', 'pulse.route.legacyFailure'],
  ['Evaluation did not finish. Previous settings were kept. Check the available models and Router, then retry.', 'pulse.route.legacyFailure'],
  ['Awaiting user confirmation', 'orbit.awaiting'],
  ['Trigger routing failed', 'orbit.failure'],
  ['Stopped by user', 'pulse.task.stopReason'],
  ['Interrupted before the result could be confirmed', 'pulse.task.interruptedReason'],
  ['Prerequisite not accepted', 'pulse.task.waitReason'],
  ['Worker returned no result', 'pulse.task.noResult'],
  ['Worker did not accept input', 'pulse.task.noResult'],
  ['Worker or workspace unavailable', 'pulse.task.unavailable'],
])

/** @param reason Persisted task reason. @param t User locale. @returns A localized known failure or the original explanation. */
export function blockedReason(reason: string, t: Translate) {
  const key = reason.startsWith('Review needs a valid decision:') ? 'pulse.task.reviewError' : reasonKeys.get(reason)
  return key ? t(key) : reason
}

/** @param task Task to label. @param entry Original input if still local. @param t User locale. @returns Origin without repeating the task title. */
export function taskSource(task: PulseTask, entry: PulseEntry | undefined, t: Translate) {
  const source = entry?.source
  if (source === 'timer' || source === 'mail' || source === 'program') {
    const kind = t(`orbit.${source}`)
    return task.triggerName && task.triggerName !== task.title ? `${kind} · ${task.triggerName}` : kind
  }
  return task.triggerName ?? t('orbit.user')
}

/** @param task Ledger task. @returns Whether the task belongs in the active list and counter. */
export function outstanding(task: PulseTask) {
  return task.status !== 'completed' && task.status !== 'dismissed'
}

/** @param task Current task. @param t Locale. @returns Distinguish pending review from an independent check. */
export function taskLabel(task: PulseTask, t: Translate) {
  if (task.confirmation === 'required' && task.status === 'blocked') return t('orbit.awaiting')
  return task.links.some(l => l.verifier && l.state !== 'returned') && ['queued', 'running'].includes(task.status)
      ? t(task.status === 'queued' ? 'pulse.task.verifyQueued' : 'pulse.task.verifying') : t(`pulse.task.${task.status}`)
}

/** A completed thread can still have a task waiting for acceptance. */
export function TaskState({ task, t, named }: { task: PulseTask; t: Translate; named?: boolean }) {
  const title = named && (task.title || task.scope)
  return <span className={css.taskState} data-state={task.confirmation === 'required' && task.status === 'blocked' ? 'confirm' : task.status}>
    {title && <span className={css.goalTitle} title={title}>{title}</span>}
    {task.status === 'completed' ? <IconCheckOutlineRegular size={12} /> : <i aria-hidden="true" />}
    {taskLabel(task, t)}
  </span>
}

/** Task selection quotes the request to the Router; selecting a delivery addresses that specific thread. */
export function PulseTasks({ data, t, projectNames, focus, discuss, request }: {
  data: PulseView
  t: Translate
  projectNames: Map<string, string>
  focus: (thread: Thread) => void
  discuss: (task: PulseTask) => void
  request: (command: PulseCommand) => Promise<boolean>
}) {
  const entries = useMemo(() => taskInputs(data), [data.entries, data.tasks])
  const threads = useMemo(() => new Map(data.threads.map(th => [th.id, th])), [data.threads])
  const tasks = data.tasks ?? []
  const open = tasks.filter(outstanding).reverse()
  const done = tasks.filter(task => task.status === 'completed').sort((a, b) => b.updated - a.updated)
  const followUps = new Map<string, PulseTask>()
  for (const task of done) {
    const parent = entries.get(task.id)?.task
    if (parent && task.reason && !followUps.has(parent)) followUps.set(parent, task)
  }
  const capacity = data.capacity
  const row = (task: PulseTask) => {
    const entry = entries.get(task.id)
    if (!entry) return null
    const project = task.project ? projectNames.get(task.project) ?? task.project : undefined
    const prior = task.after && entries.get(task.after)
    const pinned = entry.thread && threads.get(entry.thread)
    const evaluation = entry.evaluation && task.status === 'blocked'
    const action = t(evaluation ? 'pulse.route.editEvaluation' : 'pulse.task.discuss')
    const retry = task.confirmation !== 'required' && !evaluation && !task.dependencyBlocked && (!task.links.length || task.retryReview)
    const followUp = task.confirmation !== 'required' && !task.dependencyBlocked && followUps.get(task.id)
    const supplement = followUp && (!task.project || task.project === followUp.project)
      && !hasPendingDelivery(task, id => threads.get(id)) && entries.get(followUp.id)
    return <li key={task.id} className={css.taskRow} data-task-id={task.id}>
      <button type="button" className={css.taskMain} onClick={() => discuss(task)} title={entry.text}
        aria-label={`${action} · ${entry.text.slice(0, 100)}`}>
        <span className={css.taskMeta}>
          {evaluation ? <span>{t('pulse.route.evaluationFailed')}</span> : <TaskState task={task} t={t} />}
          <span>{project}</span><span>{taskSource(task, entry, t)}</span>
          <time dateTime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
        </span>
        <span className={css.taskText}>{task.title ?? entry.text}</span>
        {prior && <span className={css.taskPrior}>{t('pulse.task.after')} · {prior.text}</span>}
        {task.reason && task.status === 'blocked' && task.reason !== 'Awaiting user confirmation' && <span className={css.taskReason} title={blockedReason(task.reason, t)}>{blockedReason(task.reason, t)}</span>}
        {task.status === 'completed' && task.reason && task.links.length > 0 && <span className={css.taskPrior}>{task.reason}</span>}
      </button>
      {task.links.map(l => threads.get(l.thread)).concat(!task.links.length && pinned ? [pinned] : []).map(th => th && (
        <button type="button" className={css.taskThread} key={th.id} disabled={!projectNames.has(th.project)} onClick={() => focus(th)}>
          <IconBranchOutlineRegular size={13} /><span>{th.title}</span><small>{th.route.worker}</small><IconChevronRightOutlineRegular size={12} />
        </button>
      ))}
      {task.status === 'blocked' && task.confirmation === 'required' && <ApprovalDetails instruction={entry.text} mail={entry.mail} t={t} />}
      {task.status === 'blocked' && <div className={css.taskButtons}>
        <button type="button" className={css.ghostBtn} onClick={() => discuss(task)}>{action}</button>
        {task.confirmation === 'required' && <button type="button" className={css.primaryChipBtn} disabled={!task.project || !projectNames.has(task.project) || !data.rules.some(r => r.enabled && r.id === task.triggerId)}
          onClick={() => void request({ op: 'confirm_task', id: task.id })}>{t('orbit.approve')}</button>}
        {retry && <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'retry', id: task.id })}>
          {t(task.retryReview ? 'pulse.task.retryReview' : 'pulse.retry')}
        </button>}
        <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'dismiss', id: task.id })}>{t(evaluation ? 'pulse.route.closeEvaluation' : 'orbit.close')}</button>
        {supplement && <button type="button" className={css.taskRecheck} title={supplement.text}
          onClick={() => void request({ op: 'recheck', id: task.id, supplement: supplement.id })}>
          {t('pulse.task.recheck')} · {supplement.text}
        </button>}
      </div>}
    </li>
  }
  return <>
    {capacity && <div className={css.taskLimit}>
      <span>{t('pulse.task.slots')} <b>{capacity.used} / {capacity.limit}</b></span>
      <label>{t('pulse.task.limit')}
        <select aria-label={t('pulse.task.limit')} value={data.config?.workers ?? 0}
          onChange={e => void request({ op: 'configure', workers: Number(e.target.value) })}>
          <option value={0}>{t('pulse.task.auto')} ({capacity.auto})</option>
          {Array.from({ length: 32 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </select>
      </label>
    </div>}
    <div className={css.taskBody}>
      {open.length ? <ul>{open.map(row)}</ul> : <div className={css.focusEmpty}>{t(done.length ? 'pulse.task.clear' : 'pulse.task.empty')}</div>}
      {done.length > 0 && <details className={css.finishedTasks}>
        <summary>{t('pulse.task.recent')} · {done.length}</summary>
        <ul>{done.map(row)}</ul>
      </details>}
    </div>
  </>
}
