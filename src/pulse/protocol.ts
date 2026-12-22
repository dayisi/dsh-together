/** Orbit's persisted records and the local main-panel protocol. */
import { z } from 'zod'
import { createTrigger, triggerHealth, triggerSpec } from './trigger-schema.ts'
import { dutyDescriptionLimit, maxDuties, presetIds } from './duties.ts'
import type { ModelInsight, ModelInsightMetric } from '../model-insights.ts'

export const PULSE_PATH = '/api/federated-harness/pulse'
export const PULSE_STREAM_PATH = '/api/federated-harness/pulse/stream'
declare const __PULSE_ROUTER_BUILD__: string
/** Match a hot-reloaded panel to the router actually serving it, not the package on disk. */
export const PULSE_ROUTER_BUILD = typeof __PULSE_ROUTER_BUILD__ === 'string' ? __PULSE_ROUTER_BUILD__ : 'source'

export interface PulseTimeout {
  kind: 'deadline' | 'upstream'
  phase: 'prepare' | 'model' | 'tool'
  step: number
  elapsedMs: number
}

/** Match legacy host messages and adapter failures, not errors about timeout settings. */
export function isPulseTimeout(error: unknown): boolean {
  if (error instanceof Error && error.name === 'TimeoutError') return true
  const message = (error instanceof Error ? error.message : String(error)).trim()
  return /^(?:调度超时(?:[：:]|$)|timeout$)|\b(?:aborted due to timeout|timed out|ETIMEDOUT|TimeoutError)\b/iu.test(message)
    || /^(?:Router:\s*)?(?:(?:[\w-]+[_-])|(?:request|connection|gateway|network) )?timeout(?:\s+\d{3})?$/iu.test(message)
}

const key = z.string().trim().min(1).max(256)
const text = z.string().trim().min(1).max(6000)
const label = z.string().trim().min(1).max(100)
const revision = z.number().int().nonnegative()
const tags = z.array(z.string().trim().min(1).max(48)).max(12)

const processStep = z.object({
  id: key,
  kind: z.enum(['find', 'models', 'inspect', 'research', 'project', 'tool', 'dispatch', 'steer', 'status']),
  label: z.string().trim().min(1).max(160),
  detail: z.string().trim().max(240).optional(),
  state: z.enum(['running', 'done', 'error']),
})
const processMeta = z.object({
  output: z.uuid().optional(),
  durationMs: revision.optional(),
  reasoning: z.string().max(4000).optional(),
  steps: z.array(processStep).max(24).optional(),
  model: key.optional(),
  effort: key.optional(),
})

const discussion = z.object({ id: key, request: z.string().max(600), status: z.enum(['completed', 'dismissed']), outcome: z.string().max(500).optional() })
const systemEvent = z.enum(['evaluate_routes', 'initialize_routes'])
export type SystemEvent = z.infer<typeof systemEvent>
const entry = z.object({
  routedBy: z.object({ harness: key, provider: key.optional(), model: z.string().max(256), effort: key.optional() }).optional(),
  triggerId: key.optional(), triggerName: label.optional(), isolated: z.boolean().optional(), resume: key.optional(),
  mail: z.object({ from: z.string().max(512), subject: z.string().max(512) }).optional(),
  discussion: discussion.optional(), responseTo: key.optional(), failure: z.string().max(500).optional(),
  systemEvent: systemEvent.optional(), evaluation: z.enum(['zh', 'en']).optional(),
  id: key, source: key, automatic: z.boolean().optional(), targets: z.array(key).optional(), truncated: z.boolean().optional(),
  receipts: z.array(z.enum(['remember', 'watch', 'unwatch', 'stop', 'steer', 'update_model', 'manage_focus',
    'write_config', 'register_trigger', 'manage_trigger'])).optional(),
  text: z.string().trim().min(1), at: revision, project: key.optional(), thread: key.optional(), task: key.optional(), taskIds: z.array(key).optional(),
  state: z.enum(['pending', 'handled', 'failed', 'notice', 'ignored']),
  process: processMeta.optional(),
})
const route = z.object({
  worker: key, model: key.optional(), provider: key.optional(), effort: key.optional(),
})
const dutyId = z.union([z.enum(presetIds), z.uuid()])
const assignment = z.object({ why: label.optional(), profile: key, id: dutyId, name: z.string().max(40).optional() })
const thread = z.object({
  duty: assignment.optional(),
  id: key, title: label, project: key, route, session: key.optional(),
  plan: z.boolean().optional(), status: z.enum(['queued', 'running', 'stopping', 'stopped', 'done', 'failed', 'interrupted']),
  updated: revision, revision, messages: z.array(z.object({ id: key, text, taskIds: z.array(key).optional() })),
})
/** New goals have independent ids. Records without inputs predate the event inbox. */
const task = z.object({
  inputs: z.array(key).min(1).max(64).optional(), title: label.optional(), triggerName: label.optional(), triggerId: key.optional(),
  scope: label.optional(), confirmation: z.enum(['required', 'approved']).optional(),
  id: key, project: key.optional(), updated: revision,
  status: z.enum(['received', 'analyzing', 'queued', 'waiting', 'running', 'review', 'completed', 'blocked', 'dismissed']),
  after: key.optional(), supplement: key.optional(), reason: z.string().max(500).optional(), isolated: z.boolean().optional(),
  discussion: discussion.optional(),
  retryReview: z.boolean().optional(), dependencyBlocked: z.boolean().optional(),
  links: z.array(z.object({
    replaceable: z.boolean().optional(), failed: z.boolean().optional(), replaced: z.string().max(500).optional(),
    duty: assignment.optional(), thread: key, state: z.enum(['queued', 'running', 'asking', 'returned']), result: key.optional(), verifier: z.boolean().optional(),
  })),
})
export type PulseTask = z.infer<typeof task>

export const maxGoalText = 20000
export const archivedTask = z.object({ task, text: z.string().min(1).max(maxGoalText), at: revision })
export type ArchivedTask = z.infer<typeof archivedTask>
export const taskArchive = z.strictObject({ op: z.literal('task_archive'), group: z.enum(['project', 'time']),
  query: z.string().trim().max(200).optional(), status: z.enum(['completed', 'dismissed']).optional(),
  before: z.strictObject({ updated: revision, id: key }).optional(),
})
export type TaskArchiveRequest = z.infer<typeof taskArchive>
export interface TaskArchivePage {
  items: ArchivedTask[]
  groups: { key: string; total: number; done: number }[]
  next?: { updated: number; id: string }
}
export const outputPage = z.strictObject({ op: z.literal('output_page'), run: z.uuid(), before: revision.optional() })
export type OutputRequest = z.infer<typeof outputPage>
export interface OutputPage { offset: number; text: string }

const note = z.object({
  id: key, project: key.optional(), tags, body: z.string().trim().min(1).max(1200), revision,
  source: key, origin: z.enum(['router', 'user']), updated: revision, thread: key.optional(),
})
const rule = z.object({
  id: key, project: key.optional(), source: key, instruction: z.string().trim().min(1).max(500), thread: key.optional(),
  name: label.optional(), spec: triggerSpec.optional(), mode: createTrigger.shape.mode.optional(), health: triggerHealth.optional(),
  checked: revision.optional(), initializing: z.boolean().optional(), matched: z.boolean().optional(), bound: z.boolean().optional(),
  repeat: z.boolean().optional(), due: revision.optional(), every: revision.optional(), enabled: z.boolean(), fired: revision.optional(),
})
export const strategyMode = z.enum(['smart', 'balanced', 'efficient'])
export type PulseStrategyMode = z.infer<typeof strategyMode>

const selection = z.strictObject({ worker: key, provider: key.optional(), model: key.optional() })
const preference = selection.extend({ action: z.enum(['prefer', 'exclude']) })
const profileId = z.union([strategyMode, z.uuid()])
const profileName = z.string().trim().min(1).max(40).regex(/^[^\u0000-\u001f\u007f]+$/u)
const customProfile = z.strictObject({ id: z.uuid(), name: profileName, base: strategyMode })
const identity = z.string().min(1).max(5000)
const profileOrder = z.strictObject({ order: z.array(identity), skip: z.array(identity) })
const description = z.string().trim().min(1).max(dutyDescriptionLimit)
const duty = z.strictObject({ id: dutyId, name: profileName.optional(), description: description.optional(),
  efforts: z.record(identity, key).optional(),
  disabled: z.boolean().optional(), override: profileOrder.optional() })
  .refine(d => z.enum(presetIds).safeParse(d.id).success || (d.name && d.description))
export type Duty = z.infer<typeof duty>
export type DutyOrder = Omit<Duty, 'override'> & {
  manual: boolean; order: string[]; skip: string[]; smart: string[]; calibrated: boolean; recommended?: Record<string, string>
}
const dutyList = z.array(duty).min(1).max(maxDuties).refine(list => list.some(d => d.id === 'general' && !d.disabled)
  && new Set(list.map(d => d.id)).size === list.length)
export const strategyEdit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('select'), id: profileId }),
  z.strictObject({ action: z.literal('enable'), id: profileId, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('create'), id: z.uuid(), name: profileName, source: profileId.optional() }),
  z.strictObject({ action: z.literal('rename'), id: z.uuid(), name: profileName }),
  z.strictObject({ action: z.literal('remove'), id: z.uuid() }),
  z.strictObject({ action: z.literal('copy'), id: z.uuid(), source: profileId }),
  z.strictObject({ action: z.literal('move'), id: profileId, duty: dutyId.optional(), route: selection, position: revision }),
  z.strictObject({ action: z.literal('skip'), id: profileId, duty: dutyId.optional(), route: selection, skip: z.boolean() }),
  z.strictObject({ action: z.literal('effort'), id: profileId, duty: dutyId, route: selection, effort: key.nullable() }),
  z.strictObject({ action: z.literal('addDuty'), id: profileId, duty: z.uuid(), name: profileName, description }),
  z.strictObject({ action: z.literal('editDuty'), id: profileId, duty: dutyId, name: profileName, description }),
  z.strictObject({ action: z.literal('enableDuty'), id: profileId, duty: dutyId, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('removeDuty'), id: profileId, duty: z.uuid() }),
  z.strictObject({ action: z.literal('resetDuty'), id: profileId, duty: dutyId }),
])
export type StrategyEdit = z.infer<typeof strategyEdit>
export type ProfileOrder = z.infer<typeof profileOrder>
export const routing = z.strictObject({ op: z.literal('routing') })
export type RoutingRequest = z.infer<typeof routing>
export interface RouteCandidate extends z.infer<typeof selection> {
  efforts?: readonly PulseModelEffort[]
  defaultEffort?: string
  info?: {
    canonical?: string; resolvedModel?: string; publisher?: ModelInsight['publisher']; description?: ModelInsight['summary']
    context?: number; output?: number; tags?: string[]; price?: ModelInsight['price']; costRank?: number; pricedModels?: number
    ranks?: { metric: ModelInsightMetric; rank: number; total: number; value: number; date?: string }[]
    summary?: string; benchmarkNote?: string
  }
  score: number; qualityScore: number; costEfficiency: number; nativeHarness: boolean
  qualityKnown: boolean; costKnown: boolean; activeOnHarness: number; monthlyDispatches: number
  quotaUsedPercent?: number; quotaWindow?: string; adjustment: { load: number; quota: number; usage: number }
  action?: 'prefer' | 'exclude'
}
export interface RoutingPage {
  router: { harness: string; provider: string; model: string; effort?: string }
  candidates: RouteCandidate[]
  snapshot?: string
  orders?: Record<string, ProfileOrder>
  duties?: Record<string, DutyOrder[]>
  catalogDate?: string
  initialization?: {
    state: 'pending' | 'ranking' | 'ready' | 'fallback' | 'single'; updated?: number; model?: string
    sources?: { title: string; url: string }[]; web?: boolean; stale?: boolean; catalogDate?: string
  }
}
const routerConfig = z.object({
  profile: z.uuid().optional(), custom: z.array(customProfile).max(32).optional(), disabled: z.array(profileId).max(35).optional(),
  strategyRevision: revision.optional(),
  preferences: z.array(preference).max(256).optional(),
  harness: key.optional(),
  provider: key.optional(),
  model: key.optional(),
  effort: key.optional(),
  mode: strategyMode.optional(),
  workers: z.number().int().min(0).max(32).optional(),
})
const priority = z.enum(['high', 'normal', 'low'])
const focusReason = z.string().trim().min(1).max(160)
const focusBoard = z.object({
  pins: z.array(key), hidden: z.array(key),
  suggestions: z.array(z.object({
    thread: key, reason: focusReason, priority, expiresAt: revision, updated: revision, entry: key.optional(),
  })).max(12),
})
export type PulseFocusBoard = z.infer<typeof focusBoard>

/** Local history read; unlike commands this returns a private page, never a view or SSE payload. */
export const recall = z.strictObject({
  op: z.literal('recall'), action: z.enum(['search', 'context']),
  query: z.string().trim().min(1).max(160).optional(), project: key.optional(), thread: key.optional(),
  from: revision.optional(), to: revision.optional(), role: z.enum(['all', 'user', 'assistant', 'router', 'worker']).optional(),
  limit: z.number().int().min(1).max(10).optional(), cursor: z.string().min(1).max(1024).optional(),
  ref: z.string().min(1).max(540).optional(),
})
export type RecallRequest = z.infer<typeof recall>
export interface RecallHit {
  ref: string; source: 'user' | 'router' | 'worker'; at: number; excerpt: string; truncated: boolean
  thread?: string; project?: string; title?: string; session?: string; seq?: number
}
export interface RecallPage {
  items: RecallHit[]; nextCursor?: string
  coverage: { pending: number; unavailable: number; indexed: number }
}
const manageFocus = z.strictObject({
  op: z.literal('manage_focus'), action: z.enum(['upsert', 'remove']), thread: key,
  reason: focusReason.optional(), priority: priority.optional(), entry: key.optional(),
  minutes: z.number().int().min(1).max(10080).optional(),
})
export const ledger = z.object({
  mailCursors: z.record(z.uuid(), z.object({ value: z.string().max(32768), page: z.string().max(8192).optional(), initializing: z.boolean().optional() })).optional(),
  version: z.literal(1), entries: z.array(entry), threads: z.array(thread),
  notes: z.array(note), rules: z.array(rule), revision,
  duties: z.partialRecord(profileId, dutyList).optional(),
  orders: z.record(z.uuid(), profileOrder).optional(), config: routerConfig.optional(), focus: focusBoard.optional(), tasks: z.array(task).optional(),
})
export type Ledger = z.infer<typeof ledger>
export type PulseEntry = z.infer<typeof entry>
export type PulseThread = z.infer<typeof thread>
export type PulseRoute = z.infer<typeof route>
export type PulseRule = z.infer<typeof rule>
export type PulseProcessStep = z.infer<typeof processStep>
export type PulseProcessMeta = z.infer<typeof processMeta>
export type PulseRouterConfig = z.infer<typeof routerConfig>

export interface Project { id: string; name: string; path: string }
export interface PulseModelEffort { readonly id: string; readonly name: string }
export interface PulseModelOption {
  readonly id: string
  readonly name: string
  readonly efforts?: readonly PulseModelEffort[]
  readonly defaultEffort?: string
}
export interface PulseModelGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly PulseModelOption[]
}
export interface PulseLiveStep {
  id: string
  kind: 'find' | 'models' | 'inspect' | 'research' | 'project' | 'tool' | 'dispatch' | 'steer' | 'status'
  label: string
  detail?: string
  state: 'running' | 'done' | 'error'
  at: number
}
export interface PulseLiveRouter {
  startedAt: number
  step: number
  phase: 'preparing' | 'thinking' | 'tool' | 'replying'
  harness?: string
  model?: string
  effort?: string
  reasoning: string
  replyPreview: string
  steps: PulseLiveStep[]
}
export interface PulseLiveThread {
  run?: string
  offset?: number
  thread: string
  startedAt: number
  phase: 'starting' | 'thinking' | 'tool' | 'writing'
  reasoning: string
  text: string
  steps: PulseLiveStep[]
}
export interface PulseLiveState {
  router?: PulseLiveRouter
  threads: Record<string, PulseLiveThread>
}

export interface PulseWorkerCatalogModel {
  readonly id: string
  readonly name: string
  readonly native?: boolean
  readonly efforts?: readonly PulseModelEffort[]
  readonly defaultEffort?: string
}

export interface PulseWorkerCatalogEntry {
  readonly id: string
  readonly label: string
  readonly models: readonly PulseWorkerCatalogModel[]
  readonly activeThreads: number
  readonly monthlyDispatches: number
  readonly quotaUsedPercent?: number
  readonly quotaWindow?: string
}

export interface PulseView extends Omit<Ledger, 'threads' | 'orders' | 'duties' | 'mailCursors'> {
  processing?: string[]
  priorityVersion?: number
  projects: Project[]
  threads: Omit<PulseThread, 'messages'>[]
  sources: string[]
  archiveVersion?: number
  capacity?: { used: number; limit: number; auto: number }
  busy: boolean
  step: number
  router?: string
  routerRuntime?: { build: string; timeoutMs: number }
  routerTimeout?: PulseTimeout
  activeRouter?: { harness?: string; provider?: string; model: string; name?: string; effort?: string }
  strategy?: PulseStrategyMode
  models?: PulseModelGroup[]
  workers?: PulseWorkerCatalogEntry[]
  live?: PulseLiveState
  error?: string
}

export const command = z.discriminatedUnion('op', [
  createTrigger,
  z.strictObject({ op: z.literal('confirm_task'), id: z.uuid() }),
  z.strictObject({ op: z.literal('view') }),
  z.strictObject({ op: z.literal('strategy'), edit: strategyEdit, revision: revision.optional(), snapshot: key.optional() }),
  z.strictObject({ op: z.literal('focus'), action: z.enum(['pin', 'unpin', 'hide', 'restore']), thread: key }),
  z.strictObject({ op: z.literal('send'), id: z.uuid(), task: key.optional(), project: key.optional(), thread: key.optional(), text }),
  z.strictObject({ op: z.literal('trigger_system'), systemEvent: z.literal('evaluate_routes'), id: z.uuid(),
    replaces: key.optional(), language: z.enum(['zh', 'en']), text }),
  z.strictObject({
    op: z.literal('configure'),
    workers: routerConfig.shape.workers,
    preference: selection.extend({ action: z.enum(['prefer', 'exclude', 'auto']) }).optional(),
    harness: z.string().trim().max(64).optional(),
    provider: z.string().trim().max(256).optional(),
    model: z.string().trim().max(256).optional(),
    effort: z.string().trim().max(64).optional(),
    mode: strategyMode.optional(),
  }),
  z.strictObject({ op: z.literal('stop'), id: key }),
  z.strictObject({ op: z.literal('retry'), id: key }),
  z.strictObject({ op: z.literal('recheck'), id: key, supplement: key }),
  z.strictObject({ op: z.literal('dismiss'), id: key }),
  z.strictObject({ op: z.literal('toggle'), id: key, enabled: z.boolean() }),
  z.strictObject({ op: z.literal('remove'), id: key }),
  z.strictObject({ op: z.literal('edit'), id: key, revision, body: note.shape.body, tags }),
  z.strictObject({ op: z.literal('forget'), id: key, revision }),
])
export type PulseCommand = z.infer<typeof command>

// Config references are issued by read_config, never shared with dispatch indices or the next turn.
const ref = z.string().regex(/^r[1-9]\d{0,5}$/u)
const event = key.optional()
const override = z.strictObject({ route: ref, effort: key.nullable().optional(), skip: z.boolean().optional() })
  .refine(o => o.effort !== undefined || o.skip !== undefined, 'Specify effort or skip')
const priorityPatch = z.strictObject({ profile: profileId, duties: z.array(dutyId).min(1).max(maxDuties),
  order: z.array(ref).min(1).max(256).optional(), overrides: z.array(override).min(1).max(256).optional() })
  .refine(p => p.order || p.overrides, 'Specify order or overrides')
/** Native tool parameters and external JSON actions use the same allowlist, distinct from local UI commands. */
export const controlInputs = {
  read_config: z.strictObject({ section: z.enum(['overview', 'routes', 'triggers', 'plan']), profile: profileId.optional(),
    duty: dutyId.optional(), offset: revision.optional(), query: z.string().trim().max(160).optional(), entry: key.optional() }),
  write_config: z.strictObject({ event, workers: routerConfig.shape.workers, router: z.union([ref, z.literal('auto')]).optional(),
    effort: key.nullable().optional(), priorities: z.array(priorityPatch).min(1).max(48).optional(),
    preferences: z.array(z.strictObject({ route: ref, action: z.enum(['prefer', 'exclude', 'auto']) })).min(1).max(256).optional() }),
  edit_strategy: z.strictObject({ event, action: z.enum(['select', 'enable', 'create', 'rename', 'remove', 'copy', 'addDuty',
    'editDuty', 'enableDuty', 'removeDuty', 'resetDuty']), id: profileId.optional(), source: profileId.optional(),
    duty: dutyId.optional(), name: profileName.optional(), description: description.optional(), enabled: z.boolean().optional() }),
  register_trigger: createTrigger.omit({ op: true, id: true }).extend({ event, mode: createTrigger.shape.mode.optional() }),
  manage_trigger: z.strictObject({ event, id: z.uuid(), action: z.enum(['pause', 'resume', 'remove']) }),
}

/** Pure reads can be repeated. Mutations commit together after the final inbox check. */
export const action = z.discriminatedUnion('op', [
  controlInputs.read_config.extend({ op: z.literal('read_config') }),
  controlInputs.write_config.extend({ op: z.literal('write_config') }),
  controlInputs.edit_strategy.extend({ op: z.literal('edit_strategy') }),
  controlInputs.register_trigger.extend({ op: z.literal('register_trigger') }),
  controlInputs.manage_trigger.extend({ op: z.literal('manage_trigger') }),
  recall, manageFocus,
  z.strictObject({ op: z.literal('find'), query: label }),
  z.strictObject({ op: z.literal('models'), duty: dutyId.optional(), query: z.string().trim().max(160).optional(), offset: revision.optional() }),
  z.strictObject({ op: z.literal('inspect'), thread: key }),
  z.strictObject({ op: z.literal('project_brief'), project: key }),
  z.strictObject({ op: z.literal('read_project_file'), project: key, path: z.string().trim().min(1).max(300) }),
  z.strictObject({ op: z.literal('research_model'), model: key, query: z.string().trim().min(1).max(200).optional() }),
  z.strictObject({
    op: z.literal('update_model_info'),
    model: key,
    summary: z.string().trim().min(1).max(300).optional(),
    tags: z.array(z.enum(['reasoning', 'tools', 'vision', 'audio', 'video', 'openWeights'])).max(6).optional(),
    priceInput: z.number().finite().min(0).max(1000).optional(),
    priceOutput: z.number().finite().min(0).max(1000).optional(),
    benchmarkNote: z.string().trim().min(1).max(240).optional(),
    rankHint: z.number().int().min(1).max(500).optional(),
  }),
  z.strictObject({ op: z.literal('remember'), tags, body: note.shape.body, project: key.optional(), id: key.optional(), revision: revision.optional(), thread: key.optional() }),
  z.strictObject({ op: z.literal('watch'), source: key, instruction: label, project: key.optional(), thread: key.optional(),
    minutes: z.number().int().min(1).max(525600).optional(), repeat: z.boolean().optional() }),
  z.strictObject({ op: z.literal('unwatch'), id: key }),
  z.strictObject({ op: z.literal('start'), title: label, duty: dutyId.optional(), why: label.optional(), route: z.number().int().nonnegative(), ids: z.array(key).min(1), project: key.optional(), brief: z.string().trim().min(1).max(2000).optional(), independent: z.boolean().optional(), focus: label.optional(), notify: label.optional(), plan: z.boolean().optional() }),
  z.strictObject({ op: z.literal('send'), thread: key, continueTask: key.optional(), ids: z.array(key).min(1), brief: z.string().trim().min(1).max(2000).optional() }),
  z.strictObject({ op: z.literal('steer'), thread: key, continueTask: key.optional(), ids: z.array(key).min(1), brief: z.string().trim().min(1).max(2000).optional() }),
  z.strictObject({ op: z.literal('stop'), thread: key }),
  z.strictObject({ op: z.literal('answer_task'), id: key, text: z.string().trim().min(1).max(4000) }),
  z.strictObject({ op: z.literal('wait_task'), id: key, after: key }),
  z.strictObject({ op: z.literal('block_task'), id: key, reason: z.string().trim().min(1).max(500) }),
  z.strictObject({ op: z.literal('reply'), text: z.string().trim().min(1) }),
])
export type Action = z.infer<typeof action>
export type ControlAction = Extract<Action, { op: Exclude<keyof typeof controlInputs, 'read_config'> }>

/** A review is never a general routing turn. It has exactly one allowed decision. */
const reviewFields = { id: key, reason: z.string().trim().min(1).max(500) }
export const reviewDecision = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('accept_task'), ...reviewFields }),
  z.strictObject({ op: z.literal('block_task'), ...reviewFields }),
  z.strictObject({ op: z.literal('reroute_task'), ...reviewFields, route: z.number().int().nonnegative() }),
  z.strictObject({ op: z.literal('verify_task'), ...reviewFields, route: z.number().int().nonnegative() }),
])
export type ReviewDecision = z.infer<typeof reviewDecision>
