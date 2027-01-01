// The member's cards of the write runs (work.ts), and the one place their state changes: what a run's card shows, what it
// waits for (［任せる］, ［書いてよい］, ［申請する］, an earlier write's answer), the write in doubt until it is settled, the
// stopped cards a later request may continue, and every press on them. A run opens its card, asks through it and closes it
// (`WorkCard`); the member's windows read and press through `memberSide` (the callers check that the window shows the consultation).
//
// The server's one-time approval value stays in here: never in a view, a tool's answer or a log. Everything is this app's
// memory, per signed-in member. What a card says of the writes is read from the run's outcome (browser-work-outcome.ts).
import type { PressShot } from '../../../shared/browser-line-writes'
import type { RecordLine } from '../../../shared/browser-for-record'
import type { BrowserBrowseSurface, BrowserOperatorImage } from '../../../shared/browser-browse'
import {
  BROWSER_TRIAL_WORDS as TW, BROWSER_WORK_CARD_WORDS as CW, BROWSER_WORK_WORDS as W, pressMoneyText, workCardButtons, workPreviewStoppedCard, workRefusedWords, workValueNamed, workWriteLine,
  type PressCardItem, type WorkCardButtons, type WorkPlanValue,
} from '../../../shared/browser-frame-writes'
import { doubtNow, draftCanMend, type WorkEnd, type WorkOutcome, type WorkStopReason } from '../../../shared/browser-work-outcome'
import { BROWSER_WRITE_CARD_WORDS, type BrowserWriteAsk, type BrowserWriteGetResult, type BrowserWriteResultView, type BrowserWriteView } from '../../../shared/browser-line-writes'
import type { BrowserInspectionView } from '../../../shared/browser-inspection'
import type { FilledPicture } from '../../../shared/browser-filled-picture'
import { BROWSER_STOP_WORDS, browserStopScreen, trailForCard, type BrowserStopNext, type BrowserStopScreen, type OperatorTrailRecorder } from '../../../shared/browser-operator-trail'
import type { BrowserWaitingCard } from '../../../shared/browser-waiting-cards'
import type { WorkValue } from '../../../shared/browser-carried'
import { BROWSER_STOP_ANSWER_WORDS as AW, stopAnswerText } from '../../../shared/browser-stop-answer'
import type { ReminderCard, ReminderCardAct, ReminderChoice } from '../../../shared/reminder-views'
import type { BrowserFrameDoubt } from '../../../../shared/types/browser-frames'
import type { ReminderDesk, RunReminder } from '../reminders/desk'
import type { BrowserWorkInput } from './work'
import type { FrameWriteRecord, PressAsk, PromiseAsk } from './frame-writes'
import type { BrowserFramesApi, BrowserLinesAnswer } from './lines-api'
import { pause, signInPlace } from './page-operation'

export interface WorkCardsDeps {
  userId: () => string | null
  /** The member's open window of the domain: where it is decides whether a login is over. */
  window(companyId: string, host: string): Pick<BrowserBrowseSurface, 'address'> | null
  api: Pick<BrowserFramesApi, 'frameApprove' | 'frameConfirm' | 'frameGet'>
  reminders?: Pick<ReminderDesk, 'clearWaiting'>
  /** A card of this company began or stopped waiting for the person. */
  onWaiting?(companyId: string): void
  /** How long a stopped card's question is listed as waiting (default `DECISION_MS`; tests shorten it). */
  decisionMs?: number
  now?: () => number
}

/** The request a card is of: whose, where, what it follows (a Skill, or a draft by its id) and its words. */
export interface WorkRequest {
  /** Taken with `userId`, as the request begins (`WorkCards.signIn`). */
  signIn: number
  userId: string; companyId: string; host: string; conversationId: string | null
  follows: string | null; trial: boolean; task: string
  /** The record the work is for, in one line as it stands now (for-record.ts). */
  about?: () => RecordLine
  /** What a stopped card of it keeps to go on with: the request as made, and the answers of the stops before this one. */
  kept: KeptRequest
  /** The record it was asked for (for-record.ts), or null. */
  record: string | null
  answers: readonly StopAnswered[]
}

/** One stopped card's question and what the person answered it: ［そのまま進める］, or their choice or line. */
export interface StopAnswered { question: string; answer: 'proceed' | { text: string } }

/**
 * The request a stopped card goes on with (work.ts `BrowserWorkInput`'s own parts): what the consultation AI passes when it
 * asks again is not taken, so an answer can never become part of another piece of work. Data only: `forRecord` is the
 * current call's own (its wrapper tells the record how that very run ended, for-record.ts).
 */
export type KeptRequest = Pick<BrowserWorkInput, 'task' | 'said' | 'values' | 'items' | 'files' | 'picked' | 'ownWords' | 'remind'>

/** What a run's card starts with; the rest is empty until the run says so. */
type CardStart = Pick<Entry, 'runId' | 'sentences'> & Partial<Pick<Entry, 'addresses' | 'values' | 'mine' | 'planHash' | 'approvalToken' | 'trails' | 'reminder' | 'noReminder'>> & { phase: 'preparing' | 'ready' | 'running' }

/** Until when a card waits, and what cuts the wait (the run's stop). */
interface CardWait { until: number; signal: AbortSignal }

const STOP_CHECK_MS = 500
const KEPT_CARDS = 100
/** How long a stopped card's answer may be continued (the member's ［そのまま進める］ → the AI's new request). */
const DECISION_MS = 30 * 60_000
/** How long a login card waits, after ［開いてログインする］, for the member to come back to ACB (then they ask again). */
const LOGIN_WAIT_MS = 10 * 60_000
/** A permit's 5 s and the 30 s after it (the server's window before a write in doubt can be answered about). */
const CONFIRM_AFTER_MS = 35_000

/** The site's page as filled, beside what is asked and gone with it (never in a tool's answer or a log). */
interface Pictured { picture: FilledPicture }

interface Entry {
  userId: string
  companyId: string
  runId: string
  host: string
  phase: BrowserWriteView['phase']
  values: WorkPlanValue[]
  /** The member's own values the work may type (whole), for the card. */
  mine: WorkValue[]
  sentences: string[]
  about?: () => RecordLine
  /** Where it writes and reads, address by address (folded on the card). */
  addresses?: string[]
  planHash: string | null
  /** The server's one-time approval value: never in a view, a tool's answer or a log. */
  approvalToken: string | null
  card: BrowserWriteView['card']
  readAt: string | null
  message: string | null
  result: BrowserWriteResultView | null
  /** The card's press or ［やめる］, waited for by the run (set while the card is up). */
  decide: ((d: 'approved' | 'cancelled') => void) | null
  /**
   * The write in doubt the person may answer about (the server's write and from when), or null. `runId`: the frames run it
   * belongs to when not this card's own (the write ledger: an earlier request's write, asked before this one writes).
   */
  inDoubt: { write: number; from: string | null; line: string; runId?: string } | null
  /** How the last write in doubt was settled: the person's answer or the site's (done / not_done), or `gone` (answered elsewhere). */
  doubtSettled: 'done' | 'not_done' | 'gone' | null
  /** A write may have gone out with no record: a recorded one found not saved never makes this card say so of the run. */
  unrecorded?: boolean
  /** The consultation the card was made in: the windows that may press it are the ones that show it. */
  conversationId: string | null
  /** A press on its way (［任せる］ or the answer): a second one from another window waits for it, never asks again. */
  pressing: Promise<unknown> | null
  /** The operator's trails (the preview's when there was one, the work's), read live for the card. */
  trails: OperatorTrailRecorder[]
  /** What the stopped card asks of the member first (its question, or the window), or null. */
  next: BrowserStopNext | null
  /** Since when, and until when (ms), the card waits for the person now (a press, ［任せる］ or an ask); null: it does not. */
  waits?: { since: number; until: number } | null
  /** The screen the operator last looked at when it stopped to ask (beside `next` only; memory only). */
  screen: BrowserStopScreen | null
  /** A run of the member's own draft that stopped where the draft can be mended: the card offers the AI's fix. */
  fixDraft?: true | null
  /** A write outside the run's promise the card asks about now (its line and items; the person's card only), or null. */
  ask?: (BrowserWriteAsk & Pictured & { seq: number }) | null
  /** The card's ［書いてよい］／［書かない］, waited for by the writer (set while `ask` is up). */
  answerAsk?: ((allow: boolean) => void) | null
  /** 催促 offered with its request, or entrusted with it. */
  reminder?: RunReminder | null
  /** The record 催促 were asked for about with this request, when they could not be made ready: its press's card says so. */
  noReminder?: string
  /** The server took the person's press for a write of this run: whether that write arrived decides about the 催促, no later press. */
  pressWent?: true
  /** The writes in doubt (their numbers) not answered yet: with every one 「されていなかった」 the 催促 go, with one done they stay. */
  reminderHangsOn?: Set<number> | null
  /** A write the person sends from ACB waiting for their press (the person's card only), or null. */
  press?: { seq: number; does: string; address: string; verb: string; items: PressCardItem[]; unplanned?: true; again?: true; sent?: PressAsk['sent']; shots?: PressShot[] } & Pictured | null
  /**
   * The card's ［申請する］ (true) or ［やめる］ (false), waited for by the writer (set while `press` is up): `pressed` once the
   * server took the press, `denied`, `failed` (not taken), `gone` (the wait ended meanwhile). The one-time value stays in
   * the closure behind it.
   */
  answerPress?: ((pressed: boolean) => Promise<'pressed' | 'denied' | 'failed' | 'gone'>) | null
}

/** How many times the person's press is sent when no answer came (the server answers the same press the same). */
const PRESS_TRIES = 3

/**
 * A stopped card that asks the member to decide (agent-browser.md "The stopped card's answer"): what the next request must
 * match to continue it — the site, the Skill as the AI named it, the consultation — and the operator's question, which goes
 * back only to the next run's operator (never to the consultation AI). `choice` once the member pressed.
 */
interface Decidable {
  host: string; skill: string | null; conversationId: string | null; question: string; choice: 'proceed' | 'stop' | null; at: number; used: boolean
  /**
   * The request the card stopped, and its record: the card's answer goes on only when that same request is asked again
   * (`sameRequest`, Codex review of D-1: never another request in the same consultation).
   */
  kept: KeptRequest
  record: string | null
  answers: readonly StopAnswered[]
  /** The card offered the answer field: only then is a choice or a line taken. */
  answerable: boolean
  /** What they chose or wrote (with `choice: 'proceed'`). */
  answer?: string
  /** A 事前テスト card pressed, then a real request without its number: refused once with the trial words, then left alone. */
  warned?: true
  /**
   * The card came from a 事前テスト (a run that sends nothing): it is continued only as a 事前テスト again, never as a run
   * that writes — whatever the request says (the card, not the AI's words, decides what kind of run continues it).
   */
  trial: boolean
  /**
   * A login card (`need-login` of a run that wrote nothing; design memo 「ログインで止まったら続きから」 12-23): `waiting` once
   * the member pressed ［開いてログインする］, `returned` once they came back to ACB (the one continuation, sent once), then
   * `used` when the new run starts. It never carries a decision: the next run gets no 「そのまま進める」 (Codex review 1).
   */
  login?: 'shown' | 'waiting' | 'returned'
  /**
   * A login card: the sign-in page the run stopped on (its origin and path only). Coming back to ACB counts as `returned`
   * only once the site's window has left it (owner 12-23, D-2): still there, the card keeps waiting.
   */
  signInAt?: string
  /** The site's account the stopped request was made with (a Skill's `account_marker`, its digest): what continues it writes to no other. */
  account?: string
  /** When the card was kept (a login card's whole life is bounded by it). */
  shownAt: number
}

/** A request's task as a card keeps it: spaces folded (the same request asked again matches). */
const sameTask = (task: string) => task.normalize('NFC').replace(/\s+/g, ' ').trim()
/**
 * What makes two requests the same piece of work: its words and everything it would write. The person's limits and this
 * turn's words differ from turn to turn; the kept ones are used.
 */
const sameRequest = (a: KeptRequest, b: KeptRequest): boolean => {
  const of = (r: KeptRequest) => JSON.stringify([sameTask(r.task), r.values ?? [], r.items ?? [], r.files ?? [], r.picked ?? [], r.remind ?? null])
  return of(a) === of(b)
}

/** The screen the operator stopped on, as its card keeps it (memory only). */
const stopScreen = (image: BrowserOperatorImage | null | undefined) => browserStopScreen(image, bytes => Buffer.from(bytes).toString('base64'))
/** The trails that did anything, as a view's field (absent when none). */
const trailOf = (trails: readonly OperatorTrailRecorder[]) => {
  const trail = trailForCard(trails.map(t => t.view()))
  return trail ? { trail } : {}
}

/**
 * A stopped preview's view: what it asks of the member first (`next`), the fixed reason once, the operator's trail folded
 * beside it.
 */
const previewStoppedView = (host: string, end: WorkEnd, at: number, trail: OperatorTrailRecorder, next: BrowserStopNext | null, screen: BrowserStopScreen | null, fromDraft: boolean, framesUnread: number | undefined): BrowserInspectionView => ({
  card: workPreviewStoppedCard(end, framesUnread), readAt: new Date(at).toISOString(), siteLabel: host, ...trailOf([trail]),
  ...(next ? { next, ...(screen ? { screen } : {}) } : {}),
  // A draft's preview that stopped where the draft can be mended, asking nothing else: the AI's fix is one press.
  ...(fromDraft && next === null && draftCanMend(end) ? { fixDraft: true as const } : {}),
})

/** What a stopped card asks that a later request may continue: the member's answer (true), the login, or nothing. */
export const stopAsks = (next: BrowserStopNext | null): boolean | 'login' => (next?.kind === 'decide' ? true : next?.kind === 'login' && next.resume ? 'login' : false)

/** The card's result lists (the write card's shape): done, not sent, unknown and what to check by hand. */
function resultOf(outcome: WorkOutcome<FrameWriteRecord>, headline: string): BrowserWriteResultView {
  const lines = (records: readonly FrameWriteRecord[]) => records.map(r => r.line)
  const unknown = lines(outcome.inDoubt)
  // Shown only when nothing was written at all (a later write that went would hold the same values), and not for what the
  // person's own stop kept back: that is not the app stopping a send.
  const { end } = outcome
  const byStop = end.kind === 'stopped' && (end.why === 'stop-button' || end.why === 'ai-stopped')
  const nothingWritten = !byStop && end.kind !== 'unknown' && outcome.done.length === 0 && outcome.inDoubt.length === 0 && outcome.notDone.every(r => r.outcome === 'refused' || r.outcome === 'not-sent')
  // A send outside the plan that was then put to the person and refused by them: theirs, not the app's.
  const theyRefused = outcome.notDone.some(r => r.why === 'not-pressed')
  const tried = nothingWritten ? [...new Set(outcome.notDone.flatMap(r => (theyRefused && r.unplanned ? [] : r.contents ?? [])))].slice(0, 5) : []
  return { ...(tried.length > 0 ? { tried } : {}), outcome: outcome.result, headline, done: lines(outcome.done), notDone: lines(outcome.notDone), unknown, byHand: unknown.map(CW.byHand), confirm: null }
}

/** The result of a run that stopped before its work began (no write was held). */
const stoppedResult = (why: WorkStopReason): BrowserWriteResultView => ({ outcome: 'stopped', headline: W.stoppedBy[why], done: [], notDone: [], unknown: [], byHand: [], confirm: null })

/** From when the server takes the person's answer: the permit + 5 s + 30 s (its estimate; it decides on both clocks). */
function confirmableAt(permittedAt: string | null): string | null {
  const at = permittedAt === null ? Number.NaN : Date.parse(permittedAt)
  return Number.isFinite(at) ? new Date(at + CONFIRM_AFTER_MS).toISOString() : null
}

/** What the card asks about a write in doubt, at the time `at`: its buttons work from the server's time on (it decides again at the press). */
export const doubtAskedAt = (doubt: { from: string | null; line: string }, at: number): NonNullable<BrowserWriteResultView['confirm']> =>
  ({ from: doubt.from, canNow: doubt.from === null || at >= Date.parse(doubt.from), line: doubt.line })

/** A preview value given as the member's value N (`<<値N>>`) is shown as which of theirs it is, never as the number. */
const ownValueShown = (value: string, mine: ReadonlyArray<{ label: string; value: string }>): string => {
  const named = workValueNamed(value, mine)
  return 'text' in named && named.text !== value ? BROWSER_WRITE_CARD_WORDS.ownValueRef(mine.find(m => m.value === named.text)?.label ?? '') : value
}

/** What of a card's state is shown; what it waits with (the approval value, the presses' answers) is not in it. */
export type WorkCardShown = Pick<Entry, 'host' | 'phase' | 'values' | 'mine' | 'sentences' | 'addresses' | 'planHash' | 'card' | 'readAt' | 'message' | 'result' | 'inDoubt' | 'trails' | 'next' | 'screen' | 'fixDraft' | 'ask' | 'press' | 'about'>

/** The card as the member sees it at the time `at` (ms), with the 催促 as they stand. Pure: the card's owner reads both. */
export function workCardView(e: WorkCardShown, at: number, reminders: ReminderCard | undefined): BrowserWriteView {
  // A write in doubt: ［済んでいた］［されていなかった］. The one thing on a card that changes by the clock alone.
  const result = e.result && e.inDoubt ? { ...e.result, confirm: doubtAskedAt(e.inDoubt, at) } : e.result
  return {
    title: CW.title, siteLabel: e.host, phase: e.phase, values: e.values.map((v, i) => ({ name: `v${i + 1}`, label: v.label, value: ownValueShown(v.value, e.mine), needsConfirm: false, confirmed: false })),
    sentences: [...e.sentences], ...(e.about ? { about: e.about() } : {}), ...(e.addresses?.length ? { addresses: [...e.addresses] } : {}), card: e.card, readAt: e.readAt, contentHash: e.phase === 'ready' ? e.planHash : null, message: e.message,
    result, ...(e.phase === 'ready' ? { cancellable: true } : {}), ...trailOf(e.trails), ...(e.next ? { next: e.next, ...(e.screen ? { screen: e.screen } : {}) } : {}),
    ...(e.ask ? { ask: { seq: e.ask.seq, does: e.ask.does, address: e.ask.address, items: [...e.ask.items], ...(e.ask.unseen ? { unseen: e.ask.unseen.map(u => ({ ...u })) } : {}), ...(e.ask.afterReply ? { afterReply: true as const } : {}) } } : {}), ...(e.fixDraft ? { fixDraft: true as const } : {}),
    ...(e.press ? { press: { seq: e.press.seq, does: e.press.does, address: e.press.address, verb: e.press.verb, items: e.press.items.map(i => ({ ...i })), ...(e.press.shots ? { shots: e.press.shots } : {}), ...(e.press.unplanned ? { unplanned: true as const } : {}), ...(e.press.again ? { again: true as const } : {}), ...(e.press.sent ? { sent: e.press.sent } : {}) } } : {}),
    ...((e.press ?? e.ask)?.picture ? { picture: (e.press ?? e.ask)!.picture! } : {}),
    ...(e.mine.length > 0 ? { mine: e.mine.map(v => ({ ...v })) } : {}),
    // That there are none is said where the request is pressed for, not again afterwards.
    ...(reminders && (reminders.is !== 'none' || e.press) ? { reminders } : {}),
  }
}

export function createWorkCards(deps: WorkCardsDeps) {
  const now = deps.now ?? Date.now
  const decisionMs = () => deps.decisionMs ?? DECISION_MS
  /** `next` with its answer field when the run may take one (`options` null: it may not): the deadline is set here, once. */
  const offering = (next: BrowserStopNext | null, options: readonly string[] | null): BrowserStopNext | null =>
    (next?.kind === 'decide' && options ? { ...next, answer: { options: [...options], until: new Date(now() + decisionMs()).toISOString() } } : next)
  const entries = new Map<string, Entry>()
  /**
   * The sign-in the cards kept now belong to; every sign-out (also the one before another server is saved) begins the next.
   * A run still on its way then ends without leaving a card of it to whoever is signed in after.
   */
  let signIn = 0
  const key = (userId: string, companyId: string, runId: string) => `${userId}|${companyId}|${runId}`
  const keep = (e: Entry) => {
    const k = key(e.userId, e.companyId, e.runId)
    entries.delete(k)
    entries.set(k, e)
    while (entries.size > KEPT_CARDS) entries.delete(entries.keys().next().value as string)
  }

  /** The card waits for the person from now until `until` (ms): the app's window is told (受け箱, a plugin's screen). */
  const waitFrom = (e: Entry, until: number) => {
    e.waits = { since: now(), until }
    deps.onWaiting?.(e.companyId)
  }
  /** It no longer waits (pressed, answered, its time, the run cut). */
  const waitEnds = (e: Entry) => {
    // Another wait of the same card still open (a press while an ask is up): it stays listed.
    if (!e.waits || (e.press && e.answerPress) || (e.ask && e.answerAsk) || e.decide) return
    e.waits = null
    deps.onWaiting?.(e.companyId)
  }

  const viewOf = (e: Entry): BrowserWriteView => workCardView(e, now(), e.reminder ? e.reminder.card() : e.noReminder ? { is: 'none' } : undefined)

  /** Stopped cards that ask the member to decide, and their answers (main's memory, per member; agent-browser.md "The stopped card's answer"). */
  const decidables = new Map<string, Decidable>()
  /**
   * Until when a stopped card waits for the member, or null: it does not (answered, used). A login card waits on after its
   * ［開いてログインする］, until they came back.
   */
  const decidableUntil = (d: Decidable): number | null => {
    if (d.used || d.choice !== null || d.login === 'returned') return null
    const until = d.shownAt + decisionMs()
    return d.login === 'waiting' ? Math.max(until, d.at + LOGIN_WAIT_MS) : until
  }
  /** Tells the window once when a card nobody answered stops waiting. */
  const tellExpiry = (companyId: string, d: Decidable) => {
    const until = decidableUntil(d)
    if (until === null || !deps.onWaiting) return
    // A login card's wait may have moved on meanwhile: looked at again then.
    setTimeout(() => { const later = decidableUntil(d); if (later !== null && later > now()) tellExpiry(companyId, d); else if (later !== null) deps.onWaiting?.(companyId) }, Math.max(1, until - now())).unref?.()
  }
  /** A stopped card whose answer can continue the request: its question, or the login (`stopAsks`). Anything else keeps nothing. */
  const keepDecidable = (of: WorkRequest, cardId: string, next: BrowserStopNext | null, signInAt: string | null | undefined, account: string | null) => {
    const asks = stopAsks(next)
    if (asks === false || of.signIn !== signIn) return
    const { userId, companyId, host, follows, conversationId, trial, kept: request, record, answers } = of
    const k = key(userId, companyId, cardId)
    decidables.delete(k)
    const kept: Decidable = {
      host, skill: follows, conversationId, trial, kept: request, record, answers, answerable: next?.kind === 'decide' && next.answer !== undefined,
      choice: null, at: now(), shownAt: now(), used: false, ...(account ? { account } : {}),
      ...(next?.kind === 'decide' ? { question: next.question } : { question: '', login: 'shown' as const, ...(signInAt ? { signInAt } : {}) }),
    }
    decidables.set(k, kept)
    while (decidables.size > KEPT_CARDS) decidables.delete(decidables.keys().next().value as string)
    deps.onWaiting?.(companyId)
    tellExpiry(companyId, kept)
  }

  /**
   * A read run (features/browser/browse.ts) met the site's login: its card's ［開いてログインする］ is taken here like a
   * write run's, so the member's coming back goes on once. It read and wrote nothing, so it keeps nothing but the site and
   * the consultation. False: the card offers nothing.
   */
  const loginAsk = (of: { companyId: string; conversationId: string; host: string }, cardId: string, signInAt: string | null): boolean => {
    const userId = deps.userId()
    if (!userId) return false
    keepDecidable({ ...of, signIn, userId, follows: null, trial: false, task: '', kept: { task: '', said: [], values: [], items: [] }, record: null, answers: [] }, cardId, { kind: 'login', resume: true }, signInAt, null)
    return true
  }

  // A stopped preview's card (no plan, so no frames run card): named by the preview's operator run (`bo_…`), shown by the
  // generic card through the inspection card's IPC like a read run's; memory only, this member's.
  const previews = new Map<string, BrowserInspectionView>()
  const keepPreview = (userId: string, companyId: string, runId: string, view: BrowserInspectionView) => {
    const k = key(userId, companyId, runId)
    previews.delete(k)
    previews.set(k, view)
    while (previews.size > KEPT_CARDS) previews.delete(previews.keys().next().value as string)
  }

  /** The write in doubt settled on the card: a person's answer (theirs, or one the server already holds), or the site's late one. */
  async function settleDoubt(e: Entry, to: 'done' | 'not_done', headline: string): Promise<void> {
    const doubt = e.inDoubt
    if (!doubt || !e.result) return
    // Only the one answered: another write of the same line is still not known.
    const at = e.result.unknown.indexOf(doubt.line)
    const unknown = e.result.unknown.filter((_, i) => i !== at)
    e.result = {
      ...e.result, headline: to === 'not_done' && e.unrecorded ? e.result.headline : headline, unknown,
      done: to === 'done' ? [...e.result.done, doubt.line] : e.result.done,
      notDone: to === 'not_done' ? [...e.result.notDone, doubt.line] : e.result.notDone,
      byHand: unknown.map(CW.byHand), confirm: null,
    }
    e.inDoubt = null
    e.doubtSettled = to
    // Asked on a later request's card, the 催促 are still those of the request the write was of.
    const of = doubt.runId ? mine(e.userId, e.companyId, doubt.runId) : e
    if (of?.reminderHangsOn?.delete(doubt.write)) {
      if (to === 'done') of.reminderHangsOn = null
      else if (of.reminderHangsOn.size === 0) await of.reminder?.notSent()
    }
  }

  /**
   * Read the run again (`GET /browser-frame-runs/:runId`) and take what the server holds of the write in doubt: an answer
   * already kept (`confirmed`), a late sure answer of the site (its state moved), or its time (`confirmableAt`). Nothing
   * read → as it was.
   */
  async function syncDoubt(e: Entry): Promise<void> {
    const doubt = e.inDoubt
    if (!doubt) return
    const got = await Promise.resolve().then(() => deps.api.frameGet(e.companyId, doubt.runId ?? e.runId)).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
    if (got.kind !== 'ok') return
    const w = (got.value as { writes?: unknown } | null)?.writes
    const write = Array.isArray(w) ? (w as Array<Record<string, unknown>>).find(x => x?.write === doubt.write) : undefined
    if (!write) return
    const told = doubtNow(write)
    if (told?.is === 'open') doubt.from = told.from
    else if (told) await settleDoubt(e, told.is, told.is === 'done' ? (told.by === 'person' ? CW.confirmedDone : CW.lateDone) : told.by === 'person' ? CW.confirmedNotDone : told.by === 'app' ? CW.confirmSettledElsewhere : CW.lateRefused)
  }

  /** This member's card (the main window's IPC asks it; the renderer never gets the approval value). */
  function mine(userId: string | null, companyId: string, runId: string): Entry | null {
    if (!userId) return null
    return entries.get(key(userId, companyId, runId)) ?? null
  }

  /**
   * The card waits for one answer of the person: shown and listed as waiting until they give it, its time is over or the
   * run is cut (then `otherwise`). It ends once, and what was shown for it goes first.
   */
  function waitOn<T>(e: Entry, { until, signal }: CardWait, otherwise: T, show: (end: (answer: T) => void, waiting: () => boolean) => void, hide: () => void): Promise<T> {
    return new Promise<T>((resolve) => {
      let open = true
      let timer: ReturnType<typeof setTimeout> | undefined
      let cut = () => {}
      const end = (answer: T) => {
        if (!open) return
        open = false
        clearTimeout(timer)
        signal.removeEventListener('abort', cut)
        hide()
        waitEnds(e)
        resolve(answer)
      }
      cut = () => end(otherwise)
      timer = setTimeout(cut, Math.max(0, until - now()))
      signal.addEventListener('abort', cut, { once: true })
      show(end, () => open)
      waitFrom(e, until)
      if (signal.aborted) cut()
    })
  }

  /** The number of the last question put up, of every card: none is given twice. */
  let asked = 0
  /** A run's card, put up for the member (`runId`'s earlier card, when there was one, is replaced). */
  function open(of: WorkRequest, start: CardStart) {
    const e: Entry = {
      values: [], mine: [], planHash: null, approvalToken: null, trails: [], ...start,
      userId: of.userId, companyId: of.companyId, host: of.host, conversationId: of.conversationId, about: of.about,
      card: null, readAt: null, message: null, result: null, decide: null, inDoubt: null, doubtSettled: null, pressing: null, next: null, screen: null,
    }
    if (of.signIn === signIn) keep(e)
    return {
      /** The labels of the buttons on it now (what the consultation AI is told stands there). */
      buttons: (): WorkCardButtons => workCardButtons(viewOf(e)),
      /** The run stopped before its work: the headline says why, once. */
      stopped(why: WorkStopReason): void {
        e.phase = 'failed'
        e.inDoubt = null
        e.result = stoppedResult(why)
      },
      /**
       * Earlier requests' writes in doubt, asked one by one (［済んでいた］／［されていなかった］, the earlier run's own
       * confirm). Null: every one was not done, the work may go on; else why it does not. `cutBy`: why the run was cut
       * meanwhile, or null.
       */
      async askEarlier(doubts: readonly BrowserFrameDoubt[], { until, signal }: CardWait, cutBy: () => WorkStopReason | null): Promise<WorkStopReason | null> {
        for (const d of doubts) {
          const line = workWriteLine(d.frame.method, d.frame.path, d.frame.query ?? null)
          e.inDoubt = { write: d.write, from: d.confirmableAt, line, runId: d.runId }
          e.doubtSettled = null
          e.result = { outcome: 'unknown', headline: CW.earlierDoubt, done: [], notDone: [], unknown: [line], byHand: [CW.byHand(line)], confirm: null }
          await syncDoubt(e)
          while (e.inDoubt) {
            const why = cutBy()
            if (why !== null) return why
            if (now() >= until) return 'earlier-unknown'
            await pause(STOP_CHECK_MS, signal)
          }
          if (e.doubtSettled === 'done') return 'earlier-done'
          if (e.doubtSettled !== 'not_done') return 'earlier-unknown'
        }
        e.inDoubt = null
        e.result = null
        return null
      },
      /** ［任せる］ (true once the server took it) or ［やめる］, its time or the run's cut. The one-time value is gone either way. */
      async entrusted(wait: CardWait): Promise<boolean> {
        const a = await waitOn<'approved' | 'cancelled'>(e, wait, 'cancelled', (end) => { e.decide = end }, () => { e.decide = null })
        e.approvalToken = null
        return a === 'approved'
      },
      /** ［書いてよい］ (true) or ［書かない］ about a write outside the run's promise. */
      mayWrite: (q: PromiseAsk, picture: FilledPicture, wait: CardWait): Promise<boolean> =>
        waitOn(e, wait, false, (end) => { e.ask = { seq: ++asked, picture, does: q.does, address: q.address, items: q.items, ...(q.unseen ? { unseen: q.unseen } : {}), ...(q.afterReply ? { afterReply: true as const } : {}) }; e.answerAsk = end }, () => { e.ask = null; e.answerAsk = null }),
      /**
       * ［申請する］ for a held write registered as `seq`: `send` sends the press to the server (again when no answer came: the
       * server answers the same press the same), and only its yes is `pressed`.
       */
      pressed: (q: PressAsk, picture: FilledPicture, seq: number, wait: CardWait, send: () => Promise<BrowserLinesAnswer>): Promise<{ kind: 'pressed'; seq: number } | { kind: 'denied' } | { kind: 'failed' }> =>
        waitOn<{ kind: 'pressed'; seq: number } | { kind: 'denied' } | { kind: 'failed' }>(e, wait, { kind: 'denied' }, (end, waiting) => {
          const answer = async (pressed: boolean) => {
            if (!waiting()) return 'gone' as const
            if (!pressed) { end({ kind: 'denied' }); return 'denied' as const }
            for (let i = 0; i < PRESS_TRIES; i++) {
              const a = await send()
              // The wait ended meanwhile (the run stopped, its time): the writer sends nothing for it.
              if (!waiting()) return 'gone' as const
              if (a.kind === 'ok') { end({ kind: 'pressed', seq }); return 'pressed' as const }
              if (a.kind === 'refused') break
            }
            end({ kind: 'failed' })
            return 'failed' as const
          }
          e.press = { picture, seq, does: q.does, address: q.address, verb: q.verb, items: q.items, ...(q.shots ? { shots: q.shots } : {}), ...(q.unplanned ? { unplanned: true as const } : {}), ...(q.again ? { again: true as const } : {}), ...(q.sent ? { sent: q.sent } : {}) }
          // Which of the member's own values goes as an amount (the target's `money` field), so the card writes it as one afterwards too.
          e.mine = e.mine.map(v => (q.items.some(i => i.money && i.label === v.label && i.value === pressMoneyText(v.value)) ? { ...v, money: true as const } : v))
          e.answerPress = answer
        }, () => { e.press = null; e.answerPress = null }),
      /** A 事前テスト's end: its one result. */
      tried(card: NonNullable<Entry['card']>, result: BrowserWriteResultView): void {
        e.card = card
        e.readAt = new Date(now()).toISOString()
        e.phase = 'finished'
        e.result = result
      },
      /**
       * The work's end, as the outcome tells it: the result, the 催促 (gone where nothing asked for can have reached the site,
       * waiting while it is in doubt), what the card asks of the member next, and the write they may answer about.
       */
      async finished(got: {
        outcome: WorkOutcome<FrameWriteRecord>; card: NonNullable<Entry['card']>; receipts: ReadonlyArray<NonNullable<BrowserWriteResultView['receipts']>[number]>; afterSend?: readonly string[]
        next: BrowserStopNext | null; options: readonly string[] | null; screen: BrowserOperatorImage | null | undefined; signInAt: string | null | undefined; account: string | null; fromDraft: boolean
      }): Promise<void> {
        const { outcome } = got
        const next = offering(got.next, got.options)
        e.unrecorded = outcome.unrecorded
        // The 催促 went with the person's press: where nothing pressed can have reached the site they go too, also with a draft
        // kept before it, which needed no press. In doubt, they wait (nothing goes without a number) until the person says of
        // each such write whether it was saved.
        if (outcome.request.is === 'not-taken') await e.reminder?.notSent()
        else if (e.reminder && outcome.request.is === 'in-doubt' && outcome.request.writes) e.reminderHangsOn = new Set(outcome.request.writes)
        e.card = got.card
        e.readAt = new Date(now()).toISOString()
        e.phase = 'finished'
        e.result = { ...resultOf(outcome, got.card.headline), ...(got.afterSend ? { afterSend: [...got.afterSend] } : {}), ...(got.receipts.length > 0 && outcome.end.kind === 'done' ? { receipts: got.receipts.map(r => ({ ...r })) } : {}) }
        e.next = next
        keepDecidable(of, e.runId, next, got.signInAt, got.account)
        // The screen it stopped on goes beside what the card asks (memory only, this member's card).
        e.screen = next ? stopScreen(got.screen) : null
        // A draft's run that stopped where the draft can be mended, asking nothing else and with nothing written (done, in doubt
        // or answered by the site): the AI's fix is one press on this card. After a write, none: the card says what was done.
        e.fixDraft = got.fromDraft && (next === null || next.kind === 'question') && !outcome.reached && draftCanMend(outcome.end) ? true : null
        // The write in doubt the server knows (it had a permit): the person may answer about it on the card, past its window —
        // an unknown one, else a refused one nobody found unchanged (agent-browser.md "Sent is not done").
        const doubt = outcome.ask
        e.inDoubt = doubt ? { write: doubt.write as number, from: confirmableAt(doubt.permittedAt ?? null), line: doubt.line } : null
        // The server's own time for the answer (and whatever it already knows of that write) drives the card's buttons.
        if (e.inDoubt) await syncDoubt(e)
      },
      /** Nothing on it is left for the member to answer or do. */
      rests: (): boolean => e.next === null && e.inDoubt === null,
      /** The run is over, however it ended: nothing on the card waits, and a card nobody finished is a failed one. */
      close(): void {
        e.decide?.('cancelled')
        if (e.phase !== 'finished' && e.phase !== 'failed') e.phase = 'failed'
      },
    }
  }

  /**
   * The stopped card this request continues, answered by the member here: named by the AI (`cardId`), or — none named — a
   * card of this very consultation they answered. `question` goes back only to the next operator, never to the consultation
   * AI (null: a login, which carries no decision); `kept`: the request it goes on with; `answers`: every answer so far;
   * `account`: the site's account it goes on with. Null: it continues none; `refused`: not that one.
   */
  function continued(of: WorkRequest, cardId: string | null, ofRow: boolean): { refused: string } | { kept: KeptRequest | null; answers: StopAnswered[]; account: string | null; use(): void } | null {
    const { userId, companyId, host, follows, trial, kept: asked, record } = of
    // A login card with no answer before it carries none: the request is taken as it is asked now.
    const holds = (d: Decidable) => d.login === undefined || d.answers.length > 0
    const taking = (d: Decidable) => ({
      kept: holds(d) ? d.kept : null,
      answers: [...d.answers, ...(d.login === undefined ? [{ question: d.question, answer: d.answer !== undefined ? { text: d.answer } : 'proceed' as const }] : [])],
      account: d.account ?? null, use: () => { d.used = true },
    })
    // A decide card goes on only after ［そのまま進める］ or an answer; a login card only after the member came back to ACB
    // from its ［開いてログインする］.
    const pressed = (d: Decidable) => (d.login !== undefined ? d.login === 'returned' : d.choice === 'proceed')
    if (cardId !== null) {
      // The AI naming a card is never enough: pressed, in time, and the very request it was asked for.
      const d = decidables.get(key(userId, companyId, cardId))
      if (!d || d.used || !pressed(d) || d.host !== host || d.skill !== follows || now() - d.at > DECISION_MS
        || (d.conversationId !== null && d.conversationId !== of.conversationId) || (holds(d) && !sameRequest(d.kept, asked))) return { refused: W.badDecision }
      // A 事前テスト's card goes on only as a 事前テスト (it never becomes a run that writes), and a real card never as one.
      if (d.trial !== trial) return { refused: d.trial ? TW.decisionTrial : W.badDecision }
      return holds(d) && d.record !== record ? { refused: W.decisionRecord } : taking(d)
    }
    if (!of.conversationId || ofRow) return null
    // No card named: the member's answer in this very consultation is found here (whole-picture check 4, item 9: the
    // member's bubble carries no card number and no tool word). Only the same request again (Codex review of D-1);
    // anything else is a new piece of work.
    const own = `${userId}|${companyId}|`
    const same = [...decidables.entries()].filter(([k, d]) => k.startsWith(own) && !d.used && holds(d) && pressed(d) && d.conversationId === of.conversationId
      && d.host === host && d.skill === follows && now() - d.at <= DECISION_MS && sameRequest(d.kept, asked)).map(([, d]) => d)
    if (same.length === 0) return null
    const here = same.filter(d => d.record === record)
    // The same words for another record, or for none: the answer does not move there.
    if (here.length === 0) return { refused: W.decisionRecord }
    // Two such cards: none is taken (the AI goes on without).
    const d = here.length === 1 ? here[0] : null
    // A 事前テスト's card goes on only as a 事前テスト: a real request right after it is stopped once with the trial words.
    if (d && d.trial && !trial && !d.warned) { d.warned = true; return { refused: TW.decisionTrialPressed } }
    return d && d.trial === trial ? taking(d) : null
  }

  /** A preview that ended without a plan: its card says why, what it asks of the member first and what the operator tried. */
  function previewStopped(of: WorkRequest, runId: string, got: { end: WorkEnd; next: BrowserStopNext | null; options: readonly string[] | null; touched: string | null; trail: OperatorTrailRecorder; screen: BrowserOperatorImage | null | undefined; signInAt: string | null | undefined; account: string | null; fromDraft: boolean; framesUnread: number | undefined }): { buttons: WorkCardButtons } {
    const next = offering(got.next, got.options)
    const stopped = previewStoppedView(of.host, got.end, now(), got.trail, next, stopScreen(got.screen), got.fromDraft, got.framesUnread)
    const view = got.touched ? { ...stopped, card: { ...stopped.card, headline: `${stopped.card.headline}${got.touched}` } } : stopped
    if (of.signIn === signIn) keepPreview(of.userId, of.companyId, runId, view)
    keepDecidable(of, runId, next, got.signInAt, got.account)
    return { buttons: workCardButtons(view) }
  }

  /** What the member's own windows and lists do with the cards. The AI's tools never reach these. */
  const memberSide = {
    card(companyId: string, runId: string): BrowserWriteGetResult | null {
      const e = mine(deps.userId(), companyId, runId)
      return e ? { ok: true, view: viewOf(e) } : null
    },
    /**
     * ［任せる］ on the card (a window showing its consultation, the caller checked): the plan's hash the card showed, then the server's
     * approve with the one-time value held here. The AI's tools never reach this.
     */
    async approve(companyId: string, runId: string, planHash: unknown): Promise<BrowserWriteGetResult | null> {
      const e = mine(deps.userId(), companyId, runId)
      if (!e) return null
      if (e.phase !== 'ready' || !e.decide || !e.approvalToken || !e.planHash) return { ok: false, message: 'まだ任せられる状態ではありません。' }
      if (planHash !== e.planHash) return { ok: false, message: 'カードの中身が変わりました。もう一度確かめてください。' }
      // One press wins: the same card shown in a second window answers with the card as it stands (it moves on by itself).
      if (e.pressing) { await e.pressing.catch(() => {}); return { ok: true, view: viewOf(e) } }
      const { planHash: hash, approvalToken: token } = e
      // The whole press (the server's answer and the card's move) is what a second window waits for.
      const done = (async () => {
        const a = await deps.api.frameApprove(companyId, runId, { planHash: hash, approvalToken: token })
        if (a.kind !== 'ok') {
          if (a.kind === 'refused') { e.phase = 'failed'; e.message = workRefusedWords(a, now()); e.decide?.('cancelled') }
          return
        }
        // The task may have ended meanwhile (the turn stopped, the card's time): the card stays as the task left it.
        if (!e.decide) return
        e.phase = 'running'
        e.decide('approved')
      })()
      e.pressing = done
      await done.finally(() => { e.pressing = null })
      return { ok: true, view: viewOf(e) }
    },
    /**
     * ［済んでいた］／［されていなかった］ on the card (a window showing its consultation, the caller checked): the person's answer about the
     * write in doubt, sent to the server with this PC's key. It never unlocks the run or sends anything again; after
     * 「されていなかった」 the person asks again in the chat (a new run). The AI's tools never reach this.
     */
    async confirm(companyId: string, runId: string, answer: unknown): Promise<BrowserWriteGetResult | null> {
      const e = mine(deps.userId(), companyId, runId)
      if (!e) return null
      if ((answer !== 'done' && answer !== 'not_done') || !e.inDoubt || !e.result) return { ok: false, message: CW.confirmNotNow }
      // One press wins (the card in two windows): the second waits for it and shows the card as it then stands.
      if (e.pressing) { await e.pressing.catch(() => {}); return { ok: true, view: viewOf(e) } }
      const done = (async () => {
        const doubt = e.inDoubt as { write: number; runId?: string }
        const sent = await deps.api.frameConfirm(companyId, doubt.runId ?? runId, { write: doubt.write, answer })
        if (sent.kind === 'ok') await settleDoubt(e, answer, answer === 'done' ? CW.confirmedDone : CW.confirmedNotDone)
        else await syncDoubt(e)
        return sent
      })()
      e.pressing = done
      const sent = await done.finally(() => { e.pressing = null })
      // Not taken: the server's word (read again above) decides what the card shows next — already answered, no longer in
      // doubt, its time —, never a loop of 「もう一度押してください」 (independent review of #859).
      if (sent.kind === 'ok' || !e.inDoubt) return { ok: true, view: viewOf(e) }
      if (sent.kind === 'refused' && sent.code === 'BROWSER_TOO_EARLY') return { ok: false, message: CW.confirmTooEarly }
      if (sent.kind === 'refused' && (sent.code === 'BROWSER_FRAME_CONFIRMED' || sent.code === 'BROWSER_FRAME_NOT_UNKNOWN')) {
        // The server holds another answer or state the read could not bring: the card stops asking.
        e.inDoubt = null
        e.doubtSettled = 'gone'
        if (e.result) e.result = { ...e.result, confirm: null }
        return { ok: false, message: CW.confirmSettledElsewhere }
      }
      return { ok: false, message: CW.confirmFailed }
    },
    /**
     * ［書いてよい］／［書かない］ on the card (a window showing its consultation, the caller checked): the person's answer about a
     * write outside the run's promise, while the page's request waits (agent-browser.md "The run's promise"), naming the
     * question the card showed (`seq`): it is taken for that one alone. The AI's tools never reach this.
     */
    allow(companyId: string, runId: string, seq: unknown, allow: unknown): BrowserWriteGetResult | null {
      const e = mine(deps.userId(), companyId, runId)
      if (!e) return null
      if (typeof allow !== 'boolean' || !e.ask || !e.answerAsk) return { ok: false, message: CW.askGone }
      if (e.ask.seq !== seq) return { ok: false, message: CW.askOther }
      e.answerAsk(allow)
      return { ok: true, view: viewOf(e) }
    },
    /**
     * ［申請する］ (true) or ［やめる］ (false) on the card for a write the person sends from ACB (a window showing its
     * consultation, the caller checked), naming the registration the card showed (`seq`: a card replaced meanwhile is never
     * pressed). One press wins: a second, from another window, waits for it. The AI's tools never reach this.
     */
    async press(companyId: string, runId: string, seq: unknown, pressed: unknown, choice?: ReminderChoice): Promise<BrowserWriteGetResult | null> {
      const e = mine(deps.userId(), companyId, runId)
      if (!e) return null
      if (e.pressing) { await e.pressing.catch(() => {}); return { ok: true, view: viewOf(e) } }
      if (typeof pressed !== 'boolean' || !e.press || !e.answerPress || e.press.seq !== seq) return { ok: false, message: CW.pressGone }
      // Entrusted first, then sent: it lies still until the request has its number, and one that did not go takes it back.
      const answered = (async (): Promise<{ why: string } | 'pressed' | 'denied' | 'failed' | 'gone'> => {
        const why = pressed ? await e.reminder?.press(choice) ?? null : null
        if (why !== null) return { why }
        if (pressed && e.noReminder !== undefined) await deps.reminders?.clearWaiting(companyId, e.noReminder)
        const came = e.answerPress && e.press?.seq === seq ? await e.answerPress(pressed) : 'gone' as const
        if (came === 'pressed') e.pressWent = true
        else if (!e.pressWent) await e.reminder?.notSent()
        return came
      })()
      e.pressing = answered
      const a = await answered.finally(() => { e.pressing = null })
      if (typeof a === 'object') return { ok: false, message: a.why }
      if (a === 'failed') return { ok: false, message: CW.pressFailed }
      if (a === 'gone') return { ok: false, message: CW.pressGone }
      return { ok: true, view: viewOf(e) }
    },
    /** A press on the card's 催促 (a window showing its consultation, the caller checked): the card as it then is, or why not. The AI's tools never reach this. */
    async reminder(companyId: string, runId: string, act: ReminderCardAct): Promise<BrowserWriteGetResult | null> {
      const e = mine(deps.userId(), companyId, runId)
      if (!e) return null
      const r = e.reminder
      if (!r) return { ok: false, message: CW.askGone }
      const why = await (act.do === 'revise' ? r.revise(act.hash, act.change) : act.do === 'permit' ? r.permit(act.needs) : act.do === 'entrust' ? r.entrust(act.hash) : r.stop(act.id))
      return why === null ? { ok: true, view: viewOf(e) } : { ok: false, message: why }
    },
    /**
     * ［そのまま進める］／［やめる］ on a stopped card that asks the member to decide (agent-browser.md "The stopped card's answer"):
     * kept as the card's fixed answer, once. Only a later request that names this card (`decision`) continues it; nothing here
     * reaches the site or an AI.
     *
     * A login card instead takes `login` (［開いてログインする］ pressed: it waits) and then `returned` (the member came back to
     * ACB's window): `returned` is answered ok **once**, within the wait, and only that answer lets the renderer send the
     * continuation — a second window, a second focus or a late one gets the gone words (Codex review 7).
     */
    decide(companyId: string, cardId: string, choice: unknown): { ok: true } | { ok: false; message: string; waiting?: true } | null {
      const userId = deps.userId()
      if (!userId) return null
      const d = decidables.get(key(userId, companyId, cardId))
      if (!d) return null
      if (d.login !== undefined) {
        if (d.used) return { ok: false, message: BROWSER_STOP_WORDS.loginGone }
        if (choice === 'login') {
          // Pressed again restarts the wait, never past the card's own time (Codex review: no reviving an old card).
          if (d.login === 'returned' || now() - d.shownAt > DECISION_MS) return { ok: false, message: BROWSER_STOP_WORDS.loginGone }
          d.login = 'waiting'
          d.at = now()
          return { ok: true }
        }
        if ((choice === 'returned' || choice === 'signedIn') && d.login === 'waiting' && now() - d.at <= LOGIN_WAIT_MS) {
          // Still on the sign-in page it stopped on (the window's address only: origin and path): not done yet — the card
          // keeps waiting, the next return is asked again. A window that is gone or cannot tell: the person's return counts.
          // ［ログインが済んだので続ける］ (`signedIn`, the person's own press on the card) goes on whatever the address says
          // (a site may keep its address after sign-in): not signed in after all, the operator meets the sign-in page and
          // stops again before anything (owner 12-23).
          const at = choice === 'returned' && d.signInAt ? signInPlace(deps.window(companyId, d.host)?.address?.() ?? null, d.host) : null
          if (at !== null && at === d.signInAt) return { ok: false, waiting: true, message: BROWSER_STOP_WORDS.loginNotYet }
          d.login = 'returned'
          d.at = now()
          deps.onWaiting?.(companyId)
          return { ok: true }
        }
        return { ok: false, message: BROWSER_STOP_WORDS.loginGone }
      }
      const text = choice !== null && typeof choice === 'object' && d.answerable ? stopAnswerText((choice as { answer?: unknown }).answer) : null
      if (choice !== 'proceed' && choice !== 'stop' && text === null) return { ok: false, message: CW.askGone }
      // One answer per card, whichever window sends it, and only before the deadline set when the card was put up.
      if (d.used || d.choice !== null) return { ok: false, message: AW.answered }
      if (now() > d.shownAt + decisionMs()) return { ok: false, message: AW.late }
      d.choice = text === null ? choice as 'proceed' | 'stop' : 'proceed'
      if (text !== null) d.answer = text
      d.at = now()
      deps.onWaiting?.(companyId)
      return { ok: true }
    },
    /** A stopped card's consultation (the caller lets only a window showing it answer). */
    decidePlace(companyId: string, cardId: string): { conversationId: string | null } | null {
      const userId = deps.userId()
      const d = userId ? decidables.get(key(userId, companyId, cardId)) : undefined
      return d ? { conversationId: d.conversationId } : null
    },
    /** ［やめる］: the plan is not approved; the run ends (nothing is written). */
    cancel(companyId: string, runId: string): BrowserWriteGetResult | null {
      const e = mine(deps.userId(), companyId, runId)
      if (!e) return null
      if (e.phase === 'ready' && e.decide) e.decide('cancelled')
      return { ok: true, view: viewOf(e) }
    },
    /**
     * The signed-in member's cards of the company that wait for them now (受け箱 and a business plugin's screen list them):
     * the site, what it waits for and until when — never what the site showed or what is sent. A stopped card's question
     * nobody answered yet is one too (its consultation's: only there can it be answered). Oldest first.
     */
    waiting(companyId: string): BrowserWaitingCard[] {
      const userId = deps.userId()
      if (!userId) return []
      const at = now()
      const out: BrowserWaitingCard[] = []
      for (const e of entries.values()) {
        if (e.userId !== userId || e.companyId !== companyId || !e.waits || e.waits.until <= at) continue
        const kind = e.press && e.answerPress ? 'press' : e.ask && e.answerAsk ? 'ask' : e.phase === 'ready' && e.decide ? 'approve' : null
        if (!kind) continue
        out.push({
          cardId: e.runId, kind, host: e.host, verb: kind === 'press' ? e.press!.verb : null,
          until: new Date(e.waits.until).toISOString(), since: new Date(e.waits.since).toISOString(),
        })
      }
      const own = `${userId}|${companyId}|`
      for (const [k, d] of decidables) {
        const until = k.startsWith(own) ? decidableUntil(d) : null
        if (until === null || until <= at) continue
        out.push({ cardId: k.slice(own.length), kind: d.login !== undefined ? 'login' : 'decide', host: d.host, verb: null, until: new Date(until).toISOString(), since: new Date(d.shownAt).toISOString() })
      }
      return out.sort((a, b) => Date.parse(a.since) - Date.parse(b.since))
    },
    /** The card's consultation (the caller lets only a window showing it read or press the card). */
    placeOf(companyId: string, runId: string): { conversationId: string | null } | null {
      const e = mine(deps.userId(), companyId, runId)
      return e ? { conversationId: e.conversationId } : null
    },
    /** A stopped preview's card (a `bo_` id; the inspection card's IPC asks it after the read runs' cards). */
    previewCard(userId: string, companyId: string, runId: string): BrowserInspectionView | undefined {
      return previews.get(key(userId, companyId, runId))
    },
    clear: () => { signIn++; entries.clear(); previews.clear(); decidables.clear() },
  }

  return { signIn: () => signIn, open, continued, previewStopped, loginAsk, memberSide }
}

export type WorkCards = ReturnType<typeof createWorkCards>
export type WorkCard = ReturnType<WorkCards['open']>
