/** Trusted host extensions provide data sources or workers, never model-defined code. */
import type { Context } from '@deepseek-ai/cordis'
import type { PulseRoute, Project, SystemEvent } from './protocol.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { togetherPulse: PulseRegistry }
}

export interface PulseSignal {
  id: string; task?: string | undefined; project?: string | undefined; text: string; thread?: string | undefined
  /** Interpreted only on the private built-in system channel. */
  systemEvent?: SystemEvent
  language?: 'zh' | 'en'
  replaces?: string | undefined
}
export interface PulseTrigger {
  id: string
  description: string
  /** Subscribe once; the return value releases any listener owned by this source. */
  subscribe?(emit: (event: PulseSignal) => void): () => void
}
export type PulseWorkerProgress =
  | { type: 'phase'; phase: 'starting' | 'thinking' | 'tool' | 'writing' }
  | { type: 'reasoning'; text: string }
  | { type: 'text'; text: string; paragraph?: boolean }
  | { type: 'tool-start'; id: string; name: string; detail?: string }
  | { type: 'tool-end'; id: string; ok: boolean; detail?: string }

export interface PulseJob {
  project: Project
  route: PulseRoute
  session?: string
  thread: string
  title: string
  plan: boolean
  signal: AbortSignal
  /** Called before any prompt is sent; the session survives adapter failures. */
  bind(session: string): void
  /** Atomically take all available messages. No callback is retained after run settles. */
  take(): { id: string; text: string }[]
  onInput(listener: () => void): () => void
  /** Optional live progress sink for streaming reasoning, text, and tool steps to Orbit UI. */
  onProgress?(event: PulseWorkerProgress): void
}
export interface PulseWorker {
  id: string
  kind?: 'program' | 'harness'
  description: string
  routes(): PulseRoute[]
  run(job: PulseJob): Promise<string>
}

/** Scope-bound registry. Disposing a source invalidates late callbacks. */
export class PulseExtensions {
  private readonly inputs = new Map<string, PulseTrigger>([
    ['system', { id: 'system', description: 'Orbit system events' }],
  ])
  private readonly executors = new Map<string, PulseWorker>()
  private receiver: ((source: string, event: PulseSignal, ruleId?: string) => void) | undefined

  get triggers() { return [...this.inputs.values()] }
  get workers() { return [...this.executors.values()] }

  /** The public Cordis service has no access to the authenticated input channel. */
  readonly registry = Object.freeze({
    registerTrigger: (source: PulseTrigger) => this.registerTrigger(source),
    registerWorker: (worker: PulseWorker) => this.registerWorker(worker),
    notify: (source: 'mail' | 'program' | 'ai', event: PulseSignal) => {
      if (!['mail', 'program', 'ai'].includes(source)) throw new Error('Orbit: protected source')
      this.dispatch(source, event)
    },
  })

  /** @param scope Orbit activation scope. @returns Registrations released by either their owner or Orbit shutdown. */
  scopedRegistry(scope: Context): PulseRegistry {
    return Object.freeze({
      ...this.registry,
      registerTrigger: (source: PulseTrigger) => scope.effect(() => this.registerTrigger(source), 'Orbit: external trigger'),
      registerWorker: (worker: PulseWorker) => scope.effect(() => this.registerWorker(worker), 'Orbit: external worker'),
    })
  }

  listen(listener: NonNullable<PulseExtensions['receiver']>) {
    if (this.receiver) throw new Error('Orbit: scheduler already active')
    this.receiver = listener
    return () => { if (this.receiver === listener) this.receiver = undefined }
  }

  /** Internal entry point. Reject unknown sources rather than promoting them to user input. */
  dispatch(source: string, event: PulseSignal, ruleId?: string) {
    if (!this.inputs.has(source)) throw new Error(`Orbit: unknown source ${source}`)
    this.receiver?.(source, event, ruleId)
  }

  registerTrigger(source: PulseTrigger) {
    const id = source.id
    if (['system', 'router', 'task_review', 'worker_ask'].includes(id)) throw new Error('Orbit: protected source')
    const release = this.add(this.inputs, source)
    try {
      const dispose = source.subscribe?.(event => {
        if (this.inputs.get(id) !== source) return
        this.dispatch(id, event)
      })
      return () => { if (release()) dispose?.() }
    } catch (error) {
      release()
      throw error
    }
  }

  registerWorker(worker: PulseWorker) {
    const release = this.add(this.executors, worker)
    return () => { release() }
  }

  private add<T extends { id: string }>(map: Map<string, T>, item: T) {
    if (!/^[a-z][a-z0-9._-]{0,47}$/u.test(item.id) || map.has(item.id)) throw new Error(`Orbit: invalid or duplicate ID ${item.id}`)
    const id = item.id
    map.set(id, item)
    return () => map.get(id) === item && map.delete(id)
  }
}

export type PulseRegistry = PulseExtensions['registry']
