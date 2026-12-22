/** Command advertisements belong to a single ACP connection and native session. */
import { nativeCommands, type NativeCommand } from '../session-commands.ts'
import { acpObject } from './acp-connection.ts'

/** Buffer early session/new notifications and wait only for the requested session. */
export class AcpCommands {
  private readonly catalogs = new Map<string, readonly NativeCommand[]>()
  private waiter?: { id: string; ready(): void }

  /** @returns The new directory for the matching session, including an explicit revocation. */
  accept(params: unknown, session?: string): readonly NativeCommand[] | undefined {
    const frame = acpObject(params)
    const id = frame?.sessionId
    const update = acpObject(frame?.update)
    if (typeof id !== 'string' || update?.sessionUpdate !== 'available_commands_update') return
    // Before session/new replies the connection does not yet know its session ID.
    if (session !== undefined ? id !== session : this.catalogs.size >= 8 && !this.catalogs.has(id)) return
    const rows = nativeCommands(update.availableCommands)
    this.catalogs.set(id, rows)
    if (this.waiter?.id === id) this.waiter.ready()
    return rows
  }

  /** @returns The last notification, distinct from a session that never advertised commands. */
  get(id: string) { return this.catalogs.get(id) }

  /** @returns The matching update, whether sent before or after the session response. */
  async wait(id: string, signal: AbortSignal, timeoutMs: number) {
    signal.throwIfAborted()
    if (!this.catalogs.has(id)) await new Promise<void>(resolve => {
      const ready = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', ready)
        delete this.waiter
        resolve()
      }
      const timer = setTimeout(ready, timeoutMs)
      this.waiter = { id, ready }
      signal.addEventListener('abort', ready, { once: true })
    })
    signal.throwIfAborted()
    return this.get(id)
  }
}
