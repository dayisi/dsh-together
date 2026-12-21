/** Local opt-in for unfinished Together features. The server confirms each change before it is shown. */
import { useState } from 'react'
import { RiskConfirmation, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { experiments } from '../experiments.ts'
import { isDesktopRuntimeEditor, isLocalRuntimeEditorHost } from '../invocations.ts'
import type { HarnessSettingsModel } from './settingsState.ts'
import rows from './SettingsRows.module.css'

/** @param props Together settings and translator. @returns The opt-in switch and any unlocked rows. */
export function ExperimentalSettings({ t, model }: PropsLocale<'federatedHarness'> & { model: HarnessSettingsModel }) {
  const [confirming, setConfirming] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  if (!isLocalRuntimeEditorHost(window.location.hostname) && !isDesktopRuntimeEditor(window.location)) return null
  const { expEnabled, expOrbitEnabled } = experiments(model.settings)
  const busy = model.loading || model.saving || model.error === 'load'
  const close = () => { setConfirming(false); setAcknowledged(false) }
  return <>
    <div className={rows.row}>
      <div className={rows.rowText}>
        <span className={rows.rowTitle}>{t('settings.experiments.title')}</span>
        <span className={rows.rowDesc}>{t('settings.experiments.detail')}</span>
      </div>
      <Switch checked={expEnabled} disabled={busy} label={t('settings.experiments.title')}
        onChange={enabled => {
          if (enabled) setConfirming(true)
          else model.save({ expEnabled: false, expOrbitEnabled: false })
        }} />
    </div>
    {confirming && <RiskConfirmation open title={t('settings.experiments.confirmTitle')}
      description={t('settings.experiments.warning')} acknowledgeLabel={t('settings.experiments.acknowledge')}
      cancelLabel={t('settings.experiments.cancel')} closeLabel={t('settings.experiments.cancel')}
      confirmLabel={t('settings.experiments.confirm')} acknowledged={acknowledged} disabled={busy}
      onAcknowledgedChange={setAcknowledged} onCancel={close}
      onConfirm={() => {
        if (!acknowledged || busy) return
        model.save({ expEnabled: true, expOrbitEnabled: false })
        close()
      }} />}
    {expEnabled && <div className={`${rows.row} ${rows.experiment}`}>
      <div className={rows.rowText}>
        <span className={rows.rowTitle}>
          {t('settings.experiments.orbit')}<span className={rows.experimentTag}>{t('settings.experiments.tag')}</span>
        </span>
        <span className={rows.rowDesc}>{t('settings.experiments.orbitDetail')}</span>
      </div>
      <Switch checked={expOrbitEnabled} disabled={busy} label={t('settings.experiments.orbit')}
        onChange={enabled => { model.save({ expOrbitEnabled: enabled }) }} />
    </div>}
  </>
}
