/**
 * The subject of an execution run (「実行の対象」, B — separating AI runs from records, PR 1):
 * what a run of 「AI の番」 works on, and whether the member may claim it now. The run service
 * (services/ai-runs.ts) asks only this; it never asks the records or the business plugins' steps
 * itself. A record's run is resolved by services/run-subjects.ts (a core step by
 * `records.aiTurnOf`, a business plugin's step `<pluginId>__<step>` by `pluginSteps.turnOf` and
 * its pin), wired in src/composition.ts; that resolver refuses any other kind (PR 2). The run's kind is stored
 * with it (`ai_runs.subject_kind`, adapters/sqlite/ai-runs.ts). A job's occurrence (B PR 5a) is another resolver
 * (services/job-runs.ts, joined by `runSubjectsByKind`)
 * behind the same port; the run's fencing, idempotency keys, failure places and the emergency
 * stop do not look at the kind (.claude/rules/ai-turns.md "Execution runs on the server").
 */
import type { AiRunSubjectKind } from '../../shared/core/ai-runs'
import type { PluginStepProcedurePin } from '../../shared/core/plugins'
import type { ActionDef, TypeDefinition } from '../../shared/core/record-types'
import type { Role } from '../../shared/core/roles'

/**
 * The kinds of subject a run can have (`AI_RUN_SUBJECT_KINDS`): `record` — what
 * `POST /ai-run-claims` claims — and `occurrence`, a job's occurrence (since B PR 3b the server's own run of a
 * placement-e job, written by services/job-occurrences.ts, never claimed: jobs.md "The runner"; since B PR 5a also a PC
 * job's run, claimed by its responsible person's app: jobs.md "The PC's claim"). Whatever belongs to
 * records (the record's 「AI の番」, record tokens, the built-in steps' route scope, the minutes'
 * read-back) is reached only by a subject whose kind is `record`.
 */
export type RunSubjectKind = AiRunSubjectKind

export interface RunSubject {
  readonly kind: RunSubjectKind
  readonly id: string
  /**
   * Only on a PC job's claim (B PR 5a-2): the check kinds the claiming app can run. Its resolver refuses an
   * occurrence whose check the app does not name (an app that cannot honour it never runs it).
   */
  readonly checks?: readonly string[]
  /** Only on a PC job's claim (B PR 5a-2): the commit the app's `new_files` check looks up to (40 / 64 hex). */
  readonly checkedCommit?: string
  /**
   * Only on a PC job's claim (stage 4-0): the occurrence kinds the claiming app runs (`time`, `event`); the resolver
   * refuses an occurrence of another kind. Absent: `time` only (every app before 4-0).
   */
  readonly kinds?: readonly string[]
  /**
   * Only on a cloud runner's claim of a continuation (クラウド実行 Level 2–3, services/jobs/cloud-runs.ts): it takes the run the
   * occurrence holds, never a new one. Any other claim of an occurrence the cloud continues is refused (`claiming`).
   */
  readonly continuing?: boolean
  /**
   * Only on 「直す」 of what the member's own earlier run of this step prepared: the record has gone on from the step's state, so
   * whose turn it is by its state is not asked; that the member reads it, it is theirs and the step is there still are.
   */
  readonly correcting?: true
}

/** The member a run is claimed for (services/access.ts `Member`). */
export interface RunSubjectMember {
  companyId: string
  userId: string
  role: Role
}

/** What a claim may start from: the procedure it is pinned to (a business plugin step's; null for a core step). */
export interface RunSubjectResolution {
  pin: PluginStepProcedurePin | null
  /** A job's occurrence (B PR 5a): the job version the run is pinned to, kept in the run's procedure. */
  job?: { id: string; version: number; fingerprint: string }
  /** An outside work's run: the business plugin and connector it runs on, kept in the run's procedure (`AiRunProcedure.uses`). */
  uses?: { pluginId: string; fingerprint: string }
}

/** A run as the subject's in-transaction hooks see it (B PR 5a). */
export interface RunSubjectLiveRun {
  id: string
  subject: RunSubject
  step: string
  userId: string
  /** The run's state after the change the hook is part of. */
  state: string
}

/** A finished run, as the subject's resolver is told of it. */
export interface RunSubjectRun {
  id: string
  subject: RunSubject
  step: string
  createdAt: string
  /** It corrected an earlier run's set (「直す」): it answers nothing that asked for the step meanwhile. */
  corrects?: true
  /** Where a finished run went (`afterFailed` only: `retry_later`, `waiting_person`, `waiting_reconcile`…). */
  state?: string
}

export type RunSubjectAnswer<Refused> = { ok: true; value: RunSubjectResolution } | Refused

/** An action on a record, as the run's write is about to do it: the labels of what it writes in free words (none: figures, days, choices). */
export interface RunWriting {
  recordId: string
  words: readonly string[]
  /** The definition in force that the write applies (it may be newer than what a plugin's package was checked against). */
  type: TypeDefinition
  action: ActionDef
}

/**
 * `Refused` is the service layer's refusal (services/outcome.ts `Refusal`): the API's answer,
 * passed through by the run service unchanged.
 */
export interface RunSubjects<Refused> {
  /**
   * Whether `step` of the subject is the member's 「AI の番」 now, and what its run is pinned to
   * (pinned now when it is the work's first run). Refused with the API's answer otherwise (not
   * found, not the AI's turn, records off, the procedure stopped…). Called only after the
   * emergency stop allowed the claim, before the run is made. Answered synchronously when nothing
   * has to be awaited (a core step), so the caller's check and its write stay in one synchronous
   * stretch (.claude/rules/server.md "Repository ports are synchronous").
   */
  resolve(member: RunSubjectMember, subject: RunSubject, step: string): RunSubjectAnswer<Refused> | Promise<RunSubjectAnswer<Refused>>
  /** A run finished as done (a business plugin step answers what asked for it). Errors are the caller's to swallow. */
  afterDone(member: RunSubjectMember, run: RunSubjectRun): void
  /** A run finished as failed (its step may put the subject back to 「AI の番」). Errors are the caller's to swallow. */
  afterFailed(member: RunSubjectMember, run: RunSubjectRun): void
  /**
   * In the claim's transaction, after the run was written (a new run or a re-claim): the subject takes
   * the run (a job's occurrence becomes `running` with it). A refusal rolls the whole claim back. Absent:
   * nothing to take (records).
   */
  claimed?(member: RunSubjectMember, run: RunSubjectLiveRun, asked?: RunSubject): Refused | null
  /**
   * In the claim's transaction, **before any run of the subject is looked at or changed**: the subject's refusal, if
   * any (an outside work another member took meanwhile: outside-works.md "The handover"). Synchronous, reads only.
   */
  claiming?(member: RunSubjectMember, subject: RunSubject): Refused | null
  /**
   * In the finish's transaction, after the run's next state was written: what the subject does with it
   * (a job's occurrence ends `done` / `nothing` with its one やること, or `needs_person`). `body` is the
   * finish's request. A refusal rolls the finish back. Absent: nothing (records: `afterDone` / `afterFailed`).
   */
  finishing?(member: RunSubjectMember, run: RunSubjectLiveRun, body: Record<string, unknown>): Refused | null
  /**
   * Before the finish's transaction (the run still running at the caller's generation): a refusal the finish
   * answers instead. The subject may have ended the run itself first, in its own transaction (a PC job's run
   * past its approved minutes, or whose やること cannot be made: `jobs.md` "The PC's claim"). Absent: none.
   */
  beforeFinish?(member: RunSubjectMember, run: RunSubjectLiveRun, body: Record<string, unknown>): Refused | null
  /**
   * Whether a run-bound record token of this subject's run may use this AI route now (the grant at every
   * call, B PR 5a); null = yes. Asked for every run whose kind is not `record` (a record run's built-in
   * steps have their own table); absent → every route refused.
   */
  routeRefusal?(member: RunSubjectMember, run: RunSubjectLiveRun, route: string, params: Readonly<Record<string, string | undefined>>): Refused | null
  /**
   * The records such a run is kept to, of those its member reads; null when it is not. Asked with every call, and put on
   * the member the call's services are given (routes/record-ai-auth.ts), so each read, count and link is within it.
   */
  recordsWithin?(member: RunSubjectMember, run: RunSubjectLiveRun): ReadonlySet<string> | null
  /**
   * Inside the transaction of a write the run makes, right before it (`writeFence`): the subject's refusal when the run may
   * not write now — what it began from no longer holds, or it may not write that there (`writing`). Reads only: a refusal
   * rolls the write back. Absent: nothing to ask.
   */
  writeRefusal?(member: RunSubjectMember, run: RunSubjectLiveRun, writing?: RunWriting): Refused | null
  /**
   * A renew of the run (its lease, every minute while the AI works): a refusal the renew answers instead (stage 4b-1: a PC
   * event job's run whose conditions failed — the subject ends the run itself first). Absent / null: renewed as before.
   */
  renewRefusal?(member: RunSubjectMember, run: RunSubjectLiveRun): Refused | null
  /**
   * Whether a run of this subject is a missing run for its own member now (no get, renew, finish or token binding): a job
   * occurrence's run whose occurrence this build does not show them (a later build's shape; an event occurrence of a
   * record they do not read). Absent: never hidden.
   */
  hides?(member: RunSubjectMember, run: RunSubjectLiveRun): boolean
  /**
   * Whether the run's work ends where it stands, though its record has not moved: what is left is its person's press (a
   * step with `on_sent` whose mail is prepared). Absent: a run whose record stayed is not over.
   */
  endsHere?(member: RunSubjectMember, run: RunSubjectLiveRun): boolean
  /** Whether a record token may be bound to this run at all (B PR 5a: a PC job's run); absent → only a record's run. */
  bindsTokens?(run: RunSubjectLiveRun): boolean
}
