/**
 * One company's execution runs of 「AI の番」 and their outside operations
 * (stage 2 S10b, records.md "Execution runs"), from its handle (`CompanyData`,
 * ports/company-data.ts). Every method is limited to that company: another
 * company's run id finds and changes nothing. Rules: services/ai-runs.ts;
 * states and classes: shared/core/ai-runs.ts.
 */
import type { AiRunEvent, AiRunOperationState, AiRunState } from '../../shared/core/ai-runs'
import type { RunSubject } from './run-subjects'
import type { AiRunMove, AiRunMoving, AiRunPhase, AiRunTake } from '../../shared/core/ai-run-machine'

/**
 * A run as stored: what it works on and who it is for, and its state with the columns that go with it (`AiRunPhase`,
 * shared/core/ai-run-machine.ts: one member per state, so 「done なのに閉じていない」 is not a run). A run's state is
 * changed only by an `AiRunMove` (`startRun` / `nextRun`), which `insert` / `update` take.
 */
export type AiRunRow = AiRunFixed & AiRunMoving & Omit<AiRunTake, 'conversationId'> & { conversationId: string | null } & AiRunPhase

/** What does not move with the run's state. */
export interface AiRunFixed {
  id: string
  /** What the run works on (B PR 2): a record's AI step today. Services never see the column it is stored in. */
  subject: RunSubject
  step: string
  createdAt: string
  /** 「直す」: the run whose prepared set this one corrects (`correctionOf`); absent on every other run. */
  revises?: string | null
}

export type { AiRunOperationState }

export interface AiRunOperationRow {
  runId: string
  key: string
  fingerprint: string
  /** What kind of operation (`plugin-operation`, `record-create`, `mail-draft`…). */
  kind: string
  state: AiRunOperationState
  /** The claim generation that sent it. */
  generation: number
  /** What it made (`plugin-operation` / `record` / `approval` / `outbound`, its id), once done. */
  refKind: string | null
  refId: string | null
  /** The HTTP status of the answer, once there was one. */
  status: number | null
  reconciledBy: string | null
  createdAt: string
  updatedAt: string
}

/** One state change of a run (`ai_run_events`): short codes only, never text or content. */
export interface AiRunEventRow {
  runId: string
  event: AiRunEvent
  generation: number
  /** The run's state after it (null when it did not change). */
  stateAfter: AiRunState | null
  /** A short code (`FAILURE_CODE_RE`), or null. */
  code: string | null
  at: string
}

/** A run's press: who pressed which hash when, and whether it is still going (`pressing`) or ended. */
export interface AiRunPress {
  /** `released`: a press that started nothing (what was shown had changed) gave its claim back. */
  state: 'pressing' | 'pressed' | 'waiting' | 'released'
  hash: string
  claim: string
  leaseUntil: string
  by: string
  at: string
}

export interface AiRunRepository {
  byId(runId: string): AiRunRow | null
  /** The open (not closed) run of a subject's step, if any. */
  openRun(subject: RunSubject, step: string): AiRunRow | null
  /** Whether another step of the same subject has a run claimed now (running, its claim not expired at `nowIso`). */
  liveOtherStep(subject: RunSubject, step: string, nowIso: string): boolean
  /** Every run of a subject, closed ones too, oldest first (at most 100). */
  runsOf(subject: RunSubject): AiRunRow[]
  /** The member's runs on records closed at or after `sinceIso`, newest closed first, at most `limit` (「確かめて送る」 of 決めること). */
  closedOnRecordsSince(userId: string, sinceIso: string, limit: number): AiRunRow[]
  /** A subject's runs, newest first (by when they were made), at most `limit`: the latest is never cut off as in `runsOf`. */
  newestRunsOf(subject: RunSubject, limit: number): AiRunRow[]
  /** Every run on these subjects. */
  idsOn(kind: RunSubject['kind'], subjectIds: readonly string[]): string[]
  /** Whether a run of the subject was made at or after `atIso` (however many it has had). */
  madeSince(subject: RunSubject, atIso: string): boolean
  /** How many runs of this kind and step were made for the member at or after `atIso`. */
  madeByCount(userId: string, kind: RunSubject['kind'], step: string, atIso: string): number
  /**
   * The record a run works on, whatever began it; null: none of its own. Who may see what a run makes, what it holds up and
   * how far it goes on follow from it, so they ask this and never tell a run by its kind: one left out would loosen them silently.
   */
  recordOf(run: Pick<AiRunRow, 'subject'>): string | null
  /** Runs of the member not closed yet, newest first — of every subject kind (callers choose what to show). */
  openOf(userId: string): AiRunRow[]
  /**
   * One page (by id, after `afterId`) of the member's open runs on records in one of `states` — no cap before the
   * caller's read check (「決めること」's stopped work, `.claude/rules/decide-list.md`).
   */
  openRecordRunsPage(userId: string, states: readonly string[], afterId: string | null, limit: number): AiRunRow[]
  /** A new run (`startRun`). */
  insert(move: AiRunMove<AiRunRow>): void
  /**
   * Replace the run's row with the move's if its generation and state are still the ones it was made from
   * (a compare-and-set). false = someone changed it first (nothing written).
   */
  update(move: AiRunMove<AiRunRow>): boolean

  operation(runId: string, key: string): AiRunOperationRow | null
  operations(runId: string): AiRunOperationRow[]
  /** false when the key is already there (nothing written). */
  insertOperation(row: AiRunOperationRow): boolean
  /**
   * Change an operation if it is still in `from` (one of them) — and, given `ofGeneration`, still that generation's
   * attempt (an answer settles only its own attempt, never a later generation's send of the same key). false = it was not.
   */
  updateOperation(runId: string, key: string, from: AiRunOperationState[], change: Partial<Pick<AiRunOperationRow,
    'state' | 'refKind' | 'refId' | 'status' | 'reconciledBy' | 'generation' | 'fingerprint'>>, at: string, ofGeneration?: number): boolean
  /** Remove an operation that had no effect (a refused request) — that generation's attempt only: the key may be used again. */
  deleteOperation(runId: string, key: string, state: AiRunOperationState, ofGeneration: number): boolean

  /** The person's press of what the run prepared, if any (services/prepared-press.ts). */
  press(runId: string): AiRunPress | null
  /**
   * Take the press: written only when no press of the run is live (none yet, one finished, or one whose lease ran out at
   * `nowIso`), and the set is not being corrected and never was (`correctionOf`). false = neither (nothing written).
   */
  claimPress(runId: string, p: { hash: string; claim: string; by: string; at: string; leaseUntil: string }, nowIso: string): boolean
  /** The run that corrects what `runId` prepared, if one was ever started (at most one, kept by the database). */
  correctionOf(runId: string): AiRunRow | null
  /** The runs whose own operations made this (`approval` / `outbound`, its id). */
  runsThatMade(refKind: string, refId: string): string[]
  /** What the AI could not correct (shared/core/run-correction.ts, the stored text): read for the run's person only. */
  correctionLeft(runId: string): string | null
  setCorrectionLeft(runId: string, text: string): void
  /** Clear those lines on every run of a member who leaves the company. */
  forgetCorrectionLeft(userId: string): void
  /** End the press that holds `claim` with `state`; false = it no longer holds it (nothing written). */
  finishPress(runId: string, claim: string, state: 'pressed' | 'waiting' | 'released'): boolean

  /** Append a state change of the run (the next `seq` of that run). */
  appendEvent(e: AiRunEventRow): void
  /** The run's latest state change, if any. */
  lastEvent(runId: string): AiRunEventRow | null
  /** The run's latest state changes, newest first, at most `limit`. */
  recentEvents(runId: string, limit: number): AiRunEventRow[]
}
