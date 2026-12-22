/**
 * 「もう一度」 of a scheduled job's occurrence (定期の仕事, B PR 5b, `.claude/rules/jobs.md` "「もう一度」"). Owner decisions
 * 2026-11-12: only an owner / admin presses it, only on an occurrence that ended `needs_person` or `expired`, and only
 * while the job would run it as pinned. The **same occurrence** goes back to `due` with a new deadline, so the
 * server's runner (placement `e`) or the responsible person's app (placement `a`, `GET /me/job-turns` →
 * `POST /job-run-claims`) takes it as any due occurrence; its やること stays `occurrenceTaskId` (one per occurrence).
 *
 * - **Why not now** (`blockOf`, one order for the button's state and the press): its state; pressed `JOB_RETRY_MAX`
 *   times already; a later slot of the job arrived (made or not: its check covers this window); too little time
 *   before the next slot for a whole run (`jobRetryExpiresAt`: claimed by the deadline, a run's approved minutes end
 *   before the next slot); the company's jobs stopped; the job not active; another version approved since; the
 *   approved consent not accepted; the responsible person's rights now (`runnerRefusal`); for a PC job the emergency
 *   stop covering them (`unattendedRunStopped`, as the claim); a shelf Skill's pinned version gone; the deliverable
 *   place outside not usable; **an outside operation of its run whose result nobody confirmed** (結果が分からないうちは
 *   再開しない: `reconcile` first).
 * - **The press** (`retry`, one transaction, re-checked inside): the occurrence's previous run is closed (`done`, event
 *   `finished` `RETRIED`: its tokens stay fenced, its own 「もう一度」 answers `RUN_DONE`), so the next claim makes a
 *   **new run** whose hard deadline counts from that claim; the occurrence `due` with no run and the new deadline,
 *   `retries` + 1, `retried_by` / `retried_at`.
 * - **What earlier runs made** (`previouslyMade`): the outside operations of the occurrence's earlier runs that are
 *   known done (a mail draft, a Drive file) — counted by kind for the owner / admin (their confirmation says it), and
 *   handed to the next run's turn so its AI does not make them again blindly.
 * - **Reconcile** (`reconcile`): an owner / admin says whether one of its run's unknown operations happened — the run
 *   core's reconciliation (`aiRuns.reconcileFor`), recorded with their id (`reconciled_by`), in one transaction.
 * - **Who** (stage 4b-1, owner memo 「段4b 設計メモ」 §4-3 / D11, Codex review 4 #2 / #3): an owner / admin who sees the
 *   occurrence (an event one only while they read its record); and, for an event occurrence run by the PC (schema 3),
 *   **the pinned version's responsible person** while they read its record — they may reconcile what their own run
 *   sent and ask for 「もう一度」 — and **the job's current responsible person** may ask for 「もう一度」 (`rightsOf`). Being
 *   allowed to ask is not being able to run: an occurrence stays pinned to its version and that version's responsible
 *   person, so after another version was approved (a hand-over included) the press answers `JOB_VERSION_CHANGED` and
 *   never moves whose rights run it. The pinned person finds their occurrences, also after a hand-over, through
 *   `GET /me/job-occurrences` (`mine`), which shows no version of the job but the one they ran.
 * Anyone else (a member with no such right, whatever the ids): 403 `JOBS_FORBIDDEN`; for an owner / admin an occurrence
 * of another job or company, or none, or one they may not see: the one 404 `JOB_NOT_FOUND`.
 */
import {
  JOB_PC_STEP, JOB_RECONCILE_STATES, JOB_RETRY_MAX, JOB_RETRY_STATES, JOB_SET_FEEDBACK_KINDS, isJobId, isOccurrenceId, jobRetryExpiresAt,
  jobSetFeedbackFits, storedJobDefinition, type JobDefinition, type JobDeliveryPlace, type JobRetryBlock, type JobSetFeedbackKind,
} from '../../shared/core/jobs'
import { jobRetryBlockText } from '../../shared/core/job-words'
import type { AgentStopPolicy } from '../../shared/types/agent-stop'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { JobMadeBefore, JobOccurrenceView, JobSetReportView, MyJobOccurrenceView } from '../../shared/types/jobs'
import type { AiRunRow } from '../ports/ai-runs'
import { nextRun } from '../../shared/core/ai-run-machine'
import type { Clock } from '../ports/clock'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { JobOccurrenceRow, JobRow, JobVersionRow } from '../ports/jobs'
import type { Transactions } from '../ports/transactions'
import { hasFullAccess, type Member, memberNow } from './access'
import { OPERATION_CHANGED, unattendedRunStopped } from './ai-runs'
import { EVENT_RECORDS_CHECKED, JOBS_FORBIDDEN, OCCURRENCES_LISTED, occurrenceView, type JobService } from './jobs'
import { eventShown } from './job-events'
import { isSetWatchOccurrence, ownSetOccurrence } from './job-set-watch'
import { recordReader } from './record-access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import type { Role } from '../../shared/core/roles'

export interface JobRetryDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  roleOf: (companyId: string, userId: string) => Role | null
  jobs: Pick<JobService, 'runnerRefusal' | 'pinnedSkillKept' | 'occurrenceShown' | 'pinnedNameOf'>
  /** The emergency stop in force for a member (agent-stops.ts `policyFor`), as a claim reads it. */
  aiStops: (member: Member) => AgentStopPolicy
  /** The responsible person's chosen deliverable place is usable now (its connector answers). Absent → never. */
  placeUsable?: (companyId: string, userId: string, place: JobDeliveryPlace) => boolean
  /**
   * The job's slots around now (the clock's zone and days off): `latest` the newest slot at or before now (company time
   * `YYYY-MM-DDTHH:MM`, made or not), `nextAt` the next one (UTC ISO). Absent → neither (no slot rule applies).
   */
  slotsOf?: (companyId: string, definition: JobDefinition) => { latest: string | null; nextAt: string | null }
  /**
   * A cloud job (schema 6) runs at night only: when the next night begins (UTC ISO; now when inside one). A press whose new
   * deadline comes before it would only wait and expire: refused like one before the next slot (`NEXT_SLOT_SOON`).
   * Absent → a cloud occurrence is never sent back (fails closed).
   */
  nextCloudNightAt?: (companyId: string) => string
  /**
   * An event occurrence run by the PC (stage 4b-1): its conditions now (services/job-occurrences.ts `eventCondition`), bound
   * late. Absent → such an occurrence is never sent back (fails closed).
   */
  eventCondition?: (handle: CompanyData, occ: JobOccurrenceRow, absentToo: boolean) => string | null
  /**
   * A business plugin's step started by `when:` (schema 7) may run now (plugin-step-jobs.ts `stepNow`: on, not stopped, its
   * procedure the accepted one), bound late. Absent → such an occurrence is never sent back (fails closed).
   */
  stepRunnable?: (companyId: string, definition: JobDefinition) => boolean
  /** The run core's reconciliation for a run the caller does not hold (services/ai-runs.ts `reconcileFor`). */
  reconcileFor: (companyId: string, runId: string, key: string, done: boolean, byUserId: string) => Outcome<{ run: AiRunView }>
}

const NOT_FOUND = () => refuse('not-found', '定期の仕事が見つかりません。', { code: 'JOB_NOT_FOUND' })
const FORBIDDEN = () => refuse('forbidden', JOBS_FORBIDDEN)
/** How many pages of a person's event records `GET /me/job-occurrences` reads at most (`EVENT_RECORDS_CHECKED` each). */
export const MINE_PAGES = 5
/** What a member may do with an occurrence (D11): nothing, ask for 「もう一度」, say what its run's outside operation did. */
interface Rights { retry: boolean; reconcile: boolean }
const NO_RIGHTS: Rights = { retry: false, reconcile: false }

/** An event occurrence run by the PC (schema 3, stage 4b-1; a set watch's since 4b-4 PR2): the only kind whose responsible person presses here. */
const eventPc = (occ: JobOccurrenceRow, definition: JobDefinition | null): boolean =>
  !!occ.eventRecordId && definition !== null && definition.placement === 'a' && (definition.check.kind === 'source_record' || isSetWatchOccurrence(occ, definition))
/**
 * ［いま動かす］ (design 「自動化の使い心地を作り直す」 §6-6, UX review 12/23 D2): a time occurrence that ran out with no run ever
 * made for it — its PC never took it (closed, asleep, not started). Nothing of it ran, so running it now makes nothing twice
 * and keeps one run per slot (its new deadline ends before the next slot's run may start).
 */
const neverRun = (handle: CompanyData, occ: JobOccurrenceRow): boolean =>
  occ.state === 'expired' && !occ.eventRecordId && !occ.runId && handle.aiRuns.runsOf({ kind: 'occurrence', id: occ.id }).length === 0
const BLOCKED = (why: JobRetryBlock) => refuse('conflict', jobRetryBlockText(why), { code: why })

/** The stored definition, or null for a shape this build does not know (jobs.md "Shapes this build does not know"): never run. */
const definitionOf = (v: JobVersionRow): JobDefinition | null => storedJobDefinition(v)

interface Found { handle: CompanyData; job: JobRow; occ: JobOccurrenceRow; version: JobVersionRow | null }

class Refused extends Error {
  constructor(readonly refusal: Refusal) { super('refused'); this.name = 'Refused' }
}

/**
 * The outside operations the occurrence's earlier runs are known to have done (state `done`: answered, or reconciled
 * as done), oldest first — kinds and what they made (`ref`), never a body. A run's own `create_task` is the one
 * やること's, not something to avoid. Shared with the claim's turn (services/job-runs.ts).
 */
export function madeBefore(handle: CompanyData, occurrenceId: string): JobMadeBefore[] {
  const made: JobMadeBefore[] = []
  const seen = new Set<string>()
  for (const run of handle.aiRuns.runsOf({ kind: 'occurrence', id: occurrenceId })) {
    for (const o of handle.aiRuns.operations(run.id)) {
      if (o.state !== 'done' || o.kind === 'record-create') continue
      // A draft's later versions are the same draft: one thing made.
      const id = o.refKind && o.refId ? `${o.refKind}:${o.refId}` : `${run.id}:${o.key}`
      if (seen.has(id)) continue
      seen.add(id)
      made.push({ kind: o.kind, ref: o.refKind && o.refId ? { kind: o.refKind, id: o.refId } : null })
    }
  }
  return made
}

export function createJobRetry(deps: JobRetryDeps) {
  const { companyData, transactions, clock } = deps

  /** The occurrence of this job in the member's company, or null (another job's, another company's, none). */
  function find(member: Member, jobId: unknown, occurrenceId: unknown): Found | null {
    if (!isJobId(jobId) || !isOccurrenceId(occurrenceId)) return null
    const handle = companyData.forCompany(member.companyId)
    const job = handle.jobs.find(jobId)
    const occ = job ? handle.jobs.occurrence(occurrenceId) : null
    if (!job || !occ || occ.jobId !== job.id) return null
    // An event occurrence of a record the member cannot read does not exist for them (stage 4a, ⑥): the same 404.
    if (!deps.jobs.occurrenceShown(member, occ)) return null
    return { handle, job, occ, version: handle.jobs.version(job.id, occ.jobVersion) }
  }

  /**
   * What the member may do with this occurrence they see (`find`: an event one only while they read its record): an owner
   * / admin everything; for an event occurrence run by the PC, its pinned version's responsible person may reconcile and
   * ask for 「もう一度」, the job's current responsible person may ask for 「もう一度」 (whether it runs is `blockOf`'s:
   * pinned to its version, so another approved version answers `JOB_VERSION_CHANGED`); for a PC time occurrence its PC never
   * took (［いま動かす］, `neverRun`), its responsible person (of its version and still of the job) may ask for it. Anyone else nothing.
   */
  function rightsOf(member: Member, f: Found): Rights {
    if (hasFullAccess(member.role)) return { retry: true, reconcile: true }
    const definition = f.version ? definitionOf(f.version) : null
    if (!f.version || definition === null) return NO_RIGHTS
    const pinned = f.version.actingUserId === member.userId
    const approved = f.job.approvedVersion === null ? null : f.handle.jobs.version(f.job.id, f.job.approvedVersion)
    const current = approved?.actingUserId === member.userId
    // ［いま動かす］: a PC time occurrence its PC never took — its responsible person (of its version, still the job's) may run
    // it now themselves, with nobody else asked (UX review 12/23: what they could not start is theirs to start). Nothing else.
    if (definition.placement === 'a' && pinned && current && neverRun(f.handle, f.occ)) return { retry: true, reconcile: false }
    if (!eventPc(f.occ, definition)) return NO_RIGHTS
    return { retry: pinned || current, reconcile: pinned }
  }

  /** The operations of the occurrence's run whose outside result nobody knows (in flight counts: it may have happened). */
  function unknownOperations(handle: CompanyData, occ: JobOccurrenceRow): Array<{ key: string; kind: string; updatedAt: string }> {
    if (!occ.runId) return []
    return handle.aiRuns.operations(occ.runId).filter(o => o.state === 'unknown' || o.state === 'in_progress').map(o => ({ key: o.key, kind: o.kind, updatedAt: o.updatedAt }))
  }

  /** The new deadline a press would give now, or null when too little time is left before the next slot. */
  function newDeadline(f: Found, definition: JobDefinition, nowMs: number): string | null {
    const nextAt = deps.slotsOf?.(f.handle.companyId, definition).nextAt ?? null
    return jobRetryExpiresAt(nowMs, definition.missed.expiresAfterMinutes, definition.grant.limits.minutes, nextAt)
  }

  /** Why 「もう一度」 does not work on this occurrence now, or null (it does). */
  function blockOf(f: Found, nowMs: number): JobRetryBlock | null {
    const { handle, job, occ, version } = f
    if (!JOB_RETRY_STATES.includes(occ.state)) return 'NOT_RETRYABLE'
    if ((occ.retries ?? 0) >= JOB_RETRY_MAX) return 'RETRY_LIMIT'
    // A later occurrence already came: its check started where the last one that ran stopped, so it looked at this
    // window too — running this one again would hand the same files or meetings to a second run. An event occurrence
    // (stage 4a) stands alone: no window, no later slot.
    const event = occ.eventSeq !== null && occ.eventSeq !== undefined
    // The newest time occurrence only (`occurrencesOf` with no records): an event occurrence — maybe of a record this
    // viewer cannot read — never decides the answer (review of #700).
    if (!event && handle.jobs.occurrencesOf(job.id, [], 1)[0]?.id !== occ.id) return 'NOT_LATEST'
    if (!version || job.approvedVersion !== occ.jobVersion) return 'JOB_VERSION_CHANGED'
    const definition = definitionOf(version)
    // A shape this build does not know: never sent back here (nothing could check or run it).
    if (definition === null) return 'JOB_SCHEMA_UNKNOWN'
    // A business plugin's step started by `when:` (schema 7) writes records while it runs; a second run of the same
    // occurrence could make them again (no identity of what it made survives a new run): its next slot runs instead, and a
    // person finishes this one (design memo 「when 2b」 §12, Codex design review 2). Also bounds its runs to one a day.
    // Only one that never ran (［いま動かす］: nothing it made could be made again), and only while the step may run now.
    if (definition.run.kind === 'plugin_step') {
      if (!neverRun(handle, occ)) return 'NOT_RETRYABLE'
      if (!deps.stepRunnable?.(handle.companyId, definition)) return 'STEP_UNAVAILABLE'
    }
    // A later slot has arrived even when the clock has not made its occurrence yet (it will, within minutes).
    const latest = deps.slotsOf?.(handle.companyId, definition).latest ?? null
    if (!event && latest !== null && latest > occ.dueSlot) return 'NOT_LATEST'
    const deadline = newDeadline(f, definition, nowMs)
    if (deadline === null) return 'NEXT_SLOT_SOON'
    if (definition.placement === 'cloud' && (!deps.nextCloudNightAt || Date.parse(deadline) <= Date.parse(deps.nextCloudNightAt(handle.companyId)) + definition.grant.limits.minutes * 60_000)) return 'NEXT_SLOT_SOON'
    if (handle.jobs.stopped()) return 'JOB_STOPPED'
    if (job.state !== 'active') return 'JOB_PAUSED'
    if (job.acceptedConsent === null || job.acceptedConsent !== version.consentFingerprint) return 'JOB_NOT_ACCEPTED'
    if (deps.jobs.runnerRefusal(handle.companyId, version) !== null) return 'JOB_GRANT_EXCEEDS'
    // An AI run (the PC's, a cloud runner's, or the PC's that the cloud continues): the responsible person's stop of
    // unattended runs refuses it too. Only the server's own operation (`e`) runs no AI.
    if (definition.placement !== 'e') {
      const acting = memberNow(deps.roleOf, handle.companyId, definition.actingUser)
      if (acting === null) return 'JOB_GRANT_EXCEEDS'
      if (unattendedRunStopped(deps.aiStops(acting))) return 'AI_STOPPED'
    }
    if (!deps.jobs.pinnedSkillKept(handle.companyId, version)) return 'JOB_SKILL_MISSING'
    const wanted = definition.grant.deliverTo
    if (wanted) {
      const chosen = job.acceptedPlace
      const usable = !!chosen && chosen.connector === wanted.connector && chosen.kind === wanted.kind && deps.placeUsable?.(handle.companyId, definition.actingUser, chosen) === true
      if (!usable) return 'JOB_PLACE_NOT_USABLE'
    }
    if (unknownOperations(handle, occ).length > 0) return 'JOB_RESULT_UNKNOWN'
    // An event occurrence run by the PC (stage 4b-1, owner memo §4-2): the conditions that must hold all along — the
    // source record still asking for it, records on — checked now; its deadline is the press's own (not checked here).
    // Refused, nothing changes (the state, the deadline and the count stay).
    if (eventPc(occ, definition)) {
      const code = deps.eventCondition ? deps.eventCondition(handle, occ, false) : 'SOURCE_CHANGED'
      if (code === 'RECORDS_OFF') return 'RECORDS_OFF'
      if (code === 'OWNER_LEFT' || code === 'OWNER_RIGHTS_CHANGED') return 'JOB_GRANT_EXCEEDS'
      if (code !== null) return 'SOURCE_CHANGED'
    }
    return null
  }

  type RetryFields = Pick<JobOccurrenceView, 'retries' | 'retriedBy' | 'retriedAt' | 'retry' | 'unknownOperations' | 'madeBefore'>

  /**
   * What an occurrence view adds for this member (`JobOccurrenceView`'s 「もう一度」 fields): only what their rights cover
   * (`rightsOf`) — none for someone who may do nothing (a responsible person of a time job, except on one their PC never took: ［いま動かす］).
   */
  function viewFor(member: Member, occ: JobOccurrenceRow): Partial<RetryFields> {
    const handle = companyData.forCompany(member.companyId)
    const job = handle.jobs.find(occ.jobId)
    if (!job) return {}
    const rights = rightsOf(member, { handle, job, occ, version: handle.jobs.version(job.id, occ.jobVersion) })
    if (!rights.retry && !rights.reconcile) return {}
    const all = viewOf(member.companyId, occ)
    if (rights.reconcile) return all
    // Someone who may only ask for 「もう一度」 (the job's current responsible person on an occurrence pinned to the one
    // before): the button's answer only — never what the earlier person's run sent or made (independent review of 4b-1).
    return all.retry ? { retry: all.retry } : {}
  }

  /** The 「もう一度」 fields of an occurrence (`viewFor` decides who gets them). */
  function viewOf(companyId: string, occ: JobOccurrenceRow): RetryFields {
    const base = { retries: occ.retries ?? 0, retriedBy: occ.retriedBy ?? null, retriedAt: occ.retriedAt ?? null }
    if (!JOB_RECONCILE_STATES.includes(occ.state)) return base
    const handle = companyData.forCompany(companyId)
    // Held (stage 4b-0.5): never sent back, but what its ended run left unknown is offered for reconciling.
    if (!JOB_RETRY_STATES.includes(occ.state)) return { ...base, unknownOperations: unknownOperations(handle, occ) }
    const job = handle.jobs.find(occ.jobId)
    if (!job) return base
    const why = blockOf({ handle, job, occ, version: handle.jobs.version(job.id, occ.jobVersion) }, clock.nowMs())
    // Kinds and how many only: what was made is the responsible person's own (an owner-only draft, a file in their
    // picked folder) — no id, title or place reaches the owner / admin.
    const counts = new Map<string, number>()
    for (const m of madeBefore(handle, occ.id)) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1)
    return {
      ...base, retry: why === null ? { allowed: true } : { allowed: false, why }, unknownOperations: unknownOperations(handle, occ),
      madeBefore: [...counts].map(([kind, count]) => ({ kind, count })),
    }
  }

  /** The previous run closed for good (its tokens fenced, its own 「もう一度」 refused): the next claim makes a new run. */
  function closeRun(handle: CompanyData, run: AiRunRow, at: string): boolean {
    const closed = nextRun(run, { kind: 'closed', at })
    // Closed already (done): nothing to close.
    if (!closed.ok) return true
    if (!handle.aiRuns.update(closed.move)) return false
    handle.aiRuns.appendEvent({ runId: run.id, event: 'finished', generation: run.generation, stateAfter: 'done', code: 'RETRIED', at })
    return true
  }

  /**
   * A set watch's judgement on the responsible person's own view (4b-4 PR3): fixed kinds and the corrections kept — only where
   * the occurrence is theirs to see now (`ownSetOccurrence`, I8); nothing for anything else.
   */
  function reportOf(handle: CompanyData, member: Member, occurrenceId: string): { report?: JobSetReportView } {
    if (!ownSetOccurrence(handle, member, occurrenceId)) return {}
    const report = handle.jobs.setReport(occurrenceId)
    if (!report) return {}
    return { report: { decision: report.decision, reason: report.reason, confidence: report.confidence, unconfirmed: report.unconfirmed, updates: report.updates, feedback: handle.jobs.setFeedback(occurrenceId) } }
  }

  return {
    viewOf,
    viewFor,

    /**
     * `GET /me/job-occurrences` (stage 4b-1, D11, Codex review 4 #3): the event occurrences run by the PC whose pinned
     * version names the member as responsible person — also after the job was handed to someone else — that they read
     * now (⑥: checked in one batch, left out in SQL before the limit), newest first, ≤ 100, with what they may do
     * (`viewFor`). Each names its job (an id) and the name of the version they ran (`HIDDEN_JOB_NAME` when it names a
     * place they cannot read now): never the job's newer versions.
     */
    mine(member: Member): Outcome<{ occurrences: MyJobOccurrenceView[] }> {
      const handle = companyData.forCompany(member.companyId)
      const reader = recordReader(member, handle.scopes.listWithRules())
      // Their records, newest event first, page by page (`EVENT_RECORDS_CHECKED` a page, at most `MINE_PAGES`), until a
      // full answer is readable: records they cannot read never push readable ones out; beyond the pages, fails closed.
      const readable: string[] = []
      let pinned: JobOccurrenceRow[] = []
      for (let page = 0; page < MINE_PAGES; page++) {
        const records = handle.jobs.eventRecordsPinnedTo(member.userId, EVENT_RECORDS_CHECKED, page * EVENT_RECORDS_CHECKED)
        if (records.length > 0) readable.push(...handle.records.byIds(records).filter(r => r.removedAt === null && reader.record(r)).map(r => r.id))
        pinned = readable.length === 0 ? [] : handle.jobs.occurrencesPinnedTo(member.userId, readable, OCCURRENCES_LISTED)
        if (records.length < EVENT_RECORDS_CHECKED || pinned.length >= OCCURRENCES_LISTED) break
      }
      const out: MyJobOccurrenceView[] = []
      for (const occ of pinned) {
        const version = handle.jobs.version(occ.jobId, occ.jobVersion)
        if (!version || !eventPc(occ, definitionOf(version)) || !eventShown(handle, member, occ)) continue
        out.push({ ...occurrenceView(occ), jobId: occ.jobId, name: deps.jobs.pinnedNameOf(member, version), ...viewFor(member, occ), ...reportOf(handle, member, occ.id) })
      }
      return ok({ occurrences: out })
    },

    /**
     * `POST /me/job-occurrences/:occurrenceId/feedback { kind }` (4b-4 PR3, owner memo §5-2 / 付録 B2): a person's correction of a set
     * watch's judgement — ［作ってもらう］ after 見送る, ［まだ早かった］ after 進める / 人に聞く, 仕上げた after 人に聞く. Only the pinned
     * version's responsible person while the occurrence is theirs to see (I8: they read the record and the meeting and are one of
     * its people) — anyone else, an owner / admin who did not attend included, another company's or no occurrence: the one 404.
     * Kept with the occurrence, the kind and the time only (never who: nobody is counted), once per kind (a second press: 200,
     * nothing written). A kind that does not answer the judgement → 409 `JOB_FEEDBACK_NOT_FOR_DECISION`; none yet → 409
     * `JOB_FEEDBACK_NO_REPORT`.
     */
    feedback(member: Member, occurrenceId: string, body: unknown): Outcome<{ recorded: boolean }> {
      const handle = companyData.forCompany(member.companyId)
      if (!isOccurrenceId(occurrenceId) || !ownSetOccurrence(handle, member, occurrenceId)) return NOT_FOUND()
      const b = typeof body === 'object' && body !== null && !Array.isArray(body) && Object.keys(body).length === 1 ? body as { kind?: unknown } : null
      if (!b || !(JOB_SET_FEEDBACK_KINDS as readonly unknown[]).includes(b.kind)) return refuse('bad-request', 'kind is made_anyway, too_early or went_ahead', { code: 'BAD_FEEDBACK' })
      const kind = b.kind as JobSetFeedbackKind
      return transactions.run((): Outcome<{ recorded: boolean }> => {
        const report = handle.jobs.setReport(occurrenceId)
        if (!report) return refuse('conflict', 'まだ AI の判断がありません。', { code: 'JOB_FEEDBACK_NO_REPORT' })
        if (!jobSetFeedbackFits(kind, report.decision)) return refuse('conflict', 'この判断には、その直しは使えません。', { code: 'JOB_FEEDBACK_NOT_FOR_DECISION' })
        return ok({ recorded: handle.jobs.insertSetFeedback(occurrenceId, kind, clock.now()) })
      })
    },

    /** POST /jobs/:jobId/occurrences/:occurrenceId/retry — 「もう一度」. */
    retry(member: Member, jobId: string, occurrenceId: string): Outcome<{ occurrence: JobOccurrenceView }> {
      const full = hasFullAccess(member.role)
      try {
        return transactions.run((): Outcome<{ occurrence: JobOccurrenceView }> => {
          // Read and checked inside the write's transaction: a clock run or a claim in between cannot slip past it.
          const f = find(member, jobId, occurrenceId)
          // A member with no right here gets one answer whatever the ids (D11): nothing tells which occurrence exists.
          if (!f) return full ? NOT_FOUND() : FORBIDDEN()
          if (!rightsOf(member, f).retry) return FORBIDDEN()
          const nowMs = clock.nowMs()
          const why = blockOf(f, nowMs)
          if (why) return BLOCKED(why)
          const { handle, occ } = f
          const at = new Date(nowMs).toISOString()
          const expiresAt = newDeadline(f, definitionOf(f.version as JobVersionRow) as JobDefinition, nowMs) as string
          const run = occ.runId ? handle.aiRuns.byId(occ.runId) : null
          if (run && !closeRun(handle, run, at)) throw new Refused(BLOCKED('NOT_RETRYABLE'))
          if (!handle.jobs.retryOccurrence(occ.id, JOB_RETRY_STATES, expiresAt, member.userId, at)) throw new Refused(BLOCKED('NOT_RETRYABLE'))
          const after = handle.jobs.occurrence(occ.id) as JobOccurrenceRow
          return ok({ occurrence: { ...occurrenceView(after), ...viewFor(member, after) } })
        })
      } catch (e) {
        if (e instanceof Refused) return e.refusal
        throw e
      }
    },

    /** POST /jobs/:jobId/occurrences/:occurrenceId/operations/:key/reconcile { done, seen? } — an owner / admin settles an unknown result. */
    reconcile(member: Member, jobId: string, occurrenceId: string, key: string, body: unknown): Outcome<{ occurrenceId: string }> {
      const f = find(member, jobId, occurrenceId)
      if (!f) return hasFullAccess(member.role) ? NOT_FOUND() : FORBIDDEN()
      // Only someone who may say what happened (D11): an owner / admin, or the pinned version's responsible person.
      if (!rightsOf(member, f).reconcile) return FORBIDDEN()
      const done = typeof body === 'object' && body !== null ? (body as { done?: unknown }).done : undefined
      if (typeof done !== 'boolean') return refuse('bad-request', 'done is true or false')
      // What the person's screen showed (ai-runs.ts `reconcile`): checked here, before the in-flight mark below changes it.
      const seen = (body as { seen?: unknown }).seen
      if (seen !== undefined && typeof seen !== 'string') return refuse('bad-request', 'seen is the operation\'s updatedAt')
      // Only an occurrence a person looks at now (a running one's run is still its app's to finish) — or one held while
      // its run had something in flight (stage 4b-0.5): reconciling it resumes nothing (ai-runs.ts `reconcileRun`).
      if (!JOB_RECONCILE_STATES.includes(f.occ.state)) return BLOCKED('NOT_RETRYABLE')
      const run = f.occ.runId ? f.handle.aiRuns.byId(f.occ.runId) : null
      const op = unknownOperations(f.handle, f.occ).find(o => o.key === key)
      if (!run || run.step !== JOB_PC_STEP || !op) {
        return refuse('not-found', '操作が見つかりません', { code: 'OPERATION_NOT_FOUND' })
      }
      if (seen !== undefined && op.updatedAt !== seen) return refuse('conflict', OPERATION_CHANGED.error, { code: OPERATION_CHANGED.code })
      try {
        return transactions.run((): Outcome<{ occurrenceId: string }> => {
          // An operation still marked in flight on a run that no longer runs may have happened: unknown, as a finish
          // makes it — together with the answer, or not at all.
          if (run.state !== 'running') f.handle.aiRuns.updateOperation(run.id, key, ['in_progress'], { state: 'unknown' }, clock.now())
          const settled = deps.reconcileFor(member.companyId, run.id, key, done, member.userId)
          if (!settled.ok) throw new Refused(settled)
          return ok({ occurrenceId: f.occ.id })
        })
      } catch (e) {
        if (e instanceof Refused) return e.refusal
        throw e
      }
    },
  }
}

export type JobRetry = ReturnType<typeof createJobRetry>
