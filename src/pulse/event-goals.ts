/** Event identity is stable across retries. Only a committed routing decision creates a goal. */
import { randomUUID } from 'node:crypto'
import { maxGoalText, type Ledger, type PulseEntry, type PulseTask } from './protocol.ts'
import { taskById, transition } from './tasks.ts'

/** @param state Transaction draft. @param events Inputs to one goal. @param title Router's short title. @param scope Exact subgoal for an independent split. @returns The new task. */
export function createGoal(state: Ledger, events: PulseEntry[], title?: string, scope?: string): PulseTask {
  const first = events[0]!
  const goal: PulseTask = { id: randomUUID(), inputs: [], project: first.project, title, scope,
    triggerId: first.triggerId, triggerName: first.triggerName, status: 'analyzing', updated: Date.now(), links: [] }
  ;(state.tasks ??= []).push(goal)
  appendInputs(state, goal, events)
  return goal
}

/** @param state Transaction draft. @param goal New or explicitly continued work. @param events Claimed inputs only. */
export function appendInputs(state: Ledger, goal: PulseTask, events: PulseEntry[]) {
  const inputs = goal.inputs ??= [goal.id]
  for (const event of events) {
    const row = state.entries.find(e => e.id === event.id)
    if (!row || (goal.project && row.project && goal.project !== row.project)) throw new Error('Input workspace changed')
    if (!inputs.includes(row.id)) inputs.push(row.id)
    if (inputs.length > 64) throw new Error('Start a new goal after 64 inputs')
    if (!(row.taskIds ??= []).includes(goal.id)) row.taskIds.push(goal.id)
  }
  const ids = new Set(inputs)
  const length = state.entries.reduce((n, row) => n + (ids.has(row.id) ? row.text.length + 2 : 0), goal.scope ? goal.scope.length + 3 : 0)
  if (length > maxGoalText) throw new Error('Start a separate goal: combined instructions exceed the review limit')
}

/** @param state Draft. @param event Inbox event, including a released prerequisite. @returns Only an explicitly resumed goal or a legacy one-to-one task. */
export function resumedGoal(state: Ledger, event: PulseEntry) {
  return taskById(state, event.resume ?? (event.evaluation && event.taskIds?.[0] || event.id))
}

/** @param state Draft. @param goal Existing work. @param thread Exact worker receiving a correction. @param events New instructions. */
export function continueGoal(state: Ledger, goal: PulseTask | undefined, thread: string, events: PulseEntry[]) {
  const link = goal?.links.find(l => l.thread === thread && !l.verifier && !l.replaced)
  if (!goal || !link || !['running', 'queued', 'review'].includes(goal.status) || link.state === 'asking' || goal.links.some(l => l.verifier) || goal.triggerId !== events[0]?.triggerId && Boolean(goal.triggerId)
    || events.some(e => e.resume || (e.task && e.task !== goal.id))) throw new Error('Choose active work on the same thread')
  appendInputs(state, goal, events)
  // A return from the old run cannot settle input it has not taken yet.
  link.state = 'queued'
  delete link.result
  delete link.failed
  delete link.replaceable
  transition(goal, goal.links.some(l => l.state === 'running') ? 'running' : 'queued')
  return goal
}
