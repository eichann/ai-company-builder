/**
 * What the plugin screens on view say they show (`screen.context`, shared/plugin-bridge-ops.ts), for the consultation's
 * next message. One entry per frame, for that frame's life only; the consultation takes the latest of a frame on view
 * now in the company it is in (a left tab's frame stays mounted, hidden, after another tab is chosen: `onView`). Names and ids only: main reads them again with the member's
 * rights before the AI is told (electron/chat-server.ts), so nothing here is trusted.
 */
import type { BridgeScreenContext } from '../../../shared/plugin-bridge-ops'

export interface ScreenSaid {
  companyId: string
  /** The plugin whose screen said it (the caller, not necessarily the owner of the records' type). */
  via: { pluginId: string; version: string }
  context: BridgeScreenContext
  /** Whether the frame is on view now (asked when the consultation sends, not when the screen said it). */
  onView: () => boolean
}

const said = new Map<symbol, ScreenSaid & { seq: number }>()
let seq = 0

/** A frame's newer say replaces its older one. */
export function screenSaid(frame: symbol, entry: ScreenSaid): void {
  said.set(frame, { ...entry, seq: ++seq })
}

/** The frame is gone: what it said goes with it (another frame's say stays). */
export function screenGone(frame: symbol): void {
  said.delete(frame)
}

function onViewNow(e: ScreenSaid): boolean {
  try { return e.onView() } catch { return false }
}

/** The latest say of a frame on view in this company; null when none. */
export function screenNow(companyId: string | undefined): ScreenSaid | null {
  if (!companyId) return null
  let best: (ScreenSaid & { seq: number }) | null = null
  for (const e of said.values()) if (e.companyId === companyId && (!best || e.seq > best.seq) && onViewNow(e)) best = e
  return best ? { companyId: best.companyId, via: best.via, context: best.context, onView: best.onView } : null
}
