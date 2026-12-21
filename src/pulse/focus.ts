/** Orbit Focus: UI preferences and model recommendations have separate owners. */
import type { Action, Ledger, PulseCommand, PulseEntry, PulseFocusBoard } from './protocol.ts'

function board(state: Ledger): PulseFocusBoard {
  return state.focus ??= { pins: [], hidden: [], suggestions: [] }
}

/** @param state Draft ledger. @param command Authenticated manual change, never a Router action. */
export function changeFocus(state: Ledger, command: Extract<PulseCommand, { op: 'focus' }>) {
  const { thread, action } = command
  if (!state.threads.some(t => t.id === thread)) throw new Error('Unknown thread')
  const b = board(state)
  if (action !== 'restore') b.pins = b.pins.filter(id => id !== thread)
  if (action !== 'unpin') b.hidden = b.hidden.filter(id => id !== thread)
  if (action === 'pin') b.pins.unshift(thread)
  if (action === 'hide') b.hidden.push(thread)
  if (action === 'pin' || action === 'hide') b.suggestions = b.suggestions.filter(item => item.thread !== thread)
}

/** @param state Draft ledger. @param a Model recommendation. @param batch Current inbox. @param now Commit time in ms. */
export function manageFocus(state: Ledger, a: Extract<Action, { op: 'manage_focus' }>, batch: PulseEntry[], now: number) {
  const thread = state.threads.find(t => t.id === a.thread)
  if (!thread || !batch.length || batch.some(e => (e.project && e.project !== thread.project) || (e.source !== 'user'
    && (!['worker', 'worker_ask'].includes(e.source) || e.thread !== thread.id)))) throw new Error('Focus is outside this request')
  const b = board(state)
  if (b.pins.includes(thread.id) || b.hidden.includes(thread.id)) throw new Error('User controls focus for this thread')
  b.suggestions = b.suggestions.filter(item => item.thread !== thread.id && item.expiresAt > now)
  if (a.action === 'remove') return
  if (!a.reason) throw new Error('Provide a short reason for this recommendation')
  const entry = a.entry?.replace(/^p:/u, '')
  if (a.entry && !state.entries.some(e => e.id === entry
    && (e.source === 'user' || e.source === 'router' || (e.source === 'worker' && e.state === 'notice'))
    && (e.thread === thread.id || e.targets?.includes(thread.id)))) throw new Error('Unknown focus message in this thread')
  if (b.suggestions.length >= 12) throw new Error('Focus is full; remove a recommendation first')
  b.suggestions.unshift({ thread: thread.id, reason: a.reason, priority: a.priority ?? 'normal',
    expiresAt: now + (a.minutes ?? 1440) * 60_000, updated: now, ...(entry && { entry }) })
}

/** @param state Current ledger. @param project Optional hard scope. @returns A bounded working set, without archived text. */
export function focusSummary(state: Ledger, project?: string) {
  const b = state.focus
  if (!b) return undefined
  const ids = new Set(state.threads.filter(t => !project || t.project === project).map(t => t.id))
  return { pinned: b.pins.filter(id => ids.has(id)).slice(0, 8), hidden: b.hidden.filter(id => ids.has(id)).slice(-8),
    suggestions: b.suggestions.filter(s => ids.has(s.thread) && s.expiresAt > Date.now()).slice(0, 8) }
}
