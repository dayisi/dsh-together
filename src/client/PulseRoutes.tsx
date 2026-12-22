/** The library previews every Worker strategy without activating it. Orders never ride the chat stream. */
import { useEffect, useRef, useState } from 'react'
import { IconChevronDownOutlineRegular, IconSearchOutlineRegular, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { isHarness } from '../harness-ids.ts'
import { MODEL_INSIGHT_METRICS } from '../model-insights.ts'
import type { PulseCommand, PulseRoute, PulseView, RouteCandidate, RoutingPage, StrategyEdit } from '../pulse/protocol.ts'
import { activeStrategy, routeKey, strategyList } from '../pulse/route-policy.ts'
import { OrbitDuties, dutyLabel } from './OrbitDuties.tsx'
import { effortLabel } from './effort-label.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import { harnessDisplayName, PulseModelPicker } from './PulseModelPicker.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import { postPulse } from './pulse-api.ts'
import css from './PulsePanel.module.css'
import ui from './PulsePages.module.css'

type Translate = (key: FederatedHarnessKey) => string
type Request = (command: PulseCommand) => Promise<boolean>
type Strategy = ReturnType<typeof strategyList>[number]
type Edit = (edit: StrategyEdit) => Promise<boolean>
const actions = ['auto', 'prefer', 'exclude'] as const
const label = (p: Strategy, t: Translate) => p.name ?? t(`pulse.strategy.${p.base}`)
const identity = ({ worker, model, provider }: PulseRoute) => ({ worker, ...(model && { model }), ...(provider && { provider }) })

function Insight({ candidate: c, t }: { candidate: RouteCandidate; t: Translate }) {
  const info = c.info
  const lang = t('insight.language') === 'zh' ? 'zh' : 'en'
  const count = (n?: number) => n?.toLocaleString(lang) ?? '—'
  const text = info?.description?.[lang] ?? info?.summary
  return <div className={ui.insight}>
    <p>{[info?.publisher?.[lang], info?.canonical ?? info?.resolvedModel, text || t('insight.unlisted')].filter(Boolean).join(' · ')}</p>
    <dl className={ui.metrics}>{MODEL_INSIGHT_METRICS.map(metric => {
      const rank = info?.ranks?.find(r => r.metric === metric)
      return <div key={metric}><dt>{t(`insight.${metric}`)}</dt>
        <dd>{rank ? `#${rank.rank} / ${rank.total}` : '—'}</dd>
        {rank && <dt>{[rank.value, rank.date].filter(v => v !== undefined).join(' · ')}</dt>}
      </div>
    })}</dl>
    <dl className={ui.details}>
      <div><dt>{t('insight.context')}</dt><dd>{count(info?.context)}</dd></div>
      <div><dt>{t('insight.output')}</dt><dd>{count(info?.output)}</dd></div>
      <div><dt>{t('pulse.route.pricing')}</dt><dd>{info?.price ? `$${info.price.input} / $${info.price.output}` : t('insight.noPrice')}</dd></div>
      {info?.costRank && <div><dt>{t('pulse.route.priceRank')}</dt><dd>#{info.costRank} / {info.pricedModels}</dd></div>}
    </dl>
    {!!info?.tags?.length && <p>{info.tags.join(' · ')}</p>}
    {info?.benchmarkNote && <p>{info.benchmarkNote}</p>}
  </div>
}

function Evidence({ page, t }: { page: RoutingPage; t: Translate }) {
  const init = page.initialization
  if (!init) return null
  const state = init.state === 'fallback' ? 'fallbackOrder' : init.state
  const date = init.catalogDate ?? page.catalogDate
  const status = [t(`pulse.route.${state}`), init.model, init.updated && new Date(init.updated).toLocaleString(t('insight.language')),
    [t('pulse.route.catalog'), date?.slice(0, 10)].filter(Boolean).join(' '), init.web && t('pulse.route.web')].filter(Boolean).join(' · ')
  return <div className={ui.evidence}>
    <span role="status">{status}</span>
    {init.stale && <span className={ui.warning}> {t('pulse.route.stale')}</span>}
    {!!init.sources?.length && <details><summary>{t('pulse.route.web')} · {init.sources.length}</summary>
      {init.sources.map((source, i) => <a key={i} href={source.url} target="_blank" rel="noreferrer noopener">{source.title}</a>)}
    </details>}
  </div>
}

function Library({ t, profiles, selected, active, pick, edit, disabled }: {
  t: Translate; profiles: Strategy[]; selected: Strategy; active: string; pick: (id: string) => void; edit: Edit; disabled: boolean
}) {
  const [form, setForm] = useState<'create' | 'rename' | 'copy' | 'remove'>()
  const [name, setName] = useState('')
  const [source, setSource] = useState('balanced')
  const { id, enabled } = selected
  const last = enabled && profiles.filter(p => p.enabled).length === 1
  const naming = form === 'create' || form === 'rename'
  const trimmed = name.trim()
  const taken = naming && (!!trimmed && (['智能', '均衡', '高效'].includes(trimmed) || profiles.some(p =>
    (form === 'create' || p.id !== id) && (p.name ?? p.id).toLowerCase() === trimmed.toLowerCase())))
  const submit = async () => {
    if (!form || disabled || taken || (naming && !trimmed)) return
    const next = form === 'create' ? crypto.randomUUID() : id
    const ok = await edit(form === 'create' ? { action: form, id: next, name: trimmed, source }
      : form === 'rename' ? { action: form, id, name: trimmed }
        : form === 'copy' ? { action: form, id, source } : { action: form, id })
    if (ok) {
      setForm(undefined)
      if (form === 'create') pick(next)
      if (form === 'remove') pick('')
    }
  }
  return <section className={ui.setting}>
    <div className={ui.settingRow}>
      <h2>{t('pulse.route.worker')}</h2>
      <button type="button" className={css.ghostBtn} disabled={disabled || profiles.length >= 35}
        onClick={() => { setName(''); setSource('balanced'); setForm('create') }}>＋ {t('pulse.route.create')}</button>
    </div>
    <div className={ui.profileTabs} role="group" aria-label={t('pulse.strategy')}>
      {profiles.map(p => <button type="button" key={p.id} aria-pressed={id === p.id} data-inactive={!p.enabled || undefined}
        onClick={() => { pick(p.id); setForm(undefined) }}>
        <span>{label(p, t)}</span>{p.id === active ? <small>{t('pulse.route.current')}</small> : !p.enabled && <small>{t('pulse.route.disabled')}</small>}
      </button>)}
    </div>
    <div className={ui.settingRow}>
      <div className={ui.controls}>
        <Switch label={`${t('pulse.route.enabled')} · ${label(selected, t)}`} checked={enabled} disabled={disabled || last}
          onChange={value => { void edit({ action: 'enable', id, enabled: value }) }} />
        <span>{t(last ? 'pulse.route.last' : enabled ? 'pulse.route.enabled' : 'pulse.route.disabled')}</span>
        {selected.name && <>
          <button className={css.ghostBtn} disabled={disabled} onClick={() => { setName(selected.name!); setForm('rename') }}>{t('pulse.route.rename')}</button>
          <button className={css.ghostBtn} disabled={disabled} onClick={() => { setSource('balanced'); setForm('copy') }}>{t('pulse.route.copy')}</button>
          <button className={css.ghostBtn} disabled={disabled || last} onClick={() => setForm('remove')}>{t('notes.delete')}</button>
        </>}
      </div>
      {id !== active && enabled && <button className={css.primaryChipBtn} disabled={disabled}
        onClick={() => void edit({ action: 'select', id })}>{t('pulse.route.activate')}</button>}
    </div>
    <p>{selected.name ? t('pulse.route.customHint') : t(`pulse.strategy.${selected.base}Desc`)}</p>
    {form && <form className={ui.editor} onSubmit={e => { e.preventDefault(); void submit() }} onKeyDown={e => { if (e.key === 'Escape') setForm(undefined) }}>
      {naming && <input autoFocus required maxLength={40} placeholder={t('pulse.route.name')} aria-label={t('pulse.route.name')}
        value={name} onChange={e => setName(e.target.value)} />}
      {(form === 'create' || form === 'copy') && <label>{t('pulse.route.source')}
        <select value={source} onChange={e => setSource(e.target.value)}>
          {profiles.filter(p => form !== 'copy' || p.id !== id).map(p => <option key={p.id} value={p.id}>{label(p, t)}</option>)}
        </select></label>}
      {form === 'remove' && <span>{t('pulse.route.removeConfirm')}</span>}
      <button disabled={disabled || !!taken || (naming && !trimmed) || (form === 'remove' && last)} type="submit" className={form === 'remove' ? css.dangerBtn : css.primaryChipBtn}>
        {t(form === 'remove' ? 'notes.delete' : form === 'copy' ? 'pulse.route.copyConfirm' : 'notes.save')}</button>
      <button type="button" className={css.ghostBtn} onClick={() => setForm(undefined)}>{t('notes.cancel')}</button>
      {taken && <span className={ui.warning} role="alert">{t('pulse.route.taken')}</span>}
    </form>}
  </section>
}

/** @param props Live settings and authenticated command sender. @returns Router and Worker controls. */
export function PulseRoutes({ t, data, request, onEvaluate }: { t: Translate; data: PulseView; request: Request; onEvaluate: () => void }) {
  const [preview, setPreview] = useState<RoutingPage>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [saveError, setSaveError] = useState(false)
  const [refresh, reload] = useState(0)
  const [query, search] = useState('')
  const [expanded, expand] = useState('')
  const [saving, setSaving] = useState(false)
  const [changedOnly, setChangedOnly] = useState(false)
  const [limit, setLimit] = useState(30)
  const [selection, select] = useState('')
  const [dutyId, chooseDuty] = useState('')
  const pickDuty = (id: string) => { chooseDuty(id); search(''); setLimit(30); setChangedOnly(false); expand('') }
  const busy = useRef(false)
  const profiles = strategyList(data.config)
  const active = activeStrategy(data.config)
  const selected = profiles.find(p => p.id === selection) ?? active
  const ranking = data.entries.some(e => e.source === 'system' && e.systemEvent && e.state === 'pending')
  const signature = JSON.stringify([data.config, data.priorityVersion, ranking, data.workers?.map(w => [w.id, w.activeThreads, w.monthlyDispatches, w.quotaUsedPercent, w.models.map(m => [m.id, m.efforts, m.defaultEffort])]),
    data.models?.map(g => [g.id, g.models.map(m => [m.id, m.efforts, m.defaultEffort])])])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setFailed(false)
    postPulse({ op: 'routing' }, t, controller.signal).then(result => {
      if (!controller.signal.aborted) setPreview(result)
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true)
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [signature, refresh, t])

  const save: Request = async command => {
    if (busy.current) return false
    busy.current = true
    setSaving(true)
    try {
      const ok = await request(command)
      setSaveError(!ok)
      if (!ok) reload(n => n + 1)
      return ok
    } finally { busy.current = false; setSaving(false) }
  }
  const edit: Edit = action => save({ op: 'strategy', revision: data.config?.strategyRevision ?? 0, snapshot: preview?.snapshot, edit: action })
  const setRule = (r: PulseRoute, action: typeof actions[number]) => save({ op: 'configure', preference: { ...identity(r), action } })
  const target = preview?.router
  const duties = preview?.duties?.[selected.id]
  const duty = duties?.find(d => d.id === dutyId) ?? duties?.find(d => !d.disabled) ?? duties?.[0]
  const order = duty ?? preview?.orders?.[selected.id]
  const skip = new Set(order?.skip)
  const adjusted = new Set([...skip, ...Object.keys(duty?.efforts ?? {})])
  const known = new Map(preview?.candidates.map(c => [routeKey(c), c]))
  const candidates = order ? order.order.flatMap(k => known.get(k) ?? []) : preview?.candidates ?? []
  const rules = data.config?.preferences ?? []
  const matches = (r: PulseRoute) => [r.worker, harnessDisplayName(r.worker), r.model, r.provider].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  const unavailable = rules.filter(r => !known.has(routeKey(r)) && matches(r))
  let rank = 0
  const visible = candidates.map((c, index) => {
    const id = routeKey(c)
    const skipped = skip.has(id)
    return { c, id, skipped, index, position: skipped || c.action === 'exclude' ? undefined : ++rank }
  }).filter(({ c, id }) => (!changedOnly || c.action || adjusted.has(id)) && matches(c))
  const disabled = loading || saving || failed
  return <div className={css.library}><div className={css.libraryInner}>
    <div className={ui.titleRow}>
      <h1>{t('pulse.route.title')}</h1>
      <button type="button" className={css.ghostBtn} onClick={() => { setSaveError(false); reload(n => n + 1) }} disabled={loading || saving}>
        {t(loading ? 'pulse.progress.loading' : 'pulse.route.reload')}
      </button>
    </div>
    <div className={ui.slab}>
      <section className={ui.setting}>
        <div className={ui.settingRow}>
          <h2>{t('pulse.route.router')}</h2>
          <PulseModelPicker t={t} data={data} request={save} disabled={saving} />
        </div>
        {target && <p className={ui.resolved}>{t('pulse.route.actual')} · {[harnessDisplayName(target.harness), target.provider, target.model || t('model.native'), target.effort].filter(Boolean).join(' · ')}</p>}
        <p>{t('pulse.route.fallback')}</p>
      </section>
      <Library t={t} profiles={profiles} selected={selected} active={active.id} disabled={disabled || !preview?.snapshot}
        edit={edit} pick={id => { select(id); pickDuty(duty?.id ?? '') }} />
    </div>
    {(failed || saveError) && <p className={ui.warning} role="alert">{t(failed ? 'pulse.route.error' : 'pulse.route.saveError')}</p>}
    {duties && duty && <OrbitDuties key={selected.id} t={t} profile={selected.id} disabled={disabled} known={known}
      duties={duties} selected={duty} pick={pickDuty} edit={edit} />}
    <div className={ui.intro}>
      <div className={ui.settingRow}>
        <h2>{duty && `${dutyLabel(duty, t)} · `}{t('pulse.route.list')} <span>{rank} / {candidates.length}
          {duty && ` · ${t(duty.manual ? 'pulse.route.manual' : duty.calibrated ? 'pulse.route.automatic' : 'pulse.route.provisional')}`}</span></h2>
        <button type="button" className={css.ghostBtn} disabled={disabled || !candidates.length || preview?.initialization?.state === 'single'}
          onClick={onEvaluate}>{t('pulse.route.refresh')}</button>
      </div>
      {preview && <Evidence page={preview} t={t} />}
      <p>{t('pulse.route.hint')}</p>
    </div>
    <div className={ui.tools}>
      <label className={css.searchBox}><IconSearchOutlineRegular size={15} />
        <input type="search" value={query} onChange={e => { search(e.target.value); setLimit(30) }} placeholder={t('pulse.route.search')} aria-label={t('pulse.route.search')} />
      </label>
      <button type="button" aria-pressed={changedOnly} onClick={() => { setChangedOnly(!changedOnly); setLimit(30) }}>
        {t('pulse.route.changed')} · {new Set([...rules.map(routeKey), ...adjusted]).size}
      </button>
    </div>
    {preview && !loading && !rank && <p role="status" className={ui.warning}>{t(duty ? 'pulse.route.noDutyModels' : 'pulse.route.none')}</p>}
    {preview && !loading && !visible.length && !unavailable.length && candidates.length > 0 && <p className={css.blank}>{t('pulse.noMatch')}</p>}
    {preview && <ul className={ui.slab} aria-busy={loading}>
      {visible.slice(0, limit).map(({ c, id, index, skipped, position }) => {
        const name = c.model || t('model.native')
        const origin = [harnessDisplayName(c.worker), c.provider].filter(Boolean).join(' · ')
        const caption = [origin, t('pulse.route.active').replace('{n}', String(c.activeOnHarness)), t('pulse.route.monthly').replace('{n}', String(c.monthlyDispatches)),
          c.quotaUsedPercent !== undefined && t('pulse.route.used').replace('{n}', String(Math.round(c.quotaUsedPercent)))].filter(Boolean).join(' · ')
        const route = identity(c)
        const auto = c.efforts?.find(e => e.id === duty?.recommended?.[id])
        return <li key={id} className={ui.candidate} data-rule={position ? c.action : 'exclude'}>
          <button type="button" className={ui.score} aria-expanded={expanded === id} onClick={() => expand(expanded === id ? '' : id)}>
            <span className={ui.ordinal}>{position ?? '—'}</span>
            {isHarness(c.worker) && <HarnessModelMark harness={c.worker} model={c.model} modelName={name} className={ui.mark} />}
            <span className={ui.routeName}><strong title={name}>{name}</strong><span>{caption}</span></span>
            <IconChevronDownOutlineRegular size={13} />
          </button>
          <div className={ui.controls}>
            {duty && c.action !== 'exclude' && (c.efforts?.length ? (
              <label className={ui.effort}>
                {t('pulse.effort')}
                <select disabled={disabled} aria-label={`${t('pulse.effort')} · ${origin} · ${name}`}
                  value={duty.efforts?.[id] ?? ''} onChange={e => void edit({ action: 'effort', id: selected.id, duty: duty.id, route, effort: e.target.value || null })}>
                  <option value="">{t('pulse.route.auto')} · {auto ? effortLabel(auto.id, t, auto.name) : t('pulse.route.modelDefault')}</option>
                  {c.efforts.map(e => <option key={e.id} value={e.id}>{effortLabel(e.id, t, e.name)}</option>)}
                </select>
              </label>
            ) : <span className={ui.effort}>{t('pulse.route.noEffort')}</span>)}
            {duty && (c.action === 'exclude' ? <span>{t('pulse.route.exclude')}</span> : <>
              {(['first', 'up', 'down'] as const).map(dir => {
                const to = dir === 'first' ? 0 : dir === 'up' ? index - 1 : index + 1
                const title = t(`pulse.route.${dir}`)
                return <Tooltip key={dir} label={title} side="top" portal><button type="button" className={dir === 'first' ? css.ghostBtn : css.miniBtn}
                  aria-label={`${title} · ${origin} · ${name}`} disabled={disabled || to < 0 || to >= candidates.length || to === index}
                  onClick={() => void edit({ action: 'move', id: selected.id, duty: duty.id, route, position: to })}>
                  {dir === 'first' ? title : <IconChevronDownOutlineRegular size={13} className={dir === 'up' ? ui.up : undefined} />}
                </button></Tooltip>
              })}
              <button type="button" className={css.ghostBtn} disabled={disabled} onClick={() => void edit({ action: 'skip', id: selected.id, duty: duty.id, route, skip: !skipped })}>
                {t(skipped ? 'pulse.route.restore' : 'pulse.route.skip')}</button>
            </>)}
            <select className={ui.preference} disabled={disabled} aria-label={`${t('pulse.route.rule')} · ${origin} · ${name}`}
              value={c.action ?? 'auto'} onChange={e => void setRule(c, e.target.value as typeof actions[number])}>
              {actions.map(a => <option key={a} value={a}>{t(`pulse.route.${a}`)}</option>)}
            </select>
          </div>
          {expanded === id && <Insight candidate={c} t={t} />}
        </li>
      })}
      {!loading && unavailable.map(r => <li className={ui.candidate} key={routeKey(r)}>
        <span className={ui.routeName}><strong>{[harnessDisplayName(r.worker), r.provider, r.model].filter(Boolean).join(' · ')}</strong>
          <span>{t('pulse.route.unavailable')} · {t(`pulse.route.${r.action}`)}</span></span>
        <button type="button" className={css.ghostBtn} disabled={saving} onClick={() => void setRule(r, 'auto')}>{t('pulse.route.reset')}</button>
      </li>)}
    </ul>}
    {visible.length > limit && <button type="button" className={ui.more} onClick={() => setLimit(n => n + 30)}>{t('pulse.route.more')}</button>}
  </div></div>
}
