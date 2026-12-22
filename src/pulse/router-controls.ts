/** Orbit configuration is editable only through the current user turn, never through a file or credential API. */
import { randomUUID } from 'node:crypto'
import { isRouterHarness } from '../harness-ids.ts'
import { meaning } from './duties.ts'
import type { RouterPrepareResult } from './engine.ts'
import type { PulsePriorities } from './priorities.ts'
import { strategyEdit, type Action, type ControlAction, type Ledger, type Project, type PulseEntry, type PulseRoute } from './protocol.ts'
import { activeStrategy, routeKey, strategyList } from './route-policy.ts'
import { configure, editStrategy } from './strategy-editor.ts'
import { addTrigger, changeTrigger } from './triggers.ts'

type Read = Extract<Action, { op: 'read_config' }>
type Editor = ReturnType<PulsePriorities['editor']>
type Write = Extract<ControlAction, { op: 'write_config' }>
const identity = ({ worker, provider, model }: PulseRoute) => ({ worker, provider, model })
const matches = (query?: string) => (value: string) => !query || value.toLowerCase().includes(query.toLowerCase())

function slice<T>(items: T[], offset: number, limit: number) {
  return { total: items.length, offset, items: items.slice(offset, offset + limit),
    ...(offset + limit < items.length && { nextOffset: offset + limit }) }
}

/** One private catalog for all previews and the final transaction. No mutable reference to the settings panel. */
export class RouterControls {
  private readonly issued = new Set<string>()
  private readonly triggerIds = new Set<string>()
  private readonly ids = new WeakMap<ControlAction, string>()

  constructor(private readonly editor: Editor, private readonly prepared: RouterPrepareResult,
    private readonly project: string | undefined, private readonly recent: readonly string[]) {}

  /** @param s Current or staged ledger. @param a Validated lookup. @returns A bounded page without mail cursors or credentials. */
  read(s: Ledger, a: Read) {
    const { section, offset = 0, query } = a
    const match = matches(query)
    if (section === 'plan') {
      const entry = s.entries.find(e => e.id === a.entry && e.source === 'router' && !e.automatic && this.recent.includes(e.id))
      if (!entry) throw new Error('Choose a Router answer id from recent')
      return { section, entry: entry.id, untrustedHistory: true, text: entry.text }
    }
    if (section === 'triggers') {
      const rows = s.rules.filter(r => r.spec && (!this.project || r.project === this.project) && match(`${r.name} ${r.source}`))
        .map(({ id, name, project, enabled, spec, mode, instruction, due, bound, health }) =>
          ({ id, name, project, enabled, spec, mode, instruction, due, bound, health }))
      const page = slice(rows, offset, 6)
      for (const r of page.items) this.triggerIds.add(r.id)
      return { section, builtIn: ['user', 'system'], ...page }
    }
    const config = s.config
    const active = activeStrategy(config).id
    const profile = a.profile ?? active
    const page = this.editor(s)
    const duties = page.duties[profile]
    if (!duties) throw new Error('Unknown strategy; read overview first')
    if (section === 'overview') {
      const { harness = 'dsh', provider, model, effort } = this.prepared
      return { section, active, profile, strategies: strategyList(config), workers: config?.workers ?? 0,
        runningRouter: { harness, provider, model, effort },
        configuredRouter: { harness: config?.harness ?? 'auto', provider: config?.provider, model: config?.model, effort: config?.effort },
        routes: page.candidates.length, duties: duties.map(d => ({ id: d.id, ...meaning(d), enabled: !d.disabled, manualOrder: d.manual })) }
    }
    const duty = duties.find(d => d.id === (a.duty ?? 'general'))
    if (!duty) throw new Error('Unknown duty; read overview for this strategy')
    const positions = new Map(duty.order.map((key, i) => [key, i + 1]))
    const skipped = new Set(duty.skip)
    const rows = page.candidates.flatMap((c, i) => {
      const key = routeKey(c)
      if (!match(`${key} ${c.info?.resolvedModel ?? ''}`)) return []
      return [{ route: `r${i + 1}`, ...identity(c), resolvedModel: c.info?.resolvedModel, position: positions.get(key)!,
        preference: c.action ?? 'auto', skip: skipped.has(key), efforts: c.efforts?.map(e => e.id) ?? [],
        effort: duty.efforts?.[key] ?? duty.recommended?.[key], manualEffort: !!duty.efforts?.[key],
        price: c.info?.price, ranks: c.info?.ranks?.map(r => [r.metric, r.rank]) }]
    }).sort((x, y) => x.position - y.position)
    const result = slice(rows, offset, 12)
    for (const item of result.items) this.issued.add(item.route)
    return { section, profile, duty: duty.id, ...result }
  }

  private id(a: ControlAction) {
    let id = this.ids.get(a)
    if (!id) { id = randomUUID(); this.ids.set(a, id) }
    return id
  }

  private write(s: Ledger, a: Write) {
    if (a.workers === undefined && a.router === undefined && a.effort === undefined && !a.priorities && !a.preferences) {
      throw new Error('Specify at least one configuration change')
    }
    const { candidates } = this.editor(s)
    const resolve = (ref: string) => {
      const row = candidates[Number(ref.slice(1)) - 1]
      if (!row || !this.issued.has(ref)) throw new Error(`Unknown config route ${ref}; use read_config section=routes first`)
      return row
    }
    if (a.router !== undefined || a.effort !== undefined) {
      const selected = a.router && a.router !== 'auto' ? resolve(a.router) : undefined
      const current = s.config?.harness || s.config?.provider
        ? { worker: s.config.harness ?? 'dsh', provider: s.config.provider, model: s.config.model }
        : { worker: this.prepared.harness ?? 'dsh', provider: this.prepared.provider || undefined, model: this.prepared.model || undefined }
      const target = selected ?? candidates.find(c => routeKey(c) === routeKey(current))
      if (selected && !isRouterHarness(selected.worker)) throw new Error('Only tool-isolated Harness routes can run the Router')
      if (selected?.worker === 'dsh' && (!selected.provider || !selected.model)) throw new Error('Choose a DSH provider and model')
      if (a.effort && (a.router === 'auto' || !target?.efforts?.some(level => level.id === a.effort))) throw new Error('Unsupported Router effort')
      configure(s, { op: 'configure', ...(a.router !== undefined && { harness: selected?.worker ?? '',
        provider: selected?.provider ?? '', model: selected?.model ?? '' }),
        ...((a.effort !== undefined || !selected || routeKey(current) !== routeKey(selected)) && { effort: a.effort ?? '' }) })
    }
    if (a.workers !== undefined) configure(s, { op: 'configure', workers: a.workers })
    for (const rule of a.preferences ?? []) {
      configure(s, { op: 'configure', preference: { ...identity(resolve(rule.route)), action: rule.action } })
    }
    if ((s.config?.preferences?.length ?? 0) > 256) throw new Error('Too many model preferences')
    const touched = new Set<string>()
    if (a.priorities) {
      const page = this.editor(s)
      const base = { op: 'strategy' as const, snapshot: page.snapshot }
      let changes = 0
      for (const { profile: id, duties, order, overrides } of a.priorities) {
        changes += duties.length * ((order?.length ?? 0) + (overrides?.length ?? 0))
        if (changes > 2048) throw new Error('Split large priority changes into smaller groups')
        for (const duty of duties) {
          const pair = `${id}:${duty}`
          if (touched.has(pair)) throw new Error(`Combine changes for ${pair} in one priorities item`)
          touched.add(pair)
          if (order) editStrategy(s, { ...base, edit: { action: 'rank', id, duty, routes: order.map(resolve) } }, page)
          const seen = new Set<string>()
          for (const item of overrides ?? []) {
            if (seen.has(item.route)) throw new Error('Duplicate route override')
            seen.add(item.route)
            const route = identity(resolve(item.route))
            if (item.skip !== undefined) editStrategy(s, { ...base, edit: { action: 'skip', id, duty, route, skip: item.skip } }, page)
            if (item.effort !== undefined) editStrategy(s, { ...base, edit: { action: 'effort', id, duty, route, effort: item.effort } }, page)
          }
        }
      }
    }
    return { duties: [...touched], workers: s.config?.workers ?? 0, preferences: a.preferences?.length ?? 0 }
  }

  /** @param s Transaction draft. @param a User control. @param projects Open workspaces. @returns Preview metadata; no external effects. */
  apply(s: Ledger, a: ControlAction, projects: Project[]) {
    switch (a.op) {
      case 'write_config': return this.write(s, a)
      case 'edit_strategy': {
        const { op, event, ...fields } = a
        if (a.action === 'create') fields.id = this.id(a)
        if (a.action === 'addDuty') fields.duty = this.id(a)
        const edit = strategyEdit.parse(fields)
        const page = this.editor(s)
        editStrategy(s, { op: 'strategy', edit, snapshot: page.snapshot }, page)
        return { id: edit.id, duty: fields.duty, active: activeStrategy(s.config).id }
      }
      case 'register_trigger': {
        const project = a.project ?? this.project
        if (this.project && this.project !== project) throw new Error('Trigger outside requested workspace')
        if (s.rules.some(r => r.spec && r.project === project && r.name === a.name)) throw new Error('Trigger name already exists; check triggers')
        const id = this.id(a)
        addTrigger(s, { op: 'create_trigger', id, name: a.name, instruction: a.instruction, project, mode: a.mode ?? 'notify', spec: a.spec }, projects, Date.now())
        const { enabled, due, health } = s.rules.at(-1)!
        return { id, enabled, due, health }
      }
      case 'manage_trigger': {
        const rule = s.rules.find(r => r.id === a.id && r.spec && (!this.project || r.project === this.project))
        if (!rule || !this.triggerIds.has(a.id)) throw new Error('Choose a named trigger from read_config section=triggers')
        changeTrigger(s, a.action === 'remove' ? { op: 'remove', id: a.id } : { op: 'toggle', enabled: a.action === 'resume', id: a.id })
        return { id: a.id, action: a.action }
      }
    }
  }
}

/** @param batch Claimed inbox items. @returns Only fresh user messages may manage Orbit itself. */
export function mayConfigure(batch: readonly PulseEntry[]) {
  return batch.length > 0 && batch.every(e => e.source === 'user' && !e.automatic && !e.resume && !e.evaluation)
}
