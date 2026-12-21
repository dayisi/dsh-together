// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { HARNESS_SETTINGS_CHANGED } from '../src/client/settingsState.ts'
import { watchOrbit } from '../src/client/watchOrbit.ts'

const contexts: Context[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  vi.unstubAllGlobals()
})

it('rejects a stale initial read and releases the sidebar, panel and sync listener on unload', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  const pending = Promise.withResolvers<Response>()
  const fetchSettings = vi.fn(() => pending.promise)
  vi.stubGlobal('fetch', fetchSettings)
  const close = vi.fn(), postMessage = vi.fn()
  vi.stubGlobal('BroadcastChannel', class { close = close; postMessage = postMessage })
  const cleanup = vi.fn()
  const mount = vi.fn((child: Context) => { child.effect(() => cleanup, 'sidebar and panel') })
  const save = (data: object) => window.dispatchEvent(new CustomEvent(HARNESS_SETTINGS_CHANGED, { detail: data }))
  watchOrbit(ctx, mount)
  expect(mount).not.toHaveBeenCalled()
  save({ expEnabled: true, expOrbitEnabled: true })
  await vi.waitFor(() => expect(mount).toHaveBeenCalledOnce())
  pending.resolve(Response.json({ settings: { expEnabled: false, expOrbitEnabled: false } }))
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(cleanup).not.toHaveBeenCalled()
  save({ dshRemoteMode: 'mcp' })
  save({ expEnabled: true, expOrbitEnabled: true })
  expect(postMessage).toHaveBeenCalledOnce()
  save({ expEnabled: false, expOrbitEnabled: true })
  await vi.waitFor(() => expect(cleanup).toHaveBeenCalledOnce())
  await ctx.fiber.dispose()
  expect(close).toHaveBeenCalledOnce()
  save({ expEnabled: true, expOrbitEnabled: true })
  expect(postMessage).toHaveBeenCalledTimes(2)
  expect(mount).toHaveBeenCalledOnce()
})
