/** Bounded live preview and an on-demand reader for one Worker invocation. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconChevronDownOutlineRegular, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives'
import type { OutputPage, PulseLiveThread } from '../pulse/protocol.ts'
import type { FederatedHarnessKey } from './locales.ts'
import { postPulse } from './pulse-api.ts'
import css from './PulsePanel.module.css'

/** Freeze a paused reader before the server rotates the live window. Earlier pages never enter SSE. */
export function PulseOutput({ run, live, labels, t }: {
  run?: string | undefined
  live?: PulseLiveThread | undefined
  labels: React.ComponentProps<typeof MarkdownText>['labels']
  t: (key: FederatedHarnessKey) => string
}) {
  const list = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController>()
  const anchor = useRef<number>()
  const [expanded, expand] = useState(!live)
  const [paused, pause] = useState<OutputPage>()
  const [overflow, setOverflow] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const text = paused?.text ?? live?.text ?? ''
  const offset = paused?.offset ?? live?.offset ?? 0
  const following = !paused && Boolean(live)

  const load = useCallback(async (current?: OutputPage) => {
    if (!run || pending.current) return
    const controller = pending.current = new AbortController()
    setLoading(true)
    setFailed(false)
    if (current) pause(current)
    try {
      const page = await postPulse({ op: 'output_page', run, ...(current && { before: current.offset }) }, t, controller.signal)
      if (controller.signal.aborted) return
      const el = list.current
      if (current && el) {
        // Prepending preserves the line being read. From the bottom, show the join instead of snapping back to live.
        const distance = el.scrollHeight - el.scrollTop
        anchor.current = distance <= el.clientHeight + 2 ? el.scrollHeight + el.clientHeight * 0.6 : distance
      } else anchor.current = 0
      pause({ offset: page.offset, text: page.text + (current?.text ?? '') })
    } catch (error) {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (pending.current === controller) { pending.current = undefined; setLoading(false) }
    }
  }, [run, t])

  useEffect(() => {
    if (!live) void load()
    return () => { pending.current?.abort(); pending.current = undefined }
  }, [load, Boolean(live)])

  const align = useCallback(() => {
    const el = list.current
    if (!el || !el.clientHeight) return
    if (anchor.current !== undefined && el.scrollHeight) {
      el.scrollTop = el.scrollHeight - anchor.current
      anchor.current = undefined
    } else if (following) el.scrollTop = el.scrollHeight
    setOverflow(el.scrollHeight - el.clientHeight > 2)
  }, [following])
  useLayoutEffect(align, [align, expanded, text, offset])
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(align)
    observer.observe(list.current!)
    observer.observe(content.current!)
    return () => observer.disconnect()
  }, [align])

  const latest = () => {
    pending.current?.abort()
    pending.current = undefined
    anchor.current = undefined
    setFailed(false)
    setLoading(false)
    pause(undefined)
  }
  const hasMore = offset > 0 && Boolean(run)
  return <div className={css.output} data-expanded={expanded || undefined} data-live={Boolean(live) || undefined}>
    {(overflow || expanded || hasMore || paused) && <div className={css.outputControls}>
      {live && <button type="button" className={css.outputCtrlBtn} aria-expanded={expanded} onClick={() => expand(!expanded)}>
        <IconChevronDownOutlineRegular size={12} className={css.processChevron} data-open={expanded || undefined} />
        <span>{t(expanded ? 'pulse.progress.less' : 'pulse.progress.more')}</span>
      </button>}
      {expanded && (hasMore || failed || loading) && <button type="button" className={css.outputCtrlBtn} disabled={loading}
        onClick={() => void load(text ? { text, offset } : undefined)}>
        {t(loading ? 'pulse.progress.loading' : failed ? 'pulse.progress.retry' : 'pulse.progress.earlier')}
      </button>}
      {live && paused && <button type="button" className={`${css.outputCtrlBtn} ${css.outputLatest}`} onClick={latest}>{t('pulse.progress.latest')}</button>}
    </div>}
    <div ref={list} className={css.liveWorkerStream} tabIndex={0} role="region" aria-label={t('pulse.liveStream')}
      data-fade={following && overflow && !expanded || undefined}
      onScroll={event => {
        if (!live) return
        const el = event.currentTarget
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 2
        if (!atBottom && !paused) pause({ offset, text })
        if (atBottom && paused && !loading) latest()
      }}>
      <div ref={content} className={css.liveWorkerStreamInner}>
        {text && <MarkdownText text={text} streaming={Boolean(live)} labels={labels} />}
      </div>
    </div>
  </div>
}
