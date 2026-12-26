// A write task on a registered domain, wired (redesign step ⑤b; agent-browser.md "Writes within frames, in the app";
// design memo §6-1, §6-2, §6-3, D1). The consultation AI asks (`browser_work`: a registered domain, the task in words, a
// company Skill's name or none, the headings it wants back) and gets fixed words when it is over:
//
//   [a Skill] the server's frames run from the approved declaration (`POST /browser-frame-runs { skill }`)
//   → the preview, read only, unless the Skill version is pre-approved and its text unchanged (the operator answers the
//     plan for the card: what, who else, the key values read; ad hoc also the frames in the declaration's grammar)
//   → [ad hoc] the frames run from that plan (`{ plan }`)
//   → the plan card and ［任せる］ (the server's one-time approval value, held here, sent only by the card's press)
//   → the work: the operator presses on, each page write held by the window and sent once (frame-writes.ts)
//   → the after-read (the Skill's `after_read` addresses read again; `{created}` from the answers) → the result card.
//
// **The run's promise** (agent-browser.md "The run's promise"): before the plan card (or, for a pre-approved Skill, before
// the work) the run's promise is made on the server from what the person approved — their own values, the preview's values
// the card shows, a stopped card's answer this run continues — as digests under a key this wiring holds for the run alone;
// a write outside it is asked about on the card (［書いてよい］／［書かない］) while the page waits.
//
// One lock per company × domain on the server joins the frames run and the operator's runs (each run names its frames run).
// The page's text, the plan's words, the values read and the site's answers go to the member's card only (kept here in
// memory, per signed-in member); the consultation AI gets `workWordsForAi`. No Electron.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import { browserPageAsksSignIn, type BrowserBrowseStop, type BrowserBrowseSurface, type BrowserOperatorImage, type BrowserPageSnapshot } from '../../../shared/browser-browse'
import {
  BROWSER_WORK_CARD_WORDS as CW, BROWSER_WORK_LIMITS as L, BROWSER_WORK_WORDS as W, afterReadTarget, beforeReadAddress, createdIdOf, parseWorkAnswer,
  readBackLanded, readBackUnchanged, topFields, workBusinessOf, workBusyWords, workEndAfterRefusals, workEndOfRun, workMayAskAgain, workFrameOf, workMaterial, workPersonButtons, workPlanAddresses, workPlanSentences, workWordsShown, workPreviewStoppedCard, workResultCard, workReceipts, workStopNext, draftCanMend,
  workCardButtons, type WorkCardButtons, workWordsForAi, workWriteLine, workSettled, BROWSER_TRIAL_WORDS as TW, workTrialCard, workTrialSeenOf, type WorkTrialSeen,
  type AfterReadResult, type WorkAnswer, type WorkAnswered, type WorkApprovedPlan, type WorkEnd, type WorkFrame, type WorkPerson, type WorkPlanValue, type WorkStopReason,
} from '../../../shared/browser-frame-writes'
import { browserNeverReadFits } from '../../../../shared/core/browser-frame-match'
import { browserSkillRef, parseBrowserSkillDeclaration } from '../../../../shared/core/browser-skill'
import { BROWSER_SKILL_DRAFT_WORDS, browserSkillDraftWriteBodyNotes, browserSkillDraftWriteHeld, browserSkillDraftWriteMarks } from '../../../../shared/core/browser-skill-draft'
import type { BrowserSkillDraftDetail } from '../../../../shared/types/browser-skill-drafts'
import { browserSkillStepsCheck, browserSkillStepsText, type BrowserSkillStepsText } from '../../../../shared/core/browser-skill-steps'
import { BROWSER_RUN_ID_RE, BROWSER_RUN_LIMITS, type BrowserRunEndReason, type BrowserRunLogStep, type BrowserRunOutcome, type BrowserRunWriteStep } from '../../../../shared/core/browser-run-log'
import { browserFrameApproveMs, browserRunBudget } from '../../../../shared/core/browser-run-budget'
import type { BrowserFramePermitRequest, BrowserFrameRunStart, BrowserFrameView } from '../../../../shared/types/browser-frames'
import type { BrowserTrialStop } from '../../../../shared/core/browser-trial'
import type { BrowserPermitCheck } from '../../../../shared/core/browser-run-promise'
import type { BrowserPreviewSurface } from '../../../shared/browser-runner'
import { noWindowWords, type BrowserRunWindow } from '../../../shared/browser-operation'
import { BROWSER_WRITE_CARD_WORDS, type BrowserWriteGetResult, type BrowserWriteResultView, type BrowserWriteView } from '../../../shared/browser-line-writes'
import type { BrowserInspectionView } from '../../../shared/browser-inspection'
import { BROWSER_OPERATOR_REFUSED_WORDS } from '../../../shared/browser-operator'
import { BROWSER_STOP_WORDS, browserStopScreen, createOperatorTrail, trailForCard, type BrowserStopNext, type BrowserStopScreen, type BrowserTrailRun, type OperatorTrailRecorder } from '../../../shared/browser-operator-trail'
import { DEFAULT_BROWSER_OPERATOR_TOOLSET, type BrowserOperatorToolset } from '../../../shared/browser-operator-toolsets'
import type { BrowserAiSwitch } from './ai-switch'
import type { BrowserContext } from './context'
import type { CarriedValues } from './carried-values'
import type { ReminderAskInput, ReminderDesk, RunReminder } from '../reminders/desk'
import type { ReminderCard, ReminderCardAct, ReminderChoice } from '../../../shared/reminder-views'
import { createSentPages, oneValuePerLabel, readPageValues, type SentPages } from './page-values'
import type { PreparedAttach, RunAttachments } from './attach-files'
import { attachOperatorLabel, carriesFileLabel, ownWordsWithhold, privateNamesIn, valueWithFilePath, withFileLabels, withFileNames } from '../../../shared/browser-attach'
import { isOwnWordsFragment, type OwnWords } from '../../../shared/own-words'
import type { ChoiceQuestion, ChoiceResult } from '../../../shared/choice-prompt'
import { createFrameWriter, type AfterSendLook, type FrameWriteRecord, type FrameWriter, type PressAsk, type PromiseAsk, type WriterApplication, type WriterPress, type WriterPromise } from './frame-writes'
import { BROWSER_PRESS_HOLD_MS } from '../../../../shared/core/browser-press'
import { pressMoneyText, pressValueShowable, WORK_VALUE_ASK, workPlanPromiseValues, workValueNamed, workValueQuestion, type HeldWritePage, type PressCardItem } from '../../../shared/browser-frame-writes'
import type { BrowserWaitingCard } from '../../../shared/browser-waiting-cards'
import { browserPromiseState, browserPromiseValueKey, buildBrowserRunPromise, type BrowserRunPromiseAddition, type BrowserRunPromiseInput } from '../../../../shared/core/browser-run-promise'
import type { BrowserFramesApi, BrowserLinesAnswer, BrowserRunsApi } from './lines-api'
import { sendEnd, type PendingEnds } from './pending-ends'
import { NO_PAGE_WRITES, operatePage, pause, signInPlace, type PageAttach, type PageOperationEnd, type PageTask } from './page-operation'
import type { PreviewOperator, PreviewOperatorCli } from './preview'
import { CARRIED_WORDS, carriedUnseen, carriedWordsForAi, type WorkValue } from '../../../shared/browser-carried'
import type { Pointed } from '../../../shared/browser-point'
import { safeLog, type SafeLog, logId, logCode } from '../../app-log'

export interface BrowserWorkDeps {
  aiSwitch: BrowserAiSwitch
  userId: () => string | null
  context: BrowserContext
  stopped(companyId: string): boolean
  /** The member's open window of the domain as the operator acts on it (controller `browseWindow`), or null. */
  window(companyId: string, host: string): BrowserBrowseSurface | null
  /** The same window's page-less read session (controller `previewWindow`): the after-reads, GET of exactly an address. */
  reader(companyId: string, host: string): BrowserPreviewSurface | null
  registered(companyId: string, host: string): boolean
  /**
   * The window a run needs (controller `windowForRun`, agent-browser.md "The window a run needs"): asked before the run
   * looks for it, so a window closed meanwhile opens again by itself while this app run holds the member's login.
   */
  openWindow?(companyId: string, host: string, signal: AbortSignal): Promise<BrowserRunWindow>
  api: BrowserRunsApi & BrowserFramesApi
  operator(): PreviewOperator | null
  cliPath(): string
  parentEnv(): Readonly<Record<string, string | undefined>>
  /**
   * A company or department Skill's steps (its SKILL.md and site notes, joined by the core's rule) from the member's company
   * folder or, none there, the server's (skill-steps.ts), by the Skill's path; null when the path is no Skill place. Checked against the server's seal before use.
   */
  skillSteps?(companyId: string, companyRoot: string, skill: string): Promise<BrowserSkillStepsText | null>
  /**
   * The member's own Skill draft as the server holds it, by its id (null when it cannot be read): its steps (checked
   * against the run's seal before use, as a Skill's) and what the card says of its writes. Absent: no draft runs.
   */
  draftRead?(companyId: string, draftId: string): Promise<Pick<BrowserSkillDraftDetail, 'version' | 'steps' | 'declaration' | 'baseDeclaration' | 'notes'> | null>
  busyWindows?: Set<string>
  now?: () => number
  monoMs?: () => number
  /** How long the run waits for a write on its way before giving it up as unknown (default 45 s; tests shorten it). */
  idleMaxMs?: number
  /** How long main watches for a write the page starts after an action (default `BROWSER_WORK_LIMITS.writeStartMs`; tests shorten it). */
  writeStartMs?: number
  /** How long after a press that made no write yet the next press waits (default `BROWSER_WORK_LIMITS.pressGapMs`; tests shorten it). */
  pressGapMs?: number
  /** The waits before the operator is asked again after no answer (tests shorten them). */
  againMs?: readonly number[]
  /** Ends the server did not hear (a lost `end` / `finish`): retried, and flushed before this member's next task. */
  pendingEnds?: PendingEnds
  /**
   * This PC's tool set for the operator (agent-browser.md "The operator's tool sets"), read once per request (its preview
   * and its work use the same); absent: `current`.
   */
  toolset?: () => BrowserOperatorToolset
  /** This PC's log (which tool set each operator run used; agent-browser.md "The operator's tool sets"); absent: the console. */
  log?: Pick<SafeLog, 'info'>
  /**
   * A card of this company began or stopped waiting for the person (`waiting` lists them): main.ts tells the app's window,
   * so 受け箱 and a business plugin's screen show it at once. Absent: nobody is told.
   */
  onWaiting?(companyId: string): void
  /** How long a stopped card's question is listed as waiting (default `DECISION_MS`; tests shorten it). */
  decisionMs?: number
  /**
   * The files of one run that the person sends (design 「ブラウザの添付」 12-23; attach-files.ts), read from this company
   * folder. Absent: a request naming files is refused before anything opens.
   */
  attachments?(companyId: string, companyRoot: string | null): RunAttachments
  /** Where the values read under the consultation's headings, and the numbers a site answered, are held for its next write task; absent: none. */
  carried?: CarriedValues
  /** 催促 that go with a request (features/reminders/desk.ts): offered beside its press. Absent: none. */
  reminders?: Pick<ReminderDesk, 'prepare' | 'clearWaiting'>
}

/**
 * A run that sends one row of a list (list-work.ts): the list asks the member, on its own card, and says what may go. The
 * run asks nobody itself and offers no answer of its own.
 */
export interface BrowserWorkRow extends WriterApplication, Pick<WriterPromise, 'ask'> {
  /** Why this Skill's run cannot send a row, in words, or null. */
  unfit(run: BrowserFrameRunStart): string | null
  /** What became of the run once it got that far (never called: the answer's words say why it did not). */
  ended(got: { end: WorkEnd; records: readonly FrameWriteRecord[] }): void
}

export interface BrowserWorkInput {
  companyId: string
  conversationId: string | null
  companyRoot: string | null
  site: string
  task: string
  skill: string | null
  /**
   * The member's own Skill draft to run, at the version they saw (owner decision 2026-12-23: after the example, the next run
   * is a real one — the preview, then ［任せる］ on the card, then the work). Never with `skill` or `trial`. Absent / null: none.
   */
  draft?: { id: string; version: string } | null
  /** What the person said: their prohibitions and limits, and values (the operator's first source; absent = none). */
  said?: readonly string[]
  values?: readonly WorkValue[]
  /**
   * The person's own words of this turn (main's marks, redeemed by the chat server; never the AI's): a value holding a
   * private folder's name goes without asking when these hold that name. Absent / null: none.
   */
  ownWords?: OwnWords | null
  /** The consultation's choice card (the person's press, never the AI's): asks once before a value goes that needs it. */
  askPerson?: (questions: ChoiceQuestion[], signal: AbortSignal) => Promise<ChoiceResult>
  /**
   * The stopped card this request continues (its `bo_` / `bf_` id), which the member answered ［そのまま進める］ here
   * (agent-browser.md "The stopped card's answer"); absent / null: none.
   */
  decision?: string | null
  items: readonly string[]
  /**
   * Files of the company folder the person sends with the write (company paths; design 「ブラウザの添付」 12-23): each read
   * once at the start (a file that cannot go refuses the request before anything opens), offered to the operator by number,
   * and sent only within a write the person presses for on the card that shows it.
   */
  files?: readonly string[]
  /**
   * Files the person picked in a connected service, by their id there (numbered after `files`): a copy each, made by the
   * server with the person's own permission, at the start; offered and sent like `files`.
   */
  picked?: readonly string[]
  /**
   * 事前テスト (design memo 「段14」): run the Skill like the real thing up to the first write that fits a frame, and send
   * nothing — the server judges that write as a permit would and keeps the result. Only with a Skill.
   */
  trial?: boolean
  /** 催促 to offer with the request's press, as the AI read whom it goes through; absent / null: none. */
  remind?: ReminderAskInput | null
  /** Only the list's own wiring gives one, always with a Skill. */
  row?: BrowserWorkRow
  signal: AbortSignal
  /** Puts the card's reference (the frames run's id) into the reply. */
  onCard(runId: string): void
}

const STOP_CHECK_MS = 500
const KEPT_CARDS = 100
/** How long a stopped card's answer may be continued (the member's ［そのまま進める］ → the AI's new request). */
const DECISION_MS = 30 * 60_000
/** How long a login card waits, after ［開いてログインする］, for the member to come back to ACB (then they ask again). */
const LOGIN_WAIT_MS = 10 * 60_000
/** How long the card waits for the person's ［書いてよい］／［書かない］ about a write outside the promise (never past the run). */
const ASK_MS = 10 * 60_000
const IDLE_MAX_MS = 45_000
/** A permit's 5 s and the 30 s after it (the server's window before a write in doubt can be answered about). */
const CONFIRM_AFTER_MS = 35_000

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
  ask?: { does: string; address: string; items: string[] } | null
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
  press?: { seq: number; does: string; address: string; verb: string; items: PressCardItem[] } | null
  /**
   * The card's ［申請する］ (true) or ［やめる］ (false), waited for by the writer (set while `press` is up): `pressed` once the
   * server took the press, `denied`, `failed` (not taken), `gone` (the wait ended meanwhile). The one-time value stays in
   * the closure behind it.
   */
  answerPress?: ((pressed: boolean) => Promise<'pressed' | 'denied' | 'failed' | 'gone'>) | null
}

/** The registration's answer (`POST …/presses`), read strictly; null when it is not one. */
const pressRegisteredOf = (v: unknown): { press: number; pressToken: string; expiresAt: string } | null => {
  const r = v as Record<string, unknown> | null
  return r && Number.isSafeInteger(r.press) && (r.press as number) >= 1 && typeof r.pressToken === 'string' && /^[0-9a-f]{64}$/.test(r.pressToken)
    && typeof r.expiresAt === 'string' && Number.isFinite(Date.parse(r.expiresAt))
    ? { press: r.press as number, pressToken: r.pressToken, expiresAt: r.expiresAt } : null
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
   * The request the card stopped (its task, spaces folded): a request that names no card takes the member's ［そのまま進める］
   * only when it is that same request again (Codex review of D-1: never another request in the same consultation).
   */
  task: string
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
  /** When the card was kept (a login card's whole life is bounded by it). */
  shownAt: number
}

/** A request's task as a card keeps it: spaces folded (the same request asked again matches). */
const sameTask = (task: string) => task.normalize('NFC').replace(/\s+/g, ' ').trim()

/** A server refusal → the consultation AI's fixed words (busy: with roughly when the domain frees up, when the server said). */
function refusedWords(a: Exclude<BrowserLinesAnswer, { kind: 'ok' }>, now: number): string {
  if (a.kind === 'no-answer') return W.offline
  const code = a.code ?? ''
  if (code === 'BROWSER_RUN_BUSY') return workBusyWords(a.freeAt, now)
  if (code === 'BROWSER_RUN_TOO_LATE') return W.tooLate
  if (code === 'BROWSER_NOT_ALLOWED') return W.notAllowed
  if (code === 'BROWSER_TYPE_NOT_GRANTED') return W.notGranted
  if (code === 'BROWSER_AI_STOPPED') return W.stopped
  if (code.startsWith('BROWSER_DEVICE_')) return W.pc
  if (code === 'BROWSER_SKILL_AMBIGUOUS') return W.skillAmbiguous
  // What the person does next, when the server says which (trial 12/23: the reason was only on the admin's screen).
  if (code === 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED') return W.skillSiteNotRegistered
  if (code === 'BROWSER_SKILL_NOT_APPROVED') return W.skillNotApproved
  if (code === 'BROWSER_DRAFT_QUERY_OPEN') return W.draftQueryOpen
  if (code === 'BROWSER_SKILL_DRAFT_DECLINED') return W.draftDeclined
  if (code === 'BROWSER_SKILL_DRAFT_REVOKED') return W.draftRevoked
  if (code === 'BROWSER_SKILL_DRAFT_WIDER') return W.draftWider
  if (code.startsWith('BROWSER_SKILL_DRAFT_')) return W.draftChanged
  if (code.startsWith('BROWSER_SKILL_')) return W.skill
  return W.failed
}

/** A refusal of the operator run's continue → why the card and the AI say it stopped. */
const continueStop = (a: Exclude<BrowserLinesAnswer, { kind: 'ok' }>): WorkStopReason =>
  a.kind === 'no-answer' ? 'network' : a.code === 'BROWSER_AI_STOPPED' ? 'ai-stopped' : a.code === 'BROWSER_RUN_ENDED' ? 'timeout' : 'server-refused'

const frameStartOf = (v: unknown): BrowserFrameRunStart | null => {
  const r = v as BrowserFrameRunStart | null
  return r && typeof r.runId === 'string' && /^bf_[0-9a-f]{32}$/.test(r.runId) && Array.isArray(r.frames) && typeof r.planHash === 'string' ? r : null
}
const workFrames = (frames: readonly BrowserFrameView[]): WorkFrame[] => frames.map(workFrameOf)
/**
 * The card's lines for a draft's writes that may delete or change what exists (the draft's own marks, the same words as its
 * 「手順ができました」 card): one per such frame, by its place among them (its address is folded below). The frames are the draft's writes in order.
 */
function draftMarkSentences(d: Pick<BrowserSkillDraftDetail, 'declaration' | 'baseDeclaration' | 'notes'>, frames: readonly BrowserFrameView[]): string[] {
  const now = parseBrowserSkillDeclaration(d.declaration)
  const base = parseBrowserSkillDeclaration(d.baseDeclaration)
  if (!now.ok || !base.ok) return []
  const marks = browserSkillDraftWriteMarks(now.declaration, base.declaration, d.notes.writes)
  const bodies = browserSkillDraftWriteBodyNotes(now.declaration, base.declaration, d.notes.writes)
  const held = browserSkillDraftWriteHeld(now.declaration, base.declaration, d.notes.writes)
  return frames.flatMap((_, i) => {
    const shown = [
      ...(marks[i] ?? []).filter(m => m === 'may-delete' || m === 'updates-existing').map(m => BROWSER_SKILL_DRAFT_WORDS.marks[m]),
      ...(bodies[i] ?? []).map(b => BROWSER_SKILL_DRAFT_WORDS.body[b]),
      ...(held[i] ? [BROWSER_SKILL_DRAFT_WORDS.held] : []),
    ]
    return shown.length === 0 ? [] : [`${CW.frameAt(i, frames.length)}：${shown.join('')}`]
  })
}
/**
 * How a run under test ended before any write fit a frame (the end's `stop`): the window lost its hold on the page (a held
 * write may have left on its own) or closed → `window-lost` (unknown, never green); the login; the run's time or steps;
 * the operator's own finish or stop → no fitting write was reached. A run that never got going, or that the member, the AI
 * stop or the app ended (refused, the network, the stop button, a changed context): null — the server's own `ended`.
 */
export function trialStopOf(worked: { kind: 'refused'; why: WorkStopReason } | { kind: 'end'; end: WorkEnd } | { kind: 'answer'; answer: { do: string; why?: unknown } }, gaveUp: boolean): BrowserTrialStop | null {
  if (gaveUp) return 'window-lost'
  const why = worked.kind === 'refused' ? worked.why
    : worked.kind === 'end' ? (worked.end.kind === 'stopped' ? worked.end.why : worked.end.kind === 'unknown' ? 'window-closed' : null)
      : worked.answer.do === 'stop' ? worked.answer.why : null
  if (why === 'window-closed') return 'window-lost'
  if (why === 'need-login') return 'need-login'
  if (why === 'timeout' || why === 'rounds') return 'time'
  if (why === 'stop-button' || why === 'ai-stopped' || why === 'context-changed' || why === 'network' || why === 'server-refused') return null
  return 'no-write'
}
/** The work's files by number (`attachOperatorLabel`: never a name), and how one goes into a file field. */
type WorkAttach = PageAttach & { labels: readonly string[] }
/** What the page after a send shows (`FrameWriter.look`): the site's sign-in page, a company account's screen too, is no success. */
const afterSendLook = async (win: BrowserBrowseSurface, from: HeldWritePage | undefined, shown: () => Promise<BrowserPageSnapshot | null>): Promise<AfterSendLook> => {
  // The page that made the send, when the operator is shown another window; one that is gone left the site going on in the one shown.
  const page = await (from?.behind() ? from.snapshot() : shown())
  return win.signingIn?.() || (page && browserPageAsksSignIn(page)) ? 'sign-in' : page ? 'page' : 'unread'
}
/** The same, telling the reader of the values asked for (page-values.ts) that the page which made the send is looked at. */
const lookAfterSend = async (win: BrowserBrowseSurface, from: HeldWritePage | undefined, shown: () => Promise<BrowserPageSnapshot | null>, sentPages: SentPages | null | undefined): Promise<AfterSendLook> => {
  const look = await afterSendLook(win, from, shown)
  if (look === 'page') await sentPages?.looked(true, from)
  return look
}
/**
 * The person's cards still to come: a frame with a unit left whose write the page has not made yet (after ［やめる］ nothing
 * invites another press). None when any frame is sent without that card: "the app stops it first" would not be true of it.
 */
const personSendsNow = (writer: FrameWriter) => {
  const frames = writer.frames()
  return frames.every(f => f.confirm === 'person') ? workPersonButtons(frames.filter(f => f.left > 0 && !writer.seen().some(w => w.frame === f.frame))) : []
}
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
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
const previewStoppedView = (host: string, end: WorkEnd, at: number, trail: BrowserTrailRun, next: BrowserStopNext | null, screen: BrowserStopScreen | null, fromDraft = false): BrowserInspectionView => ({
  card: workPreviewStoppedCard(end), readAt: new Date(at).toISOString(), siteLabel: host, ...(trailForCard([trail]) ? { trail: [trail] } : {}),
  ...(next ? { next, ...(screen ? { screen } : {}) } : {}),
  // A draft's preview that stopped where the draft can be mended, asking nothing else: the AI's fix is one press.
  ...(fromDraft && next === null && draftCanMend(end) ? { fixDraft: true as const } : {}),
})

/**
 * What the operator asks the member when it stopped on its own word: its `question`, else its stop `reason` (an operator
 * that put the question there, as every one did before the key existed: the incident of 2026-11-27). Outside text, kept for
 * the member's card only (`workStopNext` keeps it only for `need-person`); never in the consultation AI's words or a log.
 */
const operatorQuestion = (answer: { question: string | null }, trail: OperatorTrailRecorder): string | null =>
  answer.question ?? trail.view().end?.reason ?? null

export function wireBrowserWork(deps: BrowserWorkDeps) {
  const now = deps.now ?? Date.now
  const busyWindows = deps.busyWindows ?? new Set<string>()
  const entries = new Map<string, Entry>()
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

  /** A preview value given as the member's value N (`<<値N>>`) is shown as which of theirs it is, never as the number. */
  const ownValueShown = (value: string, mine: ReadonlyArray<{ label: string; value: string }>): string => {
    const named = workValueNamed(value, mine)
    return 'text' in named && named.text !== value ? BROWSER_WRITE_CARD_WORDS.ownValueRef(mine.find(m => m.value === named.text)?.label ?? '') : value
  }

  const remindersOf = (e: Entry): { reminders?: ReminderCard } => {
    const card = e.reminder ? e.reminder.card() : e.noReminder ? { is: 'none' as const } : undefined
    // That there are none is said where the request is pressed for, not again afterwards.
    return card && (card.is !== 'none' || e.press) ? { reminders: card } : {}
  }

  function viewOf(e: Entry): BrowserWriteView {
    // A write in doubt: ［済んでいた］［されていなかった］ from its time (the server decides at the press).
    const result = e.result && e.inDoubt
      ? { ...e.result, confirm: { from: e.inDoubt.from, canNow: e.inDoubt.from === null || now() >= Date.parse(e.inDoubt.from), line: e.inDoubt.line } }
      : e.result
    return {
      title: CW.title, siteLabel: e.host, phase: e.phase, values: e.values.map((v, i) => ({ name: `v${i + 1}`, label: v.label, value: ownValueShown(v.value, e.mine), needsConfirm: false, confirmed: false })),
      sentences: [...e.sentences], ...(e.addresses?.length ? { addresses: [...e.addresses] } : {}), card: e.card, readAt: e.readAt, contentHash: e.phase === 'ready' ? e.planHash : null, message: e.message,
      result, ...(e.phase === 'ready' ? { cancellable: true } : {}), ...trailOf(e.trails), ...(e.next ? { next: e.next, ...(e.screen ? { screen: e.screen } : {}) } : {}),
      ...(e.ask ? { ask: { does: e.ask.does, address: e.ask.address, items: [...e.ask.items] } } : {}), ...(e.fixDraft ? { fixDraft: true as const } : {}),
      ...(e.press ? { press: { seq: e.press.seq, does: e.press.does, address: e.press.address, verb: e.press.verb, items: e.press.items.map(i => ({ ...i })) } } : {}),
      ...(e.mine.length > 0 ? { mine: e.mine.map(v => ({ ...v })) } : {}), ...remindersOf(e),
    }
  }

  /** Stopped cards that ask the member to decide, and their answers (main's memory, per member; agent-browser.md "The stopped card's answer"). */
  const decidables = new Map<string, Decidable>()
  /**
   * Until when a stopped card waits for the member, or null: it does not (answered, used). A login card waits on after its
   * ［開いてログインする］, until they came back.
   */
  const decidableUntil = (d: Decidable): number | null => {
    if (d.used || d.choice !== null || d.login === 'returned') return null
    const until = d.shownAt + (deps.decisionMs ?? DECISION_MS)
    return d.login === 'waiting' ? Math.max(until, d.at + LOGIN_WAIT_MS) : until
  }
  /** Tells the window once when a card nobody answered stops waiting. */
  const tellExpiry = (companyId: string, d: Decidable) => {
    const until = decidableUntil(d)
    if (until === null || !deps.onWaiting) return
    // A login card's wait may have moved on meanwhile: looked at again then.
    setTimeout(() => { const later = decidableUntil(d); if (later !== null && later > now()) tellExpiry(companyId, d); else if (later !== null) deps.onWaiting?.(companyId) }, Math.max(1, until - now())).unref?.()
  }
  const keepDecidable = (userId: string, companyId: string, cardId: string, d: Omit<Decidable, 'choice' | 'at' | 'used' | 'login' | 'shownAt' | 'signInAt'> & { login?: 'shown'; signInAt?: string | null }) => {
    const k = key(userId, companyId, cardId)
    decidables.delete(k)
    const { signInAt, ...rest } = d
    const kept: Decidable = { ...rest, ...(signInAt ? { signInAt } : {}), choice: null, at: now(), shownAt: now(), used: false }
    decidables.set(k, kept)
    while (decidables.size > KEPT_CARDS) decidables.delete(decidables.keys().next().value as string)
    deps.onWaiting?.(companyId)
    tellExpiry(companyId, kept)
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

  /** Until every write the writer holds is recorded, or `ms` passed or the run was cut (false). */
  async function idleWithin(writer: FrameWriter, ms: number, signal?: AbortSignal): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    let onCut = () => {}
    const idle = await Promise.race([
      writer.idle().then(() => true),
      new Promise<false>(resolve => {
        timer = setTimeout(() => resolve(false), Math.max(0, ms))
        onCut = () => resolve(false)
        if (signal?.aborted) resolve(false)
        else signal?.addEventListener('abort', onCut, { once: true })
      }),
    ])
    clearTimeout(timer)
    signal?.removeEventListener('abort', onCut)
    return idle
  }

  /**
   * Until every write the writer holds is recorded, at most `idleMaxMs`. A write still on its way when the wait runs out:
   * kept as unknown (the card, the AI's words, the run log) and the run locked and closed — never counted as done or left
   * out, never sent again (independent review of #856).
   */
  async function idleOrGiveUp(writer: FrameWriter): Promise<boolean> {
    const idle = await idleWithin(writer, deps.idleMaxMs ?? IDLE_MAX_MS)
    if (!idle) writer.abandon('timeout')
    return idle
  }

  /** Watches up to `ms` for a write the page holds (returns early once one was held since `since`, or the run is cut). */
  async function watchForWrite(writer: FrameWriter, since: number, ms: number, signal: AbortSignal): Promise<void> {
    const until = performance.now() + ms
    while (writer.heldCount() === since && !signal.aborted && performance.now() < until) {
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(50, Math.max(0, until - performance.now()))))
    }
  }

  /**
   * Between an operator's action and its next look at the page (agent-browser.md "Writes within frames, in the app"), all
   * within one limit (`idleMaxMs`, the end's 45 s): right after an action that may make the page write, a moment
   * (`writeStartMs`, one value for every site) for the page's script to start it; every held write recorded; after the
   * page got its answers, the same moment again for a write it makes next (and its record), as long as it goes on; then
   * the page settles (the window's rule after an action). A write that came and went between two looks counts as one
   * (`heldCount`: Codex review). Past the limit: a write still on its way is given up (unknown, the run locked: false);
   * none on its way → the operator looks at the page as it is.
   */
  async function settleWrites(writer: FrameWriter, win: BrowserBrowseSurface, afterAction: boolean, signal: AbortSignal): Promise<boolean> {
    let limitFrom = performance.now()
    let limit = limitFrom + (deps.idleMaxMs ?? IDLE_MAX_MS)
    const left = () => limit - performance.now()
    const moment = deps.writeStartMs ?? L.writeStartMs
    let watch = afterAction
    let answered = false
    // The wait for a write's record ran out (the limit or a stop): decided here, never by reading the clock again — a
    // timer may fire a moment before `performance.now()` reaches the limit (CI, Linux).
    let ranOut = false
    while (!signal.aborted) {
      const since = writer.heldCount()
      if (watch) await watchForWrite(writer, since, Math.min(moment, left()), signal)
      if (writer.sending() > 0) {
        if (!(await idleWithin(writer, left(), signal))) {
          // A write waiting for the person's answer on the card is not on its way: its wait is the card's (it ends by the
          // person, the card's time or the run's stop), so the limit starts again once it is answered.
          // A question answered during this wait: the send after it gets its own whole limit from the answer (Codex review).
          if (!signal.aborted && (writer.asking() > 0 || writer.askEnded() > limitFrom)) {
            limitFrom = writer.asking() > 0 ? performance.now() : writer.askEnded()
            limit = limitFrom + (deps.idleMaxMs ?? IDLE_MAX_MS)
            continue
          }
          ranOut = true
          break
        }
      } else if (writer.heldCount() === since) break
      // The page got answers (or refusals): it may go on with another write — the same moment again, within the limit.
      answered = true
      watch = left() > 0
    }
    // Past the limit or cut by a stop with a write still on its way: given up as at the end (unknown, the run locked).
    if (writer.sending() > 0 && (ranOut || signal.aborted)) { writer.abandon('timeout'); return false }
    if ((answered || writer.unlooked()) && !signal.aborted) await win.settled?.(signal)
    return true
  }

  /**
   * Before a press that follows one which has made no write yet: watches until `pressGapMs` after that press for a write
   * the page may still start (none held since `since`). True when one came (then the press is not done this round).
   */
  async function writeCameLate(writer: FrameWriter, since: number, at: number, signal: AbortSignal): Promise<boolean> {
    const rest = at + (deps.pressGapMs ?? L.pressGapMs) - performance.now()
    if (rest > 0) await watchForWrite(writer, since, rest, signal)
    return writer.heldCount() !== since
  }

  /** The consultation AI's write task. Off: nothing asked, started or sent. Its words only: never the page's text. */
  async function work(input: BrowserWorkInput): Promise<WorkAnswered> {
    const said = (words: string) => ({ words })
    // Refused before the site, the operator or the person was asked anything: only where that is sure.
    const refused = (words: string) => ({ words, notStarted: true as const })
    if (!deps.aiSwitch()) return said(W.off)
    const userId = deps.userId()
    if (!userId || !BROWSER_COMPANY_ID_RE.test(input.companyId)) return said(W.failed)
    if (input.skill !== null && browserSkillRef(input.skill) !== input.skill) return refused(W.badInput)
    const trial = input.trial === true
    if (trial && input.skill === null) return refused(TW.needsSkill)
    const draft = input.draft ?? null
    if (draft !== null && (input.skill !== null || trial || !deps.draftRead)) return refused(W.badInput)
    // What the run follows, as a stopped card keeps it: the Skill as named, or the member's own draft by its id.
    const follows = input.skill ?? (draft ? `draft:${draft.id}` : null)
    const { companyId } = input
    const host = input.site
    if (!deps.registered(companyId, host)) return refused(W.notAllowed)
    if (deps.stopped(companyId)) return said(W.stopped)
    // A stopped card this request continues: the member answered it here, for this site and Skill, not used yet, in time.
    // Its question goes back only to the next operator, never to the consultation AI (agent-browser.md "The stopped card's answer").
    let decided: { question: string; answer: 'proceed' } | null = null
    let decision: Decidable | null = null
    if (input.decision !== undefined && input.decision !== null) {
      const d = decidables.get(key(userId, companyId, input.decision))
      // A login card continues only after the member came back to ACB from its ［開いてログインする］; a decide card only
      // after ［そのまま進める］. The AI naming a card is never enough.
      const pressed = d ? (d.login !== undefined ? d.login === 'returned' : d.choice === 'proceed') : false
      if (!d || d.used || !pressed || d.host !== host || d.skill !== follows || now() - d.at > DECISION_MS
        || (d.conversationId !== null && d.conversationId !== input.conversationId)) return refused(W.badDecision)
      // A 事前テスト's card goes on only as a 事前テスト (it never becomes a run that writes), and a real card never as one.
      if (d.trial !== trial) return refused(d.trial ? TW.decisionTrial : W.badDecision)
      // Used once the run really starts (below): a refusal before that (no window, busy, the Skill) keeps the answer.
      decision = d
      // A login carries no decision of the person's (Codex review 1): nothing goes to the operator or into the promise.
      if (d.login === undefined) decided = { question: d.question, answer: 'proceed' }
    } else if (input.conversationId && !input.row) {
      // No card named: the member's ［そのまま進める］ in this very consultation is found here (whole-picture check 4, item 9:
      // the member's bubble carries no card number and no tool word). Only the one card they pressed in this consultation,
      // for this site, Skill and kind of run, unused and in time; two such cards: none is taken (the AI goes on without).
      const mine = `${userId}|${companyId}|`
      const task = sameTask(input.task)
      const pressed = [...decidables.entries()].filter(([k, d]) => k.startsWith(mine) && d.login === undefined && !d.used && d.choice === 'proceed'
        && d.conversationId === input.conversationId && d.host === host && d.skill === follows && d.task === task && now() - d.at <= DECISION_MS)
      const d = pressed.length === 1 ? pressed[0][1] : null
      // A 事前テスト's card goes on only as a 事前テスト: a real request right after it is stopped once with the trial words.
      if (d && d.trial && !trial && !d.warned) { d.warned = true; return refused(TW.decisionTrialPressed) }
      if (d && d.trial === trial) {
        decision = d
        decided = { question: d.question, answer: 'proceed' }
      }
    }
    const operator = deps.operator()
    if (!operator) return said(W.noOperator)
    // One tool set for the request's preview and work: only what the operator is told and how its answer is read.
    const toolset = deps.toolset?.() ?? DEFAULT_BROWSER_OPERATOR_TOOLSET
    // The context is taken before the wait for the window, so a sign-in or setting change meanwhile is seen (Codex review).
    const stillCurrent = deps.context.capture({ companyId, signal: input.signal })
    const found = await deps.openWindow?.(companyId, host, input.signal)
    if (found && deps.stopped(companyId)) return said(W.stopped)
    const win = deps.window(companyId, host)
    const reader = deps.reader(companyId, host)
    if (!win || win.closed() || !reader) return refused(noWindowWords(W.noWindow, found))
    const windowKey = `${companyId}\0${host}`
    if (busyWindows.has(windowKey)) return refused(W.busy)
    // Taken before the server is asked about them: two requests at once for one site would both go on.
    busyWindows.add(windowKey)
    // Before anything opens: a plan that cannot be entrusted goes back to the AI, and one that cannot be asked about now leaves the row out.
    const reminder = input.remind && !input.trial ? await deps.reminders?.prepare(companyId, input.remind).catch(() => null) ?? null : null
    if (reminder && 'refused' in reminder) { busyWindows.delete(windowKey); return refused(reminder.refused) }
    if (!stillCurrent()) { busyWindows.delete(windowKey); return said(W.stoppedBy[input.signal.aborted ? 'stop-button' : 'context-changed']) }

    const conversation = input.conversationId ? { conversationId: input.conversationId } : {}
    const cut = new AbortController()
    const onTurn = () => cut.abort()
    input.signal.addEventListener('abort', onTurn, { once: true })
    const watchStop = setInterval(() => { if (deps.stopped(companyId)) cut.abort() }, STOP_CHECK_MS)
    const current = () => !cut.signal.aborted && stillCurrent() && !deps.stopped(companyId) && !win.closed() && deps.window(companyId, host) === win
    // The AI stop first (an administrator's stop also ends the turn), then the member's stop or the consultation closed.
    const whyNot = (): WorkStopReason => (deps.stopped(companyId) ? 'ai-stopped' : input.signal.aborted ? 'stop-button'
      : !stillCurrent() ? 'context-changed' : win.closed() || deps.window(companyId, host) !== win ? 'window-closed' : 'context-changed')
    let frameRun: BrowserFrameRunStart | null = null
    let entry: Entry | null = null
    // 事前テスト: what the first fitting write came to (`reached`: one was handed to the server) and how a test ended without one.
    const tried: { reached: boolean; result: WorkTrialSeen | null; line: string | null } = { reached: false, result: null, line: null }
    let trialStop: BrowserTrialStop | null = null
    // The files the person sends: read once here, before anything opens (one that cannot go refuses the request).
    let runFiles: RunAttachments | null = null
    const prepared: PreparedAttach[] = []
    try {
      const resolved = await operator.resolve(deps.cliPath(), deps.parentEnv())
      if (!resolved.ok) return said(BROWSER_OPERATOR_REFUSED_WORDS[resolved.code])
      const files = input.files ?? []
      const picked = input.picked ?? []
      if (files.length + picked.length > 0) {
        if ((files.length > 0 && !input.companyRoot) || !deps.attachments) return refused(W.attachUnavailable)
        runFiles = deps.attachments(companyId, input.companyRoot)
        for (const [i, f] of files.entries()) {
          const p = await runFiles.prepare(f)
          if (!p.ok) return refused(W.attachRefused(i + 1, p.why))
          prepared.push(p.prepared)
        }
        for (const [i, id] of picked.entries()) {
          const p = await runFiles.preparePicked(id, cut.signal)
          if (!p.ok) return refused(W.attachPickedRefused(i + 1, p.why))
          prepared.push(p.prepared)
        }
      }
      // What the operator is told never names a file the person sends, only its label (independent review of #1617).
      // What the consultation AI wrote for it: the request, the person's limits and the headings to read. Never the person's
      // values: they are what reaches the site, exactly as asked (the person sees them on the card and presses that write);
      // and the operator never types a label (`typesLabel`), so a label is never a value either.
      const labelled = prepared.map((p, i) => ({ path: input.files?.[i] ?? '', name: p.file.name, label: attachOperatorLabel(i + 1, p.file), privateFolders: p.privateFolders, ...(p.alsoWords ? { alsoWords: p.alsoWords } : {}), ...(p.alsoTitles ? { alsoTitles: p.alsoTitles } : {}) }))
      const hide = (t: string) => (labelled.length > 0 ? withFileLabels(t, labelled) : t)
      const personValues = (input.values ?? []).map(v => v.value)
      const labelCheck = { files: labelled.length, hidFolder: labelled.some(l => l.privateFolders.length > 0), values: personValues }
      const typesLabel = labelled.length === 0 ? undefined : (text: string) => carriesFileLabel(text, labelCheck)
      // The person's values go as said, but not a sent file's folder and name together (refused: the consultation AI calls
      // again with the name only), and a private folder's name only when the person's own words of this turn hold it or
      // they press for it once here, before anything opens (independent review of #1629).
      const withPath = valueWithFilePath(personValues, labelled)
      if (withPath >= 0) return refused(W.valueHasPath(withPath + 1))
      // Their own words count only when they do not also say to leave something out (then they are asked).
      const ownSaid = (name: string) => isOwnWordsFragment(name, input.ownWords) && !ownWordsWithhold(input.ownWords?.texts ?? [])
      const toAsk = (input.values ?? []).flatMap(v => (privateNamesIn(v.value, labelled).some(n => !ownSaid(n)) ? [v] : []))
      if (toAsk.length > 0) {
        if (!input.askPerson) return said(W.valueNeedsPerson)
        // The question shows each value exactly: one with an invisible or text-turning character cannot be, so it is refused.
        if (!toAsk.every(v => pressValueShowable(v.label) && pressValueShowable(v.value))) return refused(W.valueNotShowable)
        const answer = await input.askPerson([{
          question: workValueQuestion(toAsk), header: WORK_VALUE_ASK.header, multiSelect: false,
          options: [{ label: WORK_VALUE_ASK.yes, description: WORK_VALUE_ASK.yesAbout }, { label: WORK_VALUE_ASK.no, description: WORK_VALUE_ASK.noAbout }],
        }], cut.signal).catch((): ChoiceResult => ({ cancelled: 'unavailable' }))
        const yes = 'answers' in answer && answer.answers.length === 1 && answer.answers[0].selected.length === 1 && answer.answers[0].selected[0] === WORK_VALUE_ASK.yes && !answer.answers[0].other
        if (!yes) return said(W.valueNotAllowed)
      }
      /** An AI's words for the person's card: a value's number shown as the value. The operator's: each file's label with its name too. */
      const shown = (t: string) => workWordsShown(t, input.values ?? [])
      const forCard = (t: string) => shown(withFileNames(t, labelled, personValues))
      const operatorTask = hide(input.task)
      const operatorItems = (input.items ?? []).map(hide)
      // This member's own leftover ends on this company (a lost `end` / `finish`) go first, so the lock they hold is let go.
      await deps.pendingEnds?.flush(userId, companyId)
      // When the frames run was asked for: the card waits no longer than the server keeps a waiting run (counted from then).
      let frameAskedAt = now()
      // The run's card was put into the reply (once: the write ledger's question may put it there before the plan card).
      let cardShown = false
      /**
       * The write ledger (agent-browser.md "The write ledger across requests"): earlier writes in doubt the server's start
       * named for this run's frames are asked on this run's card, one by one (［済んでいた］／［されていなかった］, the earlier
       * run's own confirm), **before the operator works**. Every one answered 「されていなかった」 (or found not taken by the
       * site meanwhile) → null, the work goes on; 「済んでいた」 → `earlier-done` (this request may be that very write again);
       * no answer within the card's time → `earlier-unknown`; the turn cut → its own reason. The server refuses a permit to
       * the same target anyway until it is answered: this is where the person is asked, not the guard.
       */
      const askEarlier = async (run: BrowserFrameRunStart, summary: string): Promise<WorkStopReason | null> => {
        const doubts = run.doubts ?? []
        if (doubts.length === 0) return null
        if (input.row) return 'earlier-unknown'
        const e: Entry = {
          userId, companyId, runId: run.runId, host, phase: 'preparing', values: [], mine: [],
          sentences: workPlanSentences({ summary, affects: '', frames: workFrames(run.frames) }), addresses: workPlanAddresses(workFrames(run.frames)),
          planHash: null, approvalToken: null, card: null, readAt: null, message: null, result: null, decide: null,
          inDoubt: null, doubtSettled: null, conversationId: input.conversationId, pressing: null, trails: [], next: null, screen: null,
        }
        entry = e
        keep(e)
        if (!cardShown) { input.onCard(run.runId); cardShown = true }
        const until = frameAskedAt + browserFrameApproveMs(run.source, draft !== null)
        for (const d of doubts) {
          const line = workWriteLine(d.frame.method, d.frame.path, d.frame.query ?? null)
          e.inDoubt = { write: d.write, from: d.confirmableAt, line, runId: d.runId }
          e.doubtSettled = null
          e.result = { outcome: 'unknown', headline: CW.earlierDoubt, done: [], notDone: [], unknown: [line], byHand: [CW.byHand(line)], confirm: null }
          await syncDoubt(e)
          while (e.inDoubt) {
            if (cut.signal.aborted || !current()) return whyNot()
            if (now() >= until) return 'earlier-unknown'
            await pause(STOP_CHECK_MS, cut.signal)
          }
          if (e.doubtSettled === 'done') return 'earlier-done'
          if (e.doubtSettled !== 'not_done') return 'earlier-unknown'
        }
        e.inDoubt = null
        e.result = null
        return null
      }
      const stoppedBefore = (why: WorkStopReason) => {
        input.row?.ended({ end: { kind: 'stopped', why }, records: [] })
        if (entry) { entry.phase = 'failed'; entry.inDoubt = null; entry.result = resultOf({ kind: 'stopped', why }, [], null) }
        return said(workWordsForAi({ kind: 'stopped', why }, input.items, [], [], false, [], entry ? workCardButtons(viewOf(entry)) : undefined))
      }
      // A write the person sends from ACB: this app knows the press, so it asks again saying so, only after the server's
      // refusal (an older server refuses the key; an older app never says it). 2: a write that shows every field too.
      const startSayingPress = async (start: (press: { press?: 1 | 2 }) => ReturnType<typeof deps.api.frameStart>) => {
        const started = await start({})
        if (started.kind !== 'refused' || !deps.api.framePressRegister || !deps.api.framePress) return started
        return started.code === 'BROWSER_SKILL_PERSON_PRESS_WHOLE' ? start({ press: 2 }) : started.code === 'BROWSER_SKILL_PERSON_PRESS_NOT_YET' ? start({ press: 1 }) : started
      }
      // [a Skill] the server builds the frames from the approved declaration it reads itself, and says which Skill a name
      // means (its path: the company's or a department's; a name two Skills share is refused, never guessed).
      if (input.skill !== null) {
        const asTrial = trial ? { trial: 1 as const } : {}
        const skill = input.skill
        const started = await startSayingPress(press => deps.api.frameStart(companyId, { skill, ...conversation, ...press, ...asTrial }))
        // The server's own no: no run was made. Without an answer one may have been.
        if (started.kind !== 'ok') return (started.kind === 'refused' ? refused : said)(refusedWords(started, now()))
        frameRun = frameStartOf(started.value)
        if (!frameRun || frameRun.host !== host) return said(W.failed)
        // A test only on a run the server marked under test (it permits nothing there); never the other way round either.
        if (trial !== (frameRun.trial === true)) return said(W.failed)
        if (carriedUnseen(input.values, frameRun)) return refused(CARRIED_WORDS.noCard)
        const unfit = input.row?.unfit(frameRun) ?? null
        if (unfit !== null) return said(unfit)
      }
      // [the member's own draft] the server builds the frames from the draft's declaration it reads itself (the member's own,
      // at exactly this version); never pre-approved: the preview, then ［任せる］ on the card, then the work.
      if (draft !== null) {
        const started = await startSayingPress(press => deps.api.frameStart(companyId, { draft, ...conversation, ...press }))
        if (started.kind !== 'ok') return (started.kind === 'refused' ? refused : said)(refusedWords(started, now()))
        frameRun = frameStartOf(started.value)
        // Exactly the draft asked for, never pre-approved, never under test (an older server only tried a draft).
        if (!frameRun || frameRun.host !== host || !frameRun.needsApproval || frameRun.trial === true
          || frameRun.draft?.id !== draft.id || frameRun.draft?.version !== draft.version) return said(W.failed)
      }
      // Checked before anything is asked of the member (an earlier write in doubt), so nobody answers for a run that cannot start.
      // The steps of exactly the Skill the server's frames come from (never the name the AI typed), and only exactly the text
      // the server sealed for that folder version: steps that differ, are missing or would be cut start nothing (agent-browser.md
      // "The operator works from the approved steps"). A company without the company folder has no copy here: no steps, as before.
      let steps: string | null = null
      // What the card says of a draft's writes (may delete, changes what exists), from the draft's own marks.
      let draftMarks: string[] = []
      // The draft read here is another version than the run's (changed since the start).
      let draftMoved = false
      const localSteps = async (run: BrowserFrameRunStart): Promise<BrowserSkillStepsText | null | 'none'> => {
        if (draft !== null && deps.draftRead) {
          const d = await deps.draftRead(companyId, draft.id).catch(() => null)
          // Another version than the run's: its steps are not the ones sealed (the check below then stops it).
          if (!d) return null
          if (d.version !== draft.version) { draftMoved = true; return null }
          draftMarks = draftMarkSentences(d, run.frames)
          return browserSkillStepsText(d.steps.length > 0 ? [{ name: 'SKILL.md', text: d.steps }] : [])
        }
        if (run.skill && input.companyRoot && deps.skillSteps) return deps.skillSteps(companyId, input.companyRoot, run.skill).catch(() => null)
        return 'none'
      }
      const local = frameRun ? await localSteps(frameRun) : 'none'
      if (frameRun && local !== 'none') {
        const checked = browserSkillStepsCheck(frameRun.steps, local, sha256)
        if (!checked.ok) {
          const failed = frameRun
          if (!entry) {
            entry = {
              userId, companyId, runId: failed.runId, host, phase: 'failed', values: [], mine: [], sentences: workPlanSentences({ summary: shown(input.task), affects: '', frames: workFrames(failed.frames) }), addresses: workPlanAddresses(workFrames(failed.frames)),
              planHash: null, approvalToken: null, card: null, readAt: null, message: null, result: null, decide: null,
              inDoubt: null, doubtSettled: null, conversationId: input.conversationId, pressing: null, trails: [], next: null, screen: null,
            }
            keep(entry)
          }
          if (!cardShown) { input.onCard(failed.runId); cardShown = true }
          // A draft's steps come from the server: said as the draft's, never as a folder to sync.
          return stoppedBefore(draft === null ? checked.problem : checked.problem === 'steps-changed' || draftMoved ? 'draft-steps-changed' : checked.problem === 'steps-missing' || checked.problem === 'steps-unsealed' ? 'draft-steps-missing' : checked.problem)
        }
        steps = checked.steps
      }
      if (frameRun) {
        const earlier = await askEarlier(frameRun, input.task)
        if (earlier) return stoppedBefore(earlier)
      }
      if (decision) decision.used = true
      // A value's label names a field, it is never typed: told to the operator with the files hidden like the request (Codex
      // review of #1629). The promise keeps the labels as said (a Skill's field binds by its label).
      const person: WorkPerson = { said: (input.said ?? []).map(hide), values: (input.values ?? []).map(v => ({ label: hide(v.label), value: v.value })), ...(decided ? { decided: [decided] } : {}) }
      // The consultation AI's request is withheld only when the Skill's steps are what the operator works from: a Skill with
      // no steps here (none in it, or a company without the company folder) keeps the request, as before (Codex review).
      const skillRun = steps !== null
      const neverRead = frameRun?.neverRead ?? []
      const neverReadFits = (pq: string) => neverRead.some(p => browserNeverReadFits(p, pq))

      // The operator's trails (the preview's, the work's): on the member's card only (agent-browser.md "The operator's trail on the card").
      const previewTrail = createOperatorTrail('preview', toolset)
      const workTrail = createOperatorTrail('work', toolset)
      // The preview (read only): unless a pre-approved Skill version whose text nobody changed since.
      let plan: Extract<WorkAnswer, { do: 'plan' }> | null = null
      if (!frameRun || frameRun.needsApproval) {
        const previewFinished = { ok: false }
        const previewRan: { runId: string | null } = { runId: null }
        const previewed = await runOperator({
          phase: 'preview', userId, companyId, host, win, operator, toolset, cli: resolved.cli, task: operatorTask, person, skill: skillRun, plan: null, items: operatorItems, steps, files: labelled.map(l => l.label), ...(typesLabel ? { typesLabel } : {}),
          adhoc: frameRun === null, frames: frameRun ? workFrames(frameRun.frames) : null, frameRunId: frameRun?.runId ?? null,
          cut, current, whyNot, conversation, neverReadFits, writer: null, trail: previewTrail, finished: previewFinished, ran: previewRan,
        })
        if (previewed.kind === 'refused') return said(previewed.words)
        // A preview that ended without a plan still leaves the member a card: why it stopped (the fixed words) and what the
        // operator tried (its trail), named by the preview's operator run (incident 2026-11-27: a need-person stop left nothing).
        const previewEnd: WorkEnd | null = previewed.kind === 'end' ? previewed.end
          : previewed.answer.do === 'stop' ? { kind: 'stopped', why: previewed.answer.why }
            : previewed.answer.do === 'plan' ? null : { kind: 'stopped', why: 'operator' }
        // Its operator's question (need-person) or the window (need-login) goes first on that card, never to the AI.
        const previewNext = previewEnd && previewed.kind === 'answer' && previewed.answer.do === 'stop'
          ? workStopNext(previewEnd, operatorQuestion(previewed.answer, previewTrail)) : previewEnd ? workStopNext(previewEnd, null) : null
        let asked = false
        let buttons: WorkCardButtons | undefined
        if (previewEnd && previewRan.runId && deps.userId() === userId) {
          const shot = previewed.kind === 'answer' ? stopScreen(previewed.screen) : null
          const view = previewStoppedView(host, previewEnd, now(), previewTrail.view(), previewNext, shot, draft !== null)
          keepPreview(userId, companyId, previewRan.runId, view)
          buttons = workCardButtons(view)
          if (previewNext?.kind === 'decide') keepDecidable(userId, companyId, previewRan.runId, { host, skill: follows, conversationId: input.conversationId, question: previewNext.question, trial, task: sameTask(input.task) })
          if (previewNext?.kind === 'login' && previewNext.resume) keepDecidable(userId, companyId, previewRan.runId, { host, skill: follows, conversationId: input.conversationId, question: '', login: 'shown', trial, task: sameTask(input.task), signInAt: previewed.kind === 'answer' ? previewed.signInAt : null })
          input.onCard(previewRan.runId)
          asked = previewNext?.kind === 'decide' || (previewNext?.kind === 'login' && previewNext.resume === true)
        }
        // The preview's run must have let the domain go before the frames run starts (one lock across both, Codex review).
        if (!previewFinished.ok) return said(W.offline)
        if (previewed.kind === 'end') return said(workWordsForAi(previewed.end, input.items, [], [], false, [], buttons))
        if (previewed.answer.do === 'stop') return said(workWordsForAi({ kind: 'stopped', why: previewed.answer.why }, input.items, previewed.answer.unread, [], asked && previewed.answer.why === 'need-login' ? 'login' : asked, [], buttons))
        if (previewed.answer.do !== 'plan') return said(W.failed)
        plan = previewed.answer
        // [ad hoc] the frames from the plan, checked by the server with the declaration's rules; never pre-approvable.
        if (!frameRun) {
          frameAskedAt = now()
          const asked = { plan: { domain: host, writes: plan.writes ?? [] }, ...conversation }
          let started = await deps.api.frameStart(companyId, asked)
          // A write in it may be a send this member decided to press themselves (a draft of theirs): asked again saying this
          // app knows the press; the server then makes that frame wait for it. The request and the plan stay as they are.
          if (started.kind === 'refused' && started.code === 'BROWSER_SKILL_DRAFT_PERSON_SENDS' && deps.api.framePressRegister && deps.api.framePress) {
            started = await deps.api.frameStart(companyId, { ...asked, press: 1 })
          }
          if (started.kind !== 'ok') return said(refusedWords(started, now()))
          frameRun = frameStartOf(started.value)
          if (!frameRun || frameRun.host !== host || !frameRun.needsApproval) return said(W.failed)
          const earlier = await askEarlier(frameRun, forCard(plan.summary))
          if (earlier) return stoppedBefore(earlier)
        }
      }
      const run = frameRun as BrowserFrameRunStart
      entry = {
        userId, companyId, runId: run.runId, host, phase: run.needsApproval ? 'ready' : 'running', values: plan?.values ?? [], mine: (input.values ?? []).map(v => ({ ...v })),
        sentences: [...(trial ? [TW.planFirst] : []), ...workPlanSentences({ summary: plan ? forCard(plan.summary) : shown(input.task), affects: forCard(plan?.affects ?? ''), frames: workFrames(run.frames) }), ...(run.frames.some(f => f.showAll) ? [CW.pressKept] : []), ...draftMarks],
        addresses: workPlanAddresses(workFrames(run.frames), draft !== null ? run.afterRead ?? [] : []),
        planHash: run.planHash, approvalToken: run.approvalToken, card: null, readAt: null, message: null, result: null, decide: null,
        inDoubt: null, doubtSettled: null, conversationId: input.conversationId, pressing: null, trails: plan ? [previewTrail, workTrail] : [workTrail], next: null, screen: null, reminder, ...(input.remind && !reminder ? { noReminder: input.remind.record } : {}),
      }
      const e = entry
      keep(e)
      if (!cardShown) { input.onCard(run.runId); cardShown = true }

      // The run's promise (agent-browser.md "The run's promise"), before the card and any permit: the person's own values, the
      // preview's values this card shows them (only when there is a card: a pre-approved Skill's run has no preview, so
      // nothing read from the screen is promised), a stopped card's answer it continues. Digests under this run's own key.
      const runKey = randomBytes(32)
      const digest = (v: string) => `hmac:${createHmac('sha256', runKey).update(browserPromiseValueKey(v), 'utf8').digest('hex')}`
      const built = buildBrowserRunPromise({
        // A plan exists only from a preview, which runs only for a run with a card: a pre-approved run promises nothing read.
        frames: workFrames(run.frames), person: input.values ?? [], preview: plan ? workPlanPromiseValues(plan.values, input.values ?? []) : null, decisions: decided ? ['proceed'] : [], digest,
      })
      let promised: BrowserRunPromiseInput | null = null
      /** When the work's operator run stops operating (its deadline, set once it started). */
      const workUntil = { at: Number.POSITIVE_INFINITY }
      const added: BrowserRunPromiseAddition[] = []
      if (deps.api.framePromise) {
        const made = await deps.api.framePromise(companyId, run.runId, built.promise).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        if (made.kind === 'ok') promised = built.promise
        // An older server has no such route: the run goes on without a promise (that server checks none either).
        else if (!(made.kind === 'refused' && made.code === 'NOT_FOUND')) {
          e.phase = 'failed'
          const why: WorkStopReason = made.kind === 'no-answer' ? 'network' : 'server-refused'
          e.result = resultOf({ kind: 'stopped', why }, [], null)
          return said(workWordsForAi({ kind: 'stopped', why }, input.items, [], [], false, [], workCardButtons(viewOf(e))))
        }
      }
      /** The card's question about a write outside the promise: true once the person said 「書いてよい」 and the server took it. */
      const askPerson = async (q: PromiseAsk): Promise<'allowed' | 'denied' | 'failed'> => {
        if (!promised || !deps.api.framePromiseAdd) return 'failed'
        const allowed = await new Promise<boolean>((resolve) => {
          // Never past the work's own operating time: an answer after it could no longer be sent (independent review).
          const until = Math.min(now() + ASK_MS, Date.parse(run.expiresAt) || now() + ASK_MS, workUntil.at)
          let timer: ReturnType<typeof setTimeout> | undefined
          let onCut = () => {}
          const done = (a: boolean) => { clearTimeout(timer); cut.signal.removeEventListener('abort', onCut); e.ask = null; e.answerAsk = null; waitEnds(e); resolve(a) }
          timer = setTimeout(() => done(false), Math.max(0, until - now()))
          onCut = () => done(false)
          cut.signal.addEventListener('abort', onCut, { once: true })
          e.ask = { does: q.does, address: q.address, items: q.items }
          e.answerAsk = done
          waitFrom(e, until)
          if (cut.signal.aborted) done(false)
        })
        if (!allowed) return 'denied'
        const a = await deps.api.framePromiseAdd(companyId, run.runId, q.addition).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        if (a.kind !== 'ok') return 'failed'
        added.push(q.addition)
        return 'allowed'
      }
      /**
       * The person's press for a held write of a `confirm: person` frame (browser design 12-22 §2): registered with the
       * server (its one-time value kept in this closure only), the card shown until the press's time, the run's time or the
       * work's operating time, whichever is first; the person's ［申請する］ sent with that value and the fingerprint.
       */
      const askPress = async (q: PressAsk): Promise<{ kind: 'pressed'; seq: number } | { kind: 'denied' } | { kind: 'failed' }> => {
        const api = deps.api
        if (!api.framePressRegister || !api.framePress) return { kind: 'failed' }
        // Whom the site itself says it goes through, before the press is registered: a card already up is not changed under the person.
        if (e.reminder) await e.reminder.page((await (q.page ? q.page.words() : win.words?.())?.catch(() => null)) ?? null).catch(() => {})
        const reg = await api.framePressRegister(companyId, run.runId, { frame: q.frame, fingerprint: q.fingerprint }).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        const r = reg.kind === 'ok' ? pressRegisteredOf(reg.value) : null
        if (!r) return { kind: 'failed' }
        if (cut.signal.aborted || !current()) return { kind: 'denied' }
        const token = r.pressToken
        return new Promise((resolve) => {
          const until = Math.min(Date.parse(r.expiresAt), now() + BROWSER_PRESS_HOLD_MS, Date.parse(run.expiresAt) || now() + BROWSER_PRESS_HOLD_MS, workUntil.at)
          let timer: ReturnType<typeof setTimeout> | undefined
          let onCut = () => {}
          let open = true
          const finish = (a: { kind: 'pressed'; seq: number } | { kind: 'denied' } | { kind: 'failed' }) => {
            if (!open) return
            open = false
            clearTimeout(timer)
            cut.signal.removeEventListener('abort', onCut)
            e.press = null
            e.answerPress = null
            waitEnds(e)
            resolve(a)
          }
          timer = setTimeout(() => finish({ kind: 'denied' }), Math.max(0, until - now()))
          onCut = () => finish({ kind: 'denied' })
          cut.signal.addEventListener('abort', onCut, { once: true })
          e.press = { seq: r.press, does: q.does, address: q.address, verb: q.verb, items: q.items }
          // Which of the member's own values goes as an amount (the target's `money` field), so the card writes it as one afterwards too.
          e.mine = e.mine.map(v => (q.items.some(i => i.money && i.label === v.label && i.value === pressMoneyText(v.value)) ? { ...v, money: true as const } : v))
          waitFrom(e, until)
          e.answerPress = async (pressed) => {
            if (!open) return 'gone'
            if (!pressed) { finish({ kind: 'denied' }); return 'denied' }
            for (let i = 0; i < PRESS_TRIES; i++) {
              const a = await api.framePress!(companyId, run.runId, r.press, { pressToken: token, fingerprint: q.fingerprint }).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
              // The wait ended meanwhile (the run stopped, its time): the writer sends nothing for it.
              if (!open) return 'gone'
              if (a.kind === 'ok') { finish({ kind: 'pressed', seq: r.press }); return 'pressed' }
              if (a.kind === 'refused') break
            }
            finish({ kind: 'failed' })
            return 'failed'
          }
          if (cut.signal.aborted) finish({ kind: 'denied' })
        })
      }
      const writerPress: WriterPress = { ask: askPress, sha256Hex: (d) => createHash('sha256').update(d).digest('hex') }
      const writerPromise: WriterPromise | null = promised
        ? { state: () => browserPromiseState(promised as BrowserRunPromiseInput, added), digest, ask: input.row?.ask ?? askPerson }
        : null

      // The plan card: ［任せる］ (the one-time value, from here only) or ［やめる］, the turn's stop, or the server's 10 minutes.
      if (run.needsApproval) {
        const decision = await new Promise<'approved' | 'cancelled'>((resolve) => {
          const until = frameAskedAt + browserFrameApproveMs(input.skill !== null ? 'skill' : 'adhoc', draft !== null)
          let timer: ReturnType<typeof setTimeout> | undefined
          let onCut = () => {}
          const done = (d: 'approved' | 'cancelled') => { clearTimeout(timer); cut.signal.removeEventListener('abort', onCut); e.decide = null; waitEnds(e); resolve(d) }
          timer = setTimeout(() => done('cancelled'), Math.max(0, until - now()))
          onCut = () => done('cancelled')
          cut.signal.addEventListener('abort', onCut, { once: true })
          e.decide = done
          waitFrom(e, until)
          if (cut.signal.aborted) done('cancelled')
        })
        e.approvalToken = null
        if (decision !== 'approved' || !current()) {
          // The card dismissed or its time over → not approved; anything else that ended the wait says its own reason.
          const why: WorkStopReason = decision === 'approved' || cut.signal.aborted ? whyNot() : 'not-approved'
          e.phase = 'failed'
          // The result's headline says why, once (no second box repeating that it stopped).
          e.result = resultOf({ kind: 'stopped', why }, [], null)
          return said(workWordsForAi({ kind: 'stopped', why }, input.items, [], [], false, [], workCardButtons(viewOf(e))))
        }
      }

      // The work: the page's writes held, each sent once within the frames.
      const afterReads = run.afterRead ?? []
      const befores = new Map<string, Array<[string, string]> | null>()
      /** One read: the card's rows, and the whole answer text (the write ledger's read-back compares it losslessly). */
      const readBoth = async (address: string): Promise<{ top: Array<[string, string]> | null; text: string | null }> => {
        try {
          const r = await reader.read(address, cut.signal)
          return r.status === 200 ? { top: topFields(r.body), text: r.body } : { top: null, text: null }
        } catch {
          return { top: null, text: null }
        }
      }
      const readTop = async (address: string) => (await readBoth(address)).top
      /** Each address read before a write, by the address itself, as its whole answer text (the read-back's "before"). */
      const beforeAt = new Map<string, string | null>()
      /**
       * Each held write's own address as it read right before that very write (a later write's too, not only the run's first
       * look: Codex review) — what a refused write is compared with ("Sent is not done").
       */
      const lastBefore = new Map<string, string | null>()
      const readBefore = async (p: string, a: string) => {
        const both = await readBoth(a)
        befores.set(p, both.top)
        beforeAt.set(a, both.text)
      }
      // A literal after-read address is read before anything is written.
      for (const p of afterReads) {
        const a = beforeReadAddress(p, null)
        if (a !== null && !befores.has(p)) await readBefore(p, a)
      }
      const workLog: BrowserRunLogStep[] = []
      const actions = { n: 0 }
      /** The headings' values off the page after its last send and the one the work ended on, by the heading's place. */
      const pageValues = new Map<number, Pointed>()
      const sentPages = deps.carried && input.conversationId && !trial && input.items.length > 0 ? createSentPages(win) : null
      // The Skill's account marker: read when the work enters the window, then before each permit; a write is sent only
      // while it reads the same (a window without the reader, a page without the marker: nothing is sent).
      const marker = typeof run.accountMarker === 'string' && run.accountMarker !== '' ? run.accountMarker : null
      const account: { first: string | null | undefined } = { first: undefined }
      const readAccount = async () => (marker && win.accountMarker ? await win.accountMarker(marker).catch(() => null) : null)
      const writer = createFrameWriter({
        companyId, runId: run.runId, host, frames: workFrames(run.frames), api: deps.api,
        going: current, stepsSoFar: () => workLog.length, actionsSoFar: () => actions.n, now, ...(deps.monoMs ? { monoMs: deps.monoMs } : {}),
        lookedAfter: from => lookAfterSend(win, from, () => win.snapshot(), sentPages),
        // A pattern after-read address the held write fits is read right before it (its "before").
        readBefore: async (heldPath) => {
          lastBefore.delete(heldPath)
          for (const p of afterReads) {
            const a = beforeReadAddress(p, heldPath)
            if (a === null) continue
            if (!befores.has(p)) {
              await readBefore(p, a)
              if (a === heldPath) lastBefore.set(a, beforeAt.get(a) ?? null)
            } else if (a === heldPath && !lastBefore.has(a)) lastBefore.set(a, (await readBoth(a)).text)
          }
        },
        // A refused write's own address read again: "not saved" only when it reads exactly as it did right before the write.
        readAgain: async (heldPath, sent) => {
          const was = lastBefore.get(heldPath)
          if (was === undefined || was === null) return null
          return readBackUnchanged(sent, was, (await readBoth(heldPath)).text) ? 'unchanged' : null
        },
        promise: () => writerPromise,
        press: () => writerPress,
        ...(input.row ? { application: (row => () => row)(input.row) } : {}),
        known: [...(input.values ?? []), ...(plan ? workPlanPromiseValues(plan.values, input.values ?? []) : [])],
        // The files this run put into the page, by field: a write carrying one is built from these copies.
        ...(runFiles ? { attachments: (files => () => files.approved())(runFiles) } : {}),
        // 事前テスト: the first fitting write goes to the server's judgment instead of a permit; the work ends with it.
        ...(trial ? {
          trial: async (q: { frame: number; request: BrowserFramePermitRequest; check?: BrowserPermitCheck } | { frame: number; local: 'other-account' }) => {
            if ('local' in q) tried.result = { outcome: 'refused', code: q.local, card: null }
            else {
              const a = deps.api.frameTrialCheck
                ? await deps.api.frameTrialCheck(companyId, run.runId, q).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
                : { kind: 'no-answer' as const }
              tried.result = a.kind === 'ok' ? workTrialSeenOf(a.value) : null
            }
            const f = run.frames[q.frame - 1]
            tried.line = workWriteLine(f?.method ?? 'POST', f?.path ?? null, f?.query ?? null)
            tried.reached = true
            // Nothing more of this run is tried: the operator stops here.
            cut.abort()
          },
        } : {}),
        ...(marker ? { sameAccount: async () => { const now = await readAccount(); return now !== null && account.first !== undefined && now === account.first } } : {}),
      })
      // The plan the person approved on the card goes to the work as its material; none → no preview (a pre-approved Skill).
      const approvedPlan: WorkApprovedPlan | null = plan ? { summary: plan.summary, affects: plan.affects, values: plan.values } : null
      /** The site's confirm windows answered OK in the work, for the member's card (memory only, never logged). */
      const confirmed: string[] = []
      const worked = await runOperator({
        trial, ...(deps.carried && input.conversationId && !trial ? { pageValues, sentPages } : {}),
        phase: 'work', userId, companyId, host, win, operator, toolset, cli: resolved.cli, task: operatorTask, person, skill: skillRun, plan: approvedPlan, items: operatorItems, steps,
        adhoc: run.source === 'adhoc', frames: () => writer.frames(), frameRunId: run.runId, cut, current, whyNot, conversation,
        // A write to a `confirm: person` frame is held for the card only with these (frame-writes.ts); else it is refused.
        holdsForPerson: !trial && writerPromise !== null && !!deps.api.framePressRegister && !!deps.api.framePress,
        neverReadFits, writer, confirmed: text => { confirmed.push(text) }, log: workLog, trail: workTrail, actions, onDeadline: (at: number) => { workUntil.at = at },
        ...(runFiles && prepared.length > 0 ? { attach: attachOf(win, runFiles, prepared) } : {}),
        ...(typesLabel ? { typesLabel } : {}),
        // Read once the entered page has settled (a page still loading reads as none, and none sends nothing in this run).
        ...(marker ? { onEntered: async () => { await win.settled?.(cut.signal).catch(() => {}); if (account.first === undefined) account.first = await readAccount() } } : {}),
      })
      if (trial) {
        // The test's one result: the server's judgment of the first fitting write, or how the run ended before one.
        const stop: BrowserTrialStop | null = tried.reached ? null : trialStopOf(worked, writer.gaveUp())
        if (stop) trialStop = stop
        // The window lost its hold on the page (a write may have left on its own): unknown, whatever the server judged —
        // the card never says nothing was sent then (Codex review).
        const seen: WorkTrialSeen = writer.gaveUp() ? { outcome: 'unknown', code: 'window-lost', card: null }
          : tried.result ?? (tried.reached ? { outcome: 'stopped', code: 'no-answer', card: null } : { outcome: stop === 'window-lost' ? 'unknown' : 'stopped', code: stop, card: null })
        e.card = workTrialCard(seen, tried.line, confirmed)
        e.readAt = new Date(now()).toISOString()
        e.phase = 'finished'
        const line = tried.line ? [tried.line] : []
        // Unknown stays unknown in the result too: a write that may have left is never listed as not done.
        e.result = seen.outcome === 'unknown'
          ? { outcome: 'unknown', headline: e.card.headline, done: [], notDone: [], unknown: line, byHand: [], confirm: null }
          : { outcome: 'stopped', headline: e.card.headline, done: [], notDone: line, unknown: [], byHand: [], confirm: null }
        return said(TW.forAi[seen.outcome])
      }
      const held = writer.records()
      /**
       * The write ledger's machine check (agent-browser.md "The write ledger across requests"): the write in doubt (the one
       * with a permit; nothing more was permitted after it) read back at its very address — read before it, no other write
       * of the run to it — shows every value it sent and a change → it landed. Reported `done` (`read-back`) from this PC;
       * only once the server took it does the card and the AI count it done, so neither this card nor a later request asks
       * the person. Anything less asks them as before.
       */
      const readBack = async (r: FrameWriteRecord | undefined): Promise<boolean> => {
        if (!r || r.path === null || typeof r.write !== 'number' || held.some(o => o !== r && o.path === r.path)) return false
        if (!afterReads.some(p => beforeReadAddress(p, r.path) === r.path) || !beforeAt.has(r.path)) return false
        if (!r.sentWhole || !readBackLanded(r.sent, beforeAt.get(r.path) ?? null, (await readBoth(r.path)).text)) return false
        const told = await deps.api.frameReport(companyId, run.runId, { write: r.write, result: 'done', reason: 'read-back' })
          .catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        return told.kind === 'ok'
      }
      const inDoubtFirst = held.find(r => r.outcome === 'unknown' && typeof r.write === 'number')
      const landed = await readBack(inDoubtFirst) ? inDoubtFirst : undefined
      const records = landed ? held.map(r => (r === landed ? { ...r, outcome: 'done' as const, status: null, signedOut: undefined } : r)) : held
      // The after-read: each declared address, `{created}` from the answers, read again through the read session.
      const doneRecords = records.filter(r => r.outcome === 'done' && r.path !== null)
      const done = doneRecords.map(r => ({ path: r.path as string, created: r.answerText ? createdIdOf(r.answerText) : null }))
      const reads: AfterReadResult[] = []
      if (doneRecords.length > 0) {
        for (const p of afterReads) {
          const target = afterReadTarget(p, done)
          reads.push({
            pattern: p, before: p.includes('{created}') ? 'created' : befores.get(p) ?? null,
            after: target === null ? null : await readTop(target.address),
            // What the write the address came from sent and what the run promised for it: the card's machine check.
            sent: target === null || target.from === null ? null : doneRecords[target.from].sent,
            promised: target === null || target.from === null ? null : doneRecords[target.from].promised ?? null,
            from: target === null ? null : target.from,
          })
        }
      }
      const unreadAddresses = reads.filter(r => !r.after).map(r => r.pattern)
      // Sent is not done (agent-browser.md "Sent is not done"): what reading back says of the writes the site took.
      // None of the run's writes reached the site (the operator ended before the send): said as it is (trial 12/23).
      const business = workBusinessOf(doneRecords.length, reads, records.filter(r => r.outcome === 'done' || r.outcome === 'unknown' || r.outcome === 'site-refused').length, stillRefused(records).length)
      // The page made no write at all, so no card the person sends from came up: which ones the approved frames have.
      const notReached = held.length === 0 ? workPersonButtons(run.frames) : []
      // A held write refused as outside the frames is why the operator could not go on: said (incident 2026-11-27).
      const end: WorkEnd = workEndOfRun(writer.locked() && records.some(r => r.outcome === 'unknown') ? { kind: 'unknown', ...(records.some(r => r.signedOut) ? { signedOut: true as const } : {}) }
        : worked.kind === 'refused' ? { kind: 'stopped', why: worked.why }
          // The work stopped at the lost answer; the read-back found that write landed.
          : landed && worked.kind === 'end' && worked.end.kind === 'unknown' ? { kind: 'stopped', why: 'read-back' }
          : workEndAfterRefusals(worked.kind === 'end' ? worked.end
            : worked.answer.do === 'done' ? { kind: 'done', business, ...(notReached.length > 0 ? { notReached } : {}) } : { kind: 'stopped', why: worked.answer.do === 'stop' ? worked.answer.why : 'blocked' }, records.map(r => r.outcome)), records.length, writer.gaveUp() || writer.locked())
      // The 催促 went with the person's press: where nothing pressed can have reached the site they go too, also with a draft
      // kept before it, which needed no press.
      const pressed = records.filter(r => r.pressed)
      const requests = pressed.length > 0 ? pressed : records
      const inDoubt = requests.filter(r => r.outcome === 'unknown' || openRefusals(records).includes(r))
      if (reminder && !requests.some(r => r.outcome === 'done')) {
        // In doubt, they wait (nothing goes without a number) until the person says of each such write whether it was saved.
        const asked = inDoubt.flatMap(r => r.write ?? [])
        if (inDoubt.length === 0) await reminder.notSent()
        else if (asked.length === inDoubt.length) e.reminderHangsOn = new Set(asked)
      }
      input.row?.ended({ end, records })
      const answer = worked.kind === 'answer' ? worked.answer : null
      const checks = answer?.do === 'done' ? answer.checks : []
      // The numbers the site answered for what the run made, of the approved Skill's shape only (gap 20, 12/23).
      const { receipts, seen } = oneValuePerLabel(workReceipts(records, workFrames(run.frames)), end.kind === 'done' ? [...pageValues].map(([i, read]) => ({ label: input.items[i], read })) : [])
      e.card = workResultCard({
        end, summary: answer?.do === 'done' ? shown(answer.result) : null,
        writes: records.map(r => ({ line: r.line, outcome: r.outcome, status: r.status, ...(r.refusal ? { refusal: r.refusal } : {}), ...(r.signedOut ? { signedOut: true as const } : {}) })),
        afterReads: reads, checks, comparedName: answer?.do === 'done' ? answer.comparedName : null, receipts, confirmed,
      })
      // Said once on the card, so the person knows the app (not the site's answer) found it done.
      if (landed) e.card = { ...e.card, headline: `${e.card.headline}${CW.readBackDone}` }
      e.readAt = new Date(now()).toISOString()
      e.phase = 'finished'
      e.result = { ...resultOf(end, records, e.card.headline), ...(receipts.length > 0 && end.kind === 'done' ? { receipts: receipts.map(r => ({ ...r })) } : {}) }
      // The operator's question (need-person) or the window (need-login) first on the card; the AI hears only that it asks.
      // After any held write the answers are not offered (a new run would start the work over: Codex review).
      e.next = input.row ? null : workStopNext(end, answer?.do === 'stop' ? operatorQuestion(answer, workTrail) : null, records.length)
      if (e.next?.kind === 'decide') keepDecidable(userId, companyId, run.runId, { host, skill: follows, conversationId: input.conversationId, question: e.next.question, trial, task: sameTask(input.task) })
      if (e.next?.kind === 'login' && e.next.resume) keepDecidable(userId, companyId, run.runId, { host, skill: follows, conversationId: input.conversationId, question: '', login: 'shown', trial, task: sameTask(input.task), signInAt: worked.kind === 'answer' ? worked.signInAt : null })
      // The screen it stopped on goes beside what the card asks (memory only, this member's card).
      e.screen = e.next && worked.kind === 'answer' ? stopScreen(worked.screen) : null
      // A draft's run that stopped where the draft can be mended, asking nothing else and with nothing written (done, in doubt
      // or answered by the site): the AI's fix is one press on this card. After a write, none: the card says what was done.
      const wrote = records.some(r => r.outcome === 'done' || r.outcome === 'unknown' || r.outcome === 'site-refused')
      e.fixDraft = draft !== null && (e.next === null || e.next.kind === 'question') && !wrote && draftCanMend(end) ? true : null
      // The write in doubt the server knows (it had a permit): the person may answer about it on the card, past its window —
      // an unknown one, else a refused one nobody found unchanged (agent-browser.md "Sent is not done").
      const doubt = records.find(r => r.outcome === 'unknown' && typeof r.write === 'number') ?? openRefusals(records).find(r => typeof r.write === 'number')
      e.inDoubt = doubt ? { write: doubt.write as number, from: confirmableAt(doubt.permittedAt ?? null), line: doubt.line } : null
      // The server's own time for the answer (and whatever it already knows of that write) drives the card's buttons.
      if (e.inDoubt) await syncDoubt(e)
      // A heading the page it ended on no longer shows, read off the one right after the send, was read.
      const unread = answer && answer.do !== 'plan' ? answer.unread.filter(n => (pageValues.get(n - 1)?.value.kind ?? 'unsure') === 'unsure') : []
      if (worked.kind === 'refused') return said(worked.words)
      const wordsFor = (onward: boolean) => workWordsForAi(end, input.items, unread, unreadAddresses, e.next?.kind === 'decide' ? true : e.next?.kind === 'login' && e.next.resume ? 'login' : false, receipts, workCardButtons(viewOf(e)), onward)
      // What the consultation's next site may need goes on by reference: the numbers the site answered (their source is the
      // app's word, never the answer's text), and the headings' values off the page.
      const toCarry = [...receipts.map((r): { label: string; read: Pointed } => ({ label: r.label, read: { value: { kind: 'code', value: r.value }, line: r.asSent ? CARRIED_WORDS.answeredAsSent : CARRIED_WORDS.answered } })), ...seen]
      // A list's row: its number is that row's alone, and the AI is told of none of them.
      const onward = !input.row && toCarry.length > 0 && deps.userId() === userId ? deps.carried?.keep({ userId, companyId, conversationId: input.conversationId }, host, toCarry.map(c => c.label), toCarry.map(c => c.read)) ?? [] : null
      const carried = onward ? carriedWordsForAi(onward, seen.map(s => s.label).filter(l => !onward.some(c => c.label === l))) : ''
      const answered = (onward: boolean) => [wordsFor(onward), carried].filter(Boolean).join('\n')
      if (!input.signal.aborted && workMayAskAgain(end)) return { ...said(answered(false)), again: answered(true) }
      const settled = !input.signal.aborted && workSettled(end, records.map(r => r.outcome))
      // Nothing left for the person to do with it either: a look may close the window it opened (`leftOver`). A write whose
      // number was not taken off the site stays on the screen: that page is all there is to say it was made.
      const numbered = doneRecords.length === 0 || toCarry.some(c => c.read.value.kind === 'code')
      if (settled && !trial && e.next === null && e.inDoubt === null && numbered) win.finished?.()
      return {
        ...said(answered(false)),
        ...(settled ? { onward: answered(true) } : {}),
      }
    } finally {
      clearInterval(watchStop)
      input.signal.removeEventListener('abort', onTurn)
      cut.abort()
      if (entry?.decide) entry.decide('cancelled')
      if (entry && entry.phase !== 'finished' && entry.phase !== 'failed') entry.phase = 'failed'
      busyWindows.delete(windowKey)
      // The stand-ins go with the run (the window has left the page by now: runOperator awaits it).
      if (runFiles) void runFiles.dispose().catch(() => {})
      // The frames run ends with the task: its unused frames vanish (a write on its way is left to its report or time-out).
      // An end lost to the network is kept and sent again until the run's own hour (agent-browser.md "Letting a domain go").
      if (frameRun) {
        const ending = frameRun
        const until = Date.parse(ending.expiresAt)
        const stopped = trialStop
        const told = sendEnd(deps.pendingEnds, { runId: ending.runId, userId, companyId, until: Number.isFinite(until) ? until : now() }, () => deps.api.frameEnd(companyId, ending.runId, stopped ? { stop: stopped } : undefined))
        // The next row's run starts right after this one: the domain must be free by then.
        if (input.row) await told
      }
    }
  }

  /**
   * The work's files as the operator uses them: by number, each put into a file field as its stand-in only (the window
   * checks it is one), the field it went into kept so a write carrying it is built from the copy.
   */
  function attachOf(win: BrowserBrowseSurface, files: RunAttachments, list: readonly PreparedAttach[]): WorkAttach {
    return {
      labels: list.map((p, i) => attachOperatorLabel(i + 1, p.file)),
      async put(ref, n, signal) {
        const p = list[n - 1]
        if (!p || !win.attach) return { ok: false, why: 'failed' }
        const r = await win.attach(ref, p.standIn, signal, field => files.keep(p, field))
        return r.ok ? { ok: true } : r
      },
    }
  }

  /** One browse run of the task (the server's run and lock, the window in `ai` mode), its log and lock always told. */
  async function runOperator(o: {
    /** A run under test: the window gets no way to send (`BrowserWorkHooks.trial`). */
    trial?: boolean
    phase: 'preview' | 'work'
    userId: string
    companyId: string
    host: string
    win: BrowserBrowseSurface
    operator: PreviewOperator
    toolset: BrowserOperatorToolset
    cli: PreviewOperatorCli
    task: string
    person: WorkPerson
    skill: boolean
    plan: WorkApprovedPlan | null
    items: readonly string[]
    steps: string | null
    adhoc: boolean
    frames: WorkFrame[] | null | (() => WorkFrame[])
    frameRunId: string | null
    /** Told when the app stops operating this run (its deadline), once it started. */
    onDeadline?: (at: number) => void
    /** Awaited once the window is entered, before the operator's first look (the work reads the account marker here). */
    onEntered?: () => Promise<void>
    cut: AbortController
    current: () => boolean
    whyNot: () => WorkStopReason
    conversation: { conversationId?: string }
    neverReadFits: (pathAndQuery: string) => boolean
    writer: FrameWriter | null
    /** The work only: the page's confirm behind the operator's press is answered OK and told here (`BrowserWorkHooks.confirmed`). */
    confirmed?: (text: string) => void
    /** The work only: the app holds a `confirm: person` write and shows the person its card before it is sent. */
    holdsForPerson?: boolean
    /** The work's files; absent: none. */
    attach?: WorkAttach
    /** The preview: the labels alone of the files the work will attach (it has no `attach`). */
    files?: readonly string[]
    typesLabel?: PageTask['typesLabel']
    log?: BrowserRunLogStep[]
    actions?: { n: number }
    trail: OperatorTrailRecorder
    /** Set to whether the server took the run's finish (its log and the lock released), awaited before returning. */
    finished?: { ok: boolean }
    /** The work only: filled with the headings' values off the page it ended on, once it wrote and was done; absent: none read. */
    pageValues?: Map<number, Pointed>
    /** Beside `pageValues`: the pages this work's operator looked at. */
    sentPages?: SentPages | null
    /** Set to the operator run's id once the server gave it (a stopped preview's card is named by it). */
    ran?: { runId: string | null }
  }): Promise<
    | PageOperationEnd
    | { kind: 'refused'; words: string; why: WorkStopReason }
  > {
    const started = await deps.api.runStart(o.companyId, { host: o.host, ...o.conversation, ...(o.frameRunId ? { frameRunId: o.frameRunId } : {}), write: true })
    if (started.kind !== 'ok') return { kind: 'refused', words: refusedWords(started, now()), why: started.kind === 'no-answer' ? 'network' : 'server-refused' }
    const browseRunId = (started.value as { runId?: unknown } | null)?.runId
    if (typeof browseRunId !== 'string' || !BROWSER_RUN_ID_RE.test(browseRunId)) return { kind: 'refused', words: W.failed, why: 'server-refused' }
    if (o.ran) o.ran.runId = browseRunId
    // The run's budget is the server's choice (a Skill's approved work gets more room); an older server's answer: standard.
    // It operates no longer than the budget allows and the server said (never past the frames run's end).
    const answered = started.value as { budget?: unknown; operateMs?: unknown } | null
    const budget = browserRunBudget(answered?.budget)
    const told = typeof answered?.operateMs === 'number' && Number.isFinite(answered.operateMs) ? Math.max(0, answered.operateMs) : budget.operateMs
    const deadline = now() + Math.min(budget.operateMs, told)
    o.onDeadline?.(deadline)
    const log = o.log ?? []
    const writer = o.writer
    // While the person answers a card (a press, 「書いてよい」) the operator takes no step, so nothing renews the run's lease:
    // kept here (`{ wait: true }`, no step) so a card shown for its ten minutes is still pressable then (whole-picture check 4,
    // item 4). An older server takes a step for it; a refusal changes nothing here (the run's next step or permit says so).
    const leaseMs = typeof (answered as { leaseMs?: unknown } | null)?.leaseMs === 'number' && Number.isFinite((answered as { leaseMs: number }).leaseMs) && (answered as { leaseMs: number }).leaseMs > 0
      ? (answered as { leaseMs: number }).leaseMs : BROWSER_RUN_LIMITS.leaseMs
    let keeping = false
    const keepLease = writer ? setInterval(() => {
      if (keeping || writer.asking() === 0) return
      keeping = true
      void deps.api.runContinue(o.companyId, browseRunId, { wait: true }).catch(() => {}).finally(() => { keeping = false })
    }, Math.max(1, Math.floor(leaseMs / 3))) : null
    let outcome: BrowserRunOutcome = 'failed'
    let reason: BrowserRunEndReason | undefined
    let entered = false
    try {
      if (!o.current()) { outcome = 'stopped'; reason = 'context-changed'; return { kind: 'end', reason, end: { kind: 'stopped', why: o.whyNot() } } }
      entered = true
      // The preview holds every write and fails it (read only); the work hands each to the writer. A never-read address is refused in both.
      const hooks = {
        holdWrite: writer ? (held: Parameters<FrameWriter['hold']>[0]) => writer.hold(held) : async () => ({ kind: 'fail' as const }),
        neverRead: o.neverReadFits,
        // The window's DevTools connection went while a write was held: nothing more is sent. Unknown only when a page's
        // original may have gone out on its own (not parked yet); otherwise a held write not sent is not sent, one on its
        // way keeps its own result (agent-browser.md "Writes within frames, in the app").
        detached: (originalMayHaveGone: boolean) => { if (originalMayHaveGone) writer?.abandon('detached'); else writer?.close() },
        ...(o.confirmed ? { confirmed: o.confirmed } : {}),
        ...(o.trial ? { trial: true as const } : {}),
      }
      if (!(await o.win.enter(() => deps.stopped(o.companyId) || !o.current(), hooks))) {
        reason = o.win.signingIn?.() ? 'need-login' : 'refused'
        // On a company account screen (or moving there) the AI never starts: the card asks the person to log in.
        return { kind: 'end', reason, end: { kind: 'stopped', why: o.win.signingIn?.() ? 'need-login' : 'blocked' } }
      }
      if (o.onEntered) await o.onEntered().catch(() => {})
      const parentEnv = deps.parentEnv()
      const got = await operatePage({
        win: o.win,
        operator: {
          toolset: o.toolset,
          ask: turn => o.operator.step({ cli: o.cli, model: o.operator.model, parentEnv, prompt: o.phase === 'preview' ? 'work-preview' : 'work', toolset: o.toolset, ...turn }),
        },
        task: {
          host: o.host, items: o.items.length, values: o.person.values,
          material: turn => workMaterial({
            phase: o.phase, request: o.task, person: o.person, skill: o.skill, items: o.items, steps: o.steps, plan: o.plan,
            frames: typeof o.frames === 'function' ? o.frames() : o.frames, writes: writer?.seen() ?? [], files: o.attach?.labels ?? o.files,
            personSends: o.holdsForPerson && writer ? personSendsNow(writer) : [], ...turn,
          }),
          read: (text, page) => parseWorkAnswer(text, { snapshot: page, items: o.items.length, phase: o.phase, adhoc: o.adhoc, domain: o.host, files: o.attach?.labels.length ?? 0 }),
          ...(o.typesLabel ? { typesLabel: o.typesLabel } : {}), ...(o.attach ? { attach: o.attach } : {}),
        },
        writes: writer ? {
          settle: afterAction => settleWrites(writer, o.win, afterAction, o.cut.signal),
          unknown: () => writer.locked(), sending: () => writer.sending() + (writer.unlooked() ? 1 : 0), heldCount: () => writer.heldCount(),
          cameLate: (since, at) => writeCameLate(writer, since, at, o.cut.signal),
          look: () => {
            const told = writer.look()
            return async page => {
              let afterSend = false
              await told(from => { afterSend = true; return lookAfterSend(o.win, from, async () => page, o.sentPages) })
              if (!afterSend && await afterSendLook(o.win, undefined, async () => page) === 'page') await o.sentPages?.looked(false)
            }
          },
          acting: n => { if (o.actions) o.actions.n = n },
        } : NO_PAGE_WRITES,
        going: {
          current: o.current, whyNot: o.whyNot, steps: budget.steps, timeLeft: () => deadline - now(), signal: o.cut.signal, ...(deps.againMs ? { againMs: deps.againMs } : {}),
          nextStep: async () => {
            const a = await deps.api.runContinue(o.companyId, browseRunId)
            return a.kind === 'ok' ? null : { reason: a.kind === 'no-answer' ? 'no-answer' : 'refused', why: continueStop(a) }
          },
        },
        record: { trail: o.trail, log },
      })
      if (got.kind === 'end') {
        outcome = got.end.kind === 'unknown' ? 'failed' : 'stopped'
        reason = got.reason
      } else {
        outcome = got.answer.do === 'stop' ? 'stopped' : 'done'
        if (got.answer.do === 'stop') reason = got.answer.why as BrowserBrowseStop
      }
      if (o.pageValues && got.kind === 'answer' && got.answer.do === 'done' && writer?.records().some(r => r.outcome === 'done')) {
        // Before the window is given back: the page a write moved to shows its number once.
        const notHere = got.answer.unread.map(n => n - 1)
        const read = await readPageValues({
          runId: browseRunId, ...(deps.log ? { log: deps.log } : {}), win: o.win, task: o.task, labels: o.items, notHere, sent: o.sentPages, operator: o.operator, cli: o.cli, parentEnv, signal: o.cut.signal, current: o.current, timeLeft: () => deadline - now(),
          renew: async () => (await deps.api.runContinue(o.companyId, browseRunId)).kind === 'ok',
        }).catch(() => [])
        read.forEach((v, i) => { if (v.value.kind !== 'unsure' || !notHere.includes(i)) o.pageValues?.set(i, v) })
      }
      return got
    } finally {
      if (keepLease) clearInterval(keepLease)
      // Nothing more is held; a write on its way finishes (its result recorded) before the window is given back — unless
      // the run already gave its writes up (a wait during the work ran out: they are kept unknown, never waited for twice).
      if (writer) {
        writer.close()
        if (!writer.gaveUp()) await idleOrGiveUp(writer)
        // Sent by the run's last step: the page after it is looked at once more, unless the run was stopped.
        if (writer.unlooked()) {
          if (o.current()) await o.win.settled?.(o.cut.signal).catch(() => {})
          const told = writer.look()
          await told(o.current() ? from => afterSendLook(o.win, from, () => o.win.snapshot()) : 'none')
        }
      }
      if (entered) await o.win.leave().catch(() => {})
      const writes: BrowserRunWriteStep[] = writer?.log() ?? []
      // Awaited: the next phase (the frames run, the work) needs this run's lock released first.
      const finish = (w: BrowserRunWriteStep[]) => deps.api.runFinish(o.companyId, browseRunId, { outcome, ...(reason ? { reason } : {}), steps: log, ...(w.length ? { writes: w } : {}) })
        .catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
      const finishAll = async (): Promise<BrowserLinesAnswer> => {
        const first = await finish(writes)
        // An older server knows no `site-refused`: it refuses the whole log as a bad run (and keeps the lock until its lease).
        // Once more with those steps as `unknown` (independent review of #859).
        if (first.kind === 'refused' && first.code === 'BROWSER_BAD_RUN' && writes.some(w => w.outcome === 'site-refused')) {
          return finish(writes.map(w => (w.outcome === 'site-refused' ? { ...w, outcome: 'unknown' as const } : w)))
        }
        return first
      }
      // Not heard (the network): kept and sent again until its lease is surely over — the lock goes with it, and a run past
      // its lease counts as ended on the server anyway (agent-browser.md "Letting a domain go").
      // This PC's own record of which tool set the run used (agent-browser.md "The operator's tool sets"); never the server's.
      ;(deps.log ?? safeLog).info('[browser] operator run ended', { run: logId(browseRunId), phase: logCode(o.phase), toolset: logCode(o.toolset), outcome: logCode(outcome), reason: logCode(reason) })
      const finished = await sendEnd(deps.pendingEnds, { runId: browseRunId, userId: o.userId, companyId: o.companyId, until: now() + BROWSER_RUN_LIMITS.leaseMs }, finishAll)
      if (o.finished) o.finished.ok = finished.kind === 'ok'
    }
  }

  /** The write in doubt settled on the card: a person's answer (theirs, or one the server already holds), or the site's late one. */
  async function settleDoubt(e: Entry, to: 'done' | 'not_done', headline: string): Promise<void> {
    const doubt = e.inDoubt
    if (!doubt || !e.result) return
    // Only the one answered: another write of the same line is still not known.
    const at = e.result.unknown.indexOf(doubt.line)
    const unknown = e.result.unknown.filter((_, i) => i !== at)
    e.result = {
      ...e.result, headline, unknown,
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
    const confirmed = write.confirmed as { answer?: unknown } | null | undefined
    if (confirmed && (confirmed.answer === 'done' || confirmed.answer === 'not_done')) {
      await settleDoubt(e, confirmed.answer, confirmed.answer === 'done' ? CW.confirmedDone : CW.confirmedNotDone)
    } else if (write.state === 'done' || write.state === 'verified') {
      await settleDoubt(e, 'done', CW.lateDone)
    } else if (write.state === 'refused' && write.checked !== false) {
      // Read again and found unchanged (or an older server, which says nothing of it): not saved.
      await settleDoubt(e, 'not_done', CW.lateRefused)
    } else if ((write.state === 'unknown' || write.state === 'refused') && typeof write.confirmableAt === 'string' && Number.isFinite(Date.parse(write.confirmableAt))) {
      doubt.from = write.confirmableAt
    }
  }

  /** From when the server takes the person's answer: the permit + 5 s + 30 s (its estimate; it decides on both clocks). */
  function confirmableAt(permittedAt: string | null): string | null {
    const at = permittedAt === null ? Number.NaN : Date.parse(permittedAt)
    return Number.isFinite(at) ? new Date(at + CONFIRM_AFTER_MS).toISOString() : null
  }

  /** The card's result lists (the write card's shape): done, not sent, unknown and what to check by hand. */
  function resultOf(end: WorkEnd, records: readonly FrameWriteRecord[], headline: string | null): BrowserWriteResultView {
    // A refused write nobody found unchanged is not "not done" (agent-browser.md "Sent is not done"): it is listed as not known.
    const open = new Set(openRefusals(records))
    const unknown = records.filter(r => r.outcome === 'unknown' || open.has(r)).map(r => r.line)
    return {
      // A done run with a write still refused is no success: not known while that write is open, else by what was done.
      outcome: end.kind === 'done' && end.business !== 'refused' ? (end.business === 'nothing-sent' ? 'stopped' : 'succeeded') : end.kind === 'unknown' || (end.kind === 'done' && open.size > 0) ? 'unknown' : records.some(r => r.outcome === 'done') ? 'partial' : 'stopped',
      headline: headline ?? (end.kind === 'stopped' ? W.stoppedBy[end.why] : end.kind === 'unknown' ? CW.unknown : CW.doneUnconfirmed),
      done: records.filter(r => r.outcome === 'done').map(r => r.line),
      notDone: records.filter(r => r.outcome === 'not-sent' || r.outcome === 'refused' || (r.outcome === 'site-refused' && !open.has(r))).map(r => r.line),
      unknown,
      byHand: unknown.map(CW.byHand),
      confirm: null,
    }
  }

  /**
   * The writes the site refused that no later done write of this run to the very same address put right (its corrected try
   * settles it).
   */
  function stillRefused(records: readonly FrameWriteRecord[]): FrameWriteRecord[] {
    return records.filter((r, i) => r.outcome === 'site-refused'
      && !records.slice(i + 1).some(o => o.outcome === 'done' && o.path !== null && o.path === r.path && o.line === r.line))
  }

  /** Of those, the ones whether saved or not is not known (agent-browser.md "Sent is not done"): not read again and found unchanged. */
  function openRefusals(records: readonly FrameWriteRecord[]): FrameWriteRecord[] {
    return stillRefused(records).filter(r => r.refusal !== 'unchanged')
  }

  /** This member's card (the main window's IPC asks it; the renderer never gets the approval value). */
  function mine(userId: string | null, companyId: string, runId: string): Entry | null {
    if (!userId) return null
    return entries.get(key(userId, companyId, runId)) ?? null
  }

  return {
    available: () => deps.aiSwitch(),
    work,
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
          if (a.kind === 'refused') { e.phase = 'failed'; e.message = refusedWords(a, now()); e.decide?.('cancelled') }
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
     * write outside the run's promise, while the page's request waits (agent-browser.md "The run's promise"). The AI's tools
     * never reach this.
     */
    allow(companyId: string, runId: string, allow: unknown): BrowserWriteGetResult | null {
      const e = mine(deps.userId(), companyId, runId)
      if (!e) return null
      if (typeof allow !== 'boolean' || !e.answerAsk) return { ok: false, message: CW.askGone }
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
      if (choice !== 'proceed' && choice !== 'stop') return { ok: false, message: CW.askGone }
      if (d.choice !== null && d.choice !== choice) return { ok: false, message: CW.askGone }
      d.choice = choice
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
    clear: () => { entries.clear(); previews.clear(); decidables.clear() },
  }
}

export type BrowserWorkWiring = ReturnType<typeof wireBrowserWork>
