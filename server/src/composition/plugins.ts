/**
 * The plugins' wiring. Part of the composition root; like composition.ts, this module may import adapters.
 * src/composition.ts calls each function once, where its services were built before (the order of construction is the
 * root's), and spreads what it returns into the services:
 *
 * - `wirePluginServices`: the shelf, the installs, the connector, import, operations and calls, and the outside works.
 * - `wirePluginMappingCheck`: 「… に聞いて確かめる」, after the approvals.
 * - `wirePluginsLane`: the steps, roles, distribution and trust, after everything they are bound to.
 *
 * What is built later in createServices comes as closures, called only after construction.
 */
import { randomInt } from 'crypto'

import type Database from 'better-sqlite3'
import type { Clock, IdGenerator } from '../ports/clock'
import type { TypeRetirementReason } from '../../shared/core/type-retirement'
import { builtinBrokerService } from '../../shared/core/key-broker'
import { hubspotWire } from '../adapters/crm-hubspot'
import { diskPluginShelf } from '../adapters/plugin-shelf'
import { logError, logWarn } from '../lib/error-log'
import type { CompanyRepository } from '../ports/companies'
import type { BrokerKeyRepository } from '../ports/key-broker'
import type { MembershipRepository } from '../ports/memberships'
import type { AgentEventService } from '../services/agent-events'
import type { AgentStopService } from '../services/agent-stops'
import type { AiRunService } from '../services/ai-runs'
import type { BrokerVault } from '../services/broker-vault'
import type { createFeatureService } from '../services/features'
import type { createIdentityService } from '../services/identities'
import type { createKeyBrokerService } from '../services/key-broker'
import { createOutsidePolls } from '../services/outside-polls'
import { createOutsideWorkCounts } from '../services/outside-work-counts'
import { createOutsideWorks } from '../services/outside-works'
import {
  createPluginAudienceService, createPluginCalls, createPluginConnector, createPluginImportService, createPluginMappingCheckService,
  createPluginMoneyBatches, createPluginOperationService, createPluginService, createPluginShelf, createPluginUse, createPluginUsersService,
} from '../services/plugins'
import type { ConcernedReading } from '../services/record-access'
import { createExternalRecordWriter } from '../services/record-engine'
import type { createRecordService } from '../services/records'
import type { CompositionShared } from './shared'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import type { CompanyDataSource } from '../ports/company-data'
import { sha256TokenDigest } from '../adapters/system'
import { companySkillTree } from '../lib/skill-trees'
import type { AgentPolicyService } from '../services/agent-policy'
import type { PluginStepRuns } from '../services/run-subjects'
import type { ApprovalRoleHolders } from '../services/approvals'
import { createPluginRunGate } from '../services/plugins'
import { createPluginDistribution } from '../services/plugins'
import { createPluginTrustService } from '../services/plugins'
import { diskPluginTrustFiles } from '../adapters/plugin-trust-files'
import { nodePluginTrustCrypto } from '../adapters/plugin-trust-crypto'
import { createPluginRoleService } from '../services/plugins'
import { type OperationRoleHolds, type RunStepOf } from '../services/plugins'
import { createPluginStepService } from '../services/plugins'
import { createStepSends } from '../services/plugins/step-sends'
import { skillsTakenBySetWatches } from '../services/job-set-watch'
import type { PluginShelf } from '../services/plugins'
import { hasFullAccess, type Member } from '../services/access'
import type { Outcome } from '../services/outcome'
import type { JobService } from '../services/jobs'
import type { ActorInput, AfterActionListener, RoleHolders } from '../services/record-engine/types'

/** A broker key row's destination hosts (JSON of BrokerDestinations); none when unreadable. */
function keyHosts(destinations: string): string[] {
  try {
    const hosts = (JSON.parse(destinations) as { hosts?: unknown }).hosts
    return Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === 'string') : []
  } catch {
    return []
  }
}

export interface PluginServicesWiringDeps {
  shared: CompositionShared
  repos: { brokerKeys: BrokerKeyRepository; companies: Pick<CompanyRepository, 'allIds'>; memberships: MembershipRepository }
  /** The shelf's folder (`PLUGINS_DIR`). */
  pluginsDir: string | null
  /** The connector's way out. */
  upstream: Parameters<typeof createPluginConnector>[0]['upstream']
  brokerVault: Pick<BrokerVault, 'reveal'>
  keyBroker: Pick<ReturnType<typeof createKeyBrokerService>, 'setReadOnly' | 'relayService' | 'useRelayClosed'>
  agentStops: Pick<AgentStopService, 'policyFor'>
  agentEvents: Pick<AgentEventService, 'recordServerEvent'>
  features: Pick<ReturnType<typeof createFeatureService>, 'of'>
  autoRunOf: Parameters<typeof createOutsideWorks>[0]['autoRunOf']
  concerned: ConcernedReading
  /** access.ts's own: null when they are not in the company. */
  memberOf: (companyId: string, userId: string) => Member | null
  managedFolders: (companyId: string, userId: string) => string[]
  /** Whether a type is kept 「見るだけ」 or retired (services/type-retirement.ts, the one answer). */
  typeRetirement: (companyId: string, type: string) => TypeRetirementReason | null
  /** Tells every member's app to read its records again. */
  readAgain: (companyId: string) => void
  /** What every record writer tells after a change (createServices' own, the same for each). */
  notify: ExternalWriterDeps['notify']
  /** One run's notices told outside ACB together (services/notifications.ts). */
  tellTogether: Parameters<typeof createPluginImportService>[0]['tellTogether']
  recordChanged: ExternalWriterDeps['recordChanged']
  recordWritten: ExternalWriterDeps['recordWritten']
  /** Tells these members' apps to read their notices again. */
  noticesChanged: (companyId: string, userIds: string[]) => void
  /** Built later; called only after construction. */
  records: () => Pick<ReturnType<typeof createRecordService>, 'settings' | 'updateSettings' | 'query'>
  identities: () => Pick<ReturnType<typeof createIdentityService>, 'sameActor'>
  aiRuns: () => Pick<AiRunService, 'claimOutsideWork' | 'writeFence'>
  /** The business plugins whose steps start on what arrives from outside: their events lists are read too. */
  stepsListening: (companyId: string) => string[]
}
type ExternalWriterDeps = Parameters<typeof createExternalRecordWriter>[0]

/**
 * How an object connector's outside system speaks (ports/connector-wire.ts): the one shape today. A second
 * shape would be chosen per declaration here, never by a service.
 */
const connectorWire = hubspotWire

export function wirePluginServices(deps: PluginServicesWiringDeps) {
  const {
    shared, upstream, brokerVault, keyBroker, agentStops, agentEvents, features, autoRunOf, concerned, memberOf, managedFolders,
    typeRetirement, notify, tellTogether, recordChanged, recordWritten,
  } = deps
  const { brokerKeys, companies, memberships } = deps.repos
  const roleOf = (companyId: string, userId: string) => memberOf(companyId, userId)?.role ?? null
  const isMember = (companyId: string, userId: string) => memberOf(companyId, userId) !== null
  const typeRetired = (companyId: string, type: string) => typeRetirement(companyId, type) === 'retired'
  // Connector plugins (milestone 3): the shelf is shared and read only; installs are behind the company handle.
  const pluginShelf = createPluginShelf(diskPluginShelf(deps.pluginsDir))
  // The operator's stop list kept fresh for the synchronous checks (`stoppedNow`; unwatched, they fail closed once it ages).
  pluginShelf.watchStops()
  /** Which value a company key holds now (never the value): one for whoever asks, so that they mean the same value. */
  const keyStamp = (companyId: string, keyId: string): string | null => {
    const key = brokerKeys.find(companyId, keyId)
    return key ? `${key.id}.${key.secretUpdatedAt}` : null
  }
  const pluginUse = createPluginUse({ companyData: shared.companyData, shelf: pluginShelf })
  const plugins = createPluginService({
    ...shared,
    shelf: pluginShelf,
    keyRefusals: {
      fullAccessIds: companyId => memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role)).map(m => m.user_id),
      keyStamp, timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE, noticesChanged: deps.noticesChanged,
    },
    retiredType: typeRetired,
    usesPlugin: (member, pluginId) => pluginUse.uses(member, pluginId),
    companyKey: (companyId, keyId) => {
      const row = brokerKeys.find(companyId, keyId)
      return row ? { scope: row.scope, service: row.service, status: row.status, hosts: keyHosts(row.destinations) } : null
    },
    isMember, roleOf,
    relayReadOnly: (member, service) => { keyBroker.setReadOnly(member, service, { readOnly: true }) },
    shapeReads: {
      members: companyId => memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, role: m.role })),
      featuresOf: companyId => features.of(companyId),
      randomInt: max => randomInt(max),
    },
    // A business plugin starting turns the records feature on (bound to `records`, made below).
    recordsOn: member => {
      const now = deps.records().settings(member)
      if (now.ok && !now.value.enabled) deps.records().updateSettings(member, { enabled: true })
    },
  })

  // The connector (P5): the only part that talks to an outside system for a plugin; the engine's
  // external entry is handed to the plugin services only (never to a route).
  const pluginConnector = createPluginConnector({
    upstream,
    reveal: (companyId, keyId) => brokerVault.reveal(companyId, keyId),
    credential: (companyId, service) => {
      const builtin = builtinBrokerService(service)
      if (builtin) return { header: builtin.credential, format: builtin.credential === 'authorization' ? 'Bearer {key}' : '{key}' }
      const relay = keyBroker.relayService(companyId, service)
      return relay ? { header: relay.header, format: relay.format } : null
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    nowMs: () => shared.clock.nowMs(),
    keyStamp,
    keyAnswered: plugins.keyAnswered,
  })
  const externalRecords = createExternalRecordWriter({
    ...shared,
    typeRetirement,
    isMember, roleOf,
    notify,
    recordChanged,
    recordWritten,
  })
  const pluginAudiences = createPluginAudienceService({ ...shared, memberships, plugins, changed: deps.readAgain, concerned })
  const pluginUsers = createPluginUsersService({ ...shared, memberships, plugins, changed: deps.readAgain })
  const pluginImport = createPluginImportService({
    ...shared, plugins, connector: pluginConnector, writer: externalRecords, wire: connectorWire, retiredType: typeRetired,
    roleOf, tellTogether, keyStamp,
    readsSome: (member, type) => {
      const some = deps.records().query(member, { type, countOnly: true })
      return some.ok && some.value.total > 0
    },
  })

  const pluginOperations = createPluginOperationService({
    ...shared, plugins, connector: pluginConnector, writer: externalRecords, importer: pluginImport, wire: connectorWire,
    roleOf,
    managedFolders,
    aiStops: member => agentStops.policyFor(member),
    sameActor: (member, ids) => deps.identities().sameActor(member, ids),
  })

  // A contract-3 connector's reads (plugins.md "Contract 3"), behind the operations' gate; its service gets no relay.
  const pluginCalls = createPluginCalls({
    ...shared, plugins, connector: pluginConnector, gate: pluginOperations.gate,
    aiStops: member => agentStops.policyFor(member),
    keyStamp,
    companyIds: () => companies.allIds(),
    recordAiRead: (companyId, userId, e) => {
      try {
        agentEvents.recordServerEvent(companyId, userId, {
          agent: 'script', tool: `plugin-call:${e.call.slice(0, 80)}`, category: 'broker', ...(e.conversationId ? { conversationId: e.conversationId } : {}),
          target: { kind: 'broker', service: e.call.split('/')[0], host: e.host, path: e.path.slice(0, 200), ...(e.status !== null ? { status: e.status } : {}) },
          decision: 'auto-allowed', outcome: e.ok ? 'ok' : 'error',
        })
      } catch {
        logWarn('plugin-calls', 'a read could not be recorded')
      }
    },
  })
  keyBroker.useRelayClosed((companyId, service, host) => plugins.relayClosed(companyId, service, host))
  plugins.useCallAccess((member, pluginId, who) => pluginOperations.gate.mayRunAt(member, { kind: 'ai' }, who, {}, '', { pluginId, recordId: null }))
  // Outside works (outside-works.md): a read and one draft pinned to one outside subject, through the calls' gate.
  const outsideWorks = createOutsideWorks({
    ...shared, plugins, calls: pluginCalls, gate: pluginOperations.gate, sha256: text => sha256TokenDigest.digest(text),
    roleOf,
    log: (what, err, fields) => logError('outside-works', what, err, fields),
    claimRun: (member, body, appBuild) => deps.aiRuns().claimOutsideWork(member, body, appBuild),
    // The run's fence at each send of its reads and after their answers (built below, called only after construction).
    runFence: (member, run) => deps.aiRuns().writeFence(member, run),
    autoRunOf,
  })
  // How the outside works ended, per kind and day (outside-works.md "The outcome counts"): read only.
  const outsideWorkCounts = createOutsideWorkCounts({ ...shared, plugins })
  // The connector's events list, read by the server into the same receipts as the webhook endpoint's (outside-works.md).
  const outsidePolls = createOutsidePolls({
    ...shared, plugins, shelf: pluginShelf, connector: pluginConnector, pluginsListening: companyId => [...new Set([...outsideWorks.pluginsListening(companyId), ...deps.stepsListening(companyId)])],
  })
  return {
    pluginConnector,
    pluginShelf, plugins, pluginImport, pluginAudiences, pluginUse, pluginUsers, pluginOperations, pluginCalls, outsideWorks, outsideWorkCounts,
    outsidePolls,
  }
}

export interface PluginMappingCheckWiringDeps {
  shared: CompositionShared
  plugins: PluginServicesWiring['plugins']
  pluginConnector: PluginServicesWiring['pluginConnector']
  memberOf: (companyId: string, userId: string) => Member | null
}
type PluginServicesWiring = ReturnType<typeof wirePluginServices>

export function wirePluginMappingCheck(deps: PluginMappingCheckWiringDeps) {
  const { shared, plugins, memberOf } = deps
  // 「<the outside system> に聞いて確かめる」 (P8): the outside property list, read through the connector.
  return createPluginMappingCheckService({
    ...shared, plugins, connector: deps.pluginConnector, wire: connectorWire,
    roleOf: (companyId, userId) => memberOf(companyId, userId)?.role ?? null,
  })
}

export interface PluginsLaneDeps {
  conn: Database.Database
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  pluginShelf: PluginShelf
  agentPolicy: Pick<AgentPolicyService, 'usePlugins' | 'usePluginTrust'>
  /** The shelf's folder (`PLUGINS_DIR`): its `trust/` holds the signed lists (plugin-trust.md "P2"). */
  pluginsDir: string | null
  /** This server's public URL as the signed documents name it (lib/config.ts `publicUrl`). */
  publicUrl: () => string
  /** The clock plugin trust judges times with (tests pass their own; default the lane's clock). */
  pluginTrustNow?: () => number
  recordEngine: {
    useRoles(r: RoleHolders): void
    useAfterAction(f: AfterActionListener): void
    create(member: Member, actor: ActorInput, body: unknown, chosen?: { id: string; alone?: true }): Outcome<unknown>
    share(member: Member, actor: ActorInput, recordId: string, body: unknown): Outcome<unknown>
    act(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown): Promise<Outcome<unknown>>
    planAct(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown): Promise<Outcome<unknown>>
  }
  approvals: { useRoles(r: ApprovalRoleHolders): void }
  pluginOperations: { useRoles(r: OperationRoleHolds): void; usePinnedSteps(f: RunStepOf): void }
  /** Records as runs' subjects (services/run-subjects.ts): a business plugin's steps are bound here. */
  runSubjects: { usePluginSteps(r: PluginStepRuns): void }
  /** Absentees a member stands in for today (services/absences.ts, the one resolution). */
  actsFor: (companyId: string, userId: string) => string[]
  memberOf: (companyId: string, userId: string) => Member | null
  isMember: (companyId: string, userId: string) => boolean
  agentStops: Pick<AgentStopService, 'policyFor'>
  /** The member uses the plugin (services/plugins/plugin-users.ts): what an ordinary consultation's AI may ask of it. */
  usesPlugin: (member: Member, pluginId: string) => boolean
  managedFolders: (companyId: string, userId: string) => string[]
  /** The company has its shared folder (services/company-folder.ts): only then has it company Skills. */
  hasCompanyFolder: (companyId: string) => boolean
  /** 「画面に出す物」 (F20): a step run by itself does not run for the member now (services/record-switch-work.ts). */
  switchStops?: (companyId: string, userId: string, stepKey: string) => boolean
  /** What the steps started by what arrives from outside need (services/plugins/step-arrivals.ts). */
  arrivals: Parameters<typeof createPluginStepService>[0]['arrivals']
  /** Whether a step's run on a record waits, whom it waited for and what it goes on from (services/run-waits.ts). */
  standing: (companyId: string, recordId: string, runStep: string) => { waiting: boolean; waitedFor: string | null; goesOnFrom: string | null }
  /** The jobs' writes of a plugin step started by `when:` (services/jobs.ts `saveStepJob` / `retireStepJob`). */
  stepJobWrites: { saveStepJob: JobService['saveStepJob']; retireStepJob: JobService['retireStepJob'] }
  /** What a run and the runs it corrects prepared (services/prepared-press.ts). */
  prepared: NonNullable<Parameters<typeof createPluginStepService>[0]['prepared']>
  /** The folders a business plugin's records are put in now (its mapping's; none without one). */
  foldersOf: (companyId: string, pluginId: string) => string[]
  /** The company's members now (whom a timed step may run as: the 動かす人 list, its `runs_as` suggestion). */
  membersOf: (companyId: string) => Member[]
}

export function wirePluginsLane(deps: PluginsLaneDeps) {
  // C5 「手順の自動実行」: a step's work is pinned at its first run; runs of `<pluginId>__<step>` are claimed at its state.
  const pluginSteps = createPluginStepService({
    companyData: deps.companyData, stepJobWrites: deps.stepJobWrites, membersOf: deps.membersOf, clock: deps.clock, shelf: deps.pluginShelf, skillTree: (companyId, name) => (deps.hasCompanyFolder(companyId) ? companySkillTree(companyId, name) : Promise.resolve(null)), actsFor: deps.actsFor,
    act: (member, actor, recordId, action, body) => deps.recordEngine.act(member, actor, recordId, action, body),
    wouldAct: async (member, actor, recordId, action, body) => (await deps.recordEngine.planAct(member, actor, recordId, action, body)).ok,
    prepared: deps.prepared, memberOf: deps.memberOf, aiStops: member => deps.agentStops.policyFor(member),
    opening: {
      create: (member, actor, body, chosen) => deps.recordEngine.create(member, actor, body, chosen),
      share: (member, actor, recordId, body) => deps.recordEngine.share(member, actor, recordId, body),
      sha256: text => sha256TokenDigest.digest(text), foldersOf: deps.foldersOf,
    },
    // 4b-4 §3 ④: the Skills a set watch takes over (job-set-watch.ts, the one copy of which they are).
    skillsTakenOver: companyId => skillsTakenBySetWatches(deps.companyData.forCompany(companyId)),
    switchStops: deps.switchStops,
    arrivals: deps.arrivals,
    standing: deps.standing,
  })
  // A meeting read moves its まとまり to the business plugin's step for it (plan C5, plugin-steps.md).
  deps.recordEngine.useAfterAction((member, actor, done) => pluginSteps.afterAct(member, actor, done))
  // The service itself, never a lambda per method: one that names fewer arguments than it is given still compiles, and drops the rest.
  deps.runSubjects.usePluginSteps(pluginSteps)
  const runStepOf: RunStepOf = (companyId, run) => pluginSteps.stepOfRun(companyId, run)
  deps.pluginOperations.usePinnedSteps(runStepOf)
  // C2 「配る道」: the packages the members' apps keep, listed in their agent policy (pinned versions of open work too).
  const pluginDistribution = createPluginDistribution({
    companyData: deps.companyData, shelf: deps.pluginShelf, pinnedVersions: (companyId, pluginId) => pluginSteps.pinnedVersions(companyId, pluginId), isMember: deps.isMember,
  })
  deps.agentPolicy.usePlugins(pluginDistribution)
  // Plugin trust P2: each company's signed list and freshness document from <PLUGINS_DIR>/trust/,
  // checked with the core's rules and handed only to that company's members (nothing enforced yet).
  const pluginTrust = createPluginTrustService({
    files: diskPluginTrustFiles(deps.pluginsDir), crypto: nodePluginTrustCrypto,
    clock: { nowMs: deps.pluginTrustNow ?? (() => deps.clock.nowMs()) }, publicUrl: deps.publicUrl,
  })
  deps.agentPolicy.usePluginTrust(pluginTrust)
  // C3 「役割」: the one resolution of business roles' holders, for the engine's `who` and the approvers.
  const pluginRoles = createPluginRoleService({
    companyData: deps.companyData, clock: deps.clock, shelf: deps.pluginShelf,
    isMember: deps.isMember, managedFolders: deps.managedFolders,
  })
  deps.recordEngine.useRoles(pluginRoles.resolver)
  deps.approvals.useRoles(pluginRoles.resolver)
  // A plugin operation's `who` (C4 follow-up): `role:<name>` is held on the operation's record; a
  // delegate stands in for an absent holder, as in the engine (plugin-roles.md "Absence") — but never gives the holder's
  // own OK of an `ok_by` rule (held through the holder, not themselves), as the engine's `writerOk` asks the holder alone.
  deps.pluginOperations.useRoles((companyId, pluginId, recordId, role, userId) =>
    [userId, ...deps.actsFor(companyId, userId)].find(u => pluginRoles.holdsForPlugin(companyId, pluginId, recordId, role, u)) ?? null)
  // C4 「業務×操作の関所」: a step's run uses only the connector roles its step declares
  // (its operations are gated in plugin-operation-checks.ts, through the plugins service).
  const pluginRunGate = createPluginRunGate({ companyData: deps.companyData, shelf: deps.pluginShelf, runStepOf, occurrenceStepOf: (companyId, runId) => pluginSteps.stepJobs.stepOfRunNow(companyId, runId), clock: deps.clock, usesPlugin: deps.usesPlugin })
  // 「見込みの金額はまとめて承認」: the company's setting per money field, read by the batch cards (approvals area).
  const pluginMoneyBatches = createPluginMoneyBatches({ companyData: deps.companyData, clock: deps.clock, ids: deps.ids, shelf: deps.pluginShelf })
  const stepSends = createStepSends({ companyData: deps.companyData, shelf: deps.pluginShelf })
  return { pluginDistribution, pluginRoles, pluginRunGate, pluginSteps, pluginTrust, pluginMoneyBatches, stepSends }
}
