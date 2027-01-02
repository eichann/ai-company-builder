/**
 * Writes within frames, the app's half (redesign step ⑤b; agent-browser.md "Writes within frames, in the app"; design memo
 * §3 I3 / I4 / I6 / I7 / I8, §6-1, §6-2, §9 bugs 1 / 3 / 4). The operator AI operates a registered domain freely and may
 * press 「保存」: each write its page makes is **held** by the window, read here (method, path, the body's fields), matched
 * to one of the run's frames with the core's one rule (`browserFrameMismatch`), sent once by main under the server's
 * permit, and its answer handed back to the page. Pure: main's wiring (electron/features/browser/work.ts,
 * frame-writes.ts), the tool and tests import it. **Knows no site**: the frames are a company's data.
 *
 * What may flow where:
 * - the page's text, the body's values and the site's answers: the operator (the page as it sees it) and the member's card
 *   only — never the consultation AI, a log or the server;
 * - the server: a held write's shape (method, path, the frame's fixed fields) and fixed result words;
 * - the consultation AI: fixed words and its own headings by number (`workWordsForAi`);
 * - the run log: the method, the path as a pattern, the frame and the outcome (`workWriteLogStep`).
 * Cookies and CSRF values the page put in its request are sent as the page made them and never read into anything here.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { browserFrameMismatch, browserFramePathFits, browserAdhocWritesProblem, type BrowserFrameMismatch, type BrowserFrameRequest, type BrowserMadeIds } from '../../shared/core/browser-frame-match'
import { BROWSER_CONFIRM_BUTTON_DEFAULT, browserConfirmUnexplained, BROWSER_SKILL_LIMITS, browserReceiptIn, browserSkillDeclarationFrom, browserSkillQueryWords, browserSkillWriteDoes, browserSkillWriteLine, isBrowserSkillReceipt, type BrowserSkillWrite } from '../../shared/core/browser-skill'
import { isSecretFieldName, isSensitiveFieldName } from '../../shared/core/browser-recording'
import { BROWSER_PROMISE_LIMITS, browserOpenSegments, browserPathSegments, browserPromiseImplicitField, browserPromiseLabelKey, browserPromiseValueKey, browserValueText, type BrowserPermitCheck, type BrowserPromiseBroken, type BrowserPromiseFrame } from '../../shared/core/browser-run-promise'
import { browserRunAddressPattern, browserRunWriteMethod, type BrowserRunWriteOutcome, type BrowserRunWriteStep } from '../../shared/core/browser-run-log'
import { BROWSER_CARD_CHECKED_BY_WORDS, type BrowserCard, type BrowserCardCheck, type BrowserCardRow, type BrowserCardSection, type BrowserCardValue } from '../../shared/core/browser-card'
import type { BrowserFrameView } from '../../shared/types/browser-frames'
import { compareAfterRead, workMayAskAgain, type AfterReadResult, type WorkEnd, type WorkStopReason } from './browser-work-outcome'
import type { BrowserWriteOutcome, BrowserWriteSteps } from './browser-runner'
import type { HeldPart } from './browser-attach'
import type { PageChoices } from './browser-choices'
import type { EnteredField } from './browser-entered'
import type { FilledPicture } from './browser-filled-picture'
import { pressValueShowable } from './shown-value'
import { said } from './browser-point'
import { BROWSER_WORDS } from './browser-operation'
import { BROWSER_WRITE_CARD_WORDS, OWN_VALUES_MAX, type BrowserWriteView } from './browser-line-writes'
import { workTriedWords, type WorkTried } from './browser-work-tried'
import { BROWSER_STOP_ANSWER_WORDS, stopOptions } from './browser-stop-answer'
import { BROWSER_ANSWER_PROBLEM_WORDS, BROWSER_STOP_WORDS, DRAFT_FIX_WORDS, stopQuestion, type BrowserAnswerProblem, type BrowserStopNext } from './browser-operator-trail'
import {
  BROWSER_BROWSE_LIMITS, BROWSER_BROWSE_STOPS, OPERATOR_ACTION_LINES, OPERATOR_FILL_LINE, OPERATOR_LINK_LINE, OPERATOR_MEMO_KEYS, OPERATOR_OUTSIDE_LINE, OPERATOR_REASON_LINE, OPERATOR_SCREEN_LINES, browseHeading, framesUnreadOnCard, operatorReason, pageMaterial, parseBrowseAnswer, screenPoint,
  type BrowserAttachAction, type BrowserBrowseAction, type BrowserBrowseAnswer, type BrowserBrowseStop, type BrowserFieldHeading, type BrowserBrowseHistoryEntry, type BrowserPageSnapshot, type BrowserPageWords,
} from './browser-browse'

/** The chat AI's one generic write tool (`mcp__acb_browser__browser_work`). */
export { BROWSER_WORK_TOOL, BROWSER_WORK_TOOL_ID } from './browser-browse'
export { pressValueShowable }

export const BROWSER_WORK_LIMITS = Object.freeze({
  /**
   * Write tasks per consultation turn (each one asks the member, or is a pre-approved company Skill). The next one only
   * after the one before it surely finished (`workSettled`), and never on a site already asked for in the turn.
   */
  callsPerTurn: 3,
  /** A held write's body read at most (larger: refused, never sent). */
  body: 1024 * 1024,
  /** The preview's plan for the card. */
  summary: 1000,
  affects: 500,
  /** Every value the work will enter, not a few chosen ones. */
  values: 20,
  valueLabel: 40,
  /** One value of the plan: as long as one `type` takes, so the card shows whole what will go in. */
  value: BROWSER_BROWSE_LIMITS.typeText,
  /** The operator's checks after writing (AI が確かめた). */
  checks: 20,
  checkItem: 60,
  checkValue: 300,
  comparedName: 40,
  /** One after-read page on the card: fields, each value. */
  afterFields: 30,
  afterValue: 300,
  /**
   * What the person said, as the consultation AI hands it (`said`: their prohibitions and limits, each as said; `values`:
   * the values they gave): the operator's first source, apart from the Skill's steps (agent-browser.md "The operator works
   * from the approved steps").
   */
  said: 10,
  saidChars: 300,
  personValues: OWN_VALUES_MAX,
  /** The columns of a table gone through row by row: its card shows every row with all of them side by side. */
  listColumns: 16,
  personLabel: 40,
  /** One value may be long and hold line breaks (a form's text area); the operator types it by number (`<<値N>>`). */
  personValue: 5000,
  /** All the person's values together (each step's material carries them). */
  personValuesChars: 10_000,
  /**
   * After the operator's press, typing or choice: how long main still watches for a write the page's script makes a
   * moment later, before the next look at the page (one value for every site; then every held write is waited for).
   */
  writeStartMs: 1000,
  /**
   * A press, typing or choice that follows another such action which has made no write yet is done only once this long
   * has passed since that one (a page may start its write seconds after the press): one value for every site; usually
   * already over, since the operator's own step takes longer.
   */
  pressGapMs: 5000,
})
const L = BROWSER_WORK_LIMITS

// ── A held write ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A held write's body as the window could read it: none, its bytes as text, not readable (a stream, too large), or — a
 * multipart write carrying a file the page holds on disk — the parts as Chromium hands them over (`parts`: text, and a file
 * element without its bytes). Only the app's own stand-in can be such a file (the window refuses the file chooser), so
 * the run builds what is sent from the copy it read (browser-attach.ts `assembleHeldParts`); the core never reads `parts`
 * itself (`readHeldWrite` refuses it as `file`).
 */
export type HeldBody = { kind: 'none' } | { kind: 'text'; text: string } | { kind: 'unreadable' } | { kind: 'parts'; parts: HeldPart[] }

/** The page a held write came from, asked while its window is there. */
export interface HeldWritePage {
  /**
   * What it calls its forms' fields, for the person's card only (no value is read): as it answers now, else as it was when
   * the operator last looked at that same page. Null: neither is known.
   */
  headings(): Promise<ReadonlyMap<string, BrowserFieldHeading> | null>
  /** What the AI's actions entered in the run's pages so far, this one's as it stands now (browser-entered.ts). Null: it does not answer and nothing was seen. */
  entered?(): Promise<EnteredField[] | null>
  /** What its fields one chooses from offer now, a field it no longer has as the run last saw it (browser-choices.ts). Null: it had some, and does not answer. */
  choices?(): Promise<PageChoices | null>
  /** The part of it where the AI filled what this write carries (`sent`: its names), for the person's card only (browser-filled-picture.ts). */
  picture?(sent: ReadonlySet<string>): Promise<FilledPicture>
  /** Its window is open while the operator is shown another one: the page shown says nothing of this write. */
  behind(): boolean
  /** Its window is gone: what the site did with the write can be told from no page of it. */
  gone(): boolean
  /** In a window the site opened beside its page: the card says so. */
  siteWindow: boolean
  /** The page as it is now; null when it cannot be read. */
  snapshot(): Promise<BrowserPageSnapshot | null>
  /** Its words as it is now, as `BrowserBrowseSurface.words`; null when they cannot be read. */
  words(): Promise<BrowserPageWords | null>
  /** Its window, to tell it from another one only (`BrowserBrowseSurface.shownWindow`). */
  window: object
}

/**
 * A write the page made, held by the window (DevTools Fetch, `ai` mode of a write run): what the core may read of it, and
 * `send` — the shell's one way to send **exactly that request** (its method, address, headers and bytes, with the window's
 * login) once over the write session's fresh connection, asking `steps.ready` (the permit) after the session is prepared
 * and `steps.beforeSend` synchronously right before it leaves. Its Cookie and CSRF values never pass through main's code.
 */
export interface HeldPageWrite {
  /** The page that made it (a site may have two windows open): what the card and the look after the send are read from. Absent: it cannot be asked. */
  page?: HeldWritePage
  method: string
  url: string
  contentType: string
  body: HeldBody
  /**
   * `body`: only for a `parts` write — the bytes the run built (browser-attach.ts) sent in place of what the page held; the
   * window sends nothing for any other write given one.
   */
  send(steps: BrowserWriteSteps, body?: Uint8Array): Promise<BrowserWriteOutcome>
}

/** What the window does with the held request: fail it (the page sees a network error), or answer it with the site's answer. */
export type HeldPageWriteAnswer =
  | { kind: 'fail' }
  | { kind: 'fulfill'; status: number; headers: ReadonlyArray<readonly [string, string]>; body: Uint8Array }

/** A write run's hooks on the window (`BrowserBrowseSurface.enter`). */
export interface BrowserWorkHooks {
  holdWrite(held: HeldPageWrite): Promise<HeldPageWriteAnswer>
  /** A read of the operated host the page or the operator must not make (a Skill's `never_read`). */
  neverRead(pathAndQuery: string): boolean
  /**
   * The window's DevTools connection went while a write was held or parked: nothing more of the run is sent.
   * `originalMayHaveGone`: a write the page made was not parked yet, so Chromium may have let it go out as the page made
   * it (its outcome is then unknown); false: every original was parked and can no longer reach the site.
   */
  detached?(originalMayHaveGone: boolean): void
  /**
   * Only the approved work has it (its test too), never the preview: a `confirm` the operator's own press opened is answered
   * OK, and told here with its text (page text: for the member's card, never a log or the consultation AI). Absent: cancelled.
   */
  confirmed?(text: string): void
  /**
   * A run under test (事前テスト): the window is given no way to send a held write at all (its `send` never sends), so
   * nothing this run holds can reach the site whatever decides it.
   */
  trial?: true
}

/** Why a held write is refused before any frame is asked (fixed words). */
export type HeldWriteProblem = 'host' | 'file' | 'unreadable' | 'repeated-method'

export interface HeldWriteShape {
  method: string
  /**
   * The path (no query); `query` the raw query string after the `?`, null when the address has no `?` at all — `''` for a
   * bare `?` (the URL parser's `search` drops it, but the site receives it: a frame without a query must not fit it).
   */
  path: string
  query: string | null
  /** Every body field by name (form, multipart text parts, a JSON object's top-level keys), values as text. */
  fields: ReadonlyMap<string, readonly string[]>
  /** A JSON body's fields whose value is a list or an object (`fields` cannot say it): the value as JSON text. */
  nested?: ReadonlyMap<string, string>
}

const formFields = (text: string): Map<string, string[]> => {
  const out = new Map<string, string[]>()
  for (const [k, v] of new URLSearchParams(text)) out.set(k, [...(out.get(k) ?? []), v])
  return out
}

/**
 * A JSON body's top-level fields as text, or null when it is not one object: a list (`[{"title":…}]`), a string, a number
 * or `null` carries what it sends without any field name, so no frame, promise or card could say what goes — it was read
 * as "no field" before and passed every field check (review of #1652). Refused as unreadable, never sent.
 */
function jsonFields(text: string): { fields: Map<string, string[]>; nested: Map<string, string> } | null {
  let v: unknown
  try { v = JSON.parse(text) } catch { return null }
  const out = new Map<string, string[]>()
  const nested = new Map<string, string>()
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    out.set(k, [typeof x === 'string' ? x : typeof x === 'number' || typeof x === 'boolean' ? String(x) : x === null ? '' : '\u0000'])
    if (x !== null && typeof x === 'object') nested.set(k, JSON.stringify(x))
  }
  return { fields: out, nested }
}

/** A multipart body's text parts; a part carrying a file (`filename`) refuses the whole write (design memo 追記). */
function multipartFields(text: string, contentType: string): Map<string, string[]> | 'file' | null {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
  const boundary = m ? (m[1] ?? m[2]) : null
  if (!boundary) return null
  const parts = text.split(`--${boundary}`)
  if (parts.length < 2 || !parts[parts.length - 1].startsWith('--')) return null
  const out = new Map<string, string[]>()
  for (const raw of parts.slice(1, -1)) {
    const part = raw.startsWith('\r\n') ? raw.slice(2) : raw
    const end = part.indexOf('\r\n\r\n')
    if (end === -1) return null
    const head = part.slice(0, end)
    const disposition = head.split('\r\n').find(l => /^content-disposition:/i.test(l))
    if (!disposition || !/form-data/i.test(disposition)) return null
    if (/;\s*filename\*?=/i.test(disposition)) return 'file'
    const name = /;\s*name="([^"]*)"/i.exec(disposition)?.[1]
    if (name === undefined) return null
    const value = part.slice(end + 4).replace(/\r\n$/, '')
    out.set(name, [...(out.get(name) ?? []), value])
  }
  return out
}

/**
 * The held write as the core may look at it, or why it is refused (never sent): another host or scheme; a body that could
 * not be read, of a kind the core cannot read (anything but a form, multipart text parts or JSON), or carrying a file; a
 * `_method` given twice. Only https on the operated host's default port.
 */
export function readHeldWrite(input: { method: string; url: string; host: string; contentType: string; body: HeldBody }): { ok: true; shape: HeldWriteShape } | { ok: false; problem: HeldWriteProblem } {
  let u: URL
  try { u = new URL(input.url) } catch { return { ok: false, problem: 'host' } }
  if (u.protocol !== 'https:' || u.hostname !== input.host || u.port !== '' || u.username !== '' || u.password !== '') return { ok: false, problem: 'host' }
  let fields: Map<string, string[]>
  let nested: Map<string, string> | null = null
  const type = input.contentType.toLowerCase()
  if (input.body.kind === 'unreadable') return { ok: false, problem: 'unreadable' }
  // A file element only the run can fill (from the copy it read): never read as it is.
  if (input.body.kind === 'parts') return { ok: false, problem: 'file' }
  if (input.body.kind === 'none' || input.body.text === '') fields = new Map()
  else if (input.body.text.length > L.body) return { ok: false, problem: 'unreadable' }
  // A raw `;` is refused: some server stacks split a form body on it too, so `type=note&title=x;type=admin` could be read
  // as another value than the one the frame was matched on (independent review of #856).
  else if (type.startsWith('application/x-www-form-urlencoded')) {
    if (input.body.text.includes(';')) return { ok: false, problem: 'unreadable' }
    fields = formFields(input.body.text)
  }
  else if (/^application\/([a-z0-9.+-]*\+)?json\b/.test(type)) {
    const j = jsonFields(input.body.text)
    if (!j) return { ok: false, problem: 'unreadable' }
    fields = j.fields
    nested = j.nested
  } else if (type.startsWith('multipart/form-data')) {
    const mp = multipartFields(input.body.text, input.contentType)
    if (mp === 'file') return { ok: false, problem: 'file' }
    if (!mp) return { ok: false, problem: 'unreadable' }
    fields = mp
  } else return { ok: false, problem: 'unreadable' }
  if ((fields.get('_method')?.length ?? 0) > 1) return { ok: false, problem: 'repeated-method' }
  // `search` is '' both for no `?` and for a bare one; the address (without its fragment) tells them apart.
  const query = u.search !== '' ? u.search.slice(1) : u.href.split('#')[0].includes('?') ? '' : null
  return { ok: true, shape: { method: input.method.toUpperCase(), path: u.pathname, query, fields, ...(nested?.size ? { nested } : {}) } }
}

/** One frame of the run as the app holds it: the server's view (its fixed fields, how many units are left). */
export type WorkFrame = Pick<BrowserFrameView, 'frame' | 'method' | 'path' | 'fields' | 'max' | 'left' | 'body' | 'bind' | 'confirm' | 'show' | 'showAll' | 'button' | 'money' | 'files' | 'anyFile' | 'listed' | 'receipt'> & {
  /** The exact query (null: none; the server's view leaves it out then). Required here so no copy of a frame drops it. */
  query: string | null
}

/** The frame as the core's one rule reads it. */
const frameWrite = (f: WorkFrame): BrowserSkillWrite => ({ method: f.method, path: f.path, query: f.query, max: f.max, fields: f.fields })

/** The server's frame as the app holds it (`query` absent from the view = none). */
export const workFrameOf = (f: BrowserFrameView): WorkFrame => ({
  frame: f.frame, method: f.method, path: f.path, query: typeof f.query === 'string' ? f.query : null, fields: { ...f.fields }, max: f.max, left: f.left,
  ...(Array.isArray(f.body) ? { body: [...f.body] } : {}), ...(f.bind && typeof f.bind === 'object' ? { bind: { ...f.bind } } : {}),
  // A write the person sends from ACB, and its card's words (an older server's view has no `show`: every body field it
  // carries is then unexplained, so the write is refused, never sent without the person seeing it).
  ...(f.confirm === 'person' ? {
    confirm: 'person' as const, ...(f.show && typeof f.show === 'object' ? { show: { ...f.show } } : {}), ...(f.showAll === true ? { showAll: true as const } : {}),
    ...(typeof f.button === 'string' ? { button: f.button } : {}), ...(Array.isArray(f.money) ? { money: [...f.money] } : {}),
    ...(f.files && typeof f.files === 'object' && !Array.isArray(f.files) ? { files: { ...f.files } } : {}), ...(f.listed === true ? { listed: true as const } : {}),
    ...(f.anyFile === true ? { anyFile: true as const } : {}),
  } : {}),
  // The site's receipt the declaration shapes (only a well-formed one is kept: its shape decides what may be handed on).
  ...(isBrowserSkillReceipt(f.receipt) ? { receipt: { label: f.receipt.label, number: f.receipt.number } } : {}),
})

/** The buttons of the cards the person sends from (`confirm: person` frames), each once; none: the run has no such write. */
export const workPersonButtons = (frames: readonly Pick<WorkFrame, 'confirm' | 'button'>[]): string[] =>
  [...new Set(frames.filter(f => f.confirm === 'person').map(f => f.button ?? BROWSER_CONFIRM_BUTTON_DEFAULT))]

/**
 * A number the site answered for what a write made, of its frame's declared shape (`receipt`): the one value handed on.
 * `asSent`: the write itself carried it (a number given at the draft and sent back to settle it, or a page that shows back
 * what was entered): handed on, and never called a number the site has just given.
 */
export interface WorkReceipt { label: string; value: string; asSent?: true }
/** What the card shows of one stopped send at most. */
export const STOPPED_SEND_SHOWN = { fields: 8, chars: 60 } as const
/**
 * What a send the app stopped held, for the person's card alone (never an AI's words, a log or the server). **Only what the
 * person said themselves**: a field is named when its value is one of theirs, under their own name for it. Whatever else
 * the page put in (a token, a hidden value, somebody else's row) is counted, never named or shown. Null: none of the person's values is in it.
 */
export function stoppedSendContents(shape: Pick<HeldWriteShape, 'fields' | 'nested'>, said: ReadonlyArray<{ label: string; value: string }>): string | null {
  const shown: string[] = []
  let others = 0
  for (const [name, sent] of shape.fields) {
    if (browserPromiseImplicitField(name)) continue
    const value = sent.map(browserValueText).join('、')
    const labels = new Set(said.filter(k => k.value !== '' && browserPromiseValueKey(k.value) === browserPromiseValueKey(value)).map(k => k.label))
    const label = labels.size === 1 ? [...labels][0] : null
    if (label === null || shown.length >= STOPPED_SEND_SHOWN.fields || shape.nested?.has(name) || [name, label].some(isSecretFieldName)
      || !pressValueShowable(label) || !pressValueShowable(value)) { others++; continue }
    shown.push(`${label}「${value.length > STOPPED_SEND_SHOWN.chars ? `${value.slice(0, STOPPED_SEND_SHOWN.chars)}…` : value}」`)
  }
  if (shown.length === 0) return null
  return `${shown.join('、')}${others > 0 ? `（${BROWSER_WORK_CARD_WORDS.stoppedOthers(others)}）` : ''}`
}

/** One or two digits are as likely a quantity that happens to be the same: nothing is said of them. */
const tellsAsSent = (value: string): boolean => /\D/.test(value) || value.length >= 3
const MAX_RECEIPTS = 4

/**
 * The receipts of a run's done writes (12/23 run-through, gap 20): for each write the site took whose frame declares a
 * `receipt`, the first number of that shape in the site's answer (`browserReceiptIn`). Nothing else of the answer is kept.
 */
export function workReceipts(records: ReadonlyArray<{ outcome: BrowserRunWriteOutcome; frame: number | null; answerText: string | null; sent: Readonly<Record<string, string>> | null }>, frames: readonly Pick<WorkFrame, 'frame' | 'receipt'>[]): WorkReceipt[] {
  const out: WorkReceipt[] = []
  for (const r of records) {
    if (out.length >= MAX_RECEIPTS) break
    if (r.outcome !== 'done' || r.frame === null || r.answerText === null) continue
    const receipt = frames.find(f => f.frame === r.frame)?.receipt
    const value = receipt ? browserReceiptIn(receipt, r.answerText) : null
    if (!receipt || value === null) continue
    const asSent = tellsAsSent(value) && Object.values(r.sent ?? {}).some(v => said(v) === said(value))
    out.push({ label: receipt.label, value, ...(asSent ? { asSent: true as const } : {}) })
  }
  return out
}

/** One row of the person's card before they send (`confirm: person`): the approver's heading, the value as sent, who chose it. */
export interface PressCardItem {
  label: string
  /** What is sent, as text (several values of one field joined with 「、」; an amount in yen grouped, the value sent unchanged). */
  value: string
  /** A value the person did not give themselves (a `show` field: the AI entered it on the page): the card marks it. */
  byAi: boolean
  /** An amount (`money`): shown first, large. */
  money?: true
  /** The characters sent, where the card shows them otherwise (an amount grouped). */
  sent?: string
  /** Sent empty though a value of this name was given or seen: the promise stops it only where the target declared the field (`bind`). */
  leftOut?: true
  /** The person's value under another field's name than the one they gave it for. */
  wrongField?: true
}

/** A label as two are compared: without a form's marks of a required field. */
const plainLabel = (label: string) => browserPromiseLabelKey(label.replace(/[\s:：*＊※（(【[]*(?:必須|任意)?[\s:：*＊※）)】\]]*$/u, ''))
/** The value given or seen under this name (its own name for it), so an empty field of it is out of the ordinary; null: none. */
const valueNameFor = (known: ReadonlyArray<{ label: string; value: string }>, label: string): string | null =>
  known.find(k => k.value.trim() !== '' && plainLabel(k.label) === plainLabel(label))?.label ?? null

/** A whole number of yen as the card shows it (「1,200 円」); anything else as sent. Never through a float. */
export function pressMoneyText(value: string): string {
  const m = /^(-?)(\d{1,18})$/.exec(value)
  if (!m) return value
  return `${m[1]}${m[2].replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',')} 円`
}


/**
 * What the person's card shows of a held write to a `confirm: person` frame: the address's open parts (which record it
 * writes to), then every body field it carries that is bound or shown, in the order the page sent them, with the value as
 * sent (several values joined; an empty one said so). Fixed fields (the Skill's own) and the frameworks' anti-forgery
 * fields are left out; a field nobody can explain never gets here (the promise refused it first). Null when a value
 * cannot be shown as it is sent (`pressValueShowable`): such a write is refused, never pressed.
 */
export function pressCardItems(frame: Pick<WorkFrame, 'path' | 'bind' | 'show' | 'showAll' | 'money'> & { query?: string | null }, shape: HeldWriteShape, known: ReadonlyArray<{ label: string; value: string }> = [], headings: ReadonlyMap<string, BrowserFieldHeading> | null = new Map()): PressCardItem[] | null {
  if (frame.showAll) return pressEveryField(frame, shape, known, headings)
  const own = (o: Readonly<Record<string, string>> | undefined, k: string) => o !== undefined && Object.prototype.hasOwnProperty.call(o, k)
  const money = new Set(frame.money ?? [])
  const items: PressCardItem[] = []
  const segments = browserPathSegments(shape.path)
  for (const i of browserOpenSegments(frame.path)) {
    let seg = segments[i] ?? ''
    try { seg = decodeURIComponent(seg) } catch { /* shown as sent */ }
    if (!pressValueShowable(seg)) return null
    items.push({ label: BROWSER_WORK_CARD_WORDS.pressTarget, value: seg, byAi: true })
  }
  items.push(...pressQueryTargets(frame.query ?? null, shape.query))
  for (const [k, sent] of shape.fields) {
    const bound = own(frame.bind, k)
    if (!bound && !own(frame.show, k)) continue
    // A text area's line breaks, as a form sends them (`\r\n`), shown as the line breaks they are.
    // A list or an object of a JSON body: its text (a password inside it left out), as a card that shows every field has it.
    const nested = shape.nested?.get(k)
    const values = nested !== undefined ? [withoutSecrets(nested)] : sent.map(browserValueText)
    const label = bound ? (frame.bind as Record<string, string>)[k] : (frame.show as Record<string, string>)[k]
    if (!values.every(pressValueShowable)) return null
    const shown = values.map(v => (money.has(k) ? pressMoneyText(v) : v))
    const empty = shown.every(v => v === '')
    items.push({ label, value: empty ? BROWSER_WORK_CARD_WORDS.pressEmpty : shown.join('、'), byAi: !bound, ...(empty && valueNameFor(known, label) !== null ? { leftOut: true as const } : {}), ...(money.has(k) ? { money: true as const } : {}), ...(values.join('、') !== shown.join('、') ? { sent: values.join('、') } : {}) })
  }
  // What changes from one application to the next first (owner 12-23: the person looks at those): amounts, then the values
  // the person did not give (the record it writes to among them), then the person's own; the page's order within each.
  const rank = (i: PressCardItem) => (i.money || i.leftOut ? 0 : i.byAi ? 1 : 2)
  return items.map((item, at) => ({ item, at })).sort((a, b) => rank(a.item) - rank(b.item) || a.at - b.at).map(({ item }) => item)
}

/**
 * The parts of the address's query the frame leaves open, each with what is sent there (they say whom or what it goes
 * to). Shown as sent where the text behind the encoding could not be read on a card; a password's or a token's is left out.
 */
function pressQueryTargets(pattern: string | null, sent: string | null): PressCardItem[] {
  const parts = (sent ?? '').split('&')
  return (pattern?.split('&') ?? []).flatMap((part, i) => {
    if (!/=\{[nx]\}$/.test(part)) return []
    const raw = parts[i] ?? ''
    const read = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')) } catch { return s } }
    const name = read(raw.slice(0, raw.indexOf('=')))
    const value = isSecretFieldName(name) ? `${name}=${BROWSER_WORK_CARD_WORDS.pressSecret}` : pressValueShowable(read(raw)) ? read(raw) : raw
    return [{ label: BROWSER_WORK_CARD_WORDS.pressTarget, value, byAi: true }]
  })
}

/** A value for the card with what stands under a password, token or session name inside its JSON left out (`isSecretFieldName`). */
export function withoutSecrets(value: string): string {
  if (!/^\s*[[{]/.test(value)) return value
  let found = false
  try {
    const kept = JSON.stringify(JSON.parse(value), (k, v: unknown) => {
      if (k === '' || !isSecretFieldName(k)) return v
      found = true
      return BROWSER_WORK_CARD_WORDS.pressSecret
    })
    return found ? kept : value
  } catch { return value }
}

/**
 * The card of a write nobody declared the fields of (`showAll`: a one-off plan's write the member presses themselves):
 * where it goes, then **every** field it carries but the frameworks' anti-forgery ones, which hold no business value. A value
 * the person gave or saw in the preview (`known`) has its name and comes first — only when that value stands for one name
 * and one field, so a number that happens to be the same is never named wrongly — and the site's own name of the field
 * stands beside it: the right value in the wrong field (two dates the other way round) must be seen here. When the field's
 * name is another thing the person asked for, the row says it may be the wrong field, before all others. Any other field has
 * the site's own name and is marked as not the person's; a password's or a session's value is not shown. When the page could
 * not be asked (`asked` null) which field is a password's is not known: only a value the person gave is shown. Null when a
 * name or a value cannot be shown as it is sent: refused, never pressed.
 */
function pressEveryField(frame: Pick<WorkFrame, 'path'> & { query?: string | null }, shape: HeldWriteShape, known: ReadonlyArray<{ label: string; value: string }>, asked: ReadonlyMap<string, BrowserFieldHeading> | null): PressCardItem[] | null {
  const headings = asked ?? new Map<string, BrowserFieldHeading>()
  // Where it goes: a part the plan left open, and one it wrote out itself that holds a number (which record; not an address's `v2`).
  const open = frame.path.split('/').map(seg => (/\d/.test(seg) && !/^v\d+$/i.test(seg) ? '{x}' : seg)).join('/')
  const target = pressCardItems({ path: open, query: frame.query }, { ...shape, fields: new Map() })
  if (!target) return null
  const rows = [...shape.fields].filter(([k]) => !browserPromiseImplicitField(k)).map(([k, sent]) => ({ name: k, value: shape.nested?.get(k) ?? sent.map(browserValueText).join('、') }))
  if (!rows.every(r => r.name.length <= 200 && pressValueShowable(r.name) && pressValueShowable(r.value))) return null
  const key = (v: string) => browserPromiseValueKey(v)
  const named = (value: string): string | null => {
    const labels = new Set(known.filter(k => key(k.value) === key(value)).map(k => k.label))
    // One letter or digit says too little to be the same thing.
    return [...value].length > 1 && labels.size === 1 && rows.filter(r => key(r.value) === key(value)).length === 1 ? [...labels][0] : null
  }
  // The page's own heading of a field, when it is a plain one; two fields under one heading (from, to) keep their names too.
  const headingOf = (name: string): string | null => {
    const heading = headings.get(name)?.heading ?? null
    return heading !== null && pressValueShowable(heading) ? heading : null
  }
  const fieldOf = (name: string): string => {
    const heading = headingOf(name)
    if (heading === null) return name
    return rows.some(o => o.name !== name && headingOf(o.name) === heading) ? `${heading}・${name}` : heading
  }
  const items = rows.map((r) => {
    const field = fieldOf(r.name)
    if ([r.name, headingOf(r.name) ?? ''].some(isSecretFieldName) || headings.get(r.name)?.secret) return { rank: 2, label: field, value: BROWSER_WORK_CARD_WORDS.pressSecret, byAi: true }
    const label = named(r.value)
    if (asked === null && label === null && r.value !== '') return { rank: 2, label: field, value: BROWSER_WORK_CARD_WORDS.pressUnread, byAi: true }
    const heading = headingOf(r.name) ?? r.name
    const wrong = label !== null && plainLabel(heading) !== plainLabel(label) && known.some(k => plainLabel(k.label) === plainLabel(heading))
    const leftOut = r.value === '' && valueNameFor(known, heading) !== null
    const whole = label === null ? field : BROWSER_WORK_CARD_WORDS.pressField(label, field, wrong)
    // Too long for a row's heading: the site's name alone, marked.
    const fits = whole.length <= 200
    return { rank: wrong || leftOut ? 0 : label !== null && fits ? 1 : 2, label: fits ? whole : r.name, value: r.value === '' ? BROWSER_WORK_CARD_WORDS.pressEmpty : withoutSecrets(r.value), byAi: label === null || !fits, ...(wrong ? { wrongField: true as const } : {}), ...(leftOut ? { leftOut: true as const } : {}) }
  })
  return [...target, ...[0, 1, 2].flatMap(rank => items.filter(i => i.rank === rank).map(({ label, value, byAi, wrongField, leftOut }) => ({ label, value, byAi, ...(wrongField ? { wrongField } : {}), ...(leftOut ? { leftOut } : {}) })))]
}

/** What a run's done sends left empty so far: each field a given value's name stands at, by that name; and the names whose value some send carried, in whatever field. */
export interface SentEmpty { empty: ReadonlyMap<string, string>; carried: ReadonlySet<string> }

const bodyValues = (shape: HeldWriteShape): Array<[string, string[]]> =>
  [...shape.fields].filter(([k]) => !browserPromiseImplicitField(k)).map(([k, sent]) => { const nested = shape.nested?.get(k); return [k, nested === undefined ? sent.map(browserValueText) : [nested]] })
const wentEmpty = (values: readonly string[]) => values.every(v => v === '')
/** Whether a send leaves a field empty at all: only then is its page asked what it calls its fields. */
export const leavesEmpty = (shape: HeldWriteShape): boolean => bodyValues(shape).some(([, v]) => wentEmpty(v))

/**
 * The same after one more done send, by the rule of the ［申請する］ card (`valueNameFor`): a field sent empty though a value of
 * its name was given. A field a later send fills, to
 * whatever address, is no longer one (a page that saves as it is typed into makes the thing at one and goes on at another). `headings`: the
 * page's own names; null for a send the person saw on a card of its own, which adds none. A box whose empty text stands
 * for something chosen in a hidden field is still named: what is said is only that it was sent empty.
 */
export function sentEmptyAfter(was: SentEmpty, shape: HeldWriteShape, given: ReadonlyArray<{ label: string; value: string }>, headings: ReadonlyMap<string, BrowserFieldHeading> | null): SentEmpty {
  const empty = new Map(was.empty)
  const body = bodyValues(shape)
  for (const [k, v] of body) {
    if (!wentEmpty(v)) { empty.delete(k); continue }
    if (headings === null || isSecretFieldName(k) || headings.get(k)?.secret) continue
    const name = valueNameFor(given, headings.get(k)?.heading ?? k)
    if (name !== null) empty.set(k, name)
  }
  // Compared without spaces and widths. A short value inside a longer one says nothing (12 in 2012).
  const bare = (v: string) => v.normalize('NFKC').replace(/\s+/g, '')
  const sent = body.flatMap(([, v]) => v.map(bare))
  const went = given.filter(k => { const v = bare(k.value); return sent.some(s => s === v || (v.length >= 4 && s.includes(v))) }).map(k => k.label)
  return { empty, carried: new Set([...was.carried, ...went]) }
}
/** The given values the run sent empty and never sent anywhere, by their names. */
export const sentEmptyNames = (s: SentEmpty): string[] => [...new Set(s.empty.values())].filter(name => !s.carried.has(name))

/**
 * The card of a `show: all` write, with what this run sent the site right before it below its own rows (`earlier`: that
 * write's own rows, as the app sent them — never the AI's words): a check page's last button often carries only a hidden
 * token, its own name or a step's word, and nobody can tell those from a field that says something. Left out only when the
 * write's own rows already say every one of them. A write with no field to show says so. Null when there is nothing to show
 * at all: refused, never pressed blind.
 */
export function pressWithEarlier(items: readonly PressCardItem[], earlier: readonly PressCardItem[] | null): PressCardItem[] | null {
  const W = BROWSER_WORK_CARD_WORDS
  const field = (i: PressCardItem) => i.label !== W.pressTarget && i.value !== W.pressSecret
  const own = items.some(field)
  const more = earlier?.filter(field).some(e => !items.some(i => i.label === e.label && i.value === e.value)) ? earlier : null
  if (more === null) return own || items.some(i => i.label === W.pressTarget) ? [...items] : null
  const below = more.map(i => ({ ...i, label: W.pressBeforeField(i.label) }))
  return own ? [...items, { label: W.pressBeforeTitle, value: W.pressBefore, byAi: false }, ...below] : [{ label: W.pressNoFields, value: W.pressBefore, byAi: false }, ...items, ...below]
}

/**
 * The rows of a send the plan did not name (`ask_send`): its own alone, never what was sent before (nobody approved this
 * address, so nothing else is to be read as going there). With no field of its own, that is said and the address decides.
 */
export function pressAlone(items: readonly PressCardItem[]): PressCardItem[] {
  const W = BROWSER_WORK_CARD_WORDS
  return items.some(i => i.label !== W.pressTarget && i.value !== W.pressSecret) ? [...items] : [{ label: W.pressNoFields, value: W.pressAddressOnly, byAi: false }, ...items]
}

/** A card with a value it can only say is not shown (`pressUnread`): never offered to press. A password's row is not one. */
export const pressHidesValue = (items: readonly PressCardItem[]): boolean => items.some(i => i.value === BROWSER_WORK_CARD_WORDS.pressUnread)

/**
 * What a permit carries for the run's promise (agent-browser.md "The run's promise"; the core's `browserPromiseVerdict`
 * reads it on both sides): every body field but `_method` and login / CSRF / session fields with the keyed digest of its
 * value (a repeated field: of all its values together, so it never equals one promised value), and per path segment the
 * digest of a segment the frame leaves open (`{n}` / `{x}`). Null when the body cannot be told whole (a field name too long
 * or with a control character, too many fields): such a write is not sent.
 */
export function promiseCheckOf(frame: Pick<WorkFrame, 'path'>, shape: HeldWriteShape, digest: (value: string) => string): BrowserPermitCheck | null {
  const fields: Record<string, string> = {}
  for (const [k, values] of shape.fields) {
    // Only `_method` and the frameworks' anti-forgery tokens stay out; a name that merely looks like a login field is checked
    // (its value only as a keyed digest, like every other).
    if (browserPromiseImplicitField(k)) continue
    // eslint-disable-next-line no-control-regex
    if (k.length === 0 || k.length > BROWSER_PROMISE_LIMITS.checkFieldName || /[\u0000-\u001f\u007f]/.test(k)) return null
    fields[k] = digest(values.length === 1 ? values[0] : JSON.stringify(values))
  }
  if (Object.keys(fields).length > BROWSER_PROMISE_LIMITS.checkFields) return null
  const segments = browserPathSegments(shape.path)
  const open = new Set(browserOpenSegments(frame.path))
  return { fields, segments: segments.map((seg, i) => (open.has(i) ? digest(seg) : null)) }
}

/**
 * The request a permit carries for this frame: the method, the path with its raw query (a frame without one never fits a
 * query; one with a query only that exact string: agent-browser.md "A write with an exact query"),
 * the frame's fixed fields as the body holds them and the body's `_method` — nothing else (the server asks the same rule).
 * Null when a fixed field or `_method` is given more than once (it cannot be one value).
 */
export function frameRequestFor(frame: Pick<WorkFrame, 'fields'>, shape: HeldWriteShape): BrowserFrameRequest | null {
  const fields: Record<string, string> = {}
  for (const name of [...Object.keys(frame.fields), '_method']) {
    const values = shape.fields.get(name)
    if (!values) continue
    if (values.length !== 1) return null
    fields[name] = values[0]
  }
  return { method: shape.method, path: shape.query === null ? shape.path : `${shape.path}?${shape.query}`, fields }
}

/**
 * The first frame with a unit left that the held write fits, or why none (`used-up` when one fits but is spent, else the
 * first frame's reason). `made`: what this run made so far (the ids the server recorded from this run's done writes), for a
 * `{made:<n>}` frame. `differs`: at a frame's own address, the names of its fixed fields this write leaves out or gives
 * another value (never a value: for the person's card).
 */
export function pickFrame(frames: readonly WorkFrame[], shape: HeldWriteShape, made?: BrowserMadeIds): { frame: WorkFrame; request: BrowserFrameRequest } | { mismatch: BrowserFrameMismatch | 'used-up' | 'none'; differs?: string[] } {
  let first: BrowserFrameMismatch | null = null
  const differs = new Set<string>()
  let usedUp = false
  for (const f of frames) {
    const request = frameRequestFor(f, shape)
    const why = request ? browserFrameMismatch(frameWrite(f), request, made) : 'fields'
    if (why === null && request) {
      if (f.left > 0) return { frame: f, request }
      usedUp = true
      continue
    }
    first ??= why
    // The same request with the frame's own fields fits: only they keep it out.
    const asDeclared = { method: shape.method, path: shape.query === null ? shape.path : `${shape.path}?${shape.query}`, fields: { ...f.fields } }
    if (browserFrameMismatch(frameWrite(f), asDeclared, made) !== null) continue
    for (const [k, v] of Object.entries(f.fields)) {
      const sent = shape.fields.get(k)
      if (k !== '_method' && !(sent?.length === 1 && sent[0] === v)) differs.add(k)
    }
  }
  return { mismatch: usedUp ? 'used-up' : first ?? 'none', ...(!usedUp && differs.size > 0 ? { differs: [...differs] } : {}) }
}

/**
 * The body's fields worth comparing with what the site shows afterwards (the card's machine check): one value each, never a
 * login, CSRF or session field (`isSensitiveFieldName`), never a non-text JSON value. Kept in main's memory for the card.
 */
export function sentFields(shape: HeldWriteShape): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, values] of shape.fields) {
    if (k === '_method' || isSensitiveFieldName(k) || values.length !== 1 || values[0].includes('\u0000')) continue
    out[k] = values[0]
  }
  return out
}

// ── After the writes: what was created, what is read again ───────────────────────────────────────────────────────────

const CREATED_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

/** The id a write's JSON answer names (`id`, else `data.id`): what `{created}` and `{made:<n>}` stand for. Null when none or not plain. */
export function createdIdOf(answerText: string): string | null {
  let v: unknown
  try { v = JSON.parse(answerText) } catch { return null }
  const idOf = (o: unknown): string | null => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null
    const id = (o as Record<string, unknown>).id
    const s = typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? String(id) : typeof id === 'string' ? id : null
    return s !== null && CREATED_ID_RE.test(s) ? s : null
  }
  return idOf(v) ?? (v && typeof v === 'object' ? idOf((v as Record<string, unknown>).data) : null)
}

/** A done write as after-reads use it: its path and what it created (null: none named). */
export interface DoneWrite { path: string; created: string | null }

const commonPrefix = (a: string, b: string): number => {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/**
 * The address an `after_read` pattern names once the writes are done, or null when it cannot be told (then it is not
 * read, and the consultation AI hears its pattern as 「読めなかったもの」): `{created}` is the id created by the done write
 * whose path shares the longest beginning with the pattern's part before `{created}` (exactly one such write); `{n}` / `{x}`
 * are filled from exactly one done write's path that fits the pattern; a literal address is itself.
 */
export function afterReadAddress(pattern: string, done: readonly DoneWrite[]): string | null {
  return afterReadTarget(pattern, done)?.address ?? null
}

/**
 * The same, with the done write the address came from (the one that created it, or whose path it is): what that write
 * sent is what the card compares the read with. `from` is null for a literal address no write sent to.
 */
export function afterReadTarget(pattern: string, done: readonly DoneWrite[]): { address: string; from: number | null } | null {
  let address = pattern
  let from: number | null = null
  const at = pattern.indexOf('{created}')
  if (at !== -1) {
    const prefix = pattern.slice(0, at)
    const scored = done.map((w, i) => ({ w, i, n: commonPrefix(prefix, w.path) })).filter(s => s.w.created !== null)
    const best = Math.max(0, ...scored.map(s => s.n))
    const winners = scored.filter(s => s.n === best && best > 1)
    if (winners.length !== 1) return null
    address = pattern.replace('{created}', winners[0].w.created as string)
    if (address.includes('{created}')) return null
    from = winners[0].i
  }
  if (/\{[nx]\}/.test(address)) {
    const fits = [...new Set(done.map(w => w.path).filter(p => browserFramePathFits(address, p)))]
    if (fits.length !== 1) return null
    address = fits[0]
  }
  if (from === null) {
    const same = done.findIndex(w => w.path === address)
    from = same === -1 ? null : same
  }
  return { address, from }
}

/** The address to read **before** a held write for an after-read pattern: never for `{created}`; a literal, or this write's own path when it fits. */
export function beforeReadAddress(pattern: string, heldPath: string | null): string | null {
  if (pattern.includes('{created}')) return null
  if (!/\{[nx]\}/.test(pattern)) return pattern
  return heldPath !== null && browserFramePathFits(pattern, heldPath) ? heldPath : null
}

/**
 * The write ledger's machine check (agent-browser.md "The write ledger across requests"): did a write whose answer was
 * lost land? Only when the very address it wrote to was read before it and again after, **every** field it sent now reads
 * exactly the sent value, and **at least one** of them read otherwise before (so the read shows a change to what was sent,
 * not a state that was already so). Compared on the **whole** answers (`before` / `after`: the JSON objects' texts, never
 * the card's shortened rows — Codex review: a 300-character cut or a field past the card's 30 would pass for equal or
 * changed), each field a top-level text, number or boolean, the changed one present before too. Anything less — nothing
 * sent, a field missing or not plain, one value different, nothing changed, a read missing or not a JSON object — is no
 * proof: the person is asked. The caller also requires the write's own body to be whole (`sentBodyWhole`).
 */
export function readBackLanded(sent: Readonly<Record<string, string>> | null, before: string | null, after: string | null): boolean {
  const was = jsonObject(before)
  const now = jsonObject(after)
  if (!sent || !was || !now) return false
  const fields = Object.entries(sent)
  if (fields.length === 0) return false
  return fields.every(([k, v]) => sameText(plainField(now, k), v)) && fields.some(([k, v]) => { const b = plainField(was, k); return b !== null && !sameText(b, v) })
}
const plainField = (o: Record<string, unknown>, k: string): string | null => {
  if (!Object.prototype.hasOwnProperty.call(o, k)) return null
  const x = o[k]
  return typeof x === 'string' ? x : typeof x === 'number' || typeof x === 'boolean' ? String(x) : null
}
const sameText = (x: string | null, v: string) => x !== null && browserValueText(x) === browserValueText(v)
/**
 * Whether such a write may only not show yet, on the same whole answers: some of what was sent reads otherwise, and every
 * field sent reads as it did before (for the card's rows, and why: `stillBefore`).
 */
export function readBackStillBefore(sent: Readonly<Record<string, string>> | null, before: string | null, after: string | null): boolean {
  const was = jsonObject(before)
  const now = jsonObject(after)
  if (!sent || !was || !now) return false
  const fields = Object.entries(sent)
  return fields.some(([k, v]) => !sameText(plainField(now, k), v))
    && fields.every(([k]) => { const b = plainField(was, k); return b !== null && sameText(plainField(now, k), b) })
}
/**
 * "Sent is not done": a refused write is known **not saved** only when its own address, read right before it and again
 * now, is one JSON object holding **every** field the write sent as a top-level plain value, and the whole answer reads
 * exactly as before (independent review of #907: a list page whose text did not move proves nothing about a create).
 * Anything less — nothing sent, a field the read does not show, a changed text, not JSON — is not proof.
 */
export function readBackUnchanged(sent: Readonly<Record<string, string>> | null, before: string | null, after: string | null): boolean {
  const was = jsonObject(before)
  const now = jsonObject(after)
  if (!sent || !was || !now || before !== after) return false
  const fields = Object.keys(sent)
  if (fields.length === 0) return false
  const plain = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k) && ['string', 'number', 'boolean'].includes(typeof o[k])
  return fields.every(k => plain(was, k) && plain(now, k))
}
const jsonObject = (text: string | null): Record<string, unknown> | null => {
  if (text === null) return null
  try {
    const v: unknown = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * Whether `sentFields` holds the whole of what a held write said (the read-back may then speak for the write): every field
 * but `_method` and the login / CSRF / session ones is one plain value — none repeated, none nested in JSON.
 */
export function sentBodyWhole(shape: HeldWriteShape): boolean {
  for (const [k, values] of shape.fields) {
    if (k === '_method' || isSensitiveFieldName(k)) continue
    if (values.length !== 1 || values[0].includes('\u0000')) return false
  }
  return true
}

/**
 * A page's JSON object as the card's rows: its top-level plain values (a list of plain values joined), at most 30, each
 * **whole** (review of #1651: an 800-character text cut here read as differing from what was sent, inviting a second send).
 * The card cuts a value for display only (`afterReadSection`). Null: not a JSON object.
 */
export function topFields(answerText: string): Array<[string, string]> | null {
  let v: unknown
  try { v = JSON.parse(answerText) } catch { return null }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const out: Array<[string, string]> = []
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (out.length >= L.afterFields) break
    if (isSensitiveFieldName(k)) continue
    const text = x === null ? 'なし'
      : typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean' ? String(x)
        : Array.isArray(x) && x.every(e => e === null || ['string', 'number', 'boolean'].includes(typeof e)) ? (x.length ? x.map(String).join('、') : 'なし')
          : '（入れ子の値）'
    out.push([k.slice(0, 60), text])
  }
  return out
}

// ── The operator: its answers and what it is shown ──────────────────────────────────────────────────────────────────

/** A key value the preview read; `shortened`: the operator's text was longer or held control characters, so `value` is not it whole. */
export interface WorkPlanValue { label: string; value: string; shortened?: true }
export interface WorkCheck { item: string; before: string | null; after: string; compared: string | null; ok: boolean }

export type WorkAnswer =
  | BrowserBrowseAction
  /** A reading run's picture of a row (browser-browse.ts `keep_row`); a write run receives nothing, and it is refused there. */
  | Extract<BrowserBrowseAnswer, { do: 'keep_row' }>
  /** A file the person sends into a file field (a write run's work only). */
  | BrowserAttachAction
  /** The preview's plan for the card: what will be done, who else is affected, the key values read, and (ad hoc) the frames. */
  | { do: 'plan'; summary: string; affects: string; values: WorkPlanValue[]; writes: AdhocPlanWrite[] | null; /** Of a procedure's writes, those of this time and how often; absent: not said. */ times?: PlanTimes[]; unread: number[] }
  /** A send the plan did not name is to be put before the person: which held write (the work only; browser-work-tried.ts). */
  | { do: 'ask_send'; write: number }
  /** Done writing: the summary for the card, the headings not read, what the operator checked (AI が確かめた). */
  | { do: 'done'; result: string; unread: number[]; checks: WorkCheck[]; comparedName: string | null }
  /**
   * Stopped: the fixed word, the headings not read, and — for a person's decision — what to decide (`question`: outside text,
   * the person's card only, one clean line ≤ 300 or null; never the consultation AI's, a log's or the server's).
   */
  | { do: 'stop'; why: BrowserBrowseStop; unread: number[]; question: string | null; /** What the person may pick on the card (outside text, at most 6). */ options?: string[] }

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g
const clean = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v.replace(CONTROL_RE, ' ') : null)
/**
 * A plan's words for the card: a string, its control characters dropped, cut to `max` with an ellipsis when longer (the
 * operator's overlong summary or value is shown cut, never a reason to refuse the plan); null when not a string.
 */
const cut = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const s = v.replace(CONTROL_RE, ' ')
  if (s.length <= max) return s
  // Never half a surrogate pair at the cut.
  const end = /[\ud800-\udbff]/.test(s.charAt(max - 2)) ? max - 2 : max - 1
  return `${s.slice(0, end)}…`
}
const hasOnly = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k))
/** An answer itself (not an item inside it) may also carry the operator's notes and reason. */
const answerHasOnly = (o: Record<string, unknown>, keys: readonly string[]) => hasOnly(o, [...keys, ...OPERATOR_MEMO_KEYS])

function unreadOf(v: unknown, items: number): number[] | null {
  if (!Array.isArray(v) || v.length > items) return null
  const seen = new Set<number>()
  for (const n of v) {
    if (!Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > items || seen.has(n as number)) return null
    seen.add(n as number)
  }
  return [...seen].sort((a, b) => a - b)
}

/**
 * An ad-hoc plan's write as the start sends it (`POST /browser-frame-runs { plan }`): written as `browser.yaml` writes are,
 * so **no `query` key** — an AI-written plan never carries one (`browserAdhocWritesProblem`), and the server's strict
 * parser refuses even `query: null`.
 */
export type AdhocPlanWrite = Omit<BrowserSkillWrite, 'query'>

/**
 * The operator's answer in a write run: one of the window tools' actions (`parseBrowseAnswer`, the same rules), or — in
 * the preview — `plan`, or — while writing — `done`; `stop` in both. Anything else ends the run (`problem`). An ad-hoc
 * plan's frames are checked with the declaration's own rules and the ad-hoc one (every path begins with a literal); a Skill
 * run's plan names none (the server's frames are the only ones).
 */
export interface PlanTimes { frame: number; times: number }
/** Each of the procedure's writes at most once, for as often as it may still go; null: not in that form. */
function planTimesOf(v: unknown, frames: readonly Pick<WorkFrame, 'frame' | 'left'>[]): PlanTimes[] | null {
  if (!Array.isArray(v) || v.length === 0) return null
  const out: PlanTimes[] = []
  for (const w of v) {
    if (!isMap(w) || !answerHasOnly(w, ['frame', 'times'])) return null
    const f = frames.find(x => x.frame === w.frame)
    if (!f || out.some(o => o.frame === f.frame) || !Number.isSafeInteger(w.times) || (w.times as number) < 1 || (w.times as number) > f.left) return null
    out.push({ frame: f.frame, times: w.times as number })
  }
  return out
}

export function parseWorkAnswer(text: string, ctx: { /** A procedure's writes; `counted`: something goes on by how it ends, so a plan has to say how many it means. */ frames?: readonly Pick<WorkFrame, 'frame' | 'left'>[] | null; counted?: boolean; /** The work's own count (`WORK_SENDS`): `owed` until an answer has said it; `said`: said again, it changes nothing. */ sends?: 'owed' | 'said'; snapshot: BrowserPageSnapshot | null; items: number; phase: 'preview' | 'work'; adhoc: boolean; domain: string; files?: number; hands?: boolean }): { answer: WorkAnswer; notes?: string; reason?: string; unlisted?: string; sends?: PlanTimes[] } | { problem: string } {
  let v: unknown
  try { v = JSON.parse(text.trim()) } catch { return { problem: 'not-json' } }
  if (!isMap(v) || typeof v.do !== 'string') return { problem: 'shape' }
  if (ctx.sends) {
    const { sends: said, ...rest } = v
    const got = parseWorkAnswer(JSON.stringify(rest), { ...ctx, sends: undefined })
    if (ctx.sends === 'said' || 'problem' in got) return got
    // Stopping before anything was sent owes no count.
    if (said === undefined && got.answer.do === 'stop') return got
    const sends = planTimesOf(said, ctx.frames ?? [])
    return sends ? { ...got, sends } : { problem: 'sends' }
  }
  const notes = v.notes === undefined ? undefined : clean(v.notes, BROWSER_BROWSE_LIMITS.notes)
  if (notes === null) return { problem: 'notes' }
  const reason = operatorReason(v.reason)
  if (reason === false) return { problem: 'reason' }
  const unlisted = operatorReason(v.unlisted)
  if (unlisted === false) return { problem: 'unlisted' }
  const withNotes = (answer: WorkAnswer) => ({ answer, ...(notes !== undefined ? { notes } : {}), ...(reason !== undefined ? { reason } : {}), ...(unlisted !== undefined ? { unlisted } : {}) })
  if (v.do === 'plan') {
    // Lenient only where it is safe (production trial 2026-11-27: a sensible plan refused for a slip of form): the card's
    // words are cut to their caps instead of refused, and a Skill run's `writes: null` reads as none. Unknown keys, the
    // types, the item numbers and an ad-hoc plan's writes stay strict.
    if (ctx.phase !== 'preview') return { problem: 'plan' }
    if (!answerHasOnly(v, ['do', 'summary', 'affects', 'values', 'writes', 'unread'])) return { problem: 'plan-keys' }
    const summary = cut(v.summary, L.summary)
    if (!summary || summary.trim() === '') return { problem: 'plan-summary' }
    const affects = cut(v.affects ?? '', L.affects)
    if (affects === null) return { problem: 'plan-affects' }
    const unread = unreadOf(v.unread ?? [], ctx.items)
    if (!unread) return { problem: 'plan-unread' }
    if (!Array.isArray(v.values) || v.values.length > L.values) return { problem: 'plan-values' }
    const values: WorkPlanValue[] = []
    for (const x of v.values) {
      if (!isMap(x) || !hasOnly(x, ['label', 'value'])) return { problem: 'plan-value' }
      const label = cut(x.label, L.valueLabel)
      const value = cut(x.value, L.value)
      if (!label || label.trim() === '' || value === null) return { problem: 'plan-value' }
      values.push({ label, value, ...(value !== x.value ? { shortened: true as const } : {}) })
    }
    let writes: AdhocPlanWrite[] | null = null
    if (ctx.adhoc) {
      const parsed = browserSkillDeclarationFrom({ domain: ctx.domain, writes: v.writes })
      if (!parsed.ok || browserAdhocWritesProblem(parsed.declaration.writes)) return { problem: 'plan-writes' }
      writes = parsed.declaration.writes.map(w => ({ method: w.method, path: w.path, max: w.max, fields: { ...w.fields } }))
    }
    const none = v.writes === undefined || v.writes === null
    const times = ctx.adhoc || none ? null : planTimesOf(v.writes, ctx.frames ?? [])
    if (!ctx.adhoc && (none ? ctx.counted : !times)) return { problem: 'plan-writes' }
    return withNotes({ do: 'plan', summary, affects, values, writes, ...(times ? { times } : {}), unread })
  }
  if (v.do === 'ask_send') {
    if (ctx.phase !== 'work' || !answerHasOnly(v, ['do', 'write']) || !Number.isSafeInteger(v.write)) return { problem: 'ask-send' }
    return withNotes({ do: 'ask_send', write: v.write as number })
  }
  if (v.do === 'done') {
    if (ctx.phase !== 'work' || !answerHasOnly(v, ['do', 'result', 'unread', 'checks', 'compared_name'])) return { problem: 'done' }
    const result = clean(v.result, BROWSER_BROWSE_LIMITS.result)
    const unread = unreadOf(v.unread ?? [], ctx.items)
    const comparedName = v.compared_name === undefined || v.compared_name === null ? null : clean(v.compared_name, L.comparedName)
    const rawChecks = v.checks ?? []
    if (result === null || !unread || comparedName === null && v.compared_name !== undefined && v.compared_name !== null || !Array.isArray(rawChecks) || rawChecks.length > L.checks) return { problem: 'done' }
    const checks: WorkCheck[] = []
    for (const c of rawChecks) {
      if (!isMap(c) || !hasOnly(c, ['item', 'before', 'after', 'compared', 'ok']) || typeof c.ok !== 'boolean') return { problem: 'done' }
      const item = clean(c.item, L.checkItem)
      const after = clean(c.after, L.checkValue)
      const before = c.before === undefined || c.before === null ? null : clean(c.before, L.checkValue)
      const compared = c.compared === undefined || c.compared === null ? null : clean(c.compared, L.checkValue)
      if (!item || after === null || (before === null && c.before !== undefined && c.before !== null) || (compared === null && c.compared !== undefined && c.compared !== null)) return { problem: 'done' }
      checks.push({ item, before, after, compared, ok: c.ok })
    }
    return withNotes({ do: 'done', result, unread, checks, comparedName })
  }
  if (v.do === 'stop') {
    const unread = unreadOf(v.unread ?? [], ctx.items)
    if (!answerHasOnly(v, ['do', 'why', 'unread', 'question', 'options']) || !unread || !(BROWSER_BROWSE_STOPS as readonly unknown[]).includes(v.why)) return { problem: 'stop' }
    // The question: a string (made one clean line, cut at its cap — a long one costs its end, never the run) or none.
    if (v.question !== undefined && v.question !== null && typeof v.question !== 'string') return { problem: 'stop' }
    const options = stopOptions(v.options)
    return withNotes({ do: 'stop', why: v.why as BrowserBrowseStop, unread, question: stopQuestion(v.question), ...(options.length > 0 ? { options } : {}) })
  }
  // A file the person sends (design 「ブラウザの添付」 12-23): only in the work, only one of the run's files (its number),
  // to an element or a point of this page. The window gets the stand-in, never the file (attach-files.ts).
  if (v.do === 'attach') {
    if (ctx.phase !== 'work' || !ctx.files) return { problem: 'shape' }
    if (!answerHasOnly(v, ['do', 'ref', 'x', 'y', 'file'])) return { problem: 'keys' }
    if (!Number.isSafeInteger(v.file) || (v.file as number) < 1 || (v.file as number) > ctx.files) return { problem: 'keys' }
    const byPoint = v.x !== undefined || v.y !== undefined
    if (byPoint === (v.ref !== undefined)) return { problem: byPoint ? 'point' : 'ref' }
    if (byPoint) {
      const at = screenPoint(v.x, v.y, ctx.snapshot)
      return at ? withNotes({ do: 'attach', x: at[0], y: at[1], file: v.file as number }) : { problem: 'point' }
    }
    const e = Number.isSafeInteger(v.ref) ? ctx.snapshot?.elements.find(x => x.ref === v.ref) : undefined
    return e ? withNotes({ do: 'attach', ref: e.ref, file: v.file as number }) : { problem: 'ref' }
  }
  // An action: exactly the window tools' rules (the same element refs, roles, paths).
  const parsed = parseBrowseAnswer(text, { snapshot: ctx.snapshot, items: ctx.items, hands: ctx.hands })
  if ('problem' in parsed) return parsed
  if (parsed.answer.do === 'done' || parsed.answer.do === 'stop') return { problem: 'shape' }
  return {
    answer: parsed.answer, ...(parsed.notes !== undefined ? { notes: parsed.notes } : {}), ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
    ...(parsed.unlisted !== undefined ? { unlisted: parsed.unlisted } : {}),
  }
}

/** Many fields at once in the preview: no slip of form, and typing them one by one there would be as much in vain. */
const WORK_PREVIEW_NO_FILL = '下見で入れた文字は消えます。欄の一覧ができたら、計画を出してください。'

/** Told with the one step a run has left before the app ends it: its answer is what remains of the run. */
export const WORK_LAST_ASK = 'これが最後の返事です。これより後は操作できません。ここまでに読めた事とできた事を done で返してください（読めなかった見出しは unread へ）。書く作業が終わっていなければ stop で返してください（下見なら plan か stop）。'

/**
 * The app's one re-ask after an answer out of its form (fixed words: the rule it broke, never the operator's own
 * text).
 */
export function workRetrySentence(problem: BrowserAnswerProblem): string {
  if (problem === 'fill-preview') return WORK_PREVIEW_NO_FILL
  return `答えの形が決まりに合いませんでした：${BROWSER_ANSWER_PROBLEM_WORDS[problem]}。決まった形の JSON 1つだけで、答え直してください。`
}

/** The `stop` answer of both write prompts (with the person's question for `need-person`). */
const WORK_STOP_LINE = '{"do":"stop","why":"need-login|need-person|not-found|blocked","unread":[<番号>],"question":"<need-person のとき本人に決めてほしいこと。ほかは null>","options":["<本人が選べる物を画面の文字のまま、6個まで。なければ空>"]}'
/**
 * What the operator works from, in order (agent-browser.md "The operator works from the approved steps"): the person's own
 * prohibitions and values first, then the company Skill's approved steps, then (the work) the plan the person approved on
 * the preview's card; an ad-hoc task's request. The consultation AI's own additions are not in the material at all when a
 * Skill is used (`workMaterial`), so no line has to rank them.
 */
const WORK_SOURCE_LINE = (work: boolean) => `することと入れる値は person（本人の言葉）・steps（使う手順：会社の Skill か、本人が見本から作った手順の下書き）・${work ? 'plan（承認された下見の計画。null は下見なし）・' : ''}request（頼み）のとおりに、記号もそのまま。person.said の禁止・制約は steps より先に守る。${WORK_VALUE_LINE}`
/** How a person's value goes in whole (`workValueNamed`): any length, its line breaks too. */
const WORK_VALUE_LINE = 'person.values の値を入力するときは、入れる文字を "<<値N>>"（N はその number）とだけ書くと、その値がそのまま入る。長い値・改行のある値はかならずこの書き方で。'

/** `<<値N>>`: the whole text names the person's value N. */
const WORK_VALUE_MARK_RE = /^<<値(\d{1,2})>>$/
/** Anything shaped like a value's number (`<<値N>>`, spaced or not), anywhere in the text. */
const WORK_VALUE_MARK_ANYWHERE_RE = /<<\s*値\s*\d*\s*>>/
/** Why the app typed nothing for a `type` that named a value: none with that number, or a number among other text. */
export type WorkValueRefusal = 'no-value' | 'value-mixed'
/**
 * The text to type for an operator's `type`: the person's value N exactly as they gave it when the whole text (NFKC) is
 * `<<値N>>` (any length, its line breaks too: it never passes through the operator's own words). Refused — nothing typed —
 * when there is no value N, or when the text holds that shape among other text (「件名：<<値1>>」, a trailing space,
 * `<<値 1>>`): it would reach the site as those letters (review of #1651). A text that is one of the person's own values
 * as they gave it is typed as it is, whatever it looks like. Any other text: as written.
 */
export function workValueNamed(text: string, values: ReadonlyArray<{ value: string }>): { text: string } | { refused: WorkValueRefusal } {
  const plain = text.normalize('NFKC')
  const m = WORK_VALUE_MARK_RE.exec(plain)
  if (m) {
    const v = values[Number(m[1]) - 1]
    return v ? { text: v.value } : { refused: 'no-value' }
  }
  if (!WORK_VALUE_MARK_ANYWHERE_RE.test(plain)) return { text }
  return values.some(v => browserValueText(v.value) === browserValueText(text)) ? { text } : { refused: 'value-mixed' }
}
/** A value's number as an AI writes it among its own words, however wide or spaced: the member's (`<<値N>>`) or one read (`<<読んだ値N>>`). */
const VALUE_MARK_IN_WORDS_RE = /[<＜]{2}\s*(読んだ)?\s*値\s*([0-9０-９]*)\s*[>＞]{2}/g
const VALUE_IN_WORDS_MAX = 40
const VALUE_UNKNOWN = '（値）'
/**
 * An AI's words as a card shows them: the number of a value in them (`<<値N>>`) replaced by the value itself in 「」, one
 * line and short, one under a password's name left out; a number the app does not know, or a value that cannot be shown as
 * it is, 「（値）」. For the card alone: the words kept, sent, promised or handed to an AI stay as written. The one place.
 */
export function workWordsShown(text: string, values: ReadonlyArray<{ label: string; value: string }>): string {
  const shown = text.replace(VALUE_MARK_IN_WORDS_RE, (_, read: string | undefined, n: string) => {
    // A value read off a site is renumbered as one of the member's before the work starts: no number of its own is known here.
    const v = read ? undefined : values[Number(n.normalize('NFKC') || '0') - 1]
    if (!v || !pressValueShowable(v.value)) return VALUE_UNKNOWN
    if (isSecretFieldName(v.label)) return BROWSER_WORK_CARD_WORDS.pressSecret
    const line = [...v.value.replace(/\s+/g, ' ').trim()]
    return `「${line.length > VALUE_IN_WORDS_MAX ? `${line.slice(0, VALUE_IN_WORDS_MAX).join('')}…` : line.join('')}」`
  })
  // The renderer refuses a card with a longer sentence (`readBrowserWriteView`): the values are left out, never the card.
  return shown.length <= L.summary - 50 ? shown : text.replace(VALUE_MARK_IN_WORDS_RE, VALUE_UNKNOWN)
}
/** What the operator reads in its history for a refused value (`WorkValueRefusal`): what happened, what to do instead. */
export const WORK_VALUE_NOT_TYPED: Readonly<Record<WorkValueRefusal, string>> = Object.freeze({
  'no-value': '入力しませんでした：その番号の値は person.values にありません。person.values の number を確かめて、"<<値N>>" だけを書いてください。',
  'value-mixed': '入力しませんでした："<<値N>>" はほかの文字と混ぜられません（前後の空白や、値と数字の間の空白も不可）。値をそのまま入れるときは "<<値N>>" だけを書き、ほかの文字は別の入力にしてください。',
})
/**
 * The preview's values the run may promise (agent-browser.md "The run's promise"): a value written as a person's number
 * (`<<値N>>`) is that person's value as they gave it; a value the card showed shortened, or a number naming nothing, is not
 * promised — a write carrying it is asked about on the card (［書いてよい］) instead (review of #1651: a cut value promised
 * would refuse the right write, or let a write of the cut text pass).
 */
export function workPlanPromiseValues(values: readonly WorkPlanValue[], person: ReadonlyArray<{ value: string }>): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = []
  for (const v of values) {
    if (v.shortened) continue
    const named = workValueNamed(v.value, person)
    if ('text' in named) out.push({ label: v.label, value: named.text })
  }
  return out
}
/** When the operator may stop: these only (incident 2026-11-27: four stops, half of them on words the prompt itself gave). */
const WORK_STOP_WHEN = (work: boolean) => `stop は、ログインが要る（need-login）、頼まれたものがない（not-found）、${work ? 'writes に「分からない」（blocked）、' : ''}どこにも答えのない分かれ道（need-person。question は本人が選ぶか1行で答えられる問い）のときだけ。person.said と steps がぶつかるときは、書く前に一度だけ need-person で聞く。1回に聞くのは欄1つ（複数あれば先の1つ。残りは次の stop で）。必須の欄の値がどこにもないときは、推測で選ばない。person.decided は前の問いへの本人の返事：そのとおりに進め、答えてもらったことは聞き直さない。ほかは手順に沿って進める。`
const COMMON_LINES = [OPERATOR_LINK_LINE, OPERATOR_OUTSIDE_LINE, ...OPERATOR_SCREEN_LINES, OPERATOR_REASON_LINE]
/** What a fresh operator is told it gets; one that stays is told its own way (browser-operator-session.ts). */
export const WORK_GETS_BOTH = '毎回 JSON と画面の画像を受け取り'
const WORK_INTRO = (what: string) => `あなたは会社が登録したサイトで${what}係。${WORK_GETS_BOTH}、次の1つの JSON だけを返す。`

/**
 * The plan's card is where the person sees what goes in, once: a value left out of it is asked about later, a second press
 * (`unseenFields`). What the AI writes itself counts most, and only what one `type` takes goes in as the card showed it
 * (told with room: an AI counts letters roughly). The person's own values are on the card already.
 */
const WORK_PLAN_VALUES_LINE = `values には、このあとサイトに入れる値を全部書く（あなたが考える文章、選ぶ選択肢、付ける印、日付も。${BROWSER_WORK_LIMITS.values} 個まで）。label は画面の欄の見出しのまま、value は入れる文字・選ぶ選択肢の文字のまま（印は「付ける」か「外す」）。人はここで見た値だけを承認し、本番では同じ文字を入れる。あなたが考える文章は、そのまま1回で入れられるように ${BROWSER_BROWSE_LIMITS.typeText - 200} 字まで（長い欄の改行はそのまま）で書ききる。person.values の値は、もう見せてあるので書かない。`

/** The write run's preview (read only): the operator reads what it needs and answers the plan for the member's card. */
export const BROWSER_OPERATOR_WORK_PREVIEW_PROMPT = [
  WORK_INTRO('、頼まれた書く作業の下見をする'),
  ...OPERATOR_ACTION_LINES,
  '{"do":"plan","summary":"<これからすること>","affects":"<ほかに影響する人・もの>","values":[{"label":"<欄の見出し>","value":"<入れる値>"}],"writes":<下>,"unread":[<読めなかった items の番号>]}',
  WORK_STOP_LINE,
  '下見なので読むだけ。変えるボタンやリンクは押さない。',
  WORK_PLAN_VALUES_LINE,
  'writes は frames が null のときだけ [{"method":"POST|PUT|PATCH|DELETE","path":"/<決まった語で始まる。数字は {n}、ほかの1区切りは {x}>","max":<1〜20>}]。書く画面を下見で開き、送るボタンの sendsTo（そのボタンの送り先）のとおりに書く。sendsTo に _method があれば "fields":{"_method":"<その値>"} も足す。frames があれば、今回送る物だけを [{"frame":<frames の番号>,"times":<今回送る回数>}]。',
  WORK_SOURCE_LINE(false),
  WORK_STOP_WHEN(false),
  ...COMMON_LINES,
].join('\n')

/** The write run itself: the operator may now press what writes, within the frames; it reports what it checked. */
export const BROWSER_OPERATOR_WORK_PROMPT = [
  WORK_INTRO('、人が承認した書く作業をする'),
  ...OPERATOR_ACTION_LINES,
  OPERATOR_FILL_LINE,
  '{"do":"done","result":"<したこと。4000字まで>","unread":[<番号>],"checks":[{"item":"<60字まで>","before":"<前>","after":"<いま>","compared":"<比べ元>","ok":true|false}],"compared_name":"<比べ元の呼び名>"}',
  WORK_STOP_LINE,
  WORK_SOURCE_LINE(true),
  WORK_STOP_WHEN(true),
  '書き終えたら steps の確かめることをページで確かめ、checks に書いて done。',
  ...COMMON_LINES,
].join('\n')

/** What the operator is told of each held write so far: fixed words only. */
export const WORK_WRITE_WORDS: Readonly<Record<BrowserRunWriteOutcome, string>> = {
  done: '送りました（サイトが答えました）',
  'not-sent': '送っていません',
  unknown: '分からない（届いたか分かりません。もう書かないでください）',
  refused: 'アプリが止めました（送っていません。理由は why）',
  'site-refused': 'サイトがエラーを返しました（保存されたかは確かめていません）。画面のエラーを見て直し、もう一度押せます（新しい書き込みとして枠を1回使います）',
}

/**
 * A held write whose result is not kept yet (on its way to the site, or queued behind one): its permit — and the frame's
 * unit — may already be taken, so the operator sees it beside the frames' `left` and never presses again for it.
 */
export const WORK_WRITE_SENDING = 'sending' as const
export const WORK_WRITE_SENDING_WORDS = '送っている途中です（サイトの答えを待っています）'
/**
 * Typing that held a file's label (「ファイル1（.pdf・…）」) or 「限られたフォルダ」 was not done (fixed words): those are what the
 * operator is told instead of a name, never a value for the site. What it types comes from the person's values as given.
 */
/**
 * The person's choice card before a value holding a private folder's name goes into a site (independent review of #1629):
 * the exact values (a line break shown as ↵), one press. Their own message naming it already counts (work.ts), so this
 * asks only otherwise.
 */
export const WORK_VALUE_ASK = Object.freeze({
  header: 'サイトに入れる値',
  yes: '入力する',
  yesAbout: 'この値のままサイトに入れます',
  no: 'やめる',
  noAbout: 'サイトには何も書きません',
})
export const workValueQuestion = (values: ReadonlyArray<{ label: string; value: string }>): string =>
  `次の値に、限られた人だけが見られるフォルダの名前が入っています。このままサイトに入れてよいですか？\n${values.map(v => `・${v.label}：${v.value.replace(/\r?\n/g, '↵')}`).join('\n')}`

export const WORK_LABEL_NOT_TYPED = 'しませんでした：ファイルの呼び名（ファイル1（…）など）や「限られたフォルダ」は、サイトに入力することも、行き先のアドレスに入れることもできません。入力するのは values の値か、ページに合わせた文字だけです。ファイルの名前を入力しないと進めないときは、stop で理由を書いてください。'
/** A `fill` after one with a write not known to be with the site: it would lose saves again. */
export const WORK_FILL_NO_MORE = '入れていません。前にまとめて入れた時、サイトに保存されたか確かめられない欄がありました。1つずつ入れてください'
/** `BrowserBrowseHistoryEntry.saved`. Never 「入った」. A new item's empty form opened again would make a second item. */
export const WORK_SAVE_UNKNOWN: Readonly<Record<'unknown' | 'unknown-reopen', string>> = {
  unknown: '画面には値がありますが、サイトに保存されたかは分かりません',
  'unknown-reopen': '画面には値がありますが、サイトに保存されたかは分かりません。この画面は、欄に入れるたびに保存する作りです。同じ値を入れ直しても保存されません。ページを開き直し（go）、空の欄と違う値の欄だけを1つずつ入れてください。前の保存で新しい物がもうできていたら、新しく作る画面でなく、その物の画面を開いてください（作る画面で入れ直すと2つできます）。その物の画面が見つからなければ、入れずに stop で理由を書いてください',
}
/** An action the app did not do because a held write was being sent (it could have made a second write). */
export const WORK_NOT_PRESSED_WHILE_SENDING = '送っている途中なので押していません'
export type WorkWriteState = BrowserRunWriteOutcome | typeof WORK_WRITE_SENDING

/** Why a held write was not sent, as the operator is told it (the app's own reasons; never the site's or the page's words). */
export const WORK_WRITE_WHY_WORDS = {
  'outside-frames': '計画の枠のどれにも合わない書き込みでした',
  'used-up': '合う枠の回数を使い切っていました',
  'not-made-here': 'この作業で作ったもの以外への書き込みでした',
  file: 'ファイルを送る書き込みでした（送れません）',
  unreadable: '中身を読めない書き込みでした',
  'other-host': '操作するサイトの外への書き込みでした',
  'run-over': '作業が終わったか止められていたので送っていません',
  'no-permit': '許可が出なかったか、作業が止まったので送っていません',
  'sent-before': 'この件はもう送っているか、届いたか分からないため、二重に届かないように送っていません。サイトで届いているか確かめてください。届いていないときは、この件を送る前に戻すボタンがあれば押すか、もう一度頼んで［もう一度送る］が出たら押してください',
  'step-only': 'ここへの送信は会社の手順で行うものなので、送っていません。その仕事の画面で、手順を始めてから頼んでください',
  'stopped-before-send': '送る直前の確かめで止めました（送っていません）',
  'outside-promise': 'この作業で約束した値と違う書き込みでした（送っていません）',
  'not-allowed': '約束にない書き込みを、本人が「書かない」と答えました（送っていません）',
  'not-pressed': '人が ACB で押して送る書き込みを、本人が［やめる］を押したか、押す時間が過ぎました（送っていません）',
  'nothing-to-show': '人が ACB で押して送る書き込みに、カードで見せられる物がありませんでした（送っていません）',
  'not-all-shown': '人が ACB で押して送る書き込みに、元の画面で確かめられず、カードで見せられない欄がありました（送っていません）',
  'other-account': 'サイトに入っている人が、作業を始めたときと違いました（送っていません）',
  'account-unread': 'サイトにだれが入っているか、読み取れませんでした（送っていません）',
  'choices-differ': '選ぶ欄の言葉と送る値を、送る直前にもう一度確かめられませんでした（送っていません）',
  'fill-once': 'まとめて入力の間に、同じ送り先への2つ目の書き込みが出たので、送っていません。その分はサイトに保存されていません。欄を1つずつ入れ直してください',
  trial: '事前テストなので、送る直前で止めました（送っていません）。作業はここで終わりです',
} as const
export type WorkWriteWhy = keyof typeof WORK_WRITE_WHY_WORDS

/**
 * One held write as the operator is told of it: its state (kept outcome or `sending`), the frame it fitted (null: none
 * or not matched yet), after which of the operator's actions (its history's number; 0 = before any) it was held, and a
 * refusal's or a not-sent write's fixed reason. Nothing the page or the site sent.
 */
export interface WorkWriteSeen { state: WorkWriteState; frame: number | null; afterAction: number; why: WorkWriteWhy | null; /** The person pressed this button on ACB's card before it was sent. */ pressed?: string }
/** Told of a write the person sent: they read it and pressed, before anything left (trial 12/24: the operator wrote that it had sent before they checked). */
export const workPersonPressed = (button: string): string => `本人が、ACB のカードで中身を確かめてから［${button}］を押しました`

/**
 * What the person said, as handed to the operator: their prohibitions and limits, their values (each as said), and — when
 * this run continues one that stopped to ask — what they answered there (`decided`: the stopped operator's question, outside
 * text, and the card's fixed answer; agent-browser.md "The stopped card's answer").
 */
export interface WorkPerson {
  said: readonly string[]
  /** `outside`: the app carried it from a site or a computation (`WorkValue.from`) — a value to enter, not the person's words. */
  values: ReadonlyArray<{ label: string; value: string; outside?: true }>
  /** `answer`: ［そのまま進める］, or what they chose or wrote on the card (never one of their `said` or `values`). */
  decided?: ReadonlyArray<{ question: string; answer: 'proceed' | { text: string } }>
}

/** The plan the person approved on the preview's card, for the work (its own words; null: no preview — a pre-approved Skill). */
export type WorkApprovedPlan = { summary: string; affects: string; values: readonly WorkPlanValue[] }

/**
 * The material of one step of a write run (agent-browser.md "The operator works from the approved steps"). **The page**
 * (address, title, text, element names and values), the item headings and the operator's own notes are outside text
 * (`{ outside }`, 【】 → 〔〕). What the operator works from is handed as written, each its own JSON value (the encoding is
 * the fence: nothing inside a value can end it), because the values it types come from them — a name written with 【】 must
 * reach the site with 【】 (incident 2026-11-27). A value the app carried from elsewhere, and what the preview read off
 * the site (not the person's own value the plan repeats), are marked `{ outside }` with their letters unchanged:
 * - `person`: what the person said — their prohibitions and limits (`said`) and values (`values`) — first;
 * - `steps`: the company Skill's steps, exactly the text the server sealed (null: no Skill, or none in it);
 * - `plan` (the work only): the preview's plan the person approved on the card, or null when there was no preview;
 * - `request`: the consultation AI's own words of the task — **only when no Skill's steps are handed** (an ad-hoc task, or a
 *   Skill with no steps on this PC: nothing else says what to do); with them the consultation AI's additions never reach
 *   the operator (`null`).
 */
export function workMaterial(input: {
  phase: 'preview' | 'work'
  /** The consultation AI's request: handed only when no Skill's steps are (`skill` false: no steps handed). */
  request: string
  person: WorkPerson
  skill: boolean
  items: readonly string[]
  steps: string | null
  /** The work's approved plan (null: no preview); not in the preview's material. */
  plan?: WorkApprovedPlan | null
  frames: readonly WorkFrame[] | null
  page: BrowserPageSnapshot
  history: readonly BrowserBrowseHistoryEntry[]
  /** Each held write so far: the kept ones, then the ones still being sent (`sending`). */
  writes: readonly WorkWriteSeen[]
  /** It has not said yet how many writes this time is about, and nothing the person pressed says it (`WORK_SENDS`). */
  owesSends?: boolean
  notes: string
  round: number
  /** The run's budget of steps (the server's answer: browser-run-budget.ts). */
  rounds: number
  /** Its last answer was out of form: the app's fixed sentence asking it to answer again (`workRetrySentence`). */
  retry?: string | null
  /** The files the person sends (both phases; only the work can attach them), as the operator knows them (`attachOperatorLabel`: number, type, size; never a name). */
  files?: readonly string[]
  /** The work, while the app holds a write for the person's card: that card's buttons (`workPersonButtons`); none: nothing said. */
  personSends?: readonly string[]
  /** The preview: what the page tried to send and the app stopped (`stoppedSendsMaterial`); none: nothing said. */
  stoppedSends?: unknown
  /** The work of a one-off plan: held writes it did not name that may be put before the person (`askSendMaterial`); none: nothing said. */
  askSend?: unknown
}): unknown {
  const o = (s: string): OutsideValue => outsideValue(s)
  /** Outside text that may be typed: marked, its 【】 kept. */
  const carried = (s: string): OutsideValue => ({ outside: s })
  /** In the plan, but the person's: their value by its number, or letters they gave or said themselves. */
  const theirs = (value: string): boolean => {
    const named = workValueNamed(value, input.person.values)
    return ('text' in named && named.text !== value) || input.person.values.some(v => !v.outside && v.value === value) || input.person.said.some(s => value !== '' && s.includes(value))
  }
  return {
    phase: input.phase,
    person: {
      said: [...input.person.said], values: input.person.values.map((v, i) => ({ number: i + 1, label: v.label, value: v.outside ? carried(v.value) : v.value })),
      ...(input.person.decided && input.person.decided.length > 0 ? { decided: input.person.decided.map(d => ({ question: o(d.question), answer: typeof d.answer === 'string' ? DECIDED_WORDS[d.answer] : carried(d.answer.text) })) } : {}),
    },
    steps: input.steps === null || input.steps === '' ? null : input.steps,
    ...(input.phase === 'work' && input.personSends?.length ? { send: WORK_PERSON_SENDS } : {}),
    ...(input.phase === 'work' && input.owesSends ? { count: WORK_SENDS } : {}),
    ...(input.phase === 'work' ? { plan: input.plan ? { summary: input.plan.summary, affects: input.plan.affects, values: input.plan.values.map(v => ({ label: v.label, value: theirs(v.value) ? v.value : carried(v.value) })) } : null } : {}),
    request: input.skill ? null : input.request,
    items: input.items.map((heading, i) => ({ number: i + 1, heading: o(heading) })),
    frames: input.frames ? input.frames.map(f => ({ frame: f.frame, method: f.method, path: f.path, ...(f.query !== null ? { query: f.query } : {}), fields: f.fields, left: f.left })) : null,
    page: pageMaterial(input.page),
    history: input.history.map((h, i) => (h.why === 'sending' || h.why === 'no-field' || h.why === 'label' || h.why === 'no-value' || h.why === 'value-mixed' || h.why === 'one-by-one'
      ? { number: i + 1, do: h.do, ...(h.ref !== undefined ? { ref: h.ref } : {}), outcome: h.outcome, result: h.why === 'no-field' ? WORK_ATTACH_NO_FIELD : h.why === 'label' ? WORK_LABEL_NOT_TYPED : h.why === 'sending' ? WORK_NOT_PRESSED_WHILE_SENDING : h.why === 'one-by-one' ? WORK_FILL_NO_MORE : WORK_VALUE_NOT_TYPED[h.why] }
      : { number: i + 1, ...h, ...(h.saved ? { saved: WORK_SAVE_UNKNOWN[h.saved] } : {}) })),
    writes: input.writes.map((w, i) => ({
      number: i + 1, frame: w.frame, afterAction: w.afterAction,
      ...(w.pressed ? { person: workPersonPressed(w.pressed) } : {}),
      result: w.state === WORK_WRITE_SENDING ? WORK_WRITE_SENDING_WORDS : WORK_WRITE_WORDS[w.state],
      ...(w.state === WORK_WRITE_SENDING ? { sending: true } : {}),
      ...(w.why ? { why: WORK_WRITE_WHY_WORDS[w.why] } : {}),
    })),
    ...(input.stoppedSends ? { stoppedSends: input.stoppedSends } : {}),
    ...(input.askSend ? { askSend: input.askSend } : {}),
    notes: o(input.notes),
    round: input.round,
    roundsLeft: input.rounds - input.round,
    ...(input.retry ? { retry: input.retry } : {}),
    ...(input.files && input.files.length > 0 ? {
      files: { how: input.phase === 'work' ? WORK_ATTACH_HOW : WORK_PREVIEW_FILES, list: input.files.map((about, i) => ({ file: i + 1, about: o(about) })) },
    } : {}),
  }
}

/**
 * Told only while the app does hold the write for the person's card (trial 12/24: steps saying "the person presses ［申請する］"
 * ended the work before the press that brings the card up).
 */
export const WORK_PERSON_SENDS = '画面の送るボタンは、steps に本人が押すとあっても、あなたが押してよい。送る前にアプリが止めて、本人に見せる。'

/**
 * A procedure that starts without a card: how many writes are meant this time is said before the first act, by the operator,
 * and counted at the end. Said once; it cannot be lowered later.
 */
export const WORK_SENDS = 'この答えにだけ、今回送る物と回数を "sends":[{"frame":<frames の番号>,"times":<回数>}] で足す（"do" などと同じ段に書く）。person・steps・request から、今回する分を全部数える。frames の left は上限で、今回の回数ではない。'

/**
 * How the operator puts one of the work's files into the page (fixed words): the person sees each file on the card and
 * presses once before anything is sent.
 */
export const WORK_ATTACH_HOW = 'files の list のファイルを添付するときは {"do":"attach","ref":<role が file の ref>,"file":<list の file の番号>}。ファイル欄がなく「ファイルを選ぶ」などのボタンしかないときは、そのボタンの ref を入れる。ファイルを置く枠しかないときは、ref の代わりに画面の画像の中の位置を "x","y" で入れる。押す・入力するでは添付できない。添付したものは、送る前に本人がカードで確かめる。会社の手順で動いている仕事では、置く枠や名前のない選ぶ窓には添付できない（そのときは結果にそう書かれる）。'
/** What the operator is told when the run could never send a file from where it was to go. */
export const WORK_ATTACH_NO_FIELD = 'ここには添付していない。会社の手順で動いている仕事は、名前のあるファイル欄からしかファイルを送れない。名前のあるファイル欄があればそこへ入れる。なければ、ユーザーにサイトを開いてご自分でファイルを選んでもらうように伝える。'

/**
 * What the preview is told beside the same list (fixed words): the files are at hand, so its plan never says one is missing
 * (the measured run of 2026-12-24); a label in the plan's values would be asked again (`plan-label`).
 */
export const WORK_PREVIEW_FILES = 'files の list のファイルは本人が用意済みで、承認のあとの作業で添付する。下見では添付できない。plan の values には書かない。'

/** The person's fixed answer as the next run's operator reads it. */
const DECIDED_WORDS = { proceed: 'はい（そのまま進める）' } as const

/** One page write of the run log (no value): the path as a pattern, the frame, the method, the outcome. */
export function workWriteLogStep(input: { after: number; frame: number | null; method: string; path: string; host: string; outcome: BrowserRunWriteOutcome }): BrowserRunWriteStep {
  return {
    after: input.after, frame: input.frame, method: browserRunWriteMethod(input.method), outcome: input.outcome,
    page: browserRunAddressPattern(`https://${input.host}${input.path}`, input.host) ?? '/{x}',
  }
}

// ── The consultation AI's fixed words ───────────────────────────────────────────────────────────────────────────────

/**
 * What a write task answers the tool: the consultation AI's words, with at most one mark. No mark: something may have begun
 * and it is not sure to have finished, so the turn writes no more.
 * - `onward`: it surely finished (`workSettled`); these words stand in for `words` while the turn may go on to another site.
 * - `notStarted`: refused before anything was asked of the site, the operator or the person: it may be asked again put right.
 * - `again`: it stopped with nothing written, for a reason that passes (`workMayAskAgain`): `again` stands in for `words`
 *   while the turn has a task left, and the same site may be asked once more.
 */
export type WorkAnswered =
  | { words: string; onward?: string; notStarted?: never; again?: never }
  | { words: string; notStarted: true; onward?: never; again?: never }
  | { words: string; again: string; onward?: never; notStarted?: never }

/** Why one of the work's files cannot go, and what the consultation AI does next (fixed words; never the path). */
const WORK_ATTACH_REFUSED = {
  place: '会社のフォルダの中のファイルとして読めませんでした。会社のフォルダの中のファイルの場所（会社のフォルダからのパス）を確かめて、頼み直してください。',
  'not-downloaded': 'このパソコンにダウンロードしていないフォルダにあります。ユーザーにそのフォルダをダウンロードしてもらってから、頼み直してください。',
  'not-file': '見つからないか、ファイルではありません。場所を確かめて、頼み直してください。',
  'no-origin': 'どこから受け取ったかの記録がないファイルです（アプリを新しくする前に受け取った物や、保存が途中で終わった物）。ユーザーに、サイトからもう一度受け取ってもらってから、頼み直してください。',
  'too-large': '大きすぎます（10 MB まで）。ユーザーにそう伝えてください。',
  'too-many': '1回に添付できるのは8個までです。分けて頼んでください。',
  moved: '読んでいる間にファイルが変わりました。もう一度頼んでください。',
  offline: 'サーバーにつながらず、誰が見られるファイルかを確かめられませんでした。少し待ってから、もう一度頼んでください。',
  'not-listed': '誰が見られるファイルかを確かめられませんでした（このフォルダを見られなくなったのかもしれません）。ユーザーに同期してもらってから、頼み直してください。',
  'not-picked': 'ユーザーが選んだファイルの中にありません。つなぎ先の道具で、添付する用に（どの種類のファイルでも選べる形で）選んでもらってから、頼み直してください。',
  busy: '別のファイルを用意している途中です。少し待ってから、もう一度頼んでください。',
  'not-attachable': 'この種類のファイルは添付できません。ユーザーにそう伝えてください。',
  gone: '見つからないか、ユーザーが開けないファイルです（消された、共有が外れた、ダウンロードが止められているなど）。ユーザーに確かめてもらってください。',
  'not-supported': 'いまの会社のサーバーは、つなぎ先のファイルの添付にまだ対応していません。ユーザーにそう伝えてください（会社のフォルダに置いたファイルなら添付できます）。',
  stopped: 'AI を止める設定になっているため、ファイルを用意できません。ユーザーにそう伝えてください。',
  limited: '限られた人だけが見られるフォルダのファイルは、会社の手順（Skill）が無いサイトには送れません。ユーザーにそう伝えてください。',
  'unreviewed-service': 'つなぎ先のファイルは、会社の手順（Skill）が無いサイトには送れません。会社のフォルダに置いたファイルで頼むよう、ユーザーに伝えてください。',
  unavailable: 'いまはこのつなぎ先からファイルを用意できません（つなぐ許可がないか、会社で止められています）。ユーザーにそう伝えてください。',
  failed: 'ファイルを用意できませんでした。少し待ってから、もう一度頼んでください。',
  'copy-offline': 'つなぎ先のファイルを用意できませんでした（サーバーにつながらないか、時間内に終わりませんでした。大きいファイルは時間がかかります）。少し待ってから、もう一度頼んでください。',
  cancelled: '止められたので、ファイルを用意する前にやめました。',
} as const

const buttonList = (buttons: readonly string[]) => buttons.map(b => `［${b}］`).join('')

export const BROWSER_WORK_WORDS = {
  off: 'ブラウザ操作は、このアプリではまだ使えません。ユーザーにそう伝えてください。',
  badInput: `頼み方の形が正しくありません。site（下の一覧のサイト）、task（してほしいことを文で）、skill（会社や部署の Skill を使うときだけ、その名前か Skill のパス）、said（本人がはっきり言った禁止・制約。10個まで、各300字まで）、values（本人が言った値。改行もそのまま。{"label","value"} を${L.personValues}個まで、label 40字・value 5000字まで、合わせて10000字まで）、items（読んでほしいものの見出し。10個まで、各40字まで）、files（添付するファイルの会社のフォルダからのパス）、picked（つなぎ先のファイルの ID。files と合わせて8個まで）を入れて、もう一度呼んでください。`,
  /** A run no company Skill stands behind cannot carry files here: an older server, or an app without the person's press. */
  attachNotNow: 'この添付は今は送れません。サイトには何も書いていません。ユーザーに、サイトを開いてご自分でファイルを選んでもらってください。',
  /** A person's value holding a character that hides or turns text around (the cards could not show it as it is sent). */
  valueHidden: 'values の値に、見えない文字や文字の向きを変える文字（ゼロ幅の文字・ソフトハイフン・行区切りなど）が入っています。サイトに送る前に本人が確かめられないので、その文字を取り除いた値で、もう一度呼んでください。',
  notAllowed: 'このサイトは、会社の設定でいま書き込みに使えません。ユーザーにそう伝えてください。',
  notGranted: 'ユーザーには、このサイトを AI に変えてもらう許可（変えてよい）がありません。管理者に頼むようユーザーに伝えてください。',
  stopped: 'AI の動きが止められているため、サイトに触れませんでした。ユーザーにそう伝えてください。',
  noWindow: 'サイトの窓を開けませんでした。少し待ってから、もう一度頼むようユーザーに伝えてください。',
  busy: 'このサイトでは、いま別の AI の作業が動いています。終わってから、もう一度頼むようユーザーに伝えてください。',
  /** The server said the latest the holder frees the domain: rounded up to whole minutes, never a page's word. */
  busyFor: (minutes: number) => `このサイトでは、いま別の AI の作業が動いています。長くても約${minutes}分で空きます。空いてから、もう一度頼むようユーザーに伝えてください。`,
  tooLate: '時間切れ：計画の残り時間が足りないため、作業を始めませんでした。サイトには何も書いていません。もう一度頼むようユーザーに伝えてください。',
  pc: 'この PC は、ブラウザ操作に使えるようになっていません。設定の「ブラウザ操作」の「この PC」を確かめるようユーザーに伝えてください。',
  noOperator: 'この AI では、サイトを操作する係を使えません（Claude Code のときだけ使えます）。ユーザーにそう伝えてください。',
  offline: 'サーバーにつながらなかったため、サイトに触れませんでした。少し待ってから、もう一度頼むようユーザーに伝えてください。',
  failed: '作業をできませんでした。サイトには何も書いていません。少し待ってから、もう一度頼むようユーザーに伝えてください。',
  /** files given, but this app cannot send a file of the company folder here (no company folder open, an older wiring). */
  attachUnavailable: 'このアプリでは、いま会社のフォルダのファイルを添付できません。サイトには何も書いていません。files を外して頼むか、ユーザーにそう伝えてください。',
  /** The n-th of `values` holds a sent file's folder and name together: refused before anything opens. */
  valueHasPath: (n: number) => `values の ${n} 番目に、添付するファイルのフォルダとファイル名が入っています。サイトには何も書いていません。フォルダは入れず、サイトに入れたいのがファイルの名前ならその名前だけを values に入れて、頼み直してください。ユーザーがフォルダの場所そのものを入れるよう頼んでいたなら、それはできないことをユーザーに伝えてください（黙って名前だけにしない）。`,
  /** A value holds a private folder's name the person did not write this turn, and there is no card to ask on. */
  valueNeedsPerson: 'values に、限られた人だけが見られるフォルダの名前が入っています。ユーザー本人の今回のメッセージにその名前がないため、サイトには何も書いていません。その名前をサイトに入れてよいなら、ユーザー本人にその名前をメッセージに書いてもらってから、頼み直してください。',
  /** Such a value holds an invisible or text-turning character: the question could not show it as it would be sent. */
  valueNotShowable: 'values に、限られた人だけが見られるフォルダの名前と、画面に表示できない文字（見えない文字や文字の向きを変える文字）が入っています。サイトには何も書いていません。その文字を除いた値で頼み直してください。',
  /** The person did not press ［入力する］ for such a value (［やめる］, no answer, or the card closed). */
  valueNotAllowed: 'ユーザーが、限られた人だけが見られるフォルダの名前を含む値をサイトに入れることを選びませんでした。サイトには何も書いていません。その値を外すか、ユーザーに確かめてから頼み直してください。',
  /** One of `files` cannot go (its number, why): nothing opened, nothing written. */
  attachRefused: (n: number, why: keyof typeof WORK_ATTACH_REFUSED) => `files の ${n} 番目のファイルは添付できません：${WORK_ATTACH_REFUSED[why]}サイトには何も書いていません。`,
  /** One of `picked` cannot go (its place in `picked`, why): nothing opened, nothing written. */
  attachPickedRefused: (n: number, why: keyof typeof WORK_ATTACH_REFUSED) => `picked の ${n} 番目のファイルは添付できません：${WORK_ATTACH_REFUSED[why]}サイトには何も書いていません。`,
  skill: 'その Skill は、いまブラウザ操作に使えません（承認されていない・直されて承認待ち・見つからないなど）。ユーザーに管理者へ確かめてもらってください。',
  /** The Skill's site is not one of the company's browser sites yet (trial 12/23: the Skill was put in before the site). */
  skillSiteNotRegistered: 'その Skill のサイトが、会社のブラウザ操作にまだ登録されていないため、この Skill はまだ使えません。サイトには何も書いていません。browser_site_ask があれば、ユーザーが管理者に頼むカードを出してください。無ければ、管理者に頼んで、管理画面の「詳しい設定 › AI の安全 › ブラウザ操作」でこのサイトを登録してもらうよう伝えてください。どちらでも、そのあと管理者に「Skill の承認」で Skill を承認してもらうよう伝えてください（登録だけでは使えるようになりません）。',
  /** A Skill a business step names, asked for from an ordinary consultation (`BROWSER_SKILL_STEP_ONLY`). */
  skillStepOnly: 'そこへの送信は会社の手順で行うものなので、この相談からは送れません。サイトには何も書いていません。ほかの方法で同じサイトに送らないでください。ユーザーに、その仕事の画面で手順を始めてから頼むよう伝えてください。',
  /** The Skill (or its newest version) is not approved yet. */
  skillNotApproved: 'その Skill は、まだ管理者に承認されていないため使えません（直した版も、承認されるまで使えません）。サイトには何も書いていません。ユーザーに、管理者に頼んで、管理画面の「詳しい設定 › AI の安全 › ブラウザ操作」の「Skill の承認」で承認してもらうよう伝えてください。',
  /** A draft run's start refused: the member's own draft changed, gone or past its days (the AI reads it again). */
  draftChanged: '手順の下書きが直されたか、なくなっていました。何もしていません。browser_skill_draft の show で今の下書きを読み、その version で頼み直してください。下書きがなければ、ユーザーにもう一度やって見せてもらってください。',
  /** A draft an admin declined: it runs no more until an admin approves it (owner decision 2026-12-23). */
  draftDeclined: 'この手順の下書きは、管理者が会社で使うのを見送ったので、動かせません。何もしていません。手順を直したら［会社で使えるようにする］でもう一度頼めます。急ぐときは、オーナーか管理者に相談するようユーザーに伝えてください。',
  /** The Skill an admin made from this draft had its approval taken back: the draft stops too (review of #1652). */
  draftRevoked: 'この手順から作った会社の Skill を、管理者が使うのをやめたので、この手順の下書きも動かせません。何もしていません。オーナーか管理者に相談するよう、ユーザーに伝えてください。',
  /** The draft's browser.yaml reaches past what the recordings gave (more uses, another field, a dropped person's send). */
  draftWider: '手順の下書きの browser.yaml が、記録から作った範囲より広くなっていて（書く回数・送る欄・送る前に人が確かめる書き込みなど）、このままでは動かせません。何もしていません。browser_skill_draft の show で「記録から作った範囲」を読み、browser.yaml をその範囲の中に狭めて save し、新しい version で頼み直してください。',
  /** A draft write whose address value is still open: the person's value goes into the draft first (the card then shows it). */
  draftQueryOpen: '手順の下書きに、送り先のアドレスの値が決まっていない書き込みがあります。何もしていません。その値をユーザーに聞き、browser_skill_draft の save で下書きの browser.yaml の query にある {x} や {n} をその値に書き換えてから、新しい version で頼み直してください。',
  skillAmbiguous: 'その名前の Skill が、全社と部署（または複数の部署）にあります。どれのことか決められないので、何もしていません。skill に Skill のパス（全社のものは .claude/skills/<名前>、部署のものは <部署のフォルダ>/.claude/skills/<名前>）を入れて頼み直してください。どれか分からなければユーザーに聞いてください。',
  tooMany: `この返事の中で頼める書く作業は${L.callsPerTurn}回までです。サイトには何もしていません。ユーザーに結果のカードを見てもらってから、次の返事でまた頼んでください。`,
  /** The turn's earlier task did not surely finish, or still runs. */
  notSettled: '前に頼んだ書く作業が、全部済んだと確かめられていないか、まだ終わっていないので、この返事の中では続けて頼めません。今の頼みでは、サイトに何もしていません。ユーザーに前の作業のカードを見てもらい、続けてよいかを聞いて、次の返事で頼んでください。',
  sameSite: 'このサイトの書く作業は、この返事の中でもう頼みました。二重に送らないように、同じサイトには続けて頼めません。今の頼みでは、サイトに何もしていません。まだ必要なら、ユーザーに前の作業のカードを見てもらい、続けてよいかを聞いて、次の返事で頼んでください。',
  /** In place of `done` / `doneUnconfirmed` when the task surely finished and the turn may go on to another site. */
  doneOnward: (readBack: boolean) => `${readBack ? '済みました。読み直して、約束した値と送った値になっていることを確かめました。' : '書き込みは送り、サイトは受け付けました（読み直して約束どおりになったかは、確かめられていません）。'}したことはカードとして相談に出しました。サイトの内容はカードにだけ出ていて、あなたには見えません。内容を推測して書かないでください。ユーザーに頼まれた仕事の続きが別のサイトにあれば、この返事の中で続けて browser_work で次へ進んでください（同じサイトには頼めません）。ユーザーに確かめてほしいこと（${readBack ? 'カード' : 'カードとサイトの画面'}）は、最後にまとめて伝えてください。`,
  done: '済みました。読み直して、約束した値と送った値になっていることを確かめました。したことと読み直した結果はカードとして相談に出しました。サイトの内容はカードにだけ出ていて、あなたには見えません。内容を推測して書かず、ユーザーにカードを見るよう伝えて、次の作業に進んでください。',
  doneUnconfirmed: '書き込みは送り、サイトは受け付けました。ただ、読み直して約束どおりになったかは確かめられませんでした（止まってはいません）。したことはカードとして相談に出しました。サイトの内容はカードにだけ出ていて、あなたには見えません。内容を推測して書かず、ユーザーにカードを見て、サイトの画面で確かめるよう伝えてください。',
  doneRefused: 'サイトがエラーを返した書き込みがあり、そのあと直して送れてもいません。済んでいないかもしれません。済んだ・受け付けられたと伝えないでください。カードとして相談に出しました。サイトの内容はカードにだけ出ていて、あなたには見えません。内容を推測して書かず、ユーザーにカードを見て、サイトの画面で確かめるよう伝えてください。',
  doneStillBefore: '書き込みは送り、サイトは受け付けましたが、読み直しても、まだ送る前の値のままでした。入ったかは分かりません（反映が遅いだけかもしれません）。同じ書き込みをもう一度頼まないでください。カードとして相談に出しました。サイトの内容はカードにだけ出ていて、あなたには見えません。内容を推測して書かず、ユーザーにカードを見て、サイトの画面で確かめるよう伝えてください。',
  doneDiffers: '書き込みは送り、サイトは受け付けましたが、読み直すと、約束した値や送った値と違う項目がありました。カードとして相談に出しました。サイトの内容はカードにだけ出ていて、あなたには見えません。内容を推測して書かず、ユーザーにカードを見て、サイトの画面で確かめるよう伝えてください。',
  unknown: '分からない書き込みがあります（送ったあと、サイトが受け付けたか確かめられませんでした）。もう一度は送りません。ユーザーに、カードを見てサイトの画面で確かめてもらってください。',
  /** After `unknown`: the login ran out at the send. */
  unknownSignedOut: '送った直後に、サイトがログインの画面になりました。カードに［開いてログインする］を出しました。ユーザーにログインしてもらい、入っているかを見てもらってから、カードの［済んでいた］か［されていなかった］を押してもらってください。確かめる前に、もう一度入れることを勧めないでください。',
  doneNothingSent: 'ブラウザ操作の係の AI は終わったと答えましたが、この作業ではサイトに何も送っていません（送った書き込みは0件です）。サイトに入れる・申請するなどの作業なら、まだ済んでいません。済んだ・送ったと伝えず、ユーザーにそのまま伝えて、カードとサイトの画面を見てもらってください。',
  /** The same, when the approved steps hold a write the person sends from a card and that card never came up. */
  doneNotReached: (buttons: readonly string[]) => `この作業では、まだ${buttonList(buttons)}は済んでいません。ブラウザ操作の係の AI は、送る前にユーザーへ見せるカードが出る前に終わりました（サイトに送った書き込みは0件です）。済んだ・送ったと伝えず、このとおり伝えてください。ユーザーに自分で入力し直すよう勧めず、カードを見てもらって続けるか聞き、続けるなら同じ作業をもう一度頼んでください（サイトに送るのは、ユーザーがカードの${buttonList(buttons)}を押した時だけです）。`,
  stoppedBy: {
    'not-found': '止まりました：頼まれたものがサイトで見つかりませんでした。',
    'need-login': '止まりました：サイトのログインが切れていました。',
    'need-person': '止まりました：本人に決めてほしいことがあるので、ブラウザ操作の係の AI が止まりました。',
    blocked: '止まりました：画面が先に進めませんでした。',
    refused: '止まりました：書き込みが承認した範囲に合わなかったため、送らずに止めました。',
    'not-approved': '止まりました：カードで［やめる］が押されたか、押す時間が過ぎたので、何も書いていません。',
    network: '止まりました：サーバーとの通信が途切れました。',
    'stop-button': '止まりました：止めるボタンが押されたか、相談が閉じられました。',
    'ai-stopped': '止まりました：AI の動きが止められました（緊急停止）。',
    timeout: '止まりました：時間切れです（この作業に使える時間を使い切りました）。',
    rounds: '止まりました：画面が先に進まなくなったか、操作できる回数の上限に達しました。',
    'window-closed': '止まりました：サイトの窓が閉じられました。',
    'context-changed': '止まりました：アプリのサインイン・会社・設定が変わりました。',
    operator: '止まりました：ブラウザ操作の係の AI が、決まった形で答えられませんでした。',
    'server-refused': '止まりました：サーバーが続けることを断りました（会社の設定・許可・この PC の登録のどれかが変わりました）。',
    'earlier-done': '止まりました：前に送って結果が分からなかった書き込みについて、ユーザーが「済んでいた」と答えました。同じものを二重に作らないよう、この作業ではサイトに何も書いていません。',
    'earlier-unknown': '止まりました：前に送って結果が分からない書き込みがあり、ユーザーの答え（済んでいた／されていなかった）がなかったため、この作業ではサイトに何も書いていません。',
    'read-back': '止まりました：書き込みをサイトが受け付けたか確かめられなかったため、作業をそこで止めました。読み直したところ、その書き込みは済んでいました（もう一度は送りません）。',
    'steps-unsealed': '始めませんでした：サーバーが Skill の手順の版を答えなかったため（サーバーが古い）、承認された手順か確かめられません。サイトには何も書いていません。',
    'steps-too-large': '始めませんでした：Skill の手順（SKILL.md と site-notes.md）が長すぎて、全部を係の AI に渡せません。サイトには何も書いていません。管理者に手順を短くしてもらってください。',
    'steps-missing': '始めませんでした：Skill の手順（SKILL.md・site-notes.md）がこの PC になく、サーバーからも読めませんでした。サイトには何も書いていません。少し待ってから、もう一度頼んでください。',
    'steps-changed': '始めませんでした：この PC の Skill の手順が、会社で承認された版と違います（同期していない、手元で直したなど）。サイトには何も書いていません。同期してから、もう一度頼んでください。',
    // A run of the member's own draft: its steps are read from the server, never from a folder or a sync.
    'draft-steps-missing': '始めませんでした：手順の下書きを読めませんでした（サーバーに届かなかった、または下書きが消えた）。サイトには何も書いていません。少しあとで、もう一度頼んでください。',
    'draft-steps-changed': '始めませんでした：頼んだあとで、手順の下書きが直されました。サイトには何も書いていません。今の下書きを読んで、その版でもう一度頼んでください。',
    'site-window-login': '止まりました：サイトが開いた小窓での確認（ログインなど）が要るため、AI はここから先へ進めません。サイトにログインし直してから、もう一度頼んでください。それでも同じなら、いつものブラウザで続きを進めてください。',
    'other-account': '止まりました：サイトに入っている人が、作業を始めたときと違っていたので、送る前に止めました。元の人でサイトにログインし直してから、もう一度頼んでください。',
    'account-unread': '止まりました：サイトにだれが入っているかを読み取れなかったので、送る前に止めました（違う人とは限りません）。サイトを開いて、ログインした後の画面が出るか確かめてから、もう一度頼んでください。',
  } satisfies Record<WorkStopReason, string>,
  /** Beside the operator's own reason (`refusedWrite`), on the card and to the AI. */
  alsoRefused: 'その前に、承認した範囲に合わない書き込みがあり、送らずに止めています。',
  stoppedFooter: 'ユーザーにカードを見て、サイトの画面で確かめてもらってください。',
  /** In place of the footer when the app knows the run wrote nothing (`nothingWritten`): nobody is sent to look for it on the site. */
  nothingWrittenFooter: 'この作業では、サイトにまだ何も書いていません（アプリが確かめています）。書いたかどうかの確認を、ユーザーに頼まないでください。',
  /** After it, for a stop that passes by itself (`workMayAskAgain`): once more now, or in the next reply. */
  askAgainNow: '通信の途切れは一時的なことが多いので、同じ頼みを、この返事の中でもう一度だけしてください。',
  askAgainLater: '通信が戻れば、同じ頼みをそのままもう一度できます。続けてよいかをユーザーに聞き、次の返事で頼んでください。',
  /**
   * In place of the footer when the card asks the member to decide (its question is never in these words). Only said for a
   * run that wrote nothing (`workStopNext`): a new request starts that work over from the site's own state.
   */
  askedFooter: 'この作業では、サイトにまだ何も書いていません。カードに、人に決めてほしいことを出しました。ユーザーの返事を待ってください。ユーザーがカードで答えるか［そのまま進める］を押すと、「同じ頼みをもう一度進めてください」という決まった言葉が届きます。そのときは同じ頼みを、同じ site・skill・task（同じ言葉）・values・items・files・picked・remind・for_record のまま、何も変えずにもう一度してください（decision は入れなくてかまいません。押されたカードはアプリが見つけます。中身を変えると、答えを使わない別の仕事になります）。［やめる］なら、続けないでください。',
  /** In place of the footer when the card offers ［開いてログインする］ and goes on after it (`resume`: a run that wrote nothing). */
  loginFooter: 'この作業では、サイトにまだ何も書いていません。カードに［開いてログインする］を出しました。ユーザーの返事を待ってください。ユーザーがログインして ACB の画面に戻ると、「続きから進めてください」という決まった言葉が届きます。そのときは同じ頼みをもう一度してください（decision は入れません）。',
  /** A login stop after a write was held: the card offers the window only; the member asks again (no going on by itself). */
  loginAgainFooter: 'カードに［開いてログインする］を出しました。この作業はもうサイトに書いているので、続きからは再開しません。ユーザーにカードを見て、ログインしてからもう一度頼むよう伝えてください（済んだことも書いてもらってください）。',
  /** The buttons that stand on the ended card (`workCardButtons`), so none is named that is not there. */
  buttons: ({ now, later }: WorkCardButtons) => {
    const named = (labels: readonly string[]) => labels.map(l => `［${l}］`).join('')
    const first = now.length > 0 ? `カードに今出ているボタンは${named(now)}だけです。` : 'カードに今、ボタンは出ていません。'
    return `${first}${later.length > 0 ? `${named(later)}は、カードに書いてある時刻から出ます。` : ''}ほかのボタンを案内しないでください。`
  },
  /** A `decision` that names no stopped card the member answered here (or one already used, or of another site or Skill). */
  badDecision: 'decision のカードの番号は、ユーザーが［そのまま進める］を押した、または［開いてログインする］から戻ったカードのものではありません（もう使った、別のサイトや Skill のもの、時間が過ぎたなど）。何もしていません。ユーザーにカードで答えてもらうか、新しく頼み直してください。',
  /** A continuation naming another record than the stopped request, or none. */
  decisionRecord: 'このカードの答えは、頼んだ時と同じ記録（for_record）を指定した時だけ続けられます。何もしていません。同じ頼みを、同じ for_record でもう一度してください。',
  /** A typed answer, and the Skill no longer asks for ［任せる］: it is not used for a write. */
  answerNeedsPlan: 'この手順は、聞いた後に「前もって承認済み」になりました。カードで書いた答えは、［任せる］を押す前の確かめなしには使いません。何も書いていません。同じ頼みをもう一度すると、答えを使わずに最初から進めます。',
  unread: (headings: readonly string[]) => `読めなかったもの：${headings.map(h => `「${h}」`).join('、')}`,
  /** A receipt the app read from the site's answer by the approved Skill's shape: the one site value the AI is told. */
  receipt: (r: WorkReceipt) => `サイトが答えた「${r.label}」：${r.value}（手順の書き込みの形に合うものだけを、ACB がサイトの答えから読みました。この値は記録に入れてかまいません。手順で記録に残すことになっていれば、本人に聞かずに入れてください）${r.asSent ? 'この番号は、こちらが送った値と同じ番号です。「新しく付いた番号」とは言わないでください。' : ''}`,
} as const
const WW = BROWSER_WORK_WORDS

/** Beside the outcome, for the consultation AI: fixed words, no name (the card has them). */
export const SENT_EMPTY_FOR_AI = '渡した値のうち、空のまま送った欄があります（欄の名前はカードに出しています）。全部入ったとは言わず、ユーザーにサイトの画面で確かめてもらってください。'

/** The stops that say nothing of what stopped them (the others are a person's, the server's or the login's). */
const STUCK: ReadonlySet<WorkStopReason> = new Set(['blocked', 'not-found', 'refused', 'operator', 'rounds', 'timeout'])
/**
 * The consultation AI's words for a write run: fixed sentences and headings the company or the chat AI itself wrote —
 * the chat AI's own `items` by number, and the Skill's `after_read` patterns that could not be read (company-reviewed text,
 * shown as written) — never anything of the page, nor the operator's question (`asked` only says the card asks one).
 * `onward`: the words for a turn that may go on (`WorkAnswered`): a task that surely finished, or one that may be asked again.
 */
/** After the done words when the card shows the site's lines from after the send: the lines themselves are never told. */
export const AFTER_SEND_FOR_AI = '送ったあとの画面に新しく出た文は、ユーザーのカードに出しました（受付番号などがあるかもしれません）。その文はあなたには渡していません。内容を推測して書かず、番号などを聞かれたら、サイトを開き直すより先にカードを見るよう伝えてください。'

export function workWordsForAi(end: WorkEnd, items: readonly string[], unread: readonly number[], unreadAddresses: readonly string[] = [], asked: boolean | 'login' = false, receipts: readonly WorkReceipt[] = [], buttons: WorkCardButtons = { now: [], later: [] }, onward = false, tried: WorkTried | null = null): string {
  const stoppedFooter = end.kind !== 'stopped' || !(end.nothingWritten || end.nothingReached) ? WW.stoppedFooter
    : `${WW.nothingWrittenFooter}${workMayAskAgain(end) ? (onward ? WW.askAgainNow : WW.askAgainLater) : ''}`
  const headings = [...unread.map(n => items[n - 1]).filter((h): h is string => typeof h === 'string'), ...unreadAddresses]
  const doneWords = end.kind === 'done' ? (onward ? WW.doneOnward(end.business === 'matched') : end.business === 'matched' ? WW.done : end.business === 'differs' ? WW.doneDiffers : end.business === 'still-before' ? WW.doneStillBefore : end.business === 'refused' ? WW.doneRefused : end.business === 'nothing-sent' ? (end.notReached?.length ? WW.doneNotReached(end.notReached) : WW.doneNothingSent) : WW.doneUnconfirmed) : ''
  const lines = end.kind === 'done' ? [doneWords] : end.kind === 'unknown' ? [WW.unknown, ...(end.signedOut ? [WW.unknownSignedOut] : [])] : [`${WW.stoppedBy[end.why]}${end.refusedWrite ? WW.alsoRefused : ''}`, asked === 'login' ? WW.loginFooter : asked ? WW.askedFooter : end.why === 'need-login' ? WW.loginAgainFooter : stoppedFooter]
  // Where the work itself got stuck: what was tried last and what the app refused, so the next asking can be another one.
  if (end.kind === 'stopped' && tried && STUCK.has(end.why)) lines.splice(1, 0, workTriedWords(tried))
  if (end.kind !== 'done' || buttons.now.length + buttons.later.length > 0) lines.push(WW.buttons(buttons))
  if (headings.length > 0) lines.push(WW.unread(headings))
  // Only a run that sent something: a receipt is the site's answer to a write it took.
  if (end.kind === 'done' && end.business !== 'nothing-sent') for (const r of receipts) lines.push(WW.receipt(r))
  return lines.join('\n')
}

/** A busy refusal's words: with the server's `freeAt` (the latest the holder can keep the domain) as whole minutes from now. */
export function workBusyWords(freeAt: string | undefined, now: number): string {
  const at = freeAt === undefined ? Number.NaN : Date.parse(freeAt)
  if (!Number.isFinite(at)) return WW.busy
  return WW.busyFor(Math.max(1, Math.ceil((at - now) / 60_000)))
}

/** A server refusal → the consultation AI's fixed words (busy: with roughly when the domain frees up, when the server said). */
export function workRefusedWords(a: { kind: 'no-answer' } | { kind: 'refused'; code: string | null; freeAt?: string }, now: number): string {
  if (a.kind === 'no-answer') return WW.offline
  const code = a.code ?? ''
  if (code === 'BROWSER_RUN_BUSY') return workBusyWords(a.freeAt, now)
  if (code === 'BROWSER_RUN_TOO_LATE') return WW.tooLate
  if (code === 'BROWSER_NOT_ALLOWED') return WW.notAllowed
  if (code === 'BROWSER_TYPE_NOT_GRANTED') return WW.notGranted
  if (code === 'BROWSER_AI_STOPPED') return WW.stopped
  if (code.startsWith('BROWSER_DEVICE_')) return WW.pc
  if (code === 'BROWSER_SKILL_AMBIGUOUS') return WW.skillAmbiguous
  // What the person does next, when the server says which (trial 12/23: the reason was only on the admin's screen).
  if (code === 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED') return WW.skillSiteNotRegistered
  if (code === 'BROWSER_SKILL_NOT_APPROVED') return WW.skillNotApproved
  if (code === 'BROWSER_SKILL_STEP_ONLY') return WW.skillStepOnly
  if (code === 'BROWSER_DRAFT_QUERY_OPEN') return WW.draftQueryOpen
  if (code === 'BROWSER_SKILL_DRAFT_DECLINED') return WW.draftDeclined
  if (code === 'BROWSER_SKILL_DRAFT_REVOKED') return WW.draftRevoked
  if (code === 'BROWSER_SKILL_DRAFT_WIDER') return WW.draftWider
  if (code.startsWith('BROWSER_SKILL_DRAFT_')) return WW.draftChanged
  if (code.startsWith('BROWSER_SKILL_')) return WW.skill
  return WW.failed
}

/** A heading the chat AI may hand in (its own words; echoed back only by number). */
export const workHeading = browseHeading

// ── The member's cards ──────────────────────────────────────────────────────────────────────────────────────────────

export const BROWSER_WORK_CARD_WORDS = {
  title: 'ブラウザ操作：AI が書く作業',
  plan: 'これからすること（AI が下見して書いたものです）',
  affects: (s: string) => `ほかに影響する人・もの：${s}`,
  does: (times: ReadonlyArray<readonly [string, number]>) => `サイトへ書くこと：${times.map(([what, n]) => `${what} ${n}回まで`).join('、')}`,
  /** Of what may be written, what this time is about: the person presses for this many. */
  thisTime: (times: ReadonlyArray<readonly [string, number]>) => `今回：${times.map(([what, n]) => `${what} ${n}回`).join('、')}`,
  /** One of a run's writes by its place among them: the same name where it is spoken of without its address. */
  frameAt: (i: number, all: number) => (all > 1 ? `${i + 1}つ目の書く先` : '書く先'),
  /** What a write sent on ［任せる］ alone carries: its fixed fields and the fields that take a promised value (a `_method` is said as what is done). */
  carries: (f: WorkFrame): string => {
    const fixed = Object.entries(f.fields).filter(([k]) => k !== '_method').map(([k, v]) => `${k}=${v}`)
    const bound = Object.entries(f.bind ?? {}).map(([k, label]) => `${k}＝「${label}」`)
    return [...(fixed.length > 0 ? [`決まった項目：${fixed.join('、')}`] : []), ...(bound.length > 0 ? [`約束した値を入れる項目：${bound.join('、')}`] : [])].join('。')
  },
  /** Where the run reads after it writes, to check what it wrote (the declaration's after_read), in one line. */
  afterRead: (addresses: readonly string[]) => `書いたあと確かめに読むところ：${addresses.join('、')}`,
  resultTitle: 'AI がサイトで書いたこと',
  writes: '書いたこと',
  /** The page's own confirm windows the app answered OK during the work, as the site wrote them. */
  confirmed: 'サイトの確かめの窓で、AI が「OK」を押したもの（窓の文です）',
  confirmedNoText: '（文のない窓）',
  writeOutcome: {
    done: `サイトが成功を返しました（${BROWSER_CARD_CHECKED_BY_WORDS.machine}）`,
    'not-sent': '送っていません',
    unknown: `届いたか分かりません（${BROWSER_CARD_CHECKED_BY_WORDS.none}）`,
    refused: '計画の枠に合わないので止めました（送っていません）',
    'site-refused': 'サイトがエラーを返しました（保存されたかは確かめていません）',
  } satisfies Record<BrowserRunWriteOutcome, string>,
  /**
   * A refused write: the site's error alone (`unconfirmed`), or read again and found unchanged (`unchanged`: only then "not
   * saved"; agent-browser.md "Sent is not done").
   */
  siteRefusedStatus: (status: number, refusal: 'unchanged' | 'unconfirmed' = 'unconfirmed') => (refusal === 'unchanged'
    ? `サイトが「${status}」を返しました。読み直して変わっていないことを確かめました（保存されていません）`
    : `サイトが「${status}」を返しました。保存されたかどうかは確かめられていません`),
  failedStatus: (status: number) => `サイトが「${status}」を返しました。届いたかどうか、変わったかどうかは分かりません（${BROWSER_CARD_CHECKED_BY_WORDS.none}）`,
  signedOut: `送った直後に、サイトがログインの画面になりました。届いたか分かりません（${BROWSER_CARD_CHECKED_BY_WORDS.none}）`,
  reread: (address: string) => `読み直し：${address}`,
  created: 'なし（この作業で作ったもの）',
  // Who checked each row is its own mark (`BROWSER_CARD_CHECKED_BY_WORDS`) and the card's one folded line
  // (`BROWSER_INSPECTION_CARD_WORDS.checkedBy`): the headings no longer repeat it (owner 2026-11-27).
  aiChecks: 'ブラウザ操作の係の AI が確かめたこと',
  summary: 'ブラウザ操作の係の AI のまとめ（係の AI がページを読んで書いたもので、確かめた事実ではありません。相談の AI には渡していません）',
  done: '済みました。読み直して、約束した値と送った値になっていることを確かめました。',
  doneUnconfirmed: '送りました（サイトは受け付けました）。済んだかは、読み直して確かめられませんでした。サイトの画面で確かめてください。',
  receipt: (r: WorkReceipt) => `${r.label} ${r.value}${r.asSent ? '（送った値と同じ番号です）' : ''}`,
  /** The same, with the site's lines from after the send below. */
  doneShown: '送りました（サイトは受け付けました）。読み直して確かめてはいません。送ったあとの画面に出た文を下に出しています。違っていたらサイトの画面で確かめてください。',
  /** Sent, and the site answered a receipt of the approved shape (12/23 gap 19: not 「確かめられませんでした」 beside it). */
  doneReceipt: (receipts: readonly WorkReceipt[]): string => `送りました。${receipts.map(CW.receipt).join('、')}`,
  /** The write the person sends never came up as a card (`WorkEnd.notReached`). */
  doneNotReached: (buttons: readonly string[]) => `まだ${buttonList(buttons)}は済んでいません。サイトには何も送っていません。あなたに確かめてもらうカードを出す前に、AI が作業を終えました。続けるなら、相談でそう伝えてください。`,
  doneNothingSent: 'サイトには何も送っていません。AI は終わったと答えましたが、送るところまで行っていません。サイトの画面で確かめてください。',
  doneRefused: 'サイトがエラーを返しました。済んでいないかもしれません。サイトの画面で確かめてください。',
  doneDiffers: '送りました（サイトは受け付けました）が、読み直すと違う項目があります。サイトの画面で確かめてください。',
  /** Looked for again and still as before the send: slow to show, or not saved; nobody can tell which. */
  doneStillBefore: '送りました（サイトは受け付けました）が、読み直しても、まだ送る前の値のままです。入ったかは分かりません。もう一度送る前に、サイトの画面で確かめてください。',
  /** The row of a value the run promised (the person's own, or approved on a card). */
  promised: '約束した値',
  promisedDiffers: '約束した値と、読み直した値が違う項目があります。サイトの画面で確かめてください。',
  /** The card asks before a write outside the run's promise is sent (agent-browser.md "The run's promise"). */
  askTitle: 'この書き込みをしてよいですか？',
  askAfterReply: 'お返事のあとの内容です。このまま書いてよいですか？',
  askNote: 'この作業の約束にない書き込みです。答えるまで送りません。',
  /** After the line of a write refused at an approved address: the fixed fields that were not as approved (names only). */
  fieldsDiffer: (names: readonly string[]) => `：決めた値と違う項目${names.map(n => `「${n}」`).join('')}`,
  /** After the line of a write the person sends that carries fields their card has no heading for (names only). */
  fieldsAdded: (names: readonly string[], others: number) => `：承認した時にはなかった項目${names.map(n => `「${n}」`).join('')}${others > 0 ? `${names.length > 0 ? 'ほか' : ''}${others}個` : ''}`,
  askField: (name: string) => `約束にない項目「${name}」も送ります`,
  askTarget: (segment: string) => `書く先「${segment}」は、この作業で作ったものでも、頼みの値でもありません`,
  askValue: (name: string, value: string) => `項目「${name}」に「${value}」を入れます（この作業で約束した値がありません）`,
  askAllow: '書いてよい',
  askDeny: '書かない',
  askOther: '確かめる内容が新しくなりました。もう一度見てから答えてください。',
  askGone: '答えを受け取れませんでした（作業が終わったか、時間が過ぎました）。',
  /** The person's card before a write they send from ACB (`confirm: person`). */
  // The card is itself the confirmation (owner decision §8-3): one press sends, so the card says what pressing does.
  pressHeadline: (verb: string) => `${verb}準備ができました`,
  pressNote: '押すと1件送ります。ACB からは取り消せません。',
  pressByAi: 'あなたが入れた値ではありません',
  pressTarget: '書く先',
  /** On the plan's card, when a write of a one-off plan waits for the member's press as in a draft of theirs. */
  pressKept: '「最後は自分で押す」と決めた手順と同じ所へ送る作業です。送る前に、送る中身を確かめるカードが出ます。',
  /** The same, for a run that carries files: every send of it is pressed, whatever any procedure says. */
  pressFiles: 'ファイルを付ける作業です。送る前に、送る中身を確かめるカードが出ます。',
  pressEmpty: '（空）',
  /** A row of a write nobody declared the fields of: the person's own name for the value, and the site's name of its field. */
  pressField: (label: string, field: string, wrong: boolean) => `${label}（サイトの欄：${field}${wrong ? '。欄が違うかもしれません' : ''}）`,
  /** In place of the value of a password, token or session field on that card. */
  pressSecret: '（パスワードなどの欄なので、表示しません）',
  /** In place of a value the person did not give, when the page can no longer say which field is a password's. */
  pressUnread: '（元の画面で確かめられない欄なので、表示しません）',
  /** Which window sends, said only of one the site opened: on the ［申請する］ card and on the question before a write outside the promise. */
  pressFrom: '送る窓',
  pressFromSiteWindow: 'サイトが開いた小窓',
  askFromSiteWindow: 'サイトが開いた小窓からの送信です',
  /** What this run sent right before the write (below its own rows), and a write with no field to show. */
  pressBeforeTitle: '直前に送った中身',
  pressNoFields: 'この送信に、見せられる欄はありません',
  /** A send the plan did not name: the line on its card, its button, and what stands for a body with nothing to show. */
  pressUnplanned: '計画になかった送信です。送り先を確かめてください。',
  pressSameAgain: 'この仕事では、このカードと同じ内容を同じ送り先へすでに一度送っています。もう一度押すと、2回送ります。',
  pressUnplannedVerb: '送る',
  resendVerb: 'もう一度送る',
  resendHeadline: (unsure: boolean) => (unsure ? 'この件は、届いたか分かりません' : 'この件は、もう送っています'),
  resendLine: (when: string, by: string | null, unsure: boolean, later: boolean, count: number) => `${when}に${by ? `${by}さんが` : ''}${unsure ? '送ろうとしました' : '送りました'}。${later ? 'そのあとに送った分は、届いたか分かりません。' : ''}これまでに${count}回送っていて、押すと${count + 1}回目です。サイトに届いていないことを確かめてから押してください。`,
  pressAddressOnly: '送り先で確かめてください',
  pressBefore: 'この作業がサイトへ直前に送った分を、下に出します。それより前に送った分は出ていません',
  pressBeforeField: (label: string) => `直前に送った中身・${label}`,
  pressCancel: 'やめる',
  pressGone: 'この申請は、もう押せません（中身が変わったか、作業が終わったか、時間が過ぎました）。',
  pressFailed: '押したことを ACB に記録できませんでした。サイトには送っていません。少し待ってから、もう一度押してください。',
  unknown: '届いたか分かりません。サイトの画面で、入っているか見てください。もう一度頼むと、二重になるおそれがあります。',
  /** After a stop's fixed reason: what the card then shows (nothing sent at all, or the sent and not sent apart). */
  stoppedNothingSent: 'サイトには何も書いていません。',
  /** Sends were made by the page and every one was stopped by the app. */
  stoppedNothingReached: '今回の操作では、サイトには何も書き込まれていません。',
  stoppedOthers: (n: number): string => `ほかの${n}項目は出していません`,
  stoppedSplit: '送ったものと送っていないものを下に分けています。',
  compare: (name: string) => `「${name}」と違う項目があります。意図した変更か確かめてください。`,
  /** Also said of a list's rows. What a site writes another way (12,000 for 12000) is there, so never 「出ていません」 alone. */
  notShown: (names: readonly string[]) => `「${names.join('」「')}」は、送った値と同じ形では画面に出ていないので、確かめていません。`,
  sentDiffers: '送った値と、読み直した値が違う項目があります。サイトの画面で確かめてください。',
  /** A send nobody pressed for: the given values whose field went empty, by name. */
  sentEmpty: '値を渡したのに、空のまま送った欄があります。サイトの画面で確かめてください',
  byHand: (line: string) => `サイトの画面で、次の書き込みが入っているか確かめてください：${line}。アプリはもう一度は送りません。`,
  confirmNotNow: 'この書き込みについては、いま答えられません。',
  confirmTooEarly: 'まだ送られるかもしれないため、少し待ってから押してください。',
  confirmFailed: '答えを送れませんでした。少し待ってから、もう一度押してください。',
  confirmedDone: '「済んでいた」と答えました。アプリはもう一度は送りません。',
  confirmedNotDone: '「されていなかった」と答えました。アプリは自動では送り直しません。続けるときは、相談で頼み直してください。',
  lateDone: 'あとからサイトの答えが届き、済んでいました。アプリはもう一度は送りません。',
  lateRefused: 'あとからサイトの答えが届き、受け付けられていませんでした（保存されていません）。続けるときは、相談で頼み直してください。',
  confirmSettledElsewhere: 'この書き込みは、もう答えが記録されています。サイトの画面で確かめてください。',
  /** The write ledger: an earlier write in doubt, asked before this request writes anything. */
  earlierDoubt: '前回の結果が分からない書き込みがあります。サイトの画面で確かめて、下で答えてください。答えるまで、この作業はサイトに書きません。',
  /** The app read the address again and found what the write sent: machine-checked, so the person is not asked. */
  readBackDone: '読み直したところ、送った値になっていました（機械で確かめた）。済んでいたとして記録しました。アプリはもう一度は送りません。',
  defaultCompared: '比べ元',
  previewTitle: 'ブラウザ操作：AI が書く作業の下見',
  previewStopped: '下見の途中で止まりました。サイトには何も書いていません。',
} as const

/**
 * The card of a write task's preview that ended without a plan (incident 2026-11-27: a `need-person` stop left the member
 * nothing to look at): the fixed reason once and that nothing was written (owner 2026-11-27: the reason said three times —
 * the headline, a note and the memo — was 「最悪の UX」). What to decide is the view's `next`, drawn above it; what the
 * operator tried is the view's folded trail.
 */
export function workPreviewStoppedCard(end: WorkEnd, framesUnread = 0): BrowserCard {
  return {
    title: BROWSER_WORK_CARD_WORDS.previewTitle,
    state: 'not_read',
    headline: end.kind === 'stopped' ? `${BROWSER_WORK_WORDS.stoppedBy[end.why]}${BROWSER_WORK_CARD_WORDS.stoppedNothingSent}` : BROWSER_WORK_CARD_WORDS.previewStopped,
    sections: [],
    checks: [],
    notes: framesUnread > 0 ? [framesUnreadOnCard(framesUnread)] : [],
  }
}
const CW = BROWSER_WORK_CARD_WORDS

/**
 * What a stopped write task's card asks of the member first (agent-browser.md "The stopped card asks one thing"): the
 * operator's question for its own `need-person` stop (`decide`), the window for a `need-login` stop (`login`), else
 * nothing. Only the operator's own stop words ask: the app's stops (a refused write, the time, a button…) never do.
 *
 * `held`: how many page writes this run held. The answers start the work over as a new run (Codex review): the once-rules
 * hold within a run, not across runs, so after any write the card shows the question without them (`question`) and the
 * member asks again in their own words, having seen what was written.
 */
export function workStopNext(end: WorkEnd, question: string | null, held = 0): BrowserStopNext | null {
  // The login ran out at the send: the window to sign in and look, never a way on (the send is in doubt).
  if (end.kind === 'unknown' && end.signedOut) return { kind: 'login', look: true }
  if (end.kind !== 'stopped') return null
  // Only a run that wrote nothing goes on after the login: a new run starts the work over from the site's own state.
  if (end.why === 'need-login') return held === 0 ? { kind: 'login', resume: true } : { kind: 'login' }
  const q = end.why === 'need-person' ? stopQuestion(question) : null
  if (q === null) return null
  return held === 0 ? { kind: 'decide', question: q } : { kind: 'question', question: q }
}

/** The labels of an ended card's buttons: those it shows now, and those that come at the time written on it. */
export interface WorkCardButtons { now: readonly string[]; later: readonly string[] }

/**
 * The buttons an ended write card shows, in its order (BrowserWriteCard.tsx, StopAsk.tsx), each by its own label: what the
 * consultation AI is told stands on the card (trial 12/24: it sent the person to a button that was not there).
 * `browser-inspection-card.spec.ts` holds the drawn cards to this list.
 */
export function workCardButtons(view: Partial<Pick<BrowserWriteView, 'next' | 'fixDraft' | 'result'>>): WorkCardButtons {
  const next = view.next
  const doubt = view.result?.confirm ? [BROWSER_WRITE_CARD_WORDS.confirmDone, BROWSER_WRITE_CARD_WORDS.confirmNotDone] : []
  return {
    now: [
      // A card offering choices has no ［そのまま進める］: there is nothing to go on with until one is picked.
      ...(next?.kind === 'decide' ? [...(next.answer?.options.length ? [] : [BROWSER_STOP_WORDS.proceed]), ...(next.answer ? [BROWSER_STOP_ANSWER_WORDS.send] : []), BROWSER_STOP_WORDS.cancel] : []),
      ...(next?.kind === 'decide' || next?.kind === 'question' ? [BROWSER_WORDS.showWindow] : []),
      ...(next?.kind === 'login' ? [BROWSER_STOP_WORDS.openSite] : []),
      ...(view.fixDraft ? [DRAFT_FIX_WORDS.press] : []),
      // However it ended, where nothing is asked: the site's own screen.
      ...(next ? [] : [BROWSER_WORDS.see]),
      ...(view.result?.confirm?.canNow ? doubt : []),
    ],
    later: view.result?.confirm?.canNow ? [] : doubt,
  }
}

/**
 * The plan card's sentences: what will be done, who else is affected, what is done at the site and how many times at most.
 * A write no card asks about again (not `confirm: person`) says here what it carries: ［任せる］ is the last look at it.
 */
export function workPlanSentences(input: { summary: string; affects: string; frames: readonly WorkFrame[]; times?: readonly PlanTimes[] }): string[] {
  const times = new Map<string, number>()
  for (const f of input.frames) times.set(browserSkillWriteDoes(f), (times.get(browserSkillWriteDoes(f)) ?? 0) + f.max)
  return [input.summary, ...(input.affects.trim() ? [CW.affects(input.affects)] : []), ...(times.size > 0 ? [CW.does([...times])] : []), ...(input.times ? [CW.thisTime(input.times.flatMap(t => { const f = input.frames.find(x => x.frame === t.frame); return f ? [[browserSkillWriteDoes(f), t.times] as const] : [] }))] : []),
    ...input.frames.flatMap((f, i) => (f.confirm === 'person' || CW.carries(f) === '' ? [] : [`${CW.frameAt(i, input.frames.length)}の${CW.carries(f)}`]))]
}
/** Each frame whole — its address, its fixed fields, its count — and where the run reads after it: what the plan's check needs, folded. */
export const workPlanAddresses = (frames: readonly WorkFrame[], afterRead: readonly string[] = []): string[] =>
  [...frames.map((f, i) => `${CW.frameAt(i, frames.length)}：${browserSkillWriteLine(frameWrite(f))}`), ...(afterRead.length > 0 ? [CW.afterRead(afterRead)] : [])]

const read = (text: string): BrowserCardValue => ({ status: 'read', text })
/** A read value as the card shows it: at most `afterValue` characters (compared whole before this). */
const shownRead = (text: string): BrowserCardValue => read(text.length > L.afterValue ? `${text.slice(0, /[\ud800-\udbff]/.test(text.charAt(L.afterValue - 2)) ? L.afterValue - 2 : L.afterValue - 1)}…` : text)
const unreadable: BrowserCardValue = { status: 'unreadable' }

/** An after-read's section: each field before → after, beside what it was compared with (`compareAfterRead`; bug 1: both sides shown). */
export function afterReadSection(r: AfterReadResult): { section: BrowserCardSection } & Omit<ReturnType<typeof compareAfterRead>, 'fields'> {
  const { fields, ...found } = compareAfterRead(r)
  if (!r.after) return { section: { heading: CW.reread(r.pattern), rows: [{ label: r.pattern, value: unreadable }] }, ...found }
  const before = r.before === 'created' || r.before === null ? null : new Map(r.before)
  const rows: BrowserCardRow[] = fields.map(({ label, now, want, ok }) => {
    const was: BrowserCardValue = r.before === 'created' ? read(CW.created) : before?.has(label) ? shownRead(before.get(label) as string) : unreadable
    return want === null ? { label, before: was, after: shownRead(now), by: 'none' }
      : { label, before: was, after: shownRead(now), compared: shownRead(want), by: 'machine', mark: ok ? 'ok' : 'ng' }
  })
  if (found.notShown.length > 0) rows.push({ label: '', value: read(CW.notShown(found.notShown)) })
  return { section: { heading: CW.reread(r.pattern), rows }, ...found }
}

export interface WorkCardInput {
  end: WorkEnd
  summary: string | null
  writes: ReadonlyArray<{ line: string; outcome: BrowserRunWriteOutcome; status: number | null; refusal?: 'unchanged' | 'unconfirmed'; signedOut?: true }>
  /** The lines of the writes in doubt, as the outcome says it (`WorkOutcome.inDoubt`): each is to be looked for on the site. */
  inDoubt: readonly string[]
  afterReads: readonly AfterReadResult[]
  checks: readonly WorkCheck[]
  comparedName: string | null
  /** The card shows the site's own lines from after the send (`BrowserWriteResultView.afterSend`). */
  sawAfterSend?: true
  /** The receipts read from the site's answers (`workReceipts`). */
  receipts?: readonly WorkReceipt[]
  /** The site's confirm windows answered OK, by their text (`BrowserWorkHooks.confirmed`). */
  confirmed?: readonly string[]
  /** The most frames the operator could not read on one page it saw. */
  framesUnread?: number
  /** It finished, and could not read every heading asked for. */
  missed?: boolean
  /** The given values it sent empty (`sentEmptyNames`). */
  sentEmpty?: readonly string[]
}

/** The card's rows for the site's confirm windows answered OK (none: no section). */
const confirmedSections = (texts: readonly string[] | undefined): BrowserCardSection[] =>
  texts?.length ? [{ heading: CW.confirmed, rows: texts.map((t, i) => ({ label: `${i + 1}.`, value: read(t || CW.confirmedNoText) })) }] : []

const receiptsLine = (receipts: readonly WorkReceipt[] | undefined): string =>
  receipts?.length ? `（${receipts.map(CW.receipt).join('、')}）` : ''

/**
 * The after-read card (design memo §6-1 step 5): the writes and what became of each, each after-read address before → after
 * (compared with what was sent: 機械で確かめた), the operator's checks before → after → compared-to (AI が確かめた), the
 * operator's summary. A ✗ of the operator's comparison says bug 4's soft words with the Skill's name for what it compares to.
 * Every value here is the member's only (main's memory; never the consultation AI).
 */
export function workResultCard(input: WorkCardInput): BrowserCard {
  const sections: BrowserCardSection[] = []
  const checks: BrowserCardCheck[] = []
  if (input.writes.length > 0) {
    sections.push({
      heading: CW.writes,
      rows: input.writes.map((w, i) => ({
        label: `${i + 1}. ${w.line}`,
        value: read(w.signedOut ? CW.signedOut : w.status === null ? CW.writeOutcome[w.outcome]
          : w.outcome === 'unknown' ? CW.failedStatus(w.status) : w.outcome === 'site-refused' ? CW.siteRefusedStatus(w.status, w.refusal) : CW.writeOutcome[w.outcome]),
      })),
    })
  }
  sections.push(...confirmedSections(input.confirmed))
  const machineDiffers: string[] = []
  const promisedDiffers: string[] = []
  for (const r of input.afterReads) {
    const read = afterReadSection(r)
    sections.push(read.section)
    machineDiffers.push(...read.differs.filter(k => !read.promisedDiffers.includes(k)))
    promisedDiffers.push(...read.promisedDiffers)
  }
  if (promisedDiffers.length > 0) checks.push({ label: CW.promisedDiffers, mark: 'ng', fields: promisedDiffers })
  if (machineDiffers.length > 0) checks.push({ label: CW.sentDiffers, mark: 'ng', fields: machineDiffers })
  if (input.sentEmpty?.length) checks.push({ label: CW.sentEmpty, mark: 'ng', fields: input.sentEmpty.map(name => name.slice(0, 200)) })
  if (input.checks.length > 0) {
    sections.push({
      heading: CW.aiChecks,
      rows: input.checks.map(c => ({
        label: c.item, before: c.before !== null ? read(c.before) : unreadable, after: read(c.after),
        ...(c.compared !== null ? { compared: read(c.compared) } : {}), by: 'ai' as const, mark: c.ok ? 'ok' as const : 'ng' as const,
      })),
    })
    const ng = input.checks.filter(c => !c.ok)
    if (ng.length > 0) checks.push({ label: CW.compare(input.comparedName ?? CW.defaultCompared), mark: 'ng', fields: ng.map(c => c.item) })
  }
  // The operator's summary: only when it finished (`done`). A stop has none, and an empty 「読み取れませんでした」 row there
  // told the member nothing (owner 2026-11-27); a `done` without words still says it could not be read.
  if (input.summary !== null) sections.push({ heading: CW.summary, rows: [{ label: '', value: input.summary ? read(input.summary) : unreadable }] })
  // "The site answered success" is not "done" (agent-browser.md "Sent is not done"): the card is all ✓ only when reading back
  // matched what the run promised and sent; a run nothing could be compared for is not ✓ (Codex review point 8).
  const business = input.end.kind === 'done' ? input.end.business ?? 'unconfirmed' : null
  const state: BrowserCard['state'] = input.end.kind !== 'done' ? 'not_read' : checks.length > 0 || business === 'differs' || business === 'still-before' || business === 'refused' ? 'ng' : business === 'matched' ? 'all_ok' : 'not_read'
  // Frames it could not read: in sight when it stopped or missed something they may hold; else a closer look (`notes`).
  const frames = input.framesUnread ? framesUnreadOnCard(input.framesUnread) : null
  const framesInSight = frames !== null && (input.end.kind !== 'done' || input.missed === true)
  return {
    title: CW.resultTitle,
    state,
    // A stop: its fixed reason once, then whether anything was sent at all (`nothingWritten`, as the AI is told it).
    headline: input.end.kind === 'done' ? (business === 'refused' ? CW.doneRefused : business === 'matched' ? `${CW.done}${receiptsLine(input.receipts)}` : business === 'differs' ? `${CW.doneDiffers}${receiptsLine(input.receipts)}` : business === 'still-before' ? `${CW.doneStillBefore}${receiptsLine(input.receipts)}` : business === 'nothing-sent' ? (input.end.notReached?.length ? CW.doneNotReached(input.end.notReached) : CW.doneNothingSent)
      : input.receipts?.length ? CW.doneReceipt(input.receipts) : input.sawAfterSend ? CW.doneShown : CW.doneUnconfirmed) : input.end.kind === 'unknown' ? CW.unknown
      : `${WW.stoppedBy[input.end.why]}${input.end.refusedWrite ? WW.alsoRefused : ''}${input.end.nothingWritten ? CW.stoppedNothingSent : input.end.nothingReached ? CW.stoppedNothingReached : CW.stoppedSplit}`,
    sections,
    checks: framesInSight ? [...checks, { label: frames, mark: 'unreadable', fields: [] }] : checks,
    notes: [...input.inDoubt.map(CW.byHand), ...(frames !== null && !framesInSight ? [frames] : [])],
  }
}

/**
 * A frame's write line for the card (the method, the path as the page sent it is never shown: only the frame's pattern; a
 * query value placeholder in plain words, `browserSkillQueryWords`). A write outside every frame: `workRefusedWriteLine`.
 */
export const workWriteLine = (method: string, framePath: string | null, frameQuery: string | null = null): string =>
  `${method} ${framePath === null ? '（枠の外）' : frameQuery === null ? framePath : `${framePath}?${browserSkillQueryWords(frameQuery)}`}`

/** A write's kept line without the method's name, for where a member is asked about it. A POST may delete (`_method`), which the line does not tell: only 「送る」. */
export const writeLineSaid = (line: string): string =>
  line.replace(/^(POST|PUT|PATCH|DELETE) (?=\/)/, (_, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE') => `${method === 'POST' ? '送る' : browserSkillWriteDoes({ method, fields: {} })}：`)

/**
 * Where a write that waits for the person goes and what it does there: the kind, for the card's top line, in the words the
 * plan's line uses (`browserSkillWriteDoes`, never the method's name), and the frame's whole address, one press away.
 */
export const workWaitingLine = (f: Pick<WorkFrame, 'method' | 'path' | 'query' | 'fields'>): { does: string; address: string } =>
  ({ does: browserSkillWriteDoes(f), address: `${f.path}${f.query === null ? '' : `?${browserSkillQueryWords(f.query)}`}` })

/**
 * The card's line of a held write refused as outside every frame (incident 2026-11-27: 「POST（枠の外）」 told nobody what
 * the page had sent): the address in the recording's kept form (`browserRunAddressPattern`: digits `{n}`, other words
 * `{x}`, query names only — never a value), a name that carried a value shown as `name=…`. Another host or an address
 * that cannot be read: the bare 「（枠の外）」 as before. `differs` (`pickFrame`): the names of the approved fixed fields the
 * write did not carry as approved, so the person sees what to look at; never what either value was.
 */
export function workRefusedWriteLine(method: string, url: string, host: string, differs: readonly string[] = []): string {
  if (differs.length > 0) return `${workRefusedWriteLine(method, url, host)}${BROWSER_WORK_CARD_WORDS.fieldsDiffer(differs)}`
  const pattern = browserRunAddressPattern(url, host)
  if (pattern === null) return workWriteLine(method, null)
  const at = pattern.indexOf('?')
  if (at === -1) return `${method} ${pattern}（枠の外）`
  const valued = new Set<string>()
  try {
    for (const [k, v] of new URL(url).searchParams) if (v !== '') valued.add(k)
  } catch { /* the pattern was read from it: never here */ }
  const names = pattern.slice(at + 1).split('&').map(k => (valued.has(k) ? `${k}=…` : k))
  return `${method} ${pattern.slice(0, at)}?${names.join('&')}（枠の外）`
}

/**
 * The card's line of a write its promise never permits (`broken`), with the names that kept it out: a bound field that is not
 * as promised, or the fields the page sends and the approval never named (a site that got a new field). Names only. An added
 * one is the page's own text: only a short name the card can show as it is stands there, the rest as a count (one with a line break or another
 * control character never gets here: `promiseCheckOf`).
 */
export function workBrokenWriteLine(line: string, frame: BrowserPromiseFrame, broken: { reason: BrowserPromiseBroken; field: string }, sent: readonly string[]): string {
  if (broken.reason !== 'unexplained') return `${line}${BROWSER_WORK_CARD_WORDS.fieldsDiffer([broken.field])}`
  const added = browserConfirmUnexplained(frame, sent, browserPromiseImplicitField)
  const names = added.filter(n => n.length <= BROWSER_SKILL_LIMITS.fieldName && pressValueShowable(n)).slice(0, 5)
  return `${line}${BROWSER_WORK_CARD_WORDS.fieldsAdded(names, added.length - names.length)}`
}

// ── 事前テスト (design memo 「段14 事前テスト」 12-23; shared/core/browser-trial.ts) ─────────────────────────────────────

/**
 * Why the server would have refused the first write, in the member's words (never the code itself). A code not listed here
 * gets the general sentence.
 */
const TRIAL_REFUSED_WHY: Readonly<Record<string, string>> = {
  BROWSER_FRAME_MISMATCH: 'サイトに送ろうとした中身か送り先が、手順に書いてある書き込みと違っていました。',
  BROWSER_FRAME_USED_UP: '手順で決めた回数より多く、同じ所へ送ろうとしていました。',
  BROWSER_WRITE_IN_DOUBT: '前に同じ所へ送った書き込みが、届いたかどうか分からないままです。',
  BROWSER_PROMISE_BROKEN: '頼まれた値と違う値を送ろうとしていました。',
  BROWSER_PROMISE_CHECK_MISSING: '送る中身を、送る前に確かめられませんでした。',
  BROWSER_PROMISE_REQUIRED: '送る中身を、送る前に確かめられませんでした。',
  BROWSER_TYPE_NOT_GRANTED: 'あなたには、このサイトで AI に書き込みを任せる許可がありません。',
  BROWSER_NOT_ALLOWED: 'このサイトは、会社の設定でいま書き込みに使えません。',
  BROWSER_AI_STOPPED: '管理者が AI の動きを止めています。',
  BROWSER_SKILL_CHANGED: '試している間に、手順が直されました。',
  BROWSER_SKILL_NOT_APPROVED: 'この手順は、まだ会社で承認されていません。',
  BROWSER_SKILL_DRAFT_CHANGED: '試している間に、手順の下書きが直されたか、消されました。',
  BROWSER_DEVICE_ELSEWHERE: '試しを始めた PC と違う PC から、確かめようとしました。',
  BROWSER_DEVICE_NOT_REGISTERED: 'この PC は、まだブラウザ操作に使えるようになっていません。',
  'other-account': 'サイトに入っている人が、試しを始めたときと違いました。',
  'account-unread': 'サイトにだれが入っているか、読み取れませんでした。',
}

/** Why the run ended before a write fit a frame (the app's stop, or the server's end reason), in the member's words. */
const TRIAL_STOPPED_WHY: Readonly<Record<string, string>> = {
  'need-login': 'サイトへのログインが要りました。',
  'no-write': '手順どおりに進めても、送る所までたどり着けませんでした。',
  time: '時間内に、送る所まで進めませんでした。',
  expired: '時間内に、送る所まで進めませんでした。',
  'no-answer': '送る直前まで進みましたが、ACB のサーバーから答えが返ってきませんでした。',
  superseded: 'あとから始めた別の作業に、入れ替わりました。',
}

/**
 * What the member does next after a test that did not pass (one vocabulary for 事前テスト and the draft's 送らない試し): `fix`
 * — the procedure itself must change (the AI can do it), `retry` — the same procedure again, `admin` — someone else's to
 * change, `answer` — an earlier write's question first, `login` / `account` — the site's sign-in first, `look` — see on the site whether it is signed in.
 */
export type WorkTrialNextKind = 'fix' | 'retry' | 'admin' | 'answer' | 'login' | 'account' | 'look'
const TRIAL_NEXT_KIND: Readonly<Record<string, WorkTrialNextKind>> = {
  BROWSER_FRAME_MISMATCH: 'fix', BROWSER_FRAME_USED_UP: 'fix', BROWSER_PROMISE_BROKEN: 'fix', BROWSER_PROMISE_CHECK_MISSING: 'fix',
  BROWSER_PROMISE_REQUIRED: 'fix', 'no-write': 'fix',
  BROWSER_WRITE_IN_DOUBT: 'answer',
  BROWSER_TYPE_NOT_GRANTED: 'admin', BROWSER_NOT_ALLOWED: 'admin', BROWSER_AI_STOPPED: 'admin', BROWSER_SKILL_NOT_APPROVED: 'admin',
  BROWSER_DEVICE_NOT_REGISTERED: 'admin',
  'need-login': 'login', 'other-account': 'account', 'account-unread': 'look',
}
export const TRIAL_NEXT_WORDS: Readonly<Record<WorkTrialNextKind, string>> = {
  fix: 'AI に手順を直してもらってから、もう一度試してください。',
  retry: 'もう一度試してください。',
  admin: '管理者に相談してください。',
  answer: '前の書き込みのカードで「済んでいた」か「されていなかった」かを答えてから、もう一度試してください。',
  login: '開いた窓でサイトにログインしてから、もう一度試してください。',
  account: 'サイトに、いつもの人で入り直してから、もう一度試してください。',
  look: 'サイトを開いて、ログインした後の画面が出るか確かめてから、もう一度試してください。',
}

/** The next step of a test that did not pass (null: it passed). An unknown reason is retried (never a guess that it must be fixed). */
export function workTrialNext(t: Pick<WorkTrialSeen, 'outcome' | 'code'>): { kind: WorkTrialNextKind; text: string } | null {
  if (t.outcome === 'would_permit' || t.outcome === 'would_ask') return null
  const kind = t.outcome === 'unknown' ? 'retry' : (t.code !== null ? TRIAL_NEXT_KIND[t.code] : undefined) ?? 'retry'
  return { kind, text: TRIAL_NEXT_WORDS[kind] }
}

export const BROWSER_TRIAL_WORDS = {
  /** The plan card's first sentence of a run under test (before anything happens). */
  planFirst: '事前テストです。送る直前まで通して止め、サイトには何も送りません。',
  /** The result card's title. */
  title: '事前テストの結果',
  /** The write row's value: it was never sent. */
  notSent: '送っていません（事前テスト）',
  /** The same row when the window lost its hold: whether it left is not known. */
  maybeSent: '送られたか分かりません',
  /** The card's headings a `confirm: person` write would show the person (labels only). */
  cardHeadings: 'ACB で押す画面に出る項目',
  headline: {
    would_permit: '本番なら、ここで送れる状態でした。サイトには何も送っていません。',
    would_ask: '本番なら、送る前に「書いてよいか」を本人に聞く書き込みでした。サイトには何も送っていません。',
    refused: (why: string) => `本番なら、ここで止まります：${why}サイトには何も送っていません。`,
    stopped: (why: string) => `送る直前まで行けませんでした：${why}サイトには何も送っていません。`,
    unknown: 'サイトの窓とのつながりが途中で切れたため、結果は分かりません。サイトの画面で、何も入っていないことを確かめてください。',
  },
  refusedGeneral: 'サーバーが、この書き込みを認めませんでした。',
  stoppedGeneral: '作業が途中で終わりました。',
  /** The consultation AI's fixed words, by outcome (never a value, a code or the page's text). */
  forAi: {
    would_permit: '事前テストが済みました：本番なら送れる状態でした（サイトには何も送っていません）。結果はカードとして相談に出しました。',
    would_ask: '事前テストが済みました：本番なら、送る前に本人に「書いてよいか」を聞く書き込みでした（サイトには何も送っていません）。結果はカードとして相談に出しました。',
    refused: '事前テストが済みました：本番ならサーバーが止める書き込みでした（サイトには何も送っていません）。理由はカードとして相談に出しました。ユーザーにカードを見てもらってください。',
    stopped: '事前テストは、送る直前まで行けずに終わりました（サイトには何も送っていません）。理由はカードとして相談に出しました。ユーザーにカードを見てもらってください。',
    unknown: '事前テストの結果は分かりません（サイトの窓とのつながりが途中で切れました）。ユーザーに、カードを見てサイトの画面で確かめてもらってください。',
  },
  /** `trial` asked without a Skill (only a company Skill can be tested). */
  needsSkill: '事前テストは、会社や部署の Skill を使う作業でだけできます。skill に Skill の名前かパスを入れて頼み直してください。',
  /** A 事前テスト's card named by a request that is not one: it goes on only as a 事前テスト. */
  /** A real request (no card named) right after the member pressed ［そのまま進める］ on a 事前テスト's card (once). */
  decisionTrialPressed: 'ユーザーが［そのまま進める］を押したのは、事前テストのカードです。続けるなら、同じ頼みに trial: true を入れてもう一度頼んでください（サイトには何も送りません）。本番で書くなら、ユーザーに確かめてから、もう一度頼んでください。何もしていません。',
  decisionTrial: 'このカードは事前テストのものです。続けるときも事前テストとしてだけ続けられます（サイトには何も送りません）。同じ頼みに trial: true を入れて、decision にカードの番号を入れて頼み直してください。本番で書くなら、decision を入れずに新しく頼んでください。',
} as const

/** What one run under test came to, as the card and the AI are told it (the server's result, read with its own shape). */
export interface WorkTrialSeen {
  outcome: 'would_permit' | 'would_ask' | 'refused' | 'stopped' | 'unknown'
  code: string | null
  card: readonly string[] | null
}

/** The result card's headline for a run under test. */
export function workTrialHeadline(t: WorkTrialSeen): string {
  const TW = BROWSER_TRIAL_WORDS
  if (t.outcome === 'refused') return TW.headline.refused((t.code !== null ? TRIAL_REFUSED_WHY[t.code] : undefined) ?? TW.refusedGeneral)
  if (t.outcome === 'stopped') return TW.headline.stopped((t.code !== null ? TRIAL_STOPPED_WHY[t.code] : undefined) ?? TW.stoppedGeneral)
  return TW.headline[t.outcome]
}

/**
 * The result card of a run under test: its headline, the write it stopped at (the frame's line, never the page's address)
 * marked as not sent (or not known, when the window was lost), and for a write the person would press in ACB the card's headings (labels the Skill declares).
 */
export function workTrialCard(t: WorkTrialSeen, line: string | null, confirmed?: readonly string[]): BrowserCard {
  const TW = BROWSER_TRIAL_WORDS
  const sections: BrowserCardSection[] = []
  if (line !== null) sections.push({ heading: CW.writes, rows: [{ label: `1. ${line}`, value: read(t.outcome === 'unknown' ? TW.maybeSent : TW.notSent) }] })
  sections.push(...confirmedSections(confirmed))
  if (t.card && t.card.length > 0) sections.push({ heading: TW.cardHeadings, rows: t.card.map(h => ({ label: h, value: read('（本番では、ここに送る値が出ます）') })) })
  return {
    title: TW.title,
    state: t.outcome === 'would_permit' ? 'all_ok' : t.outcome === 'refused' ? 'ng' : 'not_read',
    headline: workTrialHeadline(t),
    sections,
    checks: [],
    notes: [...(t.outcome === 'unknown' && line !== null ? [CW.byHand(line)] : []), ...((n) => (n && t.outcome !== 'unknown' ? [n.text] : []))(workTrialNext(t))],
  }
}

/** A trial result as the server answered it, read with its own shape (anything else: null). */
export function workTrialSeenOf(v: unknown): WorkTrialSeen | null {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== 'object') return null
  const outcomes = ['would_permit', 'would_ask', 'refused', 'stopped', 'unknown'] as const
  const outcome = outcomes.find(o => o === r.outcome)
  if (!outcome) return null
  const code = typeof r.code === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(r.code) ? r.code : null
  const card = Array.isArray(r.card) && r.card.length <= 64 && r.card.every(h => typeof h === 'string' && h.length <= 200) ? r.card as string[] : null
  return { outcome, code, card }
}

/**
 * The way the window sends a held write for a write run's hooks (`BrowserBrowseSurface.enter`): a run under test gets one
 * that never sends (the shell's own guard: nothing it holds can reach the site, whatever decides it).
 */
export function workWindowSend<S extends (...a: never[]) => Promise<BrowserWriteOutcome>>(work: Pick<BrowserWorkHooks, 'trial'>, send: S): S | (() => Promise<BrowserWriteOutcome>) {
  return work.trial ? () => Promise.resolve<BrowserWriteOutcome>({ sent: false, stage: 'prepare' }) : send
}
