/** Source configuration and recent deliveries. A delivery remains visible even if it created no task. */
import { useState, type FormEvent } from 'react'
import { IconChevronRightOutlineRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PulseCommand, PulseEntry, PulseRule, PulseTask, PulseView } from '../pulse/protocol.ts'
import type { CreateTrigger, MailBinding, TriggerSpec } from '../pulse/trigger-schema.ts'
import { postPulse } from './pulse-api.ts'
import { taskLabel } from './PulseTasks.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'
import ui from './PulsePages.module.css'
import styles from './OrbitTriggers.module.css'

type Translate = (key: FederatedHarnessKey) => string
type Kind = TriggerSpec['kind']
type Provider = MailBinding['connection']['provider']
interface Props {
  t: Translate
  data: PulseView
  projectNames: Map<string, string>
  request: (command: PulseCommand) => Promise<boolean>
  discuss: (task: PulseTask) => void
  draftEvaluation: (entry: PulseEntry) => void
}
const kinds = ['timer', 'mail', 'program'] as const
const providers = { gmail: 'Gmail', outlook: 'Outlook', imap: 'IMAP' }
const stamp = (ms: number) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const read = (form: FormData, name: string) => String(form.get(name) ?? '').trim()

function Mark({ kind }: { kind: string }) {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    {kind === 'user' ? <path d="M17.5 9.5a7 7 0 0 1-7.5 7 9 9 0 0 1-3.4-.65L2 17.5l1.4-4.25A7.5 7.5 0 1 1 17.5 9.5ZM7 8h6m-6 3h3" />
      : kind === 'system' ? <><circle cx="10" cy="10" r="3"/><path d="M10 2v2m0 12v2M2 10h2m12 0h2M4 4l1.6 1.6m8.8 8.8L16 16M4 16l1.6-1.6m8.8-8.8L16 4"/></>
      : kind === 'mail' ? <><rect x="2" y="4" width="16" height="12" rx="2.5"/><path d="m3 6 7 5 7-5"/></>
      : kind === 'program' ? <path d="m6 6-4 4 4 4m8-8 4 4-4 4M12 3 8 17"/>
      : <><circle cx="10" cy="10" r="7.6"/><path d="M10 6v4l3 2"/></>}
  </svg>
}

function TriggerForm({ t, data, request, close }: Pick<Props, 't' | 'data' | 'request'> & { close: (id?: string) => void }) {
  const [kind, choose] = useState<Kind>('timer')
  const [provider, select] = useState<Provider>('gmail')
  const [mode, setMode] = useState<CreateTrigger['mode']>('notify')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy) return
    const form = new FormData(e.currentTarget)
    const project = read(form, 'project') || undefined
    const spec: TriggerSpec = kind === 'timer' ? { kind, cron: read(form, 'cron'), zone: read(form, 'zone') }
      : kind === 'program' ? { kind, script: read(form, 'script') }
      : { kind, provider, from: read(form, 'from') || undefined, subject: read(form, 'subject') || undefined }
    const id = crypto.randomUUID()
    setBusy(true)
    if (await request({ op: 'create_trigger', id, name: read(form, 'name'), instruction: read(form, 'instruction'), project, spec, mode })) close(id)
    else { setError(true); setBusy(false) }
  }
  return <form className={styles.form} onSubmit={submit}>
    <div className={styles.choices} role="group" aria-label={t('orbit.kind')}>
      {kinds.map(k => <button type="button" key={k} aria-pressed={k === kind} onClick={() => { choose(k); setMode('notify'); setError(false) }}>
        <Mark kind={k}/>{t(`orbit.${k}`)}
      </button>)}
    </div>
    <div className={styles.fields}>
      <label>{t('orbit.name')}<input name="name" required maxLength={60} autoFocus placeholder={t(`orbit.${kind}Name`)} /></label>
      <label>{t('orbit.workspace')}<select name="project" required={mode !== 'notify'} defaultValue={data.projects.length === 1 ? data.projects[0]?.id : ''}>
        <option value="">{t(mode === 'notify' ? 'pulse.global' : 'orbit.choose')}</option>
        {data.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select></label>
    </div>
    {kind === 'timer' ? <>
      <div className={styles.fields}>
        <label>{t('orbit.cron')}<input name="cron" required maxLength={100} defaultValue="0 9 * * 1-5" spellCheck={false}/></label>
        <label>{t('orbit.zone')}<input name="zone" required maxLength={80} defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} /></label>
      </div><p>{t('orbit.cronHint')}</p>
    </> : kind === 'mail' ? <>
      <label>{t('orbit.provider')}<select value={provider} onChange={e => select(e.target.value as Provider)}>
        {Object.entries(providers).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
      </select></label>
      <div className={styles.fields}>
        <label>{t('orbit.from')}<input type="email" name="from" maxLength={254} /></label>
        <label>{t('orbit.subject')}<input name="subject" maxLength={160} /></label>
      </div><p>{t('orbit.mailHint')}</p>
    </> : <>
      <label>{t('orbit.condition')}<input name="script" required maxLength={512} spellCheck={false} defaultValue="tasks.blocked > 0 && hour >= 9" /></label>
      <p>{t('orbit.conditionHint')}</p>
    </>}
    <label>{t('orbit.instruction')}<textarea name="instruction" required maxLength={500} rows={3} placeholder={t(`orbit.${kind}Example`)} /></label>
    <label>{t('orbit.action')}<select name="mode" value={mode} onChange={e => setMode(e.target.value as CreateTrigger['mode'])}>
      <option value="notify">{t('orbit.notify')}</option><option value="confirm">{t('orbit.confirm')}</option>
      {kind !== 'mail' && <><option value="plan">{t('orbit.plan')}</option><option value="work">{t('orbit.work')}</option></>}
    </select></label>
    {mode !== 'notify' && <p>{t(mode === 'confirm' ? 'orbit.confirmHint' : 'orbit.workHint')}</p>}
    {error && <p role="alert">{t('orbit.invalid')}</p>}
    <div className={styles.actions}>
      <button type="button" className={css.ghostBtn} onClick={() => close()}>{t('orbit.cancel')}</button>
      <button type="submit" className={css.primaryChipBtn} disabled={busy}>{t(kind === 'mail' ? 'orbit.saveBind' : 'orbit.save')}</button>
    </div>
  </form>
}

function Binding({ t, rule, provider, request }: Pick<Props, 't' | 'request'> & { rule: PulseRule; provider: Provider }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy) return
    const form = new FormData(e.currentTarget)
    const connection: MailBinding['connection'] = provider === 'imap' ? { provider, host: read(form, 'host'), port: Number(read(form, 'port')),
      user: read(form, 'user'), password: String(form.get('password') ?? '') } : { provider, clientId: read(form, 'clientId'), clientSecret: read(form, 'secret') || undefined }
    e.currentTarget.reset()
    setBusy(true); setError(false); setUrl('')
    try {
      const response = await postPulse({ op: 'bind_mailbox', id: rule.id, connection }, t)
      setUrl(response.url ?? '')
      await request({ op: 'view' })
    } catch (error) { setError(true) }
    finally { setBusy(false) }
  }
  if (rule.health === 'authorizing') return <div className={styles.actions}>
    {url && <a className={css.primaryChipBtn} href={url} rel="noopener noreferrer" target="_blank">{t('orbit.authorize')} · {providers[provider]}</a>}
    <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'toggle', id: rule.id, enabled: false })}>{t('orbit.cancel')}</button>
  </div>
  if (rule.bound && rule.health !== 'auth' && rule.health !== 'cursor') return null
  return <form className={styles.form} autoComplete="off" onSubmit={submit}>
    {provider === 'imap' ? <>
      <div className={styles.fields}>
        <label>{t('orbit.host')}<input name="host" required placeholder="imap.example.com" /></label>
        <label>{t('orbit.port')}<input type="number" name="port" required min={1} max={65535} defaultValue={993} /></label>
      </div>
      <div className={styles.fields}>
        <label>{t('orbit.login')}<input name="user" required maxLength={254} /></label>
        <label>{t('orbit.password')}<input name="password" type="password" required autoComplete="new-password" maxLength={1024} /></label>
      </div>
    </> : <>
      <p>{t('orbit.oauthHint')}</p>
      <div className={styles.fields}>
        <label>{t('orbit.clientId')}<input name="clientId" required maxLength={512}/></label>
        {provider === 'gmail' && <label>{t('orbit.secret')}<input name="secret" type="password" autoComplete="new-password" maxLength={512}/></label>}
      </div>
    </>}
    {error && <p role="alert">{t('orbit.bindError')}</p>}
    <div className={styles.actions}><button type="submit" disabled={busy} className={css.primaryChipBtn}>{t('orbit.bind')} · {providers[provider]}</button></div>
  </form>
}

function health(r: PulseRule, t: Translate) {
  if (r.health) return t(`orbit.health.${r.health}`)
  if (r.fired && !r.repeat) return t('pulse.fired')
  return t(!r.enabled ? 'orbit.paused' : r.initializing ? 'orbit.syncing' : r.bound ? 'orbit.connected' : 'orbit.enabled')
}

function details(r: PulseRule, t: Translate) {
  const spec = r.spec
  if (!spec) return [r.source, r.repeat && t('pulse.repeat')].filter(Boolean).join(' · ')
  if (spec.kind === 'mail') return [providers[spec.provider], spec.from, spec.subject].filter(Boolean).join(' · ')
  if (spec.kind === 'timer') return `${spec.cron} · ${spec.zone}`
  return spec.script
}

/** @param props Authenticated local view and navigation callbacks. @returns Built-in sources, user rules and recent events. */
export function OrbitTriggers({ t, data, projectNames, request, discuss, draftEvaluation }: Props) {
  const [creating, create] = useState(false)
  const [selected, select] = useState('')
  const [deleting, remove] = useState('')
  const [count, show] = useState(20)
  const choose = (id: string) => { select(id); show(20); remove('') }
  const entries = data.entries.filter(e => e.source === 'user' || e.triggerId).reverse()
  const recent = entries.filter(e => !selected || (e.triggerId ?? 'user') === selected)
  const tasks = new Map(data.tasks?.map(task => [task.id, task]))
  const rules = new Map(data.rules.map(r => [r.id, r]))
  const eventRow = (e: PulseEntry) => {
    const rule = e.triggerId && rules.get(e.triggerId)
    const status = e.state === 'pending' && data.processing?.includes(e.id) ? 'processing' : e.state === 'notice' ? 'handled' : e.state
    const goals = (e.taskIds ?? [e.id]).flatMap(id => tasks.get(id) ?? [])
    const text = e.mail ? [e.mail.from, e.mail.subject].filter(Boolean).join(' · ') : e.text
    return <li key={e.id} className={styles.event} data-event={e.id}>
      <div className={styles.meta}>
        <span>{e.source === 'user' ? t('orbit.user') : e.source === 'system' ? t('orbit.system') : e.triggerName ?? e.source}</span>
        <time dateTime={new Date(e.at).toISOString()}>{stamp(e.at)}</time>
        <span className={styles.status} data-state={status}>{t(`orbit.event.${status}`)}</span>
      </div>
      <div className={styles.text} title={text}>{text}</div>
      {goals.map(task => <button key={task.id} type="button" className={styles.goal} onClick={() => discuss(task)}>
        <span>{task.title ?? task.scope ?? t('pulse.task.tasks')}</span> · {taskLabel(task, t)}<IconChevronRightOutlineRegular size={12}/>
      </button>)}
      {e.evaluation && e.failure && e.state === 'failed' && <p>{e.failure}</p>}
      {e.state === 'failed' && <div className={styles.actions}>
        {e.evaluation ? <button type="button" className={css.ghostBtn} onClick={() => draftEvaluation(e)}>{t('pulse.route.editEvaluation')}</button>
          : <button type="button" className={css.ghostBtn} disabled={e.automatic && (!rule || !rule.enabled)} onClick={() => void request({ op: 'retry', id: e.id })}>{t('pulse.retry')}</button>}
        <button type="button" className={css.ghostBtn} onClick={() => void request({ op: 'dismiss', id: e.id })}>{t('pulse.dismiss')}</button>
      </div>}
    </li>
  }
  const row = (r?: PulseRule, builtin: 'user' | 'system' = 'user') => {
    const id = r?.id ?? builtin, current = selected === id
    const spec = r?.spec
    const bind = spec?.kind === 'mail' && (!r?.bound || r.health === 'auth' || r.health === 'cursor')
    const last = r?.fired ?? (!r ? entries.find(e => e.source === builtin)?.at : undefined)
    const summary = r ? [details(r, t), r.project && (projectNames.get(r.project) ?? t('pulse.missing')),
      r.enabled && r.due && `${t('orbit.next')} ${stamp(r.due)}`].filter(Boolean).join(' · ') : t(builtin === 'system' ? 'orbit.systemHint' : 'orbit.alwaysHint')
    return <li key={id} data-trigger={id} data-selected={current}>
      <button className={styles.source} type="button" onClick={() => choose(current ? '' : id)} aria-expanded={current}>
        <span className={styles.mark}><Mark kind={r?.source ?? builtin}/></span>
        <span className={styles.copy}><strong>{r ? r.name ?? r.instruction : t(builtin === 'system' ? 'orbit.system' : 'orbit.user')}</strong><span>{summary}</span></span>
        <span className={styles.state}><span data-warn={!!r?.health && r.health !== 'authorizing' && r.health !== 'unbound'} data-on={!r || r.enabled && !r.health}>{r ? health(r, t) : t('orbit.always')}</span>
          {last && <time>{stamp(last)}</time>}</span>
        <IconChevronRightOutlineRegular size={14}/>
      </button>
      {current && r && <div className={styles.detail}>
        <div>{r.instruction}</div>
        <p>{[r.mode && t(`orbit.${r.mode}`), r.checked && `${t('orbit.checked')} ${stamp(r.checked)}`].filter(Boolean).join(' · ')}</p>
        {spec?.kind === 'mail' && <Binding t={t} request={request} rule={r} provider={spec.provider}/>}
        <div className={styles.actions}>
          {!bind && !(r.fired && !r.repeat) && <button className={css.ghostBtn} type="button" onClick={() => void request({ op: 'toggle', id, enabled: !r.enabled })}>{t(r.enabled ? 'pulse.pause' : 'pulse.resume')}</button>}
          <button type="button" className={deleting === id ? css.dangerBtn : css.ghostBtn} onBlur={() => remove('')} onClick={async () => {
            if (deleting !== id) return remove(id)
            if (await request({ op: 'remove', id })) choose('')
          }}><IconTrashOutlineRegular size={13}/>{t(deleting === id ? 'notes.deleteConfirm' : 'notes.delete')}</button>
        </div>
      </div>}
    </li>
  }
  return <div className={css.library}><div className={css.libraryInner}>
    <div className={ui.titleRow}><h1>{t('pulse.watches')}</h1>
      {!creating && <button className={css.primaryChipBtn} type="button" onClick={() => create(true)}>{t('orbit.new')}</button>}
    </div>
    {creating ? <TriggerForm t={t} data={data} request={request} close={id => { create(false); if (id) choose(id) }}/>
      : <ul className={ui.slab}>{row()}{row(undefined, 'system')}{[...data.rules].reverse().map(r => row(r))}</ul>}
    {!creating && <>
      <div className={ui.titleRow}><h2 className={styles.heading}>{t('orbit.history')} <span>{recent.length}</span></h2>
        {selected && <button className={css.ghostBtn} type="button" onClick={() => choose('')}>{t('orbit.all')}</button>}
      </div>
      {recent.length ? <ul className={ui.slab}>{recent.slice(0, count).map(eventRow)}</ul> : <p className={styles.empty}>{t('orbit.empty')}</p>}
      {recent.length > count && <button type="button" className={ui.more} onClick={() => show(count + 20)}>{t('pulse.board.older')}</button>}
    </>}
  </div></div>
}
