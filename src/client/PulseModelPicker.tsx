/** DSH-native / Orca-style Router Harness, model, and reasoning effort selector for Orbit's composer. */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import {
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconSearchOutlineRegular,
  IconSparkleRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { isHarness } from '../harness-ids.ts'
import type {
  PulseCommand,
  PulseModelEffort,
  PulseModelGroup,
  PulseView,
  PulseWorkerCatalogEntry,
} from '../pulse/protocol.ts'
import { activeStrategy, strategyList } from '../pulse/route-policy.ts'
import { effortLabel } from './effort-label.ts'
import { HarnessModelMark } from './HarnessModelMark.tsx'
import type { FederatedHarnessKey } from './locales.ts'
import css from './PulsePanel.module.css'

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

function effortTone(id: string, index: number, total: number): 'off' | 'low' | 'mid' | 'high' | 'max' {
  const lower = id.toLowerCase()
  if (lower === 'off' || lower === 'none') return 'off'
  if (lower === 'low' || lower === 'minimal') return 'low'
  if (lower === 'medium' || lower === 'on' || lower === 'balanced') return 'mid'
  if (lower === 'high') return 'high'
  if (lower === 'xhigh' || lower === 'max' || lower === 'ultra') return 'max'
  if (total <= 1) return 'mid'
  const ratio = index / (total - 1)
  if (ratio <= 0.25) return 'low'
  if (ratio <= 0.6) return 'mid'
  if (ratio <= 0.85) return 'high'
  return 'max'
}

export function PulseModelPicker({ t, data, disabled, request }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [coords, setCoords] = useState<CSSProperties>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const groups: readonly PulseModelGroup[] = data.models ?? []
  const totalDshModels = useMemo(() => groups.reduce((acc, g) => acc + g.models.length, 0), [groups])
  const externalWorkers: readonly PulseWorkerCatalogEntry[] = useMemo(
    () => (data.workers ?? []).filter(w => w.id !== 'dsh'),
    [data.workers],
  )

  const availableHarnesses = useMemo(() => {
    const list: Array<{ id: string; label: string }> = []
    if (totalDshModels > 0 || externalWorkers.length === 0) {
      list.push({ id: 'dsh', label: harnessDisplayName('dsh') })
    }
    for (const w of externalWorkers) {
      list.push({ id: w.id, label: harnessDisplayName(w.id) })
    }
    return list
  }, [totalDshModels, externalWorkers])

  const activeHarness = data.config?.harness
    || data.activeRouter?.harness
    || (totalDshModels > 0 ? 'dsh' : (externalWorkers[0]?.id ?? 'dsh'))
  const activeProvider = activeHarness === 'dsh'
    ? (data.config?.provider || data.activeRouter?.provider)
    : undefined
  const activeModelId = data.config?.model || data.activeRouter?.model
  const isAuto = !data.config?.harness && (!data.config?.provider || !data.config?.model)

  // A fresh catalog arrives with each streamed update. Keep the tab the user is browsing.
  const [browsing, setBrowsingHarness] = useState<string>()
  const browsingHarness = availableHarnesses.find(h => h.id === (browsing ?? activeHarness))?.id
    ?? availableHarnesses[0]?.id ?? 'dsh'

  const selectedModel = useMemo<{ name: string; efforts?: readonly PulseModelEffort[]; defaultEffort?: string } | undefined>(() => {
    if (activeHarness === 'dsh') {
      if (!activeProvider || !activeModelId) return undefined
      return groups.find(g => g.id === activeProvider)?.models.find(m => m.id === activeModelId)
    }
    const worker = externalWorkers.find(w => w.id === activeHarness)
    if (!worker) return undefined
    const matched = (activeModelId ? worker.models.find(m => m.id === activeModelId) : undefined)
      ?? worker.models[0]
    return matched
  }, [activeHarness, activeProvider, activeModelId, groups, externalWorkers])

  const efforts: readonly PulseModelEffort[] = selectedModel?.efforts ?? []
  const currentEffort = data.config?.effort || data.activeRouter?.effort || selectedModel?.defaultEffort
  const currentEffortObj = efforts.find(e => e.id === currentEffort)
  const currentEffortIndex = efforts.findIndex(e => e.id === currentEffort)

  const displayName = selectedModel?.name
    || data.activeRouter?.name
    || activeModelId
    || (activeHarness !== 'dsh' ? harnessDisplayName(activeHarness) : t('pulse.modelAuto'))

  const effortText = currentEffort
    ? effortLabel(currentEffort, t, currentEffortObj?.name ?? currentEffort)
    : ''

  const filteredDshGroups = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return groups
    return groups
      .map(g => ({
        ...g,
        models: g.models.filter(m =>
          m.name.toLowerCase().includes(q)
          || m.id.toLowerCase().includes(q)
          || g.name.toLowerCase().includes(q),
        ),
      }))
      .filter(g => g.models.length > 0)
  }, [groups, query])

  const browsingWorker = useMemo(
    () => externalWorkers.find(w => w.id === browsingHarness),
    [externalWorkers, browsingHarness],
  )

  const filteredExternalModels = useMemo(() => {
    const list = browsingWorker?.models ?? []
    const q = query.trim().toLowerCase()
    if (!q) return list
    return list.filter(m =>
      m.name.toLowerCase().includes(q)
      || m.id.toLowerCase().includes(q),
    )
  }, [browsingWorker, query])

  const visibleModelCount = browsingHarness === 'dsh'
    ? totalDshModels
    : (browsingWorker?.models.length ?? 0)

  const hasAnySelectable = totalDshModels > 0 || externalWorkers.length > 0

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(368, Math.max(280, window.innerWidth - 24))
      const rightEdge = Math.min(window.innerWidth - 12, Math.max(width + 12, rect.right))
      const left = Math.max(12, rightEdge - width)
      const spaceAbove = rect.top - 16
      const spaceBelow = window.innerHeight - rect.bottom - 16
      if (spaceAbove >= 220 || spaceAbove >= spaceBelow) {
        setCoords({
          left,
          bottom: window.innerHeight - rect.top + 8,
          width,
          maxHeight: Math.min(440, Math.max(200, spaceAbove - 8)),
        })
      } else {
        setCoords({
          left,
          top: rect.bottom + 8,
          width,
          maxHeight: Math.min(440, Math.max(200, spaceBelow - 8)),
        })
      }
    }
    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) { setQuery(''); setBrowsingHarness(undefined); return }
    const timer = setTimeout(() => { searchRef.current?.focus() }, 10)
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const selectRouter = (harness: string, provider: string, model: string, nextEffort?: string) => {
    void request({
      op: 'configure',
      harness,
      provider,
      model,
      ...(nextEffort !== undefined ? { effort: nextEffort } : {}),
    })
    setOpen(false)
  }

  const selectEffort = (effortId: string) => {
    void request({ op: 'configure', effort: effortId })
  }

  const cycleEffort = () => {
    if (efforts.length < 2) return
    const next = efforts[(Math.max(0, currentEffortIndex) + 1) % efforts.length]!
    selectEffort(next.id)
  }

  const tone = currentEffort ? effortTone(currentEffort, Math.max(0, currentEffortIndex), efforts.length) : undefined

  return (
    <div className={css.modelPickerRoot}>
      <Tooltip label={t('pulse.model')} side="top" portal>
        <button
          ref={triggerRef}
          type="button"
          className={css.modelTrigger}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={t('pulse.model')}
          disabled={disabled || !hasAnySelectable}
          onClick={() => setOpen(v => !v)}
        >
          {isHarness(activeHarness) ? (
            <HarnessModelMark
              harness={activeHarness}
              model={activeModelId}
              modelName={displayName}
              className={css.modelTriggerMark}
            />
          ) : (
            <IconSparkleRegular size={14} className={css.modelTriggerIcon} />
          )}
          {activeHarness !== 'dsh' && (
            <span className={css.modelTriggerHarness}>{harnessDisplayName(activeHarness)}</span>
          )}
          <span className={css.modelTriggerLabel}>{displayName}</span>
          {effortText && efforts.length <= 1 && (
            <span className={css.modelTriggerEffort} data-effort-tone={tone}>
              {effortText}
            </span>
          )}
          <IconChevronDownOutlineRegular size={12} className={css.modelTriggerChevron} data-open={open || undefined} />
        </button>
      </Tooltip>

      {efforts.length > 1 && (
        <Tooltip label={`${t('pulse.effort')}: ${effortText}`} side="top" portal>
          <button
            type="button"
            className={css.effortQuickBtn}
            data-effort-tone={tone}
            disabled={disabled}
            aria-label={`${t('pulse.effort')}: ${effortText}`}
            onClick={cycleEffort}
          >
            <span className={css.effortDot} aria-hidden="true" />
            <span>{effortText}</span>
          </button>
        </Tooltip>
      )}

      {open && coords && typeof document !== 'undefined' && createPortal(
        <div ref={menuRef} role="menu" aria-label={t('pulse.model')} className={css.modelMenu} style={coords}>
          {availableHarnesses.length > 1 && (
            <div className={css.harnessTabBar} role="tablist" aria-label={t('pulse.routerHarness')}>
              {availableHarnesses.map(h => {
                const selected = browsingHarness === h.id
                const isActive = activeHarness === h.id
                return (
                  <button
                    key={h.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    className={css.harnessTab}
                    data-selected={selected || undefined}
                    data-active={isActive || undefined}
                    onClick={() => { setBrowsingHarness(h.id); setQuery('') }}
                  >
                    {isHarness(h.id) && (
                      <HarnessModelMark harness={h.id} className={css.harnessTabMark} />
                    )}
                    <span>{h.label}</span>
                  </button>
                )
              })}
            </div>
          )}

          {efforts.length > 0 && browsingHarness === activeHarness && (
            <div className={css.modelEffortBar}>
              <span className={css.modelEffortLabel}>{t('pulse.effort')}</span>
              <div className={css.effortSegGroup} role="radiogroup" aria-label={t('pulse.effort')}>
                {efforts.map((level, idx) => {
                  const selected = level.id === currentEffort
                  const levelTone = effortTone(level.id, idx, efforts.length)
                  return (
                    <button
                      key={level.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className={css.effortSegBtn}
                      data-selected={selected || undefined}
                      data-effort-tone={levelTone}
                      onClick={() => selectEffort(level.id)}
                    >
                      {effortLabel(level.id, t, level.name)}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {visibleModelCount > 6 && (
            <label className={css.modelSearchBox}>
              <IconSearchOutlineRegular size={13} />
              <input
                ref={searchRef}
                type="search"
                value={query}
                placeholder={t('pulse.modelSearch')}
                aria-label={t('pulse.modelSearch')}
                onChange={e => setQuery(e.target.value)}
              />
            </label>
          )}

          <div className={css.modelMenuScroll}>
            {!query.trim() && (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={isAuto}
                className={css.modelOption}
                data-selected={isAuto || undefined}
                onClick={() => selectRouter('', '', '', '')}
              >
                <span className={css.modelOptionMain}>
                  <span className={css.modelOptionName}>{t('pulse.modelAuto')}</span>
                  <span className={css.modelOptionSub}>{t('pulse.modelAutoDesc')}</span>
                </span>
                {isAuto && <IconCheckOutlineRegular size={14} className={css.modelCheck} />}
              </button>
            )}
            {browsingHarness === 'dsh' ? (
              <>
                {filteredDshGroups.map(group => (
                  <div key={group.id} className={css.modelGroup}>
                    <div className={css.modelGroupLabel}>{group.name}</div>
                    {group.models.map(model => {
                      const selected = !isAuto && activeHarness === 'dsh' && activeProvider === group.id && activeModelId === model.id
                      const defaultEffort = model.defaultEffort ?? model.efforts?.[0]?.id
                      return (
                        <button
                          key={`${group.id}:${model.id}`}
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          className={css.modelOption}
                          data-selected={selected || undefined}
                          onClick={() => selectRouter(
                            'dsh',
                            group.id,
                            model.id,
                            currentEffort && model.efforts?.some(e => e.id === currentEffort)
                              ? currentEffort
                              : (defaultEffort ?? ''),
                          )}
                        >
                          <span className={css.modelOptionMain}>
                            <span className={css.modelOptionName}>{model.name}</span>
                            {model.efforts && model.efforts.length > 0 && (
                              <span className={css.modelOptionHint}>
                                {model.efforts.map(e => effortLabel(e.id, t, e.name)).join(' / ')}
                              </span>
                            )}
                          </span>
                          {selected && <IconCheckOutlineRegular size={14} className={css.modelCheck} />}
                        </button>
                      )
                    })}
                  </div>
                ))}

                {filteredDshGroups.length === 0 && (
                  <div className={css.modelEmpty}>{t('pulse.noMatch')}</div>
                )}
              </>
            ) : (
              <>
                {!query.trim() && (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={!isAuto && activeHarness === browsingHarness && !data.config?.model}
                    className={css.modelOption}
                    data-selected={(!isAuto && activeHarness === browsingHarness && !data.config?.model) || undefined}
                    onClick={() => selectRouter(browsingHarness, '', '', '')}
                  >
                    <span className={css.modelOptionMain}>
                      <span className={css.modelOptionName}>
                        {harnessDisplayName(browsingHarness)} · {t('pulse.harnessDefaultModel')}
                      </span>
                      <span className={css.modelOptionSub}>{t('pulse.harnessDefaultModelDesc')}</span>
                    </span>
                    {!isAuto && activeHarness === browsingHarness && !data.config?.model && (
                      <IconCheckOutlineRegular size={14} className={css.modelCheck} />
                    )}
                  </button>
                )}

                {filteredExternalModels.map(model => {
                  const selected = !isAuto && activeHarness === browsingHarness && activeModelId === model.id
                  const defaultEffort = model.defaultEffort ?? model.efforts?.[0]?.id
                  return (
                    <button
                      key={`${browsingHarness}:${model.id}`}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={css.modelOption}
                      data-selected={selected || undefined}
                      onClick={() => selectRouter(
                        browsingHarness,
                        '',
                        model.id,
                        currentEffort && model.efforts?.some(e => e.id === currentEffort)
                          ? currentEffort
                          : (defaultEffort ?? ''),
                      )}
                    >
                      <span className={css.modelOptionMain}>
                        <span className={css.modelOptionName}>{model.name}</span>
                        {model.efforts && model.efforts.length > 0 && (
                          <span className={css.modelOptionHint}>
                            {model.efforts.map(e => effortLabel(e.id, t, e.name)).join(' / ')}
                          </span>
                        )}
                      </span>
                      {selected && <IconCheckOutlineRegular size={14} className={css.modelCheck} />}
                    </button>
                  )
                })}

                {filteredExternalModels.length === 0 && query.trim() && (
                  <div className={css.modelEmpty}>{t('pulse.noMatch')}</div>
                )}
              </>
            )}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

/** Use the compact segmented control until named strategies need a menu. */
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
