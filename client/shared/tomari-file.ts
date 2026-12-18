/**
 * とまり's own file on this PC (とまり design 2026-11-30 §4-1, piece T2): its shape and the strict reading of it.
 * Pure; the main process keeps it (`electron/features/tomari/store.ts`), per account and company:
 *   <userData>/tomari/<userId>/<companyId>/state.json         requests, words passed on, the memo, last closed
 *   <userData>/tomari/<userId>/<companyId>/conversation.json  the conversation (the member's words, とまり's replies), the
 *                                                             agent's own session it resumes, the input's draft, and
 *                                                             where the agent re-summarised itself (「ここで覚え直しました」)
 * Two files: the state is small and is written (fsynced) before the app acts on it — 「始めた」 before a handoff
 * starts, 「送るところ」 before words are passed on (design §5-4, §5-5) — without rewriting a long conversation.
 *
 * Invariants:
 * - Records and consultations are kept **by id only**: no entry has a field for a title or a name, and reading
 *   keeps only the known fields of each entry, so a title written into the file by anyone does not survive the next
 *   save (design §4-3, §6-2 「件名を入れない形を最初から」). Titles are read again from the server with the member's
 *   permission when shown.
 * - Additive: an older app never opens these files (they are not under `chat-history/`). A file of a newer version is
 *   read as far as this version understands it and **never written** by this version. Unknown top-level keys of a
 *   file of this version are kept on save; a newer version that adds fields inside an entry raises `version`.
 * - A file that does not read as this shape is never saved over (the store moves it aside first).
 * - A request's `state` / `since` are derived, never given: the file keeps the facts they come from (the handoff,
 *   the linked records' last known states, the unpressed cards, the relays for it) and `tomariStateDerived` decides
 *   them again on every change, with T1's one rule (`tomariRefreshed`).
 */
import { RECORD_ID_RE } from '../../shared/core/records'
import type { AgentSession } from './agent'
import { isAgentId } from './agents/registry'
import type { ChatSession } from './chat-history'
import {
  TOMARI_REQUEST_STATES, tomariRefreshed,
  type TomariHandoffStatus, type TomariLinkedRecordStatus, type TomariRelayDelivery, type TomariRequestFacts, type TomariRequestState,
} from './tomari-requests'

export const TOMARI_FILE_VERSION = 1

/** Ids that become part of a path or are compared as such: no separators, dots or encoded characters. */
export const TOMARI_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

export const TOMARI_LIMITS = Object.freeze({
  /** Requests kept; past it the oldest 済みました go first (とまり still has the conversation). */
  requests: 500,
  relays: 500,
  recordIdsPerEntry: 20,
  cardsPerEntry: 100,
  memoLines: 100,
  memoLineChars: 500,
  /** 「ここで覚え直しました」 lines kept (the oldest go first). */
  compactions: 200,
  retiredSessions: 20,
  draftChars: 100_000,
  /** What one handed consultation is known to have made (orchestrator design stage 2b): past it, 「ほかにもあるかもしれません」. */
  madePerRequest: 50,
  madePathChars: 1_000,
  /** Groups kept (a group's finishing, orchestrator design stage 2a); past it the oldest settled ones go first. */
  groups: 200,
  /** Requests a finishing is made from (one turn's hand-offs: `TOMARI_HANDOFF_LIMITS.perTurn`, with room). */
  finishMembers: 16,
  /** The member's message a finishing rests on (`OWN_WORDS_FRAGMENT_SOURCE_MAX_CHARS`: a longer one is never a basis). */
  finishTextChars: 2_000,
  finishFolderChars: 1_000,
})

const HANDOFF_STATUSES: readonly TomariHandoffStatus[] = ['queued', 'working', 'needsYou', 'finished', 'failed', 'interrupted', 'notStarted', 'gone']
const RELAY_DELIVERIES: readonly TomariRelayDelivery[] = ['pending', 'sending', 'delivered', 'failed', 'unsure', 'cancelled']
const RECORD_STATUSES: readonly TomariLinkedRecordStatus[] = ['othersTurn', 'yourTurn', 'closed', 'unreadable']

/** The consultation a request was handed to (⑥ 「とまりから」 is read from here; the consultation's record is untouched). */
export interface TomariHandoffEntry {
  sessionId: string
  status: TomariHandoffStatus
  /** The member opened its latest result (cleared when it finishes again). */
  resultSeen: boolean
  startedAt: number
  /** Its last move (⑤), this PC's ms; null when none is known. */
  lastMoveAt: number | null
}

/** One 「頼んだこと」. */
export interface TomariRequestEntry {
  id: string
  askedAt: number
  /** The member's message in とまり's conversation it came from, if known. */
  messageId: string | null
  handoff: TomariHandoffEntry | null
  /** Linked records, by id only (no repeats). */
  recordIds: string[]
  /** Each linked record's state as the server last answered for the member, in `recordIds`' order (same length). */
  recordStates: TomariLinkedRecordStatus[]
  /** Its cards in とまり's conversation the member has not pressed yet. */
  unpressedCards: number
  /**
   * Derived, never given (`tomariStateDerived`): the state its facts give (`tomariRequestState`), and when it began
   * (`tomariStateSince`: ② and 済みました's day).
   */
  state: TomariRequestState
  since: number
  /**
   * When the member put this row away (a 「済みました」 by ［確認した］ or opening it, a stopped one by ［片づける］): it leaves the
   * list above the inbox. Counts only while the request is still in the state that began at `since` or before it, one
   * that may be put away (`tomariPutAwayAllowed`; a request that moves again shows again). Absent: not put away. Not a fact of the state (T1 never reads it).
   */
  clearedAt?: number
}

/**
 * A group's finishing (orchestrator design 2026-12-04 stage 2a, I13–I16c): 「終わったら比較表に仕上げて」. What the member
 * asked rests on their own message of that turn, checked by the app (`text`, `at`, `words`); what it is made from is
 * fixed when the group closes (`members`). `text`, `textAt`, `words`: what it rests on. `status`:
 * - `awaiting`: the group still works (or is not closed yet); it starts by itself once every member finished — also
 *   after the app was closed meanwhile (`restartedAt`, store.ts `afterRestart`) or a day later (owner 2026-12-04 夜).
 * - `confirm` / `partial` / `resume` / `expired`: waits for the member's press (its words had a condition, a negation or
 *   quotes, or the agent cannot be held to its folder; a member stopped; the app stopped between the finishing's two
 *   writes — or, in a file of an earlier app, was closed; a week passed — a day in an earlier app). Each has its fixed
 *   line once (`tomariFinishLineId`).
 * - `handed`: handed on as the request `fin-<group>` (`tomariFinishRequestId`), which 「頼んだこと」 follows like any other.
 * - `cancelled`: the member said no (［やめる］).
 */
export type TomariFinishStatus = 'awaiting' | 'confirm' | 'partial' | 'resume' | 'expired' | 'handed' | 'cancelled'
export const TOMARI_FINISH_STATUSES: readonly TomariFinishStatus[] = ['awaiting', 'confirm', 'partial', 'resume', 'expired', 'handed', 'cancelled']

export interface TomariFinish {
  /** The member's own message it rests on, as they wrote it (one of the turn's own words), and where `words` is in it. */
  text: string
  textAt: number
  /** The part of it that asks for the finishing, verbatim (`isOwnWordsFragment`). */
  words: string
  /** The folder the finishing writes in (company-relative, `tomariHandoffFolder`), null when it writes no files. */
  folder: string | null
  /** It waits for the member's press even when everything finished (a condition, a negation or quotes around it). */
  ask: boolean
  askedAt: number
  /** The requests it is made from, fixed when the group closed (empty before). */
  members: string[]
  /**
   * It was handed on without a press: its consultation writes only in `folder` and has no shell (D-N5) — until the
   * member speaks in it themselves (`releasedAt`), when it becomes false.
   */
  enforced: boolean
  /**
   * When the member first sent their own words in the finishing's consultation (a turn with their redeemed marks, never a
   * relayed or app-sent one): from that turn on it is an ordinary handed consultation (owner 2026-12-04 夜). Absent: not yet.
   */
  releasedAt?: number
  /** When an `awaiting` one was read after the app had been closed (its start line says so). Absent: not. */
  restartedAt?: number
  /** A material consultation read a private folder: the finishing carries that mark (I16c). */
  readPrivate: boolean
  status: TomariFinishStatus
  /** When `status` last changed. */
  changedAt: number
}

/** One turn's group (its id is the member's message of that turn), kept only for what the group itself holds. */
export interface TomariGroupEntry {
  id: string
  finish: TomariFinish
}

/** Words とまり passed on (or is passing on) to another consultation of this member on this PC. */
export interface TomariRelayEntry {
  id: string
  requestId: string | null
  targetSessionId: string
  delivery: TomariRelayDelivery
  /** When `delivery` last changed. */
  at: number
}

/** One line of 「とまりが覚えていること」; the records it is about by id, never their titles. */
export interface TomariMemoLine {
  id: string
  text: string
  recordIds: string[]
}

export interface TomariMemo {
  lines: TomariMemoLine[]
  /** The last conversation message the memo was made from (design §4-4), null when none. */
  madeUpTo: string | null
  madeAt: number | null
}

export interface TomariState {
  version: number
  requests: TomariRequestEntry[]
  relays: TomariRelayEntry[]
  memo: TomariMemo
  /** When the app was last closed (④ 「昨日から」), this PC's ms. */
  lastClosedAt: number | null
  /**
   * Groups that hold something of their own (a finishing, stage 2a). Absent from a file written before: none. An older
   * app keeps it as an unknown top-level key (never reads or drops it).
   */
  groups: TomariGroupEntry[]
  /**
   * What each handed consultation is known to have made (orchestrator design 2026-12-04 stage 2b, I17): recorded by the
   * app when it happened, never read from an AI's words. Absent from a file written before: none. An older app keeps it
   * as an unknown top-level key.
   */
  made: TomariMadeEntry[]
}

/**
 * One handed consultation's deliverables, by its request (stage 2b, D-N3). `files`: company paths its turns created (the
 * chat's `fileCreated`: a write where nothing was, finished ok — a script's or a copy's is not seen). `cloud`: files it
 * put into the member's cloud storage through the app's own tool (an id and the put's id only — never a name or a link;
 * `fromPrivate`: the local file was in a private folder). `more`: something was not kept (the cap, a write that failed):
 * 「ほかにもあるかもしれません」.
 */
export interface TomariMadeEntry {
  requestId: string
  files: string[]
  cloud: TomariMadeCloud[]
  more: boolean
  /** Records the app's own records tool created in the consultation (owner decision 2026-12-17 B; ids only). */
  records?: string[]
}

export interface TomariMadeCloud {
  fileId: string
  putId: string
  fromPrivate: boolean
}

export type TomariMessage = ChatSession['messages'][number]

/** The agent re-summarised its own conversation (T3's `onCompacted`) during the turn after this member's message. */
export interface TomariCompaction {
  /** The member's message of that turn (null: not known). */
  afterMessageId: string | null
  at: number
  /** The open requests went to the agent again on the turn after it (design §4-4, invariant 16: once). */
  handedAgain: boolean
}

/** conversation.json: what the screen shows and what the next turn resumes. */
export interface TomariConversation {
  messages: TomariMessage[]
  /** The agent's own session the next turn resumes (null: a new one starts, with とまり's memo: T10). */
  agentSession: AgentSession | null
  /** The input's unsent words. */
  draft: string
  compactions: TomariCompaction[]
  /**
   * Agent sessions never resumed again (「忘れて」, 「全部忘れる」, ［続ける］ start a new one: design §4-2, §4-4): a turn
   * that would resume one starts afresh with the memo instead, and a save that brings one back stores none.
   */
  retiredSessions: string[]
  /**
   * What the next turn must do whatever session the chat would resume (cleared by the turn that does it): `fresh` — a
   * new session with the brief (「忘れて」, ［続ける］: the chat may hold a session this file never saw); `handMemo` — the
   * memo goes to the session once (fixed in place).
   */
  nextTurn: { fresh: boolean; handMemo: boolean }
  /** Words said at or before this time (this PC's ms) are never passed to the AI again (「忘れて」); null = none. */
  forgottenUpTo: number | null
  /**
   * The member switched 「返事の形」 to ふつう here; absent = リッチ, as a new consultation starts (`shared/reply-style.ts`).
   * Stored only for ふつう so a file from before (which kept no choice at all) reads as リッチ.
   */
  plainReplies?: true
}

export const emptyTomariConversation = (): TomariConversation => ({
  messages: [], agentSession: null, draft: '', compactions: [], retiredSessions: [], nextTurn: { fresh: false, handMemo: false }, forgottenUpTo: null,
})

export const emptyTomariState = (): TomariState => ({
  version: TOMARI_FILE_VERSION, requests: [], relays: [], memo: { lines: [], madeUpTo: null, madeAt: null }, lastClosedAt: null, groups: [], made: [],
})

/** A file's reading: `newer` = written by a newer app (read as far as understood, never saved over). */
export type TomariRead<T> = { ok: true; value: T; extra: Record<string, unknown>; newer: boolean } | { ok: false }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isId = (v: unknown): v is string => typeof v === 'string' && TOMARI_ID_RE.test(v)
const timeOrNull = (v: unknown): number | null | undefined => v === null ? null : isTime(v) ? v : undefined
const idOrNull = (v: unknown): string | null | undefined => v === null ? null : isId(v) ? v : undefined

function recordIds(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > TOMARI_LIMITS.recordIdsPerEntry) return null
  return v.every(id => typeof id === 'string' && RECORD_ID_RE.test(id)) ? [...new Set(v as string[])] : null
}

function handoff(v: unknown): TomariHandoffEntry | null | undefined {
  if (v === null) return null
  if (!isObject(v) || !isId(v.sessionId) || !HANDOFF_STATUSES.includes(v.status as TomariHandoffStatus)
    || typeof v.resultSeen !== 'boolean' || !isTime(v.startedAt)) return undefined
  const lastMoveAt = timeOrNull(v.lastMoveAt)
  if (lastMoveAt === undefined) return undefined
  return { sessionId: v.sessionId, status: v.status as TomariHandoffStatus, resultSeen: v.resultSeen, startedAt: v.startedAt, lastMoveAt }
}

/** One request with exactly the known fields, or null. */
export function readTomariRequest(v: unknown): TomariRequestEntry | null {
  if (!isObject(v) || !isId(v.id) || !isTime(v.askedAt) || !isTime(v.since)
    || !TOMARI_REQUEST_STATES.includes(v.state as TomariRequestState)) return null
  const messageId = idOrNull(v.messageId)
  const h = handoff(v.handoff)
  const ids = recordIds(v.recordIds)
  const states = v.recordStates
  if (messageId === undefined || h === undefined || ids === null || !Array.isArray(v.recordIds) || ids.length !== v.recordIds.length
    || !Array.isArray(states) || states.length !== ids.length || !states.every(s => RECORD_STATUSES.includes(s as TomariLinkedRecordStatus))
    || !Number.isInteger(v.unpressedCards) || (v.unpressedCards as number) < 0 || (v.unpressedCards as number) > TOMARI_LIMITS.cardsPerEntry) return null
  return {
    id: v.id, askedAt: v.askedAt, messageId, handoff: h, recordIds: ids, recordStates: [...states] as TomariLinkedRecordStatus[],
    unpressedCards: v.unpressedCards as number, state: v.state as TomariRequestState, since: v.since,
    ...(isTime(v.clearedAt) ? { clearedAt: v.clearedAt } : {}),
  }
}

/** Everything a request's state comes from: its own entry, the relays for it, and the app's current stop answer. */
export function tomariRequestFactsOf(request: TomariRequestEntry, relays: readonly TomariRelayEntry[], aiStopped: boolean): TomariRequestFacts {
  return {
    handoff: request.handoff ? { status: request.handoff.status, resultSeen: request.handoff.resultSeen } : null,
    records: request.recordStates,
    relays: relays.filter(r => r.requestId === request.id).map(r => r.delivery),
    unpressedCards: request.unpressedCards,
    aiStopped,
  }
}

/**
 * `next` with every request's `state` / `since` decided again from its facts (`tomariRefreshed`, against the same
 * request in `prev`), then the list kept within its cap (`prunedTomariRequests`, which relies on derived states).
 * Whatever state a request in `next` carries is ignored. The store applies it on every change of the state file.
 */
export function tomariStateDerived(prev: TomariState, next: TomariState, aiStopped: boolean, now: number): TomariState {
  const before = new Map(prev.requests.map(r => [r.id, r]))
  const requests = next.requests.map(r => {
    const old = before.get(r.id)
    return { ...r, ...tomariRefreshed(old ? { state: old.state, since: old.since } : null, tomariRequestFactsOf(r, next.relays, aiStopped), now) }
  })
  const kept = prunedTomariRequests(requests, next.groups)
  // A request that left the list takes what it made with it.
  const ids = new Set(kept.map(r => r.id))
  return { ...next, requests: kept, groups: prunedTomariGroups(next.groups), made: next.made.filter(m => ids.has(m.requestId)) }
}

/** One relay with exactly the known fields, or null. */
export function readTomariRelay(v: unknown): TomariRelayEntry | null {
  if (!isObject(v) || !isId(v.id) || !isId(v.targetSessionId) || !isTime(v.at)
    || !RELAY_DELIVERIES.includes(v.delivery as TomariRelayDelivery)) return null
  const requestId = idOrNull(v.requestId)
  if (requestId === undefined) return null
  return { id: v.id, requestId, targetSessionId: v.targetSessionId, delivery: v.delivery as TomariRelayDelivery, at: v.at }
}

const CLOUD_ID_RE = /^[A-Za-z0-9_-]{10,200}$/

/** One request's deliverables with exactly the known fields, or null. */
export function readTomariMade(v: unknown): TomariMadeEntry | null {
  if (!isObject(v) || !isId(v.requestId) || !Array.isArray(v.files) || !Array.isArray(v.cloud) || typeof v.more !== 'boolean') return null
  if (v.files.length > TOMARI_LIMITS.madePerRequest || v.cloud.length > TOMARI_LIMITS.madePerRequest) return null
  if (!v.files.every(f => typeof f === 'string' && f !== '' && f.length <= TOMARI_LIMITS.madePathChars && !f.includes('\0'))) return null
  const cloud: TomariMadeCloud[] = []
  for (const c of v.cloud) {
    if (!isObject(c) || typeof c.fileId !== 'string' || !CLOUD_ID_RE.test(c.fileId) || typeof c.putId !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(c.putId) || typeof c.fromPrivate !== 'boolean') return null
    cloud.push({ fileId: c.fileId, putId: c.putId, fromPrivate: c.fromPrivate })
  }
  let records: string[] | undefined
  if (v.records !== undefined) {
    if (!Array.isArray(v.records) || v.records.length > TOMARI_LIMITS.madePerRequest || !v.records.every(id => typeof id === 'string' && RECORD_ID_RE.test(id))) return null
    records = [...new Set(v.records as string[])]
  }
  // One cap for everything a request made (files, Drive puts and records together).
  if (v.files.length + v.cloud.length + (records?.length ?? 0) > TOMARI_LIMITS.madePerRequest) return null
  return { requestId: v.requestId, files: [...new Set(v.files as string[])], cloud, more: v.more, ...(records?.length ? { records } : {}) }
}

/** One group with exactly the known fields, or null. */
export function readTomariGroup(v: unknown): TomariGroupEntry | null {
  if (!isObject(v) || !isId(v.id) || !isObject(v.finish)) return null
  const f = v.finish
  const folder = f.folder === null ? null : typeof f.folder === 'string' && f.folder.length <= TOMARI_LIMITS.finishFolderChars && !f.folder.includes('\0') ? f.folder : undefined
  if (typeof f.text !== 'string' || f.text === '' || f.text.length > TOMARI_LIMITS.finishTextChars
    || typeof f.words !== 'string' || f.words === '' || f.words.length > f.text.length
    || !Number.isInteger(f.textAt) || (f.textAt as number) < 0 || (f.textAt as number) > f.text.length
    || folder === undefined || typeof f.ask !== 'boolean' || !isTime(f.askedAt) || typeof f.enforced !== 'boolean' || typeof f.readPrivate !== 'boolean'
    || !TOMARI_FINISH_STATUSES.includes(f.status as TomariFinishStatus) || !isTime(f.changedAt)
    || !Array.isArray(f.members) || f.members.length > TOMARI_LIMITS.finishMembers || !f.members.every(isId)) return null
  return {
    id: v.id,
    finish: {
      text: f.text, textAt: f.textAt as number, words: f.words, folder, ask: f.ask, askedAt: f.askedAt, members: [...new Set(f.members as string[])],
      enforced: f.enforced, readPrivate: f.readPrivate, status: f.status as TomariFinishStatus, changedAt: f.changedAt,
      // Additive (owner 2026-12-04 夜): an earlier app drops them — the start line's words and the record of the moment.
      ...(isTime(f.releasedAt) ? { releasedAt: f.releasedAt } : {}),
      ...(isTime(f.restartedAt) ? { restartedAt: f.restartedAt } : {}),
    },
  }
}

/** One memo line with exactly the known fields, or null. */
export function readTomariMemoLine(v: unknown): TomariMemoLine | null {
  if (!isObject(v) || !isId(v.id) || typeof v.text !== 'string' || v.text.trim() === '' || v.text.length > TOMARI_LIMITS.memoLineChars) return null
  const ids = recordIds(v.recordIds)
  return ids === null ? null : { id: v.id, text: v.text, recordIds: ids }
}

/**
 * Lists of a file of this version must read entirely (one bad entry = the file is not this shape: the store falls
 * back on the backup rather than drop it); a newer file's entries this version cannot read are skipped (read only).
 */
function list<T>(v: unknown, read: (x: unknown) => T | null, newer: boolean): T[] | null {
  if (!Array.isArray(v)) return null
  const out: T[] = []
  for (const x of v) {
    const item = read(x)
    if (item) out.push(item)
    else if (!newer) return null
  }
  // A long list never makes the file unreadable: the cap is kept on save (`prunedTomariRequests`), not on reading.
  return out
}

function version(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : null
}

/** state.json, strictly (a newer app's file: as far as understood, `newer`). */
export function readTomariState(raw: unknown): TomariRead<TomariState> {
  return isObject(raw) ? newerOrNot(raw, decodeState(raw), emptyTomariState()) : { ok: false }
}

function decodeState(raw: unknown): TomariRead<TomariState> {
  if (!isObject(raw)) return { ok: false }
  const v = version(raw.version)
  if (v === null) return { ok: false }
  const newer = v > TOMARI_FILE_VERSION
  const { version: _v, requests: rq, relays: rl, memo: m, lastClosedAt: lc, groups: gs, made: md, ...extra } = raw
  void _v
  const requests = list(rq, readTomariRequest, newer)
  const relays = list(rl, readTomariRelay, newer)
  const groups = gs === undefined ? [] : list(gs, readTomariGroup, newer)
  const made = md === undefined ? [] : list(md, readTomariMade, newer)
  if (!requests || !relays || !groups || !made || !isObject(m)) return { ok: false }
  const lines = list(m.lines, readTomariMemoLine, newer)
  const madeUpTo = idOrNull(m.madeUpTo)
  const madeAt = timeOrNull(m.madeAt)
  const lastClosedAt = timeOrNull(lc)
  if (!lines || madeUpTo === undefined || madeAt === undefined || lastClosedAt === undefined) return { ok: false }
  if (new Set(requests.map(r => r.id)).size !== requests.length || new Set(relays.map(r => r.id)).size !== relays.length
    || new Set(groups.map(g => g.id)).size !== groups.length) return { ok: false }
  if (new Set(made.map(x => x.requestId)).size !== made.length) return { ok: false }
  return { ok: true, value: { version: v, requests, relays, memo: { lines, madeUpTo, madeAt }, lastClosedAt, groups, made }, extra, newer }
}

/** A newer app's file this version cannot decode at all is still a newer app's file: shown empty, never written or moved. */
function newerOrNot<T>(raw: Record<string, unknown>, read: TomariRead<T>, empty: T): TomariRead<T> {
  const v = version(raw.version)
  return read.ok || v === null || v <= TOMARI_FILE_VERSION ? read : { ok: true, value: empty, extra: {}, newer: true }
}

function readMessage(v: unknown): TomariMessage | null {
  if (!isObject(v) || !isId(v.id) || (v.role !== 'user' && v.role !== 'assistant')
    || typeof v.content !== 'string' || typeof v.timestamp !== 'string') return null
  return v as unknown as TomariMessage
}

/** An agent's own session as the chat reports it (`AgentSession`), or null; undefined = not one. */
export function readAgentSession(v: unknown): AgentSession | null | undefined {
  if (v === undefined || v === null) return null
  if (!isObject(v) || !isAgentId(v.providerId) || typeof v.id !== 'string' || v.id === '' || v.id.length > 200
    || (v.modelId !== undefined && typeof v.modelId !== 'string')) return undefined
  return { providerId: v.providerId, id: v.id, ...(typeof v.modelId === 'string' ? { modelId: v.modelId } : {}) }
}

export function readTomariCompaction(v: unknown): TomariCompaction | null {
  if (!isObject(v) || !isTime(v.at) || typeof v.handedAgain !== 'boolean') return null
  const afterMessageId = typeof v.afterMessageId === 'string' && v.afterMessageId.length <= 200 ? v.afterMessageId : v.afterMessageId === null ? null : undefined
  return afterMessageId === undefined ? null : { afterMessageId, at: v.at, handedAgain: v.handedAgain }
}

const isSessionId = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200

/**
 * conversation.json, strictly: `{ version, messages, agentSession?, draft?, compactions? }` (a message keeps every field
 * the chat's messages have). A key not there yet reads as empty; one that is there must read.
 */
export function readTomariConversation(raw: unknown): TomariRead<TomariConversation> {
  return isObject(raw) ? newerOrNot(raw, decodeConversation(raw), emptyTomariConversation()) : { ok: false }
}

function decodeConversation(raw: unknown): TomariRead<TomariConversation> {
  if (!isObject(raw)) return { ok: false }
  const v = version(raw.version)
  if (v === null) return { ok: false }
  const newer = v > TOMARI_FILE_VERSION
  const { version: _v, messages: ms, agentSession: as, draft: d, compactions: cs, retiredSessions: rs, nextTurn: nt, forgottenUpTo: fu, plainReplies: pr, ...extra } = raw
  void _v
  const messages = list(ms, readMessage, newer)
  const agentSession = readAgentSession(as)
  const draft = d === undefined ? '' : typeof d === 'string' && d.length <= TOMARI_LIMITS.draftChars ? d : undefined
  const compactions = cs === undefined ? [] : list(cs, readTomariCompaction, newer)
  const retiredSessions = rs === undefined ? [] : Array.isArray(rs) && rs.every(isSessionId) ? [...rs] as string[] : null
  const nextTurn = nt === undefined ? { fresh: false, handMemo: false }
    : isObject(nt) && typeof nt.fresh === 'boolean' && typeof nt.handMemo === 'boolean' ? { fresh: nt.fresh, handMemo: nt.handMemo } : null
  const forgottenUpTo = fu === undefined ? null : timeOrNull(fu)
  if (pr !== undefined && pr !== true) return { ok: false }
  if (!messages || new Set(messages.map(m => m.id)).size !== messages.length || agentSession === undefined || draft === undefined || !compactions
    || !retiredSessions || !nextTurn || forgottenUpTo === undefined) return { ok: false }
  return { ok: true, value: { messages, agentSession, draft, compactions, retiredSessions, nextTurn, forgottenUpTo, ...(pr ? { plainReplies: true as const } : {}) }, extra, newer }
}

/**
 * What is saved. Every entry in `state` comes from a reader (the file's, or the store's on each change), so it holds
 * exactly the known fields; the file's unknown top-level keys come first.
 */
export function tomariStateJson(state: TomariState, extra: Record<string, unknown>): string {
  const { requests, relays, memo, lastClosedAt, groups, made } = state
  return JSON.stringify({ ...extra, version: TOMARI_FILE_VERSION, requests, relays, memo, lastClosedAt, ...(groups.length > 0 ? { groups } : {}), ...(made.length > 0 ? { made } : {}) })
}

export function tomariConversationJson(conversation: TomariConversation, extra: Record<string, unknown>): string {
  const { messages, agentSession, draft, compactions, retiredSessions, nextTurn, forgottenUpTo, plainReplies } = conversation
  return JSON.stringify({
    ...extra, version: TOMARI_FILE_VERSION, messages, agentSession, draft,
    compactions: compactions.slice(-TOMARI_LIMITS.compactions), retiredSessions: retiredSessions.slice(-TOMARI_LIMITS.retiredSessions),
    nextTurn, forgottenUpTo, ...(plainReplies ? { plainReplies } : {}),
  })
}

/** A finishing not decided yet (its members are what it will be made from: never dropped meanwhile). */
export const tomariFinishOpen = (status: TomariFinishStatus): boolean => status !== 'handed' && status !== 'cancelled'

/**
 * Past `TOMARI_LIMITS.requests`, the oldest 済みました go first; nothing else is dropped — nor a request a finishing not
 * decided yet is made from (or may be: its group is not closed yet), nor the request of a finishing that holds its
 * consultation (held to its folder, or carrying a private read: what its every turn is told comes from it), stage 2a.
 */
export function prunedTomariRequests(requests: readonly TomariRequestEntry[], groups: readonly TomariGroupEntry[] = []): TomariRequestEntry[] {
  const over = requests.length - TOMARI_LIMITS.requests
  if (over <= 0) return [...requests]
  const open = groups.filter(g => tomariFinishOpen(g.finish.status))
  const kept = new Set(open.flatMap(g => g.finish.members))
  const openGroups = new Set(open.map(g => g.id))
  const holding = new Set(groups.filter(tomariFinishHolds).map(g => `fin-${g.id}`))
  const keep = (r: TomariRequestEntry) => kept.has(r.id) || holding.has(r.id) || (r.messageId !== null && openGroups.has(r.messageId))
  const drop = new Set(requests.filter(r => r.state === 'done' && !keep(r)).sort((a, b) => a.since - b.since).slice(0, over).map(r => r.id))
  return requests.filter(r => !drop.has(r.id))
}

/**
 * A handed finishing whose consultation is held by it (D-N5's folder, I16c's private mark): kept for as long as the file
 * lasts, so a later turn of that consultation is never less held. Few: one per group that asked for a finishing.
 */
export const tomariFinishHolds = (g: TomariGroupEntry): boolean => g.finish.status === 'handed' && (g.finish.enforced || g.finish.readPrivate)

/** Past `TOMARI_LIMITS.groups`, the oldest decided ones go first (handed on or cancelled); none still open or holding. */
export function prunedTomariGroups(groups: readonly TomariGroupEntry[]): TomariGroupEntry[] {
  const over = groups.length - TOMARI_LIMITS.groups
  if (over <= 0) return [...groups]
  const drop = new Set(groups.filter(g => !tomariFinishOpen(g.finish.status) && !tomariFinishHolds(g)).sort((a, b) => a.finish.changedAt - b.finish.changedAt).slice(0, over).map(g => g.id))
  return groups.filter(g => !drop.has(g.id))
}
