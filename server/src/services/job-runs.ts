/**
 * A PC job's runs (自動の仕事, placement `a`, B PR 5a, `.claude/rules/jobs.md` "The PC's claim"). The AI runs
 * only on the responsible person's PC; the server lists what is theirs to claim, keeps the run (the same
 * execution-run core as 「AI の番」, `services/ai-runs.ts`, subject kind `occurrence`) and checks the job's
 * grant at every call of the run's token (design memo §4-2).
 *
 * - **Whose turn** (`GET /me/job-turns`, the claim's `resolve`): an occurrence of a placement-`a` job, `due` (or
 *   `running` with its run claimable again), not expired, the company's jobs not stopped, the job `active`,
 *   the occurrence's version still the approved one and accepted, the caller **that version's responsible
 *   person** (anyone else, another company's id or a server job's occurrence: the one 404 `JOB_NOT_FOUND`), their
 *   rights still covering every place it names, not absent that day, and a shelf Skill's pinned version still
 *   there, and (B PR 5a-2) its check among those the claiming app says it runs (`JOB_CHECK_NOT_SUPPORTED`). The
 *   claim's answer carries the meetings a `new_meetings` check finds (`meetingsFor`), the only minutes its run
 *   may read. The claim's refusals that tell something changed also write it (the rights lost → the job paused
 *   `OWNER_RIGHTS_CHANGED` + `job_paused` and the occurrence held, as the server's runner does; absent →
 *   skipped and told; another version approved → held); the list only leaves such an occurrence out.
 * - **The run takes the occurrence** (`claimed`, in the claim's transaction): `due` → `running` with the run.
 * - **Every call** (`routeRefusal`, asked by the record-token guard for every route of the run's token, whatever
 *   build calls): the run still holds the occurrence, the job still runnable as above, the responsible person's
 *   rights now (lost → paused + told + held, and refused), and the route within the pinned grant
 *   (`jobRunRouteAllowed`: never a create, an action, a plugin's call or a connector's read). 403 `NOT_IN_STEP`,
 *   naming nothing.
 * - **The finish** (`finishing`, in the finish's transaction): done → `nothing` (`jobResult: 'nothing'`) or the one
 *   やること (owner-only for the responsible person, id from the occurrence, operation key `create_task`) and
 *   `done` — re-checked first: a job no longer runnable makes nothing and holds the occurrence; a run that went
 *   to a person (`waiting_person` / `waiting_setup`) → `needs_person` `RUN_FAILED`, told. A temporary failure or
 *   an unknown outside result leaves it `running`: the run's own semantics (retried later, reconciled). The
 *   やること is checked first (`beforeFinish`): refused (records off…) → the run ended, `needs_person`, told.
 * - **The approved minutes are a hard deadline** from the run's first claim (`pcRunDeadlineMs`, never moved by a
 *   renew or a re-claim): after it a call, the finish, a re-claim or the clock ends the run and makes the
 *   occurrence `needs_person` `TIME_LIMIT`, told. A pause or the company's stop holds a running occurrence and
 *   ends its run (`holdDue` → `endPcRun`), so nothing comes back after a resume.
 */
import {
  JOB_ACTOR, JOB_CLOUD_STEP, JOB_MINUTES_ROUTE, JOB_TASK_SUMMARY_MAX, JOB_MADE_BEFORE_LISTED, JOB_PC_STEP, isAutoJob, jobRunsOnStep, jobStepPlacement, JOB_SET_CHECK_KIND, JOB_STEP_CHECK_KIND, isOccurrenceId, jobOccurrenceKind, jobRunRouteAllowed, jobStepRouteAllowed, occurrenceTaskId, parseJobRunResult,
  parseJobSetReport, storedJobDefinition,
  type JobDefinition, type JobDeliveryPlace, type JobOccurrenceState, type JobOutcomeCode,
} from '../../shared/core/jobs'
import type { JobMadeBefore, JobMeetingView, JobTurnView } from '../../shared/types/jobs'
import { CLOUD_CONTINUE_MIN_LEFT_MS, JOB_STEP_KEY_RE, JOB_STEP_NOTE_MAX, JOB_STEPS_MAX, isCloudDevice } from '../../shared/core/cloud-continue'
import type { JobRunStepRepository } from '../ports/job-run-steps'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { JobOccurrenceRow, JobRow, JobVersionRow } from '../ports/jobs'
import type { RunSubjectLiveRun, RunSubjectMember, RunSubjects } from '../ports/run-subjects'
import type { Transactions } from '../ports/transactions'
import type { Member } from './access'
import { endPcRun, isEventPcOccurrence, pcRunDeadlineMs, type JobOccurrences } from './job-occurrences'
import { heldAt, nextRun } from '../../shared/core/ai-run-machine'
import { eventShown, shownSlot } from './job-events'
import { madeBefore } from './job-retry'
import { isSetWatchOccurrence, setWatchAppLock, setWatchMakesTask, setWatchTaskInput } from './job-set-watch'
import { isStepEventDefinition, stepAppLocks } from './job-step-events'
import type { JobService } from './jobs'
import { notInStep } from './not-in-step'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import type { ServiceCreateInput, ServiceRecordWriter } from './record-engine'
import type { ConcernedReading } from './record-access'
import { runRefReader } from './run-refs'

export interface JobRunDeps {
  /** A business plugin's step started by `when:` (schema 7, services/jobs/step-jobs.ts): its step now, or null (may not run now). */
  timedSteps?: {
    stepNow(companyId: string, definition: JobDefinition): unknown
    /** Where its procedure's text is now (the installed version and file); null when it may not run. */
    procedureOf?(companyId: string, definition: JobDefinition): { version: string; file: string } | null
  }
  companyData: CompanyDataSource
  /** Who reads an approval request or a draft (record-access.ts): what earlier runs made is shown by it. */
  concerned?: ConcernedReading
  transactions: Transactions
  clock: Clock
  ids: Pick<IdGenerator, 'newId'>
  jobs: Pick<JobService, 'runnerRefusal' | 'pauseBySystem' | 'pinnedSkillKept' | 'nameOf'>
  notices: Pick<JobOccurrences, 'writeNotice' | 'tell'>
  /**
   * Event occurrences run by the PC (schema 3, stage 4b-1): their conditions (`eventCondition`), ending one whose condition
   * failed (`endEvent`), and what its end does to its watch (`eventEnded`) — the occurrences' service (bound late).
   * Absent → no event occurrence is ever the PC's to run (fails closed).
   */
  eventRuns?: Pick<JobOccurrences, 'eventCondition' | 'endEvent' | 'eventEnded'>
  writer: Pick<ServiceRecordWriter, 'check' | 'create'>
  /** 「画面に出す物」 (F20, record-switch-work.ts `stops`): this job's やること does not run for its responsible person now. Absent → runs. */
  tasksStopFor?: (companyId: string, userId: string, jobId: string) => boolean
  /**
   * The meetings the member attended with a time in [since, until), oldest first (`minutes.attendedSince`:
   * people-only lists, what they read now). Absent: none (a `new_meetings` check then finds nothing).
   */
  meetings?: (member: Member, since: string, until: string, limit: number) => Array<JobMeetingView & { arrivedAt: string }>
  /**
   * A deliverable place outside (jobs.md "A deliverable place outside"), answered by its connector (composition):
   * `live` — the responsible person's own place is usable now (a Drive folder pick within its 90 days);
   * `linkToTask` — after a run finished done, what it put there linked to the occurrence's やること (the
   * connector's receipts of that run; a refusal is logged, never fails anything). Absent → no place is usable.
   */
  places?: {
    live(companyId: string, userId: string, place: JobDeliveryPlace): boolean
    linkToTask(member: Member, place: JobDeliveryPlace, runId: string, recordId: string): void
    /**
     * After 「もう一度」: the file in the chosen place that something an earlier run of the occurrence made is
     * (`ref`, the run operation's reference: a Drive put's receipt → `{ id: <Drive file id>, name }`), only when the
     * receipt is the member's own, done, written by one of `runIds` (the occurrence's runs) and put into the place
     * chosen now — or null. Absent → none resolved (the turn names the ref only).
     */
    madeFile?(member: Member, place: JobDeliveryPlace, ref: { kind: string; id: string }, runIds: ReadonlySet<string>): { id: string; name: string } | null
  }
  /** A run's confirmed steps (クラウド実行 Level 2–3). Absent → no step is ever kept (and none read back). */
  steps?: JobRunStepRepository
  /**
   * Whether the cloud is continuing the occurrence's run now (an open continuation delivery, cloud-dispatch.ts): no PC claims
   * it meanwhile (it is not listed either). Absent → never.
   */
  continuing?: (companyId: string, occurrenceId: string) => boolean
}

/** A confirmed step, as a continuation reads it back (and the step route answers). */
export interface JobRunStepView { key: string; note: string }

/** At most this many meetings a `new_meetings` check hands one run (the oldest first; the next occurrence takes the rest). */
export const JOB_MEETINGS_PER_RUN = 10

const NOT_FOUND = () => refuse('not-found', '自動の仕事が見つかりません。', { code: 'JOB_NOT_FOUND' })
const conflict = (code: string, error: string, extra: Record<string, unknown> = {}) => refuse('conflict', error, { code, ...extra })
const GONE = () => conflict('JOB_TURN_GONE', 'この回はもう動かせません。')
const REFUSALS: Record<string, () => Refusal> = {
  EXPIRED: () => conflict('JOB_TURN_EXPIRED', 'この回は期限が過ぎました。'),
  COMPANY_STOPPED: () => conflict('JOB_STOPPED', '自動の仕事はすべて止められています。'),
  JOB_PAUSED: () => conflict('JOB_PAUSED', 'この自動の仕事は止まっています。'),
  JOB_VERSION_CHANGED: () => conflict('JOB_VERSION_CHANGED', '別の版が承認されたため、この回は動かせません。'),
  NOT_ACCEPTED: () => conflict('JOB_NOT_ACCEPTED', '受け取る前の自動の仕事は動かせません。'),
  OWNER_RIGHTS_CHANGED: () => conflict('JOB_GRANT_EXCEEDS', '責任者の今の権限では、この仕事の範囲に足りません。範囲か責任者を見直してください。'),
  OWNER_ABSENT: () => conflict('JOB_OWNER_ABSENT', '不在の日のため、この回は見送りました。'),
  RECORD_SWITCH_OFF: () => conflict('JOB_RECORD_SWITCH_OFF', '責任者が「画面に出す物」でやることをオフにしているため、この回は見送りました。'),
  SKILL_MISSING: () => conflict('JOB_SKILL_MISSING', '手順の Skill が、承認された版のまま見つかりません。'),
  TIME_LIMIT: () => conflict('JOB_TIME_LIMIT', '承認された時間を過ぎたため、この回は AI を止めました。人が確かめる必要があります。'),
  EARLIER_RUNNING: () => conflict('JOB_EARLIER_RUNNING', '前の回がまだ動いているため、この回は終わるまで待ちます。'),
  // A business plugin's step started by `when:` that may not run now (the plugin off or stopped, its step or procedure no
  // longer the one accepted): nothing is written — it runs again once the plugin is back, or expires as missed.
  STEP_UNAVAILABLE: () => conflict('JOB_STEP_UNAVAILABLE', '業務プラグインが止まっているか、手順が変わったため、この回は動かせません。'),
  PLACE_NOT_USABLE: () => conflict('JOB_PLACE_NOT_USABLE', 'できたものを置く先が使えなくなっています（使える期間が過ぎたか、消されました）。責任者が「受け取る」から選び直してください。'),
}
/** The claiming app cannot run this occurrence's check (an older app, or one that does not know a newer check). */
const CHECK_NOT_SUPPORTED = () => conflict('JOB_CHECK_NOT_SUPPORTED', 'このアプリでは、この自動の仕事を動かせません。アプリを新しくしてください。')
/** The claiming app does not run this occurrence's kind (stage 4-0: an app before event-triggered jobs claims time occurrences only). */
const KIND_NOT_SUPPORTED = () => conflict('JOB_KIND_NOT_SUPPORTED', 'このアプリでは、この自動の仕事を動かせません。アプリを新しくしてください。')
/** How many of a company's waiting occurrences the turn list looks at (at most one `due` per job). */
const TURN_SCAN_LIMIT = 10_000

/** The stored definition, or null for a shape this build does not know (jobs.md "Shapes this build does not know"): never run. */
const definitionOf = (v: JobVersionRow): JobDefinition | null => storedJobDefinition(v)

/** Why an occurrence is not the caller's to run now (a short reason; `null`: it is). `EVENT`: an event condition failed (`code`). */
type Why = keyof typeof REFUSALS | 'GONE' | 'EVENT'

/**
 * `event`: an event occurrence run by the PC (schema 3, stage 4b-1) — its conditions are the source record's too. `setWatch`: one
 * of a set watch (schema 5, 4b-4) — its finish is a judgement (`parseJobSetReport`), never a title.
 */
interface Found { handle: CompanyData; occ: JobOccurrenceRow; job: JobRow; version: JobVersionRow; definition: JobDefinition; event: boolean; setWatch: boolean }

/** An event condition that failed, as a claim, a call, a renew or a finish answers it (409; the app stops its AI on it). */
const EVENT_ENDED = (code: JobOutcomeCode) => conflict('JOB_EVENT_ENDED', 'この回は続けられなくなったため、終わりました。', { reason: code })

export function createJobRuns(deps: JobRunDeps) {
  const { companyData, transactions, clock } = deps
  /** The members a finish told (pushed once its transaction is over: `afterDone` / `afterFailed`). */
  const toTell = new Map<string, { companyId: string; userIds: string[] }>()

  /**
   * The occurrence when it is a PC job's and the member is its version's responsible person; null for anything
   * else (another member's, another company's, a server job's, an id that is no occurrence): the one 404.
   */
  function own(member: RunSubjectMember, occurrenceId: string, step: string = JOB_PC_STEP): Found | null {
    if (!isOccurrenceId(occurrenceId)) return null
    const handle = companyData.forCompany(member.companyId)
    const occ = handle.jobs.occurrence(occurrenceId)
    if (!occ) return null
    const job = handle.jobs.find(occ.jobId)
    const version = handle.jobs.version(occ.jobId, occ.jobVersion)
    if (!job || !version || version.actingUserId !== member.userId) return null
    const definition = definitionOf(version)
    // A shape this build does not know is nobody's turn here: never listed, claimed or run (the one 404).
    // The step names where it runs (the PC's step a placement-`a` or `auto` job — the cloud continues an `auto` one under the
    // same step —, the cloud's a `cloud` one): never the other's.
    // A schema-7 job runs a business plugin's step (`plugin_step`): the claim and every call ask its step (`timedSteps.stepNow`).
    if (definition === null || !jobRunsOnStep(definition.placement, step) || (definition.run.kind !== 'procedure' && definition.run.kind !== 'plugin_step')) return null
    // An event occurrence is the PC's only as schema 3 pins it (stage 4b-1: its source-record check), and only while the
    // conditions can be checked here (`eventRuns`); one of 4a (the server's operation) never reaches here (placement `e`).
    const event = occ.eventRecordId !== null && occ.eventRecordId !== undefined
    if (event && (!isEventPcOccurrence(occ, definition) || !deps.eventRuns)) return null
    if (!event && occ.dueSlot.startsWith('ev:')) return null
    return { handle, occ, job, version, definition, event, setWatch: event && isSetWatchOccurrence(occ, definition) }
  }

  /** The locks an app names, every one, to be listed or handed this definition's turn (none: any app that runs its check). */
  const appLocks = (definition: JobDefinition): string[] => [...[setWatchAppLock(definition)].filter(l => l !== null), ...stepAppLocks(definition)]

  /** Whether the member may see the occurrence at all (⑥): an event one only while they read its record now. */
  const seen = (member: RunSubjectMember, f: Found): boolean => !f.event || eventShown(f.handle, member, f.occ)

  /** The event conditions now (stage 4b-1), or null: `absentToo` before a run starts (D5). */
  const eventWhy = (f: Found, absentToo: boolean): JobOutcomeCode | null =>
    deps.eventRuns ? deps.eventRuns.eventCondition(f.handle, f.occ, absentToo) : 'JOB_VERSION_CHANGED'

  /** Whether the job may still run this occurrence's version now (the claim, every call and the finish ask). */
  function runnable(f: Found): Why | null {
    if (f.handle.jobs.stopped()) return 'COMPANY_STOPPED'
    if (f.job.state !== 'active') return 'JOB_PAUSED'
    if (f.job.approvedVersion !== f.occ.jobVersion) return 'JOB_VERSION_CHANGED'
    if (f.job.acceptedConsent === null || f.job.acceptedConsent !== f.version.consentFingerprint) return 'NOT_ACCEPTED'
    // The responsible person's rights now, with the pinned version (rules, groups, 所属, private folders, role).
    if (deps.jobs.runnerRefusal(f.handle.companyId, f.version) !== null) return 'OWNER_RIGHTS_CHANGED'
    // A timed plugin step's: the plugin on, its step and procedure still the accepted ones (asked live, never stored).
    if (f.definition.run.kind === 'plugin_step' && !deps.timedSteps?.stepNow(f.handle.companyId, f.definition)) return 'STEP_UNAVAILABLE'
    return null
  }

  /**
   * A step started by a meeting's minutes (2c) whose plugin is off or stopped, or whose step or procedure changed: refused as a
   * timed step's (`STEP_UNAVAILABLE`, nothing stored), at the claim, every call and the renew — never only at the scan.
   */
  const stepEventGone = (f: Found): boolean =>
    isStepEventDefinition(f.definition) && !deps.timedSteps?.stepNow(f.handle.companyId, f.definition)

  /** A running occurrence's run is past its hard deadline (first claim + the approved minutes, `pcRunDeadlineMs`). */
  function overdue(f: Found, nowMs: number): boolean {
    const run = f.occ.state === 'running' && f.occ.runId ? f.handle.aiRuns.byId(f.occ.runId) : null
    return run !== null && nowMs >= pcRunDeadlineMs(run, f.definition)
  }

  /** Whose turn: everything a claim needs, without changing anything. */
  function whyNot(f: Found, nowMs: number): { why: Why; code?: JobOutcomeCode } | null {
    if (f.occ.state !== 'due' && f.occ.state !== 'running') return { why: 'GONE' }
    // An earlier occurrence of the job still running (a 「もう一度」, or a run held past the next slot): this one waits,
    // so the two never run side by side — its check starts where the earlier one stops, once it has (nothing written).
    // An event occurrence (stage 4b-1) waits while **any other** occurrence of the job runs — every one, no limit and no
    // slot order (an `ev:` slot is a delivery number, never a time to compare as text); itself is never counted.
    if (f.occ.state === 'due' && (f.event
      ? f.handle.jobs.otherRunning(f.job.id, f.occ.id)
      : f.handle.jobs.occurrences(f.job.id, 50).some(o => o.dueSlot < f.occ.dueSlot && o.state === 'running'))) return { why: 'EARLIER_RUNNING' }
    if (overdue(f, nowMs)) return { why: 'TIME_LIMIT' }
    if (nowMs >= Date.parse(f.occ.expiresAt)) return { why: 'EXPIRED' }
    if (f.event) {
      // C1–C9 (and D5 before it starts), the source record's included: never the time job's pause for lost rights (⑥).
      const code = eventWhy(f, f.occ.state === 'due')
      if (code) return { why: 'EVENT', code }
      if (stepEventGone(f)) return { why: 'STEP_UNAVAILABLE' }
    } else {
      const why = runnable(f)
      if (why) return { why }
    }
    const day = f.occ.dueSlot.slice(0, 10)
    // D5: nobody runs it for them — and an absent person's own PC does not either (as the server's runner). An event
    // occurrence's day is its event's (checked with its conditions above): never the `ev:` slot read as a date.
    if (!f.event && f.occ.state === 'due' && f.handle.tasks.absencesFrom(day).some(a => a.userId === f.definition.actingUser && a.from <= day && day <= a.until)) return { why: 'OWNER_ABSENT' }
    // 「画面に出す物」 (F20): before a time occurrence starts, as the absence (an event one asks it with its conditions above).
    if (!f.event && f.occ.state === 'due' && deps.tasksStopFor?.(f.handle.companyId, f.definition.actingUser, f.job.id)) return { why: 'RECORD_SWITCH_OFF' }
    if (!deps.jobs.pinnedSkillKept(f.handle.companyId, f.version)) return { why: 'SKILL_MISSING' }
    // A deliverable place outside: the one the responsible person chose must still be usable (decision: an expired
    // Drive folder pick is never renewed by itself — the occurrence goes to a person, who chooses it again).
    if (f.definition.grant.deliverTo) {
      const place = placeOf(f)
      if (!place || !deps.places?.live(f.handle.companyId, f.definition.actingUser, place)) return { why: 'PLACE_NOT_USABLE' }
    }
    return null
  }

  /** Whether the job still runs this occurrence now (every call, the finish, the place): its event conditions, or the time job's. */
  function stillRuns(f: Found): { why: Why; code?: JobOutcomeCode } | null {
    if (f.event) {
      const code = eventWhy(f, false)
      if (code) return { why: 'EVENT', code }
      return stepEventGone(f) ? { why: 'STEP_UNAVAILABLE' } : null
    }
    const why = runnable(f)
    return why ? { why } : null
  }

  /** The place the responsible person chose for this version's deliverables (its connector and kind), or null. */
  function placeOf(f: Found): JobDeliveryPlace | null {
    const wanted = f.definition.grant.deliverTo
    const chosen = f.job.acceptedPlace
    return wanted && chosen && chosen.connector === wanted.connector && chosen.kind === wanted.kind ? chosen : null
  }

  /** Move the occurrence and say why, in its own transaction (or the caller's); the members told. */
  /** null: it was no longer in `from` (nothing moved, nothing told — and an event occurrence's chain is not stopped for it). */
  function end(f: Found, from: JobOccurrenceState[], to: JobOccurrenceState, code: JobOutcomeCode, notice: 'job_skipped' | 'job_failed' | null): string[] | null {
    if (!f.handle.jobs.moveOccurrence(f.occ.id, from, to, { outcomeCode: code }, clock.now())) return null
    return notice ? deps.notices.writeNotice(f.handle.companyId, notice, f.occ) : []
  }

  /**
   * What the server writes when a claim or a call finds the job no longer runnable as pinned (as its own
   * runner does, jobs.md "The runner"): the rights lost → the occurrence held and the job paused, owners /
   * admins told (`job_paused`); absent → skipped and told; another version approved → held; past the run's
   * hard deadline → `needs_person` `TIME_LIMIT`, told. A running occurrence's run is ended with it (`endPcRun`).
   */
  function record(f: Found, why: Why, code?: JobOutcomeCode): void {
    // An event occurrence (stage 4b-1): a failed condition ends it (and its run) by the event rules; the deadline as any.
    if (f.event && why === 'EVENT' && code) { deps.eventRuns?.endEvent(f.handle.companyId, f.occ.id, code); return }
    let told: string[] = []
    transactions.run(() => {
      const at = clock.now()
      if (why === 'OWNER_RIGHTS_CHANGED') {
        end(f, ['due', 'running'], 'held', 'OWNER_RIGHTS_CHANGED', null)
        if (f.occ.state === 'running') endPcRun(f.handle, f.occ.runId, 'OWNER_RIGHTS_CHANGED', at)
        deps.jobs.pauseBySystem(f.handle.companyId, f.job.id, 'OWNER_RIGHTS_CHANGED')
      } else if (why === 'TIME_LIMIT') {
        if (f.handle.jobs.moveOccurrence(f.occ.id, ['running'], 'needs_person', { outcomeCode: 'TIME_LIMIT' }, at)) {
          told = deps.notices.writeNotice(f.handle.companyId, 'job_failed', f.occ)
          endPcRun(f.handle, f.occ.runId, 'TIME_LIMIT', at)
          // An event occurrence's chain stops there (stage 4b-1).
          if (f.event) told = [...told, ...(deps.eventRuns?.eventEnded(f.handle.companyId, f.occ, null, 'TIME_LIMIT') ?? [])]
        }
      } else if (why === 'PLACE_NOT_USABLE') {
        // A person chooses the place again (「受け取る」); nothing ran, or what runs ends here.
        const moved = end(f, ['due', 'running'], 'needs_person', 'PLACE_NOT_USABLE', 'job_failed')
        if (f.occ.state === 'running') endPcRun(f.handle, f.occ.runId, 'PLACE_NOT_USABLE', at)
        // Only an occurrence that moved here stops its chain (another end got there first: its own end said so).
        if (moved !== null) told = f.event ? [...moved, ...(deps.eventRuns?.eventEnded(f.handle.companyId, f.occ, null, 'PLACE_NOT_USABLE') ?? [])] : moved
      } else if (why === 'OWNER_ABSENT') told = end(f, ['due'], 'skipped', 'OWNER_ABSENT', 'job_skipped') ?? []
      else if (why === 'RECORD_SWITCH_OFF') end(f, ['due'], 'skipped', 'RECORD_SWITCH_OFF', null)
      else if (why === 'JOB_VERSION_CHANGED') end(f, ['due'], 'held', 'JOB_VERSION_CHANGED', null)
    })
    deps.notices.tell(f.handle.companyId, told)
  }

  /**
   * Where this occurrence's check starts: where the previous one that ran (done or nothing) stopped looking
   * (`checkedUntil`, else its `dueAt` — a build before 5a-2), else the approval.
   */
  function checkSince(f: Found): string {
    // An event occurrence looks at its own record, not at a window after the previous occurrence (its event's time).
    if (f.event) return f.occ.dueAt
    const before = f.handle.jobs.occurrences(f.job.id, 50).find(o => o.dueSlot < f.occ.dueSlot && (o.state === 'done' || o.state === 'nothing'))
    return before ? (before.checkedUntil ?? before.dueAt) : (f.version.approvedAt ?? f.version.createdAt)
  }

  /** The commit the previous occurrence that ran looked up to (its `new_files` check in the shared folder), or null. */
  function sinceCommit(f: Found): string | null {
    if (f.event) return null
    const before = f.handle.jobs.occurrences(f.job.id, 50).find(o => o.dueSlot < f.occ.dueSlot && (o.state === 'done' || o.state === 'nothing'))
    return before?.checkedCommit ?? null
  }

  /**
   * Where this occurrence's check stops (B PR 5a-2): its own `dueAt` — what came after belongs to the next
   * occurrence, so an app opened late never looks at it twice — or, once claimed, what the claim stored
   * (`checkedUntil`: earlier when a meeting check found more than one run takes).
   */
  function checkUntil(f: Found, member: Member): string {
    if (f.occ.checkedUntil) return f.occ.checkedUntil
    return f.definition.check.kind === 'new_meetings' ? meetingWindow(f, member).until : f.occ.dueAt
  }

  /**
   * The meetings a `new_meetings` check finds for this occurrence (B PR 5a-2): the responsible person's own,
   * attended since `checkSince` and until now, whose title holds one of the check's words when it names any.
   * The run may read these meetings' minutes and no other (`routeRefusal`).
   */
  function meetingWindow(f: Found, member: Member): { meetings: JobMeetingView[]; until: string } {
    const check = f.definition.check
    const end = f.occ.checkedUntil ?? f.occ.dueAt
    if (check.kind !== 'new_meetings' || !deps.meetings) return { meetings: [], until: end }
    const words = check.titleWords.map(w => w.normalize('NFKC').toLowerCase())
    // The title filter before any limit: non-matching meetings never hide matching ones.
    const all = deps.meetings(member, checkSince(f), end, 10_000)
      .filter(m => words.length === 0 || words.some(w => m.title.normalize('NFKC').toLowerCase().includes(w)))
    if (all.length <= JOB_MEETINGS_PER_RUN) return { meetings: all.map(view), until: end }
    // More than one run takes: the window ends at the first meeting left over, so every meeting recorded at that
    // same moment waits for the next occurrence too (none cut off from its twin); only when the first one already
    // shares it does the window end just after it.
    const next = all[JOB_MEETINGS_PER_RUN].arrivedAt
    const until = all[0].arrivedAt < next ? next : new Date(Date.parse(next) + 1).toISOString()
    return { meetings: all.filter(m => m.arrivedAt < until).map(view), until }
  }
  const view = (m: JobMeetingView): JobMeetingView => ({ id: m.id, title: m.title, at: m.at })

  function meetingsFor(f: Found, member: Member): JobMeetingView[] {
    return meetingWindow(f, member).meetings
  }

  /** The one やること of a finish (owner-only for the responsible person: what the job read and wrote reaches nobody else). */
  function taskInput(f: Found, runId: string, result: { title: string; summary: string | null }): ServiceCreateInput {
    return {
      type: 'task', id: occurrenceTaskId(f.occ.id), title: result.title, ...(result.summary ? { summary: result.summary.slice(0, JOB_TASK_SUMMARY_MAX) } : {}),
      personalOwner: f.definition.actingUser, fields: { assignee: f.definition.actingUser },
      actor: { ...JOB_ACTOR, runId }, note: '自動の仕事から作りました',
      // D9: no notice of its own — the やること in 「あなたの番」 is the notice.
      quiet: true,
    }
  }

  /**
   * The one やること a done finish would make (checked by `beforeFinish` before anything is written), or null: `nothing`, a
   * result that does not parse (the finish answers it), a set watch's 見送る without update proposals (no やること: a notice
   * instead, `setWatchMakesTask`).
   */
  function finishTask(f: Found, runId: string, jobResult: unknown): ServiceCreateInput | null {
    if (f.setWatch) {
      const report = parseJobSetReport(jobResult, f.definition.decision)
      return report === null || !setWatchMakesTask(report) ? null : setWatchTaskInput(f.handle, f.definition, f.occ, runId, report, clock.now())
    }
    const result = parseJobRunResult(jobResult)
    return result === null || result === 'nothing' ? null : taskInput(f, runId, result)
  }

  /**
   * A set watch's done finish (4b-4 PR3, owner memo §5-1 / 付録 B), in the finish's transaction: the judgement parsed strictly
   * against the pinned definition's reasons (`parseJobSetReport`: else 400 `JOB_SET_REPORT_BAD`, the whole finish rolled back,
   * the run still running — a reason the Skill did not declare is never stored); its conditions again (a race: rolled back);
   * the judgement kept on the occurrence (`ai_job_set_reports`); then 進める / 人に聞く / 判断できなかった → the one やること with the
   * meeting's date only (`setWatchTaskInput`, the run's operation key `create_task`) — and so does 見送る with update proposals
   * (`updates` ≥ 1, PR3b: no notice, the やること's description says it) —, 見送る without any → no やること and the notice
   * `job_set_declined` to the responsible person (its words built when read, only while they read the meeting); the
   * occurrence `done`. Never `nothing`: whether it was needed is the server's to say (`JOB_EVENT_NOTHING_REFUSED`).
   */
  function finishSet(f: Found, runId: string, jobResult: unknown): Refusal | null {
    if (jobResult === 'nothing') return refuse('bad-request', 'この自動の仕事の回は「することがない」で終われません（要るかどうかはサーバーが確かめます）。', { code: 'JOB_EVENT_NOTHING_REFUSED' })
    const report = parseJobSetReport(jobResult, f.definition.decision)
    if (report === null) return refuse('bad-request', '判断の報告の形が正しくありません（理由は決められた種類から選び、文章は送らないでください）。', { code: 'JOB_SET_REPORT_BAD' })
    const code = eventWhy(f, false)
    if (code) return EVENT_ENDED(code)
    const at = clock.now()
    f.handle.jobs.insertSetReport(f.occ.id, report, at)
    if (!setWatchMakesTask(report)) {
      if (!f.handle.jobs.moveOccurrence(f.occ.id, ['running'], 'done', { outcomeCode: null }, at)) return GONE()
      const written = f.handle.notifications.insert([{
        id: deps.ids.newId(), userId: f.definition.actingUser, kind: 'job_set_declined' as const, recordId: '', recordVersion: 0, action: '',
        actorId: null, actorKind: null, dedupeKey: `job_set_declined:${f.job.id}:${f.occ.id}`, createdAt: at, readAt: null,
      }])
      if (written.length > 0) toTell.set(runId, { companyId: f.handle.companyId, userIds: [f.definition.actingUser] })
      return null
    }
    if (!f.definition.grant.creates.includes('task')) return refuse('bad-request', 'この自動の仕事はやることを作れません。', { code: 'JOB_TASK_NOT_GRANTED' })
    const runs = f.handle.aiRuns
    const key = 'create_task'
    if (!runs.operation(runId, key)) {
      runs.insertOperation({
        runId, key, fingerprint: `${f.job.id}:${f.version.version}:${f.version.fingerprint}`, kind: 'record-create', state: 'in_progress',
        generation: 1, refKind: null, refId: null, status: null, reconciledBy: null, createdAt: at, updatedAt: at,
      })
    }
    const made = deps.writer.create(f.handle.companyId, setWatchTaskInput(f.handle, f.definition, f.occ, runId, report, at))
    if (!made.ok) return refuse('conflict', 'やることを作れませんでした。', { code: made.reason === 'records-off' ? 'RECORDS_DISABLED' : 'JOB_TASK_NOT_CREATED' })
    runs.updateOperation(runId, key, ['in_progress'], { state: 'done', refKind: 'record', refId: made.record.id }, at)
    if (!f.handle.jobs.moveOccurrence(f.occ.id, ['running'], 'done', { outcomeCode: null }, at)) return GONE()
    return null
  }

  /** The run holding this occurrence now, or null (ended meanwhile, another run). */
  function held(member: RunSubjectMember, run: RunSubjectLiveRun): Found | null {
    const f = own(member, run.subject.id, run.step)
    return f && f.occ.state === 'running' && f.occ.runId === run.id ? f : null
  }

  /**
   * What earlier runs made, for the turn: the first `JOB_MADE_BEFORE_LISTED`, and how many in all when more. A thing
   * that is a file in the job's chosen place carries that file (`file`: the responsible person's own — this is their
   * turn; an owner / admin's view counts kinds only, job-retry.ts `viewOf`), so the run can update it; two puts of one
   * file (made, then updated) are one thing. Only a receipt one of this occurrence's runs wrote is a file it made (a
   * repeat answered with a consultation's receipt is not this job's file to update).
   */
  function madeBeforeOf(member: Member, f: Found): Pick<JobTurnView, 'madeBefore' | 'madeBeforeTotal'> {
    const place = placeOf(f)
    const runIds = new Set(f.handle.aiRuns.runsOf({ kind: 'occurrence', id: f.occ.id }).map(r => r.id))
    const files = new Set<string>()
    const made: JobMadeBefore[] = []
    // Each earlier output's id only while the responsible person reads it now (second authorization review #4): the
    // retried AI is told that something of that kind was made, never the id of what they lost.
    const refs = runRefReader(member, f.handle, deps.concerned)
    for (const shown of madeBefore(f.handle, f.occ.id)) {
      const m: JobMadeBefore = shown.ref && !refs.shows(shown.ref) ? { ...shown, ref: null } : shown
      const file = place && m.ref && deps.places?.madeFile ? deps.places.madeFile(member, place, m.ref, runIds) : null
      if (!file) { made.push(m); continue }
      if (files.has(file.id)) continue
      files.add(file.id)
      made.push({ ...m, file })
    }
    if (made.length === 0) return {}
    return { madeBefore: made.slice(0, JOB_MADE_BEFORE_LISTED), ...(made.length > JOB_MADE_BEFORE_LISTED ? { madeBeforeTotal: made.length } : {}) }
  }

  function stepOf(companyId: string, d: JobDefinition): Pick<JobTurnView, 'step'> {
    const at = d.run.kind === 'plugin_step' ? deps.timedSteps?.procedureOf?.(companyId, d) ?? null : null
    return d.run.kind === 'plugin_step' && at ? { step: { ...d.run, version: at.version, file: at.file } } : {}
  }

  function turnView(member: Member, f: Found): JobTurnView {
    const d = f.definition
    if (d.run.kind !== 'procedure' && d.run.kind !== 'plugin_step') throw new Error('not a PC job')
    return {
      ...(isAutoJob(d) ? { cloudContinue: true as const } : {}),
      occurrenceId: f.occ.id, jobId: f.job.id, jobVersion: f.occ.jobVersion, fingerprint: f.version.fingerprint,
      // An event occurrence's slot is its event's time in company time, never its delivery number (§11).
      name: deps.jobs.nameOf(member, f.job.id) ?? '自動の仕事', dueSlot: shownSlot(f.occ), dueAt: f.occ.dueAt, expiresAt: f.occ.expiresAt,
      // Stage 4b-1: the record the event happened to (the responsible person reads it: else it is not their turn); a set watch's
      // (4b-4 PR2) also names the meeting it was made for — the one meeting whose minutes its run may read.
      ...(f.event ? { kind: 'event' as const, source: { recordId: f.occ.eventRecordId as string, ...(f.occ.eventMeetingId ? { meetingId: f.occ.eventMeetingId } : {}) } } : {}),
      state: f.occ.state as 'due' | 'running', check: d.check, checkSince: checkSince(f), checkUntil: checkUntil(f, member),
      ...(d.check.kind === 'new_files' ? { sinceCommit: sinceCommit(f), checkedCommit: f.occ.checkedCommit ?? null } : {}),
      // A timed plugin step's: where its procedure's text is now, for the app to read and check against the fingerprint (none
      // while it may not run: the app then has no turn to run).
      ...(d.run.kind === 'procedure' ? { procedure: d.run.procedure } : stepOf(f.handle.companyId, d)), grant: d.grant,
      ...(placeOf(f) ? { deliverTo: placeOf(f) as JobDeliveryPlace } : {}),
      // 「もう一度」 (B PR 5b): the app counts its attempts per occurrence and press.
      ...(f.occ.retries ? { retries: f.occ.retries } : {}),
      // After a press: what the earlier runs already made outside, so the AI does not make it again blindly.
      ...(f.occ.retries ? madeBeforeOf(member, f) : {}),
    }
  }

  const CONTINUING = () => conflict('JOB_CONTINUING_IN_CLOUD', 'この回はクラウドで続けています。PC では動かしません。')
  const subjects: RunSubjects<Refusal> = {
    /**
     * In the claim's transaction, before any run is touched (クラウド実行 Level 2–3): while the cloud continues the occurrence
     * (an open continuation delivery) no other claim takes it — a PC that comes back reads the latest progress instead. A
     * continuation's own claim takes only the run that is there (the occurrence running it), never a new one.
     */
    claiming(member, subject) {
      if (subject.kind !== 'occurrence') return null
      if (subject.continuing) {
        const f = own(member, subject.id, JOB_PC_STEP)
        const run = f && f.occ.state === 'running' && f.occ.runId ? f.handle.aiRuns.byId(f.occ.runId) : null
        if (!f || !run || !isAutoJob(f.definition)) return GONE()
        // Too little of the approved minutes left by the time the runner claims (a slow start): not taken (Codex on #1349).
        if (pcRunDeadlineMs(run, f.definition) - clock.nowMs() < CLOUD_CONTINUE_MIN_LEFT_MS) return GONE()
        return null
      }
      return deps.continuing?.(member.companyId, subject.id) ? CONTINUING() : null
    },

    resolve(member, subject, step) {
      if (subject.kind !== 'occurrence' || jobStepPlacement(step) === null) return NOT_FOUND()
      const f = own(member, subject.id, step)
      if (!f) return NOT_FOUND()
      // An event occurrence of a record the caller cannot read now does not exist for them (⑥): the same 404, before any
      // other answer (an app of the wrong kind learns nothing either, and nothing is written for it).
      if (!seen(member, f)) {
        // The claiming app runs event occurrences: the occurrence is ended (C3), so it waits for nobody.
        const runsIt = (subject.kinds ?? ['time']).includes('event') && !!subject.checks?.includes(f.definition.check.kind)
        if (runsIt && (f.occ.state === 'due' || f.occ.state === 'running')) record(f, 'EVENT', 'EVENT_RECORD_GONE')
        return NOT_FOUND()
      }
      // An app that does not run this kind of occurrence never claims it (stage 4-0: absent = time only).
      if (!(subject.kinds ?? ['time']).includes(jobOccurrenceKind(f.occ.dueSlot))) return KIND_NOT_SUPPORTED()
      // An app that cannot run this check never claims it (B PR 5a-2); nothing is written for it.
      if (!subject.checks?.includes(f.definition.check.kind)) return CHECK_NOT_SUPPORTED()
      // The set watch's second line (4b-4 A3): only an app that names its lock (one of PR5 would run it with the first line's words).
      if (!appLocks(f.definition).every(lock => subject.checks?.includes(lock))) return CHECK_NOT_SUPPORTED()
      const found = whyNot(f, clock.nowMs())
      if (found?.why === 'GONE') return GONE()
      if (found) {
        record(f, found.why, found.code)
        return found.why === 'EVENT' ? EVENT_ENDED(found.code as JobOutcomeCode) : REFUSALS[found.why as keyof typeof REFUSALS]()
      }
      return ok({ pin: null, job: { id: f.job.id, version: f.occ.jobVersion, fingerprint: f.version.fingerprint } })
    },

    claimed(member, run, asked) {
      const f = own(member, run.subject.id, run.step)
      if (!f) return NOT_FOUND()
      // A re-claim keeps its own occurrence; a due one becomes this run's. Anything else: someone else's now.
      if (f.occ.state === 'running' && f.occ.runId === run.id) return null
      // Where its check stops is fixed now, once (the next occurrence's check starts there).
      if (!f.handle.jobs.moveOccurrence(f.occ.id, ['due'], 'running', {
        runId: run.id, outcomeCode: null, checkedUntil: checkUntil(f, member),
        checkedCommit: f.definition.check.kind === 'new_files' ? asked?.checkedCommit ?? null : null,
      }, clock.now())) return GONE()
      return null
    },

    beforeFinish(member, run, body) {
      if (jobStepPlacement(run.step) === null) return null
      const f = held(member, run)
      if (!f) return null
      // Past the hard deadline: the run ends, the occurrence needs a person, and the finish makes nothing.
      if (overdue(f, clock.nowMs())) {
        record(f, 'TIME_LIMIT')
        return REFUSALS.TIME_LIMIT()
      }
      // An event occurrence (stage 4b-1): its conditions again — failed, the run ends, nothing is made (whatever it reports).
      if (f.event) {
        const code = eventWhy(f, false)
        if (code) {
          record(f, 'EVENT', code)
          return EVENT_ENDED(code)
        }
      }
      // The one やること checked before anything is written (as the server's runner does): refused → the run
      // ended, `needs_person` with that code, told — never left running.
      const input = body.outcome === 'done' ? finishTask(f, run.id, body.jobResult) : null
      if (input === null || !f.definition.grant.creates.includes('task') || stillRuns(f)) return null
      const refused = deps.writer.check(f.handle.companyId, input)
      if (!refused) return null
      const code: JobOutcomeCode = refused.reason === 'records-off' ? 'RECORDS_OFF' : 'TASK_NOT_CREATED'
      let told: string[] = []
      transactions.run(() => {
        told = end(f, ['running'], 'needs_person', code, 'job_failed') ?? []
        endPcRun(f.handle, run.id, code, clock.now())
        if (f.event) told = [...told, ...(deps.eventRuns?.eventEnded(f.handle.companyId, f.occ, null, code) ?? [])]
      })
      deps.notices.tell(f.handle.companyId, told)
      return refuse('conflict', 'やることを作れませんでした。人が確かめる必要があります。', { code: code === 'RECORDS_OFF' ? 'RECORDS_DISABLED' : 'JOB_TASK_NOT_CREATED' })
    },

    finishing(member, run, body) {
      if (jobStepPlacement(run.step) === null) return null
      // Ended meanwhile (held by a pause found at a call, expired): the run's finish is all that is left.
      const f = held(member, run)
      if (!f) return null
      if (run.state === 'waiting_person' || run.state === 'waiting_setup') {
        const told = end(f, ['running'], 'needs_person', 'RUN_FAILED', 'job_failed')
        // An event occurrence ended without its やること: its chain stops (stage 4b-1) — only when it moved here.
        const stopped = f.event && told !== null ? deps.eventRuns?.eventEnded(f.handle.companyId, f.occ, null, 'RUN_FAILED') ?? [] : []
        toTell.set(run.id, { companyId: f.handle.companyId, userIds: [...(told ?? []), ...stopped] })
        return null
      }
      if (run.state !== 'done') return null
      // A set watch's run (4b-4 PR3) reports a judgement of fixed kinds, never a title or a text (I6).
      if (f.setWatch) return finishSet(f, run.id, body.jobResult)
      const result = parseJobRunResult(body.jobResult)
      if (result === null) return refuse('bad-request', 'jobResult is "nothing" or { title, summary? }', { code: 'JOB_RESULT_REQUIRED' })
      // An event occurrence (stage 4b-1): whether it is still needed is the server's conditions' to say, never the AI's —
      // `nothing` is refused and the whole finish rolls back (the run stays running, as for a missing result).
      if (f.event && result === 'nothing' && !isStepEventDefinition(f.definition)) return refuse('bad-request', 'この自動の仕事の回は「することがない」で終われません（要るかどうかはサーバーが確かめます）。', { code: 'JOB_EVENT_NOTHING_REFUSED' })
      // Checked again: what changed while it ran makes nothing (the occurrence is held with its reason). An event
      // occurrence's conditions were checked by `beforeFinish` in the same synchronous stretch: a failure here is a race —
      // the whole finish rolls back (nothing made), and the next call, renew or the clock ends it.
      if (f.event) {
        const code = eventWhy(f, false)
        if (code) return EVENT_ENDED(code)
      } else {
        const why = runnable(f)
        // A timed plugin step that may not run now stores no outcome of its own. Its finish writes nothing (what it made went
        // through its step's gate while it could), so a done finish still ends the occurrence: claimed again, it would run twice.
        if (why && why !== 'STEP_UNAVAILABLE') {
          end(f, ['running'], 'held', why as JobOutcomeCode, null)
          if (why === 'OWNER_RIGHTS_CHANGED') deps.jobs.pauseBySystem(f.handle.companyId, f.job.id, 'OWNER_RIGHTS_CHANGED')
          return null
        }
      }
      const at = clock.now()
      if (result === 'nothing') {
        f.handle.jobs.moveOccurrence(f.occ.id, ['running'], 'nothing', { outcomeCode: null }, at)
        return null
      }
      // A timed plugin step's run made what it made through its step's gate: its finish only says it is done.
      if (f.definition.run.kind === 'plugin_step') {
        if (!f.handle.jobs.moveOccurrence(f.occ.id, ['running'], 'done', { outcomeCode: null }, at)) return GONE()
        return null
      }
      if (!f.definition.grant.creates.includes('task')) return refuse('bad-request', 'この自動の仕事はやることを作れません。', { code: 'JOB_TASK_NOT_GRANTED' })
      // The one やること: its id from the occurrence (one by construction) and the run's key `create_task`.
      const runs = f.handle.aiRuns
      const key = 'create_task'
      if (!runs.operation(run.id, key)) {
        runs.insertOperation({
          runId: run.id, key, fingerprint: `${f.job.id}:${f.version.version}:${f.version.fingerprint}`, kind: 'record-create', state: 'in_progress',
          generation: 1, refKind: null, refId: null, status: null, reconciledBy: null, createdAt: at, updatedAt: at,
        })
      }
      // Checked before the transaction (`beforeFinish`); a refusal here is a race: the whole finish rolls back.
      const made = deps.writer.create(f.handle.companyId, taskInput(f, run.id, result))
      if (!made.ok) return refuse('conflict', 'やることを作れませんでした。', { code: made.reason === 'records-off' ? 'RECORDS_DISABLED' : 'JOB_TASK_NOT_CREATED' })
      runs.updateOperation(run.id, key, ['in_progress'], { state: 'done', refKind: 'record', refId: made.record.id }, at)
      if (!f.handle.jobs.moveOccurrence(f.occ.id, ['running'], 'done', { outcomeCode: null }, at)) return GONE()
      // An event occurrence (stage 4b-1): the watch follows the やること it made (or a stopped chain goes on), as the
      // server's runner does — in the finish's transaction, its own watch only.
      if (f.event) deps.eventRuns?.eventEnded(f.handle.companyId, f.occ, made.record.id, 'DONE')
      return null
    },

    routeRefusal(member, run, route, params) {
      if (run.step !== JOB_PC_STEP) return notInStep()
      const f = held(member, run)
      if (!f) return notInStep()
      // Past the hard deadline (a renewed lease does not move it): the run ends and nothing more goes through.
      if (overdue(f, clock.nowMs())) {
        record(f, 'TIME_LIMIT')
        return notInStep()
      }
      const found = stillRuns(f)
      if (found) {
        // An event occurrence's failed condition ends it at this very call (stage 4b-1); the time job's lost rights pause it.
        if (found.why === 'EVENT' || found.why === 'OWNER_RIGHTS_CHANGED') record(f, found.why, found.code)
        return notInStep()
      }
      // The minutes route only for a meeting this occurrence's check finds now (the grant names the route too); a set watch's
      // (4b-4 PR2) only for the one meeting it was made for, pinned on the occurrence (its conditions, just checked, say it is
      // still the record's and the responsible person's).
      const meetingFound = () => typeof params.recordId === 'string' && (f.occ.eventMeetingId
        ? params.recordId === f.occ.eventMeetingId
        : meetingsFor(f, member).some(m => m.id === params.recordId))
      // A timed plugin step's run: its tools' routes; a write among them is decided again by the step's gate (C4).
      if (f.definition.run.kind === 'plugin_step') {
        // A step started by a meeting's minutes (2c, §15-5): that one meeting's minutes too — never a timed step's, and never
        // widening what its tools allow otherwise.
        if (route === JOB_MINUTES_ROUTE && isStepEventDefinition(f.definition)) return meetingFound() ? null : notInStep()
        return jobStepRouteAllowed(f.definition.run, route) ? null : notInStep()
      }
      return jobRunRouteAllowed(f.definition.grant, route, meetingFound) ? null : notInStep()
    },

    /**
     * A renew of a PC job's run (stage 4b-1, owner memo §5-2 「毎分の延長」): an event occurrence's conditions and its
     * deadline again — failed, the run is ended here and the renew refused (409: the app stops its AI). A time job's renew
     * is as before (its pause / stop ended the run already).
     */
    renewRefusal(member, run) {
      if (jobStepPlacement(run.step) === null) return null
      const f = held(member, run)
      // A timed plugin step's run stops at the next renew once its plugin is off or its step changed (nothing written).
      if (f && !f.event && f.definition.run.kind === 'plugin_step' && runnable(f) === 'STEP_UNAVAILABLE') return REFUSALS.STEP_UNAVAILABLE()
      if (f && stepEventGone(f)) return REFUSALS.STEP_UNAVAILABLE()
      if (!f || !f.event) return null
      if (overdue(f, clock.nowMs())) {
        record(f, 'TIME_LIMIT')
        return REFUSALS.TIME_LIMIT()
      }
      const code = eventWhy(f, false)
      if (!code) return null
      record(f, 'EVENT', code)
      return EVENT_ENDED(code)
    },

    /**
     * Whether a run of an occurrence is a missing run for the member (`ai-runs.ts` `ownRun`): an event occurrence's unless it is a PC's of schema 3 whose record the member reads now (⑥;
     * stage 4-0.1 / 4a hid every one: none had a PC run).
     */
    hides(member, run) {
      const handle = companyData.forCompany(member.companyId)
      if (!handle.jobs.isHiddenOccurrence(run.subject.id)) return false
      const f = own(member, run.subject.id, run.step)
      if (f && f.event && seen(member, f)) return false
      // The member's own event run whose record they no longer read (C3): a renew or a finish answered 404 here never
      // reaches the conditions, so the run is ended now — its tokens fenced at once, not at the next call or clock pass.
      if (f && f.event && f.occ.state === 'running' && f.occ.runId === run.id) record(f, 'EVENT', 'EVENT_RECORD_GONE')
      return true
    },

    bindsTokens(run: RunSubjectLiveRun) {
      return run.subject.kind === 'occurrence' && run.step === JOB_PC_STEP
    },

    afterDone(member, run) {
      flush(run.id)
      if (run.step !== JOB_PC_STEP) return
      // What the run put into its deliverable place, linked to the やること its finish made (never fails the finish).
      const f = own(member, run.subject.id, run.step)
      const place = f ? placeOf(f) : null
      if (!f || !place || f.occ.state !== 'done' || f.occ.runId !== run.id) return
      deps.places?.linkToTask(member as Member, place, run.id, occurrenceTaskId(f.occ.id))
    },
    afterFailed(_member, run) { flush(run.id) },
  }

  /**
   * The cloud run `runId` of the member, while it holds its occurrence and may go on: within its approved minutes (past them
   * the run ends and the occurrence needs a person, as at a PC's call) and its job still runnable as pinned (else ended or
   * paused as at a PC's call). Null otherwise.
   */
  function heldCloud(member: Member, runId: string): Found | null {
    const run = companyData.forCompany(member.companyId).aiRuns.byId(runId)
    if (!run || run.userId !== member.userId || run.subject.kind !== 'occurrence') return null
    // A cloud job's run, or an `auto` job's run the cloud holds now (a continuation: the PC's step, a cloud runner's device).
    if (run.step !== JOB_CLOUD_STEP && !(run.step === JOB_PC_STEP && isCloudDevice(run.deviceId))) return null
    const f = held(member, { id: run.id, subject: run.subject, step: run.step, userId: run.userId, state: run.state })
    if (!f) return null
    if (run.step === JOB_PC_STEP && !isAutoJob(f.definition)) return null
    if (overdue(f, clock.nowMs())) { record(f, 'TIME_LIMIT'); return null }
    const found = stillRuns(f)
    if (found) {
      if (found.why === 'OWNER_RIGHTS_CHANGED') record(f, found.why, found.code)
      return null
    }
    return f
  }

  /**
   * The occurrence's confirmed steps a continuation reads back: only those of a meeting the turn finds now (one the member no
   * longer reads, or that left the window, is neither returned nor read again).
   */
  function confirmedOf(f: Found, meetings: readonly JobMeetingView[]): JobRunStepView[] {
    if (!deps.steps) return []
    const found = new Set(meetings.map(m => m.id))
    return deps.steps.ofOccurrence(f.handle.companyId, f.occ.id).filter(s => found.has(s.key)).map(s => ({ key: s.key, note: s.note }))
  }

  const STEP_BAD = (error: string) => refuse('bad-request', error, { code: 'BAD_REQUEST' })
  const STEP_SUPERSEDED = () => refuse('conflict', 'この実行はほかの実行係が引き受け直したか、もう終わっています。ここからの続きは書き込めません。', { code: 'RUN_SUPERSEDED' })
  // eslint-disable-next-line no-control-regex
  const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f]/

  /**
   * Keep one confirmed step of a run (クラウド実行 Level 2–3): the holder at its generation only — and the holder of the right
   * kind (`via`: the PC with the member's session, a cloud runner through its route; neither writes for the other) — for a
   * meeting of the run's turn now, a short note. The same step twice is the first one (a lost answer resent); another note
   * for a confirmed step is refused (a continuation may already have read the first). Only an `auto` job keeps steps.
   */
  function writeStep(member: Member, runId: string, body: unknown, via: 'member' | 'cloud-runner'): Outcome<{ step: JobRunStepView; created: boolean }> {
    const steps = deps.steps
    if (!steps) return refuse('not-found', 'Not found', { code: 'RUN_NOT_FOUND' })
    const b = typeof body === 'object' && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : null
    if (!b || !Object.keys(b).every(k => ['generation', 'key', 'note'].includes(k))) return STEP_BAD('Body is { generation, key, note }')
    if (typeof b.generation !== 'number' || !Number.isInteger(b.generation) || b.generation < 1) return STEP_BAD('generation is a whole number ≥ 1')
    if (typeof b.key !== 'string' || !JOB_STEP_KEY_RE.test(b.key)) return STEP_BAD('key is a meeting of the turn')
    if (typeof b.note !== 'string' || b.note.trim().length === 0 || b.note.length > JOB_STEP_NOTE_MAX || CONTROL_RE.test(b.note)) return STEP_BAD(`note is 1–${JOB_STEP_NOTE_MAX} characters`)
    const generation = b.generation
    const key = b.key
    const note = b.note.normalize('NFC')
    const handle = companyData.forCompany(member.companyId)
    let answer: Outcome<{ step: JobRunStepView; created: boolean }> = STEP_SUPERSEDED()
    transactions.run(() => {
      const run = handle.aiRuns.byId(runId)
      if (!run || run.userId !== member.userId || run.step !== JOB_PC_STEP || run.subject.kind !== 'occurrence') { answer = refuse('not-found', 'Not found', { code: 'RUN_NOT_FOUND' }); return }
      // The holder's kind: a PC never writes for a cloud runner's claim, nor the runner for a PC's.
      if (isCloudDevice(run.deviceId) !== (via === 'cloud-runner')) { answer = STEP_SUPERSEDED(); return }
      if (!heldAt(run, generation, clock.nowMs())) { answer = STEP_SUPERSEDED(); return }
      const f = held(member, { id: run.id, subject: run.subject, step: run.step, userId: run.userId, state: run.state })
      if (!f || !isAutoJob(f.definition) || stillRuns(f) || overdue(f, clock.nowMs())) { answer = notInStep(); return }
      if (!meetingsFor(f, member).some(m => m.id === key)) { answer = notInStep(); return }
      const existing = steps.ofOccurrence(member.companyId, f.occ.id)
      const same = existing.find(s => s.key === key)
      if (same) {
        answer = same.note === note ? ok({ step: { key, note }, created: false }) : refuse('conflict', 'このまとめは、もう確定しています。', { code: 'STEP_ALREADY_CONFIRMED' })
        return
      }
      if (existing.length >= JOB_STEPS_MAX) { answer = refuse('conflict', 'この回のまとめは、これ以上残せません。', { code: 'STEPS_FULL' }); return }
      steps.insert({ companyId: member.companyId, occurrenceId: f.occ.id, key, note, runId: run.id, generation, createdAt: clock.now() })
      answer = ok({ step: { key, note }, created: true })
    })
    return answer
  }

  /**
   * Where an occurrence of an `auto` job stands, for its responsible person (the PC's progress view, design §5/§8): how many
   * of its meetings are confirmed, and whether the cloud holds or is about to continue its run. Null: not theirs.
   */
  function progress(member: Member, occurrenceId: string): { confirmed: number; total: number; where: 'pc' | 'handing' | 'cloud' | 'person' | 'done' | 'waiting' } | null {
    const f = own(member, occurrenceId)
    if (!f || !isAutoJob(f.definition) || !seen(member, f)) return null
    const meetings = f.occ.state === 'running' || f.occ.state === 'due' ? meetingsFor(f, member) : []
    const confirmed = confirmedOf(f, meetings).length
    const run = f.occ.runId ? f.handle.aiRuns.byId(f.occ.runId) : null
    const where = f.occ.state === 'done' || f.occ.state === 'nothing' ? 'done'
      : run?.state === 'waiting_reconcile' ? 'person'
      : run?.state === 'running' && isCloudDevice(run.deviceId) ? 'cloud'
      : deps.continuing?.(member.companyId, f.occ.id) ? 'handing'
      : run?.state === 'running' ? 'pc' : 'waiting'
    return { confirmed, total: meetings.length, where }
  }

  function flush(runId: string) {
    const pending = toTell.get(runId)
    if (!pending) return
    toTell.delete(runId)
    deps.notices.tell(pending.companyId, pending.userIds)
  }

  return {
    subjects,

    /**
     * `GET /me/job-turns`: the caller's occurrences of PC jobs they may claim now (newest due last), each with
     * what the app needs to run it — the check, since when new files count, the pinned procedure and the
     * grant. Nothing is changed here; an occurrence that is not theirs to run now is left out.
     */
    turns(member: Member, kinds: readonly string[] = ['time'], checks: readonly string[] = []): Outcome<{ turns: JobTurnView[] }> {
      const handle = companyData.forCompany(member.companyId)
      const nowMs = clock.nowMs()
      const turns: JobTurnView[] = []
      for (const occ of [...handle.jobs.dueOccurrences(TURN_SCAN_LIMIT), ...handle.jobs.runningOccurrences(TURN_SCAN_LIMIT)]) {
        // Only the kinds the app runs (stage 4-0: absent = time): an older app is never handed an event occurrence.
        if (!kinds.includes(jobOccurrenceKind(occ.dueSlot))) continue
        const f = own(member, occ.id)
        // An event occurrence only while they read its record (⑥) and its conditions hold (nothing is written here).
        if (!f || !seen(member, f) || whyNot(f, nowMs) !== null) continue
        // A check the app does not say it runs (`?checks=`; 4b-4 PR2: only an app that runs a set watch names `matched_record`) —
        // left out, so an app of 4b-2, which lists `event` turns, is never handed a set watch's turn its parser would drop.
        if (f.definition.check.kind === JOB_SET_CHECK_KIND && !checks.includes(JOB_SET_CHECK_KIND)) continue
        // A timed plugin step's: only to an app that runs one (`plugin_step`), so a released app is never shown it.
        if (f.definition.check.kind === JOB_STEP_CHECK_KIND && !checks.includes(JOB_STEP_CHECK_KIND)) continue
        // The second line's lock (4b-4 A3): never handed to an app that does not know that line.
        if (!appLocks(f.definition).every(lock => checks.includes(lock))) continue
        // A running one only while its run may be claimed again (lease over, given back, retried later) — and never while the
        // cloud continues it (Level 2–3).
        if (f.occ.state === 'running') {
          if (deps.continuing?.(member.companyId, f.occ.id)) continue
          const r = f.occ.runId ? handle.aiRuns.byId(f.occ.runId) : null
          const live = r?.state === 'running' && r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) > nowMs
          const waits = r !== null && (r.state === 'waiting_person' || r.state === 'waiting_setup' || r.state === 'waiting_reconcile' || (r.state === 'retry_later' && r.retryAt !== null && Date.parse(r.retryAt) > nowMs))
          if (!r || live || waits) continue
        }
        turns.push(turnView(member, f))
      }
      turns.sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      return ok({ turns })
    },

    /**
     * The deliverable place a scheduled job's run may put into now (jobs.md "A deliverable place outside"): the place
     * its responsible person chose, while the run still holds its occurrence and the job is runnable as pinned —
     * asked by the connector's route at every call (the route ceiling let it through: `jobRunRouteAllowed`). Null:
     * no such run, or none.
     */
    deliveryPlace(member: Member, runId: string): JobDeliveryPlace | null {
      const run = companyData.forCompany(member.companyId).aiRuns.byId(runId)
      if (!run || run.userId !== member.userId || run.step !== JOB_PC_STEP || run.subject.kind !== 'occurrence') return null
      const f = held(member, { id: run.id, subject: run.subject, step: run.step, userId: run.userId, state: run.state })
      if (!f || stillRuns(f)) return null
      return placeOf(f)
    },

    /**
     * Is `otherRunId` a run of the same job as `runId`, both the member's (a job's run may update only what runs of its
     * own job put: google-drive.md "Overwriting")? Read from each run's pinned procedure (`job.id`).
     */
    sameJob(member: Member, runId: string, otherRunId: string): boolean {
      const runs = companyData.forCompany(member.companyId).aiRuns
      const jobOf = (id: string): string | null => {
        const r = runs.byId(id)
        if (!r || r.userId !== member.userId || r.step !== JOB_PC_STEP || !r.procedure) return null
        try {
          const job = (JSON.parse(r.procedure) as { job?: { id?: unknown } }).job
          return typeof job?.id === 'string' ? job.id : null
        } catch {
          return null
        }
      }
      const mine = jobOf(runId)
      return mine !== null && mine === jobOf(otherRunId)
    },

    /**
     * クラウド実行 Level 1: what the member's own cloud runner reads of the run it holds (services/jobs/cloud-runs.ts asks,
     * after the run core's own checks). Each answers only while the cloud run still holds its occurrence, within its
     * approved minutes (past them the run ends here, as the PC's call does) and its job still runs as pinned.
     */
    cloud: {
      /** The turn the claim took (meetings found, the pinned Skill and grant, the deadline), or null. */
      turn(member: Member, runId: string): (JobTurnView & { deadlineAt: string; confirmed: JobRunStepView[] }) | null {
        const f = heldCloud(member, runId)
        if (!f) return null
        const run = f.handle.aiRuns.byId(runId)
        if (!run) return null
        const meetings = meetingsFor(f, member)
        return { ...turnView(member, f), meetings, confirmed: confirmedOf(f, meetings), deadlineAt: new Date(pcRunDeadlineMs(run, f.definition)).toISOString() }
      },
      /** May the run read this meeting's minutes now (one its check found)? Null = yes; else 403 `NOT_IN_STEP`. */
      minutesRefusal(member: Member, runId: string, meetingId: string): Refusal | null {
        const f = heldCloud(member, runId)
        if (!f) return notInStep()
        return meetingsFor(f, member).some(m => m.id === meetingId) ? null : notInStep()
      },
      /**
       * The subscription's quota ran out (the runner's CLI said so), at the claim's generation: the run is closed without a
       * failure (event `QUOTA_WAIT`: never counted as a try, never a person's) and the occurrence waits again (`due`, a new
       * run at the next claim, with its approved minutes anew). Its check's window stays as the claim fixed it. Null = done;
       * else the refusal (`RUN_SUPERSEDED`: not this claim any more, or an outside result is unsettled).
       */
      quotaWait(member: Member, runId: string, generation: number, alsoIn: (at: string) => void): Refusal | null {
        const f = heldCloud(member, runId)
        const superseded = () => refuse('conflict', 'この実行はほかの実行係が引き受け直したか、もう終わっています。', { code: 'RUN_SUPERSEDED' })
        if (!f) return superseded()
        let refused: Refusal | null = null
        transactions.run(() => {
          const runs = f.handle.aiRuns
          const run = runs.byId(runId)
          const at = clock.now()
          if (!run || !heldAt(run, generation, clock.nowMs()) || runs.operations(run.id).some(o => o.state === 'in_progress' || o.state === 'unknown')) { refused = superseded(); return }
          // A continuation of an `auto` job's run (クラウド実行 Level 2–3, the PC's step): the run is kept — its lease returned, its
          // approved minutes still counted from its first claim — and the occurrence stays running, for the PC (or a later
          // continuation) to take up the same run (Codex on #1349: closing it would give the next run its minutes anew).
          if (run.step === JOB_PC_STEP) {
            const kept = nextRun(run, { kind: 'hand_over', generation, nowMs: clock.nowMs(), at, unsettled: false })
            if (!kept.ok || !runs.update(kept.move)) { refused = superseded(); return }
            runs.appendEvent({ runId: run.id, event: 'given_back', generation: run.generation, stateAfter: kept.move.after.state, code: 'QUOTA_WAIT', at })
            alsoIn(at)
            return
          }
          const moved = nextRun(run, { kind: 'closed', at })
          if (!moved.ok || !runs.update(moved.move)) { refused = superseded(); return }
          runs.appendEvent({ runId: run.id, event: 'finished', generation: run.generation, stateAfter: moved.move.after.state, code: 'QUOTA_WAIT', at })
          if (!f.handle.jobs.moveOccurrence(f.occ.id, ['running'], 'due', { runId: null, outcomeCode: null }, at)) throw new Error('quota wait: the occurrence moved')
          // The caller's part of the same change (the delivery and the member's wait), all or nothing with it.
          alsoIn(at)
        })
        return refused
      },
      /** The pinned procedure of the run's job (its shelf Skill at its version), or null. */
      procedure(member: Member, runId: string): JobDefinition['run'] | null {
        return heldCloud(member, runId)?.definition.run ?? null
      },
    },

    /** `POST /job-runs/:runId/steps` (the PC's run) and the runner's `POST /steps` (a continuation): one confirmed step. */
    writeStep,
    /** `GET /job-occurrences/:occurrenceId/progress`: an `auto` job's occurrence as its responsible person is told of it. */
    progress,

    /** The turn of the occurrence a claim just took (the claim's answer, with the meetings its check found), or null. */
    turnOf(member: Member, occurrenceId: string): JobTurnView | null {
      const f = own(member, occurrenceId)
      if (!f || !seen(member, f)) return null
      const turn = turnView(member, f)
      return f.definition.check.kind === 'new_meetings' ? { ...turn, meetings: meetingsFor(f, member) } : turn
    },
  }
}

export type JobRuns = ReturnType<typeof createJobRuns>
