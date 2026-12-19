// とまり hands a bigger request to an ordinary consultation (とまり design 2026-11-30 §3-4, §5-4, §6-3, N6, piece T7;
// rules client/shared/tomari-handoff.ts). The consultation starts behind the shown one the way 「AI の番」 does: main asks
// the main window (features/chat/hidden-starts.ts, which knows no とまり), the tab claims with its conversation id, and
// only a claim answered here sends the first message — the app's words (`appSent`), never the member's.
//
// - **Written before it starts.** A request is written to とまり's file as 「待っています」 (`queued`) before anything is
//   asked of the window, and as `working` with the tab's conversation before the claim answers: no record, no start.
//   The same request id again gives the same one (a second press, a turn run again): one consultation per request.
// - **At most four at once, never two in one folder** (`tomariHandoffStarts`); the rest wait, a day at most
//   (「始めませんでした」), and the answer says why one waits. The words to send stay in memory only: after a restart a
//   waiting one did not start (T1).
// - **One consultation per 件, decided here** (orchestrator design 2026-12-04 §4 I4): `handOff` looks at the hand-offs
//   it follows and at the consultations' list (the caller's snapshot) and writes and enqueues in the same synchronous
//   step, so two calls about one 件 at the same time never both start (the tool no longer decides it across an await).
// - **Giving up stops the work** (§5): a start whose AI never worked within 2 minutes is 「止まりました」, its running turn
//   is stopped (`stopWork`, the stop the chat's own uses), and it keeps its slot for another 2 minutes — a late start
//   (the PC woke up) is stopped (once: a turn after that is the member's own) and never makes more than `running` work
//   at once.
// - **For whom it started.** Every write goes through the handle taken when the request came (`forSignedIn`); once the
//   sign-in changed it refuses and this run stops following that request. A request left 'working' or 'queued' by a run
//   or sign-in that is gone is read again as T1's restart rule says (`tomariAfterRestart`): it never goes on by itself.
// - **Today's status, translated once** (`tomariHandoffAfter`); a closed tab or window is 「止まりました」 and nothing here
//   starts it again. A finish, the member's turn or a stop puts one line of the app's into とまり's conversation
//   (fixed words, ids only; T4/T10: such a line never starts とまり's AI).
// - **One turn's hand-offs are one group** (orchestrator design 2026-12-04 stage 1): the request keeps the member's message
//   of that turn (`messageId`). Once no turn of とまり runs (`busy`: a turn may still add to its group) and every hand-off of
//   a group of two or more settled, the group's 「全部終わった」 line goes in — once: its id has no time, and it is decided
//   again from the file whenever a hand-off settles, a turn of とまり ends (`turnEnded`) or 「頼んだこと」 is read (the app
//   may have stopped between the last write and the line).
// - **A group's finishing** (orchestrator design 2026-12-04 stage 2a, I13–I16c): 「終わったら比較表に仕上げて」, taken by
//   the tool (`takeFinish`, the member's own words checked there) and decided here only once the group closed (no turn
//   of とまり runs), from its members' statuses (`tomariFinishReady`): every one finished → it is handed on as the request
//   `fin-<group>` without a press — also after a restart or a day later (owner 2026-12-04 夜; its line says so) —, only
//   when its words had no condition, negation or quotes (`ask`), only on an agent that can be held to its folder
//   (`enforceable`), and only when each material is still there; such a finishing is `enforced` (its consultation writes
//   only in its folder and has no shell) until the member speaks in it (`memberSpoke`). Anything else waits for the member's
//   press (`pressFinish`: ［仕上げる］／［ある分で仕上げる］, bound to the finished members the screen showed). Its first
//   message is the app's template (`tomariFinishMessage`); a material that read a private folder passes that mark on
//   (`readPrivate`, I16c). One per group (I14): the group's status is written with the status it replaces.
import { randomUUID } from 'crypto'
import {
  TOMARI_FINISH_WAIT_MS, TOMARI_HANDOFF_LIMITS, TOMARI_HANDOFF_LINE_WORDS, tomariFinishLineId, tomariFinishLineWords, tomariFinishMessage, tomariFinishReady,
  tomariFinishGroupOf, tomariFinishRequestId, tomariGroupDoneWords, tomariGroupsDue, tomariHandoffAfter, tomariHandoffLine, tomariFinishAsks, tomariFinishIdsFit,
  tomariHandoffLineId, tomariHandoffStarts, type ConsultationStateNow, type TomariFinishLineKind, type TomariFinishLineWhy, type TomariFinishMaterial, type TomariHandoffLive,
  type TomariHandoffWait,
} from '../../../shared/tomari-handoff'
import { tomariAfterRestart, type TomariHandoffFacts } from '../../../shared/tomari-requests'
import {
  tomariFinishOpen, TOMARI_LIMITS, type TomariFinish, type TomariFinishStatus, type TomariGroupEntry, type TomariHandoffEntry, type TomariMessage,
  type TomariRequestEntry,
} from '../../../shared/tomari-file'
import { closeStopsTheAI } from '../../../shared/chat-windows'
import { tomariHandedSession } from '../../../shared/tomari-asked'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import type { HiddenStartOwner, HiddenStarts } from '../chat/hidden-starts'
import { consultationsOfMatter } from './consultations-tool'
import type { TomariMemberStore, TomariStore } from './store'
import { safeLog, logErrorKind, type SafeLog } from '../../app-log'

export interface TomariHandoffsDeps {
  store: Pick<TomariStore, 'read'>
  starts: Pick<HiddenStarts, 'start' | 'cancel' | 'forget'>
  /** とまり's screen should read its conversation again (a line was added). */
  changed?: (companyId: string) => void
  now?: () => number
  newId?: () => string
  log?: Pick<SafeLog, 'warn'>
  /** A handed consultation finished (T12's memo is made again then: design §4-4). */
  finished?: (handle: TomariMemberStore) => void
  /** Runs `tick` every `ms` while anything is followed (a timer); returns its stop. Absent = the owner calls `tick`. */
  every?: (ms: number, fn: () => void) => () => void
  /**
   * Stops the running turn of a consultation (the chat's stop, `chat-turns` `abort`): a start given up on whose AI
   * begins late. Returns how many turns it stopped. Absent: nothing is stopped (the slot is still held while given up on).
   */
  stopWork?: (companyId: string, conversationId: string) => number
  /**
   * A turn of this person's とまり is being prepared or runs (the chat's turns): its group may still grow, so no
   * 「全部終わった」 line yet. Absent: none runs. A throw counts as running (the line waits for the next look).
   */
  busy?: (handle: TomariMemberStore) => boolean
  /**
   * A handed consultation's title and last answer on this PC, read now (the finishing's materials, I16); null: gone.
   * Absent: no finishing starts without a press (nothing to make it from).
   */
  material?: (companyId: string, sessionId: string) => TomariFinishMaterial | null
  /**
   * とまり's words are about to go into this consultation (its first message): kept with it, so the private-read mark of
   * とまり comes along even after とまり's own record is cleared (「全部忘れる」; private-marks-store.ts). A throw: not
   * started (nothing written). Absent: not kept (tests).
   */
  handedTo?: (companyId: string, conversationId: string) => void
  /** A consultation read a private folder in this run (private-read-guard's mark; I16c). A throw counts as read. */
  readPrivate?: (companyId: string, conversationId: string) => boolean
  /**
   * The member's agent can be held to a folder without a shell (`dropsOwnTools`): only then does a finishing start
   * without a press (D-N5). Absent or a throw: it cannot.
   */
  enforceable?: () => boolean
}

/** Why a press on a finishing did nothing (fixed words in the screen). */
export type TomariFinishPress = { ok: true } | { ok: false; reason: 'not-offered' | 'changed' | 'nothing' | 'refused' }

/** What the tool hands the queue for a finishing (I13): the member's own message and the part of it checked as theirs. */
export interface TomariFinishAsk {
  text: string
  words: string
  folder: string | null
}

export type TomariFinishTaken = 'taken' | 'takenAsk' | 'same' | 'other' | 'closed' | 'refused'

/** How often the queue's clock looks (claims not taken, starts that never worked, a day's wait). */
export const TOMARI_HANDOFF_TICK_MS = 30_000

export interface TomariHandOff {
  /** The request's id: the same id again is the same request (one consultation). */
  requestId: string
  title: string
  /** The first message of the consultation (the app's words, sent once it starts). */
  message: string
  /** The folder the work writes in (`tomariHandoffFolder`), null when it writes no files. */
  folder: string | null
  /** The record (件) the work is about, read by the member now: the consultation's main topic (memo 62). */
  topicRecordId?: string
  /** The member's message of the turn that hands it (one turn's hand-offs are one group); absent: none known. */
  groupId?: string
}

/**
 * The 件 a hand-off is about, as the caller read it just before (I4): the record's origin lineage (the record first)
 * and the consultations' list on this PC, taken in the same synchronous step as the call.
 */
export interface TomariHandOffMatter {
  recordId: string
  lineage: readonly string[]
  /** A read of the lineage failed: finding nothing is then 「分からない」, not 「ない」. */
  failed: boolean
  consultations: readonly ChatSessionSummary[]
}

/**
 * - `accepted`: written and in the queue (`waiting`: not started yet, `wait` why).
 * - `alreadyHanded`: a hand-off about the same 件 is followed by this run (its request id); nothing new.
 * - `existing`: the 件 has its consultation(s) on this PC; nothing new.
 * - `unknown`: whether the 件 has one could not be told; nothing started.
 * - `refused`: not written (another sign-in, a disk error).
 */
export type TomariHandOffResult =
  | { ok: true; outcome: 'accepted'; waiting: boolean; wait: TomariHandoffWait | null }
  | { ok: false; outcome: 'alreadyHanded'; requestId: string }
  | { ok: false; outcome: 'existing'; consultations: ChatSessionSummary[] }
  | { ok: false; outcome: 'unknown' }
  | { ok: false; outcome: 'refused'; error: string }

interface Job {
  requestId: string
  handle: TomariMemberStore
  title: string
  /** Until the claim: the words to send (memory only). */
  message: string | null
  folder: string | null
  topicRecordId?: string
  queuedAt: number
  /**
   * `givenUp`: its AI never worked within `startMs` — recorded 「止まりました」, its work stopped, and it holds its slot
   * for another `startMs` (a late start is stopped again) before it is no longer followed.
   */
  phase: 'waiting' | 'offered' | 'open' | 'givenUp'
  /** Why it waits (when `waiting`), as the queue last decided. */
  wait: TomariHandoffWait | null
  givenUpAt: number
  /**
   * The late turn of a start given up on was stopped (once only): a turn after it is the member's own (they may go on
   * in the consultation, as its line says) and is never stopped by the queue.
   */
  lateStopped: boolean
  /** The tab's conversation, once claimed. */
  conversationId: string | null
  startId: string | null
  offeredAt: number
  openedAt: number
  live: TomariHandoffLive | null
  lastWriteAt: number
}

const NOT_WRITTEN = 'とまりの記録に書けませんでした。'
/** ⑤ 「動きがありません」: how often a consultation that keeps moving writes its last move. */
const MOVE_WRITE_MS = 60_000

const personOf = (handle: TomariMemberStore) => `${handle.userId}\u0000${handle.companyId}`

export function createTomariHandoffs(deps: TomariHandoffsDeps) {
  const now = deps.now ?? (() => Date.now())
  const newId = deps.newId ?? randomUUID
  const log = deps.log ?? safeLog
  /** This run's requests being followed, by person × company × request. */
  const jobs = new Map<string, Job>()
  const keyOf = (handle: TomariMemberStore, requestId: string) => `${personOf(handle)}\u0000${requestId}`
  let stopClock: (() => void) | null = null
  /** The clock runs only while something is followed. */
  function clock(): void {
    if (jobs.size > 0 && !stopClock && deps.every) stopClock = deps.every(TOMARI_HANDOFF_TICK_MS, () => tick())
    else if (jobs.size === 0 && stopClock) { stopClock(); stopClock = null }
  }

  const entryOf = (handle: TomariMemberStore, requestId: string): TomariRequestEntry | null =>
    handle.read()?.state.requests.find(r => r.id === requestId) ?? null

  /** The request again with another handoff (its other facts as the file has them); false: not written. */
  function writeHandoff(handle: TomariMemberStore, entry: TomariRequestEntry, handoff: TomariHandoffEntry): boolean {
    return handle.putRequest({
      id: entry.id, askedAt: entry.askedAt, messageId: entry.messageId, handoff,
      records: entry.recordIds.map((id, i) => ({ id, status: entry.recordStates[i] })), unpressedCards: entry.unpressedCards,
    })
  }

  function stopFollowing(job: Job): void {
    jobs.delete(keyOf(job.handle, job.requestId))
    if (job.startId && job.phase === 'offered') deps.starts.cancel(job.startId)
    clock()
  }

  /** The app's line in とまり's conversation (T10 draws `appLine` as 「アプリより」; it never starts とまり's AI). */
  function addLine(handle: TomariMemberStore, requestId: string, kind: keyof typeof TOMARI_HANDOFF_LINE_WORDS): void {
    const at = now()
    const line: TomariMessage = {
      id: tomariHandoffLineId(requestId, kind, at), role: 'assistant', content: TOMARI_HANDOFF_LINE_WORDS[kind],
      timestamp: new Date(at).toISOString(), appLine: true,
    }
    if (handle.appendMessage(line)) deps.changed?.(handle.companyId)
  }

  /**
   * The 「全部終わった」 lines due now (`tomariGroupsDue`), only while no turn of とまり runs: each with its fixed id, so a
   * second look puts in nothing (the store refuses an id it has).
   */
  function groupsDue(handle: TomariMemberStore): number {
    let running = true
    try { running = deps.busy?.(handle) ?? false } catch { running = true }
    if (running) return 0
    const view = handle.read()
    if (!view || view.readOnly) return 0
    let added = 0
    for (const done of tomariGroupsDue(view.state.requests, new Set(view.messages.map(m => m.id)))) {
      const at = now()
      const line: TomariMessage = { id: done.lineId, role: 'assistant', content: tomariGroupDoneWords(done), timestamp: new Date(at).toISOString(), appLine: true }
      if (handle.appendMessage(line)) added++
    }
    if (added) deps.changed?.(handle.companyId)
    // A closed group's finishing (stage 2a): decided now too, after its 「全部終わった」 line.
    finishesDue(handle)
    return added
  }

  const readsPrivate = (companyId: string, sessionId: string | null): boolean => {
    if (!sessionId || !deps.readPrivate) return false
    try { return deps.readPrivate(companyId, sessionId) } catch { return true }
  }

  /**
   * A member of a group whose finishing is not decided yet just moved: its private-read mark goes to the group now,
   * while this run still knows it (its tab may close before the finishing is decided; I16c).
   */
  function notePrivate(handle: TomariMemberStore, requestId: string, sessionId: string | null): void {
    if (!readsPrivate(handle.companyId, sessionId)) return
    const view = handle.read()
    const groupId = view?.state.requests.find(r => r.id === requestId)?.messageId
    const group = groupId ? view?.state.groups.find(g => g.id === groupId) : undefined
    if (!group || group.finish.readPrivate || !tomariFinishOpen(group.finish.status)) return
    handle.putGroup({ id: group.id, finish: { ...group.finish, readPrivate: true } }, group.finish.status)
  }

  /**
   * The handoff's facts changed (or only its last move): written through the job's handle, then its line. A request
   * gone from the file (全部忘れる) or a sign-in that changed: this run stops following it.
   */
  function record(job: Job, facts: TomariHandoffFacts, prev: TomariHandoffFacts, sessionId?: string): boolean {
    const entry = entryOf(job.handle, job.requestId)
    if (!entry?.handoff) { stopFollowing(job); return false }
    const at = now()
    const handoff: TomariHandoffEntry = { ...entry.handoff, ...(sessionId ? { sessionId, startedAt: at } : {}), status: facts.status, resultSeen: facts.resultSeen, lastMoveAt: at }
    if (!writeHandoff(job.handle, entry, handoff)) { stopFollowing(job); return false }
    job.lastWriteAt = at
    if (facts.status !== prev.status) notePrivate(job.handle, job.requestId, job.conversationId)
    const line = tomariHandoffLine(prev, facts)
    if (line) addLine(job.handle, job.requestId, line)
    if (line === 'finished') { try { deps.finished?.(job.handle) } catch { /* the memo comes at its next time */ } }
    groupsDue(job.handle)
    return true
  }

  /** The job this run follows for the request, if its sign-in still holds (one whose sign-in went is dropped). */
  function followed(handle: TomariMemberStore, requestId: string): Job | null {
    const job = jobs.get(keyOf(handle, requestId))
    if (!job) return null
    if (job.handle.read() !== null) return job
    stopFollowing(job)
    return null
  }

  /** A request this run is not following but the file has as under way: T1's restart rule (it never goes on by itself). */
  function settleOrphans(handle: TomariMemberStore): void {
    const view = handle.read()
    if (!view || view.readOnly) return
    for (const r of view.state.requests) {
      if (!r.handoff || followed(handle, r.id)) continue
      const status = tomariAfterRestart(r.handoff.status)
      if (status !== r.handoff.status) writeHandoff(handle, r, { ...r.handoff, status })
    }
  }

  function ownerFor(job: Job): HiddenStartOwner {
    return {
      companyId: job.handle.companyId,
      title: job.title,
      ...(job.topicRecordId ? { topicRecordId: job.topicRecordId } : {}),
      claim(conversationId) {
        if (jobs.get(keyOf(job.handle, job.requestId)) !== job || job.phase !== 'offered' || job.message === null) return null
        const working: TomariHandoffFacts = { status: 'working', resultSeen: false }
        // Where the words come from is kept first: not kept, not started.
        if (deps.handedTo) {
          try { deps.handedTo(job.handle.companyId, conversationId) } catch (e) {
            log.warn('[tomari] Hand-off not started: its source could not be kept', { error: logErrorKind(e) })
            return null
          }
        }
        // 「始めた」 is written before the first message goes: no record, no start.
        if (!record(job, working, { status: 'queued', resultSeen: false }, conversationId)) return null
        const message = job.message
        job.message = null
        job.phase = 'open'
        job.conversationId = conversationId
        job.openedAt = now()
        job.live = { facts: working, sawWorking: false, last: null }
        return message
      },
      status(status) { report(job, status) },
      closed() {
        if (jobs.get(keyOf(job.handle, job.requestId)) !== job) return
        if (job.phase === 'offered') { job.phase = 'waiting'; job.startId = null; pump(); return }
        if (job.phase === 'givenUp') { jobs.delete(keyOf(job.handle, job.requestId)); pump(); return }
        report(job, 'closed')
        jobs.delete(keyOf(job.handle, job.requestId))
        pump()
      },
    }
  }

  function report(job: Job, status: ConsultationStateNow | 'closed'): void {
    if (jobs.get(keyOf(job.handle, job.requestId)) !== job) return
    // Given up on: its record stays 「止まりました」; a late start is stopped (and holds its slot meanwhile).
    if (job.phase === 'givenUp') {
      if (status !== 'closed') {
        if (job.live) job.live = { ...job.live, last: status }
        if (!job.lateStopped && (status.state === 'working' || (status.state === 'needs-you' && closeStopsTheAI(status)))) job.lateStopped = stopWorkOf(job)
      }
      pump()
      return
    }
    if (job.phase !== 'open' || !job.live) return
    const before = job.live
    const after = tomariHandoffAfter(before, status)
    job.live = after
    const changed = after.facts.status !== before.facts.status || after.facts.resultSeen !== before.facts.resultSeen
    if (changed || (status !== 'closed' && now() - job.lastWriteAt >= MOVE_WRITE_MS)) record(job, after.facts, before.facts)
    // Also when only the kind changed (an approval answered, 「確認をお願いします」): what holds a slot may differ.
    pump()
  }

  /**
   * A job's turn is under way: offered and not claimed yet, working, or waiting in the middle of its turn for an approval
   * or an answer (that turn goes on as soon as the member answers, without asking the queue again). It holds its slot
   * and its folder. 「確認をお願いします」 comes after the turn ended: it holds neither. One given up on holds both until it
   * is no longer followed (a late start must not make one more at work than the limit).
   */
  function holdsSlot(job: Job): boolean {
    if (job.phase === 'offered' || job.phase === 'givenUp') return true
    if (job.phase !== 'open' || !job.live) return false
    return job.live.facts.status === 'working' || (job.live.facts.status === 'needsYou' && closeStopsTheAI(job.live.last ?? undefined))
  }

  /**
   * A hand-off this run still follows for the person `handle` was taken for, about one of `recordIds` (memo 62): waiting,
   * offered, started or just given up on — before the consultation's history has it, a second hand-off about the same 件
   * must not start another one. Its request id, or null.
   */
  function followingAbout(handle: TomariMemberStore, recordIds: readonly string[]): string | null {
    const ids = new Set(recordIds)
    for (const job of jobs.values()) {
      if (personOf(job.handle) === personOf(handle) && job.handle.companyId === handle.companyId && job.topicRecordId && ids.has(job.topicRecordId)) return job.requestId
    }
    return null
  }

  /** Starts what may start, and ends what waited a day; per person × company. */
  function pump(): void {
    const t = now()
    const byPerson = new Map<string, Job[]>()
    for (const job of [...jobs.values()]) {
      // Its sign-in went: it holds no slot and is not followed any more (the next request reads it again).
      if (job.handle.read() === null) { stopFollowing(job); continue }
      const list = byPerson.get(personOf(job.handle)) ?? []
      list.push(job)
      byPerson.set(personOf(job.handle), list)
    }
    for (const list of byPerson.values()) {
      const working = list.filter(holdsSlot)
      const waiting = list.filter(j => j.phase === 'waiting')
      const { start, expired, waits } = tomariHandoffStarts(waiting.map(j => ({ requestId: j.requestId, folder: j.folder, queuedAt: j.queuedAt })), working, t)
      for (const job of waiting) {
        if (expired.includes(job.requestId)) {
          record(job, { status: 'notStarted', resultSeen: false }, { status: 'queued', resultSeen: false })
          jobs.delete(keyOf(job.handle, job.requestId))
        } else if (start.includes(job.requestId)) {
          const startId = deps.starts.start(ownerFor(job))
          // No main window to ask: it waits for the next turn of the queue.
          if (startId) { job.phase = 'offered'; job.startId = startId; job.offeredAt = t; job.wait = null } else job.wait = 'noWindow'
        } else {
          job.wait = waits[job.requestId] ?? null
        }
      }
    }
    clock()
  }

  /**
   * Hands a request to a new consultation (the public `handOff`, and a group's finishing): written as waiting first;
   * started now when a slot is free. The same request again gives the one it already has.
   */
  function handOffNow(handle: TomariMemberStore, input: TomariHandOff, matter?: TomariHandOffMatter): TomariHandOffResult {
    const view = handle.read()
    if (!view || view.readOnly) return { ok: false, outcome: 'refused', error: NOT_WRITTEN }
    const known = view.state.requests.find(r => r.id === input.requestId)
    if (known) {
      if (!known.handoff) return { ok: false, outcome: 'refused', error: NOT_WRITTEN }
      const waiting = known.handoff.status === 'queued'
      return { ok: true, outcome: 'accepted', waiting, wait: waiting ? followed(handle, input.requestId)?.wait ?? null : null }
    }
    // The 件 (I4), decided here with no await before the write below: one followed hand-off about it, else its
    // consultation in the list; finding none after a failed read is not knowing.
    if (matter) {
      const handed = followingAbout(handle, matter.lineage)
      if (handed) return { ok: false, outcome: 'alreadyHanded', requestId: handed }
      const found = consultationsOfMatter(matter.consultations, matter.recordId, matter.lineage)
      if (found.length > 0) return { ok: false, outcome: 'existing', consultations: found }
      if (matter.failed) return { ok: false, outcome: 'unknown' }
    }
    settleOrphans(handle)
    const t = now()
    const written = handle.putRequest({
      id: input.requestId, askedAt: t, messageId: input.groupId ?? null, records: [], unpressedCards: 0,
      // The consultation does not exist yet: a fresh id until the tab claims with its own.
      handoff: { sessionId: newId(), status: 'queued', resultSeen: false, startedAt: t, lastMoveAt: null },
    })
    if (!written) return { ok: false, outcome: 'refused', error: NOT_WRITTEN }
    const topicRecordId = matter ? matter.recordId : input.topicRecordId
    const job: Job = {
      requestId: input.requestId, handle, title: input.title, message: input.message, folder: input.folder,
      ...(topicRecordId ? { topicRecordId } : {}),
      queuedAt: t, phase: 'waiting', wait: null, givenUpAt: 0, lateStopped: false, conversationId: null, startId: null, offeredAt: 0, openedAt: 0, live: null, lastWriteAt: t,
    }
    jobs.set(keyOf(handle, input.requestId), job)
    pump()
    const waiting = job.phase !== 'offered'
    return { ok: true, outcome: 'accepted', waiting, wait: waiting ? job.wait : null }
  }

  // --- The finishing (stage 2a) -------------------------------------------------------------------------------------

  /** A group's finishing line, once (its id has no time); false when not written. */
  function addFinishLine(handle: TomariMemberStore, groupId: string, kind: TomariFinishLineKind, counts: { count: number; finished: number }, why?: TomariFinishLineWhy): boolean {
    const id = tomariFinishLineId(groupId, kind)
    if (!id || handle.read()?.messages.some(m => m.id === id)) return false
    const at = now()
    return handle.appendMessage({ id, role: 'assistant', content: tomariFinishLineWords(kind, counts, why), timestamp: new Date(at).toISOString(), appLine: true })
  }

  /** The materials of a finishing, read now: each finished member's title and last answer; null when one is gone (I15). */
  function materialsOf(handle: TomariMemberStore, finished: readonly string[], requests: readonly TomariRequestEntry[]): { materials: TomariFinishMaterial[]; sessions: string[] } | null {
    if (!deps.material) return null
    const materials: TomariFinishMaterial[] = []
    const sessions: string[] = []
    for (const id of finished) {
      const h = requests.find(r => r.id === id)?.handoff
      const sessionId = h && h.status === 'finished' ? h.sessionId : null
      let m: TomariFinishMaterial | null = null
      try { m = sessionId ? deps.material(handle.companyId, sessionId) : null } catch { m = null }
      if (!m || !sessionId) return null
      materials.push(m)
      sessions.push(sessionId)
    }
    return { materials, sessions }
  }

  /**
   * Hands the finishing on as `fin-<group>` (I14: the request written before the group says `handed`; the same request
   * id again gives the one it has). `enforced`: started without a press (D-N5).
   */
  function startFinish(handle: TomariMemberStore, group: TomariGroupEntry, finished: readonly string[], requests: readonly TomariRequestEntry[], enforced: boolean, why?: TomariFinishLineWhy): boolean {
    const requestId = tomariFinishRequestId(group.id)
    const read = materialsOf(handle, finished, requests)
    if (!requestId || !read || read.materials.length === 0) return false
    const f = group.finish
    const readPrivate = f.readPrivate || read.sessions.some(id => readsPrivate(handle.companyId, id))
    const message = tomariFinishMessage({
      text: f.text, words: f.words, folder: f.folder, enforced, materials: read.materials, missing: f.members.length - finished.length,
    })
    // Its group's status first carries what the consultation is held to (read by the turn as soon as it starts).
    const handed: TomariGroupEntry = { id: group.id, finish: { ...f, enforced, readPrivate, status: 'handed', changedAt: now() } }
    if (!handle.putGroup(handed, f.status)) return false
    const title = `仕上げ：${[...f.words].slice(0, TOMARI_HANDOFF_LIMITS.titleChars - 4).join('')}`
    const result = handOffNow(handle, { requestId, title, message, folder: f.folder })
    if (!result.ok) {
      // Not written: the group goes back to waiting for the member's press (never 'handed' without its request).
      handle.putGroup({ id: group.id, finish: { ...f, readPrivate, status: enforced ? 'partial' : f.status, changedAt: now() } }, 'handed')
      return false
    }
    if (enforced) addFinishLine(handle, group.id, 'handed', { count: f.members.length, finished: finished.length }, why)
    deps.changed?.(handle.companyId)
    return true
  }

  /** The members of a group that just closed: its hand-offs (never a finishing request), in the order they were asked. */
  const membersOf = (groupId: string, requests: readonly TomariRequestEntry[]) =>
    requests.filter(r => r.messageId === groupId && r.handoff && !r.id.startsWith('fin-')).map(r => r.id).slice(0, TOMARI_LIMITS.finishMembers)

  /**
   * The finishings due a decision now (only once no turn of とまり runs: the group is closed). Each step is written with
   * the status it replaces, so deciding twice (a second look, two callers) does it once.
   */
  function finishesDue(handle: TomariMemberStore): void {
    const view = handle.read()
    if (!view || view.readOnly) return
    const requests = view.state.requests
    for (const group of view.state.groups) {
      let f = group.finish
      // `handed` without its request: the app stopped between the two writes (the start is synchronous, so nothing in
      // this run is ever between them). It never starts by itself again: the member presses.
      const finRequest = tomariFinishRequestId(group.id)
      if (f.status === 'handed' && finRequest && !requests.some(r => r.id === finRequest)) {
        const next: TomariGroupEntry = { id: group.id, finish: { ...f, enforced: false, status: 'resume', changedAt: now() } }
        if (handle.putGroup(next, 'handed') && addFinishLine(handle, group.id, 'resume', { count: f.members.length, finished: tomariFinishReady(f.members, requests).finished.length })) deps.changed?.(handle.companyId)
        continue
      }
      if (!tomariFinishOpen(f.status)) continue
      const putStatus = (status: TomariFinishStatus, extra: Partial<TomariFinish> = {}): boolean => {
        const next: TomariGroupEntry = { id: group.id, finish: { ...f, ...extra, status, changedAt: now() } }
        if (!handle.putGroup(next, f.status)) return false
        f = next.finish
        return true
      }
      // Handed on already (the app stopped between the request and the group's status): only the status follows.
      const requestId = tomariFinishRequestId(group.id)
      if (requestId && requests.some(r => r.id === requestId)) { putStatus('handed'); continue }
      if (f.members.length === 0) {
        const members = membersOf(group.id, requests)
        // Nothing was handed on in that turn: nothing to finish.
        if (members.length === 0) { if (f.status === 'awaiting') putStatus('cancelled'); continue }
        if (!putStatus(f.status, { members })) continue
      }
      const readiness = tomariFinishReady(f.members, requests)
      const counts = { count: f.members.length, finished: readiness.finished.length }
      // Waiting for the member's press: its line, once (also when the app stopped before writing it).
      if (f.status !== 'awaiting') {
        const kind = f.status as Exclude<TomariFinishStatus, 'awaiting' | 'handed' | 'cancelled'>
        if (addFinishLine(handle, group.id, kind, counts)) deps.changed?.(handle.companyId)
        continue
      }
      let enforceable = false
      try { enforceable = deps.enforceable?.() ?? false } catch { enforceable = false }
      let next: Exclude<TomariFinishStatus, 'awaiting' | 'handed' | 'cancelled'> | null = null
      let why: TomariFinishLineWhy | undefined
      if (readiness.kind === 'ready') {
        // Also after the app was closed meanwhile or a day later (owner 2026-12-04 夜): its line says which.
        const late: TomariFinishLineWhy | undefined = f.restartedAt !== undefined ? 'stopped' : now() - f.askedAt >= TOMARI_HANDOFF_LIMITS.waitMs ? 'late' : undefined
        if (!f.ask && enforceable && startFinish(handle, { id: group.id, finish: f }, readiness.finished, requests, true, late)) continue
        next = f.ask || !enforceable ? 'confirm' : 'partial'
        // The agent cannot be held to the folder (registry `dropsOwnTools`: Codex): its line says so, not 「条件」.
        if (!f.ask && !enforceable) why = 'agent'
      } else if (readiness.kind === 'partial') next = 'partial'
      else if (now() - f.askedAt >= TOMARI_FINISH_WAIT_MS) next = 'expired'
      if (next && putStatus(next)) { addFinishLine(handle, group.id, next, counts, why); deps.changed?.(handle.companyId) }
    }
  }

  return {
    /**
     * The tool's 「仕上げて」 for the turn's group (I13): the member's message and the part checked as their own words
     * (the tool checks; the queue writes). Once per group: the same again is `same`, another one `other`, one decided
     * already `closed`.
     */
    takeFinish(handle: TomariMemberStore, groupId: string, ask: TomariFinishAsk): TomariFinishTaken {
      const view = handle.read()
      if (!view || view.readOnly || !tomariFinishIdsFit(groupId)) return 'refused'
      const held = view.state.groups.find(g => g.id === groupId)
      if (held) {
        if (held.finish.members.length > 0 || held.finish.status !== 'awaiting') return 'closed'
        return held.finish.words === ask.words && held.finish.folder === ask.folder ? 'same' : 'other'
      }
      const text = ask.text.normalize('NFC').replace(/\s+/gu, ' ').trim()
      const words = ask.words.normalize('NFC').replace(/\s+/gu, ' ').trim()
      const textAt = text.indexOf(words)
      if (textAt < 0) return 'refused'
      const asks = tomariFinishAsks(text, words, ask.folder)
      const t = now()
      const group: TomariGroupEntry = {
        id: groupId,
        finish: { text, textAt, words, folder: ask.folder, ask: asks, askedAt: t, members: [], enforced: false, readPrivate: false, status: 'awaiting', changedAt: t },
      }
      if (!handle.putGroup(group, null)) return 'refused'
      return asks ? 'takenAsk' : 'taken'
    },

    /**
     * The member sent their own words in `sessionId` (a turn with their redeemed marks: never a relayed, app-sent or
     * step message — the chat server asks only then). When it is a finishing held to its folder (D-N5), it lets go from
     * that turn on: an ordinary handed consultation, the moment kept (`releasedAt`; owner 2026-12-04 夜). Its carried
     * private-read mark stays (I16c). True when it let go now.
     */
    memberSpoke(handle: TomariMemberStore, sessionId: string): boolean {
      const view = handle.read()
      if (!view || view.readOnly) return false
      const request = view.state.requests.find(r => r.handoff?.sessionId === sessionId && tomariFinishGroupOf(r.id) !== null)
      const group = request ? view.state.groups.find(g => tomariFinishRequestId(g.id) === request.id) : undefined
      if (!group || !group.finish.enforced || group.finish.status !== 'handed') return false
      const released = handle.putGroup({ id: group.id, finish: { ...group.finish, enforced: false, releasedAt: now(), changedAt: now() } }, 'handed')
      if (released) deps.changed?.(handle.companyId)
      return released
    },

    /**
     * The member's press on a finishing's line (I13, D-N2): ［仕上げる］／［ある分で仕上げる］ starts it with the finished
     * members `seen` on screen — refused when they changed since — as an ordinary handed consultation (a press: not
     * held to its folder); ［やめる］ cancels it (also while it still waits for its group). Only a finishing not decided yet.
     */
    pressFinish(handle: TomariMemberStore, groupId: string, action: 'start' | 'cancel', seen: readonly string[]): TomariFinishPress {
      const view = handle.read()
      if (!view || view.readOnly) return { ok: false, reason: 'refused' }
      const group = view.state.groups.find(g => g.id === groupId)
      const f = group?.finish
      const pressable: TomariFinishStatus[] = action === 'cancel' ? ['awaiting', 'confirm', 'partial', 'resume', 'expired'] : ['confirm', 'partial', 'resume', 'expired']
      if (!group || !f || !pressable.includes(f.status)) return { ok: false, reason: 'not-offered' }
      if (action === 'cancel') {
        return handle.putGroup({ id: groupId, finish: { ...f, status: 'cancelled', changedAt: now() } }, f.status) ? { ok: true } : { ok: false, reason: 'refused' }
      }
      const members = f.members.length > 0 ? f.members : membersOf(groupId, view.state.requests)
      const readiness = tomariFinishReady(members, view.state.requests)
      const finished = readiness.finished
      if (finished.length === 0) return { ok: false, reason: 'nothing' }
      if (finished.length !== seen.length || finished.some(id => !seen.includes(id))) return { ok: false, reason: 'changed' }
      const ok = startFinish(handle, { id: groupId, finish: { ...f, members } }, finished, view.state.requests, false)
      return ok ? { ok: true } : { ok: false, reason: 'changed' }
    },

    /**
     * Hands a request to a new consultation for the person `handle` was taken for. Written as waiting first; started now
     * when a slot is free. The same request again gives the one it already has.
     */
    handOff(handle: TomariMemberStore, input: TomariHandOff, matter?: TomariHandOffMatter): TomariHandOffResult {
      return handOffNow(handle, input, matter)
    },

    /**
     * The queue's clock: a start the window never claimed goes back to waiting; one whose AI never began working
     * stopped; a day's wait ends. Then what may start, starts.
     */
    tick,
    /**
     * Today's status of a consultation とまり handed a request to, from wherever the member has it open — a tab or window
     * this run did not start (opened from the list, after the app opened again, after the tab that started it closed).
     * The same translation (`tomariHandoffAfter`), from the facts the file holds; a request this run follows is its own
     * tab's. Its first status counts as after work (the work happened before), so opening a result is 「見た」 — the same
     * event that clears 「新着」. One cut off stays stopped until it is
     * seen going on (the member's own doing; nothing here starts it).
     */
    observe(handle: TomariMemberStore, sessionId: string, status: ConsultationStateNow): boolean {
      const entry = handle.read()?.state.requests.find(r => r.handoff?.sessionId === sessionId && tomariHandedSession(r.handoff) === sessionId)
      if (!entry?.handoff || followed(handle, entry.id)) return false
      const before: TomariHandoffLive = { facts: { status: entry.handoff.status, resultSeen: entry.handoff.resultSeen }, sawWorking: true, last: null }
      const after = tomariHandoffAfter(before, status)
      if (after.facts.status === before.facts.status && after.facts.resultSeen === before.facts.resultSeen) return false
      const handoff: TomariHandoffEntry = { ...entry.handoff, status: after.facts.status, resultSeen: after.facts.resultSeen, lastMoveAt: now() }
      if (!writeHandoff(handle, entry, handoff)) return false
      notePrivate(handle, entry.id, sessionId)
      const line = tomariHandoffLine(before.facts, after.facts)
      if (line) addLine(handle, entry.id, line)
      if (line === 'finished') { try { deps.finished?.(handle) } catch { /* the memo comes at its next time */ } }
      groupsDue(handle)
      return true
    },

    /**
     * A turn of とまり ended (or 「頼んだこと」 was read: the app may have stopped between a write and its line): the groups'
     * 「全部終わった」 lines due now go in, once each. How many were added.
     */
    groupsDue,

    /** ⑥ 「とまりから」: the consultations とまり started for the member signed in now (ids only). */
    handedConsultations(companyId: string): string[] {
      const view = deps.store.read(companyId)
      if (!view) return []
      // The one rule of a consultation really started (a waiting handoff holds only a placeholder id): T12's too.
      return view.state.requests.flatMap(r => { const id = tomariHandedSession(r.handoff); return id ? [id] : [] })
    },
  }

  function tick(): void {
    const t = now()
    for (const job of [...jobs.values()]) {
      if (job.phase === 'offered' && t - job.offeredAt >= TOMARI_HANDOFF_LIMITS.startMs) {
        if (job.startId) deps.starts.cancel(job.startId)
        job.phase = 'waiting'
        job.startId = null
      } else if (job.phase === 'open' && job.live && !job.live.sawWorking && job.live.facts.status === 'working' && t - job.openedAt >= TOMARI_HANDOFF_LIMITS.startMs) {
        // Given up on, like 「AI の番」's start: stopped, its work stopped too, and its slot held a while longer.
        const before = job.live.facts
        job.lateStopped = stopWorkOf(job)
        if (!record(job, { status: 'failed', resultSeen: before.resultSeen }, before)) {
          // Not followed any more (its sign-in went): its work was stopped all the same.
          log.warn('[tomari] a handoff that never started could not be recorded')
          if (job.startId) deps.starts.forget(job.startId)
          continue
        }
        job.phase = 'givenUp'
        job.givenUpAt = t
      } else if (job.phase === 'givenUp' && t - job.givenUpAt >= TOMARI_HANDOFF_LIMITS.startMs && !lateWorking(job)) {
        // Long enough: what its consultation does now is the member's (they may go on in it themselves).
        if (job.startId) deps.starts.forget(job.startId)
        stopFollowing(job)
      }
    }
    pump()
  }

  /** A given-up start whose AI reports working (a late start), stopped and not known to have stopped yet. */
  function lateWorking(job: Job): boolean {
    const last = job.live?.last
    return !!last && (last.state === 'working' || (last.state === 'needs-you' && closeStopsTheAI(last)))
  }

  /** Stops the job's running turn; whether one was stopped. */
  function stopWorkOf(job: Job): boolean {
    if (!job.conversationId || !deps.stopWork) return false
    try { return deps.stopWork(job.handle.companyId, job.conversationId) > 0 } catch { log.warn('[tomari] a handoff\'s work could not be stopped'); return false }
  }
}

export type TomariHandoffs = ReturnType<typeof createTomariHandoffs>
