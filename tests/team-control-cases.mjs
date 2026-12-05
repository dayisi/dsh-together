import assert from 'node:assert/strict'
import { createTeamCapability, createTeamController, teamDecision, teamChild, canRestoreTeamFocus } from '../src/client/team-mode-control.ts'

const settle = () => new Promise(resolve => setImmediate(resolve))
export function registerTeamControlCases(test) {
test('both native child classifications and safe focus return decisions', () => {
  assert.equal(teamChild(false, undefined), false)
  assert.equal(teamChild(true, undefined), true)
  assert.equal(teamChild(false, 'subagent'), true)
  assert.equal(teamChild(false, 'user'), false)
  assert.equal(canRestoreTeamFocus('a', 'a', false, true, true, false), true)
  for (const args of [['a', 'b', false, true, true, false], ['a', 'a', true, true, true, false],
    ['a', 'a', false, false, true, false], ['a', 'a', false, true, false, false], ['a', 'a', false, true, true, true]]) {
    assert.equal(canRestoreTeamFocus(...args), false)
  }
})
function fixture(overrides = {}) {
  let context = { sessionId: 'root-a', child: false, mode: { enabled: true }, modelReady: true,
    hasLastUsed: false, locked: false, ...overrides }
  const capability = createTeamCapability()
  const calls = []
  const deferred = []
  let focused = 0, dismissed = 0, menuOpen = true
  const service = (sessionId, enabled) => { calls.push({ sessionId, enabled }); return new Promise((resolve, reject) => deferred.push({ resolve, reject })) }
  const revoke = capability.mount(service)
  const controller = createTeamController({ sessionId: 'root-a', context: () => context, capability,
    dismiss: () => { dismissed++; menuOpen = false }, restoreFocus: () => { focused++ } })
  return { controller, capability, calls, deferred, service, revoke,
    context: () => context, update: next => { context = { ...context, ...next } },
    counts: () => ({ focused, dismissed, menuOpen }) }
}

test('root visibility and independent model/team availability decisions', () => {
  const f = fixture()
  assert.deepEqual(teamDecision(f.context(), f.service, false), { visible: true, disabled: false })
  for (const [key, value] of [['child', true], ['mode', undefined]]) {
    const context = { ...f.context(), [key]: value }
    assert.equal(teamDecision(context, f.service, false).visible, false)
  }
  for (const context of [{ ...f.context(), modelReady: false }, { ...f.context(), locked: true }]) {
    assert.deepEqual(teamDecision(context, f.service, false), { visible: true, disabled: true })
  }
  assert.deepEqual(teamDecision(f.context(), null, false), { visible: true, disabled: true })
  assert.deepEqual(teamDecision(f.context(), f.service, true), { visible: true, disabled: true })
})

test('enable pending guards duplicate calls; projection is never optimistically changed', async () => {
  const f = fixture({ mode: { enabled: false } })
  f.controller.select(true); f.controller.select(true)
  assert.equal(f.controller.getSnapshot().pending, true)
  assert.equal(f.context().mode.enabled, false)
  await settle(); assert.deepEqual(f.calls, [{ sessionId: 'root-a', enabled: true }])
  f.deferred[0].resolve({ ok: true }); await settle()
  assert.equal(f.controller.getSnapshot().pending, false)
  assert.equal(f.context().mode.enabled, false)
})

test('equal direct failures produce new toast sequences; old onDone cannot clear a newer failure', async () => {
  const f = fixture()
  for (let i = 0; i < 2; i++) {
    f.controller.select(true); await settle()
    f.deferred[i].resolve({ ok: false, error: { message: 'same failure' } }); await settle()
    if (i === 0) f.first = f.controller.getSnapshot().toast
  }
  const second = f.controller.getSnapshot().toast
  assert.ok(second.seq > f.first.seq)
  f.controller.clearToast(f.first.seq); assert.equal(f.controller.getSnapshot().toast, second)
  f.controller.clearToast(second.seq); assert.equal(f.controller.getSnapshot().toast, null)
})

test('retry success clears prior failure without changing projection', async () => {
  const f = fixture()
  f.controller.select(true); await settle(); f.deferred[0].reject(new Error('transport')); await settle()
  assert.equal(f.controller.getSnapshot().toast.failure.message, 'transport')
  f.controller.select(true); await settle(); f.deferred[1].resolve({ ok: true }); await settle()
  assert.equal(f.controller.getSnapshot().toast, null)
  assert.equal(f.context().mode.enabled, true)
})

test('disable with lastUsed dismisses menu but confirmation persists; cancel saves nothing and restores focus', async () => {
  const f = fixture({ hasLastUsed: true })
  f.controller.select(false)
  assert.deepEqual(f.counts(), { dismissed: 1, focused: 0, menuOpen: false })
  assert.equal(f.controller.getSnapshot().confirming, true)
  await settle(); assert.equal(f.calls.length, 0)
  f.controller.cancel()
  assert.equal(f.controller.getSnapshot().confirming, false)
  assert.equal(f.counts().focused, 1)
  assert.equal(f.calls.length, 0)
})

test('confirmation submits one false; close and repeated confirm are refused while saving', async () => {
  const f = fixture({ hasLastUsed: true })
  f.controller.select(false); f.controller.confirm(); f.controller.confirm(); f.controller.cancel()
  assert.equal(f.controller.getSnapshot().confirming, true)
  assert.equal(f.controller.getSnapshot().pending, true)
  await settle(); assert.deepEqual(f.calls, [{ sessionId: 'root-a', enabled: false }])
  f.deferred[0].resolve({ ok: true }); await settle()
  assert.equal(f.controller.getSnapshot().confirming, false)
  assert.equal(f.counts().focused, 1)
})

test('dialog failure stays open, supports retry, and never submits twice', async () => {
  const f = fixture({ hasLastUsed: true })
  f.controller.select(false); f.controller.confirm(); await settle()
  f.deferred[0].resolve({ ok: false, error: { message: 'not saved' } }); await settle()
  assert.equal(f.controller.getSnapshot().confirming, true)
  assert.equal(f.controller.getSnapshot().pending, false)
  assert.equal(f.controller.getSnapshot().failure.message, 'not saved')
  f.controller.confirm(); f.controller.confirm(); await settle()
  assert.equal(f.calls.length, 2)
  f.deferred[1].resolve({ ok: true }); await settle()
  assert.equal(f.controller.getSnapshot().confirming, false)
})

test('locked confirmation cannot save but remains cancelable', async () => {
  const f = fixture({ hasLastUsed: true })
  f.controller.select(false); f.update({ locked: true }); f.controller.confirm()
  await settle(); assert.equal(f.calls.length, 0)
  f.controller.cancel(); assert.equal(f.controller.getSnapshot().confirming, false)
})

test('synchronous service throw uses the same retryable failure path', async () => {
  const f = fixture({ hasLastUsed: true })
  f.capability.mount(() => { throw new Error('synchronous transport failure') })
  f.controller.select(false); f.controller.confirm(); await settle()
  assert.equal(f.controller.getSnapshot().pending, false)
  assert.equal(f.controller.getSnapshot().confirming, true)
  assert.equal(f.controller.getSnapshot().failure.message, 'synchronous transport failure')
})

test('disable without lastUsed has no confirmation and preserves saved projection', async () => {
  const f = fixture()
  f.controller.select(false); await settle()
  assert.equal(f.controller.getSnapshot().confirming, false)
  assert.deepEqual(f.calls, [{ sessionId: 'root-a', enabled: false }])
  f.deferred[0].resolve({ ok: true }); await settle()
  assert.equal(f.context().mode.enabled, true)
})

test('session switch blocks old confirmation and drops old request results and focus', async () => {
  const f = fixture({ hasLastUsed: true })
  f.controller.select(false); f.update({ sessionId: 'root-b' }); f.controller.confirm()
  await settle(); assert.equal(f.calls.length, 0)
  const g = fixture({ hasLastUsed: true })
  g.controller.select(false); g.controller.confirm(); await settle()
  g.update({ sessionId: 'root-b' }); g.controller.deactivate()
  g.deferred[0].resolve({ ok: true }); await settle()
  assert.equal(g.counts().focused, 0)
  assert.deepEqual(g.calls, [{ sessionId: 'root-a', enabled: false }])
})

test('unmount drops a request before dispatch', async () => {
  const f = fixture()
  f.controller.select(true); f.controller.deactivate(); await settle()
  assert.equal(f.calls.length, 0)
})

test('service revoke during request exposes retryable failure and ignores stale completion', async () => {
  const f = fixture({ hasLastUsed: true })
  f.controller.select(false); f.controller.confirm(); await settle()
  f.revoke(); f.controller.syncCapability()
  assert.equal(f.controller.getSnapshot().pending, false)
  assert.equal(f.controller.getSnapshot().confirming, true)
  assert.equal(f.controller.getSnapshot().failure.kind, 'unavailable')
  f.deferred[0].resolve({ ok: true }); await settle()
  assert.equal(f.controller.getSnapshot().confirming, true)
  f.capability.mount(f.service); f.controller.syncCapability(); f.controller.confirm(); await settle()
  assert.equal(f.calls.length, 2)
  f.deferred[1].resolve({ ok: true }); await settle()
  assert.equal(f.controller.getSnapshot().confirming, false)
})

test('service appear/revoke subscriptions; stale disposal does not revoke replacement service', () => {
  const capability = createTeamCapability()
  const events = []
  const unsubscribe = capability.subscribe(() => events.push(capability.getSnapshot()))
  const a = async () => ({ ok: true }), b = async () => ({ ok: true })
  assert.equal(capability.getSnapshot(), null)
  const disposeA = capability.mount(a), disposeB = capability.mount(b)
  disposeA(); assert.equal(capability.getSnapshot(), b)
  disposeB(); assert.equal(capability.getSnapshot(), null)
  assert.deepEqual(events, [a, b, null]); unsubscribe()
})

test('locked, unavailable projection/service and both child classifications cannot dispatch', async () => {
  for (const next of [{ locked: true }, { child: true }, { mode: undefined }, { modelReady: false }]) {
    const f = fixture(next); f.controller.select(true); await settle(); assert.equal(f.calls.length, 0)
  }
  const f = fixture(); f.revoke(); f.controller.select(true); await settle(); assert.equal(f.calls.length, 0)
})

test('projection loss/child transition retires confirmation and pending result', async () => {
  const f = fixture({ hasLastUsed: true })
  f.controller.select(false); f.controller.confirm(); await settle()
  f.update({ child: true }); f.controller.syncCapability()
  assert.equal(f.controller.getSnapshot().confirming, false)
  assert.equal(f.controller.getSnapshot().pending, false)
  f.deferred[0].reject(new Error('late')); await settle()
  assert.equal(f.controller.getSnapshot().toast, null)
})

}
