/**
 * 「決めること」 of the new inbox (design 「新しい受け箱 A と B の設計（案）第2版」 2026-12-02, owner-approved §6;
 * `.claude/rules/decide-list.md`): which of the member's records is something only they can decide now, and which
 * piece of work came back to them (B, 「戻ってきた仕事」). Chosen afresh from the records on every read — no new
 * record type, state or field; nothing here stores anything.
 *
 * The one rule lives here, pure (imports only sibling core modules: server/tests/unit/core-purity.test.ts). The
 * caller (the server's `services/decide-list.ts`) hands in only what it has already checked the member reads;
 * this function never decides visibility. It never looks at a title or any other text either.
 *
 * Phase 1 kinds, first match wins (design A-2):
 *
 * | order | kind | when |
 * |---|---|---|
 * | 1 | `approval` ④ | an `approval` whose turn is `me`: `pending`, or `sent_back` (`detail: sent_back`) |
 * | 2 | `unsorted` ② | an `interaction` in `unsure` whose turn is `me`; or `unclaimed` for the department (`detail: department`) |
 * | 3 | `reply_needed` ① | a `reply_request` whose turn is `me`, not waiting for their reply (`WAIT_OVER` `from`) |
 * | 4 | `asked` ③ | waiting for `me` to accept (`ACCEPTANCE`), or a `task` in `review` whose turn is `me` (`detail: review`) |
 * | 5 | `minutes_proposals` ⑤ | a `task` of kind `minutes_review` whose turn is `me`, with open proposals the caller counted |
 * | 6 | `came_back` ⑦ | `comeBackOf` (below) |
 * | 7 | `asked` ③ | only when the caller asks (`handed`): any other `task` in `me`'s turn they did not make (`detail: handed`) |
 * | 8 | `asked` ③ | another type's work that first came to `me` (`workArrivalOf`, `detail: handed`) |
 *
 * Besides the records: a set the member's AI prepared, still to press, none of whose items is a row (a mail draft only)
 * is `SET_ROW_VERDICT` on the record it was prepared on — the AI's draft came back to `me` (⑦'s words; the app draws
 * it as the set's row). Only for an app that draws a set's row (`services/decide-list.ts` `setsOf`).
 *
 * 「見た。あとでやる」 is NOT applied here: the server compares the returned `returnKey` with its mark afterwards
 * (design B-3), so a resent press compares with the return as it was before the mark.
 *
 * The list of kinds is closed and only grows (the app reads the names: never rename one).
 */
import { AI_RUN_PERSON_STATES, type AiRunState } from './ai-runs'
import { aiClosedAsNoReply } from './interaction-closure'
import { acceptanceOf, CORE_TYPE_FILES, INBOX_ACTIONS, INBOX_ACTOR, INTAKE_UNSURE_STATE, MESSAGE_TYPE, MINUTES_REVIEW_KIND, TASK_KIND_FIELD, WAIT_OVER } from './core-types'
import type { ActorKind, LedgerValue } from './record-ledger'
import { turnHolder } from './record-turns'
import { aiTurnStates, implementsInterface, type TypeDefinition } from './record-types'

/** Phase 1's kinds. Later: `reply_promise` (⑥) is added — added only, never renamed (the app reads these). */
export const DECIDE_KINDS = ['reply_needed', 'unsorted', 'asked', 'approval', 'minutes_proposals', 'came_back'] as const
export type DecideKind = (typeof DECIDE_KINDS)[number]

/** How a piece of work came back (⑦). Later: `reply_came`. Added only. */
export const COME_BACKS = ['draft_ready', 'from_person', 'stopped'] as const
export type ComeBack = (typeof COME_BACKS)[number]

/** The small marks a row carries. Added only. */
export const DECIDE_DETAILS = ['sent_back', 'review', 'department', 'handed'] as const
export type DecideDetail = (typeof DECIDE_DETAILS)[number]

/** Why the list may be short: the member reads more than `DECIDE_MAX` items. */
export type DecideCoverage = 'items_cap'

/** The most items one answer carries (the app pages them by 15, as the inbox does). */
export const DECIDE_MAX = 200
/** Ledger rows read per record for ⑦, newest first (design A-4): a return older than this is not shown. */
export const TURN_ENTRIES_MAX = 50

/** The record types of each kind (core types the core already names; no outside service). */
const APPROVAL_TYPE = 'approval'
const REPLY_REQUEST_TYPE = 'reply_request'
const TASK_TYPE = 'task'
/** An `interaction` for the department, not yet taken by anyone (inbox.md "Routing"). */
export const UNCLAIMED_STATE = 'unclaimed'
/** A `task` handed to its reviewer (`request_review`): 「確かめてください」. */
const REVIEW_STATE = 'review'
const APPROVAL_PENDING = 'pending'
const APPROVAL_SENT_BACK = 'sent_back'

/** The ledger fields that decide whose turn it is (`turnHolder`). */
export const TURN_FIELDS = ['state', 'assignee', 'next_actor'] as const
export type TurnField = (typeof TURN_FIELDS)[number]

/** One ledger row, only the columns ⑦ needs (no note, no body: design A-4). */
export interface TurnEntry {
  version: number
  action: string
  fromState: string | null
  toState: string | null
  actorId: string
  actorKind: ActorKind
  askedBy: string | null
  onBehalfOf: string | null
  at: string
  /** Only the changes of `state` / `assignee` / `next_actor` (before / after). */
  turnChanges: ReadonlyArray<{ field: TurnField; before: string | null; after: string | null }>
}

/**
 * An open execution run on this record (`ai_runs`, not closed). A record may have more than one (one per step):
 * the caller hands every open one of the viewer's on it.
 */
export interface DecideRun {
  id: string
  state: AiRunState | string
  generation: number
  updatedAt: string
}

export interface DecideFacts {
  /** The signed-in member who reads the list (whose writes deal with a return). */
  me: string
  /**
   * The absent member `me` stands in for today (代わりの人, `delegation` of shared/core/absences.ts), when this
   * record is looked at as theirs: the turn is checked against them, and a write by either of the two (in person,
   * their AI at their request, or anyone on their behalf) deals with a return. Absent = the viewer's own turn.
   */
  actingFor?: string | null
  type: string
  def: TypeDefinition
  state: string | null
  /** The record's current values (record_state); only `assignee`, `next_actor` and `task_kind` are looked at. */
  fields: Readonly<Record<string, LedgerValue | undefined>>
  /** When the record last changed (its index row): the item's time when no turn change is in `recentEntries`. */
  updatedAt: string
  /** ⑦: the same record's newest ledger rows, at most `TURN_ENTRIES_MAX`, any order (sorted here). */
  recentEntries?: readonly TurnEntry[]
  /** ⑤: proposals of the same meeting this member reads, counted through the link rule (design A-3). */
  openProposals?: number
  /** ⑦ stopped: the viewer's open runs on this record (any number, any order). */
  runs?: readonly DecideRun[]
  /** ②: an `unclaimed` interaction of a department the member reads (the server's routing check). */
  department?: boolean
  /**
   * The app asked for 頼まれごと and this task is one (`!madeBySelf`): then a task of theirs that is nothing else here is
   * `asked` / `handed`. Absent or false: the answer is exactly what it is without this.
   */
  handed?: boolean
}

export interface DecideVerdict {
  kind: DecideKind
  back?: ComeBack
  detail?: DecideDetail
  at: string
  /** ⑦ only: `v:<version>` or `run:<run id>:<generation>` (design B-3). */
  returnKey?: string
}

export interface ComeBackVerdict {
  back: ComeBack
  returnKey: string
  at: string
}

/** Whether `who` wrote this entry: in person, through their own AI at their request, or someone on their behalf. */
function writtenBy(e: TurnEntry, who: string): boolean {
  return (e.actorKind === 'human' && e.actorId === who) || e.askedBy === who || e.onBehalfOf === who
}

/** Whose turn the record is checked against: the absent member the viewer covers, else the viewer. */
const turnOwner = (f: DecideFacts) => f.actingFor ?? f.me

/** The viewer, or the absent member they cover, wrote it: the return is dealt with. */
const dealtWith = (f: DecideFacts, e: TurnEntry) => writtenBy(e, f.me) || (!!f.actingFor && writtenBy(e, f.actingFor))

/**
 * The one stopped run shown when several open runs of the record wait for a person: the latest change first, then
 * the id — the same choice on every read, so its return key is stable.
 */
function stoppedRun(runs: readonly DecideRun[]): DecideRun | null {
  const waiting = runs.filter(r => (AI_RUN_PERSON_STATES as readonly string[]).includes(r.state))
  waiting.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.updatedAt < b.updatedAt ? 1 : -1))
  return waiting[0] ?? null
}

interface Arrival {
  /** The entry that made the turn `me`'s (E). */
  entry: TurnEntry
  /** Whose turn it was just before E (null: nobody's — the AI's turn, a proposal, or not yet created). */
  before: string | null
  /** `me` wrote an entry after E (the return is dealt with). */
  touchedSince: boolean
}

/** The walk back through the rows read: the arrival found (or null), and whether a write dealing with it was seen. */
interface Walk {
  /** The turn is theirs now (else nothing is looked for). */
  mine: boolean
  arrival: Arrival | null
  /** A write by the viewer (or whom they cover) among the rows walked. */
  touched: boolean
}

/**
 * Walking back from the current values: each entry's turn changes are undone with their `before` (the idea of
 * `turnsOf`, without the whole ledger), until the newest entry that made the turn theirs.
 */
function walkBack(f: DecideFacts): Walk {
  // The same facts are walked by several questions of one read (`decisionKindOf` twice, `needsOlderRows`): once is enough.
  const kept = walks.get(f)
  const key = [f.me, f.def, f.state, f.fields, f.actingFor, f.recentEntries] as const
  if (kept && kept.key.every((v, i) => v === key[i])) return kept.walk
  const walk = walkBackOnce(f)
  walks.set(f, { key, walk })
  return walk
}
/** A walk kept for the facts object it was made from, while what it read is the same (by identity). */
const walks = new WeakMap<DecideFacts, { key: readonly unknown[]; walk: Walk }>()

function walkBackOnce(f: DecideFacts): Walk {
  const entries = [...(f.recentEntries ?? [])].sort((a, b) => b.version - a.version)
  let state: string | null = f.state
  const values: Record<string, LedgerValue | undefined> = { assignee: f.fields.assignee, next_actor: f.fields.next_actor }
  const whose = turnOwner(f)
  let after = turnHolder(f.def, state, values)
  if (after !== whose) return { mine: false, arrival: null, touched: false }
  let touchedSince = false
  for (const e of entries) {
    for (const c of e.turnChanges) {
      if (c.field === 'state') state = c.before
      else values[c.field] = c.before
    }
    const before = turnHolder(f.def, state, values)
    if (after === whose && before !== whose) return { mine: true, arrival: { entry: e, before, touchedSince }, touched: touchedSince }
    if (dealtWith(f, e)) touchedSince = true
    after = before
  }
  return { mine: true, arrival: null, touched: touchedSince }
}

/** The newest entry that made the turn theirs; null when it is not theirs now or became so before the rows read. */
function turnArrival(f: DecideFacts): Arrival | null {
  return walkBack(f).arrival
}

/**
 * Whether ledger rows older than those in `recentEntries` could change `decisionKindOf(f)` — the server reads a few
 * rows first and more only for these. No when the turn is not theirs, the arrival is among the rows, or — for a
 * record that is no kind of ①–⑤ — a write of theirs is (any older arrival is dealt with). The caller knows when
 * the rows are the whole ledger.
 */
export function needsOlderRows(f: DecideFacts): boolean {
  const w = walkBack(f)
  if (!w.mine || w.arrival) return false
  const v = decisionKindOf(f)
  // ①–⑤ take their time from the arrival; else only ⑦ could still come, unless a write of theirs dealt with it.
  return v !== null && v.kind !== 'came_back' ? true : !w.touched
}

/**
 * ⑦ 「戻ってきた仕事」 (design B-1, B-2): only from the same record's ledger and its run.
 *
 * - `stopped`: an open run of the viewer's on the record waits for a person (`AI_RUN_PERSON_STATES`) while the record,
 *   of a type implementing `work`, is still in the AI's turn. Pressing anything on the record does not clear it;
 *   leaving the waiting state (「もう一度」, a reconcile) or the AI's turn (「自分で進める」, 「中止する」) does. Its key
 *   names the run and its claim generation: claimed again after 「もう一度」 and stopped again is a new key.
 * - `draft_ready`: the turn became `me`'s from nobody's, out of an AI-turn state, written by the AI.
 * - `from_person`: the turn became `me`'s from another person's, not written by `me`.
 *
 * Either of the last two is gone once the viewer (or the absent member they cover) writes any entry after it
 * (version order of the same record; no clock), or once the turn leaves them.
 */
export function comeBackOf(f: DecideFacts): ComeBackVerdict | null {
  if (!implementsInterface(f.def, 'work')) return null
  if (f.state !== null && aiTurnStates(f.def).has(f.state)) {
    const run = stoppedRun(f.runs ?? [])
    return run ? { back: 'stopped', returnKey: `run:${run.id}:${run.generation}`, at: run.updatedAt } : null
  }
  const arrival = turnArrival(f)
  if (!arrival || arrival.touchedSince) return null
  const e = arrival.entry
  if (dealtWith(f, e)) return null
  const returnKey = `v:${e.version}`
  if (arrival.before === null) {
    if (e.actorKind === 'ai' && e.fromState !== null && aiTurnStates(f.def).has(e.fromState)) return { back: 'draft_ready', returnKey, at: e.at }
    return null
  }
  return { back: 'from_person', returnKey, at: e.at }
}

/** The state the app's やること reads as 返事待ち for any type (`classifyTasks`): never a 「頼まれた」. */
const WAITING_STATE = 'waiting'

/** The person who asked by this entry: a person in person, or the person whose AI it was at their request; else nobody. */
function askerOf(e: TurnEntry): string | null {
  if (e.actorKind === 'human') return e.actorId
  if (e.actorKind === 'ai') return e.askedBy
  return null
}

/**
 * 「頼まれた」 for another type's work (design 型の型の入れ替え §9-4, 「狭く足す」): a record of a type that is **not** a core
 * type (the core types keep their own rows: acceptance, review, 頼まれごと), implementing `work`, in `me`'s turn, that
 * **first came to them** and is not dealt with yet. Asked only after every other kind (the caller, `decisionKindOf`).
 *
 * - **Came to them**: the newest entry that made the turn theirs (the ledger's turn reading, `walkBack`, as ⑦), within
 *   the rows read (`TURN_ENTRIES_MAX`; an arrival older than them is not shown) — from **nobody's** turn: a create, a
 *   proposal taken up, an empty assignee filled, a final state reopened. From another person's turn it is ⑦
 *   `from_person`; the AI's hand-over out of its turn ⑦ `draft_ready` (both decided before this).
 * - **Asked by a person**: the entry is a person's, or an AI's at a person's request (`askedBy`). An outside system's
 *   import or sync and an AI on its own (a job, a run) asked nobody: not shown (an import of 500 records is no 500
 *   requests).
 * - **Self-assignment** is no request: written by the member, their AI at their request, or someone on their behalf —
 *   or, for a covered member, by that member (`dealtWith`).
 * - **Dealt with**: any write by them after it (the same rule as ⑦: a tag counts); there is no 「見た」 mark yet.
 * - **Waiting**: the Work promise's `waiting_on` set, or the state `waiting` (which the app's やること puts under
 *   返事待ち for any type: `client/shared/tasks.ts` `classifyTasks`), is 「待っている」, never a decision; final, the AI's
 *   turn and a proposal are nobody's turn (`turnHolder`). Gone / deleted and unreadable records never reach here (the caller).
 */
export function workArrivalOf(f: DecideFacts): { at: string } | null {
  if (Object.prototype.hasOwnProperty.call(CORE_TYPE_FILES, f.type) || !implementsInterface(f.def, 'work')) return null
  const waitingOn = f.fields.waiting_on
  if (f.state === WAITING_STATE || (typeof waitingOn === 'string' && waitingOn.trim() !== '')) return null
  const arrival = turnArrival(f)
  if (!arrival || arrival.touchedSince || arrival.before !== null) return null
  const e = arrival.entry
  if (askerOf(e) === null || dealtWith(f, e)) return null
  return { at: e.at }
}

/** A set still to press with no row of its own items (the header's last paragraph): the AI's draft came back. */
export const SET_ROW_VERDICT: Pick<DecideVerdict, 'kind' | 'back'> = { kind: 'came_back', back: 'draft_ready' }

/**
 * Which kind of 「決めること」 one record is for `me`, or null (design A-2; first match wins). The caller has
 * already checked the member reads the record, that its type's feature is not view-only and that it is not a
 * former link's record.
 */
export function decisionKindOf(f: DecideFacts): DecideVerdict | null {
  // Waiting for their reply (a task's `waiting`, a reply request's `waiting_reply`) is 「待っている」, never a decision
  // of any kind — also a minutes review with proposals, or a return from before the wait (Codex review of slice 2).
  const wait = Object.prototype.hasOwnProperty.call(WAIT_OVER, f.type) ? WAIT_OVER[f.type] : undefined
  if (wait && f.state === wait.from) return null
  // turnHolder is null in a final state, the AI's turn and a proposal: none of those is anyone's decision.
  const mine = turnHolder(f.def, f.state, f.fields) === turnOwner(f)
  const arrivedAt = () => {
    const a = mine ? turnArrival(f) : null
    return a ? a.entry.at : f.updatedAt
  }

  if (f.type === APPROVAL_TYPE && mine) {
    if (f.state === APPROVAL_PENDING) return { kind: 'approval', at: arrivedAt() }
    if (f.state === APPROVAL_SENT_BACK) return { kind: 'approval', detail: 'sent_back', at: arrivedAt() }
  }
  if (f.type === MESSAGE_TYPE) {
    if (f.state === INTAKE_UNSURE_STATE && mine) return { kind: 'unsorted', at: arrivedAt() }
    if (f.state === UNCLAIMED_STATE && f.department === true) return { kind: 'unsorted', detail: 'department', at: f.updatedAt }
  }
  if (f.type === REPLY_REQUEST_TYPE && mine) {
    return { kind: 'reply_needed', at: arrivedAt() }
  }
  const acceptance = acceptanceOf(f.type)
  if (mine && acceptance && f.state === acceptance.state) return { kind: 'asked', at: arrivedAt() }
  // Before ⑦: 「確かめてください」 is asked even when the requester is the reviewer, never 「人から戻ってきた」.
  if (f.type === TASK_TYPE && mine && f.state === REVIEW_STATE) return { kind: 'asked', detail: 'review', at: arrivedAt() }
  if (f.type === TASK_TYPE && mine && f.fields[TASK_KIND_FIELD] === MINUTES_REVIEW_KIND && (f.openProposals ?? 0) > 0) {
    return { kind: 'minutes_proposals', at: arrivedAt() }
  }
  const back = comeBackOf(f)
  if (back) return { kind: 'came_back', back: back.back, at: back.at, returnKey: back.returnKey }
  if (f.handed === true && f.type === TASK_TYPE && mine) return { kind: 'asked', detail: 'handed', at: arrivedAt() }
  const arrived = mine ? workArrivalOf(f) : null
  if (arrived) return { kind: 'asked', detail: 'handed', at: arrived.at }
  return null
}

// ── 「AI が済ませたもの」 (decide-list.md "What the AI dealt with by itself") ─────────────────────────────────────

/**
 * Why the AI closed one of the member's incoming messages without asking them. Added only (the app reads the names).
 * - `bulk` / `automated`: intake left it out as a newsletter or automatic mail (`excludeBulk`, 「やることにしなかった一覧」).
 * - `set_aside`: the AI's judgement 「やることにしない」.
 * - `source_gone`: its original could no longer be read (deleted, or not visible to the member): the inbox set it aside.
 * - `no_reply`: the AI's judgement 「返事は要らない」 (対応済み, nothing made from it, no reply of the member's).
 */
export const AI_DONE_WHYS = ['bulk', 'automated', 'set_aside', 'no_reply', 'source_gone'] as const
export type AiDoneWhy = (typeof AI_DONE_WHYS)[number]

/**
 * How far back the list looks: closed within the last 7 days — the span of 「過去7日を見直す」 (`BACKFILL_DAYS`): a week
 * is what a member still remembers and can check; anything older is in the mailbox itself.
 */
export const AI_DONE_DAYS = 7
/** The most items one answer carries. */
export const AI_DONE_MAX = 100
/** Ledger rows read per record to find the entry that closed it (only notes and retitles come after it). */
export const AI_DONE_ENTRIES = 20
/** The message's final states the list looks at (core `interaction`). */
export const AI_DONE_STATES = ['excluded', 'handled'] as const
const INTAKE_AUTOMATED = 'automated'

export interface AiDoneFacts {
  /** The message's state now. */
  state: string | null
  /** The message's `intake_reason` (why intake took it the way it did). */
  intakeReason: string | null
  /** The record's newest ledger rows (any order; sorted here). */
  entries: ReadonlyArray<Pick<TurnEntry, 'version' | 'action' | 'fromState' | 'toState' | 'actorId' | 'actorKind' | 'askedBy' | 'at'>>
  /** The member whose list it is: their own AI acting at their request (`askedBy`) is not 「without asking them」. */
  me: string
  /** A task or 返事のお願い the member reads was made from it (then the AI did not close it alone). */
  madeWork: boolean
  /**
   * Any reply of ours is in the thread (then someone of ours dealt with it). Asked only for a message the AI's judgement
   * closed (a read of the thread's messages per record: lazy, so 7 days of newsletters cost nothing).
   */
  repliedInThread: () => boolean
}

/**
 * Whether the AI (or intake) closed this message by itself, why and when; null when it was not their doing — the
 * member's own 「やることにしない」 or their AI at their request, a reply request or task made from it, a reply of ours in the
 * thread, the mailbox's archive… Pure: the caller hands only messages it has already checked the member reads.
 */
export function aiDoneOf(f: AiDoneFacts): { why: AiDoneWhy; at: string } | null {
  if (f.state !== 'excluded' && f.state !== 'handled') return null
  const into = [...f.entries].sort((a, b) => b.version - a.version).find(e => e.toState === f.state && e.fromState !== f.state)
  if (!into || into.askedBy === f.me) return null
  if (f.state === 'excluded') {
    if (into.actorKind === 'ai') return { why: 'set_aside', at: into.at }
    // Made directly in やることにしなかった by intake: the inbox's own actor, never a person or another service.
    if (into.actorId === INBOX_ACTOR.id && into.actorKind === INBOX_ACTOR.kind) {
      // Later, in the AI's turn: its original is gone (inbox.md "When the original is gone").
      if (into.fromState !== null) return into.action === INBOX_ACTIONS.judged ? { why: 'source_gone', at: into.at } : null
      return { why: f.intakeReason === INTAKE_AUTOMATED ? 'automated' : 'bulk', at: into.at }
    }
    return null
  }
  // 対応済み: the one rule 「返事が要る」 checks too (interaction-closure.ts).
  const closed = aiClosedAsNoReply({ state: f.state, entries: f.entries, assignee: f.me, madeWork: f.madeWork, repliedInThread: f.repliedInThread })
  return closed ? { why: 'no_reply', at: closed.at } : null
}
