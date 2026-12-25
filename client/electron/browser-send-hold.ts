// The hold of a site's window opened to show a piece of work without sending it: every request of that window that could
// change the site waits here for the person's answer, and goes only when they let that one go. It lives exactly as long as
// its window (made with it, never switched on or off on the way), so there is no moment at which a window that said
// 「押しても送られません」 sends by itself. The window's one request hook asks it (`take`) after its own rules said yes.
//
// What it promises is about requests: a read (GET / HEAD) goes, and a site that changes something on a read is not held.
import { isReadMethod } from '../shared/browser-operation'

export const SEND_HOLD_LIMITS = Object.freeze({
  /** Nobody answered in this long: stopped. */
  waitMs: 3 * 60_000,
  /** Waiting at once; the next one is stopped (a page sending again and again must not pile up cards). */
  waiting: 20,
  /** A send this soon after something the person did is told as theirs. Only how it is shown rests on it. */
  pressedMs: 1_500,
})

/** One request the window's own rules allowed. */
export interface HoldableRequest { url: string; method: string; resourceType: string; fromWindow: boolean }

/** A send waiting for the person. */
export interface HeldSend {
  id: number
  method: string
  /** The whole address: for main only (it may name a customer). */
  url: string
  resourceType: string
  /** The person did something just before: shown as their send, else as one the page made by itself. */
  pressed: boolean
  /** Which one of this window's requests with this method and address it is (1, 2, …): how a recording finds its line. */
  nth: number
}

export interface SendHoldDeps {
  /** A send waits. */
  waiting: (send: HeldSend) => void
  /** A waiting send was answered, once: `stopped` = it never left this computer. */
  answered: (send: HeldSend, stopped: boolean) => void
  /** Stops the page's own move first, so that the page stays where the person was instead of an error page. */
  stay: () => void
  now?: () => number
  /** Calls `fn` after `ms`; answers how to cancel it. */
  after?: (ms: number, fn: () => void) => () => void
}

export interface SendHold {
  /**
   * Takes the request over (true: `answer` is called now or later, once, with whether it goes), or leaves it to the hook
   * (false: a read).
   */
  take(request: HoldableRequest, answer: (goes: boolean) => void): boolean
  /** The person's answer to one waiting send; false when it no longer waits. It counts for that one only. */
  decide(id: number, goes: boolean): boolean
  /** The person did something in the page. */
  acted(): void
  waiting(): HeldSend[]
  /** The window is going: everything waiting is stopped, and whatever still comes. */
  end(): void
}

export function createSendHold(deps: SendHoldDeps): SendHold {
  const now = deps.now ?? Date.now
  const after = deps.after ?? ((ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) })
  const held = new Map<number, { send: HeldSend; answer: (goes: boolean) => void; cancel: () => void }>()
  const seen = new Map<string, number>()
  let next = 1
  let actedAt: number | null = null
  let ended = false

  function settle(id: number, goes: boolean): boolean {
    const h = held.get(id)
    if (!h) return false
    held.delete(id)
    h.cancel()
    if (!goes && h.send.resourceType === 'mainFrame') { try { deps.stay() } catch { /* the page is gone: refused all the same */ } }
    h.answer(goes)
    try { deps.answered(h.send, !goes) } catch { /* the listener's own failure never sends or stops anything */ }
    return true
  }

  return {
    take(request, answer) {
      // A connection kept open carries what no hook sees: never in a held window, though it starts as a read.
      if (request.resourceType === 'webSocket' || /^wss?:/i.test(request.url)) { answer(false); return true }
      if (isReadMethod(request.method)) return false
      // A page's program in the background has no person in front of it.
      if (ended || !request.fromWindow) { answer(false); return true }
      const method = request.method.toUpperCase()
      const key = `${method} ${request.url}`
      const nth = (seen.get(key) ?? 0) + 1
      seen.set(key, nth)
      const id = next++
      const send: HeldSend = {
        id, method, url: request.url, resourceType: request.resourceType, nth,
        pressed: actedAt !== null && now() - actedAt <= SEND_HOLD_LIMITS.pressedMs,
      }
      const full = held.size >= SEND_HOLD_LIMITS.waiting
      held.set(id, { send, answer, cancel: after(SEND_HOLD_LIMITS.waitMs, () => { settle(id, false) }) })
      if (full) { settle(id, false); return true }
      try { deps.waiting(send) } catch { settle(id, false) }
      return true
    },
    decide: settle,
    acted() { actedAt = now() },
    waiting: () => [...held.values()].map(h => h.send),
    end() {
      ended = true
      for (const id of [...held.keys()]) settle(id, false)
    },
  }
}
