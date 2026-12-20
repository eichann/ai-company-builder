/**
 * Cloud dispatch (クラウド実行 Level 1, owner decisions 2026-12-19/20): hands each due occurrence of a job allowed to run in the
 * cloud (schema 6, placement `cloud`) to its responsible person's own cloud runner, as a **delivery** (ports/cloud-runner.ts).
 * The server runs no AI here (11/20): it writes a short reservation and asks the cloud to start the member's runner, which
 * then claims the occurrence through its own route (PR 3) like a PC would.
 *
 * - **The clock's part** (`scan`, per company, fast, nothing outside): close what is over (an occurrence no longer waiting,
 *   a delivery not claimed by its deadline → `lapsed`), then reserve each occurrence that may go now — due (or running with a
 *   run nobody holds any more), its job active, approved and accepted at that version, the company's jobs not stopped, the
 *   member still in the company and their unattended runs not stopped (`aiStopCovers(…, 'cloud-run')`), inside the night
 *   (`CLOUD_NIGHT`, company time), within the member's night caps (runs, approved minutes), not while their subscription
 *   waits for its quota, one delivery per member at a time and a few per company, a few tries per occurrence at most. The
 *   database refuses a second open delivery of an occurrence or a member, so two clocks or a restart make none twice.
 * - **The start** (`startReserved`, never awaited by the clock): for each reserved delivery not asked yet, a one-time pass
 *   (only its sha256 is kept, written before the call: a start whose answer is lost is never asked again with another pass)
 *   and the starter's call. Accepted → `started` with the runner's id; refused → `refused` with its code, and `QUOTA_WAIT`
 *   → `quota_wait` until the time the runner said (or the next night): no other occurrence of that member is handed out
 *   before it. A throw or no answer leaves it reserved until its deadline. No starter configured → nothing is ever reserved.
 * - **What is not here**: deciding whether the run may go on (the claim's checks, `job-runs.ts`, at the runner's claim),
 *   any retry a person makes (「もう一度」 is the occurrence's), any paid road.
 */
import { CLOUD_NIGHT, CLOUD_NIGHT_MINUTES_PER_MEMBER, CLOUD_NIGHT_RUNS_PER_MEMBER, CLOUD_RUNS_AT_ONCE_PER_COMPANY, cloudNightOf, nextCloudNightStart } from '../../../shared/core/cloud-run-limits'
import { aiStopCovers } from '../../../shared/core/agent-stop'
import { companyNow } from '../../../shared/core/calendar'
import { isCloudJob, storedJobDefinition, type JobDefinition } from '../../../shared/core/jobs'
import type { AgentStopPolicy } from '../../../shared/types/agent-stop'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CloudDeliveryRepository, CloudDeliveryRow, CloudRunnerStarter } from '../../ports/cloud-runner'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { JobOccurrenceRow } from '../../ports/jobs'
import type { TokenDigest } from '../../ports/key-broker'
import { logCode, logErrorName, logId, type SafeLog } from '../../lib/error-log'
import type { RunSubjectMember } from '../../ports/run-subjects'
import { companyTimeToUtc } from '../job-occurrences'
import type { Role } from '../../../shared/core/roles'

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
  ids: Pick<IdGenerator, 'newId' | 'newToken'>
  /** sha256 (hex) of a pass: only that is stored. */
  tokenDigest: TokenDigest
  timeZoneOf: (companyId: string) => string
  roleOf: (companyId: string, userId: string) => Role | null
  /** The stop in force for this member (agent-stops.ts `policyFor`). */
  aiStops: (member: RunSubjectMember) => AgentStopPolicy
  log: SafeLog
}

const OPEN_STATES = ['reserved', 'started', 'claimed'] as const

export function createCloudDispatch(deps: CloudDispatchDeps) {
  const { companyData, deliveries, clock } = deps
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

  /** Why an occurrence is not to be handed out now (a short code for the log), or null. */
  function whyNot(handle: CompanyData, occ: JobOccurrenceRow, nowMs: number): { code: string; definition?: JobDefinition } | { code: null; definition: JobDefinition } {
    if (occ.state !== 'due' && occ.state !== 'running') return { code: 'NOT_WAITING' }
    if (nowMs >= Date.parse(occ.expiresAt)) return { code: 'EXPIRED' }
    const definition = definitionOf(handle, occ)
    if (definition === null || !isCloudJob(definition) || occ.eventRecordId) return { code: 'NOT_CLOUD' }
    const job = handle.jobs.find(occ.jobId)
    const version = handle.jobs.version(occ.jobId, occ.jobVersion)
    if (!job || !version || job.state !== 'active' || job.approvedVersion !== occ.jobVersion) return { code: 'JOB_NOT_RUNNABLE' }
    if (job.acceptedConsent === null || job.acceptedConsent !== version.consentFingerprint) return { code: 'NOT_ACCEPTED' }
    if (handle.jobs.stopped()) return { code: 'COMPANY_STOPPED' }
    if (heldNow(handle, occ, nowMs)) return { code: 'HELD' }
    return { code: null, definition }
  }

  /** Close the company's open deliveries that are over: an occurrence that moved on, a start not claimed in time. */
  function settle(companyId: string, handle: CompanyData, nowMs: number): void {
    const at = new Date(nowMs).toISOString()
    for (const d of deliveries.open(companyId)) {
      const occ = handle.jobs.occurrence(d.occurrenceId)
      const waiting = occ !== null && (occ.state === 'due' || (occ.state === 'running' && (d.state !== 'claimed' || occ.runId === d.runId)))
      if (!waiting) { deliveries.move(companyId, d.id, OPEN_STATES, { state: 'ended', outcomeCode: 'OCCURRENCE_MOVED_ON' }, at); continue }
      if (nowMs >= Date.parse(d.deadlineAt)) deliveries.move(companyId, d.id, OPEN_STATES, { state: 'lapsed', outcomeCode: d.state === 'claimed' ? 'RUN_DEADLINE' : 'NOT_CLAIMED' }, at)
    }
  }

  /** The member's subscription still waits for its quota (a delivery's `quota_until` not reached). */
  function quotaWaits(companyId: string, userId: string, nowMs: number): boolean {
    const q = deliveries.latestQuotaWait(companyId, userId)
    return q !== null && q.quotaUntil !== null && Date.parse(q.quotaUntil) > nowMs
  }

  /** The member's night caps leave room for a run of `minutes` approved minutes. */
  function nightRoom(companyId: string, userId: string, night: string, minutes: number): boolean {
    const counted = deliveries.ofNight(companyId, userId, night)
    return counted.length < CLOUD_NIGHT_RUNS_PER_MEMBER
      && counted.reduce((n, d) => n + d.minutes, 0) + minutes <= CLOUD_NIGHT_MINUTES_PER_MEMBER
  }

  /** The clock's part for one company: settle, then reserve. The number of deliveries reserved. */
  function scan(companyId: string): number {
    if (!deps.starter) return 0
    const handle = companyData.forCompany(companyId)
    const nowMs = clock.nowMs()
    settle(companyId, handle, nowMs)
    const night = cloudNightOf(companyNow(nowMs, deps.timeZoneOf(companyId)))
    if (night === null) return 0
    let open = deliveries.open(companyId).length
    let made = 0
    const at = new Date(nowMs).toISOString()
    for (const occ of [...handle.jobs.dueOccurrences(SCAN_LIMIT), ...handle.jobs.runningOccurrences(SCAN_LIMIT)]) {
      if (open >= CLOUD_RUNS_AT_ONCE_PER_COMPANY) break
      const found = whyNot(handle, occ, nowMs)
      if (found.code !== null || !found.definition) continue
      const definition = found.definition
      const role = deps.roleOf(companyId, definition.actingUser)
      const member: RunSubjectMember | null = role === null ? null : { companyId, userId: definition.actingUser, role }
      if (!member || aiStopCovers(deps.aiStops(member), 'cloud-run')) continue
      const tries = deliveries.ofOccurrence(companyId, occ.id)
      if (tries.some(t => (OPEN_STATES as readonly string[]).includes(t.state)) || tries.length >= CLOUD_ATTEMPTS_PER_OCCURRENCE) continue
      if (quotaWaits(companyId, member.userId, nowMs)) continue
      if (!nightRoom(companyId, member.userId, night, definition.grant.limits.minutes)) continue
      const row: CloudDeliveryRow = {
        companyId, id: `cdl.${deps.ids.newId().replace(/-/g, '').toLowerCase()}`, occurrenceId: occ.id, attempt: tries.length + 1, userId: member.userId,
        state: 'reserved', deadlineAt: new Date(nowMs + CLOUD_CLAIM_WITHIN_MS).toISOString(), night, minutes: definition.grant.limits.minutes,
        runnerId: null, externalStartId: null, passHash: null, runTokenHash: null, runId: null, outcomeCode: null, quotaUntil: null, createdAt: at, updatedAt: at,
      }
      // The database's open indexes refuse a second one of the occurrence or the member (another clock got there first).
      if (!deliveries.insert(row)) continue
      open++
      made++
      deps.log.info('cloud-dispatch', 'delivery reserved', { company: logId(companyId), delivery: logId(row.id), occurrence: logId(occ.id), attempt: row.attempt })
    }
    return made
  }

  /** The next night's start after a quota ran out without a time (company time → UTC). */
  function nextNight(companyId: string, nowMs: number): string {
    const zone = deps.timeZoneOf(companyId)
    const local = companyNow(nowMs, zone)
    // Inside a night now: the next one, the evening after the one the quota ran out in began.
    const night = cloudNightOf(local)
    const start = night === null ? nextCloudNightStart(local) : `${addDay(night, 1)}T${CLOUD_NIGHT.from}`
    return companyTimeToUtc(start, zone)
  }

  /** Ask the cloud to start each reserved delivery of the company not asked yet. Never throws; never awaited by the clock. */
  async function startReserved(companyId: string): Promise<number> {
    const starter = deps.starter
    if (!starter) return 0
    let started = 0
    for (const d of deliveries.open(companyId)) {
      if (d.state !== 'reserved' || d.passHash !== null) continue
      const pass = deps.ids.newToken()
      const at = clock.now()
      // The pass's hash first: a start whose answer is lost is never asked again with another pass (it lapses instead).
      if (!deliveries.move(companyId, d.id, ['reserved'], { passHash: deps.tokenDigest.digest(pass) }, at)) continue
      let answer: Awaited<ReturnType<CloudRunnerStarter['start']>>
      try {
        answer = await starter.start({ deliveryId: d.id, companyId, userId: d.userId, occurrenceId: d.occurrenceId, attempt: d.attempt, deadlineAt: d.deadlineAt, pass })
      } catch (error) {
        deps.log.warn('cloud-dispatch', 'start not answered', { company: logId(companyId), delivery: logId(d.id), error: logErrorName(error) })
        continue
      }
      const now = clock.now()
      if (answer.accepted) {
        if (deliveries.move(companyId, d.id, ['reserved'], { state: 'started', runnerId: answer.runnerId, externalStartId: answer.externalStartId }, now)) started++
        deps.log.info('cloud-dispatch', 'runner started', { company: logId(companyId), delivery: logId(d.id) })
        continue
      }
      const code = /^[A-Z0-9_]{1,60}$/.test(answer.code) ? answer.code : 'START_REFUSED'
      if (code === 'QUOTA_WAIT') {
        const told = answer.quotaWaitUntil ? Date.parse(answer.quotaWaitUntil) : NaN
        const until = Number.isFinite(told) && told > clock.nowMs() ? new Date(told).toISOString() : nextNight(companyId, clock.nowMs())
        deliveries.move(companyId, d.id, ['reserved'], { state: 'quota_wait', outcomeCode: code, quotaUntil: until }, now)
      } else {
        deliveries.move(companyId, d.id, ['reserved'], { state: 'refused', outcomeCode: code }, now)
      }
      deps.log.info('cloud-dispatch', 'start refused', { company: logId(companyId), delivery: logId(d.id), code: logCode(code) })
    }
    return started
  }

  return {
    scan,
    startReserved,
    /** Whether cloud runs are set up on this server (a starter is configured). */
    enabled: () => deps.starter !== null,
  }
}

function addDay(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export type CloudDispatch = ReturnType<typeof createCloudDispatch>
