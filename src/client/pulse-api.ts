/** Local Orbit commands and private history pages share authentication, not response state. */
import { DESKTOP_RUNTIME_PATH_HEADER, isDesktopRuntimeEditor } from '../invocations.ts'
import { PULSE_PATH, type PulseCommand, type PulseView, type RecallPage, type RecallRequest, type OutputRequest, type OutputPage, type TaskArchiveRequest, type TaskArchivePage, type RoutingRequest, type RoutingPage } from '../pulse/protocol.ts'
import type { MailBinding } from '../pulse/trigger-schema.ts'
import type { FederatedHarnessKey } from './locales.ts'

type Translate = (key: FederatedHarnessKey) => string

/** @param command View or mutation. @param t Current locale. @returns The refreshed Orbit view. */
export function postPulse(command: PulseCommand, t: Translate): Promise<PulseView>
/** @param command Private history query. @param t Current locale. @param signal Cancels superseded searches. @returns One result page. */
export function postPulse(command: RecallRequest, t: Translate, signal: AbortSignal): Promise<RecallPage>
export function postPulse(command: OutputRequest, t: Translate, signal: AbortSignal): Promise<OutputPage>
export function postPulse(command: TaskArchiveRequest, t: Translate, signal: AbortSignal): Promise<TaskArchivePage>
export function postPulse(command: RoutingRequest, t: Translate, signal: AbortSignal): Promise<RoutingPage>
export function postPulse(command: MailBinding, t: Translate): Promise<{ url?: string }>
export async function postPulse(command: MailBinding | PulseCommand | RecallRequest | OutputRequest | TaskArchiveRequest | RoutingRequest, t: Translate, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(12000)
  const response = await fetch(PULSE_PATH, {
    method: 'POST',
    body: JSON.stringify(command),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: {
      'Content-Type': 'application/json',
      ...(isDesktopRuntimeEditor(location) && { [DESKTOP_RUNTIME_PATH_HEADER]: '1' }),
    },
  })
  if (!response.ok) throw new Error(t(response.status === 403 ? 'pulse.local' : command.op === 'recall' ? 'pulse.history.error' : 'pulse.error'))
  return response.json()
}
