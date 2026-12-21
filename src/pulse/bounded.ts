/** @param work Pending adapter operation. @param signal Deadline or cancellation. @returns The result without waiting for an unresponsive adapter on abort. */
export async function bounded<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  const { promise, reject } = Promise.withResolvers<never>()
  const abort = () => reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try { return await Promise.race([work, promise]) }
  finally { signal.removeEventListener('abort', abort) }
}
