/** Orbit binds the Together model menu to Router settings, not a DSH session. */
import { createContext, useContext, useMemo, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { isExternalHarness, isHarness, isRouterHarness } from '../harness-ids.ts'
import type { PulseCommand, PulseView } from '../pulse/protocol.ts'
import { activeStrategy, strategyList } from '../pulse/route-policy.ts'
import { SharedModelPicker, type PickerCatalog } from './HarnessSelector.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'

export const OrbitCatalog = createContext<PickerCatalog | null>(null)

type Translate = (key: FederatedHarnessKey) => string

interface Props {
  t: Translate
  data: PulseView
  disabled?: boolean
  request: (command: PulseCommand) => Promise<boolean>
}

const HARNESS_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  dsh: 'DSH',
  codex: 'Codex',
  claude: 'Claude',
  antigravity: 'Antigravity',
  kimi: 'Kimi',
  zcode: 'ZCode',
  grok: 'Grok',
  cursor: 'Cursor',
  copilot: 'Copilot',
  opencode: 'OpenCode',
}

/** @param id Registered worker id. @returns The shared Harness label. */
export function harnessDisplayName(id: string): string {
  return HARNESS_DISPLAY_NAMES[id] ?? id
}

export function PulseModelPicker({ t, data, disabled, request }: Props) {
  const services = useContext(OrbitCatalog)
  const groups = useMemo(() => (data.models ?? []).map(group => ({ ...group, models: group.models.map(m => ({
    id: m.id, name: m.name, ...(m.efforts && { reasoning: { efforts: m.efforts, ...(m.defaultEffort && { defaultEffort: m.defaultEffort }) } }),
  })) })), [data.models])
  const providers = useMemo(() => (data.workers ?? []).flatMap(w => !isExternalHarness(w.id) || !isRouterHarness(w.id) ? [] : [{
    id: w.id, models: w.models.map(m => ({ id: m.id, name: m.name,
      ...(m.efforts && { reasoningEfforts: m.efforts }), ...(m.defaultEffort && { defaultReasoningEffort: m.defaultEffort }),
    })),
  }]), [data.workers])
  const config = data.config
  const active = data.activeRouter
  const id = config?.harness || active?.harness
  const harness = isHarness(id) ? id : groups.length ? 'dsh' : providers[0]?.id ?? 'dsh'
  const provider = config?.provider || active?.provider
  const model = config?.model || active?.model
  const effort = config?.effort || active?.effort
  return <SharedModelPicker t={t} sessionId="orbit" locked={!!disabled} modelEfforts={{}}
    {...(services ?? { loadModels: async (key: string) => ({ ok: true, models: providers.find(p => p.id === key)?.models ?? [] }) })}
    projection={{ selected: { harness, mode: 'default', ...(model && { model }), ...(effort && { effort }) }, providers }}
    orbit={{ groups, automatic: !config?.harness && !config?.model,
      current: harness === 'dsh' && model && provider ? { model, provider, ...(effort && { reasoningEffort: effort }) } : null,
      select: (next, item, level) => request({ op: 'configure', harness: next, provider: item?.provider?.id ?? '', model: item?.id ?? '', effort: level ?? '' }),
    }} />
}

export function PulseStrategyPicker({ t, data, disabled, request }: Props) {
  const config = data.config ?? { mode: data.strategy }
  const profiles = strategyList(config).filter(p => p.enabled)
  const current = activeStrategy(config)
  const [pending, setPending] = useState<string>()
  const choose = async (id: string) => {
    const item = profiles.find(p => p.id === id)
    if (!item || id === current.id || disabled || pending) return
    setPending(id)
    try {
      await request(item.name ? { op: 'strategy', revision: config.strategyRevision ?? 0, edit: { action: 'select', id } }
        : { op: 'configure', mode: item.base })
    } finally { setPending(undefined) }
  }
  const selected = pending ?? current.id
  if (profiles.some(p => p.name)) return <select aria-label={t('pulse.strategy')} className={css.strategyMenu}
    disabled={disabled || !!pending} value={selected} onChange={e => void choose(e.target.value)}>
    {profiles.map(p => <option key={p.id} value={p.id}>{p.name ?? t(`pulse.strategy.${p.base}`)}</option>)}
  </select>
  return <div className={css.strategyGroup} role="radiogroup" aria-label={t('pulse.strategy')}>
    {profiles.map(p => <Tooltip key={p.id} label={t(`pulse.strategy.${p.base}Desc`)} side="top" portal>
      <button type="button" role="radio" aria-checked={selected === p.id} disabled={disabled || !!pending}
        data-selected={selected === p.id || undefined} data-mode={p.base} className={css.strategyBtn}
        onClick={() => void choose(p.id)}>{t(`pulse.strategy.${p.base}`)}</button>
    </Tooltip>)}
  </div>
}
