/** Load the Orbit UI only after a local Host confirms that it is enabled. */
import type { Context } from '@deepseek-ai/cordis'
import { editsExperiments, experiments, type ExperimentSettings } from '../experiments.ts'
import { BRIDGE_SETTINGS_ROUTE, isDesktopRuntimeEditor, isLocalRuntimeEditorHost } from '../invocations.ts'
import { orbitLifecycle } from '../pulse/lifecycle.ts'
import { EXPERIMENTS_REFRESHED, HARNESS_SETTINGS_CHANGED } from './settingsState.ts'

/** @param ctx Client plugin lifetime. @param install Mounts the main view, sidebar entry and sidechat bridge. */
export function watchOrbit(ctx: Context, install: (scope: Context) => void): void {
  if (!isLocalRuntimeEditorHost(window.location.hostname) && !isDesktopRuntimeEditor(window.location)) return
  const orbit = orbitLifecycle(ctx, install)
  let read: AbortController | undefined
  let last = experiments({})
  const update = (settings: ExperimentSettings) => {
    const next = experiments(settings)
    const changed = last.expEnabled !== next.expEnabled || last.expOrbitEnabled !== next.expOrbitEnabled
    last = next
    void orbit.setOrbitEnabled(next.expOrbitEnabled).catch(error => {
      ctx.logger.warn('Together Orbit: cannot update client: %s', error)
    })
    return changed
  }
  const refresh = () => {
    read?.abort()
    const controller = new AbortController()
    read = controller
    void fetch(BRIDGE_SETTINGS_ROUTE, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error(String(response.status))
      const { settings } = await response.json() as { settings: ExperimentSettings }
      if (!controller.signal.aborted && update(settings)) {
        window.dispatchEvent(new CustomEvent(EXPERIMENTS_REFRESHED, { detail: last }))
      }
    }).catch(error => {
      if (!controller.signal.aborted) ctx.logger.debug('Together: settings unavailable: %s', error)
    })
  }
  ctx.on('connection/reset', refresh)
  ctx.effect(() => {
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('dsh-together:experiments') : undefined
    const changed = (event: Event) => {
      if (!(event instanceof CustomEvent) || !event.detail || !editsExperiments(event.detail)) return
      read?.abort()
      if (update(event.detail)) channel?.postMessage('refresh')
    }
    window.addEventListener(HARNESS_SETTINGS_CHANGED, changed)
    if (channel) channel.onmessage = refresh
    else window.addEventListener('focus', refresh)
    refresh()
    return () => {
      window.removeEventListener(HARNESS_SETTINGS_CHANGED, changed)
      window.removeEventListener('focus', refresh)
      channel?.close()
      read?.abort()
    }
  }, 'Together: local experiment settings')
}
