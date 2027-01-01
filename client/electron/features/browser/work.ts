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
// The page's text, the plan's words, the values read and the site's answers go to the member's card only (in
// memory, per signed-in member); the consultation AI gets `workWordsForAi`. No Electron.
//
// Beside this file, each with one thing to own: the member's cards and every press on them (work-cards.ts), one run of the
// operator in the window (work-operator.ts), the page's writes (frame-writes.ts), what became of them (browser-work-outcome.ts).
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { pressShots } from './kept-view'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import { FRAMES_UNREAD_FOR_AI, type BrowserBrowseSurface } from '../../../shared/browser-browse'
import {
  BROWSER_WORK_CARD_WORDS as CW, BROWSER_WORK_WORDS as W, afterReadTarget, beforeReadAddress, createdIdOf, readBackLanded, readBackStillBefore, readBackUnchanged, topFields, workFrameOf, workPersonButtons,
  workPlanAddresses, workPlanSentences, workWordsShown, workResultCard, workReceipts, workRefusedWords, workStopNext, type WorkCardButtons, workWordsForAi, AFTER_SEND_FOR_AI, workWriteLine,
  BROWSER_TRIAL_WORDS as TW, SENT_EMPTY_FOR_AI, workTrialCard, workTrialSeenOf, type WorkTrialSeen, type WorkAnswer, type WorkAnswered, type WorkApprovedPlan, type WorkFrame, type WorkPerson, type PlanTimes,
} from '../../../shared/browser-frame-writes'
import { stillBefore, workMayAskAgain, workOutcomeOf, type AccountStop, type AfterReadResult, type WorkEnd, type WorkOutcome, type WorkStopReason } from '../../../shared/browser-work-outcome'
import { browserNeverReadFits, type BrowserFrameRequest } from '../../../../shared/core/browser-frame-match'
import { browserSkillRef, parseBrowserSkillDeclaration } from '../../../../shared/core/browser-skill'
import { BROWSER_SKILL_DRAFT_WORDS, browserSkillDraftWriteBodyNotes, browserSkillDraftWriteHeld, browserSkillDraftWriteMarks } from '../../../../shared/core/browser-skill-draft'
import type { BrowserSkillDraftDetail } from '../../../../shared/types/browser-skill-drafts'
import { browserSkillStepsCheck, browserSkillStepsText, type BrowserSkillStepsText } from '../../../../shared/core/browser-skill-steps'
import type { BrowserRunLogStep } from '../../../../shared/core/browser-run-log'
import { browserFrameApproveMs } from '../../../../shared/core/browser-run-budget'
import type { BrowserFramePermitRequest, BrowserFrameRunStart, BrowserFrameRunView, BrowserFrameView } from '../../../../shared/types/browser-frames'
import type { BrowserTrialStop } from '../../../../shared/core/browser-trial'
import type { BrowserPermitCheck } from '../../../../shared/core/browser-run-promise'
import type { BrowserPreviewSurface } from '../../../shared/browser-runner'
import { afterLoginRemoved, type BrowserRunWindow } from '../../../shared/browser-operation'
import { BROWSER_OPERATOR_REFUSED_WORDS } from '../../../shared/browser-operator'
import { createOperatorTrail, type OperatorTrailRecorder } from '../../../shared/browser-operator-trail'
import type { BrowserAiSwitch } from './ai-switch'
import type { BrowserContext } from './context'
import type { CarriedValues } from './carried-values'
import type { ReminderAskInput, ReminderDesk } from '../reminders/desk'
import { createSentPages, oneValuePerLabel } from './page-values'
import type { PreparedAttach, RunAttachments } from './attach-files'
import { attachOperatorLabel, carriesFileLabel, ownWordsWithhold, privateNamesIn, valueWithFilePath, withFileLabels, withFileNames } from '../../../shared/browser-attach'
import { isOwnWordsFragment, type OwnWords } from '../../../shared/own-words'
import type { ChoiceQuestion, ChoiceResult } from '../../../shared/choice-prompt'
import { createFrameWriter, type FrameWriteRecord, type PressAsk, type PromiseAsk, type WriterApplication, type WriterPress, type WriterPromise } from './frame-writes'
import { BROWSER_PRESS_HOLD_MS } from '../../../../shared/core/browser-press'
import type { WorkTried } from '../../../shared/browser-work-tried'
import { pressValueShowable, WORK_VALUE_ASK, WORK_WRITE_WHY_WORDS, workPlanPromiseValues, workValueQuestion } from '../../../shared/browser-frame-writes'
import { browserPromiseState, browserPromiseValueKey, buildBrowserRunPromise, type BrowserRunPromiseAddition, type BrowserRunPromiseInput } from '../../../../shared/core/browser-run-promise'
import type { OperatorQuestions } from './operator-questions'
import { createWorkCards, stopAsks, type KeptRequest, type WorkCard, type WorkCardsDeps, type WorkRequest } from './work-cards'
import { isStopAnswer, lastTouched } from '../../../shared/browser-stop-answer'
import type { BrowserFramesApi, BrowserLinesAnswer, BrowserRunsApi } from './lines-api'
import type { RunForRecord } from './for-record'
import { createLookAgain } from './look-again'
import { sendEnd } from './pending-ends'
import { logAmount, logId, safeLog } from '../../app-log'
import type { PreviewOperator } from './preview'
import type { PageChoices } from '../../../shared/browser-choices'
import { CARRIED_WORDS, carriedUnseen, carriedWordsForAi, type WorkValue } from '../../../shared/browser-carried'
import type { Pointed } from '../../../shared/browser-point'
import { createOperatorRuns, lookAfterSend, type OperatorDeps, type WorkAttach } from './work-operator'

export interface BrowserWorkDeps extends OperatorDeps, WorkCardsDeps {
  /** Where an operator still at work asks the person (absent: its question ends the run, its card asks). */
  questions?: Pick<OperatorQuestions, 'ask'>
  aiSwitch: BrowserAiSwitch
  context: BrowserContext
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
  monoMs?: () => number
  /** When what a site does not show yet is looked for again (default `LOOK_AGAIN_AT_MS`; tests shorten it). */
  lookAgainAtMs?: readonly number[]
  /**
   * The files of one run that the person sends (design 「ブラウザの添付」 12-23; attach-files.ts), read from this company
   * folder. Absent: a request naming files is refused before anything opens.
   */
  attachments?(companyId: string, companyRoot: string | null, run: { unreviewed: boolean }): RunAttachments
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
  /**
   * Whether this account of the site (the digest of a Skill's `account_marker`) is the one the row's list goes on with: asked
   * right before its write is let go and again before the permit. False: nothing is sent.
   */
  sameAccount(mark: string): boolean
  /** Whether what is not seen after the write is waited for (look-again.ts); false: looked for once. */
  waits: boolean
  /**
   * What became of the run once it got that far (never called: the answer's words say why it did not). `inVain`: what it
   * wrote was looked for to the end and not seen; `choices`: what its pages' fields offered.
   */
  ended(outcome: WorkOutcome<FrameWriteRecord>, inVain?: boolean, choices?: PageChoices): void
  /** What the site is sent for a value chosen by its words, by field (browser-choices.ts). */
  sentFor?: Readonly<Record<string, string>>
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
  /** The record of a business step this work is for (for-record.ts). */
  forRecord?: RunForRecord
  /** Only the list's own wiring gives one, always with a Skill. */
  row?: BrowserWorkRow
  signal: AbortSignal
  /** Puts the card's reference (the frames run's id) into the reply. */
  onCard(runId: string): void
}

const STOP_CHECK_MS = 500
/** How long the card waits for the person's ［書いてよい］／［書かない］ about a write outside the promise (never past the run). */
const ASK_MS = 10 * 60_000
/** Less than this left: the person is not asked while the page waits, the run ends with the question on its card. */
const ASK_LEAST_MS = 30_000
/** What a question in the preview leaves of the plan's time for the person's ［任せる］. */
const PRESS_ROOM_MS = 3 * 60_000
/** The send before this one, as a press that sends again is answered with it; null: an ordinary press. */
const resentOf = (v: unknown): NonNullable<PressAsk['sent']> | null => {
  const r = v as Record<string, unknown> | null | undefined
  return r && typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) && (r.by === null || (typeof r.by === 'string' && r.by.length <= 100)) && typeof r.unsure === 'boolean'
    ? { at: r.at, by: r.by, unsure: r.unsure } : null
}
/** The registration's answer (`POST …/presses`), read strictly; null when it is not one. */
const pressRegisteredOf = (v: unknown): { press: number; pressToken: string; expiresAt: string; resend?: NonNullable<PressAsk['sent']> } | null => {
  const r = v as Record<string, unknown> | null
  return r && Number.isSafeInteger(r.press) && (r.press as number) >= 1 && typeof r.pressToken === 'string' && /^[0-9a-f]{64}$/.test(r.pressToken)
    && typeof r.expiresAt === 'string' && Number.isFinite(Date.parse(r.expiresAt))
    ? { press: r.press as number, pressToken: r.pressToken, expiresAt: r.expiresAt, ...(resentOf(r.resend) ? { resend: resentOf(r.resend)! } : {}) } : null
}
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
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex')
/**
 * What the operator asks the member when it stopped on its own word: its `question`, else its stop `reason` (an operator
 * that put the question there, as every one did before the key existed: the incident of 2026-11-27). Outside text, kept for
 * the member's card only (`workStopNext` keeps it only for `need-person`); never in the consultation AI's words or a log.
 */
const operatorQuestion = (answer: { question: string | null }, trail: OperatorTrailRecorder): string | null =>
  answer.question ?? trail.view().end?.reason ?? null
/** Where a stopped run was, from what the app itself last touched (never the operator's account of it). */
const touchedBy = (end: WorkEnd | null, trail: OperatorTrailRecorder): string | null => (end?.kind === 'stopped' ? lastTouched(trail.view().steps) : null)

export function wireBrowserWork(deps: BrowserWorkDeps) {
  const now = deps.now ?? Date.now
  const busyWindows = deps.busyWindows ?? new Set<string>()
  const cards = createWorkCards(deps)
  const runOperator = createOperatorRuns(deps)
  /** The consultation AI's write task. Off: nothing asked, started or sent. Its words only: never the page's text. */
  async function work(asked: BrowserWorkInput): Promise<WorkAnswered> {
    // A continuation goes on with the request its stopped card kept, not with what was passed now.
    let input = asked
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
    const keep = (i: BrowserWorkInput): KeptRequest => ({ task: i.task, said: i.said, values: i.values, items: i.items, files: i.files, picked: i.picked, ownWords: i.ownWords, remind: i.remind })
    const request: WorkRequest = { signIn: cards.signIn(), userId, companyId, host, conversationId: input.conversationId, follows, trial, task: input.task, kept: keep(input), record: input.forRecord?.record ?? null, answers: [], ...(input.forRecord && !input.row ? { about: input.forRecord.line } : {}) }
    // A stopped card this request continues, used once the run really starts (below): a refusal before that (no window,
    // busy, the Skill) keeps the member's answer.
    const goesOn = cards.continued(request, input.decision ?? null, input.row !== undefined)
    if (goesOn && 'refused' in goesOn) return refused(goesOn.refused)
    if (goesOn?.kept) {
      input = { ...input, ...goesOn.kept }
      Object.assign(request, { task: input.task, kept: goesOn.kept })
    }
    const decided = [...goesOn?.answers ?? []]
    request.answers = decided
    const continues = decided.length > 0
    /** What the person chose or wrote: kept from everything the consultation AI is told or handed. */
    const replies = () => decided.flatMap(d => (d.answer === 'proceed' ? [] : [d.answer.text]))
    const agent = deps.operator()
    if (!agent) return said(W.noOperator)
    // The context is taken before the wait for the window, so a sign-in or setting change meanwhile is seen (Codex review).
    const stillCurrent = deps.context.capture({ companyId, signal: input.signal })
    const found = await deps.openWindow?.(companyId, host, input.signal)
    if (found && deps.stopped(companyId)) return said(W.stopped)
    if (found?.kind === 'none' && found.notForMember) return refused(W.notAllowed)
    const win = deps.window(companyId, host)
    const reader = deps.reader(companyId, host)
    if (!win || win.closed() || !reader) return refused(W.noWindow)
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
    let card: WorkCard | null = null
    // The card offers an answer: the server lets the domain go before the person can press, so the next run finds it free.
    let takesAnswer = false
    // 事前テスト: what the first fitting write came to (`reached`: one was handed to the server) and how a test ended without one.
    const tried: { reached: boolean; result: WorkTrialSeen | null; line: string | null } = { reached: false, result: null, line: null }
    let trialStop: BrowserTrialStop | null = null
    // The files the person sends: read once here, before anything opens (one that cannot go refuses the request).
    let runFiles: RunAttachments | null = null
    const prepared: PreparedAttach[] = []
    // The one operator of this piece of work, its preview and its work both.
    const staying = agent.open?.()
    const operator = staying ? { ...agent, step: staying.step, hands: true as const } : agent
    try {
      const resolved = await operator.resolve(deps.cliPath(), deps.parentEnv())
      if (!resolved.ok) return said(BROWSER_OPERATOR_REFUSED_WORDS[resolved.code])
      const files = input.files ?? []
      const picked = input.picked ?? []
      if (files.length + picked.length > 0) {
        if ((files.length > 0 && !input.companyRoot) || !deps.attachments) return refused(W.attachUnavailable)
        // No company Skill behind the run (a one-off plan, the member's own draft): fewer files may go.
        runFiles = deps.attachments(companyId, input.companyRoot, { unreviewed: input.skill === null })
        for (const [i, f] of files.entries()) {
          const p = await runFiles.prepareSend(f)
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
        card = cards.open(request, { runId: run.runId, phase: 'preparing', sentences: workPlanSentences({ summary, affects: '', frames: workFrames(run.frames) }), addresses: workPlanAddresses(workFrames(run.frames)) })
        if (!cardShown) { input.onCard(run.runId); cardShown = true }
        return card.askEarlier(doubts, { until: frameAskedAt + browserFrameApproveMs(run.source, draft !== null), signal: cut.signal }, () => (cut.signal.aborted || !current() ? whyNot() : null))
      }
      const stoppedBefore = (why: WorkStopReason) => {
        input.row?.ended(workOutcomeOf({ writes: [], ran: { kind: 'end', end: { kind: 'stopped', why } }, inDoubt: false, leftUnrecorded: false, landed: false, reads: [], personButtons: [] }))
        card?.stopped(why)
        return said(workWordsForAi({ kind: 'stopped', why }, input.items, [], [], false, [], card?.buttons()))
      }
      // A write the person sends from ACB: this app knows the press, so it asks again saying so, only after the server's
      // refusal (an older server refuses the key; an older app never says it). 2: a write that shows every field too.
      const startSayingPress = async (start: (press: { press?: 1 | 2 }) => ReturnType<typeof deps.api.frameStart>) => {
        const started = await start({})
        if (started.kind !== 'refused' || !deps.api.framePressRegister || !deps.api.framePress) return started
        return started.code === 'BROWSER_SKILL_PERSON_PRESS_WHOLE' ? start({ press: 2 }) : started.code === 'BROWSER_SKILL_PERSON_PRESS_NOT_YET' ? start({ press: 1 }) : started
      }
      // Files with no company Skill: said at the start (every send of the run then waits for the person's press, and takes a
      // file in any field). Never sent without the card: an app that cannot press asks for nothing of the kind.
      const withFiles = input.skill === null && prepared.length > 0 ? { attach: 1 as const, press: 2 as const } : null
      if (withFiles && !(deps.api.framePressRegister && deps.api.framePress)) return refused(W.attachNotNow)
      /** A start refused: of a run with files, a server that does not know `attach` says only that the request is wrong. */
      const startRefusedWords = (started: Exclude<BrowserLinesAnswer, { kind: 'ok' }>) =>
        (withFiles && started.kind === 'refused' && started.code === 'BROWSER_FRAME_BAD_REQUEST' ? W.attachNotNow : workRefusedWords(started, now()))
      // [a Skill] the server builds the frames from the approved declaration it reads itself, and says which Skill a name
      // means (its path: the company's or a department's; a name two Skills share is refused, never guessed).
      if (input.skill !== null) {
        const asTrial = trial ? { trial: 1 as const } : {}
        const skill = input.skill
        const send = (body: Parameters<typeof deps.api.frameStart>[1]) => deps.api.frameStart(companyId, body)
        const started = await startSayingPress(press => input.forRecord ? input.forRecord.start({ skill, ...conversation, ...press, ...asTrial }, send) : send({ skill, ...conversation, ...press, ...asTrial }))
        // The server's own no: no run was made. Without an answer one may have been.
        if (started.kind !== 'ok') return (started.kind === 'refused' ? refused : said)(workRefusedWords(started, now()))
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
        const started = await startSayingPress(press => deps.api.frameStart(companyId, { draft, ...conversation, ...press, ...withFiles }))
        if (started.kind !== 'ok') return (started.kind === 'refused' ? refused : said)(startRefusedWords(started))
        frameRun = frameStartOf(started.value)
        // Exactly the draft asked for, never pre-approved, never under test (an older server only tried a draft).
        if (!frameRun || frameRun.host !== host || !frameRun.needsApproval || frameRun.trial === true
          || frameRun.draft?.id !== draft.id || frameRun.draft?.version !== draft.version) return said(W.failed)
      }
      // A typed answer never reaches a write without ［任せる］: the Skill may have been approved in advance since the
      // question was asked. The card is spent (the next request starts afresh, without the answer) and this run is let go.
      if (replies().length > 0 && frameRun && !frameRun.needsApproval) {
        goesOn?.use()
        takesAnswer = true
        return said(W.answerNeedsPlan)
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
          card = cards.open(request, { runId: failed.runId, phase: 'preparing', sentences: workPlanSentences({ summary: shown(input.task), affects: '', frames: workFrames(failed.frames) }), addresses: workPlanAddresses(workFrames(failed.frames)) })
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
      goesOn?.use()
      // A value's label names a field, it is never typed: told to the operator with the files hidden like the request (Codex
      // review of #1629). The promise keeps the labels as said (a Skill's field binds by its label).
      const person: WorkPerson = { said: (input.said ?? []).map(hide), values: (input.values ?? []).map(v => ({ label: hide(v.label), value: v.value, ...(v.from ? { outside: true as const } : {}) })), decided }
      // The consultation AI's request is withheld only when the Skill's steps are what the operator works from: a Skill with
      // no steps here (none in it, or a company without the company folder) keeps the request, as before (Codex review).
      const skillRun = steps !== null
      const neverRead = frameRun?.neverRead ?? []
      const neverReadFits = (pq: string) => neverRead.some(p => browserNeverReadFits(p, pq))

      // The operator's trails (the preview's, the work's): on the member's card only (agent-browser.md "The operator's trail on the card").
      const previewTrail = createOperatorTrail('preview')
      const workTrail = createOperatorTrail('work')
      // The Skill's account marker: read when the task first enters the window (the preview, whose plan the person approves for
      // that account, else the work), then before each permit; a write is sent only while it reads the same (a window without
      // the reader, a page without the marker: nothing is sent). A stopped card's request goes on with that card's account.
      const marker = () => (typeof frameRun?.accountMarker === 'string' && frameRun.accountMarker !== '' ? frameRun.accountMarker : null)
      const account: { first: string | null | undefined } = { first: goesOn?.account ?? undefined }
      const readAccount = async () => {
        const meta = marker()
        return meta !== null && win.accountMarker ? await win.accountMarker(meta).catch(() => null) : null
      }
      const seeAccount = async () => {
        await win.settled?.(cut.signal).catch(() => {})
        if (account.first === undefined) account.first = await readAccount()
      }
      const seeAccountInPreview = async () => { if (marker()) { await seeAccount(); account.first ??= undefined } }
      /** How many replies the person gave to the operator while it worked, once their plan was entrusted. */
      let repliesInWork = 0
      /** The operator's question to the person while the page stays open; `latest`: when it is of no use any more. */
      const askLive = (phase: 'preview' | 'work', latest: () => number, nothingSent: () => boolean) => async (q: { question: string; options: readonly string[] }, runUntil: number): Promise<boolean> => {
        const until = Math.min(now() + ASK_MS, runUntil, latest())
        if (until - now() < ASK_LEAST_MS) return false
        const text = await deps.questions!.ask({
          companyId, conversationId: input.conversationId!, until, signal: cut.signal, current: () => deps.userId() === userId && current(),
          shown: { host, question: q.question, options: [...q.options], nothingSent: nothingSent() },
        })
        if (text === null) return false
        decided.push({ question: q.question, answer: { text } })
        if (phase === 'work') repliesInWork++
        return true
      }
      // As a stopped card's answer: only where ［任せる］ stands between it and a write, in a consultation the person has open to them.
      const asksLive = deps.questions && deps.api.framePromise && input.conversationId && !input.row && !trial
      // The preview (read only): unless a pre-approved Skill version whose text nobody changed since.
      let plan: Extract<WorkAnswer, { do: 'plan' }> | null = null
      if (!frameRun || frameRun.needsApproval) {
        const previewFinished = { ok: false }
        const previewRan: { runId: string | null } = { runId: null }
        const previewed = await runOperator({
          phase: 'preview', userId, companyId, host, win, operator, cli: resolved.cli, task: operatorTask, person, skill: skillRun, plan: null, items: operatorItems, steps, files: labelled.map(l => l.label), ...(typesLabel ? { typesLabel } : {}),
          adhoc: frameRun === null, counted: input.forRecord !== undefined && !input.row, frames: frameRun ? workFrames(frameRun.frames) : null, frameRunId: frameRun?.runId ?? null,
          cut, current, whyNot, conversation, neverReadFits, accountMarker: marker(), writer: null, trail: previewTrail, finished: previewFinished, ran: previewRan,
          onEntered: seeAccountInPreview,
          // A Skill's plan waits for ［任せる］ from when its run was asked for: time to press it is kept.
          ...(asksLive ? { askPerson: askLive('preview', () => (frameRun ? frameAskedAt + browserFrameApproveMs(frameRun.source, draft !== null) - PRESS_ROOM_MS : Infinity), () => true) } : {}),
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
        let asked: boolean | 'login' = false
        let buttons: WorkCardButtons | undefined
        if (previewEnd && previewRan.runId && deps.userId() === userId) {
          const { screen, signInAt } = previewed.kind === 'answer' ? previewed : { screen: null, signInAt: null }
          // An answer is taken only where ［任せる］ still stands between it and a write (never a pre-approved Skill's run).
          const options = previewNext?.kind === 'decide' && !trial && !input.row && deps.api.framePromise && previewed.kind === 'answer' && previewed.answer.do === 'stop' ? previewed.answer.options ?? [] : null
          takesAnswer = options !== null
          buttons = cards.previewStopped(request, previewRan.runId, { end: previewEnd, next: previewNext, options, touched: touchedBy(previewEnd, previewTrail), trail: previewTrail, screen, signInAt, account: account.first ?? null, fromDraft: draft !== null, framesUnread: previewed.framesUnread }).buttons
          input.onCard(previewRan.runId)
          asked = stopAsks(previewNext)
        }
        // The preview's run must have let the domain go before the frames run starts (one lock across both, Codex review).
        if (!previewFinished.ok) return said(W.offline)
        const tried: WorkTried = { phase: 'preview', last: previewed.last ?? null, ...(previewed.sendsStopped ? { stopped: true as const } : {}) }
        const withFrames = (words: string) => said(previewed.framesUnread ? `${words}\n${FRAMES_UNREAD_FOR_AI}` : words)
        const atLogin = (words: string) => withFrames(previewNext?.kind === 'login' ? afterLoginRemoved(words, found) : words)
        if (previewed.kind === 'end') return atLogin(workWordsForAi(previewed.end, input.items, [], [], false, [], buttons, false, tried))
        if (previewed.answer.do === 'stop') return atLogin(workWordsForAi({ kind: 'stopped', why: previewed.answer.why }, input.items, previewed.answer.unread, [], asked, [], buttons, false, tried))
        if (previewed.answer.do !== 'plan') return said(W.failed)
        plan = previewed.answer
        // The page it opened on showed no account: the one it ended on. Neither does: the work's own first reading decides.
        if (account.first === undefined) await seeAccountInPreview()
        // [ad hoc] the frames from the plan, checked by the server with the declaration's rules; never pre-approvable.
        if (!frameRun) {
          frameAskedAt = now()
          const asked = { plan: { domain: host, writes: plan.writes ?? [] }, ...conversation, ...withFiles }
          let started = await deps.api.frameStart(companyId, asked)
          // A write in it may be a send this member decided to press themselves (a draft of theirs): asked again saying this
          // app knows the press; the server then makes that frame wait for it. The request and the plan stay as they are.
          if (!withFiles && started.kind === 'refused' && started.code === 'BROWSER_SKILL_DRAFT_PERSON_SENDS' && deps.api.framePressRegister && deps.api.framePress) {
            started = await deps.api.frameStart(companyId, { ...asked, press: 1 })
          }
          if (started.kind !== 'ok') return (started.kind === 'refused' ? refused : said)(startRefusedWords(started))
          frameRun = frameStartOf(started.value)
          if (!frameRun || frameRun.host !== host || !frameRun.needsApproval) return said(W.failed)
          const earlier = await askEarlier(frameRun, forCard(plan.summary))
          if (earlier) return stoppedBefore(earlier)
        }
      }
      const run = frameRun as BrowserFrameRunStart
      const up = cards.open(request, {
        runId: run.runId, phase: run.needsApproval ? 'ready' : 'running', values: plan?.values ?? [], mine: (input.values ?? []).map(v => ({ ...v })),
        sentences: [...(trial ? [TW.planFirst] : []), ...workPlanSentences({ summary: plan ? forCard(plan.summary) : shown(input.task), affects: forCard(plan?.affects ?? ''), frames: workFrames(run.frames), ...(plan?.times ? { times: plan.times } : {}) }), ...(withFiles ? [CW.pressFiles] : run.frames.some(f => f.showAll) ? [CW.pressKept] : []), ...draftMarks],
        addresses: workPlanAddresses(workFrames(run.frames), draft !== null ? run.afterRead ?? [] : []),
        planHash: run.planHash, approvalToken: run.approvalToken, trails: plan ? [previewTrail, workTrail] : [workTrail], reminder, ...(input.remind && !reminder ? { noReminder: input.remind.record } : {}),
      })
      card = up
      if (!cardShown) { input.onCard(run.runId); cardShown = true }

      // The run's promise (agent-browser.md "The run's promise"), before the card and any permit: the person's own values, the
      // preview's values this card shows them (only when there is a card: a pre-approved Skill's run has no preview, so
      // nothing read from the screen is promised), a stopped card's answer it continues. Digests under this run's own key.
      const runKey = randomBytes(32)
      const digest = (v: string) => `hmac:${createHmac('sha256', runKey).update(browserPromiseValueKey(v), 'utf8').digest('hex')}`
      const built = buildBrowserRunPromise({
        // A plan exists only from a preview, which runs only for a run with a card: a pre-approved run promises nothing read.
        frames: workFrames(run.frames), person: input.values ?? [], preview: plan ? workPlanPromiseValues(plan.values, input.values ?? []) : null, decisions: continues ? ['proceed'] : [], digest, ...(input.row?.sentFor ? { sentFor: input.row.sentFor } : {}),
      })
      let promised: BrowserRunPromiseInput | null = null
      const actions = { n: 0, fill: false }
      /** When the work's operator run stops operating (its deadline, set once it started). */
      const workUntil = { at: Number.POSITIVE_INFINITY }
      const added: BrowserRunPromiseAddition[] = []
      if (deps.api.framePromise) {
        const made = await deps.api.framePromise(companyId, run.runId, built.promise).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        if (made.kind === 'ok') promised = built.promise
        // An older server has no such route: the run goes on without a promise (that server checks none either).
        else if (!(made.kind === 'refused' && made.code === 'NOT_FOUND')) {
          const why: WorkStopReason = made.kind === 'no-answer' ? 'network' : 'server-refused'
          up.stopped(why)
          return said(workWordsForAi({ kind: 'stopped', why }, input.items, [], [], false, [], up.buttons()))
        }
      }
      /** The card's question about a write outside the promise: true once the person said 「書いてよい」 and the server took it. */
      const askPerson = async (q: PromiseAsk): Promise<'allowed' | 'denied' | 'failed'> => {
        if (!promised || (q.addition && !deps.api.framePromiseAdd)) return 'failed'
        const picture = await q.picture?.().catch(() => 'failed' as const) ?? null
        if (cut.signal.aborted || !current()) return 'denied'
        // Never past the work's own operating time: an answer after it could no longer be sent (independent review).
        const until = Math.min(now() + ASK_MS, Date.parse(run.expiresAt) || now() + ASK_MS, workUntil.at)
        if (!(await up.mayWrite(q, picture, { until, signal: cut.signal }))) return 'denied'
        if (!q.addition || !deps.api.framePromiseAdd) return 'allowed'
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
      const askPress = async (q: PressAsk): Promise<{ kind: 'pressed'; seq: number; verb?: string } | { kind: 'denied' } | { kind: 'failed' }> => {
        const api = deps.api
        if (!api.framePressRegister || !api.framePress) return { kind: 'failed' }
        // Whom the site itself says it goes through, before the press is registered: a card already up is not changed under the person.
        if (reminder) await reminder.page((await q.page?.words().catch(() => null)) ?? null, actions.n).catch(() => {})
        // Before the press is registered: none of its time goes by for it.
        const picture = await q.picture?.().catch(() => 'failed' as const) ?? null
        const shots = pressShots(q.kept ?? [])
        const register = (again: boolean) => api.framePressRegister!(companyId, run.runId, { frame: q.frame, fingerprint: q.fingerprint, ...(again && q.request ? { resend: { request: q.request } } : {}) }).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' }))
        let reg = await register(q.resend === true)
        // Said already at the registration (the whole destination is declared): the one card asks to send it again.
        const sentAlready = !q.resend && reg.kind === 'refused' && reg.code === 'BROWSER_ALREADY_SENT'
        if (sentAlready) reg = await register(true)
        const r = reg.kind === 'ok' ? pressRegisteredOf(reg.value) : null
        // Asked to send again, only a press that says so (with the send before it) is shown.
        if (!r || ((q.resend || sentAlready) && !r.resend)) return { kind: 'failed' }
        if (cut.signal.aborted || !current()) return { kind: 'denied' }
        const token = r.pressToken
        const until = Math.min(Date.parse(r.expiresAt), now() + BROWSER_PRESS_HOLD_MS, Date.parse(run.expiresAt) || now() + BROWSER_PRESS_HOLD_MS, workUntil.at)
        const asked = r.resend ? { ...q, verb: CW.resendVerb, sent: r.resend } : q
        const out = await up.pressed({ ...asked, ...(shots.length > 0 ? { shots } : {}) }, picture, r.press, { until, signal: cut.signal }, () => api.framePress!(companyId, run.runId, r.press, { pressToken: token, fingerprint: q.fingerprint }).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' })))
        return out.kind === 'pressed' && r.resend ? { ...out, verb: CW.resendVerb } : out
      }
      const writerPress: WriterPress = { ask: askPress, sha256Hex: (d) => createHash('sha256').update(d).digest('hex') }
      const writerPromise: WriterPromise | null = promised
        ? { state: () => browserPromiseState(promised as BrowserRunPromiseInput, added), digest, ask: input.row?.ask ?? askPerson }
        : null

      // The plan card: ［任せる］ (the one-time value, from here only) or ［やめる］, the turn's stop, or the server's 10 minutes.
      if (run.needsApproval) {
        const entrusted = await up.entrusted({ until: frameAskedAt + browserFrameApproveMs(input.skill !== null ? 'skill' : 'adhoc', draft !== null), signal: cut.signal })
        if (!entrusted || !current()) {
          // The card dismissed or its time over → not approved; anything else that ended the wait says its own reason.
          const why: WorkStopReason = entrusted || cut.signal.aborted ? whyNot() : 'not-approved'
          up.stopped(why)
          return said(workWordsForAi({ kind: 'stopped', why }, input.items, [], [], false, [], up.buttons()))
        }
      }

      // The work: the page's writes held, each sent once within the frames.
      const afterReads = run.afterRead ?? []
      const befores = new Map<string, Array<[string, string]> | null>()
      /**
       * One read: the card's rows, and the whole answer text (the write ledger's read-back compares it losslessly). `later`:
       * there was nothing there, or no answer of the site: another look may see it (a login asked for or a page that is no
       * data stays what it is).
       */
      const readBoth = async (address: string): Promise<{ top: Array<[string, string]> | null; text: string | null; later: boolean }> => {
        try {
          const r = await reader.read(address, cut.signal)
          return r.status === 200 ? { top: topFields(r.body), text: r.body, later: false } : { top: null, text: null, later: r.status === 404 || r.status >= 500 }
        } catch {
          return { top: null, text: null, later: true }
        }
      }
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
      /** The headings' values off the page after its last send and the one the work ended on, by the heading's place. */
      const pageValues = new Map<number, Pointed>()
      // For the headings' values, and for the card's lines of what the site showed after a send.
      const sentPages = input.conversationId && !trial && (!input.row || (deps.carried && input.items.length > 0)) ? createSentPages(win) : null
      const sends = input.forRecord && !input.row && !trial && !plan?.times ? { said: null as PlanTimes[] | null } : undefined
      const writer = createFrameWriter({
        companyId, runId: run.runId, host, frames: workFrames(run.frames), api: deps.api,
        ...(plan?.times || sends ? { thisTime: () => plan?.times ?? sends?.said ?? null } : {}),
        going: current, stopped: () => input.signal.aborted || deps.stopped(companyId), stepsSoFar: () => workLog.length, actionsSoFar: () => actions.n, lastWasFill: () => actions.fill, now, ...(deps.monoMs ? { monoMs: deps.monoMs } : {}),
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
        replies: () => repliesInWork,
        press: () => writerPress,
        // A page whose own program sends says nowhere where to: a target the plan could not name, for the person's press alone.
        ...(run.source === 'adhoc' && draft === null && !trial && !input.row && writerPromise && deps.api.frameAdd && deps.api.framePressRegister && deps.api.framePress ? {
          addFrame: async (q: BrowserFrameRequest) => {
            const a = await deps.api.frameAdd!(companyId, run.runId, q)
            const view = a.kind === 'ok' ? a.value as Partial<BrowserFrameRunView> | null : null
            return Array.isArray(view?.frames) ? workFrames(view.frames).find(f => f.confirm === 'person' && f.method === q.method && f.path === q.path && f.fields._method === q.fields._method) ?? null : null
          },
        } : {}),
        ...(input.row ? { application: (row => () => row)(input.row) } : {}),
        given: input.values ?? [],
        known: [...(input.values ?? []), ...(plan ? workPlanPromiseValues(plan.values, input.values ?? []) : [])],
        // Not what was carried from another site (`from`): that is outside text, not the person's own.
        said: (input.values ?? []).filter(v => !v.from),
        ...(run.source === 'adhoc' && !trial ? {
          comparesEntered: (n: { fields: number; entered: number; asked: number }) => (deps.log ?? safeLog).info('[browser] a one-off write compared with what was shown', {
            run: logId(run.runId), fields: logAmount(n.fields, ''), entered: logAmount(n.entered, ''), asked: logAmount(n.asked, ''),
          }),
        } : {}),
        // The files this run put into the page, by field: a write carrying one is built from these copies.
        ...(runFiles ? { attachments: (files => () => files.approved())(runFiles) } : {}),
        // 事前テスト: the first fitting write goes to the server's judgment instead of a permit; the work ends with it.
        ...(trial ? {
          trial: async (q: { frame: number; request: BrowserFramePermitRequest; check?: BrowserPermitCheck } | { frame: number; local: AccountStop }) => {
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
        ...(marker() ? { accountStop: async () => {
          const now = await readAccount()
          // Neither reading missing is another account: only two that were read and differ are.
          if (now === null || !account.first) return 'account-unread' as const
          return now === account.first && (input.row?.sameAccount(now) ?? true) ? null : 'other-account' as const
        } } : {}),
      })
      // The plan the person approved on the card goes to the work as its material; none → no preview (a pre-approved Skill).
      const approvedPlan: WorkApprovedPlan | null = plan ? { summary: plan.summary, affects: plan.affects, values: plan.values } : null
      /** The site's confirm windows answered OK in the work, for the member's card (memory only, never logged). */
      const confirmed: string[] = []
      const worked = await runOperator({
        ...(sends ? { sends } : {}),
        trial, ...(deps.carried && input.conversationId && !trial ? { pageValues } : {}), ...(sentPages ? { sentPages } : {}),
        phase: 'work', userId, companyId, host, win, operator, cli: resolved.cli, task: operatorTask, person, skill: skillRun, plan: approvedPlan, items: operatorItems, steps,
        adhoc: run.source === 'adhoc', frames: () => writer.frames(), frameRunId: run.runId, cut, current, whyNot, conversation,
        // A write to a `confirm: person` frame is held for the card only with these (frame-writes.ts); else it is refused.
        holdsForPerson: !trial && writerPromise !== null && !!deps.api.framePressRegister && !!deps.api.framePress,
        ...(asksLive && run.needsApproval && promised ? { askPerson: askLive('work', () => Date.parse(run.expiresAt) || Infinity, () => writer.heldCount() === 0) } : {}),
        neverReadFits, accountMarker: marker(), writer, confirmed: text => { confirmed.push(text) }, log: workLog, trail: workTrail, actions, onDeadline: (at: number) => { workUntil.at = at },
        ...(runFiles && prepared.length > 0 ? { attach: attachOf(win, runFiles, prepared) } : {}),
        ...(typesLabel ? { typesLabel } : {}),
        // Read once the entered page has settled (a page still loading reads as none, and none sends nothing in this run).
        ...(marker() ? { onEntered: seeAccount } : {}),
      })
      if (trial) {
        // The test's one result: the server's judgment of the first fitting write, or how the run ended before one.
        const stop: BrowserTrialStop | null = tried.reached ? null : trialStopOf(worked, writer.gaveUp())
        if (stop) trialStop = stop
        // The window lost its hold on the page (a write may have left on its own): unknown, whatever the server judged —
        // the card never says nothing was sent then (Codex review).
        const seen: WorkTrialSeen = writer.gaveUp() ? { outcome: 'unknown', code: 'window-lost', card: null }
          : tried.result ?? (tried.reached ? { outcome: 'stopped', code: 'no-answer', card: null } : { outcome: stop === 'window-lost' ? 'unknown' : 'stopped', code: stop, card: null })
        const told = workTrialCard(seen, tried.line, confirmed)
        const line = tried.line ? [tried.line] : []
        // Unknown stays unknown in the result too: a write that may have left is never listed as not done.
        up.tried(told, seen.outcome === 'unknown'
          ? { outcome: 'unknown', headline: told.headline, done: [], notDone: [], unknown: line, byHand: [], confirm: null }
          : { outcome: 'stopped', headline: told.headline, done: [], notDone: line, unknown: [], byHand: [], confirm: null })
        return said(TW.forAi[seen.outcome])
      }
      const held = writer.records()
      const lookAgain = createLookAgain(current, input.row && !input.row.waits ? [] : deps.lookAgainAtMs)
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
        const [address, was] = [r.path, beforeAt.get(r.path) ?? null]
        // Nothing read before is no proof, however often it is read now.
        if (!r.sentWhole || was === null || topFields(was) === null) return false
        let seen = false
        await lookAgain(async () => {
          const now = await readBoth(address)
          seen = readBackLanded(r.sent, was, now.text)
          return seen || !(now.later || readBackStillBefore(r.sent, was, now.text))
        })
        if (!seen) return false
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
      const addresses: Array<string | null> = []
      let inVain = false
      if (doneRecords.length > 0) {
        for (const p of afterReads) {
          const target = afterReadTarget(p, done)
          reads.push({
            pattern: p, before: p.includes('{created}') ? 'created' : befores.get(p) ?? null,
            after: null,
            // What the write the address came from sent and what the run promised for it: the card's machine check.
            sent: target === null || target.from === null ? null : doneRecords[target.from].sent,
            promised: target === null || target.from === null ? null : doneRecords[target.from].promised ?? null,
            ...(target !== null && target.from !== null && doneRecords[target.from].sentWhole === false ? { sentWhole: false } : {}),
            ...(target !== null && target.from !== null ? { fixed: Object.keys(run.frames[(doneRecords[target.from].frame ?? 0) - 1]?.fields ?? {}) } : {}),
            from: target === null ? null : target.from,
          })
          addresses.push(target?.address ?? null)
        }
        // All that may still come is looked for together at each time, so a slow one never takes another's looks.
        const open = new Set(addresses.flatMap((a, i) => (a === null ? [] : [i])))
        inVain = await lookAgain(async () => {
          for (const i of [...open]) {
            const now = await readBoth(addresses[i]!)
            // A look without an answer takes nothing back of what an earlier one saw.
            if (now.top) reads[i] = { ...reads[i], after: now.top }
            // Something else came instead (a login asked for): what it wrote will not show there.
            if (!now.later && (!now.top || !stillBefore(reads[i]))) open.delete(i)
          }
          return open.size === 0
        })
      }
      const unreadAddresses = reads.filter(r => !r.after).map(r => r.pattern)
      // What became of the run, said once (browser-work-outcome.ts): the card (its 催促 too) and the AI's words only read it.
      const outcome = workOutcomeOf({ writes: records, ran: worked, inDoubt: writer.halted() === 'in-doubt', leftUnrecorded: writer.leftUnrecorded(), landed: landed !== undefined, reads, personButtons: workPersonButtons(run.frames) })
      const { end } = outcome
      input.row?.ended(outcome, inVain, win.choices?.())
      const lineOf = (f: BrowserFrameView) => workWriteLine(f.method, f.path, f.query ?? null)
      input.forRecord?.ended(outcome, {
        // What stood on the card the person pressed; where none is pressed, what the operator said before its first act.
        decided: (plan?.times ?? sends?.said)?.map(t => ({ line: lineOf(run.frames.find(f => f.frame === t.frame)!), frame: t.frame, times: t.times })) ?? null,
        approved: run.frames.map(f => ({ line: lineOf(f), frame: f.frame, max: f.max })),
      })
      const answer = worked.kind === 'answer' ? worked.answer : null
      const checks = answer?.do === 'done' ? answer.checks : []
      // The numbers the site answered for what the run made, of the approved Skill's shape only (gap 20, 12/23).
      const read = oneValuePerLabel(workReceipts(records, workFrames(run.frames)), end.kind === 'done' ? [...pageValues].map(([i, value]) => ({ label: input.items[i], read: value })) : [])
      // A number or a value the site shows that reads as one of their answers stays on the card: never told, never carried.
      const receipts = read.receipts
      const answers = replies()
      const forAi = receipts.filter(r => !isStopAnswer(r.value, answers))
      const seen = read.seen.filter(s => !('value' in s.read.value && isStopAnswer(String(s.read.value.value), answers)))
      const framesUnread = worked.kind === 'refused' ? undefined : worked.framesUnread
      const missed = answer?.do === 'done' && answer.unread.length > 0
      // A row of a list is seen on the list's own table before it goes.
      const sentEmpty = input.row ? [] : writer.sentEmpty()
      // What the site showed after the send, on the card alone: only where nothing else says how it went (no read back,
      // no number of the site's answer), and only the lines of the very last send it took.
      const afterSend = !input.row && end.kind === 'done' && (end.business ?? 'unconfirmed') === 'unconfirmed' && receipts.length === 0
        ? sentPages?.shownAfterLastSend(records.filter(r => r.outcome === 'done').length) ?? [] : []
      const told = workResultCard({
        ...(afterSend.length > 0 ? { sawAfterSend: true as const } : {}),
        end, summary: answer?.do === 'done' ? shown(answer.result) : null,
        writes: records.map(r => ({ line: r.line, outcome: r.outcome, status: r.status, ...(r.refusal ? { refusal: r.refusal } : {}), ...(r.signedOut ? { signedOut: true as const } : {}) })),
        inDoubt: outcome.inDoubt.map(r => r.line), afterReads: reads, checks, comparedName: answer?.do === 'done' ? answer.comparedName : null, receipts, confirmed,
        ...(framesUnread ? { framesUnread, missed } : {}), sentEmpty,
      })
      // The operator's question (need-person) or the window (need-login) first on the card; the AI hears only that it asks.
      // After any held write the answers are not offered (a new run would start the work over: Codex review).
      const next = input.row ? null : workStopNext(end, answer?.do === 'stop' ? operatorQuestion(answer, workTrail) : null, records.length)
      const options = next?.kind === 'decide' && !trial && run.needsApproval && promised && answer?.do === 'stop' ? answer.options ?? [] : null
      takesAnswer = options !== null
      await up.finished({
        // Said once on the card, so the person knows the app (not the site's answer) found it done.
        ...(afterSend.length > 0 ? { afterSend } : {}),
        outcome, card: landed ? { ...told, headline: `${told.headline}${CW.readBackDone}` } : { ...told, headline: `${told.headline}${touchedBy(end, workTrail) ?? ''}` }, receipts, next, options, fromDraft: draft !== null,
        screen: worked.kind === 'answer' ? worked.screen : null, signInAt: worked.kind === 'answer' ? worked.signInAt : null, account: account.first ?? null,
      })
      // A heading the page it ended on no longer shows, read off the one right after the send, was read.
      const unread = answer && answer.do !== 'plan' ? answer.unread.filter(n => (pageValues.get(n - 1)?.value.kind ?? 'unsure') === 'unsure') : []
      if (worked.kind === 'refused') return said(worked.words)
      const refusedFor = records.filter(r => r.outcome === 'refused').at(-1)?.why
      const lastTried: WorkTried = { phase: 'work', last: worked.last ?? null, ...(refusedFor ? { stopped: WORK_WRITE_WHY_WORDS[refusedFor] } : {}) }
      const wordsFor = (onward: boolean) => workWordsForAi(end, input.items, unread, unreadAddresses, stopAsks(next), forAi, up.buttons(), onward, lastTried)
      // What the consultation's next site may need goes on by reference: the numbers the site answered (their source is the
      // app's word, never the answer's text), and the headings' values off the page.
      const toCarry = [...forAi.map((r): { label: string; read: Pointed } => ({ label: r.label, read: { value: { kind: 'code', value: r.value }, line: r.asSent ? CARRIED_WORDS.answeredAsSent : CARRIED_WORDS.answered } })), ...seen]
      // A list's row: its number is that row's alone, and the AI is told of none of them.
      const onward = !input.row && toCarry.length > 0 && deps.userId() === userId ? deps.carried?.keep({ userId, companyId, conversationId: input.conversationId }, host, toCarry.map(c => c.label), toCarry.map(c => c.read)) ?? [] : null
      const carried = onward ? carriedWordsForAi(onward, seen.map(s => s.label).filter(l => !onward.some(c => c.label === l))) : ''
      // Read back as promised and nothing unread: nothing was missed that the AI would have to speak of.
      const frames = framesUnread && !(end.kind === 'done' && end.business === 'matched' && !missed) ? FRAMES_UNREAD_FOR_AI : ''
      const answered = (onward: boolean) => [next?.kind === 'login' ? afterLoginRemoved(wordsFor(onward), found) : wordsFor(onward), sentEmpty.length > 0 ? SENT_EMPTY_FOR_AI : '', frames, carried, afterSend.length > 0 ? AFTER_SEND_FOR_AI : ''].filter(Boolean).join('\n')
      if (!input.signal.aborted && workMayAskAgain(end)) return { ...said(answered(false)), again: answered(true) }
      const settled = !input.signal.aborted && outcome.settled
      // Nothing left for the person to do with it either: a look may close the window it opened (`leftOver`). A write whose
      // number was not taken off the site stays on the screen: that page is all there is to say it was made.
      const numbered = doneRecords.length === 0 || toCarry.some(c => c.read.value.kind === 'code')
      if (settled && !trial && up.rests() && numbered) win.finished?.()
      return {
        ...said(answered(false)),
        ...(settled ? { onward: answered(true) } : {}),
      }
    } finally {
      clearInterval(watchStop)
      input.signal.removeEventListener('abort', onTurn)
      cut.abort()
      void staying?.close()
      card?.close()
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
        // The next row's run starts right after this one: the domain must be free by then. A result is told after the end.
        if (input.row || input.forRecord || takesAnswer) await told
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
      async put(target, n, signal) {
        const p = list[n - 1]
        if (!p || !win.attach) return { ok: false, why: 'failed' }
        const r = await win.attach(target, p.standIn, signal, field => files.keep(p, field))
        return r.ok ? { ok: true } : r
      },
    }
  }

  return {
    available: () => deps.aiSwitch(),
    work,
    loginAsk: cards.loginAsk,
    ...cards.memberSide,
  }
}

export type BrowserWorkWiring = ReturnType<typeof wireBrowserWork>
