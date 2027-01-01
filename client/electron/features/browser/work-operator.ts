// One run of the operator in the site's window (work.ts asks for it: the preview, then the work): the server's browse run and
// its lock, the window entered and given back, the run's deadline and lease, the page's writes waited for between two looks,
// its log told at the end. It knows the site's page and the writer; never the member's card (work-cards.ts) nor what became
// of the writes (browser-work-outcome.ts).
import { browserPageAsksSignIn, type BrowserBrowseStop, type BrowserBrowseSurface, type BrowserPageSnapshot } from '../../../shared/browser-browse'
import { BROWSER_WORK_LIMITS as L, BROWSER_WORK_WORDS as W, parseWorkAnswer, readHeldWrite, type PlanTimes, workMaterial, workPersonButtons, workRefusedWords, type HeldWritePage, type WorkApprovedPlan, type WorkFrame, type WorkPerson } from '../../../shared/browser-frame-writes'
import type { WorkStopReason } from '../../../shared/browser-work-outcome'
import { BROWSER_RUN_ID_RE, BROWSER_RUN_LIMITS, type BrowserRunEndReason, type BrowserRunLogStep, type BrowserRunOutcome, type BrowserRunWriteStep } from '../../../../shared/core/browser-run-log'
import { browserRunBudget, browserRunStalled } from '../../../../shared/core/browser-run-budget'
import type { OperatorTrailRecorder } from '../../../shared/browser-operator-trail'
import { readPageValues, type SentPages } from './page-values'
import type { AfterSendLook, FrameWriter } from './frame-writes'
import type { BrowserLinesAnswer, BrowserRunsApi } from './lines-api'
import { sendEnd, type PendingEnds } from './pending-ends'
import { NO_PAGE_WRITES, operatePage, type PageAttach, type PageOperationEnd, type PageTask } from './page-operation'
import type { PreviewOperator, PreviewOperatorCli } from './preview'
import type { Pointed } from '../../../shared/browser-point'
import { safeLog, type SafeLog, logId, logCode } from '../../app-log'
import { ASK_SEND_TOLD, askSendMaterial, createStoppedSends, stoppedSendsMaterial } from '../../../shared/browser-work-tried'
import { runLogFor } from './run-log'

export interface OperatorDeps {
  stopped(companyId: string): boolean
  api: BrowserRunsApi
  parentEnv(): Readonly<Record<string, string | undefined>>
  now?: () => number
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
  /** This PC's log (how each operator run ended); absent: the console. */
  log?: Pick<SafeLog, 'info'>
}

const IDLE_MAX_MS = 45_000

/** The work's files by number (`attachOperatorLabel`: never a name), and how one goes into a file field. */
export type WorkAttach = PageAttach & { labels: readonly string[] }

/** What one run is given: which part of the task it is, what the operator is told, and what the work hands over beside it. */
export interface OperatorRun {
  /** A run under test: the window gets no way to send (`BrowserWorkHooks.trial`). */
  trial?: boolean
  phase: 'preview' | 'work'
  userId: string
  companyId: string
  host: string
  win: BrowserBrowseSurface
  operator: PreviewOperator
  cli: PreviewOperatorCli
  task: string
  person: WorkPerson
  skill: boolean
  plan: WorkApprovedPlan | null
  items: readonly string[]
  steps: string | null
  adhoc: boolean
  /** Something goes on by how this work ends: its plan has to say how many writes it means. */
  counted?: boolean
  /** The work of such a run that no card said the number for: filled with the operator's own count, said with its first answer. */
  sends?: { said: PlanTimes[] | null }
  frames: WorkFrame[] | null | (() => WorkFrame[])
  frameRunId: string | null
  /** Told when the app stops operating this run (its deadline), once it started. */
  onDeadline?: (at: number) => void
  /** Awaited once the window is entered, before the operator's first look (the work reads the account marker here). */
  onEntered?: () => Promise<void>
  /** Asks the person while the page stays open, no later than `until`; true: they replied. Absent: a question ends the run. */
  askPerson?: (question: { question: string; options: readonly string[] }, until: number) => Promise<boolean>
  cut: AbortController
  current: () => boolean
  whyNot: () => WorkStopReason
  conversation: { conversationId?: string }
  neverReadFits: (pathAndQuery: string) => boolean
  /** The Skill's account marker, asked of the window while a write is held; null: none. */
  accountMarker: string | null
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
  actions?: { n: number; fill: boolean }
  trail: OperatorTrailRecorder
  /** Set to whether the server took the run's finish (its log and the lock released), awaited before returning. */
  finished?: { ok: boolean }
  /** The work only: filled with the headings' values off the page it ended on, once it wrote and was done; absent: none read. */
  pageValues?: Map<number, Pointed>
  /** Beside `pageValues`: the pages this work's operator looked at. */
  sentPages?: SentPages | null
  /** Set to the operator run's id once the server gave it (a stopped preview's card is named by it). */
  ran?: { runId: string | null }
}

/** What is left of the run for the work after a reply: a question is up no later than this before its end. */
const AFTER_REPLY_MS = 60_000

/** A refusal of the operator run's continue → why the card and the AI say it stopped. */
const continueStop = (a: Exclude<BrowserLinesAnswer, { kind: 'ok' }>): WorkStopReason =>
  a.kind === 'no-answer' ? 'network' : a.code === 'BROWSER_AI_STOPPED' ? 'ai-stopped' : a.code === 'BROWSER_RUN_ENDED' ? 'timeout' : 'server-refused'

/** What the page after a send shows (`FrameWriter.look`): the site's sign-in page, a company account's screen too, is no success. */
const afterSendLook = async (win: BrowserBrowseSurface, from: HeldWritePage | undefined, shown: () => Promise<BrowserPageSnapshot | null>): Promise<AfterSendLook> => {
  // The page that made the send, when the operator is shown another window; one that is gone left the site going on in the one shown.
  const page = await (from?.behind() ? from.snapshot() : shown())
  return win.signingIn?.() || (page && browserPageAsksSignIn(page)) ? 'sign-in' : page ? 'page' : 'unread'
}
/** The same, telling the reader of the values asked for (page-values.ts) that the page which made the send is looked at. */
export const lookAfterSend = async (win: BrowserBrowseSurface, from: HeldWritePage | undefined, shown: () => Promise<BrowserPageSnapshot | null>, sentPages: SentPages | null | undefined): Promise<AfterSendLook> => {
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

export function createOperatorRuns(deps: OperatorDeps) {
  const now = deps.now ?? Date.now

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
   * kept as unknown (the card, the AI's words, the run log) and the run halted and closed — never counted as done or left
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
   * (`heldCount`: Codex review). Past the limit: a write still on its way is given up (unknown, the run halted: false);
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
    // Past the limit or cut by a stop with a write still on its way: given up as at the end (unknown, the run halted).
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

  /** One browse run of the task (the server's run and lock, the window in `ai` mode), its log and lock always told. */
  return async function runOperator(o: OperatorRun): Promise<
    | PageOperationEnd
    | { kind: 'refused'; words: string; why: WorkStopReason }
  > {
    const started = await deps.api.runStart(o.companyId, { host: o.host, ...o.conversation, ...(o.frameRunId ? { frameRunId: o.frameRunId } : {}), write: true })
    if (started.kind !== 'ok') return { kind: 'refused', words: workRefusedWords(started, now()), why: started.kind === 'no-answer' ? 'network' : 'server-refused' }
    const browseRunId = (started.value as { runId?: unknown } | null)?.runId
    if (typeof browseRunId !== 'string' || !BROWSER_RUN_ID_RE.test(browseRunId)) return { kind: 'refused', words: W.failed, why: 'server-refused' }
    if (o.ran) o.ran.runId = browseRunId
    // The run's budget is the server's choice (a Skill's approved work gets more room); an older server's answer: standard.
    // It operates no longer than the budget allows and the server said (never past the frames run's end).
    const answered = started.value as { budget?: unknown; operateMs?: unknown } | null
    const budget = browserRunBudget(answered?.budget)
    const told = typeof answered?.operateMs === 'number' && Number.isFinite(answered.operateMs) ? Math.max(0, answered.operateMs) : budget.operateMs
    const startedAt = now()
    const deadline = startedAt + Math.min(budget.operateMs, told)
    o.onDeadline?.(deadline)
    const log = o.log ?? []
    const writer = o.writer
    // While the person answers a card (a press, 「書いてよい」) the operator takes no step, so nothing renews the run's lease:
    // kept here (`{ wait: true }`, no step) so a card shown for its ten minutes is still pressable then (whole-picture check 4,
    // item 4). An older server takes a step for it; a refusal changes nothing here (the run's next step or permit says so).
    const leaseMs = typeof (answered as { leaseMs?: unknown } | null)?.leaseMs === 'number' && Number.isFinite((answered as { leaseMs: number }).leaseMs) && (answered as { leaseMs: number }).leaseMs > 0
      ? (answered as { leaseMs: number }).leaseMs : BROWSER_RUN_LIMITS.leaseMs
    let keeping = false
    /** The person is asked by the operator itself (`askPerson`): no step is taken meanwhile either. */
    let waiting = false
    const keepLease = writer || o.askPerson ? setInterval(() => {
      if (keeping || !(waiting || (writer && writer.asking() > 0))) return
      keeping = true
      void deps.api.runContinue(o.companyId, browseRunId, { wait: true }).catch(() => {}).finally(() => { keeping = false })
    }, Math.max(1, Math.floor(leaseMs / 3))) : null
    let outcome: BrowserRunOutcome = 'failed'
    let reason: BrowserRunEndReason | undefined
    let entered = false
    /** The preview: what the page tried to send, all of it failed; the action it came after; a send that may have left unseen. */
    const stoppedSends = createStoppedSends()
    let acting = 0
    let mayHaveLeft = false
    try {
      if (!o.current()) { outcome = 'stopped'; reason = 'context-changed'; return { kind: 'end', reason, end: { kind: 'stopped', why: o.whyNot() } } }
      entered = true
      // The preview holds every write and fails it (read only); the work hands each to the writer. A never-read address is refused in both.
      const hooks = {
        holdWrite: writer ? (held: Parameters<FrameWriter['hold']>[0]) => writer.hold(held)
          : async (held: Parameters<FrameWriter['hold']>[0]) => {
            stoppedSends.add(readHeldWrite({ method: held.method, url: held.url, host: o.host, contentType: held.contentType, body: held.body }), held, acting)
            o.trail.sendStopped()
            return { kind: 'fail' as const }
          },
        neverRead: o.neverReadFits,
        ...(o.accountMarker !== null ? { accountMarker: o.accountMarker } : {}),
        // The window's DevTools connection went while a write was held: nothing more is sent. Unknown only when a page's
        // original may have gone out on its own (not parked yet); otherwise a held write not sent is not sent, one on its
        // way keeps its own result (agent-browser.md "Writes within frames, in the app").
        detached: (originalMayHaveGone: boolean) => { if (!writer) mayHaveLeft ||= originalMayHaveGone; else if (originalMayHaveGone) writer.abandon('detached'); else writer.close() },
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
      const prompt = o.phase === 'preview' ? 'work-preview' : 'work'
      const mayGoOn = async (...wait: [{ wait: true }] | []) => {
        const a = await deps.api.runContinue(o.companyId, browseRunId, ...wait)
        return a.kind === 'ok' ? null : { reason: a.kind === 'no-answer' ? 'no-answer' as const : 'refused' as const, why: continueStop(a) }
      }
      const got = await operatePage({
        win: o.win,
        operator: {
          prompt,
          ask: turn => o.operator.step({ cli: o.cli, model: o.operator.model, parentEnv, prompt, ...turn }),
        },
        task: {
          host: o.host, items: o.items.length, values: o.person.values,
          material: turn => workMaterial({
            phase: o.phase, request: o.task, person: o.person, skill: o.skill, items: o.items, steps: o.steps, plan: o.plan,
            frames: typeof o.frames === 'function' ? o.frames() : o.frames, writes: writer?.seen() ?? [], owesSends: o.sends?.said === null, files: o.attach?.labels ?? o.files,
            personSends: o.holdsForPerson && writer ? personSendsNow(writer) : [], stoppedSends: stoppedSendsMaterial(stoppedSends.list()), askSend: askSendMaterial(writer?.askable() ?? []), ...turn,
          }),
          read: (text, page) => parseWorkAnswer(text, { snapshot: page, items: o.items.length, phase: o.phase, adhoc: o.adhoc, frames: typeof o.frames === 'function' ? o.frames() : o.frames, ...(o.counted ? { counted: true } : {}), domain: o.host, files: o.attach?.labels.length ?? 0, ...(o.sends ? { sends: o.sends.said ? 'said' as const : 'owed' as const } : {}), hands: o.operator.hands }),
          // The first count stands: less said later would pass a part for the whole. It is fixed only of a whole answer.
          sendCount: said => { if (o.sends) o.sends.said ??= said },
          ...(o.typesLabel ? { typesLabel: o.typesLabel } : {}), ...(o.attach ? { attach: o.attach } : {}),
        },
        writes: writer ? {
          settle: afterAction => settleWrites(writer, o.win, afterAction, o.cut.signal),
          halted: () => writer.halted(), sending: () => writer.sending() + (writer.unlooked() ? 1 : 0), heldCount: () => writer.heldCount(),
          cameLate: (since, at) => writeCameLate(writer, since, at, o.cut.signal),
          look: () => {
            const told = writer.look()
            return async page => {
              let afterSend = false
              await told(from => { afterSend = true; return lookAfterSend(o.win, from, async () => page, o.sentPages) })
              if (!afterSend && await afterSendLook(o.win, undefined, async () => page) === 'page') await o.sentPages?.looked(false)
            }
          },
          acting: (n, fill) => { if (o.actions) { o.actions.n = n; o.actions.fill = fill === true } },
          fillLost: () => writer.fillLost(), askSend: async n => { const ready = await writer.askSend(n); return { ready, told: ASK_SEND_TOLD[ready ? 'ready' : 'no'] } },
        } : { ...NO_PAGE_WRITES, acting: n => { acting = n }, halted: () => (mayHaveLeft ? 'in-doubt' : null) },
        going: {
          current: o.current, whyNot: o.whyNot, steps: budget.steps, stalled: (step, staleLooks) => browserRunStalled(budget, { step, staleLooks, ranMs: now() - startedAt }), timeLeft: () => deadline - now(), signal: o.cut.signal, ...(deps.againMs ? { againMs: deps.againMs } : {}),
          nextStep: () => mayGoOn(), nextField: () => mayGoOn({ wait: true }),
        },
        ...(o.askPerson ? { askPerson: async (q: { question: string; options: readonly string[] }) => {
          waiting = true
          try { return await o.askPerson!(q, deadline - AFTER_REPLY_MS) } finally { waiting = false }
        } } : {}),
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
      return stoppedSends.list().length > 0 ? { ...got, sendsStopped: true as const } : got
    } finally {
      if (keepLease) clearInterval(keepLease)
      // Nothing more is held; a write on its way finishes (its result recorded) before the window is given back — unless
      // the run already gave its writes up (a wait during the work ran out: they are kept unknown, never waited for twice).
      if (writer) {
        writer.close()
        if (!writer.gaveUp()) await idleOrGiveUp(writer)
        const lost = writer.fillLost()
        if (lost) o.trail.fillLost(lost)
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
      const finish = (w: BrowserRunWriteStep[]) => deps.api.runFinish(o.companyId, browseRunId, { outcome, ...(reason ? { reason } : {}), ...runLogFor(started.value, log, w) })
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
      ;(deps.log ?? safeLog).info('[browser] operator run ended', { run: logId(browseRunId), phase: logCode(o.phase), outcome: logCode(outcome), reason: logCode(reason) })
      const finished = await sendEnd(deps.pendingEnds, { runId: browseRunId, userId: o.userId, companyId: o.companyId, until: now() + BROWSER_RUN_LIMITS.leaseMs }, finishAll)
      if (o.finished) o.finished.ok = finished.kind === 'ok'
    }
  }
}
