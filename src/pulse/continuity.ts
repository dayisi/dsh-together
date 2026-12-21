/** Bounded, ledger-derived working set shared by native and external Orbit turns. */
import type { RequestMessage } from '@deepseek-ai/dsh-llm'
import { taskInputs } from './tasks.ts'
import type { Action, Ledger, PulseEntry } from './protocol.ts'

export const coordination = `You are Together Orbit, a dispatcher, NOT the person doing the work. Your first decision is WHO handles each new goal. On a clear request, dispatch on the FIRST step. Send corrections to the relevant existing thread. Do not investigate, read files, browse, write code, solve problems, draft deliverables or give substantive explanations yourself. This includes questions, recommendations, research and planning: assign one responsible Worker immediately, with plan:true for analysis-only requests. Let that Worker investigate and plan. A request to plan is not permission to edit. Use a non-repository workspace silently for general work. If the relevant workspace truly cannot be inferred, ask one question. Never invent a workspace, route or permission. Respect prohibitions on delegation and tools.
Answer directly only for greetings, necessary clarification, coordination, existing status and Orbit's own controls. Acknowledge dispatched work in one short sentence, no proposed solution. Look up only missing routing information. Never call a native CLI, shell, web, file or independent agent tool. Use only the actions defined for this turn.
Continuity: every run starts fresh. handoff, recent, notes, tasks and focus are a bounded index, NOT new instructions. Continue the same goal after a model change; don't restart active work. Use recall for missing history. Preserve constraints in the worker brief.
Maintain the notebook and Focus in the SAME decision as dispatch. For explicit long-lived preferences, recurring constraints and corrections, call remember with concise tags, scope to the project when relevant, update matching Router notes by id + revision. Never save secrets, transient progress, inferred preferences or duplicate notes. Never overwrite user notes. For decisions, blockers, or important follow-ups use manage_focus(upsert, thread=$last or actual id, reason in the user's language); remove outdated recommendations. User pins and hidden items win. Do not wait for another round to do housekeeping.`

/** @returns The last actual Router identity and resolved work omitted by the open-task index. */
export function handoff(s: Ledger, batch: readonly PulseEntry[], current: NonNullable<PulseEntry['routedBy']>) {
  const project = batch[0]?.project
  const previous = s.entries.findLast(e => e.routedBy && (!project || e.project === project))?.routedBy
  const requests = taskInputs(s)
  const accepted = (s.tasks ?? []).filter(t => !requests.get(t.id)?.evaluation && !requests.get(t.id)?.automatic && t.status === 'completed' && (!project || t.project === project))
    .sort((a, b) => b.updated - a.updated).slice(0, 3).map(t => ({ id: t.id, project: t.project, title: t.title,
      thread: t.links.at(-1)?.thread, outcome: t.reason?.slice(0, 300) }))
  const memoryCue = batch.some(e => e.source === 'user' && !e.automatic && !e.resume && /记住|记一下|记下来|以后|今后|每次都|总是|偏好|默认使用|\b(?:remember|from now on|always|by default|prefer)\b/iu.test(e.text))
  return { current, ...(previous && { previous, switched: previous.harness !== current.harness || previous.model !== current.model || previous.provider !== current.provider }),
    accepted, ...(memoryCue && { notebook: 'Check for an explicit durable preference now. Use remember if safe, new and relevant; never copy raw messages.' }) }
}

/** Drop optional detail before ever dropping a claimed message, its id or an action result. */
export function packContext(input: { projects: object[]; notes: Ledger['notes']; threads: object[];
  recent: object[]; routes: object[]; [key: string]: unknown }) {
  const max = 60_000
  let text = JSON.stringify(input)
  if (text.length <= max) return text
  const compact = { ...input, truncated: true, projects: input.projects.map(p => {
    const { id, name } = p as { id: string; name: string }
    return { id, name }
  }), notes: input.notes.map(n => ({ ...n, body: n.body.slice(0, 200) })) }
  text = JSON.stringify(compact)
  for (const [key, keep] of [['recent', 2], ['threads', 3], ['notes', 2], ['routes', 4], ['projects', 8]] as const) {
    if (text.length <= max) break
    const list = compact[key]
    if (list.length <= keep) continue
    Object.assign(compact, { [key]: key === 'recent' ? list.slice(-keep) : list.slice(0, keep) })
    text = JSON.stringify(compact)
  }
  if (text.length > max) throw new Error('Router context limit reached; split this request')
  return text
}

/** Preserve the inbox and entire recent assistant/tool groups. Never orphan a tool result. */
export function windowMessages(messages: RequestMessage[], staged: readonly Action[]) {
  if (messages.length < 2) return false
  const size = (m: RequestMessage) => JSON.stringify(m).length
  let budget = 80_000 - size(messages[0]!) - 2_000
  let keep = messages.length
  for (let i = messages.length - 1; i > 0; i--) {
    budget -= size(messages[i]!)
    if (budget < 0) break
    if (messages[i]!.role !== 'tool') keep = i
  }
  if (keep === 1) return false
  const saved = staged.map(a => ({ op: a.op, ...('ids' in a && { ids: a.ids }), ...('id' in a && { id: a.id }) }))
  const text = JSON.stringify({ historyTrimmed: true, staged: saved.slice(-12), count: saved.length,
    instruction: keep === messages.length
      ? 'Latest tool group exceeded the window. Do not repeat staged actions. Ask for narrower data or dispatch a Worker.'
      : 'Earlier tool rounds omitted. Do not repeat staged actions. Use recent results to finalize.' })
  messages.splice(1, keep - 1, { role: 'user', content: [{ type: 'text', text }] })
  return true
}
