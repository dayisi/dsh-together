/** Persist only safe, actionable receipts in the language of the submitted Orbit request. */
import { isPulseTimeout } from './protocol.ts'

export const evaluationReplies = {
  zh: {
    success: '已评估 {n} 个模型组合，并更新已启用职责的自动排序和思考强度。手动设置未改动，可在「路由」查看。',
    interrupted: '评估已中断。原有设置未变。',
    batch: '第 {i}/{n} 批：',
    kept: '原有设置未变。',
    unavailable: '没有可用于评估的 Router 模型。请在路由设置中选择可用模型。',
    single: '没有需要比较的模型组合或思考档位。',
    changed: '评估期间模型清单或路由设置已变更，本次结果未应用。',
    deadline: '本批评估超过 {s} 秒，已停止。',
    timeout: '模型服务在返回完整评分前超时。',
    limited: '模型服务限制了请求频率，请稍后再评估。',
    denied: '模型服务拒绝了访问，请检查 Router 的登录状态或权限。',
    provider: '模型服务未能完成评估请求。',
    aborted: '模型服务取消了本次评估请求。',
    stream: '模型连接提前结束，未收到完整响应。',
    truncated: '模型达到输出上限，评分不完整。可降低 Router 的思考强度后再评估。',
    reasoning: '模型只返回了思考过程，没有给出评分。可降低 Router 的思考强度后再评估。',
    empty: '模型返回了空响应，没有可用评分。',
    format: '模型返回的评分格式无法读取。',
    coverage: '模型没有为每个组合和职责提供完整、有效的评分。',
    storage: '评估记录或评分无法保存到本机，请检查磁盘空间和写入权限。',
    preparation: '未能读取本次评估所需的模型清单。',
  },
  en: {
    success: 'Evaluated {n} model combinations and updated automatic priorities and reasoning effort for enabled duties. Manual overrides are unchanged. See Routing for details.',
    interrupted: 'Evaluation was interrupted. Previous settings were kept.',
    batch: 'Batch {i}/{n}: ',
    kept: 'Previous settings were kept.',
    unavailable: 'No Router model is available. Select an available model in Routing.',
    single: 'There are no model combinations or reasoning levels to compare.',
    changed: 'The model list or routing settings changed during evaluation. No results were applied.',
    deadline: 'Evaluation stopped after the batch exceeded {s} seconds.',
    timeout: 'The model service timed out before returning all scores.',
    limited: 'The model service is rate-limiting requests. Try again later.',
    denied: 'The model service denied access. Check the Router sign-in or permissions.',
    provider: 'The model service could not complete the evaluation request.',
    aborted: 'The model service canceled the evaluation request.',
    stream: 'The connection closed before the model finished responding.',
    truncated: 'The model hit its output limit. Try a lower Router reasoning effort.',
    reasoning: 'The model returned reasoning but no scores. Try a lower Router reasoning effort.',
    empty: 'The model returned an empty response with no scores.',
    format: 'The model returned an unreadable scoring format.',
    coverage: 'The model did not return valid scores for every combination and duty.',
    storage: 'Could not save the evaluation log or scores locally. Check disk space and write access.',
    preparation: 'Could not load the model list for this evaluation.',
  },
}

type FailureKind = Exclude<keyof typeof evaluationReplies.zh, 'success' | 'batch' | 'kept' | 'interrupted'>
export interface EvaluationProgress { batch: number; batches: number }

/** Never include adapter messages, reasoning or raw model output in a failure receipt. */
export class EvaluationError extends Error {
  constructor(readonly kind: FailureKind, readonly status?: number) { super(kind) }
}

/** @param error Adapter or cancellation error. @param fallback Operation that was running.
 * @returns A known category and, only when supplied by the transport, an HTTP status. */
export function evaluationError(error: unknown, fallback: FailureKind = 'provider'): EvaluationError {
  if (error instanceof EvaluationError) return error
  if (error instanceof Error && error.message === 'No available model configured for Orbit Router') return new EvaluationError('unavailable')
  if (isPulseTimeout(error)) return new EvaluationError('timeout')
  if (error instanceof Error && error.name === 'AbortError') return new EvaluationError('aborted')
  return new EvaluationError(fallback)
}

/** @param failure Provider's structured failure. @param aborted Whether the stream ended by cancellation.
 * @returns A safe summary without any provider text. */
export function streamError(failure: { code: string; status?: number }, aborted: boolean) {
  const status = failure.status && Number.isInteger(failure.status) && failure.status >= 400 && failure.status <= 599 ? failure.status : undefined
  const kind = status === 429 ? 'limited' : status === 401 || status === 403 ? 'denied'
    : status === 408 || status === 504 || isPulseTimeout(failure.code) ? 'timeout' : aborted ? 'aborted' : 'provider'
  return new EvaluationError(kind, status)
}

/** @param locale Language of the request. @param error Classified failure. @param timeoutMs Local deadline.
 * @param progress Last requested batch. @returns A bounded, user-facing explanation. */
export function evaluationFailure(locale: keyof typeof evaluationReplies, error: EvaluationError, timeoutMs: number, progress?: EvaluationProgress) {
  const copy = evaluationReplies[locale]
  const prefix = progress && progress.batches > 1 ? copy.batch.replace('{i}', String(progress.batch)).replace('{n}', String(progress.batches)) : ''
  const detail = copy[error.kind].replace('{s}', String(Math.ceil(timeoutMs / 1000)))
  return [prefix + detail, ...(error.status ? [`(HTTP ${error.status})`] : []), copy.kept].join(' ')
}
