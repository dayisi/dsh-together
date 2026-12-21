/** Keep the Orbit services and UI in disposable Cordis scopes, never in the parent plugin. */
import type { Context } from '@deepseek-ai/cordis'

/**
 * @param ctx Lifetime of the server or client plugin.
 * @param open Registers all resources on a new child scope.
 * @returns Access to the active instance and serialized transitions. Closing blocks access synchronously.
 */
export function orbitLifecycle<T>(ctx: Context, open: (scope: Context) => T) {
  let instance: T | undefined
  let release: (() => Promise<void>) | undefined
  let pending = Promise.resolve()
  let generation = 0
  let closed = false

  const setOrbitEnabled = (enabled: boolean) => {
    if (closed) return Promise.reject(new Error('Together is shutting down'))
    if (!enabled) {
      generation++
      instance = undefined
    }
    const ticket = generation
    const change = pending.then(async () => {
      if (!enabled) {
        const stop = release
        release = undefined
        await stop?.()
        return
      }
      if (closed || ticket !== generation || release) return
      let started: { value: T } | undefined
      const child = ctx.plugin(scope => { started = { value: open(scope) } })
      try {
        await child
        if (!started) throw new Error('Orbit could not start')
      } catch (error) {
        await child.dispose()
        throw error
      }
      if (closed || ticket !== generation) {
        await child.dispose()
        return
      }
      release = async () => { await child.dispose() }
      instance = started.value
    })
    pending = change.catch(() => { /* The caller reports the failure. A later activation may retry. */ })
    return change
  }
  ctx.effect(() => () => {
    closed = true
    instance = undefined
    return pending
  }, 'Together Orbit: settings transitions')
  return { pulse: () => instance, setOrbitEnabled }
}
