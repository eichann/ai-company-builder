/**
 * 「任せた仕事」 storage (db/schema/works.ts, shared/core/works.ts). Every statement names its company. A change is
 * compare-and-set on the state and the version the caller read (`changes === 1`); the database's own triggers refuse a
 * finished work changing again.
 */
import type { WorkContinuity, WorkKind, WorkRunPlace, WorkRunner, WorkSource, WorkState } from '../../shared/core/works'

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
  /** Which turn it is on (クラウド実行 付録F): 1, then one more for each ［続けて頼む］. Absent in an older row: 1. */
  turn?: number
  version: number
  createdAt: string
  updatedAt: string
}

export type WorkChange = Partial<Pick<WorkRow, 'state' | 'place' | 'runner' | 'leaseUntil' | 'leaseId' | 'progressDone' | 'progressTotal' | 'progressUnit' | 'progressStep' | 'result'>>

/** One turn of a work (db/schema/works.ts `ai_work_turns`): the member's follow-up and what the turn made. */
export interface WorkTurnRow {
  turn: number
  /** The follow-up's words (null for turn 1: the work's own goal). */
  request: string | null
  result: string | null
  continuity: WorkContinuity | null
  /** The runner's attempt ACB took for this turn (its record is the one the next turn carries on), or null. */
  attempt: string | null
  askedAt: string
  answeredAt: string | null
}

export interface WorkRepository {
  insert(row: WorkRow): void
  byId(companyId: string, id: string): WorkRow | null
  /** The requester's work made by this press (`ref`), or null. */
  byRef(companyId: string, userId: string, ref: string): WorkRow | null
  /** A member's works, newest first (at most `limit`). */
  ofUser(companyId: string, userId: string, limit: number): WorkRow[]
  /** The works a member checks that are not theirs, newest first (at most `limit`). */
  ofChecker(companyId: string, userId: string, limit: number): WorkRow[]
  /** A company's running works whose hold (a PC's or the cloud's) lapsed by `now` (the hand-over's sweep), at most `limit`. */
  lapsedHolds(companyId: string, now: string, limit: number): WorkRow[]
  /** A company's waiting works whose place and kind may leave the PC (the sweep checks the rest), longest waiting first. */
  cloudCandidates(companyId: string, limit: number): WorkRow[]
  /** How many of a member's works are not finished. */
  openCount(companyId: string, userId: string): number
  /**
   * Change a work still in one of `from` and, unless `version` is null, at that version (the version moves by one); false =
   * someone moved it first.
   */
  move(companyId: string, id: string, version: number | null, from: readonly WorkState[], change: WorkChange, at: string): boolean
  /**
   * ［続けて頼む］ in one transaction: the work, still waiting for its check at `version` and below the last turn, waits again as
   * its next turn with its result and progress cleared — the turn it was on kept (with that result) and the new one asked
   * with `request`. False: someone moved it first.
   */
  followUp(companyId: string, id: string, version: number, request: string, at: string): boolean
  /** A turn answered (the cloud's result): turn 1's row is made now, a later one (asked already) is filled once. */
  answerTurn(companyId: string, id: string, turn: number, answer: { result: string; continuity: WorkContinuity | null; attempt: string | null }, at: string): boolean
  /** A work's turns, oldest first. */
  turns(companyId: string, id: string): WorkTurnRow[]
}

/**
 * The hand-over to the cloud (the contract the dispatch implements; クラウド実行). ACB hands a 任せた仕事 to the member's own
 * cloud runner **through the dispatch** — the server itself never runs it. Asked only for a work the member allowed in the
 * cloud, connected for, whose kind may leave the PC, when no PC holds it, and while their unattended AI is not stopped.
 *
 * `offer` must be idempotent per `leaseId` (a lost answer asked again: the same answer); a refusal is asked again at a later
 * sweep with a new `leaseId`. There is no time window here: if the dispatch keeps one, it is its company setting. A throw
 * counts as not taken (the next sweep asks again). `taken: false` carries a short code (`BUSY`, `QUOTA_WAIT`,
 * `NOT_CONNECTED`, `OUTSIDE_WINDOW`, …) — never words, never the work's text.
 */
export interface WorkCloudOffer {
  companyId: string
  userId: string
  workId: string
  /** The work's version as held for this offer (already the cloud's): a work moved since is not run. */
  version: number
  /** The hold's own id for this offer: the dispatch's runner names it on every call back; a stale runner is refused. */
  leaseId: string
}
export type WorkCloudAnswer = { taken: true } | { taken: false; code: string }
// The way back (the dispatch's runner route calls the works service, never this port): `cloudMayContinue(companyId, workId, leaseId)`
// before each step and before the result — false once stopped, the member's AI stopped, or the work moved — and
// `cloudReturned(companyId, workId, leaseId, 'finished' | 'gave_back', progress?)` at the end.
export interface WorkCloudHandoff {
  /** Does the member have their own subscription connected to their runner? (ACB knows only that, never the login.) */
  connected(companyId: string, userId: string): boolean
  offer(offer: WorkCloudOffer): Promise<WorkCloudAnswer>
}
