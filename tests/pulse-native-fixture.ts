/** Translate scripted test actions into native tool calls. No provider or network involved. */
import type { RouterPort, RouterSessionRequest } from '../src/pulse/engine.ts'

const names: Record<string, string> = { start: 'start_thread', send: 'send_thread', stop: 'stop_thread', steer: 'steer_thread' }

/** @param respond Test scenario for the initial inbox and subsequent tool results. */
export function scriptedSession(respond: (input: string, request: RouterSessionRequest) => Promise<string> | string): RouterPort['runSession'] {
  return async request => {
    const input = JSON.parse(request.input)
    if (!request.tools.length) return respond(request.input, request)
    const results: object[] = []
    for (let round = 0; round < 20; round++) {
      const raw = await respond(JSON.stringify({ ...input, results }), request)
      const plan = JSON.parse(raw)
      let text = ''
      for (const { op, ...args } of plan.actions ?? [plan]) {
        if (op === 'reply') { text = args.text; continue }
        const response = await request.execute(names[op] ?? op, args)
        if (response.isError && plan.done !== false) throw new Error(JSON.stringify(response.result))
        results.push(response.result)
      }
      if (plan.done !== false) return text
    }
    throw new Error('Test scenario did not terminate')
  }
}
