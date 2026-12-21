/** A single router consumes a durable inbox. Only workers own long-lived task history. */
import { randomUUID } from 'node:crypto'
import { EvaluationError, evaluationError, evaluationFailure, evaluationReplies, type EvaluationProgress } from './evaluation-copy.ts'
import {
  createToolResultMessage,
  type AssistantMessage,
  type RequestMessage,
  type ToolCallId,
  type ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { PulseExtensions, PulseSignal, PulseWorkerProgress } from './extensions.ts'
import type { LocalModelOverride, LocalModelOverridePatch } from './model-overrides.ts'
import { buildRouterToolSchemas, compactRouteHint, nativeRouterPolicy } from './native-tools.ts'
import {
  action as actionSchema,
  isPulseTimeout,
  recall,
  PULSE_ROUTER_BUILD,
  type Action,
  type Ledger,
  type Project,
  type OutputRequest,
  type RouteCandidate,
  type RoutingPage,
  type TaskArchiveRequest,
  type PulseCommand,
  type PulseEntry,
  type PulseLiveRouter,
  type PulseLiveStep,
  type PulseLiveThread,
  type PulseModelGroup,
  type PulseProcessMeta,
  type PulseRoute,
  type PulseRouterConfig,
  type PulseStrategyMode,
  type PulseThread,
  type PulseTimeout,
  type PulseView,
  type PulseWorkerCatalogEntry,
} from './protocol.ts'
import {
  applyActions,
  extractPartialReply,
  looksLikeWorkerQuestion,
  parseDecision,
  policy,
  readIndex,
  stopThread,
} from './router.ts'
import { activeStrategy, routeKey } from './route-policy.ts'
import { dutyChoices, dutyDirectory, type DispatchDuty } from './duties.ts'
import { editStrategy, selectStrategy } from './strategy-editor.ts'
import { prioritize, PulsePriorities, type PriorityCatalog } from './priorities.ts'
import { bounded } from './bounded.ts'
import { OUTPUT_PAGE } from './archive.ts'
import { changeFocus, focusSummary } from './focus.ts'
import { PulseRecall, type PulseHistorySource } from './recall.ts'
import type { PulseStore } from './store.ts'
import { failThreadTasks, requestRecheck, returnTasks, settleQuestion, takeTasks, taskById, taskContext, transition } from './tasks.ts'
import { addTrigger, approveGoal, type ConditionCache, dueTriggers, nextDue, eventInput, eventPolicy, settleEvent } from './triggers.ts'
import { createGoal, resumedGoal } from './event-goals.ts'
import { Mailboxes, type MailCredentials } from './mailboxes.ts'
import type { MailBinding } from './trigger-schema.ts'
import { applyReview, parseReview, reviewInput, reviewPolicy, reviewTools } from './task-review.ts'

export interface RouterPrepareResult {
  harness?: string
  provider: string
  model: string
  modelName?: string
  effort?: string
  strategy?: PulseStrategyMode
  models?: PulseModelGroup[]
  workers?: PulseWorkerCatalogEntry[]
  harnessLoad?: Record<string, {
    activeThreads: number
    monthlyDispatches: number
    quotaUsedPercent?: number
    quotaWindow?: string
  }>
  routes: PulseRoute[]
  hints: object[]
  leaders?: number[]
  duties?: DispatchDuty[]
  candidates?: RouteCandidate[]
  priorityCatalog?: PriorityCatalog
}

export interface RouterInferOptions {
  evaluation?: boolean
  harness?: string
  effort?: string
  onStream?: (delta: { type: 'reasoning' | 'text'; text: string }) => void
}

export interface RouterTurnRequest {
  evaluation?: boolean
  provider: string
  model: string
  system: string
  messages: readonly RequestMessage[]
  tools: readonly ToolSchema[]
  signal: AbortSignal
  effort?: string
  onStream?: (delta: { type: 'reasoning' | 'text'; text: string } | { type: 'tool-call'; id: string; name: string }) => void
}

export interface RouterTurnResponse {
  message: AssistantMessage
  text: string
  toolCalls: readonly {
    id: ToolCallId
    name: string
    arguments: Readonly<Record<string, unknown>>
  }[]
}

export interface RouterPort {
  credentials?(): MailCredentials | undefined
  history?: PulseHistorySource
  projects(): Project[]
  projectSummary?(project: Project): object | undefined
  projectBrief?(project: Project): Promise<object>
  readProjectFile?(project: Project, path: string): Promise<object>
  defaultModel?(): { provider: string; model: string; effort?: string } | undefined
  models?(): PulseModelGroup[]
  workers?(activeByWorker?: Readonly<Record<string, number>>): PulseWorkerCatalogEntry[]
  recordDispatch?(worker: string): void
  researchModel?(model: string, query?: string, signal?: AbortSignal): Promise<object>
  updateModelInfo?(patch: LocalModelOverridePatch): LocalModelOverride
  refreshModels?(): Promise<PulseModelGroup[]>
  onModelsChanged?(listener: () => void): () => void
  prepare(config?: PulseRouterConfig, activeByWorker?: Readonly<Record<string, number>>, preview?: boolean): Promise<RouterPrepareResult>
  inferTurn?(request: RouterTurnRequest): Promise<RouterTurnResponse>
  infer(provider: string, model: string, system: string, input: string, signal: AbortSignal, options?: RouterInferOptions): Promise<string>
}

export interface PulseLimits { workers: number; steps: number; timeoutMs: number; batchMs: number }
type Running = { controller: AbortController; input?: () => void; done?: Promise<void> }
const timeoutMessage = '调度超时：请检查任务状态后再重新调度。'
function describe(e: unknown): string {
  if (isPulseTimeout(e)) return timeoutMessage
  const raw = String(e instanceof Error ? e.message : e).trim()
  return raw.slice(0, 350) || 'Orbit error'
}
const MAX_LIVE_REASONING = 12_000
const MAX_LIVE_TEXT = 24_000
const MAX_PERSIST_REASONING = 4000
const MAX_TRIAGE_ROUNDS = 2
const STREAM_THROTTLE_MS = 65
const MAX_FALLBACK_RESULTS_CHARS = 18_000

/** Pick a snappy default reasoning effort when the user has not explicitly pinned one. */
function pickDefaultEffort(
  requested: string | undefined,
  efforts: readonly { readonly id: string }[] | undefined,
  modelDefault: string | undefined,
): string | undefined {
  const supported = (id: string | undefined): id is string =>
    Boolean(id) && (!efforts?.length || efforts.some(e => e.id === id))
  if (supported(requested)) return requested
  if (efforts?.length) {
    const heavy = modelDefault && /^(high|xhigh|max)$/iu.test(modelDefault)
    if (!modelDefault || heavy) {
      for (const fast of ['medium', 'balanced', 'low']) {
        if (supported(fast)) return fast
      }
    }
  }
  return supported(modelDefault) ? modelDefault : undefined
}

const watches = (ext: PulseExtensions) => ext.triggers.filter(t => !['user', 'router', 'worker_ask'].includes(t.id))

/** Top-level messages acquire workspace ownership when the Router dispatches them. */
function recentChat(state: Ledger, project: string | undefined, limit: number, chars: number) {
  const allowed = project ? new Set(state.threads.filter(t => t.project === project).map(t => t.id)) : undefined
  const rows = []
  for (let i = state.entries.length - 1; i >= 0 && rows.length < limit; i--) {
    const e = state.entries[i]!
    if (e.evaluation || e.automatic || !(e.source === 'router' || (e.source === 'user' && e.state === 'handled'))) continue
    const targets = allowed ? e.targets?.filter(id => allowed.has(id)) : e.targets
    if (allowed) {
      if ((e.project && e.project !== project) || (e.thread && !allowed.has(e.thread))) continue
      if (!e.project && !e.thread && !targets?.length) continue
    }
    rows.push({ id: e.id, source: e.source, text: e.text.slice(0, chars), ...(targets?.length && { targets }) })
  }
  return rows.reverse()
}

function appendBounded(current: string, delta: string, limit: number): string {
  const next = current + delta
  return next.length <= limit ? next : next.slice(-limit)
}

function toPersistedSteps(steps: readonly PulseLiveStep[]): NonNullable<PulseProcessMeta['steps']> {
  return steps.slice(-24).map(({ id, kind, label, detail, state }) => ({
    id,
    kind,
    label: label.slice(0, 160),
    ...(detail ? { detail: detail.slice(0, 240) } : {}),
    state,
  }))
}

export class PulseEngine {
  readonly recall: PulseRecall
  private readonly active = new Map<string, Running>()
  private readonly liveThreads = new Map<string, PulseLiveThread>()
  private readonly triageCounts = new Map<string, number>()
  private readonly listeners = new Set<() => void>()
  private readonly lifetime = new AbortController()
  private readonly unsubscribe: () => void
  private readonly unsubscribeModels: () => void
  private readonly clock: ReturnType<typeof setInterval>
  private wake?: ReturnType<typeof setTimeout>
  private notifyTimer: ReturnType<typeof setTimeout> | undefined
  private loop: Promise<void> | undefined
  private evaluating: Promise<void> | undefined
  private evaluationProgress: PulseView['evaluationProgress']
  private liveRouter: PulseLiveRouter | undefined
  private cachedModels: PulseModelGroup[] = []
  private cachedWorkers: PulseWorkerCatalogEntry[] = []
  private refreshingModels = false
  private pendingModelRefresh = false
  private activeRouter: PulseView['activeRouter']
  private error: string | PulseTimeout = ''
  private step = 0
  private router = ''
  private epoch = 0
  private routingEpoch = 0
  private prioritiesUsed = false
  private readonly priorities: PulsePriorities
  private readonly conditions: ConditionCache = new Map()
  private readonly mailboxes: Mailboxes
  private processing: string[] = []
  private interrupted: string | undefined
  private notification: AbortController | undefined

  constructor(private readonly store: PulseStore, private readonly ext: PulseExtensions,
    private readonly port: RouterPort, private readonly limits: PulseLimits) {
    this.mailboxes = new Mailboxes(store, () => port.credentials?.(), () => { this.emit(true); this.schedule() })
    this.priorities = new PulsePriorities(store, port, limits.timeoutMs, () => this.emit(true))
    if (store.state.threads.some(t => ['queued', 'running', 'stopping'].includes(t.status)) || store.state.entries.some(e => e.state === 'pending')) {
      store.commit(s => {
        for (const t of s.threads) if (['queued', 'running', 'stopping'].includes(t.status)) {
          if (t.status === 'queued' && t.messages.some(m => m.taskIds?.some(id => taskById(s, id)?.links.some(l => l.thread === t.id && l.state === 'queued')))) continue
          failThreadTasks(s, t.id, 'Interrupted before the result could be confirmed')
          t.status = 'interrupted'
          t.messages = []
        }
        for (const e of s.entries) if (e.state === 'pending') {
          const task = resumedGoal(s, e)
          if (e.evaluation && task?.status === 'analyzing') {
            e.state = 'failed'
            transition(task, 'blocked', evaluationReplies[e.evaluation].interrupted)
          } else if (task && ['received', 'analyzing'].includes(task.status)) transition(task, 'received')
          else if (task || (e.source === 'worker_ask' && !e.taskIds?.length)) e.state = 'failed'
        }
      })
    }
    this.pruneOutput()
    this.recall = new PulseRecall(store, () => port.projects(), port.history)
    this.unsubscribe = ext.listen((source, event, rule) => this.receive(source, event, rule))
    this.unsubscribeModels = port.onModelsChanged?.(() => this.modelsChanged()) ?? (() => {})
    this.clock = setInterval(() => {
      try { this.tick() } catch (error) { this.error = describe(error); this.emit(true) }
    }, 1000)
    this.clock.unref?.()
    if (port.models) this.cachedModels = port.models()
    this.triggerModelRefresh()
    this.schedule()
    if (store.state.threads.some(t => t.status === 'queued')) queueMicrotask(() => this.pump())
  }

  /** Recheck the enabled Worker list after provider, account or selection settings change. */
  modelsChanged() {
    this.priorities.page = undefined
    this.triggerModelRefresh(true)
  }

  private triggerModelRefresh(force = false) {
    if (!this.port.refreshModels || this.lifetime.signal.aborted) return
    if (this.refreshingModels) {
      if (force) this.pendingModelRefresh = true
      return
    }
    this.refreshingModels = true
    this.pendingModelRefresh = false
    void this.port.refreshModels().then(models => {
      if (this.lifetime.signal.aborted) return
      if (force) {
        this.cachedWorkers = []
        this.activeRouter = undefined
        this.priorities.version++
      }
      if (force || models.length) this.cachedModels = models
      if (models.length && this.error === 'No DSH text model available') this.error = ''
      this.syncActiveRouterFromCatalog()
      this.emit(true)
      if (force && this.prioritiesUsed) void this.routing(true).catch(error => {
        if (!this.lifetime.signal.aborted) console.warn('Orbit catalog refresh unavailable', error)
      })
    }, () => {}).finally(() => {
      this.refreshingModels = false
      if (this.pendingModelRefresh && !this.lifetime.signal.aborted) {
        this.pendingModelRefresh = false
        this.triggerModelRefresh(true)
      }
    })
  }

  /** Event streams belong to this scheduler, not the longer-lived HTTP server. */
  get signal(): AbortSignal { return this.lifetime.signal }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(immediate = false) {
    if (this.lifetime.signal.aborted || !this.listeners.size) return
    if (immediate) {
      if (this.notifyTimer) { clearTimeout(this.notifyTimer); this.notifyTimer = undefined }
      for (const listener of [...this.listeners]) {
        try { listener() } catch { /* ignore subscriber error */ }
      }
      return
    }
    if (this.notifyTimer) return
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined
      if (this.lifetime.signal.aborted) return
      for (const listener of [...this.listeners]) {
        try { listener() } catch { /* ignore subscriber error */ }
      }
    }, STREAM_THROTTLE_MS)
  }

  private syncActiveRouterFromCatalog() {
    const models = this.port.models?.() ?? this.cachedModels
    if (models.length) this.cachedModels = models
    const workers = this.port.workers?.(this.activeThreadsByWorker()) ?? this.cachedWorkers
    if (workers.length) this.cachedWorkers = workers
    const cfg = this.store.state.config
    const requestedHarness = cfg?.harness?.trim()

    if (requestedHarness && requestedHarness !== 'dsh') {
      const worker = this.cachedWorkers.find(w => w.id === requestedHarness)
      const picked = (cfg?.model ? worker?.models.find(m => m.id === cfg.model) : undefined)
        ?? worker?.models[0]
      const modelId = cfg?.model || picked?.id || ''
      const validEffort = pickDefaultEffort(cfg?.effort, picked?.efforts, picked?.defaultEffort)
      this.activeRouter = {
        harness: requestedHarness,
        model: modelId,
        name: picked?.name || modelId || requestedHarness,
        ...(validEffort ? { effort: validEffort } : {}),
      }
      this.router = [requestedHarness, modelId || 'default'].join(' · ')
      return
    }

    let provider: PulseModelGroup | undefined
    let model: PulseModelGroup['models'][number] | undefined
    if (cfg?.provider && cfg?.model) {
      provider = this.cachedModels.find(p => p.id === cfg.provider)
      model = provider?.models.find(m => m.id === cfg.model)
    }
    if (!provider || !model) {
      // Default: DSH + first available enabled DSH model.
      provider = this.cachedModels.find(p => p.models.length > 0)
      model = provider?.models[0]
    }
    if (provider && model) {
      const validEffort = pickDefaultEffort(cfg?.effort, model.efforts, model.defaultEffort)
      this.activeRouter = {
        harness: 'dsh',
        provider: provider.id,
        model: model.id,
        name: model.name,
        ...(validEffort ? { effort: validEffort } : {}),
      }
      this.router = `${provider.id} · ${model.id}`
      return
    }

    // Fallback when DSH has no models: preview the first available external harness.
    const fallbackWorker = this.cachedWorkers.find(w => w.id !== 'dsh')
    if (fallbackWorker) {
      const picked = fallbackWorker.models[0]
      const modelId = picked?.id || ''
      const fallbackEffort = pickDefaultEffort(undefined, picked?.efforts, picked?.defaultEffort)
      this.activeRouter = {
        harness: fallbackWorker.id,
        model: modelId,
        name: picked?.name || modelId || fallbackWorker.label,
        ...(fallbackEffort ? { effort: fallbackEffort } : {}),
      }
      this.router = [fallbackWorker.id, modelId || 'default'].join(' · ')
    }
  }

  async dispose() {
    clearInterval(this.clock)
    clearTimeout(this.wake)
    if (this.notifyTimer) clearTimeout(this.notifyTimer)
    this.unsubscribe()
    this.unsubscribeModels()
    this.lifetime.abort()
    for (const task of this.active.values()) task.controller.abort()
    await Promise.allSettled([this.loop, this.evaluating, this.mailboxes.dispose(), this.priorities.dispose(), ...[...this.active.values()].map(task => task.done)])
    await this.recall.dispose()
    this.store.history.close()
    this.listeners.clear()
  }

  private activeThreadsByWorker(): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const t of this.store.state.threads) {
      if (t.status === 'running' || t.status === 'queued') {
        counts[t.route.worker] = (counts[t.route.worker] ?? 0) + 1
      }
    }
    return counts
  }

  private capacity(catalog?: readonly PulseWorkerCatalogEntry[]) {
    const harnesses = catalog?.length ?? this.ext.workers.filter(w => w.kind === 'harness' && w.routes().length > 0).length
    const auto = Math.max(1, harnesses * 2)
    const limit = this.store.state.config?.workers || this.limits.workers || auto
    return { used: this.active.size, limit, auto: this.limits.workers || auto }
  }

  /** @param initialize Fill missing scores after a catalog change. @returns Private model evidence and every strategy order. */
  async routing(initialize = false): Promise<RoutingPage> {
    const epoch = this.routingEpoch
    const prepared = await bounded(this.port.prepare(this.store.state.config, this.activeThreadsByWorker(), true), this.lifetime.signal)
    this.lifetime.signal.throwIfAborted()
    if (epoch !== this.routingEpoch) throw new Error('Routing settings changed')
    const { harness, provider, model, effort, candidates, priorityCatalog } = prepared
    return { router: { harness: harness ?? 'dsh', provider, model, ...(effort && { effort }) },
      candidates: priorityCatalog?.candidates ?? candidates ?? [], ...(priorityCatalog && { catalogDate: priorityCatalog.catalogDate }),
      ...this.priorities.resolve(prepared, initialize) }
  }

  private pruneOutput() {
    const runs = this.store.state.entries.flatMap(e => e.process?.output ? [e.process.output] : [])
    for (const live of this.liveThreads.values()) if (live.run) runs.push(live.run)
    try { this.store.history.prune(runs) } catch (error) { console.warn('Orbit output cleanup unavailable', error) }
  }

  /** @param page Local history request. @returns A private page, never a broadcast. */
  history(page: OutputRequest | TaskArchiveRequest) {
    if (this.lifetime.signal.aborted) throw new Error('Orbit closed')
    if (page.op === 'task_archive') return this.store.history.tasks(page, this.store.state)
    if (!this.store.state.entries.some(e => e.source === 'worker' && e.process?.output === page.run)
      && ![...this.liveThreads.values()].some(live => live.run === page.run)) throw new Error('Unknown output')
    return this.store.history.output(page.run, page.before)
  }

  view(): PulseView {
    const peeked = this.port.models?.() ?? []
    const models = peeked.length ? peeked : this.cachedModels
    if (models.length) {
      this.cachedModels = models
      if (!this.activeRouter) this.syncActiveRouterFromCatalog()
    } else if (this.port.refreshModels) {
      this.triggerModelRefresh()
    }
    const activeByWorker = this.activeThreadsByWorker()
    const peekedWorkers = this.port.workers?.(activeByWorker) ?? []
    const workers = peekedWorkers.length ? peekedWorkers : this.cachedWorkers
    if (peekedWorkers.length) this.cachedWorkers = peekedWorkers
    if (!this.activeRouter && (models.length || workers.length)) this.syncActiveRouterFromCatalog()
    const liveThreadsObj: Record<string, PulseLiveThread> = {}
    for (const [id, live] of this.liveThreads) {
      liveThreadsObj[id] = { ...live, steps: [...live.steps] }
    }
    const hasLive = Boolean(this.liveRouter || this.liveThreads.size)
    const { mailCursors: _privateMail, orders: _privateOrders, duties: _privateDuties, ...publicState } = this.store.state
    return {
      ...publicState,
      processing: [...this.processing, ...(this.evaluating ? this.store.state.entries.filter(e => e.evaluation && e.state === 'pending' && resumedGoal(this.store.state, e)?.status === 'analyzing').map(e => e.id) : [])],
      priorityVersion: this.priorities.version,
      ...(this.evaluationProgress && { evaluationProgress: this.evaluationProgress }),
      projects: this.port.projects(),
      sources: watches(this.ext).map(t => t.id),
      threads: this.store.state.threads.map(({ messages, ...thread }) => thread).sort((a, b) => b.updated - a.updated),
      archiveVersion: this.store.history.version,
      capacity: this.capacity(peekedWorkers.length ? peekedWorkers : undefined),
      busy: Boolean(this.loop),
      step: this.step,
      router: this.router,
      routerRuntime: { build: PULSE_ROUTER_BUILD, timeoutMs: this.limits.timeoutMs },
      strategy: activeStrategy(this.store.state.config).base,
      ...(this.activeRouter ? { activeRouter: this.activeRouter } : {}),
      ...(models.length ? { models } : {}),
      ...(workers.length ? { workers } : {}),
      ...(hasLive ? {
        live: {
          ...(this.liveRouter ? { router: { ...this.liveRouter, steps: [...this.liveRouter.steps] } } : {}),
          threads: liveThreadsObj,
        },
      } : {}),
      ...(typeof this.error === 'string' ? { error: this.error } : { error: timeoutMessage, routerTimeout: this.error }),
    }
  }

  /** @param input Local authenticated binding, never routed through the model or the event log. @returns A one-use authorization link or an empty result for IMAP. */
  bindMailbox(input: MailBinding) {
    this.lifetime.signal.throwIfAborted()
    return this.mailboxes.bind(input)
  }

  /** @param id Mail trigger to remove. @returns Refreshed public state after credential deletion. */
  async removeMailbox(id: string) {
    this.lifetime.signal.throwIfAborted()
    this.request({ op: 'toggle', id, enabled: false })
    await this.mailboxes.disconnect(id)
    return this.request({ op: 'remove', id })
  }

  request(c: PulseCommand): PulseView {
    this.lifetime.signal.throwIfAborted()
    if (c.op === 'view') return this.view()
    if (c.op === 'send' || c.op === 'evaluate') {
      this.ext.dispatch('user', c)
      return this.view()
    }
    this.store.commit(s => {
      switch (c.op) {
        case 'confirm_task': approveGoal(s, c.id, this.port.projects()); break
        case 'create_trigger': addTrigger(s, c, this.port.projects(), Date.now()); break
        case 'strategy': editStrategy(s, c, this.priorities.page); break
        case 'focus': changeFocus(s, c); break
        case 'configure': {
          const next: PulseRouterConfig = { ...(s.config ?? {}) }
          if (c.harness !== undefined) {
            if (c.harness) {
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
          break
        }
        case 'stop': stopThread(s, c.id); break
        case 'recheck': requestRecheck(s, c.id, c.supplement); break
        case 'retry':
        case 'dismiss': {
          const requested = taskById(s, c.id)
          const e = s.entries.find(row => row.id === (requested?.inputs?.[0] ?? c.id))
          const task = requested ?? (e && resumedGoal(s, e))
          if (!e || (e.state !== 'failed' && task?.status !== 'blocked')) throw new Error('Inbox changed')
          if (task) {
            if (task.status !== 'blocked' || (task.dependencyBlocked && c.op === 'retry')) throw new Error('Resolve the prerequisite first')
            if (c.op === 'dismiss') {
              delete task.dependencyBlocked
              transition(task, 'dismissed')
            } else if (task.retryReview) {
              delete task.retryReview
              transition(task, 'review', task.reason)
              break
            } else {
              if (task.links.length || e.source !== 'user') throw new Error('Continue the linked task instead of replaying a worker')
              task.isolated = true
              transition(task, 'received')
            }
            if (task.inputs && !e.evaluation) break
          }
          if (c.op === 'retry' && e.automatic && !s.rules.some(r => r.id === e.triggerId && r.enabled && r.spec)) throw new Error('Trigger is inactive')
          delete e.failure
          e.state = c.op === 'retry' ? 'pending' : 'ignored'
          break
        }
        case 'toggle':
        case 'remove': {
          const rule = s.rules.find(r => r.id === c.id)
          if (!rule || c.id === 'user') throw new Error('Trigger changed')
          if (c.op === 'remove' && rule.spec?.kind === 'mail' && (rule.bound || rule.health !== 'unbound')) throw new Error('Disconnect the mailbox first')
          if (c.op === 'toggle' && c.enabled) {
            if (rule.spec?.kind === 'mail' && (!rule.bound || rule.health === 'auth' || rule.health === 'cursor')) throw new Error('Bind the mailbox first')
            if (rule.spec?.kind === 'timer') rule.due = nextDue(rule.spec, Date.now())
            delete rule.health
            rule.enabled = true
          } else {
            rule.enabled = false
            if (rule.health === 'authorizing') rule.health = 'auth'
            for (const task of s.tasks ?? []) if (task.triggerId === rule.id && task.confirmation && !task.links.length && task.status !== 'dismissed') {
              if (c.op === 'remove') transition(task, 'dismissed')
              else { task.confirmation = 'required'; transition(task, 'blocked', 'Awaiting user confirmation') }
            }
            if (c.op === 'remove') {
              for (const e of s.entries) if (e.triggerId === rule.id && (e.state === 'pending' || e.state === 'failed')) {
                e.state = 'ignored'
                delete e.failure
              }
              s.rules.splice(s.rules.indexOf(rule), 1)
              if (s.mailCursors) delete s.mailCursors[rule.id]
            }
          }
          break
        }
        case 'edit':
        case 'forget': {
          const note = s.notes.find(n => n.id === c.id && n.revision === c.revision)
          if (!note) throw new Error('Note changed')
          if (c.op === 'forget') s.notes.splice(s.notes.indexOf(note), 1)
          else Object.assign(note, { body: c.body, tags: c.tags, revision: c.revision + 1, updated: Date.now(), origin: 'user' })
          break
        }
      }
    })
    if (c.op === 'remove' || (c.op === 'toggle' && !c.enabled)) {
      this.conditions.delete(c.id)
      this.mailboxes.cancel(c.id)
      if (this.processing.some(id => this.store.state.entries.some(e => e.id === id && e.triggerId === c.id))) this.notification?.abort()
    }
    if (c.op === 'focus') {
      this.emit(true)
      return this.view()
    }
    if (c.op === 'configure' || c.op === 'strategy') {
      if (c.op === 'configure' && c.workers !== undefined) this.pump()
      this.routingEpoch++
      this.priorities.page = undefined
      this.error = ''
      this.syncActiveRouterFromCatalog()
      this.emit(true)
      return this.view()
    }
    if (c.op === 'retry' || c.op === 'recheck') this.error = ''
    this.epoch++
    if (c.op === 'stop') this.active.get(c.id)?.controller.abort()
    this.emit(true)
    this.schedule()
    return this.view()
  }

  private tick() {
    const now = Date.now()
    this.mailboxes.tick(now)
    const due = dueTriggers(this.store.state, now, this.conditions)
    if (due) {
      this.store.commit(due)
      this.emit(true)
      this.schedule()
    }
    if (this.store.state.focus?.suggestions.some(s => s.expiresAt <= now)) {
      this.store.commit(s => { if (s.focus) s.focus.suggestions = s.focus.suggestions.filter(item => item.expiresAt > now) })
      this.emit(true)
    }
    for (const r of this.store.state.rules) if (!r.spec && r.enabled && r.due && r.due <= now) {
      this.ext.dispatch('timer', { ...(r.project && { project: r.project }), text: r.instruction, id: `${r.id}:${r.due}` }, r.id)
    }
  }

  private receive(source: string, event: PulseSignal, ruleId?: string) {
    if (this.lifetime.signal.aborted || !event.id || typeof event.text !== 'string') return
    if (source === 'user') {
      if (taskById(this.store.state, event.id) || this.store.state.entries.some(e => e.id === event.id) || this.store.history.seen(event.id) || this.store.history.find(event.id)) return
      if (event.project && !this.port.projects().some(p => p.id === event.project)) throw new Error('Workspace unavailable')
      this.store.commit(s => {
        if (event.evaluation && event.replaces) {
          const previous = s.entries.find(e => e.id === event.replaces && e.source === 'user' && e.evaluation && e.state === 'failed')
          const task = previous && resumedGoal(s, previous)
          if (!previous || task?.status !== 'blocked') throw new Error('Inbox changed')
          previous.state = 'handled'
          transition(task, 'dismissed')
        }
        const thread = event.thread ? s.threads.find(t => t.id === event.thread) : undefined
        if (event.thread && (!thread || (event.project && thread.project !== event.project))) throw new Error('Unknown thread')
        const recent = event.task ? taskById(s, event.task) : undefined
        const prior = event.task && !recent ? this.store.history.find(event.task) : undefined
        const reference = recent ?? prior?.task
        if (event.task && (!reference || (event.project && reference.project && reference.project !== event.project)
          || (thread && !reference.links.some(l => l.thread === thread.id)))) throw new Error('Task reference unavailable')
        const project = event.project ?? thread?.project ?? reference?.project
        const entry: PulseEntry = { id: event.id, triggerId: 'user', at: Date.now(), ...(project && { project }), ...(event.thread && { thread: event.thread }),
          ...(event.task && { task: event.task }), ...(event.evaluation && { evaluation: event.evaluation }), source, state: 'pending', text: event.text }
        s.entries.push(entry)
        if (prior && (prior.task.status === 'completed' || prior.task.status === 'dismissed')) {
          entry.discussion = { id: prior.task.id, request: prior.text.slice(0, 600), status: prior.task.status, outcome: prior.task.reason }
        }
      })
      if (event.thread) this.triageCounts.delete(event.thread)
      this.error = ''
      this.notification?.abort()
      this.emit(true)
      this.schedule()
      return
    }
    const ids = this.store.state.rules.filter(r => !r.spec && r.enabled && r.source === source && (!r.project || r.project === event.project)
      && (!r.thread || r.thread === event.thread) && (!ruleId || ruleId === r.id)).map(r => r.id)
    if (!ids.length) return
    try {
      this.store.commit(s => {
        for (const r of s.rules.filter(item => ids.includes(item.id))) {
          const id = `${r.id}:${event.id.slice(0, 180)}`
          if (s.entries.some(e => e.id === id) || this.store.history.seen(id)) continue
          r.fired = Date.now()
          if (!r.repeat) r.enabled = false
          else if (r.due && r.every) r.due = r.fired + r.every
          const project = event.project ?? r.project
          s.entries.push({ id, source, triggerId: r.id, triggerName: r.name, ...(project && { project }), at: r.fired, state: 'pending',
            text: source === 'timer' ? r.instruction : `${r.instruction}\n${event.text.slice(0, 1000)}`, ...(event.thread && { thread: event.thread }) })
        }
      })
      this.emit(true)
      this.schedule()
    } catch (error) { this.error = describe(error); this.emit(true) }
  }

  private pending(): PulseEntry[] {
    const all = this.store.state.entries.filter(e => e.state === 'pending' && !(e.evaluation && this.evaluating)
      && (!e.automatic || this.store.state.rules.some(r => r.id === e.triggerId && r.enabled)))
    const urgent = all.find(e => e.source === 'user') ?? all.find(e => e.source === 'worker_ask')
    if (!urgent) {
      // A dependency release continues work, not the original event. The task status is the durable wake-up.
      for (const ready of this.store.state.tasks ?? []) {
        if (!ready.inputs || !ready.isolated || !['received', 'analyzing'].includes(ready.status)) continue
        const origin = this.store.state.entries.find(e => e.id === ready.inputs![0] && !e.evaluation && (e.source === 'user' || ready.confirmation === 'approved'))
        if (origin) return [{ ...origin, project: ready.project, resume: ready.id, isolated: true }]
      }
    }
    const review = !urgent && this.store.state.tasks?.find(t => t.status === 'review')
    if (review) return [{ id: review.id, at: review.updated, source: 'task_review', state: 'pending', text: 'Review', project: review.project }]
    const first = urgent ?? all[0]
    if (!first) return []
    if (first.source === 'worker_ask' || first.isolated || first.evaluation || resumedGoal(this.store.state, first)?.isolated) return [first]
    const batch = []
    let chars = 0
    for (const e of all) {
      if (e.project !== first.project || e.source !== first.source) continue
      if (e.isolated || e.evaluation || resumedGoal(this.store.state, e)?.isolated) break
      if ((first.source === 'worker_ask' || first.source === 'worker') && e.thread !== first.thread) continue
      if (batch.length >= 16 || chars + e.text.length > 18000) break
      chars += e.text.length
      batch.push(e)
    }
    return batch
  }

  private schedule() {
    if (this.lifetime.signal.aborted || this.loop || this.wake || !this.pending().length) return
    this.wake = setTimeout(() => {
      delete this.wake
      this.loop = this.route().then(() => {
        this.loop = undefined
        this.emit(true)
        this.schedule()
      }, error => {
        this.error = describe(error)
        this.loop = undefined
        this.liveRouter = undefined
        this.emit(true)
      })
    }, this.limits.batchMs)
  }

  /** A submitted evaluation owns one inbox item. Normal dispatch stays available during calibration. */
  private async evaluate(entry: PulseEntry, locale: 'zh' | 'en') {
    const copy = evaluationReplies[locale]
    const deadline = AbortSignal.timeout(this.limits.timeoutMs)
    const prepareSignal = AbortSignal.any([this.lifetime.signal, deadline])
    const epoch = this.routingEpoch
    let count = 0
    let text: string
    let progress: EvaluationProgress | undefined
    try {
      const prepared = await bounded(this.port.prepare(this.store.state.config, this.activeThreadsByWorker(), true), prepareSignal)
      if (epoch !== this.routingEpoch) throw new EvaluationError('changed')
      this.prioritiesUsed = true
      count = await this.priorities.evaluate(prepared, {
        criteria: entry.text, signal: this.lifetime.signal,
        progress: value => {
          progress = value
          this.evaluationProgress = { id: entry.id, ...value }
          this.emit(true)
        },
      })
      text = copy.success.replace('{n}', String(count))
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      const failure = evaluationError(error, 'preparation')
      text = evaluationFailure(locale, failure, this.limits.timeoutMs, progress)
    } finally {
      this.evaluationProgress = undefined
    }
    if (this.lifetime.signal.aborted) return
    this.store.commit(s => {
      const request = s.entries.find(e => e.id === entry.id && e.state === 'pending')
      const task = request && resumedGoal(s, request)
      if (!request || task?.status !== 'analyzing') return
      request.state = count ? 'handled' : 'failed'
      transition(task, count ? 'completed' : 'blocked', text)
      if (count) s.entries.push({ id: randomUUID(), source: 'router', state: 'notice', evaluation: locale, taskIds: [task.id], responseTo: entry.id, text, at: Date.now() })
    })
  }

  private async route() {
    const trace = randomUUID()
    const startedAt = Date.now()
    const batch = this.pending()
    if (!batch.length) return
    // Restart once for an incoming correction, then finish the claimed snapshot before taking more.
    const restarted = this.interrupted === batch[0]!.id
    this.interrupted = undefined
    const routingEpoch = this.routingEpoch
    const superseded = (epoch: number) => {
      if (epoch !== this.epoch || routingEpoch !== this.routingEpoch) return true
      if (restarted) return false
      const latest = this.pending()
      const changed = latest.length !== batch.length || latest.some((e, i) => e.id !== batch[i]?.id)
      if (changed) this.interrupted = batch[0]!.id
      return changed
    }
    if (batch.some(e => e.evaluation || resumedGoal(this.store.state, e))) this.store.commit(s => {
      for (const e of batch) {
        if (e.source !== 'user' && !e.resume) continue
        const task = resumedGoal(s, e) ?? (e.evaluation ? createGoal(s, [e]) : undefined)
        if (task) transition(task, 'analyzing')
      }
    })
    if (batch[0]?.evaluation) {
      this.evaluating = this.evaluate(batch[0], batch[0].evaluation).catch(error => {
        this.error = describe(error)
      }).finally(() => {
        this.evaluating = undefined
        this.emit(true)
        this.schedule()
      })
      return
    }
    this.processing = batch.filter(e => e.source !== 'task_review').map(e => e.id)
    const priority = new AbortController()
    if (batch[0]?.source !== 'user') this.notification = priority
    const deadline = AbortSignal.timeout(this.limits.timeoutMs)
    const signal = AbortSignal.any([this.lifetime.signal, priority.signal, deadline])
    const runtime = { build: PULSE_ROUTER_BUILD, timeoutMs: this.limits.timeoutMs }
    let phase: PulseTimeout['phase'] = 'prepare'
    let lastStepStart = startedAt
    let longestStepMs = 0
    let repeatedReads = false
    // Another lookup needs time for two model calls: the lookup and a final decision.
    const beginStep = () => {
      const now = Date.now()
      longestStepMs = Math.max(longestStepMs, now - lastStepStart)
      lastStepStart = now
      phase = 'model'
      if (repeatedReads) return 'repeated-reads'
      if (this.step + 1 >= this.limits.steps) return 'step-limit'
      if (now - startedAt + 2 * longestStepMs >= this.limits.timeoutMs) return 'time-budget'
      return undefined
    }
    this.step = 0
    this.error = ''
    this.liveRouter = {
      startedAt,
      step: 0,
      phase: 'preparing',
      reasoning: '',
      replyPreview: '',
      steps: [],
    }
    this.emit(true)
    try {
      const snapshot = await bounded(this.port.prepare(this.store.state.config, this.activeThreadsByWorker()), signal)
      if (routingEpoch !== this.routingEpoch) return
      this.prioritiesUsed = true
      const review = batch[0]?.source === 'task_review' ? taskById(this.store.state, batch[0].id) : undefined
      const scope = review && (review.links.at(-1)?.duty ?? { profile: activeStrategy(this.store.state.config).id, id: 'general' })
      const prepared = prioritize(snapshot, this.store.state, this.priorities.resolve(snapshot), scope)
      const duties = prepared.duties
      const { harness = 'dsh', provider, model, modelName, effort, strategy, models, workers, harnessLoad, routes, hints, leaders } = prepared
      if (models?.length) this.cachedModels = models
      if (workers?.length) this.cachedWorkers = workers
      this.activeRouter = {
        harness,
        ...(provider ? { provider } : {}),
        model,
        ...(modelName ? { name: modelName } : {}),
        ...(effort ? { effort } : {}),
      }
      this.router = harness === 'dsh'
        ? `${provider} · ${model}`
        : [harness, model || 'default'].join(' · ')
      if (this.liveRouter) {
        this.liveRouter.harness = harness
        this.liveRouter.model = modelName || model || harness
        if (effort) this.liveRouter.effort = effort
        this.emit(true)
      }
      if (batch[0]?.source === 'task_review') {
        phase = 'model'
        await this.review(batch[0].id, prepared, signal, trace)
        return
      }
      const event = batch[0]!
      if (event.automatic) {
        const rule = this.store.state.rules.find(r => r.spec && r.enabled && r.id === event.triggerId)
        if (!rule || (rule.project && !this.port.projects().some(p => p.id === rule.project))) throw new Error('Trigger or workspace unavailable')
        const harnesses = new Set(this.ext.workers.filter(w => w.kind === 'harness').map(w => w.id))
        const offer = eventInput(this.store.state, event, rule, routes, harnesses, duties)
        const input = JSON.stringify(offer)
        phase = 'model'
        this.step = 1
        if (this.liveRouter) { this.liveRouter.step = 1; this.liveRouter.phase = 'thinking'; this.emit(true) }
        this.store.record({ trace, mode: 'event', harness, model, system: eventPolicy, input, id: event.id })
        const raw = await bounded(this.port.infer(provider, model, eventPolicy, input, signal, { harness, ...(effort && { effort }) }), signal)
        signal.throwIfAborted()
        this.store.record({ trace, mode: 'event', raw })
        if (routingEpoch !== this.routingEpoch) return
        if (rule.project && !this.port.projects().some(p => p.id === rule.project)) throw new Error('Workspace unavailable')
        this.store.commit(s => settleEvent(s, event.id, offer, raw, Date.now()))
        this.pump()
        return
      }
      let researchCount = 0
      const seenReads = new Set<string>()
      let recallPages = 0
      const applyModelPatch = (a: Extract<Action, { op: 'update_model_info' }>) => {
        const pricePerMillion = a.priceInput !== undefined || a.priceOutput !== undefined
          ? { input: a.priceInput ?? a.priceOutput ?? 0, output: a.priceOutput ?? a.priceInput ?? 0 }
          : undefined
        const patch: LocalModelOverridePatch = {
          model: a.model,
          ...(a.summary ? { summary: a.summary } : {}),
          ...(a.tags?.length ? { tags: a.tags } : {}),
          ...(a.priceInput !== undefined ? { priceInput: a.priceInput } : {}),
          ...(a.priceOutput !== undefined ? { priceOutput: a.priceOutput } : {}),
          ...(a.benchmarkNote ? { benchmarkNote: a.benchmarkNote } : {}),
          ...(a.rankHint !== undefined ? { rankHint: a.rankHint } : {}),
        }
        const saved = this.port.updateModelInfo?.(patch)
        const target = a.model.trim().toLowerCase()
        for (const h of hints) {
          const rec = h as Record<string, unknown>
          const rModel = typeof rec.model === 'string' ? rec.model.toLowerCase() : ''
          const rResolved = typeof rec.resolvedModel === 'string' ? rec.resolvedModel.toLowerCase() : ''
          if (rModel === target || rResolved === target || rModel.endsWith(`/${target}`)) {
            delete rec.insightMissing
            if (patch.summary) rec.summary = patch.summary
            if (patch.tags) rec.tags = patch.tags
            if (pricePerMillion) rec.pricePerMillion = pricePerMillion
            if (patch.benchmarkNote) rec.benchmarkNote = patch.benchmarkNote
            if (patch.rankHint !== undefined) rec.rankHint = patch.rankHint
          }
        }
        return saved ?? patch
      }

      const resolveProjectMatch = (projects: readonly Project[], key: string): Project | undefined => {
        const trimmed = key.trim()
        return projects.find(p => p.id === trimmed)
          ?? projects.find(p => p.name.toLowerCase() === trimmed.toLowerCase())
      }

      const buildShortlist = (currentBatch: readonly PulseEntry[]): number[] => {
        const shortlist = new Set<number>()
        const rawBatchText = currentBatch.map(e => e.text).join(' ')
        const named = rawBatchText.toLowerCase()
        const mentionRe = /@([a-z0-9_-]+)(?:\/([a-z0-9._:@-]+))?(?::(plan|build|chat))?/giu
        for (const match of rawBatchText.matchAll(mentionRe)) {
          const head = (match[1] ?? '').toLowerCase()
          const subModel = match[2]?.toLowerCase()
          if (subModel) {
            for (const [i, r] of routes.entries()) {
              if (r.worker.toLowerCase() === head && r.model?.toLowerCase().includes(subModel)) {
                shortlist.add(i)
              }
            }
          }
          let addedForWorker = 0
          for (const [i, r] of routes.entries()) {
            if (r.worker.toLowerCase() === head) {
              shortlist.add(i)
              if (++addedForWorker >= 4) break
            }
          }
        }
        for (const [i, r] of routes.entries()) if (r.model && named.includes(r.model.toLowerCase())) shortlist.add(i)
        for (const i of leaders ?? []) shortlist.add(i)
        for (const worker of this.ext.workers) {
          const i = routes.findIndex(r => r.worker === worker.id)
          if (i >= 0) shortlist.add(i)
        }
        for (const i of routes.keys()) shortlist.add(i)
        return [...shortlist]
      }

      const executeReadAction = async (
        op: 'recall' | 'find' | 'models' | 'inspect' | 'project_brief' | 'read_project_file' | 'research_model' | 'update_model_info',
        args: Readonly<Record<string, unknown>>,
        project: string | undefined,
        projects: readonly Project[],
      ): Promise<{ result: object; duplicate?: boolean; isError?: boolean }> => {
        phase = 'tool'
        signal.throwIfAborted()
        if (op === 'recall') {
          const parsed = recall.safeParse({ ...args, op })
          if (!parsed.success || batch.some(e => e.source !== 'user')) return { isError: true, result: { error: 'Invalid or unauthorized recall request' } }
          const input = parsed.data
          const key = `recall:${JSON.stringify(input)}`
          if (seenReads.has(key) || recallPages >= 3) return { duplicate: true, result: { tool: op, hint: 'Use the available excerpts; no more duplicate or additional lookups.' } }
          seenReads.add(key)
          recallPages++
          try {
            const page = await bounded(this.recall.query(input, project, signal), signal)
            this.liveRouter?.steps.push({ id: randomUUID(), kind: 'find', label: 'recall',
              detail: input.query ?? input.action, state: 'done', at: Date.now() })
            return { result: { recall: input.action, untrustedHistory: true, ...page } }
          } catch (error) {
            signal.throwIfAborted()
            return { isError: true, result: { tool: op, error: 'Recall unavailable. Check filters, cursor, reference and workspace.' } }
          }
        }
        if (op === 'find') {
          const query = typeof args.query === 'string' ? args.query.trim() : ''
          const key = `find:${query.toLowerCase()}`
          if (seenReads.has(key)) {
            return { duplicate: true, result: { alreadyFetched: true, tool: 'find', query, hint: 'Already searched above; use the previous result.' } }
          }
          seenReads.add(key)
          const found = readIndex(this.store.state, project, query)
          this.liveRouter?.steps.push({
            id: randomUUID(),
            kind: 'find',
            label: `find "${query}"`,
            detail: `${found.threads.length} threads · ${found.notes.length} notes`,
            state: 'done',
            at: Date.now(),
          })
          return { result: { query, ...found } }
        }
        if (op === 'models') {
          const query = typeof args.query === 'string' ? args.query.trim() : ''
          const offset = typeof args.offset === 'number' && Number.isInteger(args.offset) && args.offset >= 0 ? args.offset : 0
          const plan = duties?.find(d => d.id === args.duty)
          if (args.duty !== undefined && !plan) return { isError: true, result: { error: 'Unknown or disabled duty' } }
          const key = `models:${plan?.id ?? ''}:${query.toLowerCase()}:${offset}`
          if (seenReads.has(key)) {
            return { duplicate: true, result: { alreadyFetched: true, tool: 'models', query, offset, hint: 'Already queried above.' } }
          }
          seenReads.add(key)
          const options = plan ? dutyChoices(plan, routes, hints) : routes.map((route, i) => ({ route, hint: hints[i]! }))
          const matches = options.filter(({ route }) => JSON.stringify(route).toLowerCase().includes(query.toLowerCase()))
            .map(({ hint }) => compactRouteHint(hint))
          this.liveRouter?.steps.push({
            id: randomUUID(),
            kind: 'models',
            label: `models "${query}"`,
            detail: `${matches.length} matched`,
            state: 'done',
            at: Date.now(),
          })
          return { result: { query, duty: plan?.id, offset, total: matches.length, routes: matches.slice(offset, offset + 8) } }
        }
        if (op === 'inspect') {
          const threadId = typeof args.thread === 'string' ? args.thread.trim() : ''
          const key = `inspect:${threadId}`
          if (seenReads.has(key)) {
            return { duplicate: true, result: { alreadyFetched: true, tool: 'inspect', thread: threadId, hint: 'Thread already inspected above; do not repeat.' } }
          }
          seenReads.add(key)
          const t = this.store.state.threads.find(item => item.id === threadId && (!project || item.project === project))
          if (!t) return { isError: true, result: { inspect: threadId, error: 'Unknown thread' } }
          const live = this.liveThreads.get(t.id)
          const recentOutputs = this.store.state.entries
            .filter(e => e.thread === t.id && e.source === 'worker')
            .slice(-3)
            .map(e => ({ at: e.at, text: e.text.slice(-1000) }))
          this.liveRouter?.steps.push({
            id: randomUUID(),
            kind: 'inspect',
            label: t.title,
            detail: live ? `${t.status} · ${live.phase}` : t.status,
            state: 'done',
            at: Date.now(),
          })
          return {
            result: {
              inspect: t.id,
              title: t.title,
              project: t.project,
              status: t.status,
              route: t.route,
              plan: Boolean(t.plan),
              queuedMessages: t.messages.length,
              updated: t.updated,
              live: live ? {
                phase: live.phase,
                elapsedMs: Math.max(0, Date.now() - live.startedAt),
                steps: live.steps.slice(-8).map(st => ({ label: st.label, detail: st.detail, state: st.state })),
                reasoningTail: live.reasoning.slice(-400),
                textTail: live.text.slice(-1000),
              } : null,
              recentOutputs,
            },
          }
        }
        if (op === 'project_brief') {
          const projKey = typeof args.project === 'string' ? args.project.trim() : ''
          const targetProject = resolveProjectMatch(projects, projKey)
          if (!targetProject) return { isError: true, result: { project_brief: projKey, error: 'Unknown workspace project' } }
          const key = `project_brief:${targetProject.id}`
          if (seenReads.has(key)) {
            return { duplicate: true, result: { alreadyFetched: true, tool: 'project_brief', project: targetProject.id, hint: 'Workspace brief already fetched above.' } }
          }
          seenReads.add(key)
          const stepId = randomUUID()
          this.liveRouter?.steps.push({
            id: stepId,
            kind: 'project',
            label: targetProject.name,
            state: 'running',
            at: Date.now(),
          })
          this.emit(true)
          const brief = this.port.projectBrief
            ? await bounded(this.port.projectBrief(targetProject), signal)
            : targetProject
          const st = this.liveRouter?.steps.find(item => item.id === stepId)
          if (st) {
            const stack = Array.isArray((brief as { stack?: unknown }).stack)
              ? ((brief as { stack: string[] }).stack).slice(0, 3).join(', ')
              : ''
            st.state = 'done'
            if (stack) st.detail = stack
          }
          return { result: { project_brief: brief } }
        }
        if (op === 'read_project_file') {
          const projKey = typeof args.project === 'string' ? args.project.trim() : ''
          const relPath = typeof args.path === 'string' ? args.path.trim() : ''
          const targetProject = resolveProjectMatch(projects, projKey)
          if (!targetProject) return { isError: true, result: { read_project_file: projKey, path: relPath, error: 'Unknown workspace project' } }
          if (!relPath) return { isError: true, result: { read_project_file: targetProject.id, error: 'Missing relative path' } }
          const key = `read_project_file:${targetProject.id}:${relPath}`
          if (seenReads.has(key)) {
            return { duplicate: true, result: { alreadyFetched: true, tool: 'read_project_file', project: targetProject.id, path: relPath, hint: 'File already read above.' } }
          }
          seenReads.add(key)
          const stepId = randomUUID()
          this.liveRouter?.steps.push({
            id: stepId,
            kind: 'project',
            label: `${targetProject.name}/${relPath}`,
            state: 'running',
            at: Date.now(),
          })
          this.emit(true)
          const content = this.port.readProjectFile
            ? await bounded(this.port.readProjectFile(targetProject, relPath), signal)
            : { error: 'File reading unavailable' }
          const hasError = Boolean((content as { error?: unknown }).error) || (content as { ok?: boolean }).ok === false
          const st = this.liveRouter?.steps.find(item => item.id === stepId)
          if (st) st.state = hasError ? 'error' : 'done'
          return {
            isError: hasError,
            result: { read_project_file: { project: targetProject.id, ...content } },
          }
        }
        if (op === 'research_model') {
          const targetModel = typeof args.model === 'string' ? args.model.trim() : ''
          const query = typeof args.query === 'string' ? args.query.trim() : undefined
          const key = `research_model:${targetModel.toLowerCase()}:${(query ?? '').toLowerCase()}`
          if (seenReads.has(key)) {
            return { duplicate: true, result: { alreadyFetched: true, research_model: targetModel, hint: 'Already researched above.' } }
          }
          if (researchCount >= 2) {
            return { result: { research_model: targetModel, available: false, reason: 'Per-turn web research limit (2) reached' } }
          }
          if (!this.port.researchModel) {
            return { result: { research_model: targetModel, available: false, reason: 'Web research unavailable' } }
          }
          seenReads.add(key)
          researchCount += 1
          const stepId = randomUUID()
          this.liveRouter?.steps.push({
            id: stepId,
            kind: 'research',
            label: targetModel,
            ...(query ? { detail: query } : {}),
            state: 'running',
            at: Date.now(),
          })
          this.emit(true)
          const found = await bounded(this.port.researchModel(targetModel, query, signal), signal)
          const st = this.liveRouter?.steps.find(item => item.id === stepId)
          if (st) st.state = (found as { available?: boolean }).available === false ? 'error' : 'done'
          return { result: { research_model: targetModel, ...found } }
        }
        const parsed = actionSchema.safeParse({ op: 'update_model_info', ...args })
        if (!parsed.success || parsed.data.op !== 'update_model_info') {
          return { isError: true, result: { error: parsed.success ? 'Invalid update_model_info' : parsed.error.issues[0]?.message ?? 'Invalid model update' } }
        }
        const saved = applyModelPatch(parsed.data)
        this.liveRouter?.steps.push({
          id: randomUUID(),
          kind: 'status',
          label: `update ${parsed.data.model}`,
          ...(parsed.data.benchmarkNote ? { detail: parsed.data.benchmarkNote } : {}),
          state: 'done',
          at: Date.now(),
        })
        return { result: { updated_model: saved } }
      }

      const commitDecision = (
        planActions: readonly Action[],
        handled: readonly string[] | undefined,
        currentBatch: readonly PulseEntry[],
        projects: readonly Project[],
        source: string,
        project: string | undefined,
        applyModelPatches: boolean,
      ) => {
        if (routingEpoch !== this.routingEpoch) return
        for (const a of planActions) {
          if (a.op === 'start') {
            const targetRoute = routes[a.route]
            const routeLabel = targetRoute ? [targetRoute.worker, targetRoute.model].filter(Boolean).join(' · ') : undefined
            this.liveRouter?.steps.push({
              id: randomUUID(),
              kind: 'dispatch',
              label: a.title,
              ...(routeLabel ? { detail: routeLabel } : {}),
              state: 'done',
              at: Date.now(),
            })
          } else if (a.op === 'send') {
            const targetThread = this.store.state.threads.find(t => t.id === a.thread)
            this.liveRouter?.steps.push({
              id: randomUUID(),
              kind: 'dispatch',
              label: targetThread?.title ?? a.thread,
              state: 'done',
              at: Date.now(),
            })
          } else if (a.op === 'steer') {
            const targetThread = this.store.state.threads.find(t => t.id === a.thread)
            this.liveRouter?.steps.push({
              id: randomUUID(),
              kind: 'steer',
              label: targetThread?.title ?? a.thread,
              ...(a.brief ? { detail: a.brief.slice(0, 120) } : {}),
              state: 'done',
              at: Date.now(),
            })
          }
        }
        const processModelLabel = harness === 'dsh'
          ? (modelName || model)
          : [harness, modelName || model].filter(Boolean).join(' · ')
        const processMeta: PulseProcessMeta | undefined = this.liveRouter && (
          this.liveRouter.reasoning.trim() || this.liveRouter.steps.length > 0
        ) ? {
          durationMs: Math.max(0, Date.now() - startedAt),
          ...(this.liveRouter.reasoning.trim() ? { reasoning: this.liveRouter.reasoning.trim().slice(-MAX_PERSIST_REASONING) } : {}),
          ...(this.liveRouter.steps.length ? { steps: toPersistedSteps(this.liveRouter.steps) } : {}),
          model: processModelLabel,
          ...(effort ? { effort } : {}),
        } : undefined
        const s = this.store.state
        this.store.commit(draft => applyActions(
          draft,
          [...currentBatch],
          [...planActions],
          routes,
          watches(this.ext).map(t => t.id),
          handled ? [...handled] : [],
          [...projects],
          processMeta,
          'commit',
          duties,
        ))
        for (const a of planActions) {
          if (applyModelPatches && a.op === 'update_model_info') {
            applyModelPatch(a)
          } else if (a.op === 'steer') {
            const liveThread = this.liveThreads.get(a.thread)
            if (liveThread) {
              liveThread.steps.push({
                id: randomUUID(),
                kind: 'steer',
                label: 'Orbit steer',
                ...(a.brief ? { detail: a.brief.slice(0, 140) } : {}),
                state: 'done',
                at: Date.now(),
              })
              if (liveThread.steps.length > 32) liveThread.steps.splice(0, liveThread.steps.length - 32)
            }
          }
        }
        this.liveRouter = undefined
        this.emit(true)
        this.pump()
        if (source === 'user') {
          for (const rule of s.rules) if ((!rule.project || rule.project === project) && rule.enabled && rule.source === 'ai') {
            this.ext.dispatch('ai', { id: trace, ...(project && { project }), text: 'Dispatch completed' }, rule.id)
          }
        }
      }

      // Native DSH turns keep earlier tool results in the message history.
      if (harness === 'dsh' && typeof this.port.inferTurn === 'function') {
        const { project, source } = batch[0]!
        const s = this.store.state
        const epoch = this.epoch
        const projects = this.port.projects()
        const shortlist = buildShortlist(batch)
        const turnMode: 'user' | 'worker_ask' | 'notify' =
          source === 'user' ? 'user' : source === 'worker_ask' ? 'worker_ask' : 'notify'
        const initialInput = JSON.stringify({
          ...(project && { project: projects.find(p => p.id === project)?.name }),
          projects: projects.map(p => this.port.projectSummary?.(p) ?? p),
          strategy: strategy ?? activeStrategy(s.config).base,
          customOrder: Boolean(s.config?.profile),
          duties: dutyDirectory(duties),
          ...(harnessLoad ? { harnessLoad } : {}),
          inbox: batch.map(e => ({
            id: e.id,
            source: e.source,
            text: e.text,
            ...(e.project ? { project: e.project } : {}),
            ...(e.thread ? { thread: e.thread } : {}),
          })),
          recent: recentChat(s, project, 8, 500),
          ...readIndex(s, project, ''),
          focus: focusSummary(s, project),
          ...taskContext(s, batch),
          capacity: this.capacity(workers),
          routes: shortlist.slice(0, 14).map(i => compactRouteHint(hints[i]!)),
          routeCount: routes.length,
          sources: watches(this.ext).map(t => [t.id, t.description]),
          watches: s.rules.filter(r => !r.spec && (!project || !r.project || r.project === project)).slice(-8),
        })
        if (initialInput.length > 60000) throw new Error('Router context limit reached')

        const messages: RequestMessage[] = [
          { role: 'user', content: [{ type: 'text', text: initialInput }] },
        ]
        const stagedActions: Action[] = []
        const mapMutationTool = (name: string, rawArgs: Readonly<Record<string, unknown>>): { action?: Action; error?: string } => {
          const allowedUser = turnMode === 'user'
          const allowedWorkerAsk = turnMode === 'worker_ask'
          const rawIds = rawArgs.ids ?? (batch.length === 1 ? [batch[0]!.id] : undefined)
          if (['start_thread', 'send_thread', 'steer_thread'].includes(name) && !rawIds) return { error: 'Specify exact ids for a multi-task inbox' }
          const resolveProjArg = (val: unknown): unknown => {
            if (typeof val !== 'string' || !val.trim()) return undefined
            return resolveProjectMatch(projects, val)?.id ?? val.trim()
          }
          let candidate: Record<string, unknown>
          switch (name) {
            case 'answer_task':
            case 'wait_task':
            case 'block_task': {
              if (!allowedUser) return { error: 'Only claimed user tasks can be changed' }
              candidate = { ...rawArgs, op: name }
              break
            }
            case 'start_thread': {
              if (!allowedUser) return { error: 'start_thread is only allowed for user messages' }
              const rawRoute = typeof rawArgs.route === 'string' && /^\d+$/u.test(rawArgs.route.trim())
                ? Number(rawArgs.route.trim())
                : rawArgs.route
              const resolvedProj = resolveProjArg(rawArgs.project)
              candidate = {
                op: 'start',
                title: rawArgs.title,
                route: rawRoute,
                duty: rawArgs.duty,
                why: rawArgs.why,
                ids: rawIds,
                ...(resolvedProj !== undefined ? { project: resolvedProj } : {}),
                ...(rawArgs.brief !== undefined ? { brief: rawArgs.brief } : {}),
                ...(rawArgs.independent !== undefined ? { independent: rawArgs.independent } : {}),
                ...(rawArgs.focus !== undefined ? { focus: rawArgs.focus } : {}),
                ...(rawArgs.plan !== undefined ? { plan: rawArgs.plan } : {}),
                ...(rawArgs.notify !== undefined ? { notify: rawArgs.notify } : {}),
              }
              break
            }
            case 'send_thread': {
              if (!allowedUser && !allowedWorkerAsk) return { error: 'send_thread is not allowed for automatic notifications' }
              const targetThread = typeof rawArgs.thread === 'string' && rawArgs.thread.trim()
                ? rawArgs.thread.trim()
                : (allowedWorkerAsk ? batch[0]?.thread : undefined)
              candidate = {
                op: 'send',
                ...(rawArgs.continueTask !== undefined ? { continueTask: rawArgs.continueTask } : {}),
                thread: targetThread,
                ids: rawIds,
                ...(rawArgs.brief !== undefined ? { brief: rawArgs.brief } : {}),
              }
              break
            }
            case 'steer_thread': {
              if (!allowedUser) return { error: 'steer_thread is only allowed for user messages' }
              candidate = {
                op: 'steer',
                ...(rawArgs.continueTask !== undefined ? { continueTask: rawArgs.continueTask } : {}),
                thread: rawArgs.thread,
                ids: rawIds,
                ...(rawArgs.brief !== undefined ? { brief: rawArgs.brief } : {}),
              }
              break
            }
            case 'stop_thread': {
              if (!allowedUser) return { error: 'stop_thread is only allowed for user messages' }
              candidate = { op: 'stop', thread: rawArgs.thread }
              break
            }
            case 'manage_focus': {
              candidate = { ...rawArgs, op: 'manage_focus' }
              break
            }
            case 'remember': {
              if (!allowedUser) return { error: 'remember is only allowed for user messages' }
              const resolvedProj = resolveProjArg(rawArgs.project)
              candidate = {
                op: 'remember',
                tags: rawArgs.tags,
                body: rawArgs.body,
                ...(resolvedProj !== undefined ? { project: resolvedProj } : {}),
                ...(rawArgs.thread !== undefined ? { thread: rawArgs.thread } : {}),
                ...(rawArgs.id !== undefined ? { id: rawArgs.id } : {}),
                ...(rawArgs.revision !== undefined ? { revision: rawArgs.revision } : {}),
              }
              break
            }
            case 'watch': {
              if (!allowedUser) return { error: 'watch is only allowed for user messages' }
              const resolvedProj = resolveProjArg(rawArgs.project)
              candidate = {
                op: 'watch',
                source: rawArgs.source,
                instruction: rawArgs.instruction,
                ...(resolvedProj !== undefined ? { project: resolvedProj } : {}),
                ...(rawArgs.thread !== undefined ? { thread: rawArgs.thread } : {}),
                ...(rawArgs.minutes !== undefined ? { minutes: rawArgs.minutes } : {}),
                ...(rawArgs.repeat !== undefined ? { repeat: rawArgs.repeat } : {}),
              }
              break
            }
            case 'unwatch': {
              if (!allowedUser) return { error: 'unwatch is only allowed for user messages' }
              candidate = { op: 'unwatch', id: rawArgs.id }
              break
            }
            default:
              return { error: `Unknown tool: ${name}` }
          }
          const parsed = actionSchema.safeParse(candidate)
          if (!parsed.success) {
            return { error: parsed.error.issues.map(i => `${i.path.join('.') || 'arg'}: ${i.message}`).join('; ') }
          }
          // Dry-run against a cloned ledger so invalid route/project/thread errors surface immediately to the model.
          const trialActions: Action[] = [...stagedActions, parsed.data]
          try {
            applyActions(
              structuredClone(this.store.state),
              batch,
              trialActions,
              routes,
              watches(this.ext).map(t => t.id),
              [],
              projects,
              undefined,
              'preview',
              duties,
            )
          } catch (err) {
            return { error: describe(err) }
          }
          return { action: parsed.data }
        }

        while (this.step < this.limits.steps) {
          signal.throwIfAborted()
          const finalize = beginStep()
          const instruction = finalize && messages.length > 1
            ? 'Final decision: no more lookups. Use the available evidence to reply, dispatch authorized work, or ask for clarification. Do not repeat staged actions.'
            : undefined
          if (instruction) messages.push({ role: 'user', content: [{ type: 'text', text: instruction }] })
          const stepTools = buildRouterToolSchemas({ mode: turnMode, allowReads: !finalize, workerFeedback: source === 'worker' && Boolean(batch[0]?.thread) })
          this.store.record({
            trace,
            ...runtime,
            finalize,
            step: ++this.step,
            harness,
            provider,
            model,
            ...(effort ? { effort } : {}),
            mode: 'native-tools',
            ...(instruction ? { instruction } : {}),
            tools: stepTools.map(tool => tool.name),
            messageCount: messages.length,
            ...(this.step === 1 ? { system: nativeRouterPolicy, input: initialInput } : {}),
          })
          if (this.liveRouter) {
            this.liveRouter.step = this.step
            this.liveRouter.phase = 'thinking'
            this.liveRouter.replyPreview = ''
            this.emit(true)
          }
          let stepText = ''
          const turn = await bounded(this.port.inferTurn({
            provider,
            model,
            system: nativeRouterPolicy,
            messages,
            tools: stepTools,
            signal,
            ...(effort ? { effort } : {}),
            onStream: delta => {
              if (signal.aborted || !this.liveRouter) return
              if (delta.type === 'reasoning') {
                const firstChunk = !this.liveRouter.reasoning
                this.liveRouter.phase = 'thinking'
                this.liveRouter.reasoning = appendBounded(this.liveRouter.reasoning, delta.text, MAX_LIVE_REASONING)
                this.emit(firstChunk)
              } else if (delta.type === 'text') {
                const enteringReply = this.liveRouter.phase !== 'replying'
                stepText = appendBounded(stepText, delta.text, MAX_LIVE_TEXT)
                this.liveRouter.phase = 'replying'
                this.liveRouter.replyPreview = stepText
                this.emit(enteringReply)
              } else if (delta.type === 'tool-call') {
                this.liveRouter.phase = 'tool'
                this.emit(true)
              }
            },
          }), signal)
          signal.throwIfAborted()
          this.store.record({
            trace,
            step: this.step,
            text: turn.text.slice(0, 2000),
            toolCalls: turn.toolCalls.map(tc => ({ name: tc.name, arguments: tc.arguments })),
          })
          if (superseded(epoch)) {
            return
          }
          messages.push(turn.message)

          if (turn.toolCalls.length > 0) {
            if (this.liveRouter) {
              this.liveRouter.phase = 'tool'
              this.emit(true)
            }
            let anyRead = false
            let anyError = false
            let allDuplicates = true
            for (const tc of turn.toolCalls) {
              if (finalize && !stepTools.some(tool => tool.name === tc.name)) {
                throw new Error('Router requested an unavailable tool in the final decision')
              }
              const args = tc.arguments ?? {}
              if (
                tc.name === 'recall'
                || tc.name === 'find'
                || tc.name === 'models'
                || tc.name === 'inspect'
                || tc.name === 'project_brief'
                || tc.name === 'read_project_file'
                || tc.name === 'research_model'
                || tc.name === 'update_model_info'
              ) {
                if (tc.name !== 'update_model_info') anyRead = true
                const exec = await executeReadAction(tc.name, args, project, projects)
                if (!exec.duplicate) allDuplicates = false
                if (exec.isError) anyError = true
                messages.push(createToolResultMessage({
                  callId: tc.id,
                  content: [{ type: 'text', text: JSON.stringify(exec.result) }],
                  isError: Boolean(exec.isError),
                }))
              } else {
                allDuplicates = false
                const mapped = mapMutationTool(tc.name, args)
                if (mapped.error || !mapped.action) {
                  if (finalize) throw new Error(mapped.error ?? 'Invalid final tool call')
                  anyError = true
                  messages.push(createToolResultMessage({
                    callId: tc.id,
                    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: mapped.error ?? 'Invalid tool call' }) }],
                    isError: true,
                  }))
                } else {
                  stagedActions.push(mapped.action)
                  const routeInfo = mapped.action.op === 'start' ? routes[mapped.action.route] : undefined
                  messages.push(createToolResultMessage({
                    callId: tc.id,
                    content: [{
                      type: 'text',
                      text: JSON.stringify({
                        ok: true,
                        staged: mapped.action.op,
                        ...(mapped.action.op === 'start' ? { title: mapped.action.title, route: routeInfo } : {}),
                        ...(mapped.action.op === 'send' || mapped.action.op === 'steer' || mapped.action.op === 'stop' ? { thread: mapped.action.thread } : {}),
                      }),
                    }],
                    isError: false,
                  }))
                }
              }
            }
            repeatedReads = allDuplicates
            this.emit(true)
            const taskActionsOnly = stagedActions.length > 0 && stagedActions.every(a => ['answer_task', 'wait_task', 'block_task'].includes(a.op))
            if (!finalize && (anyRead || anyError || (!taskActionsOnly && turn.text.trim().length < 20))) continue
          }

          let finalText = turn.text.trim()
          if (!finalText && stagedActions.length && stagedActions.every(a => ['answer_task', 'wait_task', 'block_task'].includes(a.op))) {
            commitDecision(stagedActions, [], batch, projects, source, project, false)
            return
          }
          if (!finalText) {
            if (stagedActions.length > 0) {
              const dispatched = stagedActions
                .filter((a): a is Extract<Action, { op: 'start' }> => a.op === 'start')
                .map(a => `「${a.title}」`)
              finalText = dispatched.length
                ? `已安排后台线程 ${dispatched.join('、')} 处理你的请求。`
                : '已处理你的请求。'
            } else if (!finalize) {
              messages.push({ role: 'user', content: [{ type: 'text', text: '请直接用自然语言回复用户，不要留空。' }] })
              continue
            } else {
              throw new Error('Router returned no answer or task decision')
            }
          }
          const finalActions: Action[] = [...stagedActions, { op: 'reply', text: finalText.slice(0, 3990) }]
          commitDecision(finalActions, [], batch, projects, source, project, false)
          return
        }
        throw new Error('Router step limit reached')
      }

      // Path B: External harness / legacy JSON-protocol fallback (deduplicated full-turn read cache, compact routes).
      const readHistory: object[] = []
      const selectResultsWindow = (): object[] => {
        const picked: object[] = []
        let used = 0
        for (let i = readHistory.length - 1; i >= 0; i--) {
          const item = readHistory[i]!
          const len = JSON.stringify(item).length
          if (picked.length >= 3 && used + len > MAX_FALLBACK_RESULTS_CHARS) break
          picked.push(item)
          used += len
        }
        return picked.reverse()
      }

      while (this.step < this.limits.steps) {
        signal.throwIfAborted()
        const { project, source } = batch[0]!
        const s = this.store.state
        const epoch = this.epoch
        const shortlist = buildShortlist(batch)
        const projects = this.port.projects()
        const projectItems = projects.map(p => this.port.projectSummary?.(p) ?? p)
        const finalize = beginStep()
        const input = JSON.stringify({
          ...(project && { project: projects.find(p => p.id === project)?.name }),
          projects: projectItems,
          strategy: strategy ?? activeStrategy(s.config).base,
          customOrder: Boolean(s.config?.profile),
          duties: dutyDirectory(duties),
          ...(harnessLoad ? { harnessLoad } : {}),
          inbox: batch,
          recent: recentChat(s, project, 10, 600),
          ...readIndex(s, project, ''),
          focus: focusSummary(s, project),
          ...taskContext(s, batch),
          capacity: this.capacity(workers),
          routes: shortlist.slice(0, 14).map(i => compactRouteHint(hints[i]!)),
          routeCount: routes.length,
          sources: watches(this.ext).map(t => [t.id, t.description]),
          watches: s.rules.filter(r => !r.spec && (!project || !r.project || r.project === project)).slice(-10),
          results: selectResultsWindow(),
          ...(seenReads.size ? { completedReads: [...seenReads] } : {}),
          ...(finalize ? { mustFinalize: true } : {}),
        })
        if (input.length > 60000) throw new Error('Router context limit reached')
        this.store.record({ trace, ...runtime, finalize, step: ++this.step, harness, provider, model, ...(effort ? { effort } : {}), system: policy, input })
        if (this.liveRouter) {
          this.liveRouter.step = this.step
          this.liveRouter.phase = 'thinking'
          this.emit(true)
        }
        let rawAccum = ''
        const raw = await bounded(this.port.infer(provider, model, policy, input, signal, {
          harness,
          ...(effort ? { effort } : {}),
          onStream: delta => {
            if (signal.aborted || !this.liveRouter) return
            if (delta.type === 'reasoning') {
              const firstChunk = !this.liveRouter.reasoning
              this.liveRouter.phase = 'thinking'
              this.liveRouter.reasoning = appendBounded(this.liveRouter.reasoning, delta.text, MAX_LIVE_REASONING)
              this.emit(firstChunk)
            } else {
              rawAccum += delta.text
              const preview = extractPartialReply(rawAccum)
              if (preview && preview !== this.liveRouter.replyPreview) {
                const enteringReply = this.liveRouter.phase !== 'replying'
                this.liveRouter.phase = 'replying'
                this.liveRouter.replyPreview = preview
                this.emit(enteringReply)
              }
            }
          },
        }), signal)
        signal.throwIfAborted()
        this.store.record({ trace, step: this.step, raw })
        if (superseded(epoch)) {
          // A superseded snapshot must not consume the next batch's retry budget.
          return
        }
        try {
          const plan = parseDecision(raw)
          if (!plan.done) {
            if (finalize) throw new Error('Router requested more reads in the final decision')
            if (this.liveRouter) this.liveRouter.phase = 'tool'
            let allDuplicates = plan.actions.length > 0
            for (const a of plan.actions) {
              if (
                a.op === 'recall'
                || a.op === 'find'
                || a.op === 'models'
                || a.op === 'inspect'
                || a.op === 'project_brief'
                || a.op === 'read_project_file'
                || a.op === 'research_model'
                || a.op === 'update_model_info'
              ) {
                const exec = await executeReadAction(a.op, a, project, projects)
                if (!exec.duplicate) {
                  allDuplicates = false
                  readHistory.push(exec.result)
                }
              }
            }
            repeatedReads = allDuplicates
            if (allDuplicates) {
              readHistory.push({
                notice: 'All requested reads were already fetched in results above. Respond now with done:true.',
              })
            }
            this.emit(true)
            continue
          }
          commitDecision(plan.actions, plan.handled, batch, projects, source, project, true)
        } catch (error) {
          if (finalize || signal.aborted || isPulseTimeout(error)) throw error
          readHistory.push({ rejected: describe(error) })
          this.liveRouter?.steps.push({
            id: randomUUID(),
            kind: 'status',
            label: 'Retrying decision',
            detail: describe(error),
            state: 'error',
            at: Date.now(),
          })
          this.emit(true)
          continue
        }
        return
      }
      throw new Error(`Router step limit: ${JSON.stringify(readHistory.at(-1) ?? '')}`)
    } catch (error) {
      if (priority.signal.aborted || this.lifetime.signal.aborted) return
      const timeout: PulseTimeout | undefined = deadline.aborted || isPulseTimeout(error)
        ? { kind: deadline.aborted ? 'deadline' : 'upstream', phase, step: this.step, elapsedMs: Math.max(0, Date.now() - startedAt) }
        : undefined
      const automatic = batch[0]?.automatic
      this.error = automatic ? '' : timeout ?? describe(error)
      this.store.commit(s => {
        for (const item of batch) {
          const task = resumedGoal(s, item)
          const reason = automatic ? 'Trigger routing failed' : timeout ? timeoutMessage : describe(error)
          if (item.source === 'task_review' && task?.status === 'review') {
            task.retryReview = true
            transition(task, 'blocked', reason)
            continue
          }
          if (item.resume && task) {
            if (task.confirmation) task.confirmation = 'required'
            transition(task, 'blocked', reason)
            continue
          }
          const entry = s.entries.find(e => e.id === item.id && e.state === 'pending')
          if (!entry) continue
          if (batch.length > 1) {
            entry.isolated = true
            if (task) transition(task, 'received')
            continue
          }
          if (task) transition(task, 'blocked', reason)
          if (entry.source === 'worker_ask') settleQuestion(s, entry, reason, false)
          if (entry.automatic) {
            const rule = s.rules.find(r => r.id === entry.triggerId)
            if (rule) {
              rule.enabled = false
              rule.health = rule.project && !this.port.projects().some(p => p.id === rule.project) ? 'workspace' : 'routing'
            }
          }
          entry.failure = reason.slice(0, 500)
          entry.state = 'failed'
        }
      })
      if (timeout) this.store.record({ trace, event: 'timeout', ...runtime, ...timeout })
    } finally {
      this.liveRouter = undefined
      this.processing = []
      this.notification = undefined
      this.emit(true)
    }
  }

  private async review(id: string, prepared: RouterPrepareResult, signal: AbortSignal, trace: string) {
    const epoch = this.routingEpoch
    const { harness = 'dsh', provider, model, effort, routes } = prepared
    const task = taskById(this.store.state, id)
    if (task?.status !== 'review') return
    const plan = prepared.duties?.[0]
    const hints = plan ? dutyChoices(plan, routes, prepared.hints).map(c => c.hint) : prepared.hints
    const input = reviewInput(this.store.state, task, routes, new Set(this.ext.workers.filter(w => w.kind === 'harness').map(w => w.id)), hints)
    if (plan) { input.strategy = prepared.strategy!; input.customOrder = plan.manual }
    const tools = reviewTools(input)
    const native = harness === 'dsh' && this.port.inferTurn
    const system = native ? reviewPolicy : `${reviewPolicy} Return a single JSON object {"op":"accept_task" or "block_task", "reroute_task" or "verify_task","id":"...","reason":"..."}. Include integer route only for verify_task (verifiers) or reroute_task (alternatives). No other fields.`
    const options = { harness, ...(effort && { effort }) }
    let rejected: string | undefined
    while (this.step < Math.min(2, this.limits.steps)) {
      const text = JSON.stringify({ ...input, rejected })
      this.store.record({ trace, step: ++this.step, harness, model, mode: 'task-review', system, input: text, tools: tools.map(t => t.name) })
      if (this.liveRouter) {
        this.liveRouter.step = this.step
        this.liveRouter.phase = 'thinking'
        this.emit(true)
      }
      const turn = native ? await bounded(native.call(this.port, { provider, model, system, signal, tools, ...(effort && { effort }),
        messages: [{ role: 'user', content: [{ type: 'text', text }] }] }), signal) : undefined
      const raw = turn ? turn.toolCalls : await bounded(this.port.infer(provider, model, system, text, signal, options), signal)
      signal.throwIfAborted()
      this.store.record({ trace, step: this.step, mode: 'task-review', raw })
      let decision
      try {
        const candidate = typeof raw === 'string' ? JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gu, ''))
          : raw.length === 1 ? { ...raw[0]!.arguments, op: raw[0]!.name } : undefined
        decision = parseReview(candidate, input)
      } catch (error) {
        rejected = describe(error)
        continue
      }
      if (this.routingEpoch !== epoch) return
      this.store.commit(s => applyReview(s, input, decision, routes))
      this.pump()
      return
    }
    throw new Error(`Review needs a valid decision: ${rejected}`)
  }

  private pump() {
    if (this.lifetime.signal.aborted) return
    const { limit } = this.capacity()
    for (const t of [...this.store.state.threads].sort((a, b) => a.updated - b.updated)) {
      const live = this.active.get(t.id)
      if (live) {
        if (t.status === 'stopping') live.controller.abort()
        else if (t.messages.length) {
          try { live.input?.() }
          catch (error) { this.error = describe(error); live.controller.abort() }
        }
      } else if (t.status === 'queued' && this.active.size < limit) {
        const run: Running = { controller: new AbortController() }
        this.active.set(t.id, run)
        run.done = this.run(t, run).then(() => {
          this.active.delete(t.id)
          this.pump()
          this.emit()
        }, error => { this.active.delete(t.id); this.error = describe(error); this.emit(true) })
      }
    }
  }

  private flushOutput(live: PulseLiveThread, final = false) {
    if (!live.run) return
    try {
      while (live.text.length > OUTPUT_PAGE * 2 || (final && live.text.length)) {
        let size = Math.min(OUTPUT_PAGE, live.text.length)
        if (size < live.text.length && /[\uD800-\uDBFF]/u.test(live.text[size - 1]!)) size--
        this.store.history.write(live.run, live.offset ?? 0, live.text.slice(0, size))
        live.offset = (live.offset ?? 0) + size
        live.text = live.text.slice(size)
      }
    } catch (error) {
      // Output history is optional. Losing it must not turn a successful job into a failed task.
      delete live.run
      delete live.offset
      live.text = live.text.slice(-MAX_LIVE_TEXT)
      console.warn('Orbit output archive unavailable', error)
    }
  }

  private applyWorkerProgress(threadId: string, run: Running, event: PulseWorkerProgress) {
    const live = this.liveThreads.get(threadId)
    if (!live || this.active.get(threadId) !== run) return
    switch (event.type) {
      case 'phase':
        live.phase = event.phase
        this.emit(true)
        break
      case 'reasoning':
        if (!event.text) return
        live.phase = 'thinking'
        live.reasoning = appendBounded(live.reasoning, event.text, MAX_LIVE_REASONING)
        this.emit(false)
        break
      case 'text':
        if (!event.text) return
        if ((live.text || live.offset) && (event.paragraph || live.phase !== 'writing') && !live.text.endsWith('\n\n')) live.text += '\n\n'
        live.phase = 'writing'
        live.text = live.run ? live.text + event.text : appendBounded(live.text, event.text, MAX_LIVE_TEXT)
        this.flushOutput(live)
        this.emit(false)
        break
      case 'tool-start': {
        live.phase = 'tool'
        const existing = live.steps.find(s => s.id === event.id)
        if (existing) {
          existing.label = event.name
          if (event.detail) existing.detail = event.detail
          existing.state = 'running'
        } else {
          live.steps.push({
            id: event.id,
            kind: 'tool',
            label: event.name,
            ...(event.detail ? { detail: event.detail } : {}),
            state: 'running',
            at: Date.now(),
          })
          if (live.steps.length > 32) live.steps.splice(0, live.steps.length - 32)
        }
        this.emit(true)
        break
      }
      case 'tool-end': {
        const existing = live.steps.find(s => s.id === event.id)
        if (existing) {
          existing.state = event.ok ? 'done' : 'error'
          if (event.detail) existing.detail = event.detail
        }
        this.emit(true)
        break
      }
    }
  }

  private async run(t: PulseThread, run: Running) {
    const startedAt = Date.now()
    const update = (fn: (row: PulseThread, s: Ledger) => void) => this.store.commit(s => {
      const row = s.threads.find(item => item.id === t.id)!
      row.updated = Date.now()
      row.revision++
      fn(row, s)
    })
    const signal = run.controller.signal
    const worker = this.ext.workers.find(w => w.id === t.route.worker)
    const taken = new Set<string>()
    let result: string
    let status: PulseThread['status'] = 'done'
    this.liveThreads.set(t.id, {
      thread: t.id, run: randomUUID(), offset: 0,
      startedAt,
      phase: 'starting',
      reasoning: '',
      text: '',
      steps: [],
    })
    try {
      update(row => { row.status = 'running' })
      this.port.recordDispatch?.(t.route.worker)
      this.emit(true)
      const project = this.port.projects().find(p => p.id === t.project)
      if (!project || !worker) throw new Error('Worker or workspace unavailable')
      let consumed = false
      result = await worker.run({
        project,
        route: t.route,
        thread: t.id,
        title: t.title,
        plan: Boolean(t.plan),
        signal,
        ...(t.session && { session: t.session }),
        bind: session => {
          const previous = this.store.state.threads.find(row => row.id === t.id)?.session
          update(row => { row.session = session })
          if (worker.kind === 'harness') this.recall.bind(session, previous)
          this.emit(true)
        },
        take: () => {
          signal.throwIfAborted()
          let items: PulseThread['messages'] = []
          update((row, s) => {
            items = row.messages.splice(0)
            for (const message of items) for (const task of message.taskIds ?? []) taken.add(task)
            takeTasks(s, t.id, taken)
          })
          if (items.length) this.emit(true)
          if (items.length && worker.kind === 'harness') this.recall.sent(t.id, items[0]!.id)
          if (items.length) consumed = true
          return items
        },
        onInput: listener => { run.input = listener; return () => { delete run.input } },
        onProgress: event => this.applyWorkerProgress(t.id, run, event),
      })
      signal.throwIfAborted()
      if (!consumed) throw new Error('Worker did not accept input')
      if (!result.trim()) throw new Error('Worker returned no result')
    } catch (error) {
      status = signal.aborted ? 'stopped' : 'failed'
      result = describe(error)
    }
    const snapshot = this.liveThreads.get(t.id)
    if (snapshot?.text) this.flushOutput(snapshot, true)
    const output = snapshot?.offset && snapshot.run ? snapshot.run : undefined
    this.liveThreads.delete(t.id)
    const durationMs = Math.max(0, Date.now() - startedAt)
    const settledSteps = snapshot?.steps.map(step => step.state === 'running' ? { ...step, state: status === 'done' ? 'done' as const : 'error' as const } : step) ?? []
    const processMeta: PulseProcessMeta | undefined = output || (snapshot && (snapshot.reasoning.trim() || settledSteps.length > 0)) || durationMs >= 1000
      ? {
        durationMs,
        ...(output && { output }),
        ...(snapshot?.reasoning.trim() ? { reasoning: snapshot.reasoning.trim().slice(-MAX_PERSIST_REASONING) } : {}),
        ...(settledSteps.length ? { steps: toPersistedSteps(settledSteps) } : {}),
        model: [t.route.worker, t.route.model].filter(Boolean).join(' · '),
        ...(t.route.effort ? { effort: t.route.effort } : {}),
      }
      : undefined
    const id = randomUUID()
    const full = result.trim()
    const trimmed = full.slice(0, 6000) || status
    let triageQueued = false
    update((row, s) => {
      row.status = status === 'done' && row.messages.length ? 'queued' : status
      if (status !== 'done') row.messages = []
      s.entries.push({
        id,
        source: 'worker',
        thread: row.id,
        project: row.project,
        state: 'notice',
        at: Date.now(),
        text: trimmed,
        ...(full.length > trimmed.length && { truncated: true }),
        ...(processMeta ? { process: processMeta } : {}),
      })
      // Route harness worker inquiries/clarifications through the Router first before bothering the user.
      const priorTriage = this.triageCounts.get(row.id) ?? 0
      const verifying = [...taken].some(task => taskById(s, task)?.links.some(l => l.thread === row.id && l.verifier))
      if (!verifying && worker?.kind === 'harness' && status === 'done' && row.messages.length === 0
        && priorTriage < MAX_TRIAGE_ROUNDS && looksLikeWorkerQuestion(trimmed)) {
        this.triageCounts.set(row.id, priorTriage + 1)
        triageQueued = true
        s.entries.push({
          id: `worker_ask:${id}`,
          source: 'worker_ask',
          taskIds: [...taken],
          thread: row.id,
          project: row.project,
          state: 'pending',
          at: Date.now(),
          text: `Worker "${row.title}" paused with a question/request:\n${trimmed.slice(0, 1500)}`,
        })
      }
      if (status === 'done') returnTasks(s, row.id, id, triageQueued)
      else {
        // No input was taken, or this was an explicitly read-only attempt. Never replay uncertain writes.
        if (status === 'failed' && worker?.kind === 'harness' && (!taken.size || t.plan)) {
          for (const task of s.tasks ?? []) {
            const link = task.links.at(-1)
            if (!link?.replaceable || link.thread !== row.id || !['running', 'queued'].includes(task.status)) continue
            link.state = 'returned'
            link.result = id
            link.failed = true
            transition(task, 'review', trimmed)
          }
        }
        failThreadTasks(s, row.id, status === 'stopped' ? 'Stopped by user' : trimmed)
      }
    })
    this.emit(true)
    this.schedule()
    if (output && this.store.state.entries.length >= 300) this.pruneOutput()
    const notice = { project: t.project, thread: t.id, id, text: `${t.title}: ${status}` }
    this.ext.dispatch('worker', notice)
    if (worker?.kind === 'program') this.ext.dispatch('program', notice)
  }
}
