/** Asynchronous access to the local review index. No review text lives in the index. */
import { Worker } from 'node:worker_threads'
import type { AutoApproveReview } from './auto-approve.ts'

type Records = readonly AutoApproveReview[]
type Result = Records | undefined
type Reply = { id: number; records: Records } | { id: number; error: string }

/** One lazy reader per reviewer. Concurrent callers share the first index build. */
export class ApprovalHistory {
  private worker: Worker | undefined
  private closed = false
  private sequence = 0
  private readonly pending = new Map<number, (rows: Result) => void>()

  /** @param path - Original JSONL file. @param warn - Host diagnostic sink. */
  constructor(private readonly path: string, private readonly warn: (error: string) => void) {}

  private start(): Worker {
    const worker = new Worker(new URL('./auto-approve-audit-worker.mjs', import.meta.url), {
      workerData: { path: this.path }, execArgv: [],
    })
    worker.on('message', (reply: Reply) => {
      const resolve = this.pending.get(reply.id)
      this.pending.delete(reply.id)
      if (!this.pending.size) worker.unref()
      resolve?.('records' in reply ? reply.records : undefined)
      if ('error' in reply) this.warn(reply.error)
    })
    worker.on('error', error => this.warn(String(error)))
    worker.on('exit', () => {
      this.worker = undefined
      this.finishPending()
    })
    worker.unref()
    return worker
  }

  /** @param kind - Exact lookup key. @param key - Requested value. @param limit - Maximum rows.
   * @returns Historical matches, or undefined on failure so the next request can retry.
   */
  async read(kind: 'session' | 'call' | 'action', key: string, limit: number): Promise<Result> {
    if (this.closed) return undefined
    const id = ++this.sequence
    try {
      const worker = this.worker ??= this.start()
      return await new Promise<Result>(resolve => {
        worker.ref()
        this.pending.set(id, resolve)
        worker.postMessage({ id, kind, key, limit })
      })
    } catch (error) {
      this.pending.delete(id)
      if (!this.pending.size) this.worker?.unref()
      this.warn(String(error))
      return undefined
    }
  }

  private finishPending(): void {
    for (const resolve of this.pending.values()) resolve(undefined)
    this.pending.clear()
  }

  /** Stop accepting lookups and wait for the reader to release its files. */
  async dispose(): Promise<void> {
    this.closed = true
    this.finishPending()
    await this.worker?.terminate()
  }
}
