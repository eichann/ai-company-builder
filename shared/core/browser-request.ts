/**
 * One application as one operation (design memo 「申請の1回の土台」 12-22; `model/browser-plan/RequestLife.tla`): the
 * approved CONTENTS (a snapshot the app's main process makes; the server keeps only digests), the person's press of the
 * latest version, one ADMISSION within 10 minutes of the press, then the application's pages in order — each only when
 * the part the app holds equals the pressed version's part, the final one only after the draft read back equal. A result
 * not known makes the operation unknown: nothing more is admitted or permitted until it is reconciled; there is no way
 * back to sending.
 *
 * The rules here are the model's `MayAdmit` / `MayPermit` and its state moves, in one place for the server (which decides)
 * and the app (which asks only what may pass). Nothing here names a site, reads a value or keeps a clock.
 */
import { BROWSER_PRESS_HOLD_MS } from './browser-press'
import { canonicalJson } from './fixed-content'

/**
 * Where an operation stands. `drafted`: contents made, not pressed (a new version starts here again); `approved`: the
 * latest version pressed; `sending`: admitted once; `done` / `not_sent`: the result known; `unknown`: a page's result not
 * known (reconciled to done / not_sent, never back to sending); `handed`: the final page handed to the person on the site
 * (the draft read back different); `lapsed`: not admitted in time, stopped, or the server restarted before admission.
 */
export type BrowserRequestState = 'drafted' | 'approved' | 'sending' | 'done' | 'not_sent' | 'unknown' | 'handed' | 'lapsed'

/** Every move an operation may make (forward only; the server's trigger holds the same list). */
export const BROWSER_REQUEST_MOVES: Readonly<Record<BrowserRequestState, readonly BrowserRequestState[]>> = Object.freeze({
  // A new version of the contents goes back to `drafted` (the press of the old one no longer counts).
  drafted: ['drafted', 'approved', 'lapsed'],
  approved: ['drafted', 'sending', 'lapsed'],
  sending: ['done', 'not_sent', 'unknown', 'handed'],
  unknown: ['done', 'not_sent'],
  handed: ['done', 'unknown', 'not_sent'],
  done: [],
  not_sent: [],
  lapsed: [],
})

export const browserRequestMoves = (from: BrowserRequestState, to: BrowserRequestState): boolean => BROWSER_REQUEST_MOVES[from].includes(to)

/** An operation that will not move again. */
export const browserRequestFinal = (s: BrowserRequestState): boolean => BROWSER_REQUEST_MOVES[s].length === 0

/** How long after the press sending may be admitted, and every page sent (owner decision D2: 10 minutes). */
export const BROWSER_REQUEST_HOLD_MS = BROWSER_PRESS_HOLD_MS

/** Most pages one application may have (a guard on what the server keeps, not a site's limit). */
export const BROWSER_REQUEST_MAX_PAGES = 8

/**
 * One page's part of the approved contents: the body fields its write must carry, by name, with their values as text
 * (several values in order). The app makes it from the snapshot; the same function makes it from the write it holds.
 */
export type BrowserRequestPart = Readonly<Record<string, readonly string[]>>

/**
 * The text a part's digest is made of: canonical JSON (keys sorted, NFC) under a version tag. The app hashes it with its
 * run key (the server never sees a value); two parts are the same exactly when this text is.
 */
export const browserRequestPartText = (part: BrowserRequestPart): string => `acb-request-part-v1\n${canonicalJson(part)}`

/** What admission reads (one transaction on the server). Times are the server's monotonic clock and its boot id. */
export interface BrowserRequestAdmitInput {
  state: BrowserRequestState
  /** The version the press was for, and the operation's latest version. */
  pressedVersion: number | null
  version: number
  pressedMonoMs: number | null
  pressedBoot: string | null
  nowMonoMs: number
  bootId: string
  /** The AI stop, the browser levels, the Skill's approval and the PC all still allow writing (the frames' gate). */
  gateOpen: boolean
  /** An operation of the same origin (the same step run) whose result is not known. */
  doubtInOrigin: boolean
}

export type BrowserRequestAdmitRefusal = 'not-pressed' | 'stale-press' | 'press-late' | 'restarted' | 'gate' | 'in-doubt' | 'not-approved'

/** `MayAdmit`: null when sending may be admitted now, else why not (fixed words for the server's code). */
export function browserRequestAdmitRefusal(i: BrowserRequestAdmitInput): BrowserRequestAdmitRefusal | null {
  if (i.doubtInOrigin) return 'in-doubt'
  if (i.state !== 'approved') return 'not-approved'
  if (i.pressedVersion === null || i.pressedMonoMs === null || i.pressedBoot === null) return 'not-pressed'
  if (i.pressedVersion !== i.version) return 'stale-press'
  if (i.pressedBoot !== i.bootId) return 'restarted'
  const age = i.nowMonoMs - i.pressedMonoMs
  if (!(age >= 0 && age < BROWSER_REQUEST_HOLD_MS)) return 'press-late'
  if (!i.gateOpen) return 'gate'
  return null
}

export type BrowserRequestPageState = 'none' | 'permitted' | 'done' | 'unknown'

/** What a page's permit reads (one transaction, beside the frames' own permit rules). */
export interface BrowserRequestPermitInput {
  state: BrowserRequestState
  /** The page asked for (1-based) and every page's state. */
  page: number
  pages: readonly BrowserRequestPageState[]
  /** The pressed version's part digest of that page, and the digest of the part the app holds now. */
  expectedPart: string
  heldPart: string
  /** For the final page: the draft read back and compared with the pressed version (`same` only then). */
  readBack: 'none' | 'same' | 'differ'
  pressedMonoMs: number
  pressedBoot: string
  nowMonoMs: number
  bootId: string
  gateOpen: boolean
}

export type BrowserRequestPermitRefusal = 'not-sending' | 'out-of-order' | 'written' | 'part' | 'read-back' | 'late' | 'restarted' | 'gate' | 'in-doubt'

/** `MayPermit(k)`: null when page k may be permitted now, else why not. */
export function browserRequestPermitRefusal(i: BrowserRequestPermitInput): BrowserRequestPermitRefusal | null {
  if (i.pages.some(p => p === 'unknown') || i.state === 'unknown') return 'in-doubt'
  if (i.state !== 'sending') return 'not-sending'
  const k = i.page
  if (!Number.isSafeInteger(k) || k < 1 || k > i.pages.length) return 'out-of-order'
  // The next page in order: every page before it done, this one not yet written.
  if (i.pages.slice(0, k - 1).some(p => p !== 'done')) return 'out-of-order'
  if (i.pages[k - 1] !== 'none') return 'written'
  if (i.pressedBoot !== i.bootId) return 'restarted'
  const age = i.nowMonoMs - i.pressedMonoMs
  if (!(age >= 0 && age < BROWSER_REQUEST_HOLD_MS)) return 'late'
  if (!i.gateOpen) return 'gate'
  if (i.heldPart !== i.expectedPart) return 'part'
  if (k === i.pages.length && i.pages.length > 1 && i.readBack !== 'same') return 'read-back'
  return null
}
