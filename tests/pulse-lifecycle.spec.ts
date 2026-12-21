import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { experiments } from '../src/experiments.ts'
import { PulseExtensions } from '../src/pulse/extensions.ts'
import { orbitLifecycle } from '../src/pulse/lifecycle.ts'

describe('Orbit opt-in', () => {
  const roots: Context[] = []
  const root = () => { const ctx = new Context(); roots.push(ctx); return ctx }
  afterEach(async () => { for (const ctx of roots.splice(0)) await ctx.fiber.dispose() })

  it('does not promote a legacy profile, malformed value or orphaned child flag', () => {
    for (const value of [{}, { expEnabled: 'true' }, { expOrbitEnabled: true }, { expEnabled: false, expOrbitEnabled: true }]) {
      expect(experiments(value)).toEqual({ expEnabled: false, expOrbitEnabled: false })
    }
    expect(experiments({ expEnabled: true, expOrbitEnabled: 1 }).expOrbitEnabled).toBe(false)
  })

  it('owns one service per enabled period and drains old workers before reopening', async () => {
    const ctx = root()
    const stopped = Promise.withResolvers<void>()
    const dispose = vi.fn(() => stopped.promise)
    const open = vi.fn((scope: Context) => {
      const engine = { id: open.mock.calls.length }
      scope.provide('togetherPulse', engine)
      scope.effect(() => dispose, 'Orbit test worker')
      return engine
    })
    const orbit = orbitLifecycle(ctx, open)
    expect(open).not.toHaveBeenCalled()
    expect(orbit.pulse()).toBeUndefined()
    await Promise.all([orbit.setOrbitEnabled(true), orbit.setOrbitEnabled(true)])
    expect(open).toHaveBeenCalledOnce()
    const first = orbit.pulse()
    expect(ctx.get('togetherPulse')).toEqual(first)
    const close = orbit.setOrbitEnabled(false)
    const reopen = orbit.setOrbitEnabled(true)
    expect(orbit.pulse()).toBeUndefined()
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
    expect(open).toHaveBeenCalledOnce()
    stopped.resolve()
    await Promise.all([close, reopen])
    expect(orbit.pulse()).not.toBe(first)
    expect(open).toHaveBeenCalledTimes(2)
    await orbit.setOrbitEnabled(false)
    expect(ctx.get('togetherPulse')).toBeUndefined()
    expect(dispose).toHaveBeenCalledTimes(2)
  })

  it('cancels a queued activation and releases the running child on parent shutdown', async () => {
    const ctx = root()
    const cleanup = vi.fn()
    const open = vi.fn((scope: Context) => { scope.effect(() => cleanup, 'Orbit test'); return true })
    const orbit = orbitLifecycle(ctx, open)
    await Promise.all([orbit.setOrbitEnabled(true), orbit.setOrbitEnabled(false)])
    expect(open).not.toHaveBeenCalled()
    await orbit.setOrbitEnabled(true)
    await ctx.fiber.dispose()
    expect(orbit.pulse()).toBeUndefined()
    expect(cleanup).toHaveBeenCalledOnce()
    await expect(orbit.setOrbitEnabled(true)).rejects.toThrow('shutting down')
  })

  it('stops external trigger subscriptions even when their owner outlives Orbit', async () => {
    const ctx = root()
    const release = vi.fn()
    const orbit = orbitLifecycle(ctx, scope => new PulseExtensions().scopedRegistry(scope))
    await orbit.setOrbitEnabled(true)
    const registry = orbit.pulse()!
    const trigger = { id: 'watch', description: 'watch', subscribe: () => release }
    const off = registry.registerTrigger(trigger)
    await orbit.setOrbitEnabled(false)
    expect(release).toHaveBeenCalledOnce()
    off()
    expect(release).toHaveBeenCalledOnce()
    expect(() => registry.registerTrigger(trigger)).toThrow()
  })

  it('removes a partially installed child when startup fails and allows retry', async () => {
    const ctx = root()
    let fail = true
    const orbit = orbitLifecycle(ctx, scope => {
      scope.provide('togetherPulse', {})
      if (fail) throw new Error('storage unavailable')
      return true
    })
    await expect(orbit.setOrbitEnabled(true)).rejects.toThrow()
    expect(orbit.pulse()).toBeUndefined()
    expect(ctx.get('togetherPulse')).toBeUndefined()
    fail = false
    await orbit.setOrbitEnabled(true)
    expect(orbit.pulse()).toBe(true)
  })
})
