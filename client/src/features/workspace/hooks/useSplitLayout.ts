import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import {
  CLASSIC_LAYOUT_STORAGE, DEFAULT_LAYOUT, dragPane, fitLayout, layoutAfterResize, paneRange, paneSize, resizedBy, sizeText,
  type LayoutStorage, type PaneView, type SplitId, type SplitNode, type WorkspaceLayout,
} from '../layoutTree'

// Per company in localStorage under the frame's key (classic: `layout:<company id>`); layoutTree.ts
// holds the shape and every size rule.

const innerWidth = () => (typeof window === 'undefined' ? 0 : window.innerWidth)
const windowHeight = () => (typeof window === 'undefined' ? 0 : window.innerHeight)

function readLayout(key: string | undefined, storage: LayoutStorage): WorkspaceLayout {
  const width = Math.max(0, innerWidth() - storage.reservedWidth)
  if (!key) return storage.parse(null, width)
  try {
    return storage.parse(localStorage.getItem(key), width)
  } catch {
    return storage.parse(null, width)
  }
}

/** The pane a divider resizes in what is drawn, and how far it may go now. */
function dividerTarget(drawn: WorkspaceLayout, view: PaneView, width: number, middleHeight: number, splitId: string, dividerIndex: number) {
  const split = topSplit(drawn, splitId)
  const by = split && resizedBy(split, dividerIndex)
  if (!split || !by) return null
  return { ...by, size: paneSize(split, by.paneId) ?? 0, range: paneRange(by.paneId, drawn, width, view, middleHeight) }
}

const isSplitId = (splitId: string): splitId is SplitId => splitId === 'screen' || splitId === 'files' || splitId === 'middle'

// Drags reach the top split of each tree; nested splits come with the multi-pane chat.
function topSplit(layout: WorkspaceLayout, splitId: string): SplitNode | null {
  return isSplitId(splitId) ? layout[splitId] : null
}

/** What a divider shows and accepts: the size of the pane it resizes, its range now, and that size in words. */
export interface DividerState { value: number; min: number; max: number; text: string }

/**
 * The split tree of the open company: the sizes the member chose (saved per company as they
 * change), the sizes drawn in this window for the panes on screen (`shown`, fitted by
 * layoutTree.ts), divider drags and keys. `onCollapse`: the consultation was dragged well under
 * its minimum (the screen hides it).
 */
export function useSplitLayout(
  companyId: string | undefined, view: PaneView, onCollapse: (paneId: string) => void, storage: LayoutStorage = CLASSIC_LAYOUT_STORAGE,
  /** Whether what the frame may draw beside the consultation is drawn (the list is open). */
  asideShown = true,
) {
  const key = companyId ? storage.key(companyId) : undefined
  const [state, setState] = useState(() => ({ key, storage, layout: readLayout(key, storage), loaded: true }))
  // Another company or another frame: that entry is read; the one left is not written.
  if (state.key !== key || state.storage !== storage) setState({ key, storage, layout: readLayout(key, storage), loaded: true })

  // Only a change by the member is written: opening a company leaves its entry as it was.
  useEffect(() => {
    if (!state.key || state.loaded) return
    try {
      localStorage.setItem(state.key, state.storage.serialize(state.layout))
    } catch {
      // Storage may be unavailable; the layout still works for this session.
    }
  }, [state])

  // The width the split tree has: the window less what the frame keeps beside it (the destination strip).
  const reserved = storage.reservedWidth
  const windowWidth = useCallback(() => Math.max(0, innerWidth() - reserved), [reserved])
  const [windowSeen, setWindowSeen] = useState(innerWidth)
  const width = Math.max(0, windowSeen - reserved)
  useEventListener(typeof window === 'undefined' ? null : window, 'resize', () => setWindowSeen(innerWidth()))

  // The middle's height (tabs + bottom panel), measured: what the bottom panel may take depends on it.
  // A hidden middle (a wide left tab) measures 0 and keeps the last height.
  const [middleHeight, setMiddleHeight] = useState(0)
  const observerRef = useRef<ResizeObserver | null>(null)
  const middleRef = useCallback((element: HTMLElement | null) => {
    observerRef.current?.disconnect()
    observerRef.current = null
    if (!element || typeof ResizeObserver === 'undefined') return
    const measure = () => { const h = element.getBoundingClientRect().height; if (h > 0) setMiddleHeight(Math.round(h)) }
    observerRef.current = new ResizeObserver(measure)
    observerRef.current.observe(element)
    measure()
  }, [])

  // What the frame may draw beside the consultation (the destination frame's list) is decided on the sizes fitted
  // without it, again only when the window, the panes shown or the company change: never by the member's own drag or
  // keys, so a divider never jumps under the pointer. Drawn only while `asideShown`; then it counts in every size
  // rule (the drags stop before the middle's minimum).
  const fitted = useMemo(() => fitLayout(state.layout, width, view, middleHeight), [state.layout, width, view, middleHeight])
  const asideNow = storage.chatAside?.(fitted, width, view) ?? 0
  // A place with a wider list column (`listMin`) changes the panes' sizes like showing a pane does: decided again too.
  const placeAt = `${key ?? ''}|${width}|${view.leftShown}|${view.chatShown}|${view.middleShown}|${view.listMin ?? 0}`
  const [placed, setPlaced] = useState<{ at: string; width: number } | null>(null)
  if (storage.chatAside && placed?.at !== placeAt) setPlaced({ at: placeAt, width: asideNow })
  const asideFits = placed?.at === placeAt ? placed.width : asideNow
  const chatAside = asideShown ? asideFits : 0
  const { shown, drawnView } = useMemo(() => {
    if (chatAside <= 0) return { shown: fitted, drawnView: view }
    const withAside = { ...view, chatAside }
    return { shown: fitLayout(state.layout, width, withAside, middleHeight), drawnView: withAside }
  }, [fitted, chatAside, state.layout, width, view, middleHeight])
  const latest = useLatestRef({ shown, view: drawnView, middleHeight })
  const onCollapseRef = useLatestRef(onCollapse)

  // The other panes keep the size they are drawn at (layoutTree.ts `layoutAfterResize`).
  const setSize = useCallback((splitId: string, paneId: string, size: number) => {
    if (!isSplitId(splitId)) return
    const drawn = latest.current.shown
    setState(s => {
      const next = layoutAfterResize(s.layout, drawn, splitId, paneId, size)
      return next === s.layout ? s : { ...s, layout: next, loaded: false }
    })
  }, [latest])

  const target = useCallback((splitId: string, dividerIndex: number) =>
    dividerTarget(latest.current.shown, latest.current.view, windowWidth(), latest.current.middleHeight, splitId, dividerIndex), [latest, windowWidth])

  // Each drag snapshots the drawn size at pointerdown and derives the size from the pointer's
  // total offset (panelResize.ts); dragging the consultation well under its minimum hides it.
  const dragStartRef = useRef(0)
  const startResize = useCallback((splitId: string, dividerIndex: number) => {
    dragStartRef.current = target(splitId, dividerIndex)?.size ?? 0
  }, [target])
  const resize = useCallback((splitId: string, dividerIndex: number, offset: number) => {
    const t = target(splitId, dividerIndex)
    if (!t) return
    const { size, collapse } = dragPane(t.paneId, dragStartRef.current, t.sign * offset, t.range)
    setSize(splitId, t.paneId, size)
    // The divider unmounts with the hidden pane, which ends this drag.
    if (collapse) onCollapseRef.current(t.paneId)
  }, [target, setSize, onCollapseRef])

  /** The divider moved by keys: `delta` px along the window (never hides a pane). */
  const nudge = useCallback((splitId: string, dividerIndex: number, delta: number) => {
    const t = target(splitId, dividerIndex)
    if (!t) return
    setSize(splitId, t.paneId, Math.max(t.range.min, Math.min(t.range.max, t.size + t.sign * delta)))
  }, [target, setSize])

  /** A double-clicked divider: the pane it resizes back to its first size. */
  const resetDivider = useCallback((splitId: string, dividerIndex: number) => {
    const t = target(splitId, dividerIndex)
    const first = t && topSplit(DEFAULT_LAYOUT, splitId) && paneSize(topSplit(DEFAULT_LAYOUT, splitId)!, t.paneId)
    if (t && first != null) setSize(splitId, t.paneId, first)
  }, [target, setSize])

  /** 「いつもの形に戻す」: the first sizes (the screen shows every pane again). */
  const resetSizes = useCallback(() => {
    setState(s => ({ ...s, layout: DEFAULT_LAYOUT, loaded: false }))
    setPlaced(null)
  }, [])

  const divider = useCallback((splitId: string, dividerIndex: number): DividerState | null => {
    const t = dividerTarget(shown, drawnView, width, middleHeight, splitId, dividerIndex)
    const text = splitId === 'middle' ? sizeText(t?.size ?? 0, windowHeight(), 'height') : sizeText(t?.size ?? 0, windowSeen)
    return t && { value: t.size, min: t.range.min, max: t.range.max, text }
  }, [shown, drawnView, width, windowSeen, middleHeight])

  /**
   * `asideFits`: the frame's part beside the consultation has room now (the list goes beside, else over); `chatAside`:
   * the width drawn beside it in its pane (0 = none), on top of its size in `shown`.
   */
  return { shown, asideFits: asideFits > 0, chatAside, middleRef, startResize, resize, nudge, resetDivider, resetSizes, divider }
}
