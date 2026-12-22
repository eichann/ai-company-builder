/**
 * The plugin screens on view, and the consultation beside them (係 C1, C2):
 * - what each frame says it shows (`screen.context`, shared/plugin-bridge-ops.ts), for the consultation's next message.
 *   One entry per frame, for that frame's life only; the consultation takes the latest of a frame on view now in the
 *   company it is in (a left tab's frame stays mounted, hidden, after another tab is chosen: `onView`). Names and ids
 *   only: main reads them again with the member's rights before the AI is told (electron/chat-server.ts).
 * - the marks the consultation's AI puts on that screen, and which of its records the AI changed (`consult.events`,
 *   shared/screen-events.ts): kept for the frame
 *   the message was sent with, only while it is on view and only for the records it said; gone with the frame.
 */
import type { BridgeScreenContext } from '../../../shared/plugin-bridge-ops'
import type { ScreenEvent } from '../../../shared/screen-events'

export interface ScreenSaid {
  companyId: string
  /** The plugin whose screen said it (the caller, not necessarily the owner of the records' type). */
  via: { pluginId: string; version: string }
  context: BridgeScreenContext
  /** Whether the frame is on view now (asked when the consultation sends, not when the screen said it). */
  onView: () => boolean
}
/** A frame's say, with the frame it came from (the consultation sends it, and its marks go back there). */
export type ScreenNow = ScreenSaid & { frame: symbol }

/** The most marks a frame keeps (older ones go first; the screen reads again from what is left). */
export const SCREEN_EVENTS_KEPT = 200

const said = new Map<symbol, ScreenSaid & { seq: number }>()
const events = new Map<symbol, { next: number; list: Array<ScreenEvent & { seq: number }> }>()
let seq = 0

/** A frame's newer say replaces its older one. */
export function screenSaid(frame: symbol, entry: ScreenSaid): void {
  said.set(frame, { ...entry, seq: ++seq })
}

/** The frame is gone: what it said and its marks go with it (another frame's stay). */
export function screenGone(frame: symbol): void {
  said.delete(frame)
  events.delete(frame)
}

function onViewNow(e: ScreenSaid): boolean {
  try { return e.onView() } catch { return false }
}

/** The latest say of a frame on view in this company; null when none. */
export function screenNow(companyId: string | undefined): ScreenNow | null {
  if (!companyId) return null
  let best: [symbol, ScreenSaid & { seq: number }] | null = null
  for (const [frame, e] of said) if (e.companyId === companyId && (!best || e.seq > best[1].seq) && onViewNow(e)) best = [frame, e]
  return best ? { frame: best[0], companyId: best[1].companyId, via: best[1].via, context: best[1].context, onView: best[1].onView } : null
}

/**
 * A mark from the consultation's AI for the frame its message was sent with: kept only while that frame is on view, in
 * the same company, and the mark's record is one the frame says it shows or has selected now. False: dropped.
 */
export function screenEventArrived(frame: symbol | null, companyId: string | undefined, event: ScreenEvent): boolean {
  const e = frame ? said.get(frame) : undefined
  if (!frame || !e || e.companyId !== companyId || !onViewNow(e)) return false
  const says = (id: string) => id === e.context.recordId || e.context.selected.includes(id)
  if (event.kind === 'consult_show' && !says(event.data.recordId)) return false
  if (event.kind === 'consult_changed') {
    const ids = event.recordIds.filter(says)
    if (ids.length === 0) return false
    event = { ...event, recordIds: ids }
  }
  // Numbered per frame: a screen learns nothing from the numbers of another frame's marks.
  const kept = events.get(frame) ?? { next: 0, list: [] }
  kept.next++
  events.set(frame, { next: kept.next, list: [...kept.list, { ...event, seq: kept.next }].slice(-SCREEN_EVENTS_KEPT) })
  return true
}

/** The frame's marks after `after`, only while it is on view (a hidden frame reads nothing until shown again). */
export function screenEventsAfter(frame: symbol, after: number): Array<ScreenEvent & { seq: number }> {
  const e = said.get(frame)
  if (!e || !onViewNow(e)) return []
  return (events.get(frame)?.list ?? []).filter(x => x.seq > after)
}
