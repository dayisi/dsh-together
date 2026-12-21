/** Reading positions for Orbit's inbox and individual thread views. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import type { PulseEntry } from '../pulse/protocol.ts'

const PAGE_SIZE = 60
const STORAGE_KEY = 'dsh-together:pulse:reading:v1'
const MAX_POSITIONS = 64
const id = z.string().min(1).max(256)
const bookmark = z.object({ first: id, entry: id, offset: z.number() })
type Bookmark = z.infer<typeof bookmark>
const savedPositions = z.array(z.tuple([id, bookmark])).max(MAX_POSITIONS)

/**
 * Keep only view/message identifiers and viewport offsets across window reloads.
 * @returns a window-local cache with batched writes to the current origin.
 */
export function createPulseReadings() {
  const positions = new Map<string, Bookmark>()
  let dirty = false
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      for (const [address, mark] of savedPositions.parse(JSON.parse(raw))) positions.set(address, mark)
    }
  } catch (error) {
    // A blocked storage area or an invalid old record must not prevent opening Orbit.
  }
  return {
    get: (address: string) => positions.get(address),
    set(address: string, mark?: Bookmark) {
      const removed = positions.delete(address)
      if (!mark && !removed) return
      if (mark) positions.set(address, mark)
      if (positions.size > MAX_POSITIONS) positions.delete(positions.keys().next().value!)
      dirty = true
    },
    flush() {
      if (!dirty) return
      dirty = false
      try {
        if (positions.size) window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...positions]))
        else window.localStorage.removeItem(STORAGE_KEY)
      } catch (error) {
        // The window-local positions still work when storage is unavailable.
      }
    },
  }
}

/** Find the top visible message without measuring every off-screen Markdown row. */
function capture(list: HTMLElement, rows: readonly HTMLElement[], first?: string): Bookmark | undefined {
  if (!rows.length) return undefined
  const top = list.getBoundingClientRect().top
  let low = 0
  let high = rows.length - 1
  while (low < high) {
    const mid = (low + high) >>> 1
    if (rows[mid]!.getBoundingClientRect().bottom <= top) low = mid + 1
    else high = mid
  }
  const row = rows[low]!
  return {
    first: first ?? rows[0]!.dataset.entryId!,
    entry: row.dataset.entryId!,
    offset: row.getBoundingClientRect().top - top,
  }
}

/**
 * One mounted transcript per address. A missing bookmark means follow the latest message.
 * @param entries - all messages available for this view, oldest first.
 * @param address - the inbox key or a thread id.
 * @param readings - positions shared by the window's Orbit views.
 * @returns the rendered history window and scroll controls.
 */
export function usePulseHistory(entries: PulseEntry[], address: string, readings: ReturnType<typeof createPulseReadings>) {
  const list = useRef<HTMLDivElement>(null)
  const column = useRef<HTMLDivElement>(null)
  const rows = useRef<HTMLElement[]>([])
  const appliedTop = useRef<number>()
  const [first, setFirst] = useState(() => readings.get(address)?.first)
  const atBottom = first === undefined
  const hiddenCount = useMemo(() => Math.max(0, first
    ? entries.findIndex(e => e.id === first)
    : entries.length - PAGE_SIZE), [entries, first])
  const visibleEntries = useMemo(() => hiddenCount ? entries.slice(hiddenCount) : entries, [entries, hiddenCount])

  const remember = useCallback((mark?: Bookmark) => {
    readings.set(address, mark)
    setFirst(mark?.first)
  }, [address, readings])

  const align = useCallback(() => {
    const el = list.current
    if (!el || !el.clientHeight) return
    const mark = readings.get(address)
    let top = el.scrollHeight - el.clientHeight
    if (mark) {
      const row = rows.current.find(item => item.dataset.entryId === mark.entry)
      if (row) top = el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - mark.offset
      else remember() // The rolling ledger no longer contains this message.
    }
    if (Math.abs(el.scrollTop - top) >= 0.5) el.scrollTop = Math.max(0, top)
    appliedTop.current = el.scrollTop
  }, [address, readings, remember])

  useLayoutEffect(() => {
    rows.current = Array.from(column.current!.querySelectorAll<HTMLElement>('article[data-entry-id]'))
    align()
  }, [align, visibleEntries])
  useLayoutEffect(() => {
    const el = list.current!
    const onScroll = () => {
      if (!el.clientHeight || el.scrollTop === appliedTop.current) return
      appliedTop.current = undefined
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight
      remember(distance <= 2 ? undefined : capture(el, rows.current))
    }
    // Markdown, embedded surfaces and the composer can resize independently of SSE frames.
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(align)
    observer?.observe(el)
    observer?.observe(column.current!)
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('scrollend', readings.flush)
    window.addEventListener('pagehide', readings.flush)
    return () => {
      observer?.disconnect()
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('scrollend', readings.flush)
      window.removeEventListener('pagehide', readings.flush)
      readings.flush()
    }
  }, [align, readings, remember])

  const loadEarlier = useCallback(() => {
    const earlier = entries[Math.max(0, hiddenCount - PAGE_SIZE)]
    if (list.current && earlier) remember(capture(list.current, rows.current, earlier.id))
  }, [entries, hiddenCount, remember])
  const scrollToBottom = useCallback(() => {
    remember()
    align()
  }, [align, remember])

  return { list, column, visibleEntries, hiddenCount, loadEarlier, atBottom, scrollToBottom }
}
