/**
 * Cloud dispatch (クラウド実行 Level 1, owner decisions 2026-12-19/20): hands each due occurrence of a job allowed to run in the
 * cloud (schema 6, placement `cloud`) to its responsible person's own cloud runner, as a **delivery** (ports/cloud-runner.ts).
 * The server runs no AI here (11/20): it writes a short reservation and asks the cloud to start the member's runner, which
 * then claims the occurrence through its own route (PR 3) like a PC would.
 *
 * - **May it go now** (`mayGo`, the one judgement the reservation and the start both ask): due (or running with a run nobody
 *   holds any more), its job active, approved and accepted at that version, the company's jobs not stopped, the member still
 *   in the company and their unattended runs not stopped (`aiStopCovers(…, 'cloud-run')`), inside the night (`CLOUD_NIGHT`,
 *   company time), not while their subscription waits for its quota, within the member's night caps (runs, approved minutes).
 * - **The clock's part** (`scan`, per company, fast, nothing outside): close what is over (an occurrence no longer waiting,
 *   a delivery not claimed by its deadline → `lapsed`), then — in one transaction with the company's count — reserve what may
 *   go: one delivery per member at a time and a few per company, a few tries per occurrence at most. The database refuses a
 *   second open delivery of an occurrence or a member, so two clocks or a restart make none twice.
 * - **The start** (`startReserved`, never awaited by the clock, never rejects): each reserved delivery not asked yet is asked
 *   again first (a reservation made at 06:59 or before a stop never starts after it; past its deadline it lapses), then given
 *   a one-time pass — only its sha256 is kept, written once before the call, so a start whose answer is lost is never asked
 *   again with another pass — and started. Accepted → `started` with the runner's id; refused → `refused` with its code;
 *   `QUOTA_WAIT` → the member's subscription waits until the time the runner said (or the next night), kept apart from the
 *   delivery (an answer that comes after it lapsed still counts): no delivery of theirs is made before it. A throw or no
 *   answer leaves it reserved until its deadline. No starter configured → nothing is ever reserved.
 * - **Continuations** (クラウド実行 Level 2–3, shared/core/cloud-continue.ts): an `auto` job's run the PC handed over
 *   (`reserveContinuation` in the hand-over's transaction) or lost (its lease ran out: PR L3's scan) gets a delivery of its own
 *   reason, at any time of day; the start asks `continueWhyNot` again, and the runner's claim takes that same run.
 * - **The limits are the company's** (`CloudLimits`, `limitsOf`; today's values by default): the night and whether scheduled
 *   jobs keep to it, runs at once per member and per company, runs and approved minutes per day per member — the day
 *   (`cloudDayOf`) counts scheduled runs and continuations together.
 * - **What is not here**: deciding whether the run may go on (the claim's checks, `job-runs.ts`, at the runner's claim),
 *   any retry a person makes (「もう一度」 is the occurrence's), any paid road.
 */
import { CLOUD_QUOTA_WAIT_MAX_MS, CLOUD_WORK_MINUTES_COUNTED, DEFAULT_CLOUD_LIMITS, cloudDayOf, cloudNightOf, cloudNightOnlyFor, cloudRoomFor, nextCloudNightStart, type CloudLimits } from '../../../shared/core/cloud-run-limits'
import { continueWhyNot, isContinuation, type CloudContinueReason } from '../../../shared/core/cloud-continue'
import { aiStopCovers } from '../../../shared/core/agent-stop'
import { addDays } from '../../../shared/core/business-days'
import { companyNow } from '../../../shared/core/calendar'
import { isAutoJob, isCloudJob, storedJobDefinition, type JobDefinition } from '../../../shared/core/jobs'
import type { AgentStopPolicy } from '../../../shared/types/agent-stop'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CloudDeliveryRepository, CloudDeliveryRow, CloudRunnerStarter } from '../../ports/cloud-runner'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { JobOccurrenceRow } from '../../ports/jobs'
import type { TokenDigest } from '../../ports/key-broker'
import type { RunSubjectMember } from '../../ports/run-subjects'
import type { Transactions } from '../../ports/transactions'
import { logCode, logErrorName, logId, type SafeLog } from '../../lib/error-log'
import { companyTimeToUtc, pcRunDeadlineMs } from '../job-occurrences'

/** How long a started runner has to claim its delivery (a cold sandbox starts in well under a minute). */
export const CLOUD_CLAIM_WITHIN_MS = 10 * 60_000
/** Deliveries one occurrence gets at most (a runner that never claims is not started for ever). */
export const CLOUD_ATTEMPTS_PER_OCCURRENCE = 3
/** How many waiting occurrences of a company one scan reads. */
const SCAN_LIMIT = 10_000

export interface CloudDispatchDeps {
  companyData: CompanyDataSource
  deliveries: CloudDeliveryRepository
  /** The cloud's starter; null = cloud runs are not set up on this server: nothing is ever reserved. */
  starter: CloudRunnerStarter | null
  clock: Clock
  transactions: Transactions
  ids: Pick<IdGenerator, 'newId' | 'newToken'>
  /** sha256 (hex) of a pass: only that is stored. */
  tokenDigest: TokenDigest
  timeZoneOf: (companyId: string) => string
  /** The member as they are in the company now (services/access.ts `memberOf`), or null when they left. */
  memberOf: (companyId: string, userId: string) => RunSubjectMember | null
  /**
   * Whether the member has a cloud runner at all (ports/member-runners.ts): never connected, or disconnected → nothing is handed
   * out for them and no try is used up. Absent → not known, the runner's start answers.
   */
  hasRunner?: (companyId: string, userId: string) => boolean
  /** The stop in force for this member (agent-stops.ts `policyFor`). */
  aiStops: (member: RunSubjectMember) => AgentStopPolicy
  /** The company's cloud limits now (cloud-limits.ts; absent → today's defaults). Read at each judgement. */
  limitsOf?: (companyId: string) => CloudLimits
  /**
   * 任せた仕事 (#1348) held under an older build's hold: whether the cloud still holds it under this hold id (read only; services/works
   * `cloudHolds`) — only the deliveries made before the run core took works over ask it.
   */
  workHeld?: (companyId: string, workId: string, leaseId: string) => boolean
  /**
   * 任せた仕事 (概念の棚卸し 12-21 2-1): whether a run may take the work now (services/works `runMayStart`: waiting, no older hold, the
   * cloud may take it and it can be done as asked, its run free). Absent → no work is ever handed out here.
   */
  workMayStart?: (companyId: string, workId: string) => boolean
  /** Whether that run still holds the work and the cloud may run it (services/works `runHolds`): a claimed delivery's settle asks. */
  workRunHolds?: (companyId: string, workId: string, runId: string) => boolean
  log: SafeLog
}

const OPEN_STATES = ['reserved', 'started', 'claimed'] as const
/**
 * Whether a closed try counts toward an occurrence's few tries: not one that waited for the subscription's quota, and not
 * one the runner could not take now (`BUSY`: its member's other run; `CAPACITY`: the account's runners at once) — those
 * say nothing about this occurrence (Codex on the runner's wiring: three such refusals used up every try).
 */
const countsAsTry = (t: CloudDeliveryRow) => t.state !== 'quota_wait' && !(t.state === 'refused' && (t.outcomeCode === 'BUSY' || t.outcomeCode === 'CAPACITY' || t.outcomeCode === 'DAILY_LIMIT'))

type Go = { code: string } | { code: null; member: RunSubjectMember; definition: JobDefinition; night: string }
/** Which delivery a judgement is for: a scheduled cloud job's occurrence, or a continuation of an `auto` job's run. */
type Why = 'scheduled' | CloudContinueReason

export function createCloudDispatch(deps: CloudDispatchDeps) {
  const { companyData, deliveries, clock } = deps
  const limitsOf = (companyId: string): CloudLimits => deps.limitsOf?.(companyId) ?? { ...DEFAULT_CLOUD_LIMITS, night: { ...DEFAULT_CLOUD_LIMITS.night } }
  const definitionOf = (handle: CompanyData, occ: JobOccurrenceRow): JobDefinition | null => {
    const v = handle.jobs.version(occ.jobId, occ.jobVersion)
    return v ? storedJobDefinition(v) : null
  }

  /** The occurrence's run is held by somebody now (a live lease), whoever: the PC's turn rule (`job-runs.ts` turns). */
  function heldNow(handle: CompanyData, occ: JobOccurrenceRow, nowMs: number): boolean {
    if (occ.state !== 'running') return false
    const r = occ.runId ? handle.aiRuns.byId(occ.runId) : null
    if (!r) return true
    if (r.state === 'running') return r.claimExpiresAt !== null && Date.parse(r.claimExpiresAt) > nowMs
    // Waiting for a person, a reconciliation or its retry time: not this dispatch's to hand out again.
    return r.state !== 'open' && !(r.state === 'retry_later' && r.retryAt !== null && Date.parse(r.retryAt) <= nowMs)
  }

  /** The occurrence and its job: why not to hand it out now (a short code), or its definition. */
  function whyNot(handle: CompanyData, occ: JobOccurrenceRow, nowMs: number, why: Why): { code: string } | { code: null; definition: JobDefinition } {
    if (occ.state !== 'due' && occ.state !== 'running') return { code: 'NOT_WAITING' }
    if (nowMs >= Date.parse(occ.expiresAt)) return { code: 'EXPIRED' }
    const definition = definitionOf(handle, occ)
    if (definition === null || occ.eventRecordId) return { code: 'NOT_CLOUD' }
    if (why === 'scheduled' ? !isCloudJob(definition) : !isAutoJob(definition)) return { code: 'NOT_CLOUD' }
    const job = handle.jobs.find(occ.jobId)
    const version = handle.jobs.version(occ.jobId, occ.jobVersion)
    if (!job || !version || job.state !== 'active' || job.approvedVersion !== occ.jobVersion) return { code: 'JOB_NOT_RUNNABLE' }
    if (job.acceptedConsent === null || job.acceptedConsent !== version.consentFingerprint) return { code: 'NOT_ACCEPTED' }
    if (handle.jobs.stopped()) return { code: 'COMPANY_STOPPED' }
    if (why !== 'scheduled') {
      // A continuation (Level 2–3): the run the occurrence holds, handed over or lost, nothing unsettled, time left.
      const run = occ.state === 'running' && occ.runId ? handle.aiRuns.byId(occ.runId) : null
      const code = continueWhyNot({
        auto: true, occurrenceRunsIt: run !== null, run, reason: why,
        unsettled: run !== null && handle.aiRuns.operations(run.id).some(o => o.state === 'in_progress' || o.state === 'unknown'),
        deadlineMs: run ? pcRunDeadlineMs(run, definition) : 0, nowMs,
      })
      return code === null ? { code: null, definition } : { code }
    }
    if (heldNow(handle, occ, nowMs)) return { code: 'HELD' }
    return { code: null, definition }
  }

  /** The member's subscription still waits for its quota (`waitForQuota`, whichever delivery's answer said so). */
  function quotaWaits(companyId: string, userId: string, nowMs: number): boolean {
    const until = deliveries.quotaWaitUntil(companyId, userId)
    return until !== null && Date.parse(until) > nowMs
  }

  /**
   * Whether an occurrence may go to its member's runner now — asked by the reservation and again by the start. `counting`:
   * the delivery being started, one of the day's and the member's open ones already (not counted twice). `why`: a scheduled
   * cloud job's occurrence keeps to the night when the company says so; a continuation runs at any time of day.
   */
  function mayGo(companyId: string, handle: CompanyData, occ: JobOccurrenceRow, nowMs: number, counting: CloudDeliveryRow | null, why: Why = 'scheduled'): Go {
    const limits = limitsOf(companyId)
    const local = companyNow(nowMs, deps.timeZoneOf(companyId))
    if (cloudNightOnlyFor(limits, why === 'scheduled' ? 'scheduled' : 'continuation') && cloudNightOf(local, limits.night) === null) return { code: 'NOT_NIGHT' }
    const day = cloudDayOf(local, limits.night)
    const found = whyNot(handle, occ, nowMs, why)
    if (found.code !== null) return { code: found.code }
    const definition = found.definition
    const member = deps.memberOf(companyId, definition.actingUser)
    if (member === null) return { code: 'OWNER_LEFT' }
    if (deps.hasRunner?.(companyId, member.userId) === false) return { code: 'NOT_CONNECTED' }
    if (aiStopCovers(deps.aiStops(member), 'cloud-run')) return { code: 'AI_STOPPED' }
    if (quotaWaits(companyId, member.userId, nowMs)) return { code: 'QUOTA_WAIT' }
    const open = deliveries.openOfMember(companyId, member.userId).filter(d => d.id !== counting?.id).length
    const today = deliveries.ofNight(companyId, member.userId, day).filter(d => d.id !== counting?.id)
    const room = cloudRoomFor(limits, { open, today }, definition.grant.limits.minutes)
    if (room !== null) return { code: room === 'AT_ONCE' ? 'MEMBER_BUSY' : 'NIGHT_LIMIT' }
    return { code: null, member, definition, night: day }
  }

  /**
   * Why a 任せた仕事 may not go to its member's runner now (#1348), or null: the cloud still holds it under this hold id, the
   * member is in the company and their unattended AI not stopped, no quota wait, the company's window for works (any time
   * by default) and the member's runs at once and per day (`counting`: the delivery being started, not counted twice).
   */
  function workRefusal(companyId: string, userId: string, workId: string, leaseId: string | null, nowMs: number, counting: CloudDeliveryRow | null): string | null {
    // An older build's delivery asks its hold; every other asks whether a run may take the work now.
    const may = leaseId !== null ? deps.workHeld?.(companyId, workId, leaseId) === true : deps.workMayStart?.(companyId, workId) === true
    if (!may) return 'WORK_MOVED_ON'
    const limits = limitsOf(companyId)
    const local = companyNow(nowMs, deps.timeZoneOf(companyId))
    if (cloudNightOnlyFor(limits, 'work') && cloudNightOf(local, limits.night) === null) return 'OUTSIDE_WINDOW'
    const member = deps.memberOf(companyId, userId)
    if (member === null) return 'OWNER_LEFT'
    if (deps.hasRunner?.(companyId, userId) === false) return 'NOT_CONNECTED'
    if (aiStopCovers(deps.aiStops(member), 'cloud-run')) return 'AI_STOPPED'
    if (quotaWaits(companyId, userId, nowMs)) return 'QUOTA_WAIT'
    const open = deliveries.openOfMember(companyId, userId).filter(x => x.id !== counting?.id).length
    const today = deliveries.ofNight(companyId, userId, cloudDayOf(local, limits.night)).filter(x => x.id !== counting?.id)
    const room = cloudRoomFor(limits, { open, today }, CLOUD_WORK_MINUTES_COUNTED)
    if (room !== null) return room === 'AT_ONCE' ? 'BUSY' : 'DAY_LIMIT'
    return null
  }

  /**
   * A 任せた仕事's delivery, in the caller's transaction: the judgement (`workRefusal`: a run may take it now, the member, the stop,
   * the quota wait, the window and caps), the company's runs at once, then the row (`reserved`, no hold: the runner's claim takes
   * the work through the run core). The row, or the refusal's code.
   */
  function reserveWork(companyId: string, userId: string, workId: string, reason: CloudDeliveryRow['reason'], nowMs: number): CloudDeliveryRow | string {
    if (!deps.starter) return 'CLOUD_NOT_SET_UP'
    const refusal = workRefusal(companyId, userId, workId, null, nowMs, null)
    if (refusal !== null) return refusal
    if (deliveries.open(companyId).length >= limitsOf(companyId).runsAtOncePerCompany) return 'COMPANY_BUSY'
    const tries = deliveries.ofOccurrence(companyId, workId)
    if (tries.some(t => (OPEN_STATES as readonly string[]).includes(t.state))) return 'HELD'
    const at = new Date(nowMs).toISOString()
    const row: CloudDeliveryRow = {
      companyId, id: `cdl.${deps.ids.newId().replace(/-/g, '').toLowerCase()}`, occurrenceId: workId, kind: 'work', leaseId: null, attempt: tries.length + 1, userId,
      state: 'reserved', deadlineAt: new Date(nowMs + CLOUD_CLAIM_WITHIN_MS).toISOString(), night: cloudDayOf(companyNow(nowMs, deps.timeZoneOf(companyId)), limitsOf(companyId).night),
      minutes: CLOUD_WORK_MINUTES_COUNTED, runnerId: null, externalStartId: null, passHash: null, runTokenHash: null, runId: null, outcomeCode: null, quotaUntil: null,
      reason, createdAt: at, updatedAt: at,
    }
    return deliveries.insert(row) ? row : 'HELD'
  }

  /**
   * The works service's offer of a 任せた仕事 (ports/works.ts `WorkCloudHandoff.offer`): idempotent per work while a delivery of it
   * is open — asked again, that delivery's answer. A new one: reserved (`reserveWork`) and started at once. Taken only when the
   * member's runner accepted the start.
   */
  async function offerWork(offer: { companyId: string; userId: string; workId: string }): Promise<{ taken: true; already?: true } | { taken: false; code: string }> {
    const starter = deps.starter
    if (!starter) return { taken: false, code: 'CLOUD_NOT_SET_UP' }
    const { companyId, userId, workId } = offer
    const answerOf = (d: CloudDeliveryRow): { taken: true } | { taken: false; code: string } =>
      d.state === 'started' || d.state === 'claimed' ? { taken: true } : { taken: false, code: d.outcomeCode ?? 'NOT_STARTED' }
    const before = deliveries.ofOccurrence(companyId, workId).find(d => (OPEN_STATES as readonly string[]).includes(d.state))
    if (before) return before.state === 'reserved' ? { taken: false, code: 'NOT_STARTED' } : { taken: true, already: true }
    const nowMs = clock.nowMs()
    const made = deps.transactions.run(() => reserveWork(companyId, userId, workId, 'scheduled', nowMs))
    if (typeof made === 'string') {
      deps.log.info('cloud-dispatch', 'work not offered', { company: logId(companyId), work: logId(workId), code: logCode(made) })
      return { taken: false, code: made }
    }
    deps.log.info('cloud-dispatch', 'work reserved', { company: logId(companyId), delivery: logId(made.id), work: logId(workId) })
    await startOne(starter, companyId, made).catch(() => false)
    const after = deliveries.byId(companyId, made.id)
    if (!after) return { taken: false, code: 'NOT_STARTED' }
    // A start not answered (still reserved with its pass given): over now — the works service asks again with a new hold id.
    if (after.state === 'reserved') {
      deliveries.move(companyId, after.id, ['reserved'], { state: 'ended', outcomeCode: 'START_NOT_ANSWERED' }, clock.now())
      return { taken: false, code: 'START_NOT_ANSWERED' }
    }
    return answerOf(after)
  }

  /**
   * A continuation's delivery (Level 2–3), in the caller's transaction: the judgement, the company's runs at once, then the
   * row (`reserved`, claimable within `CLOUD_CLAIM_WITHIN_MS`). The refusal's code, or null when made. The start (asked right
   * after by the caller, or the clock) asks again.
   */
  function reserveContinuation(companyId: string, occurrenceId: string, cause: CloudContinueReason, nowMs: number): string | null {
    if (!deps.starter) return 'CLOUD_NOT_SET_UP'
    const handle = companyData.forCompany(companyId)
    const occ = handle.jobs.occurrence(occurrenceId)
    if (!occ) return 'NOT_WAITING'
    const go = mayGo(companyId, handle, occ, nowMs, null, cause)
    if (go.code !== null) return go.code
    if (deliveries.open(companyId).length >= limitsOf(companyId).runsAtOncePerCompany) return 'COMPANY_BUSY'
    const tries = deliveries.ofOccurrence(companyId, occ.id)
    if (tries.some(t => (OPEN_STATES as readonly string[]).includes(t.state))) return 'HELD'
    // A few continuations per occurrence, whichever road asks (the clock's, or the PC's hand-over pressed again) — and as many
    // again after each 「もう一度」 a person pressed. A try that waited for the subscription's quota is not a failed one.
    const continued = tries.filter(t => t.reason !== 'scheduled' && countsAsTry(t)).length
    if (continued >= CLOUD_ATTEMPTS_PER_OCCURRENCE * (1 + (occ.retries ?? 0))) return 'TRIES_USED'
    const at = new Date(nowMs).toISOString()
    const row: CloudDeliveryRow = {
      companyId, id: `cdl.${deps.ids.newId().replace(/-/g, '').toLowerCase()}`, occurrenceId: occ.id, attempt: tries.length + 1, userId: go.member.userId,
      state: 'reserved', deadlineAt: new Date(nowMs + CLOUD_CLAIM_WITHIN_MS).toISOString(), night: go.night, minutes: go.definition.grant.limits.minutes,
      runnerId: null, externalStartId: null, passHash: null, runTokenHash: null, runId: null, outcomeCode: null, quotaUntil: null, reason: cause, createdAt: at, updatedAt: at,
    }
    if (!deliveries.insert(row)) return 'HELD'
    const kind = cause === 'handover' ? 'HANDOVER' : 'LEASE_LOST'
    deps.log.info('cloud-dispatch', 'continuation reserved', { company: logId(companyId), delivery: logId(row.id), occurrence: logId(occ.id), kind: logCode(kind) })
    return null
  }

  /** Close the company's open deliveries that are over: an occurrence that moved on, a start not claimed in time. */
  function settle(companyId: string, handle: CompanyData, nowMs: number): void {
    const at = new Date(nowMs).toISOString()
    for (const d of deliveries.open(companyId)) {
      // A 任せた仕事's delivery made under an older build's hold: over once the cloud no longer holds the work under it (stopped,
      // lapsed, returned — the works service decides), or, not claimed, at its deadline.
      if (d.kind === 'work' && d.leaseId) {
        const held = deps.workHeld?.(companyId, d.occurrenceId, d.leaseId) === true
        if (!held) deliveries.move(companyId, d.id, OPEN_STATES, { state: 'ended', outcomeCode: 'WORK_MOVED_ON' }, at)
        else if (d.state !== 'claimed' && nowMs >= Date.parse(d.deadlineAt)) deliveries.move(companyId, d.id, OPEN_STATES, { state: 'lapsed', outcomeCode: 'NOT_CLAIMED' }, at)
        continue
      }
      // A 任せた仕事's delivery (its run the run core's): not claimed yet — over once the work no longer waits for a run, or at its
      // deadline; claimed — over once its run no longer runs, or its lease ran out (the runner went silent: the work waits again).
      if (d.kind === 'work') {
        const run = d.state === 'claimed' && d.runId ? handle.aiRuns.byId(d.runId) : null
        // Another process bound its run (and gave it the run's own deadline) after this list was read: not over (Codex, #7).
        const now = d.state === 'claimed' ? deliveries.byId(companyId, d.id) : d
        if (now === null || now.runId !== d.runId || now.deadlineAt !== d.deadlineAt) continue
        if (d.state !== 'claimed') {
          // Only while still unclaimed: another process's claim (which moved the work on) keeps its delivery (Codex, #7).
          const unclaimed = ['reserved', 'started'] as const
          if (deps.workMayStart?.(companyId, d.occurrenceId) !== true) deliveries.move(companyId, d.id, unclaimed, { state: 'ended', outcomeCode: 'WORK_MOVED_ON' }, at)
          else if (nowMs >= Date.parse(d.deadlineAt)) deliveries.move(companyId, d.id, unclaimed, { state: 'lapsed', outcomeCode: 'NOT_CLAIMED' }, at)
        } else if (d.runId !== null && (!run || run.state !== 'running')) deliveries.move(companyId, d.id, ['claimed'], { state: 'ended', outcomeCode: 'RUN_ENDED' }, at)
        // Stopped, its member gone or disconnected meanwhile: the work moved on under its run.
        else if (d.runId !== null && run && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) > nowMs && deps.workRunHolds?.(companyId, d.occurrenceId, d.runId) === false) deliveries.move(companyId, d.id, ['claimed'], { state: 'ended', outcomeCode: 'WORK_MOVED_ON' }, at)
        else if (run && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) <= nowMs) deliveries.move(companyId, d.id, ['claimed'], { state: 'lapsed', outcomeCode: 'RUN_LEASE_LOST' }, at)
        else if (nowMs >= Date.parse(d.deadlineAt)) deliveries.move(companyId, d.id, ['claimed'], { state: 'lapsed', outcomeCode: 'RUN_DEADLINE' }, at)
        continue
      }
      const occ = handle.jobs.occurrence(d.occurrenceId)
      // A claimed delivery whose claim is still being made (its pass spent, its run not bound yet: `runId` null) waits for
      // the claim — never closed under it (Codex on the L2–3 design, #10).
      const waiting = occ !== null && (occ.state === 'due' || (occ.state === 'running' && (d.state !== 'claimed' || d.runId === null || occ.runId === d.runId)))
      if (!waiting) { deliveries.move(companyId, d.id, OPEN_STATES, { state: 'ended', outcomeCode: 'OCCURRENCE_MOVED_ON' }, at); continue }
      // A claimed delivery whose run no longer runs (its finish was taken but the process stopped before the delivery
      // ended): over — the next delivery takes the run up again when it may.
      const run = d.state === 'claimed' && d.runId ? handle.aiRuns.byId(d.runId) : null
      if (run && run.state !== 'running') { deliveries.move(companyId, d.id, ['claimed'], { state: 'ended', outcomeCode: 'RUN_ENDED' }, at); continue }
      // Its runner stopped renewing (it slept, its sandbox was reclaimed, Level 3's 「クラウドが寝る」): its lease ran out, so the
      // delivery is over now — its run's pass stops working with it — and the next scan may hand the run out again, rather than
      // the delivery keeping the occurrence until the approved minutes end (Codex on the L2–3 design, #9).
      if (run && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) <= nowMs) { deliveries.move(companyId, d.id, ['claimed'], { state: 'lapsed', outcomeCode: 'RUN_LEASE_LOST' }, at); continue }
      if (nowMs >= Date.parse(d.deadlineAt)) deliveries.move(companyId, d.id, OPEN_STATES, { state: 'lapsed', outcomeCode: d.state === 'claimed' ? 'RUN_DEADLINE' : 'NOT_CLAIMED' }, at)
    }
  }

  /** The clock's part for one company: settle, then reserve. The number of deliveries reserved. */
  function scan(companyId: string): number {
    if (!deps.starter) return 0
    const handle = companyData.forCompany(companyId)
    const nowMs = clock.nowMs()
    settle(companyId, handle, nowMs)
    const limits = limitsOf(companyId)
    // Level 3 first, at any time of day: an `auto` job's run whose lease ran out (its PC — or its cloud runner — vanished).
    const continued = continueLost(companyId, handle, nowMs)
    if (limits.scheduledNightOnly && cloudNightOf(companyNow(nowMs, deps.timeZoneOf(companyId)), limits.night) === null) return continued
    const at = new Date(nowMs).toISOString()
    // One transaction: the company's count is read and the reservations written together (another server's scan waits).
    return deps.transactions.run(() => {
      let open = deliveries.open(companyId).length
      let made = 0
      for (const occ of [...handle.jobs.dueOccurrences(SCAN_LIMIT), ...handle.jobs.runningOccurrences(SCAN_LIMIT)]) {
        if (open >= limits.runsAtOncePerCompany) break
        const go = mayGo(companyId, handle, occ, nowMs, null)
        if (go.code !== null) continue
        const tries = deliveries.ofOccurrence(companyId, occ.id)
        // A few tries per occurrence — and as many again after each 「もう一度」 a person pressed on it.
        // A try that waited for the subscription's quota is not a failed one: it is not counted.
        const failed = tries.filter(countsAsTry).length
        if (tries.some(t => (OPEN_STATES as readonly string[]).includes(t.state)) || failed >= CLOUD_ATTEMPTS_PER_OCCURRENCE * (1 + (occ.retries ?? 0))) continue
        const row: CloudDeliveryRow = {
          companyId, id: `cdl.${deps.ids.newId().replace(/-/g, '').toLowerCase()}`, occurrenceId: occ.id, attempt: tries.length + 1, userId: go.member.userId,
          state: 'reserved', deadlineAt: new Date(nowMs + CLOUD_CLAIM_WITHIN_MS).toISOString(), night: go.night, minutes: go.definition.grant.limits.minutes,
          runnerId: null, externalStartId: null, passHash: null, runTokenHash: null, runId: null, outcomeCode: null, quotaUntil: null, reason: 'scheduled', createdAt: at, updatedAt: at,
        }
        // The database's open index refuses a second one of the occurrence (another clock got there first).
        if (!deliveries.insert(row)) continue
        open++
        made++
        deps.log.info('cloud-dispatch', 'delivery reserved', { company: logId(companyId), delivery: logId(row.id), occurrence: logId(occ.id), attempt: row.attempt })
      }
      return made + continued
    })
  }

  /**
   * Level 3 (「PC が急に消えた」): each running occurrence of an `auto` job whose run is still `running` with its lease run out
   * gets a continuation delivery (`reserveContinuation`: the stop, the member, the quota wait, the company's limits, nothing
   * unsettled, time left — asked again by the start and by the runner's claim). Never before the lease ran out: until then the
   * PC may still be there (a short offline renews within the lease and nothing happens). A few tries per occurrence, as the
   * scheduled ones; then the run waits for the PC (its next claim takes it back).
   */
  function continueLost(companyId: string, handle: CompanyData, nowMs: number): number {
    return deps.transactions.run(() => {
      let made = 0
      for (const occ of handle.jobs.runningOccurrences(SCAN_LIMIT)) {
        // Only a quick look here; the judgement is `reserveContinuation`'s. A run still running with its lease run out (its
        // holder vanished), or a run the PC handed over whose cloud start did not take (refused, lapsed, its quota wait over:
        // the PC was told it may close — Codex on #1349, #5): nobody else would ever take it up.
        const run = occ.runId ? handle.aiRuns.byId(occ.runId) : null
        if (!run) continue
        const lost = run.state === 'running' && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) <= nowMs
        const waitsAgain = run.state === 'open' || (run.state === 'retry_later' && run.retryAt !== null && Date.parse(run.retryAt) <= nowMs)
        const handed = waitsAgain && deliveries.ofOccurrence(companyId, occ.id).some(t => t.reason !== 'scheduled')
        if (!lost && !handed) continue
        if (reserveContinuation(companyId, occ.id, lost ? 'lease_lost' : 'handover', nowMs) === null) made++
      }
      return made
    })
  }

  const nextNight = (companyId: string, nowMs: number) => nightAfterQuota(nowMs, deps.timeZoneOf(companyId), limitsOf(companyId).night)

  /** One reserved delivery: asked again, given its pass (once), started; its answer kept. True when started. */
  async function startOne(starter: CloudRunnerStarter, companyId: string, d: CloudDeliveryRow): Promise<boolean> {
    const handle = companyData.forCompany(companyId)
    const pass = deps.ids.newToken()
    // One transaction: the judgement and the pass together (a stop or a quota wait another server commits waits for it, or
    // comes first and is seen). The pass is given only once (two servers' starts: one wins); a delivery another server gave a
    // pass is never closed here. A start whose answer is lost is never asked again with another pass: it lapses.
    const issued = deps.transactions.run((): boolean => {
      const nowMs = clock.nowMs()
      const at = new Date(nowMs).toISOString()
      const occ = d.kind === 'work' ? null : handle.jobs.occurrence(d.occurrenceId)
      const go: { code: string | null } = nowMs >= Date.parse(d.deadlineAt) ? { code: 'NOT_CLAIMED' }
        : d.kind === 'work' ? { code: workRefusal(companyId, d.userId, d.occurrenceId, d.leaseId ?? null, nowMs, d) }
        : occ ? mayGo(companyId, handle, occ, nowMs, d, d.reason) : { code: 'OCCURRENCE_MOVED_ON' }
      if (go.code !== null) {
        if (deliveries.closeUnstarted(companyId, d.id, go.code === 'NOT_CLAIMED' ? 'lapsed' : 'ended', go.code, at)) {
          deps.log.info('cloud-dispatch', 'delivery not started', { company: logId(companyId), delivery: logId(d.id), code: logCode(go.code) })
        }
        return false
      }
      return deliveries.issuePass(companyId, d.id, deps.tokenDigest.digest(pass), at)
    })
    if (!issued) return false
    let answer: Awaited<ReturnType<CloudRunnerStarter['start']>>
    try {
      answer = await starter.start({ deliveryId: d.id, companyId, userId: d.userId, occurrenceId: d.occurrenceId, ...(d.kind === 'work' ? { kind: 'work' as const } : {}), attempt: d.attempt, deadlineAt: d.deadlineAt, pass })
    } catch (error) {
      deps.log.warn('cloud-dispatch', 'start not answered', { company: logId(companyId), delivery: logId(d.id), error: logErrorName(error) })
      return false
    }
    const now = clock.now()
    if (answer.accepted) {
      const moved = deliveries.move(companyId, d.id, ['reserved'], { state: 'started', runnerId: answer.runnerId, externalStartId: answer.externalStartId }, now)
      deps.log.info('cloud-dispatch', 'runner started', { company: logId(companyId), delivery: logId(d.id) })
      return moved
    }
    const code = /^[A-Z0-9_]{1,60}$/.test(answer.code) ? answer.code : 'START_REFUSED'
    if (code === 'QUOTA_WAIT') {
      const told = answer.quotaWaitUntil ? Date.parse(answer.quotaWaitUntil) : NaN
      // The runner's time when it gave one (even one already past: then nothing waits); the next night only when it gave none.
      const until = Number.isFinite(told) ? new Date(Math.min(told, clock.nowMs() + CLOUD_QUOTA_WAIT_MAX_MS)).toISOString() : nextNight(companyId, clock.nowMs())
      // The member's wait is kept whatever became of this delivery meanwhile (an answer that came after it lapsed too) — but
      // not once its runner claimed it (the runner works: the answer was a stale one).
      // One transaction: the member's wait and the delivery's state together.
      deps.transactions.run(() => {
        if (deliveries.byId(companyId, d.id)?.state !== 'claimed') deliveries.waitForQuota(companyId, d.userId, until, now)
        deliveries.move(companyId, d.id, ['reserved'], { state: 'quota_wait', outcomeCode: code, quotaUntil: until }, now)
      })
    } else {
      deliveries.move(companyId, d.id, ['reserved'], { state: 'refused', outcomeCode: code }, now)
    }
    deps.log.info('cloud-dispatch', 'start refused', { company: logId(companyId), delivery: logId(d.id), code: logCode(code) })
    return false
  }

  /** Ask the cloud to start each reserved delivery of the company not asked yet, side by side. Never rejects. */
  async function startReserved(companyId: string): Promise<number> {
    const starter = deps.starter
    if (!starter) return 0
    try {
      const reserved = deliveries.open(companyId).filter(d => d.state === 'reserved' && d.passHash === null)
      const results = await Promise.all(reserved.map(d => startOne(starter, companyId, d).catch((error: unknown) => {
        deps.log.warn('cloud-dispatch', 'start failed', { company: logId(companyId), delivery: logId(d.id), error: logErrorName(error) })
        return false
      })))
      return results.filter(Boolean).length
    } catch (error) {
      deps.log.warn('cloud-dispatch', 'starts failed', { company: logId(companyId), error: logErrorName(error) })
      return 0
    }
  }

  return {
    scan,
    startReserved,
    reserveContinuation,
    offerWork,
    /**
     * Whether a work's delivery may still be claimed now (cloud-runs.ts, at the claim): its judgement again — the window, the
     * member, the stop, the quota wait, the caps — and the same day it was counted against (#4: a 06:59 start claimed at 07:01).
     */
    workClaimable(d: CloudDeliveryRow): boolean {
      if (d.kind !== 'work') return false
      const nowMs = clock.nowMs()
      const today = cloudDayOf(companyNow(nowMs, deps.timeZoneOf(d.companyId)), limitsOf(d.companyId).night)
      return today === d.night && workRefusal(d.companyId, d.userId, d.occurrenceId, d.leaseId ?? null, nowMs, d) === null
    },
    /**
     * A work's run handed over to the cloud (cloud-handover.ts, in the hand-over's transaction): its delivery, as a continuation.
     * The refusal's code, or null when made; the start is asked right after.
     */
    reserveWorkContinuation(companyId: string, userId: string, workId: string, nowMs: number): string | null {
      const made = reserveWork(companyId, userId, workId, 'handover', nowMs)
      return typeof made === 'string' ? made : null
    },
    /** Whether the cloud continues the occurrence's run now (an open continuation delivery): no PC claims it meanwhile. */
    continuing(companyId: string, occurrenceId: string): boolean {
      return deliveries.ofOccurrence(companyId, occurrenceId).some(d => isContinuation(d.reason) && (OPEN_STATES as readonly string[]).includes(d.state))
    },
    limitsOf,
    /** Whether cloud runs are set up on this server (a starter is configured). */
    enabled: () => deps.starter !== null,
  }
}

/**
 * When a subscription whose quota ran out without a time is tried again: the next night's start — the evening after the night
 * it ran out in (UTC ISO).
 */
export function nightAfterQuota(nowMs: number, zone: string, nightOf: CloudLimits['night'] = DEFAULT_CLOUD_LIMITS.night): string {
  const local = companyNow(nowMs, zone)
  const night = cloudNightOf(local, nightOf)
  const start = night === null ? nextCloudNightStart(local, nightOf) : `${addDays(night, 1)}T${nightOf.from}`
  return companyTimeToUtc(start, zone)
}


export type CloudDispatch = ReturnType<typeof createCloudDispatch>
