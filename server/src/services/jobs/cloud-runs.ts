// これを外すと起きる事故：クラウドの実行係が会社・本人・回を自分で名乗れて、ほかの人の回を引き受けたり、人の「もう一度」や本人の画面の道に入れたりする（#1338）
/**
 * The cloud runner's way in (クラウド実行 Level 1, owner decisions 2026-12-19/20; the contract: shared/types/cloud-runner.ts). A
 * member's own runner — a stand-in for their PC on their own subscription — reaches the server only here, never with the
 * member's session and never by naming a company, a member or an occurrence itself:
 *
 * - **Who calls** (`callerOf`, the one place that makes a `CloudRunnerCaller`): the deployment's runner key and the runner's id
 *   on every request, and a pass — the delivery's one-time pass for the claim, the run's own pass after it (only their sha256
 *   is stored). The company, the member and the occurrence come from the delivery the pass belongs to; the member must still
 *   be in the company; the runner's id must be the one the start named. No key configured → no runner is taken at all.
 * - **What it may do**: claim the delivery's occurrence (once: the claim spends the pass), read the stop, renew, read the
 *   pinned Skill and the minutes of a meeting its turn named, finish once, look its run up. Each goes through the run core the
 *   PC uses (`aiRuns` with the cloud step, `jobRuns` for the turn and the finish), so the PC's guards hold: the stop, the job's
 *   state and version, the member's rights, the generation, the lease (#1314), the run machine (#1332), the one やること only
 *   its member sees. Never 「もう一度」, a reconciliation, a record token, the key broker or a member route — and a cloud run is
 *   never reached from a member's routes either (`aiRuns` `ownRun`).
 * - **The stop** (`aiStopCovers(…, 'cloud-run')`) is asked on every call: a stopped member's runner is refused (503), its renew
 *   too, so its AI stops within a minute.
 */
import { aiStopCovers } from '../../../shared/core/agent-stop'
import { CLOUD_QUOTA_WAIT_CODE, CLOUD_QUOTA_WAIT_MAX_MS } from '../../../shared/core/cloud-run-limits'
import { isContinuation } from '../../../shared/core/cloud-continue'
import { pathKey } from '../../../shared/core/paths'
import type { AgentStopPolicy } from '../../../shared/types/agent-stop'
import type { AiRunView } from '../../../shared/types/ai-runs'
import type { CloudClaimAnswer, CloudRunView, CloudSkillAnswer, CloudWorkClaimAnswer, CloudWorkTurn } from '../../../shared/types/cloud-runner'
import type { MinutesText } from '../../../shared/types/minutes'
import type { ShelfVersionContent } from '../../../shared/types/skill-shelf'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CloudDeliveryRepository, CloudDeliveryRow } from '../../ports/cloud-runner'
import type { TokenDigest } from '../../ports/key-broker'
import type { Transactions } from '../../ports/transactions'
import type { RunSubjectMember } from '../../ports/run-subjects'
import { logCode, logId, type SafeLog } from '../../lib/error-log'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import type { JobRuns } from '../job-runs'
import type { RunCaller } from '../ai-runs'

/** What the runner's identity is checked with: the headers as they came (the route reads nothing else of the request). */
export interface CloudRunnerCredentials {
  key: string | null
  runnerId: string | null
  /** `Bearer <pass>` (the claim's, then the run's). */
  authorization: string | null
}

/** The only way to make a caller: set by the class itself, not exported (`callerOf` uses it). */
let makeCaller: (delivery: CloudDeliveryRow, member: RunSubjectMember) => CloudRunnerCaller

/**
 * A runner the server resolved: its delivery, and the member it runs for — made only by `callerOf` (a checked type: casting
 * into one is a lint error, shared/guardrails/gates/cloud-runs.mjs).
 */
export class CloudRunnerCaller {
  private declare readonly checked: true
  private constructor(readonly delivery: Readonly<CloudDeliveryRow>, readonly member: Readonly<RunSubjectMember>) {
    Object.freeze(this)
  }

  static {
    makeCaller = (delivery, member) => new CloudRunnerCaller(Object.freeze({ ...delivery }), Object.freeze({ ...member }))
  }
}

/** The run core's part the runner reaches (services/ai-runs.ts): nothing a person's route only does. */
export interface CloudRunCore {
  claimCloud(member: RunSubjectMember, occurrenceId: string, runnerId: string, continuing?: boolean): Promise<Outcome<{ run: AiRunView; created: boolean }>>
  renew(member: RunSubjectMember, runId: string, body: unknown, via: RunCaller): Outcome<{ run: AiRunView }>
  finish(member: RunSubjectMember, runId: string, body: unknown, via: RunCaller): Outcome<{ run: AiRunView }>
  get(member: RunSubjectMember, runId: string, via: RunCaller): Outcome<{ run: AiRunView }>
  /** A 任せた仕事's run (概念の棚卸し 12-21 2-1): the member's own cloud runner claims it. Absent → a work goes only the older road. */
  claimCloudWork?(member: RunSubjectMember, workId: string, runnerId: string): Promise<Outcome<{ run: AiRunView; created: boolean }>>
  /** The holder gives its run back (`hand_over`) and `reserve` does the rest in the same transaction (a work's quota wait). */
  handOver?(member: RunSubjectMember, runId: string, body: unknown, reserve: (run: { id: string }, at: string) => Refusal | null, via: RunCaller, code: string): Outcome<{ run: AiRunView }>
}

export interface CloudRunsDeps {
  deliveries: CloudDeliveryRepository
  runs: CloudRunCore
  jobRuns: Pick<JobRuns, 'cloud' | 'writeStep'>
  clock: Clock
  ids: Pick<IdGenerator, 'newToken'>
  tokenDigest: TokenDigest
  /** The deployment's runner key (`CLOUD_RUNNER_KEY`); null → no runner is taken. Read at each call. */
  runnerKey: () => string | null
  /** The member as they are in the company now (services/access.ts `memberOf`), or null when they left. */
  memberOf: (companyId: string, userId: string) => RunSubjectMember | null
  aiStops: (member: RunSubjectMember) => AgentStopPolicy
  /** The runner's member left (ports/member-runners.ts `removed`): nothing it sends counts any more. */
  runnerRemoved: (runnerId: string) => boolean
  /** A meeting's minutes as outside text, read now with the member's own permission (services/minutes.ts `text`). */
  minutesText: (member: RunSubjectMember, meetingId: string, current: () => RunSubjectMember | null) => Promise<Outcome<MinutesText>>
  /** A shelf item's files at a version, as the member reads them (services/plugins/skill-shelf.ts `content`). */
  shelfContent: (member: RunSubjectMember, itemId: string, version: string) => Outcome<ShelfVersionContent>
  /** When a quota that ran out without a time is tried again (cloud-dispatch.ts `nightAfterQuota`, the company's zone). */
  nextNightAfterQuota: (companyId: string, nowMs: number) => string
  /**
   * 任せた仕事 (#1348, services/works): the way back for a work's delivery — may the cloud go on (a yes renews the work's hold),
   * what the work is, and its end. Absent → a work's delivery is refused at its claim.
   */
  works?: {
    cloudMayContinue(companyId: string, workId: string, leaseId: string): boolean
    cloudTurn(companyId: string, workId: string, leaseId: string): CloudWorkTurn | null
    cloudReturned(companyId: string, workId: string, leaseId: string, outcome: 'finished' | 'gave_back', progress?: unknown, result?: unknown): boolean
    /** Who will read what the run makes (its requester first, then its checker if another), or null when the cloud no longer holds it. */
    cloudReaders(companyId: string, workId: string, leaseId: string): string[] | null
    /** Its delivery may still be claimed now (cloud-dispatch.ts `workClaimable`: the window, the caps, the same day). */
    claimable(delivery: CloudDeliveryRow): boolean
    /**
     * A work its run holds (概念の棚卸し 12-21 2-1; services/works): what it is to do, who will read what it makes, whether that
     * run still holds it, and its give-back when the subscription's quota ran out — each null / false once that run no longer
     * holds it. Absent → a work goes only the older road.
     */
    runTurn?(companyId: string, workId: string, runId: string): CloudWorkTurn | null
    runReaders?(companyId: string, workId: string, runId: string): string[] | null
    runHolds?(companyId: string, workId: string, runId: string): boolean
    runGaveBack?(companyId: string, workId: string): boolean
  }
  /**
   * The company folders a work's runner reads (#1348 the work's inputs), as every one of `readers` reads them now
   * (adapters/company-files.ts `runnerCompanyFiles`: what any of them cannot read is not there, its name included). Absent → none.
   */
  companyFiles?: {
    tree(readers: readonly RunSubjectMember[], path: string, depth: number): Promise<unknown>
    content(readers: readonly RunSubjectMember[], path: string, offset: number): Promise<unknown>
  }
  /** One transaction for a work's end and its delivery's (and the member's quota wait). Absent → run as they come. */
  transactions?: Transactions
  log: SafeLog
}

/** How long a work's claimed delivery lasts at most (a work has no approved minutes; the runner's own ceiling). */
const CLOUD_WORK_DELIVERY_MS = 2 * 60 * 60_000


const UNKNOWN = () => refuse('unauthorized', 'この実行係は確かめられませんでした。', { code: 'RUNNER_UNKNOWN' })
const NOT_SET_UP = () => refuse('not-found', 'Not found', { code: 'RUNNER_NOT_SET_UP' })
const GONE = () => refuse('conflict', 'この配る予約は、もう使えません。', { code: 'DELIVERY_GONE' })
const STOPPED = () => refuse('unavailable', '管理者が AI の動きを止めています。再開されるまで使えません。', { code: 'AI_STOPPED' })
const NOT_IN_TURN = () => refuse('forbidden', 'この回で読めるものではありません。', { code: 'MEETING_NOT_IN_TURN' })
const RUNNER_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

/** Every refusal the runner reads carries a code (the contract): one the run core answered without gets `BAD_REQUEST`. */
function coded<T>(o: Outcome<T>): Outcome<T> {
  if (o.ok || typeof o.body.code === 'string') return o
  return { ...o, body: { ...o.body, code: o.kind === 'bad-request' ? 'BAD_REQUEST' : o.kind === 'conflict' ? 'CONFLICT' : 'REFUSED' } }
}

export function createCloudRuns(deps: CloudRunsDeps) {
  const { deliveries, clock } = deps
  const hashOf = (text: string) => deps.tokenDigest.digest(text)

  /**
   * Who calls: the deployment's key, the runner's id and a pass, resolved to a delivery and its member — or a refusal that
   * names nothing. `pass`: which pass this call takes (the claim's one-time pass, or the run's own).
   */
  function callerOf(c: CloudRunnerCredentials, pass: 'claim' | 'run', lookUp = false): CloudRunnerCaller | Refusal {
    // No credential at all: 401 (as every route without its credential), before saying whether runners are set up.
    if (c.key === null || c.authorization === null) return UNKNOWN()
    const key = deps.runnerKey()
    if (key === null) return NOT_SET_UP()
    if (hashOf(c.key) !== hashOf(key)) return UNKNOWN()
    if (c.runnerId === null || !RUNNER_ID_RE.test(c.runnerId)) return UNKNOWN()
    // A runner whose member left: its passes are over, also once they are back (then with another runner).
    if (deps.runnerRemoved(c.runnerId)) return UNKNOWN()
    const m = /^Bearer ([A-Za-z0-9_-]{32,200})$/.exec(c.authorization ?? '')
    if (!m) return UNKNOWN()
    const delivery = pass === 'claim' ? deliveries.byPassHash(hashOf(m[1])) : deliveries.byRunTokenHash(hashOf(m[1]))
    if (!delivery) return UNKNOWN()
    // The runner the start named (and, when the start's answer was lost, none named yet: the claim names it).
    if (delivery.runnerId !== null ? delivery.runnerId !== c.runnerId : pass !== 'claim') return UNKNOWN()
    // The claim: a delivery not claimed yet. A call of the run: one its claim holds — and the lookup after a lost finish's
    // answer also one its finish ended.
    const states = pass === 'claim' ? ['reserved', 'started'] : lookUp ? ['claimed', 'ended', ...(delivery.kind === 'work' ? ['quota_wait'] : [])] : ['claimed']
    if (!states.includes(delivery.state)) return GONE()
    // Its deadline (the claim's; once claimed, the run's approved minutes): past it nothing more — but the lookup.
    if (!lookUp && clock.nowMs() >= Date.parse(delivery.deadlineAt)) return GONE()
    const member = deps.memberOf(delivery.companyId, delivery.userId)
    if (member === null) return GONE()
    return makeCaller(delivery, member)
  }

  /** The stop in force for the caller's member stops every call of its runner. */
  const stopped = (caller: CloudRunnerCaller) => aiStopCovers(deps.aiStops(caller.member), 'cloud-run')

  /** Who calls with the run's pass, not stopped: the caller and its run, or a refusal. */
  function running(c: CloudRunnerCredentials): { caller: CloudRunnerCaller; runId: string } | Refusal {
    const caller = callerOf(c, 'run')
    if (!(caller instanceof CloudRunnerCaller)) return caller
    if (stopped(caller)) return STOPPED()
    // A work's delivery under an older build's hold has no run of the run core: only that hold's roads (`workRunning`) take it.
    if ((caller.delivery.kind === 'work' && caller.delivery.leaseId) || !caller.delivery.runId) return GONE()
    return { caller, runId: caller.delivery.runId }
  }

  const runView = (r: AiRunView, createdAt?: string): CloudRunView =>
    ({ id: r.id, generation: r.generation, state: r.state, claimExpiresAt: r.claimExpiresAt, createdAt: createdAt ?? r.createdAt })
  /** The quota wait of a run the caller holds (`POST /quota-wait`, and a finish that says `QUOTA_WAIT`). */
  function quotaWait(r: { caller: CloudRunnerCaller; runId: string }, body: unknown): Outcome<{ until: string }> {
      const b = (typeof body === 'object' && body !== null ? body : {}) as { generation?: unknown; until?: unknown }
      if (typeof b.generation !== 'number' || !Number.isInteger(b.generation) || b.generation < 1) return refuse('bad-request', 'generation is a whole number ≥ 1', { code: 'BAD_REQUEST' })
      if (b.until !== undefined && (typeof b.until !== 'string' || b.until.length > 40)) return refuse('bad-request', 'until is an ISO time', { code: 'BAD_REQUEST' })
      const nowMs = clock.nowMs()
      const told = typeof b.until === 'string' ? Date.parse(b.until) : NaN
      // The provider's time as given (one already past: nothing waits), capped; the next night only when it gave none.
      const until = Number.isFinite(told)
        ? new Date(Math.min(told, nowMs + CLOUD_QUOTA_WAIT_MAX_MS)).toISOString()
        : deps.nextNightAfterQuota(r.caller.delivery.companyId, nowMs)
      // All in the run's transaction: the run closed, the occurrence waiting, the member's wait and the delivery's state —
      // a stop halfway never leaves a closed run whose delivery a scan would count as a failed try.
      const refused = deps.jobRuns.cloud.quotaWait(r.caller.member, r.runId, b.generation, (at) => {
        deliveries.waitForQuota(r.caller.delivery.companyId, r.caller.member.userId, until, at)
        if (!deliveries.move(r.caller.delivery.companyId, r.caller.delivery.id, ['claimed'], { state: 'quota_wait', outcomeCode: 'QUOTA_WAIT', quotaUntil: until }, at)) {
          throw new Error('quota wait: the delivery moved')
        }
      })
      if (refused) return refused
      deps.log.info('cloud-runner', 'quota wait', { company: logId(r.caller.delivery.companyId), run: logId(r.runId) })
      return ok({ until })
  }

  /** Who calls for a work's delivery (#1348): the caller, the work and its hold id — or a refusal. */
  function workRunning(c: CloudRunnerCredentials, lookUp = false): { caller: CloudRunnerCaller; workId: string; leaseId: string } | Refusal | null {
    const caller = callerOf(c, 'run', lookUp)
    if (!(caller instanceof CloudRunnerCaller)) return caller
    if (caller.delivery.kind !== 'work' || !caller.delivery.leaseId) return null
    if (!lookUp && stopped(caller)) return STOPPED()
    if (!deps.works) return GONE()
    return { caller, workId: caller.delivery.occurrenceId, leaseId: caller.delivery.leaseId }
  }
  /** A work's end, its delivery's and the member's wait together (all or nothing), when the server gives one transaction. */
  const inOne = (work: () => boolean): boolean => (deps.transactions ? deps.transactions.run(work) : work())

  /**
   * The subscription's quota ran out during a work (`POST /quota-wait`, or a finish that says so): the work is given back (it
   * waits again with what was saved), the member waits until the provider's time (capped; the next night when it gave none)
   * and the delivery ends as a quota wait — all in one transaction. Never a paid road.
   */
  function workQuotaWait(w: { caller: CloudRunnerCaller; workId: string; leaseId: string }, body: unknown): Outcome<{ until: string }> {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { until?: unknown }
    if (b.until !== undefined && (typeof b.until !== 'string' || b.until.length > 40)) return refuse('bad-request', 'until is an ISO time', { code: 'BAD_REQUEST' })
    const nowMs = clock.nowMs()
    const told = typeof b.until === 'string' ? Date.parse(b.until) : NaN
    const until = Number.isFinite(told) ? new Date(Math.min(told, nowMs + CLOUD_QUOTA_WAIT_MAX_MS)).toISOString() : deps.nextNightAfterQuota(w.caller.delivery.companyId, nowMs)
    const d = w.caller.delivery
    const waited = inOne(() => {
      if (!deps.works?.cloudReturned(d.companyId, w.workId, w.leaseId, 'gave_back')) return false
      deliveries.waitForQuota(d.companyId, w.caller.member.userId, until, clock.now())
      if (!deliveries.move(d.companyId, d.id, ['claimed'], { state: 'quota_wait', outcomeCode: 'QUOTA_WAIT', quotaUntil: until }, clock.now())) throw new Error('work quota wait: the delivery moved')
      return true
    })
    return waited ? ok({ until }) : refuse('conflict', 'この仕事は、もうこの実行係のものではありません。', { code: 'RUN_SUPERSEDED' })
  }

  /**
   * A work's quota wait on its run's road (the subscription's limit is used up): in the run's give-back transaction the run returns
   * its lease (nothing counted as a failure), the work waits again with what was saved, the member waits until the provider's time
   * (capped; the next night when it gave none) and the delivery ends as a quota wait. Never a paid road.
   */
  function workRunQuotaWait(r: { caller: CloudRunnerCaller; runId: string }, body: unknown): Outcome<{ until: string }> {
    const b = (typeof body === 'object' && body !== null ? body : {}) as { generation?: unknown; until?: unknown }
    if (typeof b.generation !== 'number' || !Number.isInteger(b.generation) || b.generation < 1) return refuse('bad-request', 'generation is a whole number ≥ 1', { code: 'BAD_REQUEST' })
    if (b.until !== undefined && (typeof b.until !== 'string' || b.until.length > 40)) return refuse('bad-request', 'until is an ISO time', { code: 'BAD_REQUEST' })
    if (!deps.runs.handOver || !deps.works?.runGaveBack) return GONE()
    const nowMs = clock.nowMs()
    const told = typeof b.until === 'string' ? Date.parse(b.until) : NaN
    const until = Number.isFinite(told) ? new Date(Math.min(told, nowMs + CLOUD_QUOTA_WAIT_MAX_MS)).toISOString() : deps.nextNightAfterQuota(r.caller.delivery.companyId, nowMs)
    const d = r.caller.delivery
    const given = deps.runs.handOver(r.caller.member, r.runId, { generation: b.generation }, (_run, at) => {
      if (!deps.works?.runGaveBack?.(d.companyId, d.occurrenceId)) return refuse('conflict', 'この仕事は、もうこの実行係のものではありません。', { code: 'RUN_SUPERSEDED' })
      deliveries.waitForQuota(d.companyId, r.caller.member.userId, until, at)
      if (!deliveries.move(d.companyId, d.id, ['claimed'], { state: 'quota_wait', outcomeCode: 'QUOTA_WAIT', quotaUntil: until }, at)) throw new Error('work quota wait: the delivery moved')
      return null
    }, 'cloud-runner', 'QUOTA_WAIT')
    if (!given.ok) return coded(given)
    deps.log.info('cloud-runner', 'work quota wait', { company: logId(d.companyId), run: logId(r.runId) })
    return ok({ until })
  }

  /**
   * A work's claim on its run's road (概念の棚卸し 12-21 2-1): the pass spent first (as an occurrence's), then the run core's claim
   * (the stop, generations, one open run per work) whose subject — the work — says whether it may run now and takes it; the turn
   * is what that run holds. The delivery lasts `CLOUD_WORK_DELIVERY_MS` from the claim.
   */
  async function claimWorkRun(caller: CloudRunnerCaller, runnerId: string, runToken: string): Promise<Outcome<CloudWorkClaimAnswer & { created: boolean }>> {
    const d = caller.delivery
    const close = (code: string) => deliveries.move(d.companyId, d.id, ['claimed'], { state: 'ended', outcomeCode: code }, clock.now())
    if (!deps.works?.claimable(d) || !deps.runs.claimCloudWork || !deps.works.runTurn) {
      deliveries.move(d.companyId, d.id, ['reserved', 'started'], { state: 'ended', outcomeCode: 'CLAIM_REFUSED' }, clock.now())
      return GONE()
    }
    if (!deliveries.move(d.companyId, d.id, ['reserved', 'started'], { state: 'claimed', runnerId, runTokenHash: hashOf(runToken) }, clock.now())) return GONE()
    const claimed = await deps.runs.claimCloudWork(caller.member, d.occurrenceId, runnerId)
    if (!claimed.ok) {
      close('CLAIM_REFUSED')
      deps.log.info('cloud-runner', 'claim refused', { company: logId(d.companyId), delivery: logId(d.id), code: logCode(typeof claimed.body.code === 'string' ? claimed.body.code : null) })
      return coded(claimed)
    }
    const run = claimed.value.run
    const turn = deps.works.runTurn(d.companyId, d.occurrenceId, run.id)
    if (!turn) { close('CLAIM_REFUSED'); return GONE() }
    if (!deliveries.move(d.companyId, d.id, ['claimed'], { runId: run.id, runGeneration: run.generation, deadlineAt: new Date(clock.nowMs() + CLOUD_WORK_DELIVERY_MS).toISOString() }, clock.now())) return GONE()
    deps.log.info('cloud-runner', 'work claimed', { company: logId(d.companyId), delivery: logId(d.id), run: logId(run.id) })
    // The runner counts its time from `createdAt`: this claim's (a run taken over began long ago — Codex, #1).
    return ok({ kind: 'work', created: claimed.value.created, run: runView(run, clock.now()), runToken, work: turn })
  }

  const workView = (workId: string, state: string, createdAt: string): CloudRunView =>
    ({ id: workId, generation: 1, state, claimExpiresAt: new Date(clock.nowMs() + 15 * 60_000).toISOString(), createdAt })
  const isWork = (w: ReturnType<typeof workRunning>): w is { caller: CloudRunnerCaller; workId: string; leaseId: string } => w !== null && !('ok' in w)

  /**
   * A work's claim (#1348): the pass spent first (as an occurrence's), then the works service asked whether the cloud still
   * holds it under this offer's hold id — a yes renews that hold — and what it is. Not held any more: the delivery is over.
   */
  function claimWork(caller: CloudRunnerCaller, runnerId: string, runToken: string): Outcome<CloudWorkClaimAnswer & { created: boolean }> {
    const d = caller.delivery
    if (!deps.works?.claimable(d)) {
      deliveries.move(d.companyId, d.id, ['reserved', 'started'], { state: 'ended', outcomeCode: 'CLAIM_REFUSED' }, clock.now())
      return GONE()
    }
    if (!deliveries.move(d.companyId, d.id, ['reserved', 'started'], { state: 'claimed', runnerId, runTokenHash: hashOf(runToken) }, clock.now())) return GONE()
    const close = (code: string) => deliveries.move(d.companyId, d.id, ['claimed'], { state: 'ended', outcomeCode: code }, clock.now())
    const turn = d.leaseId && deps.works && deps.works.cloudMayContinue(d.companyId, d.occurrenceId, d.leaseId) ? deps.works.cloudTurn(d.companyId, d.occurrenceId, d.leaseId) : null
    if (!turn) { close('CLAIM_REFUSED'); return GONE() }
    deliveries.move(d.companyId, d.id, ['claimed'], { deadlineAt: new Date(clock.nowMs() + CLOUD_WORK_DELIVERY_MS).toISOString() }, clock.now())
    deps.log.info('cloud-runner', 'work claimed', { company: logId(d.companyId), delivery: logId(d.id), work: logId(d.occurrenceId) })
    return ok({ kind: 'work', created: true, run: workView(d.occurrenceId, 'running', d.createdAt), runToken, work: turn })
  }

  const ended = (caller: CloudRunnerCaller, code: string) => deliveries.move(caller.delivery.companyId, caller.delivery.id, ['claimed'], { state: 'ended', outcomeCode: code }, clock.now())

  return {
    /** POST /claim — the delivery's occurrence, once; the run's own pass in the answer. */
    async claim(c: CloudRunnerCredentials): Promise<Outcome<((CloudClaimAnswer & { kind?: 'occurrence' }) | CloudWorkClaimAnswer) & { created: boolean }>> {
      const caller = callerOf(c, 'claim')
      if (!(caller instanceof CloudRunnerCaller)) return caller
      if (stopped(caller)) return STOPPED()
      const d = caller.delivery
      const runnerId = c.runnerId as string
      const runToken = deps.ids.newToken()
      if (d.kind === 'work') return d.leaseId ? claimWork(caller, runnerId, runToken) : claimWorkRun(caller, runnerId, runToken)
      // The claim's pass is spent first, before the run core is asked (a second claim with it — a retried request, another
      // runner — finds it claimed and takes nothing): from not claimed yet, `started` too (another server may have written it).
      if (!deliveries.move(d.companyId, d.id, ['reserved', 'started'], { state: 'claimed', runnerId, runTokenHash: hashOf(runToken) }, clock.now())) return GONE()
      const close = (code: string) => deliveries.move(d.companyId, d.id, ['claimed'], { state: 'ended', outcomeCode: code }, clock.now())
      // A continuation (Level 2–3) takes the `auto` job's run that is there — the same run, its generation raised.
      const claimed = await deps.runs.claimCloud(caller.member, d.occurrenceId, runnerId, isContinuation(d.reason))
      if (!claimed.ok) {
        close('CLAIM_REFUSED')
        const refusedCode = typeof claimed.body.code === 'string' ? claimed.body.code : null
        deps.log.info('cloud-runner', 'claim refused', { company: logId(d.companyId), delivery: logId(d.id), code: logCode(refusedCode) })
        return coded(claimed)
      }
      const turn = deps.jobRuns.cloud.turn(caller.member, claimed.value.run.id)
      const procedure = turn?.procedure
      if (!turn || !procedure || procedure.source !== 'shelf_skill') {
        // Its job stopped running between the claim and now: the run's lease runs out by itself; this delivery is over.
        close('CLAIM_REFUSED')
        return GONE()
      }
      // The delivery lasts as long as the run may (its approved minutes from the first claim), then lapses.
      if (!deliveries.move(d.companyId, d.id, ['claimed'], { runId: claimed.value.run.id, deadlineAt: turn.deadlineAt }, clock.now())) return GONE()
      deps.log.info('cloud-runner', 'claimed', { company: logId(d.companyId), delivery: logId(d.id), run: logId(claimed.value.run.id) })
      return ok({
        created: claimed.value.created, run: runView(claimed.value.run), runToken,
        turn: { occurrenceId: d.occurrenceId, procedure, grant: turn.grant, meetings: turn.meetings ?? [], confirmed: turn.confirmed, deadlineAt: turn.deadlineAt },
      })
    },

    /** GET /stop — the server's judgement only (a work's: also stopped once the cloud no longer holds it). */
    stop(c: CloudRunnerCredentials): Outcome<{ stopped: boolean }> {
      // Asked before the claim too (with the delivery's one-time pass, which it does not spend), and with the run's own after.
      const asRun = callerOf(c, 'run')
      const caller = asRun instanceof CloudRunnerCaller ? asRun : callerOf(c, 'claim')
      if (!(caller instanceof CloudRunnerCaller)) return caller
      if (caller.delivery.kind === 'work' && caller.delivery.leaseId) {
        const held = !!deps.works?.cloudMayContinue(caller.delivery.companyId, caller.delivery.occurrenceId, caller.delivery.leaseId)
        return ok({ stopped: stopped(caller) || !held })
      }
      // A work its run holds: stopped too once that run no longer holds it (stopped, moved on, its lease ran out).
      if (caller.delivery.kind === 'work' && asRun instanceof CloudRunnerCaller && caller.delivery.runId) {
        return ok({ stopped: stopped(caller) || !deps.works?.runHolds?.(caller.delivery.companyId, caller.delivery.occurrenceId, caller.delivery.runId) })
      }
      return ok({ stopped: stopped(caller) })
    },

    /** POST /renew { generation } — refused while stopped (the runner stops its AI). */
    renew(c: CloudRunnerCredentials, body: unknown): Outcome<{ run: CloudRunView }> {
      const w = workRunning(c)
      if (w !== null) {
        if (!isWork(w)) return w
        // The work's hold, renewed only while the cloud may still go on (stopped, left, disconnected, moved: refused).
        if (!deps.works?.cloudMayContinue(w.caller.delivery.companyId, w.workId, w.leaseId)) return refuse('conflict', 'この仕事は、もうこの実行係のものではありません。', { code: 'RUN_SUPERSEDED' })
        return ok({ run: workView(w.workId, 'running', w.caller.delivery.createdAt) })
      }
      const r = running(c)
      if ('ok' in r) return r
      const renewed = deps.runs.renew(r.caller.member, r.runId, body, 'cloud-runner')
      return renewed.ok ? ok({ run: runView(renewed.value.run) }) : coded(renewed)
    },

    /** GET /skill — the pinned shelf Skill's files at the pinned version, and nothing else. */
    skill(c: CloudRunnerCredentials): Outcome<CloudSkillAnswer> {
      const r = running(c)
      if ('ok' in r) return r
      if (r.caller.delivery.kind === 'work') return GONE()
      const run = deps.jobRuns.cloud.procedure(r.caller.member, r.runId)
      if (!run || run.kind !== 'procedure' || run.procedure.source !== 'shelf_skill') return GONE()
      const content = deps.shelfContent(r.caller.member, run.procedure.item, run.procedure.fingerprint)
      if (!content.ok) return content
      return ok({ name: content.value.name, version: content.value.version, files: content.value.files.map(f => ({ path: f.path, base64: f.base64 })) })
    },

    /** GET /minutes/:meetingId — only a meeting its turn named, read now with the member's permission. */
    async minutes(c: CloudRunnerCredentials, meetingId: string): Promise<Outcome<Pick<MinutesText, 'header' | 'text' | 'footer' | 'truncated'>>> {
      const r = running(c)
      if ('ok' in r) return r
      if (r.caller.delivery.kind === 'work') return GONE()
      if (deps.jobRuns.cloud.minutesRefusal(r.caller.member, r.runId, meetingId)) return NOT_IN_TURN()
      // Asked again after Google answered and before anything leaves: the runner, its run and the stop as they are then.
      const current = () => {
        const again = running(c)
        return 'ok' in again || deps.jobRuns.cloud.minutesRefusal(again.caller.member, again.runId, meetingId) ? null : again.caller.member
      }
      const read = await deps.minutesText(r.caller.member, meetingId, current)
      return read.ok ? ok({ header: read.value.header, text: read.value.text, footer: read.value.footer, truncated: read.value.truncated }) : read
    },

    /** POST /finish — once, at the claim's generation: the PC's completion (the one やること only its member sees). */
    finish(c: CloudRunnerCredentials, body: unknown): Outcome<{ run: CloudRunView }> {
      const w = workRunning(c)
      if (w !== null) {
        if (!isWork(w)) return w
        const b = (typeof body === 'object' && body !== null ? body : {}) as { outcome?: unknown; progress?: unknown; result?: unknown; failure?: { code?: unknown } }
        if (b.outcome !== 'done' && b.outcome !== 'failed') return refuse('bad-request', 'outcome is done or failed', { code: 'BAD_REQUEST' })
        // A failure that says the subscription's quota ran out is the quota wait itself (as an occurrence's: never a plain give-back).
        if (b.outcome === 'failed' && b.failure?.code === CLOUD_QUOTA_WAIT_CODE) {
          const waited = workQuotaWait(w, {})
          return waited.ok ? ok({ run: workView(w.workId, 'retry_later', w.caller.delivery.createdAt) }) : waited
        }
        const outcome = b.outcome === 'done' ? 'finished' as const : 'gave_back' as const
        const returned = inOne(() => {
          if (!deps.works?.cloudReturned(w.caller.delivery.companyId, w.workId, w.leaseId, outcome, b.progress, b.result)) return false
          if (!ended(w.caller, outcome === 'finished' ? 'FINISHED' : 'FINISHED_FAILED')) throw new Error('work finish: the delivery moved')
          return true
        })
        if (!returned) return refuse('conflict', 'この仕事は、もうこの実行係のものではありません。', { code: 'RUN_SUPERSEDED' })
        deps.log.info('cloud-runner', 'work returned', { company: logId(w.caller.delivery.companyId), work: logId(w.workId), state: logCode(outcome) })
        return ok({ run: workView(w.workId, outcome === 'finished' ? 'done' : 'retry_later', w.caller.delivery.createdAt) })
      }
      const r = running(c)
      if ('ok' in r) return r
      // A finish that says the subscription's quota ran out (`failure.code: 'QUOTA_WAIT'`, as the runner of #1339 sends it) is
      // the quota wait itself — never a temporary failure counted toward a person.
      const fb = typeof body === 'object' && body !== null ? body as { generation?: unknown; failure?: { code?: unknown } } : {}
      const isWorkRun = r.caller.delivery.kind === 'work'
      if (isWorkRun && fb.failure?.code === CLOUD_QUOTA_WAIT_CODE) {
        const waited = workRunQuotaWait(r, { generation: fb.generation })
        if (!waited.ok) return waited
        const got = deps.runs.get(r.caller.member, r.runId, 'cloud-runner')
        return got.ok ? ok({ run: runView(got.value.run) }) : coded(got)
      }
      if (fb.failure?.code === CLOUD_QUOTA_WAIT_CODE) {
        const waited = quotaWait(r, { generation: fb.generation })
        if (!waited.ok) return waited
        const got = deps.runs.get(r.caller.member, r.runId, 'cloud-runner')
        return got.ok ? ok({ run: runView(got.value.run) }) : coded(got)
      }
      // A failure the runner reports is never `unknown-result`: nothing it did reached outside (it has no outside power).
      if (typeof body === 'object' && body !== null && (body as { failure?: { class?: unknown } }).failure?.class === 'unknown-result') {
        return refuse('bad-request', 'failure.class is temporary, permission or bad-input', { code: 'BAD_REQUEST' })
      }
      // Meetings were found: 「nothing」 is not an answer (the next occurrence starts after them: they would never be read).
      if (!isWorkRun && typeof body === 'object' && body !== null && (body as { jobResult?: unknown }).jobResult === 'nothing'
        && (deps.jobRuns.cloud.turn(r.caller.member, r.runId)?.meetings?.length ?? 0) > 0) {
        return refuse('bad-request', '会議が見つかった回は「することがない」で終われません。', { code: 'JOB_NOTHING_REFUSED' })
      }
      // The run's end and its delivery's together: nothing sees a finished run whose delivery still looks unfinished.
      const end = () => {
        const f = deps.runs.finish(r.caller.member, r.runId, body, 'cloud-runner')
        if (f.ok && isWorkRun && !ended(r.caller, f.value.run.state === 'done' ? 'FINISHED' : 'FINISHED_FAILED')) throw new Error('work finish: the delivery moved')
        return f
      }
      const finished = isWorkRun && deps.transactions ? deps.transactions.run(end) : end()
      if (!finished.ok) return coded(finished)
      // Whatever the finish did (done, or a failure that waits for its retry time or a person), this delivery is over: the
      // runner's work for it ended, and a retry is the next delivery's (the dispatch hands the run out again when it may).
      if (!isWorkRun) ended(r.caller, finished.value.run.state === 'done' ? 'FINISHED' : 'FINISHED_FAILED')
      deps.log.info('cloud-runner', 'finished', { company: logId(r.caller.delivery.companyId), run: logId(r.runId), state: logCode(finished.value.run.state) })
      return ok({ run: runView(finished.value.run) })
    },

    /**
     * POST /quota-wait { generation, until? } — the subscription's limit is used up (the CLI said so): the run ends without a
     * failure, the occurrence waits for the next window, and no delivery of this member is made before `until` (the
     * provider's time, at most `CLOUD_QUOTA_WAIT_MAX_MS` ahead; absent or not a time = the next night). Never a paid road.
     */
    quotaWait(c: CloudRunnerCredentials, body: unknown): Outcome<{ until: string }> {
      const w = workRunning(c)
      if (w !== null) {
        if (!isWork(w)) return w
        return workQuotaWait(w, body)
      }
      const r = running(c)
      if ('ok' in r) return r
      return r.caller.delivery.kind === 'work' ? workRunQuotaWait(r, body) : quotaWait(r, body)
    },

    /**
     * POST /steps { generation, key, note } — one confirmed step of a continuation (Level 2–3): the runner holding the run at
     * its generation, for a meeting of its turn. The note is never logged.
     */
    steps(c: CloudRunnerCredentials, body: unknown): Outcome<{ step: { key: string; note: string }; created: boolean }> {
      const r = running(c)
      if ('ok' in r) return r
      if (r.caller.delivery.kind === 'work') return GONE()
      return coded(deps.jobRuns.writeStep(r.caller.member, r.runId, body, 'cloud-runner'))
    },

    /**
     * GET /files?path=&depth= and GET /file?path=&offset= — a work's runner reads the company folders its work names, and only
     * those (a path inside one of the turn's inputs), as the member reads them now. Asked of a work's delivery only, while the
     * cloud holds the work (its hold renewed); a folder the member no longer reads is not there (nor its name), and a work
     * naming one gets no turn at all (works `cloudTurn`). The server only reads: it never writes the repository.
     */
    async workFiles(c: CloudRunnerCredentials, kind: 'tree' | 'content', rawPath: unknown, n: number): Promise<Outcome<unknown>> {
      const old = workRunning(c)
      if (old !== null && !isWork(old)) return old
      // The older hold's road (its hold renewed), or the run's: the work as that run holds it now.
      let w: { caller: CloudRunnerCaller; workId: string }
      let turn: CloudWorkTurn | null
      let readersOfWork: () => string[] | null
      if (old !== null) {
        const d = old.caller.delivery
        if (!deps.works?.cloudMayContinue(d.companyId, old.workId, old.leaseId)) return refuse('conflict', 'この仕事は、もうこの実行係のものではありません。', { code: 'RUN_SUPERSEDED' })
        w = old
        turn = deps.works.cloudTurn(d.companyId, old.workId, old.leaseId)
        readersOfWork = () => deps.works?.cloudReaders(d.companyId, old.workId, old.leaseId) ?? null
      } else {
        const r = running(c)
        if ('ok' in r) return r
        const d = r.caller.delivery
        if (d.kind !== 'work' || !deps.works?.runTurn || !deps.works.runReaders) return GONE()
        w = { caller: r.caller, workId: d.occurrenceId }
        turn = deps.works.runTurn(d.companyId, d.occurrenceId, r.runId)
        if (!turn) return refuse('conflict', 'この仕事は、もうこの実行係のものではありません。', { code: 'RUN_SUPERSEDED' })
        readersOfWork = () => deps.works?.runReaders?.(d.companyId, d.occurrenceId, r.runId) ?? null
      }
      if (!deps.companyFiles) return refuse('not-found', 'Not found', { code: 'NO_COMPANY_FOLDER' })
      const d = w.caller.delivery
      const path = typeof rawPath === 'string' ? rawPath.normalize('NFC').replace(/^\/+|\/+$/g, '') : ''
      if (!turn || path.length === 0 || path.length > 500 || path.split('/').some(s => s === '' || s === '.' || s === '..')) return NOT_IN_TURN()
      const key = pathKey(path)
      if (!turn.inputs.some(i => key === pathKey(i) || key.startsWith(`${pathKey(i)}/`))) return NOT_IN_TURN()
      // Read as everyone who will read what the run makes reads now (the member, and the work's checker if another): a
      // private folder only the member reads, below the work's folder, never reaches the checker through the result. A
      // checker who left: nothing is read.
      const readers = (readersOfWork() ?? []).map(u => (u === w.caller.member.userId ? w.caller.member : deps.memberOf(d.companyId, u)))
      if (readers.length === 0 || readers[0] !== w.caller.member || readers.some(r => r === null)) return refuse('not-found', 'このフォルダやファイルは読めません。', { code: 'FILE_NOT_READABLE' })
      const who = readers as RunSubjectMember[]
      try {
        const read = kind === 'tree' ? await deps.companyFiles.tree(who, path, Math.min(Math.max(1, n), 5)) : await deps.companyFiles.content(who, path, Math.max(1, n))
        // The member may have left while it was read.
        return deps.runnerRemoved(c.runnerId as string) ? UNKNOWN() : ok(read)
      } catch {
        return refuse('not-found', 'このフォルダやファイルは読めません。', { code: 'FILE_NOT_READABLE' })
      }
    },

    /** GET /run — whether a finish whose answer was lost was taken (never a second finish). */
    run(c: CloudRunnerCredentials): Outcome<{ run: CloudRunView }> {
      // A delivery that ended with its finish still answers its run (the lookup after a lost answer).
      const caller = callerOf(c, 'run', true)
      if (!(caller instanceof CloudRunnerCaller)) return caller
      if (caller.delivery.kind === 'work' && caller.delivery.leaseId) {
        const d = caller.delivery
        const state = d.state === 'claimed' ? 'running' : d.outcomeCode === 'FINISHED' ? 'done' : 'retry_later'
        return ok({ run: workView(d.occurrenceId, state, d.createdAt) })
      }
      if (!caller.delivery.runId) return GONE()
      // A work's delivery that is over answers what became of this runner's own claim (its generation), whatever its run did
      // since — given back at a quota wait, or taken over by the next delivery (Codex, #6).
      const d = caller.delivery
      if (d.kind === 'work' && d.state !== 'claimed') {
        const state = d.outcomeCode === 'FINISHED' ? 'done' : d.outcomeCode === 'FINISHED_FAILED' || d.state === 'quota_wait' ? 'retry_later' : null
        return state === null || !d.runGeneration ? GONE() : ok({ run: { id: d.runId as string, generation: d.runGeneration, state, claimExpiresAt: null, createdAt: d.createdAt } })
      }
      const got = deps.runs.get(caller.member, caller.delivery.runId, 'cloud-runner')
      // A work's delivery still claimed whose run is closed: it was stopped (a finish ends both together) — never "done".
      if (got.ok && d.kind === 'work' && got.value.run.state === 'done') return GONE()
      return got.ok ? ok({ run: runView(got.value.run) }) : coded(got)
    },

  }
}

export type CloudRuns = ReturnType<typeof createCloudRuns>
