// The hold of a site's window opened to show a piece of work without sending it: from the moment the person starts showing,
// every request of that window that could change the site waits here for their answer, and goes only when they let that one
// go. It moves one way (`off` → `proving` → `on` → `ended`): there is no call that takes it back, so a window that said
// 「押しても送られません」 never sends by itself again; and it is `on` only after a send made on purpose was seen to be stopped.
// The window's one request hook asks it (`take`) after its own rules said yes. browser-window.ts only calls what is here.
//
// What it promises is about requests: a read (GET / HEAD) goes, and a site that changes something on a read is not held.
import { browserAddressPattern } from '../../shared/core/browser-recording'
import { isReadMethod } from '../shared/browser-operation'
import type { BrowserRecordingObserver, BrowserRecordSurface } from '../shared/browser-recorder'

export const SEND_HOLD_LIMITS = Object.freeze({
  /** Nobody answered in this long: stopped. */
  waitMs: 3 * 60_000,
  /** Waiting at once; the next one is stopped (a page sending again and again must not pile up questions). */
  waiting: 5,
  /** A send this soon after a press is asked about; any other is the page's own, stopped without a question. */
  pressedMs: 3_000,
})

/** One request the window's own rules allowed. */
export interface HoldableRequest { url: string; method: string; resourceType: string; fromWindow: boolean; body?: string }

/** A send the hold decides. `url` is for main only (it may name a customer). */
export interface HeldSend {
  /** 1, 2, 3… in the order the page sent. */
  id: number
  method: string
  url: string
  resourceType: string
  /** What the page sends, for main only (a file in it left out). */
  body?: string
}

export interface SendHoldDeps {
  /** A send waits for the person. */
  waiting: (send: HeldSend) => void
  /** Each send of the page, once: `stopped` = it never left this computer. */
  answered: (send: HeldSend, stopped: boolean) => void
  /** Stops the page's own move first, so that the page stays where the person was instead of an error page. */
  stay: () => void
  /** The page asked for a connection kept open, and was refused. */
  socketRefused?: () => void
  /**
   * Ends once every press the page has made so far was told (`acted`). A press and the send it makes come by different ways,
   * and the send may be here first: without this it would be stopped as the page's own, or asked about by an earlier press.
   */
  heard?: () => Promise<void>
  now?: () => number
  /** Calls `fn` after `ms`; answers how to cancel it. */
  after?: (ms: number, fn: () => void) => () => void
}

export interface SendHold {
  /**
   * Takes the request over (true: `answer` is called now or later, once, with whether it goes), or leaves it to the hook
   * (false: a read, or the person is still logging in).
   */
  take(request: HoldableRequest, answer: (goes: boolean) => void): boolean
  /** From now on everything is stopped, without a question, and one send to `url` is looked for. */
  prove(url: string): void
  /** Turns it on when that send was seen here (and so stopped); false otherwise, and it stays stopping everything. */
  begin(): boolean
  /** The person's answer to one waiting send; false when it no longer waits. It counts for that one only. */
  decide(id: number, goes: boolean): boolean
  /** The person pressed something in the page. */
  acted(): void
  /** Over: everything waiting is stopped, and whatever still comes. */
  end(): void
}

export function createSendHold(deps: SendHoldDeps): SendHold {
  const now = deps.now ?? Date.now
  const after = deps.after ?? ((ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) })
  const held = new Map<number, { send: HeldSend; answer: (goes: boolean) => void; cancel: () => void; asked: boolean }>()
  let state: 'off' | 'proving' | 'on' | 'ended' = 'off'
  let sample: string | null = null
  let proved = false
  let next = 1
  let actedAt: number | null = null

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
      if (state === 'off') return false
      // A connection kept open carries what no hook sees: never in a held window, though it starts as a read.
      if (request.resourceType === 'webSocket' || /^wss?:/i.test(request.url)) { answer(false); if (state === 'on') deps.socketRefused?.(); return true }
      if (isReadMethod(request.method)) return false
      if (state === 'proving' && request.fromWindow && request.url === sample) proved = true
      // A page's program in the background has no person in front of it.
      if (state !== 'on' || !request.fromWindow) { answer(false); return true }
      const id = next++
      const send: HeldSend = { id, method: request.method.toUpperCase(), url: request.url, resourceType: request.resourceType, ...(request.body ? { body: request.body } : {}) }
      const at = now()
      const h = { send, answer, cancel: () => {}, asked: false }
      held.set(id, h)
      const ask = () => {
        // Stopped meanwhile: the window is gone.
        if (!held.has(id)) return
        const asked = [...held.values()].filter(x => x.asked).length
        if (actedAt === null || at - actedAt > SEND_HOLD_LIMITS.pressedMs || asked >= SEND_HOLD_LIMITS.waiting) { settle(id, false); return }
        h.asked = true
        h.cancel = after(SEND_HOLD_LIMITS.waitMs, () => { settle(id, false) })
        try { deps.waiting(send) } catch { settle(id, false) }
      }
      if (deps.heard) deps.heard().then(ask, ask)
      else ask()
      return true
    },
    prove(url) { if (state === 'off') { state = 'proving'; sample = url } },
    begin() {
      if (state !== 'proving' || !proved) return false
      state = 'on'
      return true
    },
    decide: settle,
    acted() { actedAt = now() },
    end() {
      state = 'ended'
      for (const id of [...held.keys()]) settle(id, false)
    },
  }
}

/** What the person is told of the send they are asked about: never its values. */
export interface HeldQuestion {
  /** The words on what they pressed last (the page's own words; null: it had none). */
  pressed: string | null
  /** The kept form of where it goes (`browserAddressPattern`), its query left out; null: none to show. */
  to: string | null
  /** 1 for the first send of that press, 2 for the next…: a second one is less often a mere look at a confirm page. */
  nth: number
}

const PRESSED_WORDS_MAX = 40
/** The words of a press as the recording's script reports it (`press`: on nothing it knows, so without words); undefined: not a press. */
function pressedWords(payload: string): string | null | undefined {
  let a: { type?: unknown; label?: unknown } | null
  try { a = JSON.parse(payload) as typeof a } catch { return undefined }
  if (a?.type === 'press') return null
  if (a?.type !== 'click') return undefined
  return typeof a.label === 'string' ? a.label.replace(/\s+/g, ' ').trim().slice(0, PRESSED_WORDS_MAX) || null : null
}

/** What the held window can do, in the order `start` uses it (browser-window.ts gives the real ones). */
export interface HeldWindowSteps {
  site: string
  /** A fresh address of the site, for the one send made on purpose. */
  sample: () => string
  /** The page goes, and with it whatever it had open: true once an empty one is seen. */
  empty: () => Promise<boolean>
  /** Every connection of the window leads to the app's own dead end, open ones closed: what gets past the hook dies here. */
  cutOff: () => Promise<void>
  /** The window's page sends to `url`; ends when that has failed or been answered. */
  trySend: (url: string) => Promise<void>
  /** The site is reachable again. */
  connect: () => Promise<void>
  /** The site's first page, opened afresh. */
  open: () => Promise<boolean>
  stay: () => void
  /** Every press the page has made so far was told to the recording's observer; ends in any case, soon. */
  heard: () => Promise<void>
  /** Asks the person about one send over the window: true = this one goes. The signal takes the question away. */
  ask: (about: HeldQuestion, signal: AbortSignal) => Promise<boolean>
  close: () => void
}

/**
 * The hold and what a recording observes a held window through. Its `start` is the person's ［見せ始める］: it answers true
 * only when the hold was seen to stop a send, the recording observes, and the site's page was opened under both. Whatever
 * else happens — it could not be shown to hold, the showing is over, the recording was lost — the window closes: none is
 * left open that the person believes to be holding.
 */
export function heldWindow(record: BrowserRecordSurface, w: HeldWindowSteps): { hold: SendHold; record: BrowserRecordSurface & { notOpened(): boolean } } {
  let observer: BrowserRecordingObserver | null = null
  const questions = new Map<number, AbortController>()
  let asking: Promise<void> = Promise.resolve()
  let press: { words: string | null; sends: number } = { words: null, sends: 0 }
  /** It holds, and only the site's page did not open. */
  let notOpened = false
  let socketTold = false
  const hold = createSendHold({
    stay: w.stay,
    heard: w.heard,
    // Told once: a page tries again and again.
    socketRefused() { if (!socketTold) { socketTold = true; observer?.socketRefused?.() } },
    waiting(send) {
      const gone = new AbortController()
      questions.set(send.id, gone)
      const about: HeldQuestion = { pressed: press.words, to: browserAddressPattern(send.url, w.site)?.split('?')[0] ?? null, nth: ++press.sends }
      // One question at a time, in the order the page sent.
      asking = asking.then(async () => {
        if (gone.signal.aborted) return
        const goes = await w.ask(about, gone.signal).catch(() => false)
        // One already stopped (no answer in time, the window gone) is no longer there to decide.
        hold.decide(send.id, goes === true)
      })
    },
    answered(send, stopped) {
      questions.get(send.id)?.abort()
      questions.delete(send.id)
      observer?.observe({ kind: 'held', method: send.method, url: send.url, nth: send.id, stopped, ...(send.body ? { body: send.body } : {}) })
    },
  })
  async function begin(to: BrowserRecordingObserver): Promise<boolean> {
    const url = w.sample()
    hold.prove(url)
    if (!(await w.empty())) return false
    await w.cutOff()
    await w.trySend(url)
    observer = {
      observe(o) {
        const words = o.kind === 'action' ? pressedWords(o.payload) : undefined
        if (words !== undefined) { press = { words, sends: 0 }; hold.acted() }
        to.observe(o)
      },
      socketRefused: () => to.socketRefused?.(),
      ended(reason) {
        hold.end()
        to.ended(reason)
        w.close()
      },
    }
    // Observed before anything of the page can be asked about: the recording and the hold see the same sends.
    if (!(await record.start(observer)) || !hold.begin()) return false
    await w.connect()
    const opened = await w.open()
    notOpened = !opened
    return opened
  }
  return {
    hold,
    record: {
      ...record,
      notOpened: () => notOpened,
      async start(to) {
        const ok = await begin(to).catch(() => false)
        if (!ok) { hold.end(); await record.stop().catch(() => {}); w.close() }
        return ok
      },
      async stop() {
        // What still waits is stopped and told first: the recording's last line is often the very send that was stopped.
        hold.end()
        await record.stop().catch(() => {})
        w.close()
      },
    },
  }
}

/** Runs in the page's isolated world: does it show a place to log in? Only where it can be seen (a hidden field is no login). */
export const HELD_WINDOW_LOGIN_SCRIPT = `[...document.querySelectorAll('input[type=password], input[autocomplete~=username], input[autocomplete~=one-time-code]')].some(e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden')`
