// A write run's page writes, one at a time (redesign step ⑤b; agent-browser.md "Writes within frames, in the app"; design
// memo §3 I3 / I4 / I7 and its 「止まったら・2回動いたら・同時に動いたら」, §6-2; the model's app actions in
// model/browser-plan/FramesLife.tla). The window holds each write its page makes (`HeldPageWrite`); this decides it:
//
//   read it (a file or an unreadable body → refused) → match a frame with the core's rule (none → refused, never asked)
//   → the window's write session is prepared → the server's permit (once, with the request's shape only) → the last check,
//   synchronously right before the request leaves (the permit's 5 s on both clocks, the run still going) → sent once →
//   the report (done / not_sent / unknown / refused: a 4xx that proves it was not taken, the run goes on) → the page gets
//   the site's answer (without Set-Cookie) or a failure.
//
// **What this run made** (agent-browser.md "Writes only to what this run made"): a done write of a frame that a later
// frame's `{made:<n>}` refers to reports the id the site's answer named (`createdIdOf`: `id` / `data.id`), and once the
// server recorded it, it is kept here too, so a later write is matched against it before any permit is asked (the server
// asks the same rule against its own record). No id read → nothing kept: a later `{made}` write is refused.
//
// **The run's promise** (agent-browser.md "The run's promise"): with one, a held write is checked with the core's rule
// before any permit (the server asks the same): a bound field with another value → refused, never sent, never asked; a field,
// target or value not in it yet → the person is asked once on the card while the page's request waits, and only their
// 「書いてよい」 (added on the server) lets it go on. The permit carries the write's check (digests, never a value).
//
// **Sent is not done** (agent-browser.md "Sent is not done"): a refused write (the site's error) is read again at its own
// address before it is reported; only an answer identical to the one read before it says "not saved" (`checked`).
//
// **One at a time**: a second write the page makes waits until the first's result is recorded (a promise chain), so two
// writes never travel to a site together and the server never sees a permit while one is in flight. **Never again**: a
// write that left without an answer is `unknown`, the run sends nothing more (`halted`), and nothing here resends — the
// page's own retry is a new hold that needs a new unit. A write held when the run stops or the window goes is failed,
// never sent. No Electron; the HTTP client and the clocks are injected.
import type { BrowserSentBefore } from '../../../../shared/types/browser-frames'
import {
  BROWSER_WORK_CARD_WORDS as CW, createdIdOf, leavesEmpty, pickFrame, pressCardItems, pressAlone, pressHidesValue, pressValueShowable, pressWithEarlier, sentEmptyAfter, sentEmptyNames, type PressCardItem, type SentEmpty, promiseCheckOf, readHeldWrite, sentBodyWhole, sentFields, workBrokenWriteLine, stoppedSendContents, workRefusedWriteLine, workWaitingLine, workWriteLogStep, workWriteLine,
  type HeldBody, type HeldPageWrite, type HeldPageWriteAnswer, type HeldWritePage, type HeldWriteShape, type PlanTimes, type WorkFrame, type WorkWriteSeen, type WorkWriteWhy,
} from '../../../shared/browser-frame-writes'
import type { BrowserFieldHeading, BrowserFillLost } from '../../../shared/browser-browse'
import { browserPathSegments, browserPromiseVerdict, browserValueText, type BrowserPermitCheck, type BrowserPromiseState, type BrowserRunPromiseAddition } from '../../../../shared/core/browser-run-promise'
import { browserMadeFrom } from '../../../../shared/core/browser-skill'
import type { BrowserRunWriteOutcome, BrowserRunWriteStep } from '../../../../shared/core/browser-run-log'
import { ASK_SEND_MAX } from '../../../shared/browser-work-tried'
import { browserWriteAnswerKind, browserWriteTarget, type BrowserFrameRequest } from '../../../../shared/core/browser-frame-match'
import type { BrowserFramePermit, BrowserFramePermitRequest } from '../../../../shared/types/browser-frames'
import type { BrowserLinesAnswer } from './lines-api'
import { choicesAgree, type PageChoices } from '../../../shared/browser-choices'
import { sentUnder, typedAndSent, unseenFields } from '../../../shared/browser-entered'
import type { FilledPicture } from '../../../shared/browser-filled-picture'
import type { BrowserWriteAsk } from '../../../shared/browser-line-writes'
import { browserHeldWriteFingerprint } from '../../../../shared/core/browser-press'
import { BROWSER_CONFIRM_BUTTON_DEFAULT } from '../../../../shared/core/browser-skill'
import type { PressShot } from '../../../shared/browser-line-writes'
import { assembleHeldParts, ATTACH_FIELD_HEADING, ATTACH_NONE_LINE, attachCardItem, attachMovedLine, type AssembledBody, type AttachedFile } from '../../../shared/browser-attach'
import { allKeptBack, type AccountStop, type WriterHalt } from '../../../shared/browser-work-outcome'

/** The server's frames routes as one write uses them (the member's session; the permit and a sure report carry this PC's key). */
export interface FrameWritesApi {
  framePermit(companyId: string, runId: string, body: { frame: number; request: BrowserFramePermitRequest; check?: BrowserPermitCheck; press?: { seq: number; fingerprint: string }; files?: Record<string, string>; application?: { id: string; page: number; part: string } }): Promise<BrowserLinesAnswer>
  frameReport(companyId: string, runId: string, body: { write: number; result: 'done' | 'not_sent' | 'unknown' | 'refused'; reason?: string; created?: string; checked?: 'unchanged' }): Promise<BrowserLinesAnswer>
}

/** What the card asks before a write outside the run's promise is sent: its line and each item in plain words (the person's card only). */
/** `addition`: what the answer adds to the server's promise; null: nothing (`unseen` alone is the app's own to know). */
export interface PromiseAsk extends BrowserWriteAsk { frame: number; addition: BrowserRunPromiseAddition | null; picture?: () => Promise<FilledPicture> }

/**
 * The run's promise as the writer uses it (the work wiring holds it): the promise in force, the run's keyed digest, and the
 * card's question — true only once the person said 「書いてよい」 and the server took exactly that addition (the state then
 * holds it).
 */
export interface WriterPromise {
  state(): BrowserPromiseState
  digest(value: string): string
  /** `allowed` once the server took the person's 「書いてよい」; `denied` (書かない, the card's time, the run's stop); `failed` (the server did not take it). */
  ask(q: PromiseAsk): Promise<'allowed' | 'denied' | 'failed'>
}

/**
 * What the person's card shows before a write they send from ACB (`confirm: person`; browser design 12-22 §2): the
 * write's line, each row as sent, the button's words and the held write's fingerprint (what the press is registered for).
 */
/** `page`: the very page that makes the write (another may be the one shown), where the window tells it. */
export interface PressAsk { frame: number; does: string; address: string; items: PressCardItem[]; verb: string; fingerprint: string; /** A send the plan did not name (`askSend`): the card says so and opens where it goes. */ unplanned?: true; /** This run already sent a write to this target whose card read the same: the card says so. */ again?: true; page?: HeldWritePage; picture?: () => Promise<FilledPicture>; /** The files of this write to be shown on the card (those the app keeps; every pictured one of an unreviewed run). */ kept?: AttachedFile[]; shots?: PressShot[];
  /** The write itself, for the server to tell where it goes when it was sent before. */ request?: BrowserFramePermitRequest; /** The permit already said it was sent before: ask to send it again. */ resend?: true; /** Set by the wiring from the server's answer: the send before this one. */ sent?: BrowserSentBefore }

/**
 * The person's press as the writer uses it (the work wiring holds it): it registers the held write with the server, shows
 * the card and waits — `pressed` with the press's number only once the server took the person's ［申請する］ for exactly
 * that fingerprint; `denied` (［やめる］, the card's time, the run's stop); `failed` (the server did not take it). The
 * one-time value of the registration never leaves the wiring.
 */
export interface WriterPress {
  /** `verb`: the button's words, where they are not the ones asked with (a write sent before: 「もう一度送る」). */
  ask(q: PressAsk): Promise<{ kind: 'pressed'; seq: number; verb?: string } | { kind: 'denied' } | { kind: 'failed' }>
  /** sha256 of bytes, as lower-case hex (the fingerprint's hash; main's crypto). */
  sha256Hex(data: Uint8Array): string
}

/**
 * A run that sends one application the member pressed for (a list's row, list-work.ts): each held write that fits and keeps
 * the promise is asked about right before its permit. `id` and `part`: it may go, as that application; `why`: it may not,
 * and nothing of it is sent.
 */
export interface WriterApplication {
  /** `headings`: the page's names of its fields, for a write nobody declared the fields of (`showAll`). */
  let(q: { frame: WorkFrame; shape: HeldWriteShape; line: string; headings?: ReadonlyMap<string, BrowserFieldHeading>; choices?: PageChoices }): Promise<{ id: string; part: string } | { why: WorkWriteWhy }>
  /** Told of a write already refused because it broke the run's promise; it changes nothing about the refusal. */
  broke?(q: { frame: WorkFrame; shape: HeldWriteShape; choices?: PageChoices }): void
}

/**
 * The held write's fingerprint (`browserHeldWriteFingerprint`): its method, its address as the page sent it (path and
 * query), its content type and its body's bytes — for a write carrying a file, the bytes the run built and sends
 * (`built`: the file's real content in them). Made again from the held write each time it is needed, never kept. Null
 * when it cannot be made (an unreadable body, a header with a line break): such a write is never sent.
 */
function heldFingerprint(held: HeldPageWrite, sha256Hex: (d: Uint8Array) => string, built?: Uint8Array): string | null {
  if (held.body.kind === 'unreadable' || (held.body.kind === 'parts' && !built)) return null
  let address: string
  try {
    const u = new URL(held.url)
    address = held.url.slice(u.origin.length).replace(/#.*$/s, '')
  } catch { return null }
  const body = built ?? (held.body.kind === 'text' ? new TextEncoder().encode(held.body.text) : new Uint8Array(0))
  try {
    return browserHeldWriteFingerprint({ method: held.method, address, contentType: held.contentType, body }, sha256Hex)
  } catch { return null }
}

/** What the page of a held write offers to choose from; a page that is not known offers nothing. */
const choicesOf = async (page: HeldPageWrite['page']): Promise<PageChoices | null> => (page?.choices ? page.choices().catch(() => null) : new Map())

/** A `Location` as an absolute address, read against the address the write went to (unreadable: as given, which is then away). */
const absoluteFrom = (location: string, base: string): string => {
  try { return new URL(location, base).href } catch { return location }
}

/** Why a write was not sent that is the person's own answer (or a test run's end), not the app stopping something. */
const STOPPED_BY_PERSON: readonly WorkWriteWhy[] = ['not-pressed', 'not-allowed', 'trial']

/** One held write as the card and the operator learn of it (main's memory only). */
export interface FrameWriteRecord {
  /** The frame's method and pattern (never the path the page sent: it may name an object). */
  line: string
  /** A write the app stopped: what of the person's own it held (`stoppedSendContents`), for their card alone. */
  contents?: string
  outcome: BrowserRunWriteOutcome
  /** The site's status when it answered (a non-success status makes the write `unknown`). */
  status: number | null
  /** What it sent (for the after-read card's machine check; never a login, CSRF or session field) and its path. */
  sent: Record<string, string> | null
  /** `sent` is the whole of what the write said (`sentBodyWhole`): only then may the write ledger's read-back speak for it. */
  sentWhole?: boolean
  path: string | null
  /** What an answered write changed, as the server's ledger keys it: the very request its permit was asked for. One kept back for its values: what it would have. */
  target?: ReturnType<typeof browserWriteTarget>
  /** The site's answer as text, when it answered with success (what `{created}` is read from). */
  answerText: string | null
  /** The server's write (its permit) and when it was permitted, when one was given (the card's answer about a write in doubt). */
  write?: number | null
  permittedAt?: string | null
  /** The frame it fitted (null: none), after which operator action it was held, and why it was not sent (fixed words). */
  frame: number | null
  afterAction: number
  why: WorkWriteWhy | null
  /** The button the person pressed on ACB's card for it, before it was sent. */
  pressed?: string
  /** A refused write read again and found unchanged, or not (agent-browser.md "Sent is not done"). */
  refusal?: 'unchanged' | 'unconfirmed'
  /** What the run promised for its bound fields, as the write sent them (the card's read-back compares with it). */
  promised?: Record<string, string> | null
  /** Refused as fitting no target: the very request it was, for the operator's `ask_send`. */
  unplanned?: BrowserFrameRequest
  /** The site answered success, and the page after it asked to sign in: `unknown` (`FrameWriterDeps.lookedAfter`). */
  signedOut?: true
}

/**
 * What the page after a send showed: a page of the site (`page`), its sign-in page (`sign-in`), nothing readable
 * (`unread`), or nobody looked (`none`: the run was stopped or its window closed first).
 */
export type AfterSendLook = 'page' | 'sign-in' | 'unread' | 'none'

export interface FrameWriterDeps {
  companyId: string
  runId: string
  host: string
  /** The run's frames (the server's view at the start / approval); `left` is counted down here as permits are given. */
  frames: WorkFrame[]
  /**
   * How often each frame may go this time, as the person approved it (a frame not named: not at all); null while nobody
   * has said it yet. Absent: this work has no narrower count than the procedure's own units. Asked of every write.
   */
  thisTime?: () => readonly PlanTimes[] | null
  api: FrameWritesApi
  /** The run still going: not stopped, not cut, the window open, the same context. Asked at every step and in the last check. */
  going(): boolean
  /** The person's or an administrator's stop (`BrowserWriteSteps.stopped`): breaks off a write already on its way. */
  stopped(): boolean
  /** How many operator steps were logged so far (where a write step sits in the run log). */
  stepsSoFar(): number
  /** How many actions the operator took so far (its history's numbering: which action a write followed). Default 0. */
  actionsSoFar?(): number
  /** The last of them put in many fields on one answer (a `fill`). Default no. */
  lastWasFill?(): boolean
  /** An after-read address to read before the first write that fits it (its "before"), awaited before the permit. */
  readBefore?(heldPath: string): Promise<void>
  /**
   * A refused write's own address read again (agent-browser.md "Sent is not done"): `unchanged` only when it was read right
   * before the write and reads exactly so now; null otherwise (not read before, unreadable, changed).
   */
  readAgain?(heldPath: string, sent: Readonly<Record<string, string>> | null): Promise<'unchanged' | null>
  /**
   * Whether the site still has the account it had when the run's work began (a Skill's `account_marker`), asked right
   * before each permit: anything but null (changed, or not readable: a throw is that too) → nothing is sent and nothing more
   * of the run is. Absent: the Skill declares no marker.
   */
  accountStop?(): Promise<AccountStop | null>
  /** The run's promise (absent or null: none — an older server; nothing is checked and only the old reports are sent). */
  promise?: () => WriterPromise | null
  /** How many replies the person has given the operator since they entrusted the plan (absent: none): what follows one is shown whole. */
  replies?: () => number
  /** The person's press for a `confirm: person` frame (absent or null: such a write is refused, never sent). */
  press?: () => WriterPress | null
  /**
   * A one-off plan's run: a target it did not name, as this writer saw the page send to it, taken by the server for the
   * person's press (null: not taken, an older server among them). Absent: this run keeps the targets it began with.
   */
  addFrame?: (request: BrowserFrameRequest) => Promise<WorkFrame | null>
  /** The one application this run sends (absent or null: none; its writes need no such say). */
  application?: () => WriterApplication | null
  /** The values the person gave or saw in the preview, by name: what names a field nobody declared on their card (`showAll`). */
  known?: ReadonlyArray<{ label: string; value: string }>
  /** The person's own values alone: the only ones a stopped send's card may show (`stoppedSendContents`). */
  said?: ReadonlyArray<{ label: string; value: string }>
  /** The person's own of them: one sent empty is named afterwards (`sentEmpty`). A value only seen in the preview is not: emptying it may be the task. */
  given?: ReadonlyArray<{ label: string; value: string }>
  /**
   * A one-off request's run: no reviewed Skill says what its writes hold, so what the AI entered is compared with `known`
   * before one leaves (`unseenFields`). Told how many fields the write has, the AI entered and are asked about (numbers only).
   */
  comparesEntered?: (n: { fields: number; entered: number; asked: number }) => void
  /**
   * The files this run put into the page, by the field each went into (attach-files.ts `approved`): a held write carrying
   * a file element is built from these copies (browser-attach.ts), and only for a `confirm: person` frame that declares the
   * field (or any field of an `anyFile` frame). Absent: a write carrying a file is refused, as before.
   */
  attachments?: () => ReadonlyMap<string, AttachedFile>
  /**
   * The caller looks at the page after a send and says what it showed (`look`). A success the site answered is then told
   * to the server, the card and the operator only after that look: a login that ran out at the send answers with a
   * success of its own (its sign-in page, or a redirect to an address that shows it), and that is `unknown`, never done.
   * Called when the page makes its next write before that look: the page that made the send, as it is now.
   * Absent: the answer's number alone decides.
   */
  lookedAfter?: (page: HeldWritePage | undefined) => Promise<AfterSendLook>
  /**
   * A run under test (事前テスト): the first held write that fits a frame is handed here — its frame, its shape and the
   * promise's check (digests) — for the server's judgment, and is **never sent** (no permit, no press, no card question);
   * the run then sends nothing more. `local`: the app's own check refused it first (the site's account is not the one the
   * work began with, as a real run would refuse it), so the server is not asked. Absent: a real run.
   */
  trial?: (q: { frame: number; request: BrowserFramePermitRequest; check?: BrowserPermitCheck } | { frame: number; local: AccountStop }) => Promise<void>
  now?: () => number
  monoMs?: () => number
}

const PERMIT_MAX_MS = 5000
/** The request as a target of its own: its method, path and the `_method` the site acts on. */
const unplannedOf = (shape: HeldWriteShape): BrowserFrameRequest => {
  const acts = shape.fields.get('_method')?.[0]
  return { method: shape.method, path: shape.path, fields: acts === undefined ? {} : { _method: acts } }
}
const sameTarget = (f: Pick<WorkFrame, 'method' | 'path' | 'query' | 'fields'>, r: BrowserFrameRequest): boolean =>
  f.method === r.method && f.path === r.path && f.query === null && f.fields._method === r.fields._method
/** Whether the held write itself carried this value (any body field's value, a segment of its path or a word of its query). */
const sentCarries = (shape: HeldWriteShape, value: string): boolean =>
  shape.path.split('/').includes(value) || (shape.query !== null && shape.query.split(/[&=]/).includes(value))
  || [...shape.fields.values()].some(values => values.includes(value))
const REPORT_TRIES = 3
/** An answer that is a page with a password field. */
const ASKS_PASSWORD_RE = /<input\b[^>]*\btype\s*=\s*["']?password\b/i
const isPermit = (v: unknown): v is BrowserFramePermit => {
  const p = v as Record<string, unknown> | null
  return !!p && Number.isSafeInteger(p.write) && (p.write as number) > 0 && Number.isSafeInteger(p.frame) && typeof p.validMs === 'number' && Number.isFinite(p.validMs)
}
/** The permit refusals that mean the run is over (nothing more can be permitted in it). */
const RUN_OVER = new Set(['BROWSER_RUN_ENDED', 'BROWSER_RUN_AFTER_UNKNOWN', 'BROWSER_RUN_NOT_APPROVED', 'BROWSER_FRAME_RUN_NOT_FOUND', 'BROWSER_NOT_ALLOWED', 'BROWSER_AI_STOPPED', 'BROWSER_TYPE_NOT_GRANTED', 'BROWSER_SKILL_CHANGED', 'BROWSER_DEVICE_ELSEWHERE', 'BROWSER_PROMISE_REQUIRED'])

export function createFrameWriter(deps: FrameWriterDeps) {
  const now = deps.now ?? Date.now
  const monoMs = deps.monoMs ?? (() => performance.now())
  const records: FrameWriteRecord[] = []
  const accountStop = async (): Promise<AccountStop | null> => (deps.accountStop ? deps.accountStop().catch(() => 'account-unread' as const) : null)
  const log: BrowserRunWriteStep[] = []
  let chain: Promise<unknown> = Promise.resolve()
  let closed = false
  /** Why nothing more is sent in this run, or null. In doubt (a write may have been sent without an answer, or its result could not be recorded) stands over the account, whichever came first. */
  let halted: WriterHalt | null = null
  const halt = (why: WriterHalt) => { if (halted === null || why === 'in-doubt') halted = why }
  /** The server said the run is over (ended, refused by the gate). */
  let over = false
  /**
   * The window's DevTools connection went while a write was held (independent review of #856): Chromium may have let the
   * page's original go out on its own, so a held write is never sent and is told `unknown`, never `not_sent`.
   */
  let originalMayHaveGone = false
  /** The same, of a write nobody had handed over yet: it has no record at all. */
  let leftUnrecorded = false
  /** `abandon` ran: what was held is kept as unknown and the run is over (the end of the run need not wait again). */
  let gaveUp = false
  /** A write the page made of a `fill` is not known to be with the site, whatever the reason: the surest word of them. */
  let fillLost: BrowserFillLost | null = null
  /** The writes of a `fill` that left. */
  const leftOfFill: Held[] = []
  /** What this run made, by the frame that made it: only ids the server recorded (the same answers its permits read). */
  const made = new Map<number, Set<string>>()
  /** Frames a later frame's `{made:<n>}` refers to: only their done writes report what they made. */
  const makers = new Set(deps.frames.map(f => browserMadeFrom(f.path)).filter((n): n is number => n !== null))
  /** Each frame's units when this run began: how many this run itself has taken since (`thisTime` is of this run alone). */
  const leftAtStart = new Map(deps.frames.map(f => [f.frame, f.left]))
  /** Writes of each frame proven not saved after the site refused them: they do not spend this time's count. */
  const unsaved = new Map<number, number>()

  /** Every id this run's done writes made, as the server recorded it (the promise's "a target this run made"). */
  const madeAll = new Set<string>()
  /** The rows of the last write that reached the site, when it took it: what a card with nothing of its own to show tells. */
  let lastSent: PressCardItem[] | null = null
  /** What each write this run got through looked like to the person: its target, its card's rows and its files' contents. */
  const sentCards = new Set<string>()
  /** What the person let go though it was not shown to them before (`UnseenField.id`). */
  const settled = new Set<string>()
  /** What the done sends left empty of the given values. */
  let sentEmpty: SentEmpty = { empty: new Map(), carried: new Set() }
  /** Held writes waiting for the person's answer on the card (no permit asked yet). */
  let asking = 0
  /** The writes the person said not to send again: a page that tries again does not bring the card back. */
  const declined = new Set<string>()
  /** When the last question on the card was answered (`performance.now()`; 0: none yet): the send after it starts its own wait. */
  let askEnded = 0

  /** The frames `askSend` added. */
  const asked = new Set<number>()
  /** Held writes the operator may put before the person, by their number in `seen`. */
  const askable = (): number[] => (!deps.addFrame || closed || halted || over || asked.size >= ASK_SEND_MAX || (deps.thisTime?.() ?? null) !== null ? []
    : records.flatMap((r, i) => (r.unplanned && !deps.frames.some(f => asked.has(f.frame) && sameTarget(f, r.unplanned!)) ? [i + 1] : [])))
  /**
   * The operator's `ask_send`: the target of that held write — as this writer read it, never the operator's words — added
   * to the run. It lets nothing go: the page's next try is held as any write, and goes only with the person's press of it.
   */
  const askSend = async (n: number): Promise<boolean> => {
    if (!askable().includes(n)) return false
    const request = records[n - 1].unplanned as BrowserFrameRequest
    const frame = await deps.addFrame?.(request).catch(() => null) ?? null
    // Only what was asked for, waiting for the person: anything else of the server is not used.
    if (!frame || frame.confirm !== 'person' || !frame.showAll || frame.left !== 1 || !sameTarget(frame, request) || deps.frames.some(f => f.frame === frame.frame)) return false
    deps.frames.push(frame)
    leftAtStart.set(frame.frame, frame.left)
    asked.add(frame.frame)
    return true
  }

  /** One held write from the moment it is held until its outcome is kept (once: `abandon` may keep it first). */
  /** `write` / `permittedAt`: its permit once given, so a write given up as unknown can still be answered about on the card. */
  interface Held { method: string; path: string; line: string; frame: number | null; recorded: boolean; write: number | null; permittedAt: string | null; afterAction: number; ofFill: boolean; asking: boolean; nth: number; pressed?: string; page?: HeldWritePage; contents?: string }
  type Kept = Omit<FrameWriteRecord, 'frame' | 'afterAction' | 'why' | 'pressed'> & { why?: WorkWriteWhy }
  const pending = new Set<Held>()
  /** The replies whose following write the person was shown and let go. */
  let repliesShown = 0
  /** A write the site answered with success, not told yet: the page after it was not looked at (`lookedAfter`). */
  let unseen: ((shown: AfterSendLook) => Promise<void>) | null = null
  let unseenHeld: Held | null = null
  /** A look at the page begins: what it shows is said of the send answered before it, once (one answered meanwhile waits for the next). Asked of the page that made the send. */
  function look(): (shown: AfterSendLook | ((page: HeldWritePage | undefined) => Promise<AfterSendLook>)) => Promise<void> {
    const mine = unseen
    const page = unseenHeld?.page
    return async (shown) => {
      if (!mine || unseen !== mine) return
      const seen = typeof shown === 'function' ? await shown(page).catch((): AfterSendLook => 'unread') : shown
      if (unseen !== mine) return
      unseen = null
      await mine(seen)
    }
  }
  /** The place (`Held.nth`) of each kept write, beside `records`. */
  const keptNth: number[] = []
  /** Every write held in this run (a write that came and went between two looks still counts). */
  let heldSoFar = 0

  const keepRecord = (h: Held, r: Kept, outcome: BrowserRunWriteOutcome) => {
    pending.delete(h)
    if (h.recorded) return
    h.recorded = true
    if (h.ofFill && outcome !== 'refused' && outcome !== 'not-sent') leftOfFill.push(h)
    if (h.ofFill && outcome !== 'done') {
      // One that fits a frame is a save the plan is about; any other may have nothing to do with the fields.
      const why = r.why === 'fill-once' ? 'kept-back' : r.why === 'used-up' || (h.frame !== null && (outcome === 'refused' || outcome === 'not-sent')) ? 'unsent' : 'unsure'
      if (fillLost !== 'kept-back' && (fillLost !== 'unsent' || why === 'kept-back')) fillLost = why
    }
    // In the order the page made them: a send told after its page was looked at stands before the writes that followed it.
    const at = keptNth.filter(n => n < h.nth).length
    keptNth.splice(at, 0, h.nth)
    // Stopped by the app, not by the person's own answer (or a test): their card says what it held.
    const stoppedByApp = (outcome === 'refused' || outcome === 'not-sent') && !(r.why && STOPPED_BY_PERSON.includes(r.why))
    records.splice(at, 0, { ...r, ...(stoppedByApp && h.contents ? { contents: h.contents } : {}), frame: h.frame, afterAction: h.afterAction, why: r.why ?? null, ...(h.pressed ? { pressed: h.pressed } : {}) })
    if (log.length < 60) log.splice(at, 0, workWriteLogStep({ after: deps.stepsSoFar(), frame: h.frame, method: h.method, path: h.path, host: deps.host, outcome }))
  }

  /** The report, sent at most 3 times with the same body; true once the server recorded it. */
  async function report(write: number, result: 'done' | 'not_sent' | 'unknown' | 'refused', reason?: string, created?: string, checked?: 'unchanged'): Promise<boolean> {
    for (let i = 0; i < REPORT_TRIES; i++) {
      const a = await deps.api.frameReport(deps.companyId, deps.runId, { write, result, ...(reason ? { reason } : {}), ...(created !== undefined ? { created } : {}), ...(checked ? { checked } : {}) }).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
      if (a.kind === 'ok') return true
      if (a.kind === 'refused') return false
    }
    return false
  }

  /**
   * The frame choice with this time's count applied as each frame's remaining number: a frame it does not name has none,
   * and a write proven unsaved gives its number back. The frame handed on is the run's own, whose units the permit counts down.
   */
  const pickThisTime = (shape: HeldWriteShape): ReturnType<typeof pickFrame> => {
    const thisTime = deps.thisTime?.() ?? null
    if (thisTime === null) return pickFrame(deps.frames, shape, made)
    const frames = deps.frames.map(f => {
      const allowed = thisTime.find(t => t.frame === f.frame)?.times ?? 0
      const spent = Math.max(0, (leftAtStart.get(f.frame) ?? f.left) - f.left - (unsaved.get(f.frame) ?? 0))
      return { ...f, left: Math.min(f.left, Math.max(0, allowed - spent)) }
    })
    const picked = pickFrame(frames, shape, made)
    if ('mismatch' in picked) return picked
    return { frame: deps.frames.find(f => f.frame === picked.frame.frame)!, request: picked.request }
  }

  async function decide(held: HeldPageWrite, h: Held): Promise<HeldPageWriteAnswer> {
    const fail: HeldPageWriteAnswer = { kind: 'fail' }
    const keep = (r: Kept, outcome: BrowserRunWriteOutcome) => keepRecord(h, r, outcome)
    // A write carrying a file the page holds on disk (only the run's stand-in can be one): built from the copy the run read,
    // its fields read from the text parts. Fields any `confirm: person` frame declares may carry one here; the frame it fits
    // is checked below. Anything else about it: refused as a file (or unreadable), never sent.
    let built: Extract<AssembledBody, { ok: true }> | null = null
    let readable: HeldBody = held.body
    if (held.body.kind === 'parts') {
      const declared: Record<string, string> = {}
      for (const f of deps.frames) if (f.confirm === 'person' && f.files) Object.assign(declared, f.files)
      // A run started for files (the server's word): no field was declared, so the page's own name for it stands.
      const anyField = deps.frames.some(f => f.anyFile)
      const a = assembleHeldParts({ contentType: held.contentType, parts: held.body.parts, declared, anyField, approved: new Map(deps.attachments?.() ?? []) })
      // Not built: the parts themselves are read (the core refuses them as a file), or the body is unreadable.
      if (a.ok) { built = a; readable = { kind: 'text', text: a.fieldsText } } else if (a.problem === 'unreadable') readable = { kind: 'unreadable' }
    }
    const shapeOf = readHeldWrite({ method: held.method, url: held.url, host: deps.host, contentType: held.contentType, body: readable })
    // Stopped, halted, over, abandoned: nothing is sent (the page sees a failure).
    if (closed || halted || over || !deps.going()) {
      keep({ line: h.line, outcome: originalMayHaveGone ? 'unknown' : 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'run-over' }, originalMayHaveGone ? 'unknown' : 'not-sent')
      return fail
    }
    // A file, an unreadable body, another host, `_method` twice: refused, never asked for.
    if (!shapeOf.ok) {
      const why: WorkWriteWhy = shapeOf.problem === 'host' ? 'other-host' : shapeOf.problem === 'file' ? 'file' : 'unreadable'
      keep({ line: h.line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why }, 'refused')
      return fail
    }
    const shape = shapeOf.shape
    h.contents = stoppedSendContents(shape, deps.said ?? []) ?? undefined
    h.method = shape.method
    h.path = shape.path
    // Outside every frame (an autosave, another target, a frame used up): refused, never asked for.
    let picked = pickThisTime(shape)
    // The page goes on with a write that could be sent before the last send was looked at: looked at now, for the server
    // takes one write at a time. A sign-in page: this one is not sent. Unreadable (the page is moving on): told as the
    // site answered. A write no frame fits is refused below and says nothing of the last send, which waits for its look.
    if (unseen && deps.lookedAfter && (!('mismatch' in picked) || picked.mismatch === 'made')) {
      const lookedAfter = deps.lookedAfter
      await look()(async page => { const shown = await lookedAfter(page).catch((): AfterSendLook => 'unread'); return shown === 'unread' ? 'page' : shown })
      if (closed || halted || over || !deps.going()) {
        keep({ line: h.line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'run-over' }, 'not-sent')
        return fail
      }
      picked = pickThisTime(shape)
    }
    if ('mismatch' in picked) {
      const why: WorkWriteWhy = picked.mismatch === 'used-up' ? 'used-up' : picked.mismatch === 'made' ? 'not-made-here' : 'outside-frames'
      keep({ line: workRefusedWriteLine(shape.method, held.url, deps.host, picked.differs), outcome: 'refused', status: null, sent: null, path: null, answerText: null, why, ...(why === 'outside-frames' && shape.query === null ? { unplanned: unplannedOf(shape) } : {}) }, 'refused')
      return fail
    }
    const { frame, request } = picked
    const line = workWriteLine(frame.method, frame.path, frame.query)
    h.line = line
    h.frame = frame.frame
    // Between two of a `fill`'s fields the page does not wait for its own last save, as it does between two answers: a second
    // one to the same target may make the same thing twice. Only the first of the fill leaves; the rest is told as not saved.
    // The same target: the same frame, or the same method and address (two frames may fit one address).
    if (h.ofFill && leftOfFill.some(w => w.afterAction === h.afterAction && (w.frame === h.frame || (w.method === h.method && w.path === h.path)))) {
      keep({ line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'fill-once' }, 'not-sent')
      return fail
    }
    // A file goes only with the person's press, to a field this very frame declares or a frame that takes any (the server
    // asks the same).
    const own = (o: Readonly<Record<string, string>> | undefined, k: string) => o !== undefined && Object.prototype.hasOwnProperty.call(o, k)
    if (built && (frame.confirm !== 'person' || !(frame.anyFile || built.files.every(f => own(frame.files, f.field))))) {
      keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: 'file' }, 'refused')
      return fail
    }
    const files = built && built.files.length > 0 ? Object.fromEntries(built.files.map(f => [f.field, `sha256:${f.file.sha256}`])) : null
    // 事前テスト: this is the write the test runs to. The server judges it as a permit would; it never leaves, and the run
    // ends here (nothing more is held for sending). The promise's check goes with it (an unreadable one: none, so refused).
    if (deps.trial) {
      over = true
      // The site's account, as a real run asks it right before a permit (Codex review): another one is a refusal of its own.
      const notTheSame = await accountStop()
      if (notTheSame) {
        await deps.trial({ frame: frame.frame, local: notTheSame }).catch(() => {})
        keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: notTheSame }, 'refused')
        return fail
      }
      const promise = deps.promise?.() ?? null
      const c = promise ? promiseCheckOf(frame, shape, promise.digest) : null
      await deps.trial({ frame: frame.frame, request, ...(c ? { check: c } : {}) }).catch(() => {})
      keep({ line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'trial' }, 'not-sent')
      return fail
    }
    // The site's account (a Skill's `account_marker`): asked before the person is asked anything for this write (a question
    // or a press that would be refused anyway is not asked for: owner 12-23, fewer presses), again after the read before it,
    // and once more inside the permit's `ready` (it may change while a card waits). Another account or none readable (told apart): this
    // write is refused and nothing more of the run is sent.
    const otherAccount = async () => {
      const why = await accountStop()
      if (!why) return false
      halt(why)
      keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why }, 'refused')
      return true
    }
    if (await otherAccount()) return fail
    /** The page as the AI filled it, for the person's card alone: asked by the wiring right before the card goes up. */
    const pictured = held.page?.picture ? { picture: () => held.page!.picture!(new Set(sentUnder(shape).keys())) } : {}
    // The run's promise: the core's rule before any permit (the server asks the same with the check this write carries).
    const promise = deps.promise?.() ?? null
    const replied = deps.replies?.() ?? 0
    let check: BrowserPermitCheck | undefined
    if (promise) {
      const c = promiseCheckOf(frame, shape, promise.digest)
      if (!c) {
        keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: 'unreadable' }, 'refused')
        return fail
      }
      const spent = new Set<string>()
      const verdictNow = () => browserPromiseVerdict({ frameIdx: frame.frame, frame, path: shape.path, check: c, promise: promise.state(), made: madeAll, spent })
      let verdict = verdictNow()
      if (verdict.kind === 'broken') {
        keep({ line: workBrokenWriteLine(line, frame, verdict, Object.keys(c.fields)), outcome: 'refused', status: null, sent: null, path: null, target: browserWriteTarget(request), answerText: null, why: 'outside-promise' }, 'refused')
        const holder = deps.application?.()
        if (holder?.broke) holder.broke({ frame, shape, choices: await choicesOf(held.page) ?? undefined })
        return fail
      }
      // The first write after a reply to the operator: every field it carries is shown, whatever the plan said. Counted
      // when this write is read, so a reply given while its card is up is not taken for shown by it.
      const afterReply = replied > repliesShown && frame.confirm !== 'person'
      // Every field of a write they send themselves is on its card already.
      const compares = frame.confirm === 'person' ? undefined : deps.comparesEntered ?? (replied > 0 ? () => {} : undefined)
      const entered = compares ? await held.page?.entered?.().catch(() => null) ?? null : []
      const names = entered && entered.length > 0 ? await held.page?.headings().catch(() => null) ?? null : null
      const unseen = compares ? unseenFields({
        entered: entered?.map(e => ({ ...e, heading: (e.how !== 'ticked' && names?.get(e.name)?.heading) || e.heading })) ?? null,
        shape, known: deps.known ?? [], fixed: frame.fields, settled,
      }) : []
      compares?.({ fields: Object.keys(c.fields).length, entered: entered?.length ?? 0, asked: unseen.length })
      for (const v of compares ? typedAndSent(entered ?? [], shape) : []) spent.add(promise.digest(v))
      verdict = verdictNow()
      const whole = afterReply ? pressCardItems({ ...frame, showAll: true }, shape, deps.known, await held.page?.headings().catch(() => null) ?? null) : []
      if (whole === null || pressHidesValue(whole)) {
        keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: 'not-all-shown' }, 'refused')
        return fail
      }
      if (verdict.kind === 'ask' || unseen.length > 0 || afterReply) {
        const outside = verdict.kind === 'ask' ? verdict : { fields: [], targets: [], values: [] }
        // Asked once on the card while the page's request waits (no permit yet); only the person's 「書いてよい」 goes on.
        const segments = browserPathSegments(shape.path)
        const askValues = outside.values.map(f => [f, (shape.fields.get(f) ?? []).map(browserValueText).join('、')] as const)
        // As the ［申請する］ card: what the person reads is what is sent — a name or value with a character that hides or
        // turns text around is refused, never asked about (review of #1651).
        const showable = !unseen.some(u => u.secret) && [...outside.fields, ...outside.targets.map(i => segments[i] ?? ''), ...askValues.flat(), ...unseen.flatMap(u => [u.label, u.value])].every(pressValueShowable)
        if (!showable) {
          keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: 'unreadable' }, 'refused')
          return fail
        }
        const items = [
          ...(held.page?.siteWindow ? [CW.askFromSiteWindow] : []),
          // The person's card only: names and values of the page's own write (never the consultation AI, a log or the server).
          ...outside.fields.map(CW.askField),
          ...outside.targets.map(i => CW.askTarget(segments[i] ?? '')),
          ...askValues.map(([f, v]) => CW.askValue(f, v)),
        ]
        const addition: BrowserRunPromiseAddition | null = verdict.kind === 'kept' ? null : {
          frame: frame.frame, fields: outside.fields, targets: outside.targets.map(i => c.segments[i] as string),
          binds: outside.values.map(f => ({ field: f, digest: c.fields[f] })),
        }
        h.asking = true
        asking++
        const answer = await promise.ask({ frame: frame.frame, ...workWaitingLine(frame), items, addition, ...(afterReply ? { afterReply: true as const } : {}), ...(whole.length > 0 ? { unseen: whole.map(({ label, value, sent }) => ({ label, shown: null, value: sent ?? value })), ...pictured } : unseen.length > 0 ? { unseen: unseen.map(({ label, shown, value }) => ({ label, shown, value })), ...pictured } : {}) }).catch(() => 'failed' as const)
        const allowed = answer === 'allowed'
        asking--
        askEnded = performance.now()
        h.asking = false
        if (closed || halted || over || !deps.going()) {
          keep({ line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'run-over' }, 'not-sent')
          return fail
        }
        if (allowed) for (const u of unseen) settled.add(u.id)
        if (allowed && afterReply) repliesShown = Math.max(repliesShown, replied)
        verdict = allowed ? verdictNow() : verdict
        if (!allowed || verdict.kind !== 'kept') {
          // The person's 「書かない」 is said so; a 「書いてよい」 the server did not take is no permit (never "the person said no").
          keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: answer === 'failed' ? 'no-permit' : 'not-allowed' }, 'refused')
          return fail
        }
      }
      check = c
    }
    // A write the person sends from ACB (`confirm: person`): the held write registered, the card shown and the person's
    // ［申請する］ taken by the server, before any permit; the permit then names that press with the fingerprint made again
    // from the write held now. A press the card's wait counts as a question (the send's own wait does not run meanwhile).
    let pressRef: { seq: number; fingerprint: string } | undefined
    const pressPort = frame.confirm === 'person' ? (deps.press?.() ?? null) : null
    const holder = deps.application?.() ?? null
    // The company marked it for a list (the server asks again at the permit): the list's own card and press stand here.
    const byList = holder !== null && frame.listed === true && frame.files === undefined
    let headings: ReadonlyMap<string, BrowserFieldHeading> | null = null
    let attached: PressCardItem[] = []
    let cardSeen: string | null = null
    /** The card a write the person sends was asked with: what a card that asks to send it again shows, files and all. */
    let firstAsk: PressAsk | null = null
    if (frame.confirm === 'person') {
      const fingerprint = pressPort && !byList ? heldFingerprint(held, d => pressPort.sha256Hex(d), built?.body) : null
      if (frame.showAll && held.page) {
        // Part of the question: nothing may have been sent, whatever ends the run meanwhile.
        h.asking = true
        asking++
        headings = await held.page.headings().catch(() => null)
        asking--
        askEnded = performance.now()
        h.asking = false
        if (closed || halted || over || !deps.going()) {
          keep({ line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'run-over' }, 'not-sent')
          return fail
        }
      }
      const fields = pressCardItems(frame, shape, deps.known, headings)
      // Each file under the target's heading for its field: its name, size, folder and date (and who may read it, when
      // only some may). A name the card cannot show as it is (a character that hides or turns text) is refused.
      // The declaration's heading for the field, else what the page calls it (only words the card can show).
      const fieldHeading = (name: string): string => {
        const declared = frame.files && own(frame.files, name) ? frame.files[name] : headings?.get(name)?.heading
        return declared && pressValueShowable(declared) ? declared : ATTACH_FIELD_HEADING
      }
      const moved = (f: { field: string; putAt?: string }) => (f.putAt === undefined ? undefined : attachMovedLine(f.field.length <= 60 && pressValueShowable(f.field) ? f.field : null, f.putAt))
      const fileRows = (built?.files ?? []).map(f => (pressValueShowable(f.file.name) && pressValueShowable(f.file.folder) ? attachCardItem(fieldHeading(f.field), f.file, frame.anyFile, moved(f)) : null))
      const rows = fields === null || fileRows.some(r => r === null) ? null : [...fields, ...(fileRows as PressCardItem[])]
      attached = fileRows.flatMap(x => (x === null ? [] : [x]))
      // Nobody approved an added target's address: its card claims no action (the method does not say what the site does
      // there), shows nothing but this write's own content and opens the address.
      const unplanned = asked.has(frame.frame)
      const verb = unplanned ? CW.pressUnplannedVerb : frame.button ?? BROWSER_CONFIRM_BUTTON_DEFAULT
      const shown = rows === null ? null : unplanned ? pressAlone(rows) : frame.showAll ? pressWithEarlier(rows, lastSent) : rows
      // A work that carries files, and nothing of them in this send (a drop the page ignored, a file it turned into text):
      // said, so the press is not taken for one that attaches it. First, so it is not read as part of what was sent
      // before (which may name the file); added after the rows are composed: it is no field of the page's.
      const items = shown && deps.attachments && attached.length === 0 ? [{ label: ATTACH_FIELD_HEADING, value: ATTACH_NONE_LINE, byAi: false }, ...shown] : shown
      // Nothing to show, or a value the person would not see: never pressed.
      if (rows !== null && (items === null || pressHidesValue(items))) {
        keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: items === null ? 'nothing-to-show' : 'not-all-shown' }, 'refused')
        return fail
      }
      // Without the run's promise nothing checked that every field is explained (the card would leave some out): refused,
      // as is a value the card cannot show as it is sent.
      if (!promise || items === null || (!byList && (!pressPort || fingerprint === null)) || (byList && frame.showAll && headings === null)) {
        keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: (pressPort || byList) && promise ? 'unreadable' : 'no-permit' }, 'refused')
        return fail
      }
      cardSeen = JSON.stringify([shape.method, shape.path, shape.query, (rows ?? []).map(r => [r.label, r.value]), (built?.files ?? []).map(f => f.file.sha256)])
      if (!byList && pressPort && fingerprint !== null) {
      h.asking = true
      asking++
      const answer = await pressPort.ask(firstAsk = { frame: frame.frame, ...workWaitingLine(frame), ...(unplanned ? { does: verb, unplanned: true as const } : {}), ...(sentCards.has(cardSeen) ? { again: true as const } : {}), items: held.page?.siteWindow ? [{ label: CW.pressFrom, value: CW.pressFromSiteWindow, byAi: false }, ...items] : items, verb, fingerprint, request, ...(held.page ? { page: held.page } : {}), ...pictured, ...(built?.files.some(f => f.file.kept || f.file.view) ? { kept: built.files.flatMap(f => (f.file.kept || f.file.view ? [f.file] : [])) } : {}) })
        .catch(() => ({ kind: 'failed' as const }))
      asking--
      askEnded = performance.now()
      h.asking = false
      if (closed || halted || over || !deps.going()) {
        keep({ line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'run-over' }, 'not-sent')
        return fail
      }
      if (answer.kind !== 'pressed') {
        // Their ［やめる］ holds for the rest of the run: a page that tries again does not bring the card back.
        if (asked.has(frame.frame)) frame.left = 0
        keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: answer.kind === 'denied' ? 'not-pressed' : 'no-permit' }, 'refused')
        return fail
      }
      pressRef = { seq: answer.seq, fingerprint }
      repliesShown = Math.max(repliesShown, replied)
      h.pressed = answer.verb ?? verb
      }
    }
    // A run for one application: only a write the application's holder lets go, named in the permit.
    let application: { id: string; page: number; part: string } | undefined
    let choices: PageChoices | null = null
    if (holder) {
      h.asking = true
      asking++
      choices = await choicesOf(held.page)
      // Without the promise nothing checked what it holds; and it is the member's one press, never a second one here.
      const answer = check && !pressRef ? await holder.let({ frame, shape, line, ...(headings ? { headings } : {}), ...(choices ? { choices } : {}) }).catch(() => ({ why: 'no-permit' as const })) : { why: 'no-permit' as const }
      asking--
      askEnded = performance.now()
      h.asking = false
      if ('id' in answer) application = { id: answer.id, page: 1, part: answer.part }
      if (!application || closed || halted || over || !deps.going()) {
        const why = 'why' in answer ? answer.why : 'run-over'
        keep({ line, outcome: 'why' in answer ? 'refused' : 'not-sent', status: null, sent: null, path: null, target: browserWriteTarget(request), answerText: null, why }, 'why' in answer ? 'refused' : 'not-sent')
        return fail
      }
    }
    // What the run promised for this frame's bound fields, as this write carries them (the card's read-back compares with it).
    const promised = promise && frame.bind ? Object.fromEntries(Object.keys(frame.bind).map(k => [k, (shape.fields.get(k) ?? [''])[0]])) : null
    // Read off the page that sends it, for a later card that may have only this to show.
    let told: PressCardItem[] | null = null
    if (deps.frames.some(f => f.showAll && f.left > (f === frame ? 1 : 0))) {
      headings ??= (await held.page?.headings().catch(() => null)) ?? null
      const rows = pressCardItems({ path: frame.path, query: frame.query, showAll: true }, shape, deps.known, headings)
      told = rows && [...rows, ...attached]
    }
    // Its own names of its fields, where it leaves one empty and the person sees it on no card before it goes.
    const unseenEmpty = !pressRef && !byList && (deps.given?.length ?? 0) > 0 && leavesEmpty(shape)
    if (unseenEmpty) headings ??= (await held.page?.headings().catch(() => null)) ?? new Map()
    if (deps.readBefore) await deps.readBefore(shape.path).catch(() => {})
    if (await otherAccount()) return fail
    let permit: BrowserFramePermit | null = null
    /** The account kept it back inside `ready`, before any permit. */
    let keptBack: AccountStop | null = null
    /** The server refused the permit: this record's work already sent here. */
    /** The refusals of a permit that have words of their own. */
    let refusedAs: 'sent-before' | 'step-only' | null = null
    /** The words and values of its choices were not the same any more, or did not answer. */
    let choicesDiffer = false
    const sameChoices = async (): Promise<boolean> => {
      const now = await choicesOf(held.page)
      choicesDiffer = !choices || !now || !choicesAgree(shape.fields, choices, now)
      return !choicesDiffer
    }
    let askedMono = 0
    let askedWall = 0
    const attempt = () => held.send({
      stopped: () => deps.stopped(),
      // The permit, after the write session is prepared (its seconds never eat into the permit's 5).
      ready: async () => {
        if (closed || halted || over || !deps.going()) return false
        keptBack = await accountStop()
        if (keptBack) { halt(keptBack); return false }
        // Once before the permit, which uses up a unit, and once more after it.
        if (application && !(await sameChoices())) return false
        askedMono = monoMs()
        askedWall = now()
        // The press's fingerprint made again from the write held now (never the one the card was made from).
        let press: { seq: number; fingerprint: string } | undefined
        if (pressRef) {
          // Any press: a `confirm: person` write's, or the one that sends again.
          const port = deps.press?.() ?? null
          const fpNow = port ? heldFingerprint(held, d => port.sha256Hex(d), built?.body) : null
          if (fpNow === null || fpNow !== pressRef.fingerprint) return false
          press = { seq: pressRef.seq, fingerprint: fpNow }
        }
        const a = await deps.api.framePermit(deps.companyId, deps.runId, { frame: frame.frame, request, ...(check ? { check } : {}), ...(press ? { press } : {}), ...(files ? { files } : {}), ...(application ? { application } : {}) }).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        if (a.kind === 'refused' && a.code && RUN_OVER.has(a.code)) over = true
        refusedAs = a.kind !== 'refused' ? null : a.code === 'BROWSER_ALREADY_SENT' ? 'sent-before' : a.code === 'BROWSER_SKILL_STEP_ONLY' ? 'step-only' : null
        // A pressed write whose permit answer was lost: the press may be used up by a permit this app never saw. Nothing
        // more is sent in this run (never a second press for the same thing); the server's time makes its write unknown.
        if (press && a.kind === 'no-answer') halt('in-doubt')
        if (a.kind !== 'ok' || !isPermit(a.value) || a.value.frame !== frame.frame) return false
        permit = a.value
        h.write = a.value.write
        h.permittedAt = typeof a.value.permittedAt === 'string' ? a.value.permittedAt : null
        // The unit is the server's now (never given back, also when this write is not sent).
        frame.left = Math.max(0, frame.left - 1)
        return !application || await sameChoices()
      },
      // The last check, synchronously right before the request leaves: the permit still fresh on both clocks, the run going.
      beforeSend: () => {
        if (!permit || closed || halted || over || !deps.going()) return false
        const valid = Math.min(permit.validMs, PERMIT_MAX_MS)
        const mono = monoMs() - askedMono
        const wall = now() - askedWall
        return mono >= 0 && mono < valid && wall >= 0 && wall < valid
      },
    // A write carrying a file: the bytes built from the copy (what the fingerprint and the permit's `files` are made of).
    }, built?.body)
    /**
     * The permit said another work of this record already sent here: the person may send this one write again. Their press
     * is registered for exactly it, like every press; a list's row is not asked (one press is one write).
     */
    const pressAgain = async (): Promise<'pressed' | 'no' | 'denied'> => {
      const again = deps.press?.() ?? null
      // A `confirm: person` write pressed once already (where it goes was not declared) is asked again, as sent before.
      // A write carrying a file is only ever a `confirm: person` one (refused above otherwise): its first card shows it.
      if (!again || holder || declined.has(line)) return 'no'
      const fingerprint = heldFingerprint(held, d => again.sha256Hex(d), built?.body)
      if (fingerprint === null) return 'no'
      h.asking = true
      asking++
      try {
        // 「2回送ります」 of the first card is left off: the server counts every send, this run's too.
        let card: PressAsk | null = firstAsk
        if (card) card = { ...card, again: undefined }
        if (!card) {
          const rows = pressCardItems({ ...frame, showAll: true }, shape, deps.known, await held.page?.headings().catch(() => null) ?? null)
          if (!rows || pressHidesValue(rows)) return 'no'
          card = { frame: frame.frame, ...workWaitingLine(frame), items: held.page?.siteWindow ? [{ label: CW.pressFrom, value: CW.pressFromSiteWindow, byAi: false }, ...rows] : rows, verb: CW.resendVerb, fingerprint, request, ...(held.page ? { page: held.page } : {}), ...pictured }
        }
        const answer = await again.ask({ ...card, verb: CW.resendVerb, fingerprint, request, resend: true })
          .catch(() => ({ kind: 'failed' as const }))
        if (answer.kind === 'denied') declined.add(line)
        if (answer.kind !== 'pressed') return answer.kind === 'denied' ? 'denied' : 'no'
        pressRef = { seq: answer.seq, fingerprint }
        h.pressed = answer.verb ?? CW.resendVerb
        return 'pressed'
      } finally {
        asking--
        askEnded = performance.now()
        h.asking = false
      }
    }
    let outcome = await attempt()
    // Read through a function: the assignment is inside the permit's callback, which the compiler does not follow.
    const saidSentBefore = () => (refusedAs as string | null) === 'sent-before'
    if (!outcome.sent && saidSentBefore() && !closed && !halted && !over && deps.going()) {
      const again = await pressAgain()
      if (closed || halted || over || !deps.going()) {
        keep({ line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'run-over' }, 'not-sent')
        return fail
      }
      if (again === 'denied') {
        keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why: 'not-pressed' }, 'refused')
        return fail
      }
      if (again === 'pressed') {
        refusedAs = null
        outcome = await attempt()
      }
    }
    const permitted = permit as BrowserFramePermit | null
    if (!outcome.sent) {
      // Never left: told `not_sent` when a unit was taken (no permit: nothing to tell) — unless the page's original may
      // have gone out on its own (the window's DevTools connection went): then `unknown`.
      if (originalMayHaveGone) {
        halt('in-doubt')
        if (permitted) await report(permitted.write, 'unknown', 'context-changed')
        keep({ line, outcome: 'unknown', status: null, sent: sentFields(shape), sentWhole: sentBodyWhole(shape), path: shape.path, answerText: null, write: permitted?.write ?? null, permittedAt: permitted?.permittedAt ?? null }, 'unknown')
        return fail
      }
      if (permitted && !(await report(permitted.write, 'not_sent', 'permit-late'))) halt('in-doubt')
      const why = keptBack as AccountStop | null
      if (why) keep({ line, outcome: 'refused', status: null, sent: null, path: null, answerText: null, why }, 'refused')
      else keep({ line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: choicesDiffer ? 'choices-differ' : permitted ? 'stopped-before-send' : refusedAs ?? 'no-permit' }, 'not-sent')
      return fail
    }
    const write = (permitted as BrowserFramePermit | null)?.write ?? 0
    const ids = { write: permitted ? write : null, permittedAt: (permitted as BrowserFramePermit | null)?.permittedAt ?? null }
    const answer = outcome.answer
    if (!answer) {
      // It may have reached the site: unknown, the run sends nothing more, and it is never sent again.
      halt('in-doubt')
      await report(write, 'unknown', 'no-answer')
      keep({ line, outcome: 'unknown', status: null, sent: sentFields(shape), sentWhole: sentBodyWhole(shape), path: shape.path, answerText: null, ...ids }, 'unknown')
      return fail
    }
    // The core's one rule (browserWriteAnswerKind): 2xx / 3xx done (but a 3xx away); a 4xx that proves it was not taken → refused (the run
    // goes on: the page shows its error and a corrected try is a new write, its own permit and unit; nothing is resent
    // here); anything else → unknown, halted (the safe side).
    // A redirect away (another host, a sign-in page) is not done: its Location, read against the address the write went to.
    const location = (answer.headers ?? []).find(([k]) => k.toLowerCase() === 'location')?.[1] ?? null
    const kind = browserWriteAnswerKind(answer.status, { location: location === null ? null : absoluteFrom(location, held.url), host: deps.host })
    if (kind === 'unknown') halt('in-doubt')
    const tell = async (result: typeof kind, signedOut = false): Promise<void> => {
      lastSent = result === 'done' ? told : null
      if (result === 'done' && cardSeen !== null) sentCards.add(cardSeen)
      if (result === 'done') sentEmpty = sentEmptyAfter(sentEmpty, shape, deps.given ?? [], unseenEmpty ? headings : null)
      // What it made, when a later frame may write only to that (a done write of such a frame; none read → none kept) — and,
      // with the run's promise (a server that keeps ids of every frame), what any done write made: a target this run made. An
      // id the request itself carried (a body value or a path segment: an upsert, an id the caller chose) is not one the site
      // minted for this run — never reported (independent review).
      const named = result === 'done' && (makers.has(frame.frame) || promise) ? createdIdOf(answer.body) : null
      const createdNow = named !== null && !sentCarries(shape, named) ? named : undefined
      // The site's error proves nothing was saved only when the write's own address, read right before it, reads the same now.
      const refusal = result === 'refused'
        ? ((await deps.readAgain?.(shape.path, sentBodyWhole(shape) ? sentFields(shape) : null).catch(() => null)) === 'unchanged' ? 'unchanged' as const : 'unconfirmed' as const)
        : undefined
      const recorded = await report(write, result, result === 'unknown' ? 'other-state' : undefined, createdNow, refusal === 'unchanged' && promise ? 'unchanged' : undefined)
      // A result the server did not record: nothing more is sent in this run (the server's time-out makes it unknown).
      if (!recorded) halt('in-doubt')
      else if (createdNow !== undefined) {
        madeAll.add(createdNow)
        if (makers.has(frame.frame)) made.set(frame.frame, (made.get(frame.frame) ?? new Set()).add(createdNow))
      }
      // A refusal the server did not record is kept as unknown (an older server does not know `refused`: its run log would
      // refuse `site-refused` whole; independent review of #859) — the run is halted above anyway.
      const kept: BrowserRunWriteOutcome = result === 'refused' ? (recorded ? 'site-refused' : 'unknown') : result
      if (kept === 'site-refused' && refusal === 'unchanged') unsaved.set(frame.frame, (unsaved.get(frame.frame) ?? 0) + 1)
      keep({
        line, outcome: kept, status: result === 'done' ? null : answer.status, sent: sentFields(shape), sentWhole: sentBodyWhole(shape), path: shape.path, target: browserWriteTarget(request),
        answerText: result === 'done' ? answer.body : null, ...ids, ...(kept === 'site-refused' && refusal ? { refusal } : {}), ...(promised ? { promised } : {}), ...(signedOut ? { signedOut: true as const } : {}),
      }, kept)
    }
    // A success is told once the page after it was looked at (`lookedAfter`): the page needs this answer first.
    if (kind === 'done' && deps.lookedAfter) {
      pending.delete(h)
      unseenHeld = h
      unseen = shown => {
        // Nobody looked, or its window went with the send and the page looked at is another one: a login asked for shows in the site's answer only.
        const unlooked = shown === 'none' || (shown === 'page' && held.page?.gone() === true)
        const signIn = shown === 'sign-in' || (unlooked && ASKS_PASSWORD_RE.test(answer.body))
        if (!signIn && shown !== 'unread') return tell('done')
        halt('in-doubt')
        return tell('unknown', signIn)
      }
    } else await tell(kind)
    // The page gets the site's answer (its Set-Cookie never: the window drops it too), so its flow goes on.
    return { kind: 'fulfill', status: answer.status, headers: (answer.headers ?? []).filter(([k]) => !/^set-cookie2?$/i.test(k)), body: answer.bytes ?? new TextEncoder().encode(answer.body) }
  }

  return {
    /** The window's hold: queued behind the write before it (its result recorded first). */
    hold(held: HeldPageWrite): Promise<HeldPageWriteAnswer> {
      let path = '/'
      try { path = new URL(held.url).pathname } catch { /* kept as / */ }
      const h: Held = { method: held.method.toUpperCase(), path, line: workWriteLine(held.method.toUpperCase(), null), frame: null, recorded: false, write: null, permittedAt: null, afterAction: deps.actionsSoFar?.() ?? 0, ofFill: deps.lastWasFill?.() ?? false, asking: false, nth: heldSoFar, ...(held.page ? { page: held.page } : {}) }
      pending.add(h)
      heldSoFar++
      const next = chain.then(() => decide(held, h), () => decide(held, h))
      chain = next.catch(() => undefined)
      return next.catch((): HeldPageWriteAnswer => {
        keepRecord(h, { line: h.line, outcome: 'unknown', status: null, sent: null, path: null, answerText: null, write: h.write, permittedAt: h.permittedAt }, 'unknown')
        halt('in-doubt')
        return { kind: 'fail' }
      })
    },
    /** The run is over: every write held from now on (and every one still queued) fails; one on its way finishes. */
    close() { closed = true },
    /**
     * Given up on the writes still held (independent review of #856): the wait for the one on its way ran out, or the
     * window's DevTools connection went while one was held (`detached`: the page's original may have gone out on its own).
     * Every write held and not yet kept is kept as `unknown` now (the card, the AI's words and the run log say so), the run
     * is halted and closed — nothing more is sent; a held one not sent yet never will be.
     */
    abandon(why: 'timeout' | 'detached') {
      if (why === 'detached' && pending.size > 0) originalMayHaveGone = true
      else if (why === 'detached') leftUnrecorded = true
      closed = true
      gaveUp = true
      if (pending.size > 0) halt('in-doubt')
      // A write still waiting for the person's answer on the card has asked for no permit: it was never sent (unless the
      // page's original may have gone out on its own).
      for (const h of [...pending]) {
        if (h.asking && !originalMayHaveGone) keepRecord(h, { line: h.line, outcome: 'not-sent', status: null, sent: null, path: null, answerText: null, why: 'run-over' }, 'not-sent')
        else keepRecord(h, { line: h.line, outcome: 'unknown', status: null, sent: null, path: null, answerText: null, write: h.write, permittedAt: h.permittedAt }, 'unknown')
      }
    },
    /**
     * Until every write held so far is decided — also one the page makes while this waits (it joins the chain, so the
     * wait goes on until the chain stops growing).
     */
    idle: async (): Promise<void> => {
      for (;;) {
        const c = chain
        await c
        if (c === chain) return
      }
    },
    /** Writes held and not yet kept (on their way, or queued behind one): the operator is told they are being sent. */
    sending: () => pending.size,
    look,
    /** The site answered a send with success and the page after it was not looked at yet (`lookedAfter`). */
    unlooked: () => unseen !== null,
    /** Held writes waiting for the person's answer on the card (the wait for them is the card's, not the 45 s of a send). */
    asking: () => asking,
    /** When the last question on the card was answered (0: none): what comes after it is not counted from before it. */
    askEnded: () => askEnded,
    /** How many writes were held in this run so far (activity, also of one already decided). */
    heldCount: () => heldSoFar,
    /**
     * Every write held so far as the operator is told of it: the kept ones in order, then the ones being sent — the frame
     * (once matched), the action it followed, the outcome or `sending`, a refusal's fixed reason. No value, path or text.
     */
    seen: (): WorkWriteSeen[] => [
      ...records.map(r => ({ state: r.outcome, frame: r.frame, afterAction: r.afterAction, why: r.why, ...(r.pressed ? { pressed: r.pressed } : {}) })),
      ...[...pending, ...(unseen && unseenHeld ? [unseenHeld] : [])].map(h => ({ state: 'sending' as const, frame: h.frame, afterAction: h.afterAction, why: null, ...(h.pressed ? { pressed: h.pressed } : {}) })),
    ],
    gaveUp: () => gaveUp,
    /** The given values this run sent empty and never sent anywhere, by name (`sentEmptyAfter`). */
    sentEmpty: () => sentEmptyNames(sentEmpty),
    fillLost: () => fillLost,
    /** The window lost the page while a write of it may have gone out that is in no record here. */
    leftUnrecorded: () => leftUnrecorded,
    /** Why nothing more is sent in this run, or null. The account's word only while everything on record was kept back before it left. */
    halted: (): WriterHalt | null => (halted === null || (allKeptBack(records.map(r => r.outcome)) && !unseen && !leftUnrecorded) ? halted : 'in-doubt'),
    records: () => records.slice(),
    log: () => log.slice(),
    askable, askSend,
    /** A frame's remaining units (for the operator's material). */
    frames: () => deps.frames.map(f => ({ ...f })),
  }
}

export type FrameWriter = ReturnType<typeof createFrameWriter>
