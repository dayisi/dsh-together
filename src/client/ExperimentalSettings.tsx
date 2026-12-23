/** Local opt-in for experimental Together features such as experimental extensions. */
import { useState } from 'react'
import { RiskConfirmation, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import { experiments } from '../experiments.ts'
import { isDesktopRuntimeEditor, isLocalRuntimeEditorHost } from '../invocations.ts'
import type { HarnessSettingsModel } from './settingsState.ts'
import rows from './SettingsRows.module.css'

/** @param props Together settings and translator. @returns The opt-in switch and confirmation dialog. */
export function ExperimentalSettings({ t, model }: PropsLocale<'federatedHarness'> & { model: HarnessSettingsModel }) {
  const [confirming, setConfirming] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  if (!isLocalRuntimeEditorHost(window.location.hostname) && !isDesktopRuntimeEditor(window.location)) return null
  const { expEnabled } = experiments(model.settings)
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
          else model.save({ expEnabled: false })
        }} />
    </div>
    {confirming && <RiskConfirmation open title={t('settings.experiments.confirmTitle')}
      description={t('settings.experiments.warning')} acknowledgeLabel={t('settings.experiments.acknowledge')}
      cancelLabel={t('settings.experiments.cancel')} closeLabel={t('settings.experiments.cancel')}
      confirmLabel={t('settings.experiments.confirm')} acknowledged={acknowledged} disabled={busy}
      onAcknowledgedChange={setAcknowledged} onCancel={close}
      onConfirm={() => {
        if (!acknowledged || busy) return
        model.save({ expEnabled: true })
        close()
      }} />}
  </>
}
