/** Strategy mutations operate on the displayed catalog, not on transient numeric model indexes. */
import { isRouterHarness } from '../harness-ids.ts'
import { dutiesFor, maxDuties, meaning } from './duties.ts'
import type { Ledger, PulseCommand, PulseRoute, PulseRouterConfig, RoutingPage } from './protocol.ts'
import { activeStrategy, routeKey, strategyList } from './route-policy.ts'

type PageEdit = Extract<PulseCommand, { op: 'strategy' }>
type EditCommand = PageEdit | { op: 'strategy'; snapshot: string; revision?: number;
  edit: { action: 'rank'; id: string; duty: string; routes: PulseRoute[] } }

/** @param config Draft settings. @param id Strategy being activated. */
export function selectStrategy(config: PulseRouterConfig, id: string) {
  const item = strategyList(config).find(p => p.id === id && p.enabled)
  if (!item) throw new Error('Strategy unavailable')
  if (item.name) config.profile = id
  else delete config.profile
  config.mode = item.base
}

/** @param s Draft ledger. @param command User edit. @param page Last displayed catalog with its freshness token. */
export function editStrategy(s: Ledger, command: EditCommand, page?: Required<Pick<RoutingPage, 'snapshot' | 'duties' | 'candidates'>>) {
  const config = s.config ??= {}
  const { edit } = command
  const items = strategyList(config)
  const current = items.find(p => p.id === edit.id)
  const custom = config.custom?.find(p => p.id === edit.id)
  if (command.revision !== undefined && command.revision !== (config.strategyRevision ?? 0)) throw new Error('Strategy changed')
  if (!current && edit.action !== 'create') throw new Error('Unknown strategy')
  if ('name' in edit && !('duty' in edit) && ['智能', '均衡', '高效'].includes(edit.name)) throw new Error('Reserved strategy name')
  if ('name' in edit && !('duty' in edit) && items.some(p => p.id !== edit.id && (p.name ?? p.id).toLowerCase() === edit.name.toLowerCase())) {
    throw new Error('Duplicate strategy name')
  }
  if (edit.action === 'select') selectStrategy(config, edit.id)
  else if (edit.action === 'enable') {
    const disabled = new Set(config.disabled)
    if (edit.enabled) disabled.delete(edit.id)
    else disabled.add(edit.id)
    config.disabled = [...disabled]
  } else if (edit.action === 'rename' || edit.action === 'remove') {
    if (!custom) throw new Error('Built-in strategy')
    if (edit.action === 'rename') custom.name = edit.name
    else {
      config.custom = config.custom!.filter(p => p.id !== edit.id)
      config.disabled = config.disabled?.filter(id => id !== edit.id)
      if (s.orders) delete s.orders[edit.id]
      if (s.duties) delete s.duties[edit.id]
    }
  } else {
    if (!page || command.snapshot !== page.snapshot) throw new Error('Refresh priorities first')
    const duties = s.duties ??= {}
    if (edit.action === 'create' || edit.action === 'copy') {
      const source = edit.source ?? 'balanced'
      const from = items.find(p => p.id === source)
      const list = page.duties[source]
      if (!from || !list || source === edit.id) throw new Error('Invalid source strategy')
      if (edit.action === 'create') {
        if (current) throw new Error('Duplicate strategy')
        if ((config.custom?.length ?? 0) >= 32) throw new Error('Too many strategies')
        ;(config.custom ??= []).push({ id: edit.id, name: edit.name, base: from.base })
      } else {
        if (!custom) throw new Error('Built-in strategy')
        custom.base = from.base
      }
      duties[edit.id] = structuredClone(dutiesFor(s, source))
    } else {
      const list = duties[edit.id] ??= dutiesFor(s, edit.id).map(d => structuredClone(d))
      const duty = list.find(d => d.id === edit.duty)
      if ('name' in edit && list.some(d => d.id !== edit.duty && meaning(d).name.toLowerCase() === edit.name.toLowerCase())) {
        throw new Error('Duplicate duty name')
      }
      if (edit.action === 'addDuty') {
        if (duty || list.length >= maxDuties) throw new Error('Duty unavailable')
        list.splice(list.length - 1, 0, { id: edit.duty, name: edit.name, description: edit.description })
      } else if (edit.action === 'move' || edit.action === 'skip' || edit.action === 'rank') {
        // A pre-duty client can only edit a legacy custom profile, never one built-in role by accident.
        if (!edit.duty && !custom) throw new Error('Choose a duty')
        const targets = edit.duty ? list.filter(d => d.id === edit.duty) : list
        if (!targets.length) throw new Error('Unknown duty')
        for (const target of targets) {
          const shown = page.duties[edit.id]?.find(d => d.id === target.id)
          const keys = edit.action === 'rank' ? edit.routes.map(routeKey) : [routeKey(edit.route)]
          if (!shown || !keys.length || keys.some(k => !shown.order.includes(k))) throw new Error('Unknown duty route')
          const promoted = new Set(keys)
          if (promoted.size !== keys.length) throw new Error('Duplicate duty route')
          const previous = target.override
          const skip = new Set(previous?.skip)
          if (edit.action === 'skip') {
            const key = keys[0]!
            if (edit.skip) skip.add(key)
            else skip.delete(key)
            target.override = { order: previous?.order ?? [], skip: [...skip] }
          } else {
            const order = shown.order.filter(k => !promoted.has(k))
            const position = edit.action === 'rank' ? 0 : edit.position
            if (position > order.length) throw new Error('Invalid position')
            order.splice(position, 0, ...keys)
            const visible = new Set(shown.order)
            let index = 0
            const merged = previous?.order.map(k => visible.has(k) ? order[index++]! : k) ?? []
            target.override = { order: [...merged, ...order.slice(index)], skip: [...skip] }
          }
        }
      } else {
        if (!duty) throw new Error('Unknown duty')
        if (edit.action === 'effort') {
          const key = routeKey(edit.route)
          const candidate = page.candidates.find(c => routeKey(c) === key)
          if (!candidate || (edit.effort !== null && !candidate.efforts?.some(e => e.id === edit.effort))) {
            throw new Error('Unsupported Worker effort')
          }
          if (edit.effort !== null) (duty.efforts ??= {})[key] = edit.effort
          else if (duty.efforts) {
            delete duty.efforts[key]
            if (!Object.keys(duty.efforts).length) delete duty.efforts
          }
        } else if (edit.action === 'editDuty') {
          duty.name = edit.name
          duty.description = edit.description
        } else if (edit.action === 'removeDuty') list.splice(list.indexOf(duty), 1)
        else if (edit.action === 'enableDuty') {
          if (duty.id === 'general' && !edit.enabled) throw new Error('Keep the fallback duty enabled')
          duty.disabled = !edit.enabled
        } else {
          delete duty.override
          delete duty.efforts
        }
      }
    }
    if (s.orders) delete s.orders[edit.id]
  }
  selectStrategy(config, activeStrategy(config).id)
  config.strategyRevision = (config.strategyRevision ?? 0) + 1
}

/** @param s Orbit ledger draft. @param c Partial change from the settings page or a validated Router tool. */
export function configure(s: Ledger, c: Extract<PulseCommand, { op: 'configure' }>) {
  const next: PulseRouterConfig = { ...(s.config ?? {}) }
  if (c.harness !== undefined) {
    if (c.harness) {
      if (!isRouterHarness(c.harness)) throw new Error('Router requires native session tool isolation')
      next.harness = c.harness
      if (c.harness !== 'dsh') delete next.provider
    } else {
      delete next.harness
      delete next.provider
      delete next.model
    }
  }
  if (c.provider !== undefined) {
    if (c.provider) next.provider = c.provider
    else delete next.provider
  }
  if (c.model !== undefined) {
    if (c.model) next.model = c.model
    else delete next.model
  }
  const isExternal = Boolean(next.harness && next.harness !== 'dsh')
  if (!isExternal && (!next.provider || !next.model)) {
    delete next.provider
    delete next.model
    if (next.harness === 'dsh') delete next.harness
  }
  if (c.effort !== undefined) {
    if (c.effort) next.effort = c.effort
    else delete next.effort
  }
  if (c.mode !== undefined) {
    selectStrategy(next, c.mode)
    if (next.strategyRevision !== undefined) next.strategyRevision++
  }
  if (c.workers !== undefined) {
    if (c.workers) next.workers = c.workers
    else delete next.workers
  }
  if (c.preference) {
    const rule = c.preference
    const others = (next.preferences ?? []).filter(item => routeKey(item) !== routeKey(rule))
    if (rule.action !== 'auto') others.push({ ...rule, action: rule.action })
    if (others.length) next.preferences = others
    else delete next.preferences
  }
  if (next.harness || next.provider || next.model || next.effort || next.mode || next.workers || next.preferences) s.config = next
  else delete s.config
}
