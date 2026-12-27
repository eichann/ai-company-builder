/**
 * API contract of scheduled jobs (自動の仕事, B PR 3a, `.claude/rules/jobs.md`). Definitions and
 * approval (PR 3a); the occurrences the clock makes (PR 3b). Mounted at /api/companies/:companyId.
 *
 *   GET  /jobs                        owner/admin: every job; anyone else: the jobs they are responsible for
 *   GET  /jobs/:jobId                 the same people; with every version
 *   POST /jobs { definition }         owner/admin → 201
 *   PUT  /jobs/:jobId { definition }  owner/admin: a new version (the approved one stays)
 *   POST /jobs/:jobId/approve { version, fingerprint? }   owner/admin
 *   POST /me/jobs/:jobId/accept { version, fingerprint?, place? } the version's responsible person only (`place`: the
 *                                     deliverable place outside they chose, when the version names one)
 *   POST /jobs/:jobId/pause | resume  owner/admin; the responsible person for their own
 *   PUT  /jobs-stop { stopped }       owner/admin: 「自動の仕事をすべて止める」
 *   GET  /jobs/:jobId/occurrences     the same people as GET /jobs/:jobId: its occurrences (回), newest first (PR 3b)
 *   GET  /me/job-turns                the caller's PC-job occurrences to claim now (PR 5a)
 *   POST /job-run-claims { occurrenceId, deviceId, conversationId, checks, checkedCommit?, kinds? }   claim one (PR 5a; 503 AI_STOPPED while stopped;
 *                                     409 JOB_CHECK_NOT_SUPPORTED when `checks` — the check kinds the app runs — lacks it, 5a-2;
 *                                     409 JOB_KIND_NOT_SUPPORTED when `kinds` — the occurrence kinds it runs, absent = time — lacks it, 4-0)
 *   GET  /me/job-turns?kinds=time     (4-0) only occurrences of those kinds (absent = time)
 *   Job reads and writes take the header X-ACB-Job-Schemas (`JOB_SCHEMAS_HEADER`, 4-0): the definition schemas the
 *   caller reads; absent = schema 1 only (a newer version comes with `needsUpdate` and no definition, and is refused
 *   to approve, accept or edit from that caller: 409 JOB_NEEDS_NEWER_SCREEN).
 *   POST /jobs/:jobId/occurrences/:occurrenceId/retry                       owner/admin: 「もう一度」 (PR 5b)
 *   POST /jobs/:jobId/occurrences/:occurrenceId/operations/:key/reconcile { done }   owner/admin: an outside
 *                                     operation of its run whose result was unknown happened or not (PR 5b)
 */
import type { JobCheck, JobDefinition, JobDeliveryPlace, JobGrant, JobOccurrenceState, JobPauseReason, JobPlacement, JobProcedure, JobRetryBlock, JobState, JobStepRun, JobTrigger } from '../core/jobs'
import type { AiRunView } from './ai-runs'
import type { JobProposalState } from '../core/job-proposals'

export type { JobState } from '../core/jobs'

/** Why a job would not run now (first that applies), or null when it would. */
export type JobWaiting = 'NOT_APPROVED' | 'NOT_ACCEPTED' | 'PAUSED' | 'COMPANY_STOPPED' | null

export interface JobVersionView {
  version: number
  /** `sha256:<hex>` of the canonical definition; null whenever `definition` is hidden. */
  fingerprint: string | null
  /** `sha256:<hex>` of what the responsible person accepts (`jobConsentCanonical`); null whenever `definition` is hidden. */
  consentFingerprint: string | null
  /** null for a viewer who is not owner/admin when a place it names is not one they read now, and with `needsUpdate`. */
  definition: JobDefinition | null
  /**
   * Stage 4-0: the version is of a shape the caller did not say it can read (`JOB_SCHEMAS_HEADER`) or this server does
   * not know — answered without its definition; the screen says 「この画面では編集できません。画面を新しくしてください」.
   * Absent otherwise (and from a server before 4-0).
   */
  needsUpdate?: true
  /** The names now of the fields the definition's `siteReads` name: `<type>.<field>` → name. Only with `definition`, only when it has some. */
  fieldNames?: Record<string, string>
  createdBy: string
  createdAt: string
  approvedBy: string | null
  approvedAt: string | null
  acceptedBy: string | null
  acceptedAt: string | null
}

export interface JobView {
  id: string
  /** The newest version's name; 「自動の仕事」 for a responsible person who cannot read every place it names. */
  name: string
  state: JobState
  /** The responsible person of the newest version. */
  actingUserId: string
  latestVersion: number
  approvedVersion: number | null
  /** Whether the approved version's consent is the one the responsible person accepted. */
  accepted: boolean
  pausedReason: JobPauseReason | null
  waiting: JobWaiting
  createdBy: string
  createdAt: string
  updatedAt: string
  /**
   * When it runs (PR 4, for the screens): the approved version's trigger, else the newest version's. A
   * trigger names no place, so it is answered whenever the job is (also with `definition` hidden).
   * Absent from a server before PR 4.
   */
  trigger?: JobTrigger
  /** Stage 4-0: the version shown (approved, else newest) is of a shape the caller cannot read: no `trigger` / `placement` then. */
  needsUpdate?: true
  /** Where the version `trigger` is from runs (`e` the server, `a` the responsible person's PC). Absent before PR 4. */
  placement?: JobPlacement
  /**
   * The next slot (company time `YYYY-MM-DDTHH:MM`) of the approved version's trigger, or null (nothing
   * approved, retired, or none in the next 70 days). Paused or stopped jobs still answer it: the screen
   * says that it would not run. Absent before PR 4.
   */
  nextSlot?: string | null
  /** The newest occurrence (slot, state, code only), or null. Absent before PR 4. */
  lastOccurrence?: { dueSlot: string; state: JobOccurrenceState; outcomeCode: string | null; kind?: 'event' } | null
  /**
   * The approved version (PR 4): its responsible person and its name — 「自動の仕事」 for a non-admin who cannot
   * read every place that version names. null: none approved. Absent before PR 4.
   */
  approved?: { responsibleUserId: string; name: string } | null
  /** The newest version's consent is the accepted one: approving it runs without a new acceptance. Absent before PR 4. */
  latestConsentAccepted?: boolean
  /**
   * The caller, by the API's own rules (absent before PR 4): `named` — the newest or approved version names
   * them (they see it); `controls` — they may pause it (the approved version's responsible person);
   * `mustAccept` — the approved version names them and its consent is not accepted yet.
   */
  you?: { named: boolean; controls: boolean; mustAccept: boolean }
  /**
   * The deliverable place outside (jobs.md "A deliverable place outside"), when the approved version (else the
   * newest) names one: its kind (`label`, 「Google Drive のフォルダ」), whether the responsible person chose one when
   * accepting (`chosen`) and whether it is usable now (`usable`: false once a folder pick's 90 days are over — they
   * choose it again with 「受け取る」). `name` / `expiresAt` only for the responsible person themself (the place is
   * their own pick), null for anyone else. null: none. Absent from an older server.
   */
  deliverTo?: { connector: string; kind: string; label: string; chosen: boolean; usable: boolean; name: string | null; expiresAt: string | null } | null
  /**
   * Stage 4a, owner decision ①: an event job whose chain of watched records stopped — why, in the viewer's own words (a
   * record-side cause in full only when they read that record now). null: not stopped (or not an event job). Absent
   * from an older server. The responsible person chooses the next watched やること (`POST /me/jobs/:jobId/watch`).
   * Stage 4b-0.2 (D7 = A): null for anyone but the responsible person who does not read the stop's record now.
   */
  chainStopped?: { why: string } | null
  /**
   * Member proposals (jobs.md "Member proposals"): the proposal this job came from — who proposed it (stored, never
   * derived from the responsible person), the version they submitted (versions after it are an owner / admin's edits), its
   * state and, when returned, the fixed reason code. null: a job an owner / admin made. Absent from an older server.
   */
  proposal?: JobProposalSummary | null
  /** Present on GET /jobs/:jobId (newest first). */
  versions?: JobVersionView[]
}

export interface JobProposalSummary {
  id: string
  proposerId: string
  submittedVersion: number
  state: JobProposalState
  returnReason: string | null
}

export interface JobList {
  /** 「自動の仕事をすべて止める」 is on. */
  stopped: boolean
  /** Owner/admin may create, edit, approve and stop. */
  canManage: boolean
  jobs: JobView[]
}

/** One occurrence (回) of a job (`GET /jobs/:jobId/occurrences`): slots, states and codes only. */
export interface JobOccurrenceView {
  id: string
  /** The approved version it was made for (its run is pinned to it). */
  jobVersion: number
  /**
   * Company time, `YYYY-MM-DDTHH:MM`: the slot; for an event occurrence (`kind: 'event'`, stage 4a) the time of its
   * event in company time — never its delivery number (owner memo §11: no answer carries it).
   */
  dueSlot: string
  timeZone: string
  dueAt: string
  expiresAt: string
  state: JobOccurrenceState
  /** Why it ended as it did (`JOB_OUTCOME_CODES`), or null. */
  outcomeCode: string | null
  /** Whether a run did its work (state `done`). */
  ran: boolean
  updatedAt: string
  /**
   * Stage 4a: `event` for an occurrence made by a record's event (absent for a time slot, and from an older server).
   * Shown only to someone who reads that record now (owners and admins included); for anyone else it does not exist.
   */
  kind?: 'event'
  /**
   * 「もう一度」 (PR 5b), answered to owners / admins only (absent for anyone else, and from an older server): `retries`
   * how often it was sent back, `retriedBy` / `retriedAt` the last press; `retry` only on a `needs_person` /
   * `expired` occurrence — whether the button works now, else why not (`JOB_RETRY_BLOCKS`); `unknownOperations` the
   * outside operations of its run whose result nobody confirmed yet (kinds and keys only), to reconcile first;
   * `updatedAt` goes back as the press's `seen` (absent from an older server).
   */
  retries?: number
  retriedBy?: string | null
  retriedAt?: string | null
  retry?: { allowed: true } | { allowed: false; why: JobRetryBlock }
  unknownOperations?: Array<{ key: string; kind: string; updatedAt?: string }>
  /** What its earlier runs are known to have made outside (kinds and counts only: the things are the responsible person's). */
  madeBefore?: Array<{ kind: string; count: number }>
}

/**
 * `GET /me/job-occurrences` (stage 4b-1, owner memo 「段4b 設計メモ」 D11): an event occurrence run by the PC that the
 * caller ran as its pinned version's responsible person — also after the job was handed to someone else — while they
 * read its record. `jobId` to press on it (`…/occurrences/:id/retry | …/reconcile`), `name` the name of the version they
 * ran (「自動の仕事」 when it names a place they cannot read now); never the job's newer versions. The 「もう一度」 fields
 * are those their rights cover.
 */
export interface MyJobOccurrenceView extends JobOccurrenceView {
  jobId: string
  name: string
  /**
   * A set watch's judgement (4b-4 PR3), only on the responsible person's own view while the occurrence is theirs to see (I8):
   * fixed kinds only — never a quote, a title or a company's name (those stay on the PC). Absent: not a set watch, no judgement
   * yet, an older server.
   */
  report?: JobSetReportView
}

/** A set watch's judgement as its responsible person sees it (`GET /me/job-occurrences`), with the corrections they kept. */
export interface JobSetReportView {
  decision: 'proceed' | 'decline' | 'ask' | 'gate_failed'
  /** One of the pinned Skill's reason codes, or `GATE_UNAVAILABLE` (ACB's own). */
  reason: string
  /** 0–1 in hundredths; null for `gate_failed`. */
  confidence: number | null
  unconfirmed: string[]
  /** How many update proposals the run left (0–20; 4b-4 PR3b). Absent: an older server (read as 0). */
  updates?: number
  feedback: Array<'made_anyway' | 'too_early' | 'went_ahead'>
}

/** An outside operation an earlier run of the occurrence is known to have done: its kind and what it made (no body). */
export interface JobMadeBefore {
  kind: string
  ref: { kind: string; id: string } | null
  /**
   * Only in the responsible person's own turn (`JobTurnView.madeBefore`), never in an owner / admin's view: the file
   * this thing is in the job's deliverable place now, as the place's connector resolves `ref` (a Drive put's receipt →
   * the Drive file id and the name it was put with), so the run can update that same file. Absent: not a file there
   * (another kind, a receipt of another folder, an older server).
   */
  file?: { id: string; name: string }
}

/** `POST /jobs/:jobId/occurrences/:occurrenceId/retry` (PR 5b): the occurrence back to `due`, with its new deadline. */
export interface JobRetryResult {
  occurrence: JobOccurrenceView
}

/**
 * One occurrence of a PC job (placement `a`) the caller may claim now (`GET /me/job-turns`, B PR 5a): only the
 * approved version's responsible person gets it, and only while the job runs as pinned (active, accepted, not
 * stopped, their rights covering every place it names). What their app needs to run it: the check (and since
 * when a file counts as new — the previous occurrence that ran, else the approval), the pinned procedure and
 * the grant. Its places are theirs to read (else it is not listed).
 */
export interface JobTurnView {
  /** クラウド実行 Level 2–3: an `auto` job's turn — its run confirms steps (`job_step`) and may be handed to the cloud. */
  cloudContinue?: true
  occurrenceId: string
  jobId: string
  jobVersion: number
  /** The approved version's fingerprint (`sha256:<hex>`). */
  fingerprint: string
  /** The job's name by the usual rule (「自動の仕事」 when the newest version names a place they cannot read). */
  name: string
  dueSlot: string
  dueAt: string
  expiresAt: string
  /** `due`, or `running` when its run may be claimed again (the lease ran out, retried later). */
  state: 'due' | 'running'
  /**
   * Stage 4b-1: `event` for an event occurrence run by the PC (schema 3) — its `dueSlot` is the event's time — with the
   * record the event happened to (`source`, a record the responsible person reads now). Absent: a time slot.
   */
  kind?: 'event'
  /** The record the event happened to; a set watch's (4b-4 PR2) also the meeting it was made for — the minutes its run may read. */
  source?: { recordId: string; meetingId?: string }
  check: JobCheck
  /** ISO instant: a file changed after it is new for `new_files`. */
  checkSince: string
  /**
   * ISO instant where the check stops (B PR 5a-2): the occurrence's own `dueAt` (later things are the next
   * occurrence's), or what its first claim fixed. Absent from a server before 5a-2.
   */
  checkUntil?: string
  /**
   * A `new_files` check in the shared folder (B PR 5a-2): the commit the previous occurrence that ran looked up to
   * (files added after it are new, whatever their commits' dates), and the commit this occurrence's first claim named
   * (a re-claim looks up to the same). null: none known — the dates decide.
   */
  sinceCommit?: string | null
  checkedCommit?: string | null
  /** The procedure the run follows; absent for a business plugin's step started by `when:` (schema 7: `step`). */
  procedure?: JobProcedure
  /**
   * A business plugin's step started by `when:` (schema 7): which step, its procedure pinned by content and what its run may
   * do — the app reads the step's file from the installed plugin and checks its fingerprint before the AI starts. Only to an
   * app that names `plugin_step`.
   */
  step?: JobStepRun & { version: string; file: string }
  grant: JobGrant
  /**
   * The deliverable place outside the responsible person chose (`grant.deliverTo` with its `ref`): the one place
   * the run may put into (the connector's route checks it at every call). Absent: none.
   */
  deliverTo?: JobDeliveryPlace
  /**
   * How often an owner / admin sent this occurrence back with 「もう一度」 (PR 5b; absent: never, or an older server).
   * The app counts its own attempts per occurrence and press, so a press is tried again the same day.
   */
  retries?: number
  /**
   * After a 「もう一度」: what the occurrence's earlier runs are known to have made outside (a mail draft, a Drive put),
   * so the AI does not make it again blindly. Absent: nothing, or never pressed.
   */
  madeBefore?: JobMadeBefore[]
  /** How many there are in all when `madeBefore` names only the first `JOB_MADE_BEFORE_LISTED`. */
  madeBeforeTotal?: number
  /**
   * Only in a claim's answer, for a `new_meetings` check (B PR 5a-2): the meetings it found (≤ 10, oldest
   * first) — the only ones whose minutes the run may read. Empty: the run finishes `nothing`.
   */
  meetings?: JobMeetingView[]
}

/** A meeting a `new_meetings` check found: its record id, its title (outside text: the calendar's) and its time. */
export interface JobMeetingView {
  id: string
  title: string
  at: string
}

/**
 * `POST /job-run-claims { occurrenceId, deviceId, conversationId, checks }` (B PR 5a): the run (`AiRunView`, step
 * `job-procedure`, subject kind `occurrence`) and the turn it runs. Then, as for any run: renew, finish
 * (`{ generation, outcome, failure?, jobResult? }` — `jobResult` `'nothing'` or `{ title, summary? }` on `done`).
 */
export interface JobRunClaim {
  run: AiRunView
  created: boolean
  turn: JobTurnView
}
