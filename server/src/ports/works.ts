/**
 * 「任せた仕事」 storage (db/schema/works.ts, shared/core/works.ts). Every statement names its company. A change is
 * compare-and-set on the state and the version the caller read (`changes === 1`); the database's own triggers refuse a
 * finished work changing again.
 */
import type { WorkCloudWait, WorkKind, WorkRunPlace, WorkRunner, WorkSource, WorkState } from '../../shared/core/works'

export interface WorkRow {
  companyId: string
  id: string
  userId: string
  title: string
  goal: string
  inputs: string[]
  doneWhen: string
  due: string | null
  checkerId: string
  place: WorkRunPlace
  kind: WorkKind
  source: WorkSource
  conversationId: string | null
  /** The press's own id (the chat card's): one work per requester and ref. */
  ref: string | null
  state: WorkState
  runner: WorkRunner | null
  leaseUntil: string | null
  leaseId: string | null
  progressDone: number | null
  progressTotal: number | null
  progressUnit: string | null
  progressStep: string | null
  /** What the cloud made (クラウド実行; `WORK_RESULT_MAX`), or null. Kept on the work: the server never writes the repository. */
  result?: string | null
  /** Why the cloud did not take it the last time it was offered (`WorkCloudWait`), or null; the next hold clears it. */
  cloudWait?: WorkCloudWait | null
  /** The やること its checker (another member) got when it was finished, or null (概念の棚卸し 12-21 2-8). */
  checkTaskId?: string | null
  /** Which turn it is on (クラウド実行 付録F): 1, then one more for each ［続けて頼む］. Absent in an older row: 1. */
  turn?: number
  version: number
  createdAt: string
  updatedAt: string
}

export type WorkChange = Partial<Pick<WorkRow, 'state' | 'place' | 'runner' | 'leaseUntil' | 'leaseId' | 'progressDone' | 'progressTotal' | 'progressUnit' | 'progressStep' | 'result' | 'cloudWait' | 'checkTaskId'>>

/** One turn of a work (db/schema/works.ts `ai_work_turns`): the member's follow-up, and what the turn made once a later one was asked. */
export interface WorkTurnRow {
  turn: number
  /** The follow-up's words (null for turn 1: the work's own goal). */
  request: string | null
  /** Null for the present turn: what it made is the work's own `result`. */
  result: string | null
}

/** The last work of a page read (the next page begins after it). */
export type WorkPageEnd = Pick<WorkRow, 'updatedAt' | 'id'>

export interface WorkRepository {
  insert(row: WorkRow): void
  byId(companyId: string, id: string): WorkRow | null
  /** The requester's work made by this press (`ref`), or null. */
  byRef(companyId: string, userId: string, ref: string): WorkRow | null
  /** A member's works, newest first (at most `limit`). */
  ofUser(companyId: string, userId: string, limit: number): WorkRow[]
  /** The works a member checks that are not theirs, newest first (at most `limit`). */
  ofChecker(companyId: string, userId: string, limit: number): WorkRow[]
  /** A company's running works held under an older build's hold (`lease_id`) that lapsed by `now` (the sweep), at most `limit`. */
  lapsedHolds(companyId: string, now: string, limit: number): WorkRow[]
  /** A company's running works under no older build's hold: a run of the run core holds each (the sweep looks at its lease). A page at a time. */
  runningWithoutHold(companyId: string, limit: number, after?: WorkPageEnd | null): WorkRow[]
  /**
   * A company's waiting works whose place and kind may leave the PC, longest waiting first — not those whose run waits for a
   * person (they never move by themselves). A page at a time: `after` is the last one read. The sweep checks the rest.
   */
  cloudCandidates(companyId: string, limit: number, after?: WorkPageEnd | null): WorkRow[]
  /** The work whose checker's やること this is, or null. */
  byCheckTask(companyId: string, taskId: string): WorkRow | null
  /** A company's works waiting for another member's check with no やること of it (not made at the finish), a page at a time. */
  checksNotAsked(companyId: string, limit: number, after?: WorkPageEnd | null): WorkRow[]
  /** A company's works waiting for a check whose checker's やること is done already (an answer the work missed), a page at a time. */
  checkedElsewhere(companyId: string, limit: number, after?: WorkPageEnd | null): WorkRow[]
  /** How many of a member's works are not finished. */
  openCount(companyId: string, userId: string): number
  /**
   * Change a work still in one of `from` and, unless `version` is null, at that version (the version moves by one); false =
   * someone moved it first.
   */
  move(companyId: string, id: string, version: number | null, from: readonly WorkState[], change: WorkChange, at: string): boolean
  /**
   * ［続けて頼む］ in one transaction: the work, still waiting for its check at `version`, waits again as its next turn, asked with
   * `request`, its result kept with the turn that made it. False: someone moved it first.
   */
  followUp(companyId: string, id: string, version: number, request: string, at: string): boolean
  /** A work's turns, oldest first (none before its first follow-up). */
  turns(companyId: string, id: string): WorkTurnRow[]
  /** The conversation the requester's present runner keeps for the work, or null: none, or that runner is no longer theirs. */
  conversationOf(companyId: string, id: string): { id: string; keptAt: string } | null
  /** The requester's present runner keeps this one now, and no other; null: none. */
  keepConversation(companyId: string, id: string, conversationId: string | null, at: string): void
  /** Forget a company's conversations kept at or before then (not of a work running now). */
  dropConversations(companyId: string, keptBefore: string): void
}

/**
 * The hand-over to the cloud (the contract the dispatch implements; クラウド実行). ACB hands a 任せた仕事 to the member's own
 * cloud runner **through the dispatch** — the server itself never runs it. Asked only for a work the member allowed in the
 * cloud, connected for, whose kind may leave the PC, whose run is free to take, and while their unattended AI is not stopped.
 *
 * The offer makes no hold (概念の棚卸し 12-21 2-1): the runner's claim takes the work through the run core (subject `work`).
 * `offer` is idempotent per work while a delivery of it is open (a lost answer asked again: that delivery's answer). There is
 * no time window here: if the dispatch keeps one, it is its company setting. A throw counts as not taken (the next sweep asks
 * again). `taken: false` carries a short code (`BUSY`, `QUOTA_WAIT`, `NOT_CONNECTED`, `OUTSIDE_WINDOW`, …) — never words,
 * never the work's text.
 */
export interface WorkCloudOffer {
  companyId: string
  userId: string
  workId: string
}
/** `already`: an earlier offer of it is on its way (nothing was started now, so it does not count among a sweep's offers). */
export type WorkCloudAnswer = { taken: true; already?: true } | { taken: false; code: string }
export interface WorkCloudHandoff {
  /** Does the member have their own subscription connected to their runner? (ACB knows only that, never the login.) */
  connected(companyId: string, userId: string): boolean
  /**
   * The same, asked of the runner itself: null when it did not answer (or is not known). Asked before a work is handed over, so
   * a member not connected is told then rather than after.
   */
  connectedNow?(companyId: string, userId: string): Promise<boolean | null>
  /**
   * Can the member's runner carry on this conversation of the work's now (ports/cloud-runner.ts)? null: it did not say. Asked
   * before a follow-up is taken; absent: no follow-up is.
   */
  conversationKept?(companyId: string, userId: string, workId: string, conversationId: string): Promise<boolean | null>
  offer(offer: WorkCloudOffer): Promise<WorkCloudAnswer>
}

/**
 * The checker's やること (概念の棚卸し 12-21 2-8): what the works service asks of the records' service writer
 * (services/record-engine/service-writer.ts, handed in by composition.ts). A task a service makes, owner-only for the checker.
 */
export interface WorkCheckTaskWriter {
  create(companyId: string, input: {
    type: 'task'; id: string; title: string; personalOwner: string; fields: Record<string, string>; note: string; quiet: true
    actor: { id: string; kind: 'external'; source: string }
  }): { ok: true } | { ok: false; reason: string }
  transition(companyId: string, input: {
    recordId: string; action: string; expectedVersion: number; to: 'dismissed'; note: string; quiet: true
    actor: { id: string; kind: 'external'; source: string }
  }): { ok: true } | { ok: false; reason: string }
}
