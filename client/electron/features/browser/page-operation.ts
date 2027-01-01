// The operator AI's work on one page of the member's window: look at the page, ask the operator for its next step, do that
// step, again — until it answers with an end (its plan, `done`, `stop`) or something stops it. Owned here: the order of
// those three, the history and notes it is told, going on after a slip of form or a failed answer, the end by steps and
// time. The reading task, the preview and the work all go through it: what makes a run go on is written once.
//
// Not here, and asked through the small ports of `PageOperation` instead: what may be written and whether a write is sent
// (the writes are held outside; this only waits for them and says when none may follow), the cards, the server, a Skill's
// approval, the company's settings. `client/tests/architecture-boundaries.test.ts` keeps it so.
import {
  BROWSER_BROWSE_LIMITS as BL, aimedAction, browseHistoryEntry, browserAllUnread, fileSourced, browserPageAsksSignIn, browseLogStep, fieldNow, pageWithScreen, typedIn,
  type BrowserAttachTarget, type BrowserFillLost, type BrowserBrowseAction, type BrowserBrowseHistoryEntry, type BrowserBrowseSurface, type BrowserOperatorImage, type BrowserPageSnapshot, type BrowserTypedNow,
} from '../../../shared/browser-browse'
import { WORK_LAST_ASK, workRetrySentence, workValueNamed, type PlanTimes, type WorkAnswer } from '../../../shared/browser-frame-writes'
import type { WorkEnd, WorkStopReason, WriterHalt } from '../../../shared/browser-work-outcome'
import { answerProblemOf, type BrowserTrailFill, type TriedAction, type OperatorTrailRecorder } from '../../../shared/browser-operator-trail'
import { operatorAnswerText, readFillAnswer, type BrowserFillField } from '../../../shared/browser-operator-answer'
import type { BrowserRunEndReason, BrowserRunLogStep } from '../../../../shared/core/browser-run-log'

/** The operator AI: asked for one step at a time. */
export interface PageOperator {
  /** What it is asked for: a write run's preview has no `fill`. */
  prompt: 'browse' | 'work-preview' | 'work'
  /** `unseen`: the picture did not go along, so nothing is pointed at in it. */
  ask(turn: { material: unknown; image: BrowserOperatorImage | null; timeoutMs: number; signal: AbortSignal }): Promise<{ ok: true; text: string; unseen?: true } | { ok: false }>
}

/** What the loop knows at one step, for the task's material. */
export interface PageOperationTurn {
  page: BrowserPageSnapshot
  history: readonly BrowserBrowseHistoryEntry[]
  notes: string
  round: number
  rounds: number
  /** The app's fixed sentence after an answer out of its form; null: none. */
  retry: string | null
}

/** How one of the work's files goes into a file field, by its number. */
export interface PageAttach {
  put(target: BrowserAttachTarget, file: number, signal: AbortSignal): Promise<{ ok: true } | { ok: false; why: 'moved' | 'not-file' | 'no-field' | 'failed' }>
}

/** What is asked of the operator: the words it is given for a step, and how its answer is read. */
export interface PageTask {
  host: string
  /** How many headings the request wants read. */
  items: number
  /** The person's own values: `<<値N>>` types the N-th. */
  values: ReadonlyArray<{ label: string; value: string }>
  material(turn: PageOperationTurn): unknown
  read(text: string, page: BrowserPageSnapshot): { answer: WorkAnswer; notes?: string; reason?: string; unlisted?: string; sends?: PlanTimes[] } | { problem: string }
  /** This time's send count, once one whole answer that carries it was read (a fill's fields, every one). */
  sendCount?(said: PlanTimes[]): void
  /**
   * Whether `text` the operator would put into the site — typed, an address it goes to, a value of its plan — carries one
   * of the work's file labels or 「限られたフォルダ」 (`carriesFileLabel`): never done; absent: no files.
   */
  typesLabel?: (text: string) => boolean
  /** The work's files, put by number; absent: none. */
  attach?: PageAttach
}

/** The writes the page makes, as the loop may know them: never what they are, only whether to wait or to stop. */
export interface PageWrites {
  /**
   * Before the page is looked at again: every write the page held is decided (and, right after an action that may make
   * one, a moment for the page's script to start it). The wait ran out: the writes still held were given up (`unknown`).
   */
  settle(afterAction: boolean): Promise<unknown>
  /** Nothing more is written in this run, so nothing more is done in it, and why (null: it goes on). */
  halted(): WriterHalt | null
  /** How many held writes are being sent now. */
  sending(): number
  /** Every write held in the run so far (what a press's later write is told apart by). */
  heldCount(): number
  /**
   * Before a press, typing or choice that follows one which has made no write yet (`since`: the writes held so far when
   * that one was done; `at`: when): waits a while after it for a write the page may still start. True when a write came
   * meanwhile (the press is then not done: the operator sees it first).
   */
  cameLate(since: number, at: number): Promise<boolean>
  /** A look at the page begins; what is told of the page speaks for the send answered before it (a sign-in page: unknown). */
  look(): (page: BrowserPageSnapshot | null) => Promise<void>
  /** The operator's action number `n` (its history's numbering) is about to be done, so a held write says which one it followed. */
  /** `fill`: it puts in many fields. */
  acting(n: number, fill?: true): void
  /** A write the page made of such an action is not known to be with the site, so what it entered may not all be there; so for the rest of the run. */
  fillLost(): BrowserFillLost | null
  /** The operator's `ask_send`: held write `n` (its material's number) whether it may be sent once the person pressed, and what its history says of it. Absent: this task has none. */
  askSend?(n: number): Promise<{ ready: boolean; told: string }>
}

/** A task whose page writes nothing (reading, the preview: every write is refused), so there is none to wait for. */
export const NO_PAGE_WRITES: PageWrites = { settle: async () => true, halted: () => null, sending: () => 0, heldCount: () => 0, cameLate: async () => false, look: () => async () => {}, acting: () => {}, fillLost: () => null }

/** How often in a row the operator is asked again after no answer (its service busy, its time out), and the wait before each. */
const OPERATOR_AGAIN_MS = [1_000, 3_000] as const

/** A short wait that ends at once when the run is cut. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  if (signal.aborted) { resolve(); return }
  const timer = setTimeout(done, ms)
  function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
  signal.addEventListener('abort', done, { once: true })
})

interface PageOperationRefused { reason: BrowserRunEndReason; why: WorkStopReason }
/** Whether the operation may go on. */
export interface PageOperationGoing {
  current(): boolean
  /** Why `current()` said no (the AI stop, the member's stop or the consultation closed, the window, the context). */
  whyNot(): WorkStopReason
  /** Asked before every step; not null: the step is refused, and why. */
  nextStep(): Promise<PageOperationRefused | null>
  /** The same, between two fields of one step: it takes no step of the run's. */
  nextField(): Promise<PageOperationRefused | null>
  /** Whether the run has stopped getting anywhere (`browserRunStalled`): asked at each look, with how many in a row showed nothing new. */
  stalled(step: number, staleLooks: number): boolean
  /** How many steps in all, and the milliseconds left now. */
  steps: number
  timeLeft(): number
  /** Cuts an answer or an action on its way. */
  signal: AbortSignal
  /** The waits before the operator is asked again after no answer (tests shorten them). */
  againMs?: readonly number[]
}

/** What the operator is about to do: end, press that (a name of the thing pressed), or anything else (null). */
export type NextStep = { end: true } | { press: string } | null
type FileWord = NonNullable<BrowserBrowseHistoryEntry['file']>
/** What the operator's loop asks of the run's files. */
export interface FileNews {
  /** A row of the page kept as a picture (browser-row-picture.ts). */
  row(asked: Extract<WorkAnswer, { do: 'keep_row' }>): Promise<NonNullable<BrowserBrowseHistoryEntry['file']>>
  /** Before the operator's answer is followed: what came of a file it does not know of yet (the answer is then out of date), or null. Waits for one the site may still be making only before an end or the same press again. */
  before(next: NextStep): Promise<FileWord | null>
  /** Right after an action: what came of a file it brought already. */
  after(): Promise<FileWord | null>
  /** The other host the file of the word just answered came from; null: the operated site's, or no file. */
  from(): string | null
}

export interface PageOperation {
  /** The page's window: looked at and acted in, never entered, left or given a way to send here. */
  win: Pick<BrowserBrowseSurface, 'pageClean' | 'dropRefusedFrames' | 'snapshot' | 'screenshot' | 'aim' | 'act' | 'fieldsNow' | 'inSiteWindow'>
  operator: PageOperator
  task: PageTask
  writes: PageWrites
  going: PageOperationGoing
  /** The files the site hands out to the run (file-reading.ts); absent: none is received. */
  files?: FileNews
  /** Asks the person what the operator cannot find out, while the page stays as it is. True: they replied (the material holds it); absent: never asked here. */
  askPerson?: (question: { question: string; options: readonly string[] }) => Promise<boolean>
  /** What is kept of it: the trail for the member's card only (its actions in the log's kept form, its reasons, notes and end), the run's log. */
  record: { trail: OperatorTrailRecorder; log: BrowserRunLogStep[] }
}

/** `framesUnread`: the most frames it could not read on one page it saw (absent: none). */
/** `last`: the last thing the operator did, or was refused (null: nothing yet). `sendsStopped`: the page tried to send before the approval. */
export type PageOperationEnd = { framesUnread?: number; last?: TriedAction | null; sendsStopped?: true } & (
  | { kind: 'answer'; answer: Extract<WorkAnswer, { do: 'plan' | 'done' | 'stop' }>; screen: BrowserOperatorImage | null; signInAt?: string | null }
  | { kind: 'end'; reason: BrowserRunEndReason; end: WorkEnd })

/**
 * A page's place as a login card compares it: its origin and path (a sign-in page's query changes on each visit). The
 * snapshot's address is a path of the operated host; the window's is whole (another host: a sign-in provider's page).
 */
export function signInPlace(address: string | null, host: string): string | null {
  if (!address) return null
  try { const u = new URL(address, `https://${host}/`); return u.protocol === 'https:' ? `${u.origin}${u.pathname}` : null } catch { return null }
}

/**
 * An address the operator goes to as text: each run of `%XX` read as letters where it decodes (one bad run does not keep
 * the others encoded), `+` as a space.
 */
const decodedPath = (path: string) => path.replace(/\+/g, ' ').replace(/(?:%[0-9A-Fa-f]{2})+/g, run => { try { return decodeURIComponent(run) } catch { return run } })

/** What the answer is to a file the press before it may still bring: a press by what it is on and, of several alike, which. */
function nextStep(answer: WorkAnswer, page: BrowserPageSnapshot): NextStep {
  if (answer.do === 'done' || answer.do === 'stop' || answer.do === 'plan') return { end: true }
  if (answer.do !== 'click' && answer.do !== 'key') return null
  const at = 'ref' in answer ? page.elements.find(e => e.ref === answer.ref) : undefined
  if (!at) return { press: JSON.stringify([page.address, { ...answer, reason: undefined }]) }
  return { press: JSON.stringify([page.address, at.role, at.name, page.elements.filter(e => e.role === at.role && e.name === at.name).indexOf(at)]) }
}

/**
 * One operator loop in the member's window (the preview, read only; or the work, writes held): before every step the
 * server's continue, the page as the operator sees it, its answer parsed strictly, the action done. Ends at a `plan`
 * (preview), `done` (work) or `stop` answer, or with a reason.
 */
export async function operatePage(o: PageOperation): Promise<PageOperationEnd> {
  let framesUnread = 0
  const history: BrowserBrowseHistoryEntry[] = []
  const end = await operate(o, history, page => { framesUnread = Math.max(framesUnread, page.framesUnread ?? 0) })
  const did = history.at(-1)
  // A row's picture changes nothing of the page: not an action a stop is told by.
  const last = did && did.do !== 'keep_row' ? { do: did.do, outcome: did.outcome, ...(did.why ? { why: did.why } : {}) } : null
  return { ...end, last, ...(framesUnread > 0 ? { framesUnread } : {}) }
}

async function operate(o: PageOperation, history: BrowserBrowseHistoryEntry[], saw: (page: BrowserPageSnapshot) => void): Promise<PageOperationEnd> {
  let notes = ''
  // What was wrong with the last answer, when it was out of its form (fixed words), or null: told with the next step.
  let retry: string | null = null
  /** The rule the last answer broke, while `retry` stands. */
  let broke: ReturnType<typeof answerProblemOf> | null = null
  /** How many times in a row the operator gave no answer. */
  let unanswered = 0
  /** The plan carried a label once already (`plan-label`): a second one ends the run. */
  let planLabelAsked = false
  /** The refusal heard between two fields: the run ends on it, as on one before a step. */
  let refusedBetween: PageOperationRefused | null = null
  /** What is told of the last `fill`. */
  let lastFill: BrowserBrowseHistoryEntry | null = null
  /** After a `fill` with a lost write: the operator was asked to open the page again; a page was opened since, so what its fields hold came from the site. */
  let reopen: 'asked' | 'opened' | null = null
  const stopped = (why: WorkStopReason) => ({ kind: 'stopped' as const, why })
  const outOfTime = (): PageOperationEnd => ({ kind: 'end', reason: 'timeout', end: stopped('timeout') })
  const writesHalted = (): PageOperationEnd => {
    const why = o.writes.halted()
    return why === null || why === 'in-doubt' ? { kind: 'end', reason: 'write-unknown', end: { kind: 'unknown' } } : { kind: 'end', reason: 'refused', end: stopped(why) }
  }
  // In a window the site opened: it goes with this use, so logging in and coming back would meet it again without end.
  const siteWindowLogin = () => ({ kind: 'end' as const, reason: 'blocked' as const, end: stopped('site-window-login') })
  // Whether the last thing done was an action that may make the page write (a press, typing, a choice, back).
  let acted = false
  // The last such action actually done: the writes held so far then, and when (a later press waits for its write).
  let lastPress: { since: number; at: number } | null = null
  /**
   * Whether a held write must be shown to the operator before anything that could make another one is done: one is being
   * sent (a press queued behind it would be sent as a second write: seen on a real window), or one the last action started
   * came within `pressGapMs` after it (waited for here).
   */
  const writeFirst = async () => o.writes.sending() > 0 || (lastPress !== null && o.writes.heldCount() === lastPress.since && await o.writes.cameLate(lastPress.since, lastPress.at))
  /**
   * The action as it goes to the window, or why it does not. The person's value by its number (`<<値N>>`): typed exactly as
   * they gave it — any length, its line breaks too; a number among other text, or one with no value, types nothing. A file's
   * label is never typed into the site, nor sent in an address it goes to (the person asked for their values, not the app's
   * words for a file); the card says the app held it back.
   */
  const forWindow = <A extends BrowserBrowseAction>(answer: A): { action: A } | { why: 'no-value' | 'value-mixed' | 'label' } => {
    const typed = answer.do === 'type' ? workValueNamed(answer.text, o.task.values) : undefined
    if (typed && 'refused' in typed) return { why: typed.refused }
    const action: A = typed ? { ...answer, text: typed.text } : answer
    if (o.task.typesLabel && ((action.do === 'type' && o.task.typesLabel(action.text)) || (action.do === 'go' && o.task.typesLabel(decodedPath(action.path))))) {
      o.record.trail.labelHeld()
      return { why: 'label' }
    }
    return { action }
  }
  /**
   * Many fields in one answer, each through the same `act` as a single one. No wait between them: a write the page makes
   * meanwhile is held like any other, and the fields after it are left. It stops at the first field that is refused, or that
   * does not surely hold what was typed (`typedIn`), or after which the page or the app did something the operator has not seen;
   * nothing is tried again. Counted as in: only what one read of them all at the end still finds there.
   */
  async function fill(fields: readonly BrowserFillField[], reason: string | undefined, page: BrowserPageSnapshot): Promise<void> {
    const of = fields.length
    const actions: BrowserFillField[] = []
    // Every field before the first one goes in: a slip leaves nothing half done.
    for (const f of fields) {
      const p = forWindow(f)
      if ('why' in p) { history.push({ do: 'fill', ref: f.ref, outcome: 'refused', why: p.why, filled: 0, of }); return }
      actions.push(p.action)
    }
    if (o.writes.fillLost()) { history.push({ do: 'fill', outcome: 'refused', why: 'one-by-one', filled: 0, of }); return }
    if (await writeFirst()) { history.push({ do: 'fill', outcome: 'refused', why: 'sending', filled: 0, of }); return }
    o.writes.acting(history.length + 1, true)
    const since = o.writes.heldCount()
    const pageWrote = () => o.writes.heldCount() !== since || o.writes.sending() > 0
    const entered: Array<{ field: BrowserFillField; name: string | null; typed: BrowserTypedNow }> = []
    let last: BrowserTrailFill['last']
    let seen: BrowserBrowseHistoryEntry = { do: 'fill', outcome: 'ok' }
    let at = browseLogStep(actions[0], page, o.task.host)
    try {
      for (const action of actions) {
        at = browseLogStep(action, page, o.task.host)
        seen = { do: 'fill', ref: action.ref, outcome: 'stopped' }
        if (entered.length > 0) {
          // As before every single typing; and the page had that long to write.
          refusedBetween = await o.going.nextField()
          if (refusedBetween) break
          if (pageWrote()) { seen.pageWrite = 'page-wrote'; break }
        }
        if (!o.going.current() || o.going.timeLeft() <= 0 || o.writes.halted() || !o.win.pageClean()) break
        o.record.log.push(at)
        // Not known to be in until the window says so (also when it throws).
        seen.outcome = 'failed'
        last = 'unknown'
        lastPress = { since, at: performance.now() }
        acted = true
        const done = await o.win.act(action, o.going.signal)
        seen = { ...browseHistoryEntry(action, done), do: 'fill' }
        if (done.outcome === 'failed') break
        last = undefined
        if (done.outcome === 'refused') break
        const typed: BrowserTypedNow = done.typed ?? { result: 'value-unknown' }
        if (typed.result === 'value-unknown') { seen.outcome = 'failed'; last = 'unknown'; break }
        if (!typedIn(typed)) {
          seen.outcome = 'stopped'
          last = typed.result === 'value-cut' ? 'cut' : typed.result === 'value-changed' ? 'changed' : undefined
          break
        }
        entered.push({ field: action, name: at.label, typed })
        if (pageWrote()) seen.pageWrite = 'page-wrote'
        if (seen.dialogs || seen.appStopped || seen.window || seen.pageWrite) { seen.outcome = 'stopped'; break }
      }
    } finally {
      const throughAll = entered.length === of
      // A later field may have emptied or changed an earlier one. Once the use is over nothing of the page is read any more:
      // what each held right after its typing stands.
      if (entered.length > 0 && o.going.current()) {
        const now = (await o.win.fieldsNow?.(entered.map(e => e.field.ref)).catch(() => null)) ?? null
        entered.forEach((e, i) => { e.typed = fieldNow(e.field, now?.[i] ?? null) })
      }
      const isIn = entered.filter(e => typedIn(e.typed))
      const unsure = entered.filter(e => e.typed.result === 'value-unknown')
      const gone = entered.filter(e => !typedIn(e.typed) && !unsure.includes(e))
      const changed = isIn.filter(e => e.typed.result !== 'value-same')
        .map(({ field, typed }) => { const { value } = browseHistoryEntry(field, { outcome: 'ok', typed }); return { ref: field.ref, typed: typed.result, ...(value ? { value } : {}) } })
      // No field it stopped at; what the page did after the last one is still told.
      if (throughAll) { seen.outcome = isIn.length < of ? 'stopped' : 'ok'; delete seen.ref; delete seen.typed; delete seen.value }
      lastFill = { ...seen, filled: isIn.length, of, ...(gone.length > 0 ? { gone: gone.map(e => e.field.ref) } : {}), ...(unsure.length > 0 ? { unsure: unsure.map(e => e.field.ref) } : {}), ...(changed.length > 0 ? { changed } : {}) }
      history.push(lastFill)
      o.record.trail.step(throughAll ? { ...at, label: null } : at, reason, 'fill', {
        names: isIn.map(e => e.name), of, ...(gone.length > 0 ? { gone: gone.map(e => e.name) } : {}), ...(unsure.length > 0 ? { unsure: unsure.map(e => e.name) } : {}), ...(changed.length > 0 ? { otherForm: changed.length } : {}), ...(last ? { last } : {}),
      })
    }
  }
  /** Whether the page's field already holds what the action puts in. */
  const holds = async (field: BrowserFillField) => typedIn(fieldNow(field, (await o.win.fieldsNow?.([field.ref]).catch(() => null))?.[0] ?? null))
  /** Every screen looked at, as the operator is told of it (no ref, no picture), and how many looks in a row showed none new. */
  const screens = new Set<string>()
  let staleLooks = 0
  /** The last action got somewhere the screen's words may not show: a row kept, or a scroll that moved. */
  let moved = false
  /** The scrolls that moved, by way: going back and forth between two is not getting anywhere. */
  const scrolls: string[] = []
  for (let round = 1; round <= o.going.steps; round++) {
    // The page's writes are decided before the operator sees the page again, so its material never shows a frame's unit
    // taken without the write's result (incident 2026-11-27: the operator could not tell whether its press was sent).
    await o.writes.settle(acted)
    acted = false
    // Which of its fields the lost save was of is not known: none of them is told as in.
    if (lastFill && o.writes.fillLost()) Object.assign(lastFill, { outcome: 'stopped', filled: 0, gone: undefined, unsure: undefined, changed: undefined })
    // A write that may have been sent without an answer: nothing more in this run.
    if (o.writes.halted()) return writesHalted()
    if (!o.going.current()) return { kind: 'end', reason: 'context-changed', end: stopped(o.going.whyNot()) }
    if (!o.win.pageClean()) {
      // One try at what may be taken out, then the same question again: the guard decides.
      await o.win.dropRefusedFrames?.()
      // Stopped meanwhile: that is why it ends, not the frame.
      if (!o.going.current()) return { kind: 'end', reason: 'context-changed', end: stopped(o.going.whyNot()) }
      if (!o.win.pageClean()) return { kind: 'end', reason: 'other-frames', end: stopped('blocked') }
    }
    const refused = refusedBetween ?? await o.going.nextStep()
    if (refused) return { kind: 'end', reason: refused.reason, end: stopped(refused.why) }
    const looked = o.writes.look()
    const shown: BrowserPageSnapshot | null = await o.win.snapshot()
    if (!o.going.current()) return { kind: 'end', reason: 'context-changed', end: stopped(o.going.whyNot()) }
    // The page right after a send is what says whether the site took it: a sign-in page there is no success.
    await looked(shown)
    if (o.writes.halted()) return writesHalted()
    if (!shown) return { kind: 'end', reason: 'blocked', end: stopped('blocked') }
    saw(shown)
    const screen = JSON.stringify([shown.address, shown.title, shown.textBefore, shown.text, shown.elements.map(e => [e.role, e.name, e.value, e.checked, e.selected])])
    staleLooks = moved || !screens.has(screen) ? 0 : staleLooks + 1
    moved = false
    screens.add(screen)
    // A sign-in page (a password field): stopped before its screen is taken — the person signs in in the window.
    if (browserPageAsksSignIn(shown)) {
      o.record.trail.end('stop', null)
      if (o.win.inSiteWindow?.()) return siteWindowLogin()
      return { kind: 'answer', answer: { do: 'stop', why: 'need-login', unread: browserAllUnread(o.task.items), question: null }, screen: null, signInAt: signInPlace(shown.address, o.task.host) }
    }
    // The screen beside the text, its elements marked by number: for this step's operator only, then dropped. Its size
    // goes with the page (a press by position is measured in its pixels).
    const image = (await o.win.screenshot?.(shown)) ?? null
    let page = pageWithScreen(shown, image)
    if (!o.going.current()) return { kind: 'end', reason: 'context-changed', end: stopped(o.going.whyNot()) }
    const left = o.going.timeLeft()
    if (left <= 0) return outOfTime()
    // A run that got nowhere, or is at its last step, is told so once: what it read and did comes back rather than being lost.
    const stuck = o.going.stalled(round, staleLooks)
    const last = stuck || round >= o.going.steps
    /** A run cut off for standing still, out of form to the end: ends as one, for that is what stopped it. */
    const cutOff = (problem = broke): PageOperationEnd => {
      if (problem === null) return { kind: 'end', reason: 'rounds', end: stopped('rounds') }
      o.record.trail.problem(problem)
      return { kind: 'end', reason: 'bad-answer', end: stopped('operator') }
    }
    const step = await o.operator.ask({
      signal: o.going.signal, timeoutMs: Math.min(BL.roundMs, left),
      material: o.task.material({ page, history, notes, round, rounds: stuck ? round : o.going.steps, retry: last ? WORK_LAST_ASK : retry }),
      image,
    })
    if (o.writes.halted()) return writesHalted()
    if (!o.going.current()) return { kind: 'end', reason: 'context-changed', end: stopped(o.going.whyNot()) }
    if (!step.ok) {
      if (stuck) return cutOff()
      // No answer (its service busy, its time out): nothing was done with the page, so it is asked again on a fresh look.
      const againMs = o.going.againMs ?? OPERATOR_AGAIN_MS
      if (unanswered >= againMs.length || round >= o.going.steps) return { kind: 'end', reason: 'operator-failed', end: stopped('operator') }
      await pause(againMs[unanswered++], o.going.signal)
      continue
    }
    unanswered = 0
    if (step.unseen) page = pageWithScreen(shown, null)
    const text = operatorAnswerText(step.text, { page, history })
    const parsed = readFillAnswer(text, one => o.task.read(one, page), o.operator.prompt === 'work-preview') ?? o.task.read(text, page)
    if ('problem' in parsed) {
      // Out of form: nothing is done, and the rule it broke is told with the next of the run's steps. Only the steps and
      // the time end a run for it (owner's policy 2026-12-24), the card's trail naming the rule.
      const problem = answerProblemOf(parsed.problem)
      if (stuck) return cutOff(problem)
      if (round < o.going.steps) { retry = workRetrySentence(problem); broke = problem; continue }
      o.record.trail.problem(problem)
      return { kind: 'end', reason: 'bad-answer', end: stopped('operator') }
    }
    retry = null
    broke = null
    if (parsed.sends) o.task.sendCount?.(parsed.sends)
    if (parsed.notes !== undefined) notes = parsed.notes
    o.record.trail.notes(parsed.notes)
    o.record.trail.unlisted(parsed.unlisted)
    // Cut off: only an answer that ends the run is taken; nothing more is done to the page.
    if (stuck && ('fields' in parsed || !['plan', 'done', 'stop'].includes(parsed.answer.do))) return cutOff()
    if ('fields' in parsed) { await fill(parsed.fields, parsed.reason, page); continue }
    const answer = parsed.answer
    // A plan whose values carry a file's label would promise the person text the run never types (independent review of
    // #1629): asked again once like an answer out of form, then the run ends naming it.
    if (answer.do === 'plan' && o.task.typesLabel && answer.values.some(v => o.task.typesLabel?.(v.value))) {
      if (!planLabelAsked && !last) { planLabelAsked = true; retry = workRetrySentence('plan-label'); broke = 'plan-label'; continue }
      o.record.trail.problem('plan-label')
      return { kind: 'end', reason: 'bad-answer', end: stopped('operator') }
    }
    // A file that came while the operator thought: its answer is of before it, and is not followed.
    const next = nextStep(answer, page)
    const news = await o.files?.before(next)
    if (news) {
      const of = history.at(-1)
      if ('ref' in answer || !of) history.push({ do: answer.do as BrowserBrowseAction['do'], ...('ref' in answer && typeof answer.ref === 'number' ? { ref: answer.ref } : {}), outcome: 'refused', file: news })
      else of.file = news
      fileSourced(history.at(-1)!, o.files?.from())
      // An end on the last step stands: what the file gave is the app's to say.
      if (!stuck && (round < o.going.steps || !(next && 'end' in next))) continue
      if (stuck) return cutOff()
    }
    if (answer.do === 'stop' && answer.why === 'need-person' && answer.question && o.askPerson && !last) {
      // Replied: on from the top, where the writes, the run, the page and its sign-in are all looked at anew.
      if (await o.askPerson({ question: answer.question, options: answer.options ?? [] })) continue
      if (o.writes.halted()) return writesHalted()
      if (!o.going.current()) return { kind: 'end', reason: 'context-changed', end: stopped(o.going.whyNot()) }
    }
    if (answer.do === 'plan' || answer.do === 'done' || answer.do === 'stop') {
      o.record.trail.end(answer.do, parsed.reason)
      if (answer.do === 'stop' && answer.why === 'need-login' && o.win.inSiteWindow?.()) return siteWindowLogin()
      // The screen this answer was given on: what a stopped card shows the member (memory only); a login stop, where.
      return { kind: 'answer', answer, screen: image, signInAt: answer.do === 'stop' && answer.why === 'need-login' ? signInPlace(page.address, o.task.host) : null }
    }
    if (answer.do === 'ask_send') {
      const asked = await o.writes.askSend?.(answer.write)
      history.push({ do: 'ask_send', write: answer.write, outcome: asked?.ready ? 'ok' : 'refused', ...(asked ? { told: asked.told } : {}) })
      continue
    }
    if (answer.do === 'keep_row') {
      const word = await o.files?.row(answer)
      moved = word === 'row-picture-kept'
      history.push({ do: 'keep_row', ...('ref' in answer ? { ref: answer.ref } : {}), ...(word === 'row-picture-kept' ? { outcome: 'ok' as const } : { outcome: 'refused' as const }), ...(word ? { file: word } : {}) })
      continue
    }
    if (answer.do === 'attach') {
      // A file into the page: it may send it at once (its own upload), so it waits like a press while a held
      // write is being sent, and a write it makes names it. Not in the stored run log (its words are the read run's).
      // The same wait as a press's (Codex review): a write an earlier action may still start is held and shown first, so
      // a second file never takes a field's place before the write that carries the first is read.
      const at = 'ref' in answer ? { ref: answer.ref } : {}
      if (!o.task.attach || await writeFirst()) {
        history.push({ do: 'attach', ...at, outcome: 'refused', why: 'sending' })
        continue
      }
      if (o.going.timeLeft() <= 0) return outOfTime()
      o.writes.acting(history.length + 1)
      lastPress = { since: o.writes.heldCount(), at: performance.now() }
      const put = await o.task.attach.put('ref' in answer ? answer.ref : { x: answer.x, y: answer.y }, answer.file, o.going.signal)
      acted = true
      history.push({ do: 'attach', ...at, ...(put.ok ? { outcome: 'ok' as const } : put.why === 'moved' || put.why === 'no-field' ? { outcome: 'refused' as const, why: put.why } : { outcome: 'failed' as const }) })
      continue
    }
    const ready = forWindow(answer)
    if ('why' in ready) { history.push({ do: answer.do, ...('ref' in answer && typeof answer.ref === 'number' ? { ref: answer.ref } : {}), outcome: 'refused', why: ready.why }); continue }
    const action: BrowserBrowseAction = ready.action
    const mayWrite = action.do !== 'wait' && action.do !== 'go'
    // Only reading (`go`) and waiting pass a held write (`writeFirst`). Told in fixed words.
    if (mayWrite && await writeFirst()) {
      history.push({ do: action.do, ...('ref' in action ? { ref: action.ref } : {}), outcome: 'refused', why: 'sending' })
      continue
    }
    // A press by position or a typing without a ref: what the window's hit-test finds there now; refused → nothing done.
    const aimed = aimedAction(action) ? (await o.win.aim?.(action)) ?? { ok: false as const, why: 'nothing' as const } : undefined
    if (aimed && !aimed.ok) {
      history.push({ do: action.do, outcome: 'refused', why: aimed.why })
      o.record.trail.step(browseLogStep(action, page, o.task.host), parsed.reason, action.do)
      o.record.trail.refused(aimed.why)
      continue
    }
    // The answer, and a wait for a write, may have taken what was left.
    if (o.going.timeLeft() <= 0) return outOfTime()
    const logStep = browseLogStep(action, page, o.task.host, aimed)
    o.record.log.push(logStep)
    o.record.trail.step(logStep, parsed.reason, action.do)
    // A write names the last action that could have made it: set before a press, typing, choice or back is done (a write
    // held during a wait, a read or a refused action names the press before it).
    if (mayWrite) {
      o.writes.acting(history.length + 1)
      lastPress = { since: o.writes.heldCount(), at: performance.now() }
    }
    // After a `fill` with a lost write, the same value put again into a field that holds it and no write after it: a page that
    // compares did not hear it, and one saved by a button would not write either. A field is never emptied to be heard
    // (the page could save the empty value and nothing after it); what is known is told.
    const lost = o.writes.fillLost()
    const again = lost !== null && reopen !== 'opened' && (action.do === 'type' || action.do === 'select') && 'ref' in action && await holds(action as BrowserFillField)
    const done = await o.win.act(action, o.going.signal, { reopen: reopen === 'asked' })
    if (lost !== null && action.do === 'go' && done.outcome === 'ok') reopen = 'opened'
    // Back shows a page the browser may have kept, with what was typed there: not known to come from the site.
    if (action.do === 'back') reopen = null
    acted = mayWrite
    const entry = browseHistoryEntry(action, done)
    if (action.do === 'scroll' && (done.scrolled?.result === 'moved' || done.scrolled?.result === 'moved-to-end')) {
      const way = 'text' in action ? `at ${action.text}` : action.to
      moved = way === scrolls.at(-1) || !scrolls.includes(way)
      scrolls.push(way)
    }
    if (entry.outcome === 'refused' && entry.why) o.record.trail.refused(entry.why)
    if (again && done.outcome === 'ok' && !(await writeFirst()) && lastPress !== null && o.writes.heldCount() === lastPress.since) {
      Object.assign(entry, { outcome: 'stopped', saved: lost === 'kept-back' ? 'unknown-reopen' : 'unknown' })
      if (lost === 'kept-back') reopen = 'asked'
      o.record.trail.saveUnknown()
    }
    const file = await o.files?.after()
    if (file) { entry.file = file; fileSourced(entry, o.files?.from()) }
    history.push(entry)
  }
  return { kind: 'end', reason: 'rounds', end: stopped('rounds') }
}
