/**
 * 「任せた仕事」 (shared/core/works.ts) and クラウド実行 (the members' own runners): their wiring. Part of the composition root;
 * like composition.ts, this module may import adapters. src/composition.ts calls each function once, where its services
 * were built before (the order of construction is the root's):
 *
 * - `wireMemberRunners`: the runners' Worker, from the environment or a test's own starter.
 * - `wireWorks`: the works, before the records they hand their checks to.
 * - `wireCloudRuns`: the dispatch, the hand-over, the member's connection and the runner's own route, after the runs.
 */
import type Database from 'better-sqlite3'
import { WORK_CLOUD_RUN_STEP } from '../../shared/core/ai-runs'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import type { RecordSwitch } from '../../shared/core/record-switches'
import { httpCloudRunner } from '../adapters/cloud-runner-http'
import { runnerCompanyFiles } from '../adapters/company-files'
import { sqliteCloudDeliveries } from '../adapters/sqlite/cloud-deliveries'
import { sqliteMemberRunners } from '../adapters/sqlite/member-runners'
import { sqliteWorks } from '../adapters/sqlite/works'
import { sha256TokenDigest } from '../adapters/system'
import { newRunnerNumber } from '../lib/cloud-runner-number'
import { cloudRunnerKey, cloudRunnerSetup } from '../lib/config'
import { logError, safeLog } from '../lib/error-log'
import type { CloudRunnerStarter } from '../ports/cloud-runner'
import type { CompanyRepository } from '../ports/companies'
import type { MembershipRepository } from '../ports/memberships'
import type { Member } from '../services/access'
import type { AgentStopService } from '../services/agent-stops'
import type { AiRunService } from '../services/ai-runs'
import type { createJobRuns } from '../services/job-runs'
import { createCloudDispatch, nightAfterQuota } from '../services/jobs/cloud-dispatch'
import { companyCloudLimits, createCloudHandover } from '../services/jobs/cloud-handover'
import { createCloudRunnerConnection } from '../services/jobs/cloud-runner-connection'
import { createCloudRuns } from '../services/jobs/cloud-runs'
import type { createSkillShelfService } from '../services/plugins'
import type { ServiceRecordWriter } from '../services/record-engine'
import { createWorkService } from '../services/works'
import type { wireMeetings } from './meetings'
import type { CompositionShared } from './shared'

/** `given`: a caller's own starter (tests; null: none), else the environment's. */
export function wireMemberRunners(conn: Database.Database, given: CloudRunnerStarter | null | undefined) {
  // The member runners' Worker (クラウド実行): from the environment unless a caller (a test) gave its own starter. Not set up
  // (no URL, key or runner key): no starter, and the dispatch reserves nothing.
  const runnerSetup = given === undefined ? cloudRunnerSetup() : null
  const memberRunners = sqliteMemberRunners(conn)
  const runnerHttp = runnerSetup ? httpCloudRunner(runnerSetup, {
    of: (companyId, userId) => memberRunners.numberOf(companyId, userId),
    make: (companyId, userId) => memberRunners.numberFor(companyId, userId, newRunnerNumber(), new Date().toISOString()),
  }) : null
  /** The member has a runner (it may still not be connected); false: never connected, or disconnected. A given starter keeps its own. */
  const hasRunner = (companyId: string, userId: string) => runnerHttp === null || memberRunners.numberOf(companyId, userId) !== null
  return { memberRunners, runnerHttp, hasRunner, starter: given !== undefined ? given : runnerHttp, given: given !== undefined }
}
type MemberRunnersWiring = ReturnType<typeof wireMemberRunners>

export interface WorksWiringDeps {
  conn: Database.Database
  shared: CompositionShared
  runners: Pick<MemberRunnersWiring, 'hasRunner' | 'starter' | 'given'>
  memberships: MembershipRepository
  companies: Pick<CompanyRepository, 'allIds'>
  /** Whether a folder a work's inputs name exists (the job proposals' own check). */
  placeExists: (companyId: string, path: string) => Promise<boolean>
  agentStops: Pick<AgentStopService, 'policyFor'>
  /** access.ts's own: null when they are not in the company. */
  memberOf: (companyId: string, userId: string) => Member | null
  /** The member's own 「画面に出す物」 answer. */
  recordRuns: (companyId: string, userId: string, which: RecordSwitch) => boolean
  /** Built later; called only after construction. */
  serviceRecords: () => Pick<ServiceRecordWriter, 'create' | 'transition'>
  aiRuns: () => Pick<AiRunService, 'endOf'>
  cloud: () => Pick<CloudRunsWiring, 'cloudDispatch' | 'cloudRunnerConnection'>
}

export function wireWorks(deps: WorksWiringDeps) {
  const { conn, shared, runners, memberships, companies, placeExists, agentStops, memberOf, recordRuns } = deps
  const { starter } = runners
  const works = createWorkService({
    ...shared, works: sqliteWorks(conn), memberships, placeExists, aiStops: member => agentStops.policyFor(member), log: safeLog,
    // The hand-over to the cloud (ports/works.ts), through the cloud dispatch (services/jobs/cloud-dispatch.ts `offerWork`):
    // only where cloud runs are set up. The member's own connection is the runner's to know (`connectedNow`; its start answers
    // `NOT_CONNECTED`); ACB knows who has no runner at all (`hasRunner`). Bound late: the dispatch is built below.
    memberOf,
    // A finished work's 「確かめる」 for its checker: the records' service writer (built below), while their やること are made by themselves.
    checkTasks: {
      writer: { create: (c, input) => deps.serviceRecords().create(c, input), transition: (c, input) => deps.serviceRecords().transition(c, input) },
      madeFor: (c, u) => recordRuns(c, u, 'tasks'),
    },
    // ［続けて頼む］ (クラウド実行 付録F) only once the operator turns it on: after the deployed runner is one that carries a
    // conversation on, and after the app is out whose ［つながりを切る］ says a follow-up is not carried on afterwards.
    // Once on, never back to a server older than it: that one would do a follow-up's work's first request again.
    followUps: process.env.CLOUD_RUNNER_FOLLOW_UPS === 'on',
    // A stopped work's run ends with it (the run core, built below).
    endRun: (companyId, workId, code) => deps.aiRuns().endOf(companyId, { kind: 'work', id: workId }, WORK_CLOUD_RUN_STEP, code),
    // Works go to the cloud only when the operator turns them on (`CLOUD_RUNNER_WORKS=on`): a deliberate switch, after the
    // deployed runner is one that runs them (its folders read through the runner route, its result kept on the work).
    handoff: starter && (runners.given || process.env.CLOUD_RUNNER_WORKS === 'on') ? {
      connected: runners.hasRunner,
      // Asked of the runner before a hand-over (bound late: built below); not answered or not set up: not known.
      connectedNow: async (companyId, userId) => {
        const member = memberOf(companyId, userId)
        const r = member ? await deps.cloud().cloudRunnerConnection.status(member) : null
        return r?.ok && r.value.setUp ? r.value.connected : null
      },
      conversationKept: async (companyId, userId, workId, id) => await starter.conversationKept?.(companyId, userId, workId, id) ?? null,
      offer: offer => deps.cloud().cloudDispatch.offerWork(offer),
    } : null,
  })
  // 任せた仕事's hand-over, one sweep per company (lib/work-handover-schedule.ts): never runs a work here.
  const worksSweep = async () => {
    // Companies side by side: one company's slow dispatch or failure never holds up the others' (each logged by its name only).
    await Promise.all(companies.allIds().map(id => works.sweep(id).catch((error: unknown) => logError('works', 'hand-over sweep of a company failed', error))))
  }
  return { works, worksSweep }
}

export interface CloudRunsWiringDeps {
  conn: Database.Database
  shared: CompositionShared
  runners: MemberRunnersWiring
  memberOf: (companyId: string, userId: string) => Member | null
  agentStops: Pick<AgentStopService, 'policyFor'>
  works: ReturnType<typeof createWorkService>
  aiRuns: AiRunService
  jobRuns: ReturnType<typeof createJobRuns>
  minutes: Pick<ReturnType<typeof wireMeetings>['minutes'], 'text'>
  skillShelf: Pick<ReturnType<typeof createSkillShelfService>, 'content'>
  hasCompanyFolder: (companyId: string) => boolean
}

export function wireCloudRuns(deps: CloudRunsWiringDeps) {
  const { conn, shared, memberOf, agentStops, works, aiRuns, jobRuns, minutes, skillShelf } = deps
  const { memberRunners, runnerHttp, hasRunner, starter } = deps.runners
  // クラウド実行 Level 1: a cloud job's due occurrence handed to its member's own runner (services/jobs/cloud-dispatch.ts).
  const cloudDeliveries = sqliteCloudDeliveries(conn)
  const cloudDispatch = createCloudDispatch({
    ...shared, deliveries: cloudDeliveries, starter: starter, tokenDigest: sha256TokenDigest,
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    memberOf,
    hasRunner,
    aiStops: member => agentStops.policyFor(member),
    // The company's own limits (one settings place, owner decision 12/20; today's values by default).
    limitsOf: companyId => companyCloudLimits(cloudDeliveries, companyId),
    // 任せた仕事 held under an older build's hold (#1348): whether the cloud still holds it under that hold id (read only).
    workHeld: (companyId, workId, leaseId) => works.cloudHolds(companyId, workId, leaseId),
    // 任せた仕事 (概念の棚卸し 12-21 2-1): whether a run of the run core may take the work now.
    workMayStart: (companyId, workId) => works.runMayStart(companyId, workId),
    workRunHolds: (companyId, workId, runId) => works.runHolds(companyId, workId, runId),
    log: safeLog,
  })
  // クラウド実行 Level 2: the PC's ［クラウドで続ける］, and the company's cloud limits (services/jobs/cloud-handover.ts).
  const cloudHandover = createCloudHandover({
    ...shared, runs: aiRuns, dispatch: cloudDispatch, deliveries: cloudDeliveries, jobRuns,
    works: { runGaveBack: (companyId, workId) => works.runGaveBack(companyId, workId) },
    aiStops: member => agentStops.policyFor(member),
    log: safeLog,
  })
  // 「自分の契約をつなぐ」: the member's own page on their runner, and whether it is connected (never the login).
  const cloudRunnerConnection = createCloudRunnerConnection({
    connections: runnerHttp, removals: { ...shared, runners: memberRunners, remover: runnerHttp }, aiStops: member => agentStops.policyFor(member), log: safeLog,
    // Connected now: the member's works refused for not being connected are asked again at the next sweep.
    connectedNow: (companyId, userId) => works.cloudConnected(companyId, userId),
  })
  // The runner's own route (routes/cloud-runner.ts): the run core with the cloud step, never a member's session or route.
  const cloudRuns = createCloudRuns({
    ...shared, deliveries: cloudDeliveries, runs: aiRuns, jobRuns, tokenDigest: sha256TokenDigest, runnerKey: cloudRunnerKey,
    memberOf,
    aiStops: member => agentStops.policyFor(member),
    runnerRemoved: runnerId => memberRunners.removed(runnerId),
    minutesText: (member, meetingId, current) => minutes.text(member, meetingId, { current }),
    shelfContent: (member, itemId, version) => skillShelf.content(member, itemId, version),
    nextNightAfterQuota: (companyId, nowMs) => nightAfterQuota(nowMs, DEFAULT_COMPANY_TIME_ZONE, companyCloudLimits(cloudDeliveries, companyId).night),
    // 任せた仕事 (#1348): a work's delivery goes back to the works service (its hold, what it is, its end).
    works: {
      cloudMayContinue: (companyId, workId, leaseId) => works.cloudMayContinue(companyId, workId, leaseId),
      cloudTurn: (companyId, workId, leaseId) => works.cloudTurn(companyId, workId, leaseId),
      cloudReturned: (companyId, workId, leaseId, outcome, progress, result) => works.cloudReturned(companyId, workId, leaseId, outcome, progress, result),
      cloudReaders: (companyId, workId, leaseId) => works.cloudReaders(companyId, workId, leaseId),
      claimable: delivery => cloudDispatch.workClaimable(delivery),
      // A work its run holds (概念の棚卸し 12-21 2-1): the run core holds it; the work answers what it is and who reads what it makes.
      runTurn: (companyId, workId, runId) => works.runTurn(companyId, workId, runId),
      runReaders: (companyId, workId, runId) => works.runReaders(companyId, workId, runId),
      runHolds: (companyId, workId, runId) => works.runHolds(companyId, workId, runId),
      runGaveBack: (companyId, workId) => works.runGaveBack(companyId, workId),
    },
    // A work's runner reads the company folders as its member reads them now (adapters/company-files.ts).
    companyFiles: runnerCompanyFiles(shared.companyData, deps.hasCompanyFolder),
    log: safeLog,
  })
  return { cloudDispatch, cloudHandover, cloudRunnerConnection, cloudRuns }
}
type CloudRunsWiring = ReturnType<typeof wireCloudRuns>
