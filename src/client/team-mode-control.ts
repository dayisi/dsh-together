/** Session-bound state machine, shared by the real UI and offline behavior tests. */
export type TeamService = (sessionId: string, enabled: boolean) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly error: { readonly message: string } }>

export function createTeamCapability() {
  let current: TeamService | null = null
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    mount(service: TeamService) {
      current = service
      for (const listener of listeners) listener()
      return () => {
        if (current !== service) return
        current = null
        for (const listener of listeners) listener()
      }
    },
  }
}
export type TeamCapability = ReturnType<typeof createTeamCapability>
export interface TeamContext {
  sessionId: string
  child: boolean
  mode: { enabled: boolean } | undefined
  modelReady: boolean
  hasLastUsed: boolean
  locked: boolean
}
export const teamChild = (addressedChild: boolean, listedOrigin: string | undefined) => addressedChild || listedOrigin === 'subagent'
export function canRestoreTeamFocus(originSession: string, currentSession: string, child: boolean,
  sameElement: boolean, connected: boolean, disabled: boolean): boolean {
  return originSession === currentSession && !child && sameElement && connected && !disabled
}
export type Failure = { kind: 'unavailable' } | { kind: 'remote'; message: string }
export interface TeamState {
  pending: boolean
  confirming: boolean
  failure: Failure | null
  failureSeq: number
  toast: { seq: number; failure: Failure } | null
}
export function teamDecision(context: TeamContext, service: TeamService | null, pending: boolean) {
  return { visible: !context.child && context.mode !== undefined,
    disabled: context.child || context.mode === undefined || !context.modelReady
      || context.locked || pending || service === null }
}

export function createTeamController(options: {
  sessionId: string
  context: () => TeamContext
  capability: TeamCapability
  dismiss: () => void
  restoreFocus: () => void
}) {
  let active = true
  let ticket = 0
  let sequence = 0
  let operationService: TeamService | null = null
  let state: TeamState = { pending: false, confirming: false, failure: null, failureSeq: 0, toast: null }
  const listeners = new Set<() => void>()
  const publish = (next: Partial<TeamState>) => {
    state = { ...state, ...next }
    for (const listener of listeners) listener()
  }
  const valid = () => active && options.context().sessionId === options.sessionId
  const allowed = () => valid() && !teamDecision(options.context(), options.capability.getSnapshot(), state.pending).disabled
  const report = (failure: Failure, dialog: boolean) => {
    const seq = ++sequence
    publish({ pending: false, ...(dialog ? { failure, failureSeq: seq } : { toast: { seq, failure } }) })
  }
  const save = (enabled: boolean, dialog: boolean) => {
    if (!allowed()) return
    const service = options.capability.getSnapshot()
    if (service === null) return
    const request = ++ticket
    operationService = service
    publish({ pending: true, failure: null })
    // Promise.resolve also converts a synchronous transport throw into the same visible failure.
    void Promise.resolve().then(() => {
      if (!valid() || request !== ticket || service !== options.capability.getSnapshot()) return null
      return service(options.sessionId, enabled)
    }).then(result => {
      if (!valid() || request !== ticket || service !== options.capability.getSnapshot() || result === null) return
      if (!result.ok) { report({ kind: 'remote', message: result.error.message }, dialog); return }
      publish({ pending: false, failure: null, toast: null, ...(dialog ? { confirming: false } : {}) })
      if (dialog) options.restoreFocus()
    }, (error: unknown) => {
      if (!valid() || request !== ticket || service !== options.capability.getSnapshot()) return
      report({ kind: 'remote', message: error instanceof Error ? error.message : String(error) }, dialog)
    })
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    activate: () => { active = true },
    deactivate: () => { active = false; ++ticket },
    syncCapability: () => {
      if (!valid()) return
      const context = options.context()
      if (context.child || context.mode === undefined) {
        ++ticket
        publish({ pending: false, confirming: false, failure: null, toast: null })
        return
      }
      if (state.pending && operationService !== options.capability.getSnapshot()) {
        ++ticket
        report({ kind: 'unavailable' }, state.confirming)
      }
    },
    select: (enabled: boolean) => {
      if (!allowed() || state.confirming) return
      if (!enabled && options.context().hasLastUsed) {
        options.dismiss()
        publish({ confirming: true, failure: null })
      } else save(enabled, false)
    },
    confirm: () => { if (state.confirming) save(false, true) },
    cancel: () => {
      if (!valid() || !state.confirming || state.pending) return
      publish({ confirming: false, failure: null })
      options.restoreFocus()
    },
    clearToast: (seq: number) => { if (state.toast?.seq === seq) publish({ toast: null }) },
  }
}
