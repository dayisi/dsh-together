/**
 * Lightweight Cordis `genuiSidechat` bridge that lets `plugins/dsh-intelligent-ui`
 * render `dsh-ui`, `openui`, `svg`, and `genui-html` blocks directly inside Orbit messages.
 */
import { memo, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'

export const PULSE_GENUI_SOURCE = 'dsh-together/pulse'

export interface PulseSidechatSurface {
  readonly root: HTMLElement
  readonly source: string
  readonly threadId: string
  readonly eventSeq: number
  readonly contentBlockIndex: number
  readonly text: string
  readonly cwd?: string
  readonly openFile?: (path: string, line?: number) => void
  readonly fillDraft?: (text: string) => Promise<void>
  readonly submitPrompt?: (text: string) => Promise<void>
  readonly sendPrompt: (text: string) => Promise<void>
}

export interface PulseSidechatAdapter {
  readonly id: string
  readonly recordTypes?: readonly string[]
  readonly mount: (surface: PulseSidechatSurface) => (() => void)
}

export interface PulseGenuiService {
  registerSidechatSurfaceAdapter(adapter: PulseSidechatAdapter): () => void
}

export interface PulseGenuiBridge {
  readonly service: PulseGenuiService
  getAdapters(): readonly PulseSidechatAdapter[]
  subscribe(listener: () => void): () => void
}

export function createPulseGenuiBridge(): PulseGenuiBridge {
  const adapters = new Map<string, PulseSidechatAdapter>()
  let snapshot: readonly PulseSidechatAdapter[] = []
  const listeners = new Set<() => void>()

  const notify = () => {
    snapshot = [...adapters.values()]
    for (const listener of [...listeners]) {
      try { listener() } catch { /* ignore subscriber error */ }
    }
  }

  return {
    service: {
      registerSidechatSurfaceAdapter(adapter) {
        adapters.set(adapter.id, adapter)
        notify()
        return () => {
          if (adapters.get(adapter.id) === adapter) {
            adapters.delete(adapter.id)
            notify()
          }
        }
      },
    },
    getAdapters: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/**
 * Promote untagged markdown fences whose entire body is a complete `<svg>…</svg>`
 * document to ```svg so `dsh-intelligent-ui` renders them without touching the body.
 */
export function normalizeFenceTextForGenui(markdown: string): string {
  if (!markdown.includes('```')) return markdown
  return markdown.replace(
    /(^|\r?\n)([ \t]*```)[ \t]*(\r?\n)([ \t]*<svg[\s>][\s\S]*?<\/svg>[ \t]*\r?\n[ \t]*```)/giu,
    '$1$2svg$3$4',
  )
}

function stableSeq(id: string): number {
  let hash = 2166136261
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % 1_000_000_000
}

interface SurfaceProps {
  bridge?: PulseGenuiBridge | undefined
  threadId: string
  entryId: string
  text: string
  cwd?: string | undefined
  fillDraft?: ((text: string) => Promise<void>) | undefined
  sendPrompt: (text: string) => Promise<void>
  className?: string | undefined
  children: ReactNode
}

const EMPTY_ADAPTERS: readonly PulseSidechatAdapter[] = []
const NOOP_SUBSCRIBE = () => () => {}

/**
 * Wraps a settled assistant/worker Markdown container and mounts any registered
 * `genuiSidechat` adapters (such as `dsh-intelligent-ui`) when code fences are present.
 */
export const PulseGenuiSurface = memo(function PulseGenuiSurface({
  bridge,
  threadId,
  entryId,
  text,
  cwd,
  fillDraft,
  sendPrompt,
  className,
  children,
}: SurfaceProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const adapters = useSyncExternalStore(
    bridge ? bridge.subscribe : NOOP_SUBSCRIBE,
    bridge ? bridge.getAdapters : () => EMPTY_ADAPTERS,
    () => EMPTY_ADAPTERS,
  )
  const hasFence = text.includes('```')
  const normalizedText = useMemo(
    () => (hasFence ? normalizeFenceTextForGenui(text) : text),
    [hasFence, text],
  )
  const eventSeq = useMemo(() => stableSeq(entryId), [entryId])

  // Keep latest callbacks in refs so adapter mounts don't churn on parent re-renders.
  const callbacksRef = useRef({ fillDraft, sendPrompt })
  callbacksRef.current = { fillDraft, sendPrompt }

  useEffect(() => {
    const root = rootRef.current
    if (!root || !hasFence || adapters.length === 0) return
    const cleanups: Array<() => void> = []
    for (const adapter of adapters) {
      try {
        const dispose = adapter.mount({
          root,
          source: PULSE_GENUI_SOURCE,
          threadId,
          eventSeq,
          contentBlockIndex: 0,
          text: normalizedText,
          ...(cwd ? { cwd } : {}),
          ...(callbacksRef.current.fillDraft
            ? { fillDraft: (value: string) => callbacksRef.current.fillDraft!(value) }
            : {}),
          submitPrompt: (value: string) => callbacksRef.current.sendPrompt(value),
          sendPrompt: (value: string) => callbacksRef.current.sendPrompt(value),
        })
        if (typeof dispose === 'function') cleanups.push(dispose)
      } catch {
        // Leave stock code block visible if an external adapter throws.
      }
    }
    return () => {
      for (const dispose of cleanups) {
        try { dispose() } catch { /* ignore teardown error */ }
      }
    }
  }, [adapters, hasFence, threadId, eventSeq, normalizedText, cwd])

  return (
    <div
      ref={rootRef}
      data-genui-surface={hasFence && adapters.length > 0 ? PULSE_GENUI_SOURCE : undefined}
      className={className}
    >
      {children}
    </div>
  )
})
