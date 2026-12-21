/** Role selection is a preview. Mutations always address the displayed strategy and duty. */
import { useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import { dutyDescriptionLimit, maxDuties, preset } from '../pulse/duties.ts'
import type { Duty, DutyOrder, RouteCandidate, StrategyEdit } from '../pulse/protocol.ts'
import { harnessDisplayName } from './PulseModelPicker.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'
import ui from './PulsePages.module.css'

type Translate = (key: FederatedHarnessKey) => string

/** @param d Current or recorded duty. @param t Active locale. @returns User name or localized preset name. */
export function dutyLabel(d: Pick<Duty, 'id' | 'name'>, t: Translate) {
  return d.name ?? t(`pulse.duty.${preset(d.id) ?? 'general'}.name`)
}

interface Props {
  profile: string; duties: DutyOrder[]; selected: DutyOrder; known: Map<string, RouteCandidate>
  edit: (action: StrategyEdit) => Promise<boolean>; pick: (id: string) => void; t: Translate; disabled: boolean
}

/** @param props Private priority preview and scoped edits. @returns Duty summaries and the selected description. */
export function OrbitDuties({ profile, duties, selected, known, edit, pick, t, disabled }: Props) {
  const [form, setForm] = useState<'editDuty' | 'addDuty' | 'removeDuty' | 'resetDuty'>()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const text = selected.description ?? t(`pulse.duty.${preset(selected.id) ?? 'general'}.description`)
  const naming = form === 'addDuty' || form === 'editDuty'
  const taken = naming && duties.some(d => (form === 'addDuty' || d.id !== selected.id)
    && dutyLabel(d, t).toLowerCase() === name.trim().toLowerCase())
  const canSave = !disabled && (!naming || (!taken && !!name.trim() && !!description.trim()))
  const submit = async () => {
    if (!form || !canSave) return
    const duty = form === 'addDuty' ? crypto.randomUUID() : selected.id
    const ok = await edit(form === 'addDuty' || form === 'editDuty'
      ? { action: form, id: profile, duty, name: name.trim(), description: description.trim() }
      : { action: form, id: profile, duty })
    if (ok) {
      setForm(undefined)
      if (form === 'addDuty') pick(duty)
      if (form === 'removeDuty') pick('')
    }
  }
  const full = duties.length >= maxDuties
  return <section className={ui.duties}>
    <div className={ui.settingRow}>
      <h2>{t('pulse.route.duties')}</h2>
      <button className={css.ghostBtn} type="button" disabled={disabled || full} onClick={() => {
        setName(''); setDescription(''); setForm('addDuty')
      }}>＋ {t('pulse.route.addDuty')}</button>
    </div>
    <p>{t(full ? 'pulse.route.dutyLimit' : 'pulse.route.dutyHint')}</p>
    <div role="group" aria-label={t('pulse.route.duties')} className={ui.dutyGrid}>
      {duties.map(d => {
        const first = d.order.find(k => !d.skip.includes(k) && known.has(k) && known.get(k)?.action !== 'exclude')
        const route = first ? known.get(first) : undefined
        const best = d.disabled ? t('pulse.route.disabled') : !route ? t('pulse.route.noRoute')
          : [route.model ?? t('model.native'), harnessDisplayName(route.worker)].join(' · ')
        const details = [dutyLabel(d, t), best, !d.disabled && route?.provider].filter(Boolean).join(' · ')
        return <button type="button" key={d.id} aria-pressed={selected.id === d.id} data-disabled={d.disabled || undefined}
          onClick={() => { setForm(undefined); pick(d.id) }} title={details} aria-label={details}>
          <span>{dutyLabel(d, t)}</span><small>{best}</small>
        </button>
      })}
    </div>
    {form ? <form className={`${ui.editor} ${ui.dutyForm}`} onSubmit={e => { e.preventDefault(); void submit() }}
      onKeyDown={e => { if (e.key === 'Escape') setForm(undefined) }}>
      {naming ? <>
        <label>{t('pulse.route.dutyName')}<input autoFocus required maxLength={40} value={name} onChange={e => setName(e.target.value)} /></label>
        <label>{t('pulse.route.dutyDescription')}<textarea required rows={3} maxLength={dutyDescriptionLimit} value={description}
          placeholder={t('pulse.route.example')} onChange={e => setDescription(e.target.value)} /></label>
        {taken && <span role="alert" className={ui.warning}>{t('pulse.route.collision')}</span>}
      </> : <span>{t(form === 'removeDuty' ? 'pulse.route.removeDuty' : 'pulse.route.resetConfirm')}</span>}
      <div className={ui.controls}>
        <button className={css.ghostBtn} type="button" onClick={() => setForm(undefined)}>{t('notes.cancel')}</button>
        <button className={form === 'removeDuty' ? css.dangerBtn : css.primaryChipBtn} type="submit" disabled={!canSave}>
          {t(form === 'removeDuty' ? 'pulse.route.deleteDuty' : form === 'resetDuty' ? 'pulse.route.resetDuty' : 'notes.save')}</button>
      </div>
    </form> : <div className={ui.dutyDetail}>
      <div className={ui.settingRow}>
        <span>{dutyLabel(selected, t)}</span>
        <div className={ui.controls}>
          {selected.id !== 'general' && <Switch checked={!selected.disabled} disabled={disabled}
            label={`${t('pulse.route.dutyEnabled')} · ${dutyLabel(selected, t)}`}
            onChange={enabled => void edit({ action: 'enableDuty', id: profile, duty: selected.id, enabled })} />}
          <button type="button" className={css.ghostBtn} disabled={disabled} onClick={() => {
            setName(dutyLabel(selected, t)); setDescription(text); setForm('editDuty')
          }}>{t('pulse.route.editDuty')}</button>
          {!preset(selected.id) && <button type="button" className={css.ghostBtn} disabled={disabled}
            onClick={() => setForm('removeDuty')}>{t('pulse.route.deleteDuty')}</button>}
          {(selected.manual || selected.skip.length > 0 || selected.efforts) && <button type="button" className={css.ghostBtn} disabled={disabled}
            onClick={() => setForm('resetDuty')}>{t('pulse.route.resetDuty')}</button>}
        </div>
      </div>
      <p>{text}</p>
      {selected.disabled && <p className={ui.warning}>{t('pulse.route.dutyDisabled')}</p>}
    </div>}
  </section>
}
