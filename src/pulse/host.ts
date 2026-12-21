/** Adapt the official workspace, model and session services without mounting a second agent preset. */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import { BlockAssembler, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { HarnessCatalog } from '../catalog.ts'
import { HARNESS_IDS, isExternalHarness, isHarness } from '../harness-ids.ts'
import { createModelInsightStore } from '../model-insight-store.ts'
import { blendedPrice, compareModelCosts, indexModelInsights, type ModelInsight, type ModelInsights, matchModelInsight, MODEL_INSIGHT_METRICS, rankModelScores } from '../model-insights.ts'
import type { NativeQuota } from '../native-quota.ts'
import type { NativeQuotaStore } from '../native-quota-store.ts'
import { readRemoteBridgeSettings } from '../remote-bridge.ts'
import type { FederatedHarnessRuntime } from '../runtime.ts'
import type { HarnessEvent, HarnessId } from '../contracts.ts'
import { selectMemberModel } from '../team-official.ts'
import { harnessAvailable, modelAvailable } from '../selection-availability.ts'
import type { RouterPort } from './engine.ts'
import { EvaluationError, streamError } from './evaluation-copy.ts'
import { PulseExtensions, type PulseJob } from './extensions.ts'
import { openLocalModelOverrides, type LocalModelOverride, type LocalModelOverridePatch } from './model-overrides.ts'
import { preferenceBonus, preferences, routeKey, routeWeights } from './route-policy.ts'
import type { RouteCandidate, PulseModelEffort, PulseModelGroup, PulseModelOption, PulseRoute, PulseRouterConfig, PulseStrategyMode, PulseWorkerCatalogEntry, PulseWorkerCatalogModel } from './protocol.ts'
import { pulseHistorySource } from './recall.ts'
import { openPulseUsageStore } from './usage.ts'
import { createWorkspaceProfileIndex } from './workspace-profiles.ts'
import { withWorkerEffort } from './worker-effort.ts'

interface Controller {
  create(input: { workspaceId: string }): Promise<{ sessionId: string }>
  resolveAgent(id: string): Promise<{ agent: Agent } | { error: Error }>
  prompt(input: { sessionId: string; requestId: string; mode: 'steer' | 'queue'; content: { type: 'text'; text: string }[] }, signal: AbortSignal): Promise<{ accepted: true }>
}

interface RichLlmCatalogService {
  listProviders(): readonly { readonly id: string; readonly name: string }[]
  listModels(provider: string): Promise<readonly {
    readonly id: string
    readonly name: string
    readonly inputModalities?: readonly string[]
    readonly reasoning?: {
      readonly efforts?: readonly { readonly id: string; readonly name: string }[]
      readonly defaultEffort?: string
    }
  }[]>
  resolveModelInfo?(provider: string, model: string): Promise<{
    readonly id: string
    readonly name?: string
    readonly inputModalities?: readonly string[]
    readonly reasoning?: {
      readonly efforts?: readonly { readonly id: string; readonly name: string }[]
      readonly defaultEffort?: string
    }
  }>
}

interface AgentDefaultModelService {
  currentSelection(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string } | undefined
}

const CATALOG_TTL_MS = 60_000

/** Extract a concise human-readable argument hint from a tool call payload. */
function summarizeToolArgs(args: unknown): string | undefined {
  if (!args || typeof args !== 'object') return undefined
  const record = args as Record<string, unknown>
  for (const field of ['path', 'file', 'filePath', 'file_path', 'command', 'cmd', 'query', 'pattern', 'url', 'target', 'title', 'Prompt', 'Path', 'CommandLine']) {
    const val = record[field]
    if (typeof val === 'string' && val.trim()) {
      const compact = val.trim().replace(/\s+/gu, ' ')
      return compact.length > 96 ? `${compact.slice(0, 93)}...` : compact
    }
  }
  return undefined
}

/** Only the interval admitted through this job is eligible for a Orbit result. */
export async function runSession(
  job: PulseJob,
  controller: Controller,
  runtime: Pick<FederatedHarnessRuntime, 'select' | 'sessionSelection'>,
  ctx?: Context,
) {
  const { route, signal } = job
  if (!isHarness(route.worker)) throw new Error('Invalid Harness')
  signal.throwIfAborted()
  const sessionId = job.session ?? (await controller.create({ workspaceId: job.project.id })).sessionId
  job.bind(sessionId)
  const found = await controller.resolveAgent(sessionId)
  if ('error' in found) throw found.error
  const { agent } = found
  if (agent.session.header.cwd !== job.project.path || agent.status !== 'idle') throw new Error('Session busy or workspace changed')
  return withWorkerEffort(agent.session, () => promptWorker(job, controller, runtime, agent, sessionId, ctx))
}

async function promptWorker(job: PulseJob, controller: Controller, runtime: Pick<FederatedHarnessRuntime, 'select' | 'sessionSelection'>,
  agent: Agent, sessionId: string, ctx?: Context) {
  const { route, signal } = job
  if (!isHarness(route.worker)) throw new Error('Invalid Harness')
  signal.throwIfAborted()
  const mode = job.plan ? 'plan' : 'default'
  if (job.session) {
    const selected = await runtime.sessionSelection(agent)
    if (selected.harness !== route.worker || (route.worker !== 'dsh' && selected.model !== route.model)
      || (job.plan && selected.mode !== 'plan')) throw new Error('Worker selection changed; open its session')
    const header = (agent as Agent & { model?: { current(): { provider: string; model: string; reasoningEffort?: string } | undefined } }).model?.current() ?? agent.session.requestHeader?.()?.config
    if (route.worker === 'dsh' && header && (header.provider !== route.provider || header.model !== route.model)) {
      throw new Error('Native model changed; open its session')
    }
    if (route.effort && (route.worker === 'dsh' ? header?.reasoningEffort : selected.effort) !== route.effort) {
      throw new Error('Worker effort changed; open its session')
    }
  } else {
    if (route.worker === 'dsh') {
      if (!route.model || !route.provider) throw new Error('Missing native selection')
      // The public controller's selectModel also saves a global new-chat default.
      selectMemberModel(agent, {
        provider: route.provider,
        model: route.model,
        ...(route.effort ? { reasoningEffort: ReasoningEffortId(route.effort) } : {}),
      })
    }
    const external = route.worker !== 'dsh'
    const selected = await runtime.select(agent, route.worker, mode, route.model, route.model === undefined,
      external ? route.effort : undefined, external && !route.effort)
    if (external && route.effort && selected.selected.effort !== route.effort) throw new Error('Worker effort unavailable')
    if (job.plan && selected.selected.mode !== 'plan') throw new Error('Planning mode unavailable')
  }
  signal.throwIfAborted()
  if (agent.status !== 'idle') throw new Error('Session is busy')
  const start = agent.session.seq
  const requests = new Set<string>()
  const owned = () => {
    const source = agent.session.snapshotEvents(start).flatMap(e => {
      if (e.type === 'user/message') return [e.data.source]
      if (e.type === 'agent/inbox/spliced') return e.data.inserted.map(m => m.source)
      return []
    }).findLast(s => s.kind === 'user')
    return source?.kind === 'user' && 'rpcId' in source && typeof source.rpcId === 'string' && requests.has(source.rpcId)
  }
  const stop = () => { if (agent.status !== 'idle' && owned()) agent.cancel({ kind: 'hook', reason: 'Orbit stopped' }) }
  signal.addEventListener('abort', stop, { once: true })

  // Subscribe to live assistant stream chunks and durable tool/message events for this session.
  const disposers: Array<() => void> = []
  if (ctx && job.onProgress) {
    const seenTools = new Set<string>()
    let paragraph = false
    const onStream = ({ agent: subject, frame }: { agent: Agent; frame: AssistantStreamFrame }) => {
      if (subject.id !== sessionId || frame.type !== 'chunk') return
      const chunk = frame.chunk
      if (chunk.type === 'block-start' && chunk.blockType === 'text') paragraph = true
      if (chunk.type === 'reasoning-delta') {
        job.onProgress?.({ type: 'reasoning', text: chunk.text })
      } else if (chunk.type === 'text-delta') {
        job.onProgress?.({ type: 'text', text: chunk.text, ...(paragraph && { paragraph }) })
        if (chunk.text) paragraph = false
      } else if (chunk.type === 'tool-call-delta' && chunk.name) {
        const toolId = String(chunk.id)
        if (!seenTools.has(toolId)) {
          seenTools.add(toolId)
          job.onProgress?.({ type: 'tool-start', id: toolId, name: chunk.name })
        }
      }
    }
    const onEvent = (session: Session, event: SessionEvent) => {
      if (session.id !== sessionId) return
      if (event.type === 'assistant/message') {
        for (const block of event.data.message.content) {
          if (block.type === 'tool-call') {
            const toolId = String(block.id)
            seenTools.add(toolId)
            const detail = summarizeToolArgs(block.arguments)
            job.onProgress?.({ type: 'tool-start', id: toolId, name: block.name, ...(detail ? { detail } : {}) })
          }
        }
      } else if (event.type === 'tool/result') {
        const data = event.data as { toolCallId?: unknown; isError?: unknown; error?: unknown }
        if (data.toolCallId !== undefined) {
          job.onProgress?.({ type: 'tool-end', id: String(data.toolCallId), ok: !data.isError && !data.error })
        }
      }
    }
    const bus = ctx as unknown as {
      on(event: string, listener: (...args: unknown[]) => void): () => void
    }
    disposers.push(bus.on('agent/assistant-stream', onStream as (...args: unknown[]) => void))
    disposers.push(bus.on('session/event', onEvent as (...args: unknown[]) => void))
  }

  let sending = Promise.resolve()
  let failure: Error | undefined
  const send = () => {
    sending = sending.then(async () => {
      if (failure) return
      const items = job.take()
      if (!items.length) return
      requests.add(items[0]!.id)
      const receipt = await controller.prompt({ sessionId, requestId: items[0]!.id, mode: agent.status === 'idle' ? 'queue' : 'steer',
        content: [{ type: 'text', text: items.map(item => item.text).join('\n\n') }] }, signal)
      if (!receipt.accepted) throw new Error('No prompt receipt')
    }).catch(error => { failure = new Error(String(error)) })
  }
  const off = job.onInput(send)
  try {
    send()
    for (;;) {
      const current = sending
      await current
      if (signal.aborted) stop()
      await agent.whenIdle()
      signal.throwIfAborted()
      if (failure) throw failure
      if (current === sending) break
    }
    const events = agent.session.snapshotEvents(start)
    const end = events.findLast(e => e.type === 'turn/end')
    if (!end || !owned()) throw new Error('Missing or unrelated turn result')
    if (end.data.reason.kind === 'error') throw new Error(`Session: ${end.data.reason.error.message}`)
    const answer = events.findLast(e => e.type === 'assistant/message' && e.data.turn === end.data.turn
      && e.data.message.content.some(c => c.type === 'text'))
    const projected = route.worker !== 'dsh' && end.data.reason.kind === 'blocked'
      && answer?.type === 'assistant/message' && answer.data.message.source?.provider === `federated/${route.worker}`
    if (!projected && end.data.reason.kind !== 'completed') throw new Error(`Session: ${end.data.reason.kind}`)
    return answer?.type === 'assistant/message' ? answer.data.message.content.flatMap(c => c.type === 'text' ? [c.text] : []).join('\n') : ''
  } finally {
    off()
    for (const dispose of disposers) dispose()
    signal.removeEventListener('abort', stop)
  }
}

/** Whether a worker+model pair uses the model's native first-party agent harness. */
export function isNativeHarnessRoute(worker: string, model?: string, resolvedModel?: string): boolean {
  const id = (resolvedModel || model || '').toLowerCase()
  if (!id) return worker !== 'dsh'
  switch (worker) {
    case 'dsh': return /deepseek/u.test(id)
    case 'codex': return /(?:^|[/-])(?:gpt|o[134]|codex)/u.test(id)
    case 'claude': return id === 'default' || /claude|opus|sonnet|haiku/u.test(id)
    case 'antigravity': return /gemini/u.test(id)
    case 'kimi': return /kimi|k2|k3/u.test(id)
    case 'zcode': return /glm|zcode/u.test(id)
    case 'grok': return /grok/u.test(id)
    case 'cursor':
    case 'copilot':
    case 'opencode':
      return id === 'auto' || id === 'default'
    default:
      return false
  }
}

/** Normalize gateway/effort decorations to improve model-insights recall without guessing wrong versions. */
function matchInsightFlexible(
  index: ReadonlyMap<string, ModelInsight>,
  modelId: string | undefined,
  resolvedModel?: string,
): ModelInsight | undefined {
  if (!modelId && !resolvedModel) return undefined
  const exact = matchModelInsight(index, { id: modelId ?? resolvedModel!, ...(resolvedModel ? { resolvedModel } : {}) })
  if (exact) return exact
  const candidates = new Set<string>()
  for (const raw of [resolvedModel, modelId]) {
    if (!raw) continue
    const clean = raw.trim().toLowerCase()
      .replace(/@effort$/u, '')
      .replace(/^anti-/u, '')
      .replace(/^(?:sub2api|kimi-code|opencode|openai|anthropic|google|deepseek|alibaba|moonshotai)\//u, '')
    candidates.add(clean)
    const strippedSuffix = clean.replace(/-(?:fast|ultra|highspeed|latest|preview)$/u, '')
    if (strippedSuffix !== clean) candidates.add(strippedSuffix)
  }
  for (const candidate of candidates) {
    const hit = matchModelInsight(index, { id: candidate })
    if (hit) return hit
  }
  return undefined
}

function summarizeQuota(quota: NativeQuota | undefined): { quotaUsedPercent: number; quotaWindow: string } | undefined {
  if (!quota || quota.status !== 'ready' || !quota.windows.length) return undefined
  const measured = quota.windows.filter((w): w is typeof w & { usedPercent: number } => typeof w.usedPercent === 'number' && Number.isFinite(w.usedPercent))
  if (!measured.length) return undefined
  const ranked = [...measured].sort((a, b) => {
    const pA = a.period === 'month' ? 3 : (a.minutes ?? 0) >= 10080 ? 2 : 1
    const pB = b.period === 'month' ? 3 : (b.minutes ?? 0) >= 10080 ? 2 : 1
    return (b.usedPercent - a.usedPercent) || (pB - pA)
  })
  const top = ranked[0]!
  const windowLabel = top.period === 'month'
    ? 'month'
    : (top.minutes ?? 0) >= 10080
      ? '7d'
      : top.minutes
        ? `${Math.round(top.minutes / 60)}h`
        : top.label || 'quota'
  return { quotaUsedPercent: Math.round(top.usedPercent), quotaWindow: windowLabel }
}

/** Compute strategy-aware recommendation score (higher is better) combining quality, cost, quota and load. */
export function computeRouteScore(params: {
  mode: PulseStrategyMode
  ranks?: readonly { metric: string; rank: number; total: number }[]
  rankHint?: number
  pricePerMillion?: { input: number; output: number }
  costRank?: number
  pricedModels?: number
  activeThreads: number
  monthlyDispatches: number
  quotaUsedPercent?: number
}) {
  let qualityScore = 55
  if (params.ranks && params.ranks.length > 0) {
    const pcts = params.ranks.map(r => Math.max(0, Math.min(100, 100 * (1 - (r.rank - 1) / Math.max(1, r.total)))))
    qualityScore = Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length)
  } else if (params.rankHint !== undefined) {
    qualityScore = Math.round(Math.max(10, Math.min(98, 100 - (params.rankHint - 1) * 1.6)))
  }

  let costEfficiency = 55
  const blend = blendedPrice(params.pricePerMillion)
  if (blend !== undefined) {
    // Log-curve: $0.15 -> ~95, $0.5 -> ~86, $2 -> ~67, $5 -> ~48, $15+ -> ~18
    costEfficiency = Math.round(Math.max(8, Math.min(98, 100 - Math.log2(1 + blend * 4) * 14)))
  } else if (params.costRank !== undefined && params.pricedModels) {
    costEfficiency = Math.round(Math.max(10, Math.min(98, 100 * (1 - (params.costRank - 1) / Math.max(1, params.pricedModels)))))
  }

  const loadPenalty = params.activeThreads * 18 + (params.activeThreads >= 2 ? 16 : 0)
  const q = params.quotaUsedPercent ?? 0
  const quotaExhaustedPenalty = q >= 95 ? 45 : 0

  const weights = routeWeights[params.mode]
  const quota = quotaExhaustedPenalty + (params.mode === 'smart' ? (q >= 90 ? 22 : 0) : (q / 100) * (params.mode === 'efficient' ? 24 : 22))
  const usage = params.mode === 'smart' ? 0 : params.mode === 'efficient' ? Math.min(14, params.monthlyDispatches * 0.5) : Math.min(12, params.monthlyDispatches * 0.4)
  const base = (qualityScore * weights.quality + costEfficiency * weights.cost) / 100 - loadPenalty - quota - usage
  return { score: Math.round(base), qualityScore, costEfficiency, adjustment: { load: loadPenalty, quota, usage } }
}

/** Reuse a ranking across providers and requests only while the source snapshot is unchanged. */
function rankHints(snapshot: ModelInsights, m: ModelInsight) {
  const scope = { picker: [m], supported: [m], limit: 1 }
  const price = compareModelCosts(snapshot, m, scope)
  const ranks = MODEL_INSIGHT_METRICS.flatMap(metric => {
    const rank = rankModelScores(snapshot, m, scope, metric)
    const date = m.scores.filter(s => s.metric === metric).map(s => s.date).sort().at(-1)
    return rank ? [{ metric, rank: rank.current.rank, total: rank.total, value: rank.current.value, ...(date && { date }) }] : []
  })
  return { tags: m.tags, pricePerMillion: m.price, costRank: price?.current.rank, pricedModels: price?.total, ranks }
}

/** Read all text-capable DSH LLM models including their adapter-advertised reasoning effort tiers. */
export function richModelCatalog(ctx: Context): {
  peek(): PulseModelGroup[]
  load(): Promise<PulseModelGroup[]>
  onChange(listener: () => void): () => void
} {
  let cached: { readonly at: number; readonly value: PulseModelGroup[] } | undefined
  let pending: Promise<PulseModelGroup[]> | undefined
  let generation = 0
  const listeners = new Set<() => void>()
  const invalidate = () => {
    generation += 1
    cached = undefined
    pending = undefined
    for (const listener of [...listeners]) {
      try { listener() } catch { /* ignore subscriber error */ }
    }
  }
  ctx.on('llm/adapters-updated', invalidate)
  if (typeof ctx.inject === 'function') {
    ctx.inject(['llm'], () => { invalidate() })
  }

  const resolveOption = async (
    llm: RichLlmCatalogService,
    providerId: string,
    base: {
      readonly id: string
      readonly name: string
      readonly reasoning?: {
        readonly efforts?: readonly { readonly id: string; readonly name: string }[]
        readonly defaultEffort?: string
      }
    },
  ): Promise<PulseModelOption> => {
    let reasoning = base.reasoning
    let name = base.name || base.id
    if (typeof llm.resolveModelInfo === 'function') {
      try {
        const resolved = await llm.resolveModelInfo(providerId, base.id)
        if (resolved.name) name = resolved.name
        if (resolved.reasoning) reasoning = resolved.reasoning
      } catch (error: unknown) {
        ctx.logger.debug('federated-harness: pulse resolveModelInfo failed for %s/%s: %s', providerId, base.id, String(error))
      }
    }
    return {
      id: base.id,
      name,
      ...(reasoning?.efforts?.length ? {
        efforts: reasoning.efforts.map(e => ({ id: e.id, name: e.name })),
      } : {}),
      ...(reasoning?.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
    }
  }

  const load = async (): Promise<PulseModelGroup[]> => {
    const llm = ctx.get('llm') as RichLlmCatalogService | undefined
    if (typeof llm?.listProviders !== 'function' || typeof llm.listModels !== 'function') return []
    if (cached !== undefined && Date.now() - cached.at < CATALOG_TTL_MS) return cached.value
    const started = generation
    const providers = llm.listProviders()
    if (providers.length === 0) return []
    pending ??= Promise.all(providers.map(async (provider): Promise<PulseModelGroup> => {
      let models: PulseModelOption[] = []
      try {
        const listed = (await llm.listModels(provider.id))
          .filter(m => m.id !== '' && (m.inputModalities?.includes('text') ?? true))
        models = await Promise.all(listed.map(m => resolveOption(llm, provider.id, m)))
      } catch (error: unknown) {
        ctx.logger.debug('federated-harness: pulse model discovery failed for %s: %s', provider.id, String(error))
      }
      return { id: provider.id, name: provider.name || provider.id, models }
    })).then(async value => {
      if (started !== generation) return load()
      // Fallback: if the deployment default points to a routable provider whose adapter
      // omits it from listModels (advisory catalog), resolve that exact model directly.
      const defaultSel = (ctx as unknown as { get(name: string): unknown }).get('agentDefaultModel') as AgentDefaultModelService | undefined
      const sel = defaultSel?.currentSelection()
      if (sel?.provider && sel?.model) {
        const providerInfo = providers.find(p => p.id === sel.provider)
        const existingGroup = value.find(g => g.id === sel.provider)
        const alreadyListed = existingGroup?.models.some(m => m.id === sel.model)
        if (providerInfo && !alreadyListed) {
          const option = await resolveOption(llm, sel.provider, { id: sel.model, name: sel.model })
          const idx = value.findIndex(g => g.id === sel.provider)
          if (idx >= 0) {
            const current = value[idx]!
            value[idx] = { ...current, models: [...current.models, option] }
          } else {
            value.push({ id: providerInfo.id, name: providerInfo.name || providerInfo.id, models: [option] })
          }
        }
      }
      // Never cache an empty catalog: adapters or remote discovery may still be warming up at startup.
      if (value.some(g => g.models.length > 0)) {
        cached = { at: Date.now(), value }
      }
      return value
    }).finally(() => { if (started === generation) pending = undefined })
    return pending
  }
  return {
    peek: () => cached?.value ?? [],
    load,
    onChange(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** Resolve all choices on the host. The model can only return indexes in this exact snapshot. */
export function createPulseHost(ctx: Context, runtime: FederatedHarnessRuntime, catalog: HarnessCatalog,
  local: () => Promise<readonly HarnessId[]>, root: string, quotaStore?: NativeQuotaStore,
  insights = createModelInsightStore({ root, refreshHours: false })) {
  const ext = new PulseExtensions()
  const services: { get(name: string): unknown } = ctx
  const richCatalog = richModelCatalog(ctx)
  const cache = new WeakMap<ModelInsights, Map<string, ReturnType<typeof rankHints>>>()
  const localOverrides = openLocalModelOverrides(root)
  const usageStore = openPulseUsageStore(root)
  const workspaceProfiles = createWorkspaceProfileIndex(root)
  const resolvedModels = new Map<string, {
    name: string
    resolvedModel?: string
    efforts?: readonly PulseModelEffort[]
    defaultEffort?: string
  }>()
  const quotaCache = new Map<string, { quotaUsedPercent: number; quotaWindow: string }>()
  const projects = () => {
    const registry = services.get('workspaceRegistry') as { list(): readonly { id: string; path: string }[] } | undefined
    return (registry?.list() ?? []).map(p => ({ id: p.id, path: p.path, name: basename(p.path) || p.path }))
  }
  for (const [id, description] of Object.entries({ user: 'Orbit conversation', timer: 'Local reminder', ai: 'Router dispatch',
    worker: 'Worker finished', program: 'Program result', mail: 'Mail adapter notification' })) ext.registerTrigger({ id, description })
  let native: PulseRoute[] = []
  let detected: readonly HarnessId[] = []
  for (const id of HARNESS_IDS) ext.registerWorker({
    id, kind: 'harness', description: `${id} · DSH session`,
    routes() {
      if (id === 'dsh') return native
      const settings = { ...readRemoteBridgeSettings(), detectedHarnesses: detected }
      const info = runtime.provider(id)?.info
      if (!info || !harnessAvailable(settings, id)) return []
      const rows = catalog.peek(id)?.models ?? info.models
      if (info.defaultModel) resolvedModels.delete(`${id}:${info.defaultModel}`)
      for (const row of rows) {
        const efforts = row.reasoningEfforts?.filter(e => !row.reasoningModelAliases?.some(alias =>
          alias.effort === e.id && !modelAvailable(settings, id, alias.id))).map(e => ({ id: e.id, name: e.name || e.id }))
        resolvedModels.set(`${id}:${row.id}`, {
          name: row.name,
          ...(row.resolvedModel ? { resolvedModel: row.resolvedModel } : {}),
          ...(efforts?.length ? { efforts } : {}),
          ...(row.defaultReasoningEffort ? { defaultEffort: row.defaultReasoningEffort } : {}),
        })
      }
      const ids = new Set([...(info.defaultModel ? [info.defaultModel] : []), ...rows.map(m => m.id)])
      if (!ids.size) return [{ worker: id }]
      return [...ids].filter(model => modelAvailable(settings, id, model)).map(model => ({ worker: id, model }))
    },
    async run(job) {
      const controller = services.get('sessionController') as Controller | undefined
      if (!controller) throw new Error('DSH session service unavailable')
      const settings = { ...readRemoteBridgeSettings(), detectedHarnesses: await local() }
      if (!harnessAvailable(settings, id) || (job.route.model && !modelAvailable(settings, id, job.route.model))) throw new Error('Model disabled')
      return runSession(job, controller, runtime, ctx)
    },
  })
  ext.registerWorker({
    id: 'inventory', kind: 'program', description: 'Local program: list enabled worker routes only; no shell or file access.',
    routes: () => [{ worker: 'inventory' }],
    async run(job) {
      job.take()
      return ext.workers.flatMap(w => w.routes().map(r => [r.worker, r.provider, r.model].filter(Boolean).join(' · '))).join('\n')
    },
  })

  const filterEnabledModels = (groups: readonly PulseModelGroup[]): PulseModelGroup[] => {
    const settings = readRemoteBridgeSettings()
    return groups
      .map(p => ({ ...p, models: p.models.filter(m => modelAvailable(settings, 'dsh', m.id)) }))
      .filter(p => p.models.length > 0)
  }

  const refreshExternalMetadata = async () => {
    detected = await local()
    const settings = { ...readRemoteBridgeSettings(), detectedHarnesses: detected }
    await Promise.all(HARNESS_IDS.map(async id => {
      if (!isExternalHarness(id) || !harnessAvailable(settings, id)) return
      await catalog.restoreCached(id).catch(() => undefined)
      if (quotaStore) {
        const q = await quotaStore.slot(id).load().catch(() => undefined)
        const summary = summarizeQuota(q)
        if (summary) quotaCache.set(id, summary)
      }
    }))
  }

  const buildWorkerCatalog = (activeByWorker: Readonly<Record<string, number>> = {}): PulseWorkerCatalogEntry[] => {
    const monthly = usageStore.snapshot()
    const entries: PulseWorkerCatalogEntry[] = []
    for (const worker of ext.workers) {
      if (worker.kind !== 'harness') continue
      const routes = worker.routes()
      if (!routes.length) continue
      const seen = new Set<string>()
      const models: PulseWorkerCatalogModel[] = []
      for (const r of routes) {
        if (!r.model || seen.has(r.model)) continue
        seen.add(r.model)
        const meta = resolvedModels.get(`${worker.id}:${r.model}`)
        const isNative = isNativeHarnessRoute(worker.id, r.model, meta?.resolvedModel)
        models.push({
          id: r.model,
          name: meta?.name || r.model,
          ...(isNative ? { native: true } : {}),
          ...(meta?.efforts?.length ? { efforts: meta.efforts } : {}),
          ...(meta?.defaultEffort ? { defaultEffort: meta.defaultEffort } : {}),
        })
      }
      const q = quotaCache.get(worker.id)
      entries.push({
        id: worker.id,
        label: worker.id,
        models: models.sort((a, b) => Number(Boolean(b.native)) - Number(Boolean(a.native))),
        activeThreads: activeByWorker[worker.id] ?? 0,
        monthlyDispatches: monthly[worker.id] ?? 0,
        ...(q ? { quotaUsedPercent: q.quotaUsedPercent, quotaWindow: q.quotaWindow } : {}),
      })
    }
    return entries
  }

  const defaultModel = () => {
    const svc = services.get('agentDefaultModel') as AgentDefaultModelService | undefined
    const sel = svc?.currentSelection()
    if (!sel?.provider || !sel?.model) return undefined
    return {
      provider: sel.provider,
      model: sel.model,
      ...(sel.reasoningEffort ? { effort: sel.reasoningEffort } : {}),
    }
  }

  const port: RouterPort = {
    credentials: () => ctx.get('credentials'),
    projects,
    history: pulseHistorySource(ctx),
    projectSummary: project => workspaceProfiles.compact(project),
    projectBrief: project => workspaceProfiles.detailed(project),
    readProjectFile: (project, path) => workspaceProfiles.readFile(project, path),
    defaultModel,
    models: () => filterEnabledModels(richCatalog.peek()),
    workers: (activeByWorker) => buildWorkerCatalog(activeByWorker),
    recordDispatch: (worker: string) => usageStore.record(worker),
    updateModelInfo: (patch: LocalModelOverridePatch): LocalModelOverride => localOverrides.upsert(patch),
    async researchModel(model: string, query?: string, signal?: AbortSignal) {
      const web = services.get('web') as {
        search(req: { query: string; maxResults?: number }, signal?: AbortSignal): Promise<{
          content?: string
          sources: readonly { url: string; title?: string; snippet?: string }[]
        }>
      } | undefined
      const effectiveQuery = query?.trim() || `${model} LLM benchmark ranking arena ECI API pricing per million tokens`
      if (typeof web?.search !== 'function') {
        return { model, query: effectiveQuery, available: false, reason: 'No web search service configured in DSH' }
      }
      try {
        const res = await web.search({ query: effectiveQuery, maxResults: 5 }, signal)
        return {
          model,
          query: effectiveQuery,
          available: true,
          ...(res.content ? { summary: res.content.slice(0, 1200) } : {}),
          sources: res.sources.slice(0, 5).map(s => ({
            title: s.title,
            url: s.url,
            ...(s.snippet ? { snippet: s.snippet.slice(0, 300) } : {}),
          })),
        }
      } catch (error) {
        return { model, query: effectiveQuery, available: false, reason: String(error instanceof Error ? error.message : error).slice(0, 200) }
      }
    },
    refreshModels: async () => {
      const [groups] = await Promise.all([richCatalog.load(), refreshExternalMetadata()])
      const enabled = filterEnabledModels(groups)
      native = enabled.flatMap(p => p.models.map(m => ({ worker: 'dsh', provider: p.id, model: m.id })))
      return enabled
    },
    onModelsChanged(listener) {
      const native = richCatalog.onChange(listener)
      const external = catalog.onChange(listener)
      return () => { native(); external() }
    },
    async prepare(config?: PulseRouterConfig, activeByWorker: Readonly<Record<string, number>> = {}, preview = false) {
      const mode: PulseStrategyMode = config?.mode ?? 'balanced'
      const currentProjects = projects()
      const [enabledRaw] = await Promise.all([
        richCatalog.load(),
        refreshExternalMetadata(),
        preview ? undefined : workspaceProfiles.warm(currentProjects, 250),
      ])
      const enabledGroups = filterEnabledModels(enabledRaw)
      const nativeModels = new Map(enabledGroups.flatMap(group => group.models.map(m =>
        [routeKey({ worker: 'dsh', provider: group.id, model: m.id }), m] as const)))
      const settings = { ...readRemoteBridgeSettings(), detectedHarnesses: detected }

      type ResolvedRouterTarget = {
        harness: HarnessId
        provider: string
        model: string
        modelName: string
        effort?: string
      }

      const resolveEffortChoice = (
        preferred: string | undefined,
        efforts: readonly PulseModelEffort[] | undefined,
        fallback: string | undefined,
      ): string | undefined => {
        const supported = (id: string | undefined): id is string =>
          Boolean(id) && (!efforts?.length || efforts.some(e => e.id === id))
        if (supported(preferred)) return preferred
        if (fallback && /^(?:high|xhigh|max|ultra)$/iu.test(fallback) && efforts?.length) {
          const snappy = efforts.find(e => /^(?:medium|balanced|low)$/iu.test(e.id))
          if (snappy) return snappy.id
        }
        if (supported(fallback)) return fallback
        return undefined
      }

      const pickExternalTarget = (
        harnessId: HarnessId,
        requestedModel: string | undefined,
        requestedEffort: string | undefined,
      ): ResolvedRouterTarget | undefined => {
        if (!isExternalHarness(harnessId)) return undefined
        const extProvider = runtime.provider(harnessId)
        if (!extProvider || !harnessAvailable(settings, harnessId)) return undefined
        const rows = catalog.peek(harnessId)?.models ?? extProvider.info.models
        const availableRows = rows.filter(m => modelAvailable(settings, harnessId, m.id))
        const defaultId = extProvider.info.defaultModel && modelAvailable(settings, harnessId, extProvider.info.defaultModel)
          ? extProvider.info.defaultModel
          : undefined
        let chosenModelId = ''
        if (requestedModel && (requestedModel === defaultId || availableRows.some(row => row.id === requestedModel))) {
          chosenModelId = requestedModel
        } else if (defaultId) {
          chosenModelId = defaultId
        } else if (availableRows.length > 0) {
          chosenModelId = availableRows[0]!.id
        }
        if (!chosenModelId && rows.length) return undefined
        const matchedRow = availableRows.find(m => m.id === chosenModelId)
          ?? rows.find(m => m.id === chosenModelId)
        const efforts = matchedRow?.reasoningEfforts?.map(e => ({ id: e.id, name: e.name || e.id }))
        const effort = resolveEffortChoice(requestedEffort, efforts, matchedRow?.defaultReasoningEffort)
        return {
          harness: harnessId,
          provider: '',
          model: chosenModelId,
          modelName: matchedRow?.name || chosenModelId || extProvider.info.name || harnessId,
          ...(effort ? { effort } : {}),
        }
      }

      const pickDshTarget = (
        requestedProvider: string | undefined,
        requestedModel: string | undefined,
        requestedEffort: string | undefined,
      ): ResolvedRouterTarget | undefined => {
        let chosenProvider = requestedProvider ? enabledGroups.find(p => p.id === requestedProvider) : undefined
        let chosenModel = requestedModel ? chosenProvider?.models.find(m => m.id === requestedModel) : undefined
        if (!chosenProvider || !chosenModel) {
          // Default rule: DSH + first available enabled DSH model.
          chosenProvider = enabledGroups.find(p => p.models.length > 0)
          chosenModel = chosenProvider?.models[0]
        }
        if (!chosenProvider || !chosenModel) return undefined
        const effort = resolveEffortChoice(requestedEffort, chosenModel.efforts, chosenModel.defaultEffort)
        return {
          harness: 'dsh',
          provider: chosenProvider.id,
          model: chosenModel.id,
          modelName: chosenModel.name,
          ...(effort ? { effort } : {}),
        }
      }

      const requestedHarness = config?.harness && isHarness(config.harness) ? config.harness : undefined
      let target: ResolvedRouterTarget | undefined
      if (requestedHarness && isExternalHarness(requestedHarness)) {
        target = pickExternalTarget(requestedHarness, config?.model, config?.effort)
      }
      if (!target) {
        target = pickDshTarget(
          !requestedHarness || requestedHarness === 'dsh' ? config?.provider : undefined,
          !requestedHarness || requestedHarness === 'dsh' ? config?.model : undefined,
          config?.effort,
        )
      }
      if (!target) {
        // Graceful fallback when DSH has no enabled models: pick the first available external harness.
        for (const h of HARNESS_IDS) {
          if (!isExternalHarness(h)) continue
          const fallback = pickExternalTarget(h, undefined, config?.effort)
          if (fallback) { target = fallback; break }
        }
      }
      if (!target) throw new Error('No available model configured for Orbit Router')

      native = enabledGroups.flatMap(p => p.models.map(m => ({ worker: 'dsh', provider: p.id, model: m.id })))
      const snapshot = await insights.get()
      const index = indexModelInsights(snapshot)
      const rules = preferences(config)
      const harnesses = new Set(ext.workers.filter(w => w.kind === 'harness').map(w => w.id))
      const all = ext.workers.flatMap(w => w.routes().filter(r => r.worker === w.id))
      const choice = (r: PulseRoute) => harnesses.has(r.worker) ? rules.get(routeKey(r)) : undefined
      const routes = all.filter(r => choice(r) !== 'exclude')
      const candidates: RouteCandidate[] = []
      const rankings = cache.get(snapshot) ?? new Map<string, ReturnType<typeof rankHints>>()
      cache.set(snapshot, rankings)
      const monthlyUsage = usageStore.snapshot()

      const describeRoute = (r: PulseRoute, i: number) => {
        const meta = r.model ? resolvedModels.get(`${r.worker}:${r.model}`) : undefined
        const resolvedModel = meta?.resolvedModel
        const matched = matchInsightFlexible(index, r.model, resolvedModel)
        const override = r.model ? (localOverrides.get(resolvedModel ?? r.model) ?? localOverrides.get(r.model)) : undefined
        const nativeHarness = isNativeHarnessRoute(r.worker, r.model, resolvedModel)
        const activeThreads = activeByWorker[r.worker] ?? 0
        const monthlyDispatches = monthlyUsage[r.worker] ?? 0
        const quota = quotaCache.get(r.worker)

        const baseHint = matched ? (rankings.get(matched.id) ?? (() => { const h = rankHints(snapshot, matched); rankings.set(matched.id, h); return h })()) : undefined
        const pricePerMillion = baseHint?.pricePerMillion ?? override?.pricePerMillion
        const tags = baseHint?.tags ?? override?.tags
        const ranks = baseHint?.ranks
        const insightMissing = Boolean(r.model && !baseHint && !override && r.worker !== 'inventory')

        const { score: rawScore, qualityScore, costEfficiency, adjustment } = computeRouteScore({
          mode,
          ...(ranks ? { ranks } : {}),
          ...(override?.rankHint !== undefined ? { rankHint: override.rankHint } : {}),
          ...(pricePerMillion ? { pricePerMillion } : {}),
          ...(baseHint?.costRank !== undefined ? { costRank: baseHint.costRank } : {}),
          ...(baseHint?.pricedModels !== undefined ? { pricedModels: baseHint.pricedModels } : {}),
          activeThreads,
          monthlyDispatches,
          ...(quota ? { quotaUsedPercent: quota.quotaUsedPercent } : {}),
        })

        const action = choice(r)
        const score = rawScore + (action === 'prefer' ? preferenceBonus : 0)
        const info = {
          ...(matched && { canonical: matched.id, publisher: matched.publisher,
            description: { en: matched.description?.en ?? matched.summary.en, zh: matched.description?.zh ?? matched.summary.zh },
            ...(matched.context && { context: matched.context }), ...(matched.output && { output: matched.output }) }),
          ...(resolvedModel && { resolvedModel }), ...(tags && { tags }), ...(pricePerMillion && { price: pricePerMillion }),
          ...(baseHint?.costRank && { costRank: baseHint.costRank }), ...(baseHint?.pricedModels && { pricedModels: baseHint.pricedModels }),
          ...(ranks && { ranks }), ...(override?.summary && { summary: override.summary }),
          ...(override?.benchmarkNote && { benchmarkNote: override.benchmarkNote }),
        }
        const option = r.worker === 'dsh' ? nativeModels.get(routeKey(r)) : meta
        const efforts = option?.efforts?.filter(level => level.id.length > 0 && level.id.length <= 256 && level.id.trim() === level.id)
        if (harnesses.has(r.worker)) candidates.push({ ...r, info, score, qualityScore, costEfficiency, nativeHarness, adjustment,
          ...(efforts?.length && { efforts }),
          ...(efforts?.some(e => e.id === option?.defaultEffort) && { defaultEffort: option!.defaultEffort! }),
          qualityKnown: Boolean(ranks?.length || override?.rankHint), costKnown: Boolean(pricePerMillion || baseHint?.costRank),
          activeOnHarness: activeThreads, monthlyDispatches, ...quota, ...(action && { action }) })
        return {
          i,
          ...r,
          ...(action === 'prefer' && { preferred: true }),
          ...(resolvedModel && resolvedModel !== r.model ? { resolvedModel } : {}),
          description: ext.workers.find(w => w.id === r.worker)?.description,
          nativeHarness,
          context: info.context, output: info.output,
          score,
          qualityScore,
          costEfficiency,
          activeOnHarness: activeThreads,
          monthlyDispatches,
          ...(quota ? { quotaUsedPercent: quota.quotaUsedPercent, quotaWindow: quota.quotaWindow } : {}),
          ...(tags?.length ? { tags } : {}),
          ...(pricePerMillion ? { pricePerMillion } : {}),
          ...(baseHint?.costRank !== undefined ? { costRank: baseHint.costRank, pricedModels: baseHint.pricedModels } : {}),
          ...(ranks?.length ? { ranks } : {}),
          ...(override?.summary ? { summary: override.summary } : {}),
          ...(override?.benchmarkNote ? { benchmarkNote: override.benchmarkNote } : {}),
          ...(override?.rankHint !== undefined ? { rankHint: override.rankHint } : {}),
          ...(insightMissing ? { insightMissing: true } : {}),
        }
      }
      const hints = routes.map(describeRoute)
      for (const r of all) if (choice(r) === 'exclude') describeRoute(r, -1)

      const harnessLoad: Record<string, {
        activeThreads: number
        monthlyDispatches: number
        quotaUsedPercent?: number
        quotaWindow?: string
      }> = {}
      for (const w of ext.workers) {
        if (w.kind !== 'harness') continue
        const q = quotaCache.get(w.id)
        harnessLoad[w.id] = {
          activeThreads: activeByWorker[w.id] ?? 0,
          monthlyDispatches: monthlyUsage[w.id] ?? 0,
          ...(q ? { quotaUsedPercent: q.quotaUsedPercent, quotaWindow: q.quotaWindow } : {}),
        }
      }

      return {
        harness: target.harness,
        provider: target.provider,
        model: target.model,
        modelName: target.modelName,
        ...(target.effort ? { effort: target.effort } : {}),
        strategy: mode,
        models: enabledGroups,
        workers: buildWorkerCatalog(activeByWorker),
        harnessLoad,
        routes,
        hints,
        priorityCatalog: { candidates, catalogDate: snapshot.generatedAt },
        ...(preview && { candidates }),
      }
    },
    async inferTurn({ provider, model, system, messages, tools, signal, effort, onStream, evaluation }) {
      const llm = ctx.get('llm')
      if (!llm && evaluation) throw new EvaluationError('unavailable')
      if (!llm) throw new Error('DSH LLM service unavailable')
      const reasoningActive = Boolean(effort && effort !== 'off')
      const assembler = new BlockAssembler()
      const announcedToolCalls = new Set<string>()
      let finished = false
      for await (const chunk of llm.stream({
        provider,
        model,
        system,
        messages: [...messages],
        ...(tools.length ? { tools: [...tools] } : {}),
        temperature: 0,
        maxTokens: reasoningActive ? 8192 : 4096,
        signal,
        ...(effort ? { reasoningEffort: ReasoningEffortId(effort) } : {}),
      })) {
        assembler.push(chunk)
        if (chunk.type === 'reasoning-delta') {
          onStream?.({ type: 'reasoning', text: chunk.text })
        } else if (chunk.type === 'text-delta') {
          onStream?.({ type: 'text', text: chunk.text })
        } else if (chunk.type === 'tool-call-delta' && chunk.name && !announcedToolCalls.has(chunk.id)) {
          announcedToolCalls.add(chunk.id)
          onStream?.({ type: 'tool-call', id: chunk.id, name: chunk.name })
        } else if (chunk.type === 'finish') {
          if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
            if (evaluation) throw streamError(chunk.reason.failure, chunk.reason.kind === 'aborted')
            throw new Error(`Router: ${chunk.reason.failure?.code ?? chunk.reason.kind} ${chunk.reason.failure?.status ?? ''}`.trim())
          }
          finished = true
        }
      }
      if (evaluation && !finished) throw new EvaluationError('stream')
      if (!finished) throw new Error('Incomplete router stream')
      if (evaluation && assembler.finish.kind === 'max-tokens') throw new EvaluationError('truncated')
      const message = assembler.message({
        provider,
        model,
        ...(assembler.replayState ? { replayState: assembler.replayState } : {}),
      })
      const text = message.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map(b => b.text)
        .join('')
        .trim()
      if (evaluation && !text) {
        const reasoning = message.content.some(b => b.type === 'reasoning' && b.text.trim())
        throw new EvaluationError(reasoning ? 'reasoning' : 'empty')
      }
      const toolCalls = message.content
        .filter((b): b is Extract<typeof b, { type: 'tool-call' }> => b.type === 'tool-call')
        .map(b => {
          let parsedArgs: Record<string, unknown> = {}
          if (typeof b.arguments === 'string' && b.arguments.trim()) {
            try {
              const parsed = JSON.parse(b.arguments)
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                parsedArgs = parsed as Record<string, unknown>
              }
            } catch {
              parsedArgs = {}
            }
          }
          return { id: b.id, name: b.name, arguments: parsedArgs }
        })
      return { message, text, toolCalls }
    },
    async infer(provider, model, system, input, signal, options) {
      const harness = options?.harness
      if (harness && isExternalHarness(harness)) {
        const extProvider = runtime.provider(harness)
        if (!extProvider && options?.evaluation) throw new EvaluationError('unavailable')
        if (!extProvider) throw new Error(`External router harness unavailable: ${harness}`)
        const routerHome = join(root, 'pulse', 'router-home')
        mkdirSync(routerHome, { recursive: true })
        const dshSessionId = `pulse-router-${randomUUID()}` as SessionId
        const stubAgent = {
          id: dshSessionId,
          session: { id: dshSessionId, header: { cwd: routerHome } },
        } as unknown as Agent
        let streamedText = ''
        let finalText = ''
        const emit = (event: HarnessEvent) => {
          if (event.type === 'assistant-delta') {
            if (event.channel === 'reasoning') {
              options?.onStream?.({ type: 'reasoning', text: event.text })
            } else {
              streamedText += event.text
              options?.onStream?.({ type: 'text', text: event.text })
            }
          } else if (event.type === 'assistant') {
            const text = event.content
              .filter((c): c is { type: 'text'; text: string } => c.type === 'text' && typeof c.text === 'string')
              .map(c => c.text)
              .join('')
              .trim()
            if (text) finalText = text
          }
        }
        try {
          await extProvider.runTurn({
            dshSessionId,
            agent: stubAgent,
            cwd: routerHome,
            mode: 'default',
            permission: { sandbox: 'read-only', approval: 'never', network: false, autoApprove: false },
            allowSubagents: false,
            ...(model ? { model } : {}),
            ...(options?.effort ? { effort: options.effort } : {}),
            unifiedPrompt: system,
            prompt: input,
            images: [],
            currentMessages: [],
            signal,
            emit,
            steering: () => {},
            interaction: {
              approve: async () => false,
              ask: async () => ({ selected: [] }),
            },
          })
        } finally {
          await extProvider.closeSession?.(dshSessionId).catch(() => undefined)
        }
        const resultText = (finalText || streamedText).trim()
        if (!resultText) {
          if (options?.evaluation) throw new EvaluationError('empty')
          throw new Error(`Empty response from external router harness (${harness})`)
        }
        return resultText
      }
      const turn = await port.inferTurn!({
        provider, model, system, signal, tools: [],
        messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
        ...(options?.effort && { effort: options.effort }),
        ...(options?.evaluation && { evaluation: true }),
        onStream: delta => { if (delta.type !== 'tool-call') options?.onStream?.(delta) },
      })
      return turn.text
    },
  }
  return { ext, port }
}
