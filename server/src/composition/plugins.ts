/**
 * Lane C (the plugin foundation) wiring: the services this lane adds, built
 * here so the lane does not edit the shared body of src/composition.ts
 * (.claude/rules/server.md "Lane markers"). createServices calls this once and
 * spreads what it returns into the services. Like composition.ts, this module
 * may import adapters.
 *
 * Add what the lane needs to PluginsLaneDeps and pass it at this lane's one
 * call line in composition.ts.
 */
import type Database from 'better-sqlite3'
import type { Clock } from '../ports/clock'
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
import { parsePluginRunStep, type OperationRoleHolds, type RunStepOf } from '../services/plugins'
import { createPluginStepService } from '../services/plugins'
import { skillsTakenBySetWatches } from '../services/job-set-watch'
import type { PluginShelf } from '../services/plugins'
import type { Member } from '../services/access'
import type { Outcome } from '../services/outcome'
import type { JobService } from '../services/jobs'
import type { ActorInput, AfterActionListener, RoleHolders } from '../services/record-engine/types'

export interface PluginsLaneDeps {
  conn: Database.Database
  companyData: CompanyDataSource
  clock: Clock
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
  }
  approvals: { useRoles(r: ApprovalRoleHolders): void }
  pluginOperations: { useRoles(r: OperationRoleHolds): void; usePinnedSteps(f: RunStepOf): void }
  /** Records as runs' subjects (services/run-subjects.ts): a business plugin's steps are bound here. */
  runSubjects: { usePluginSteps(r: PluginStepRuns): void }
  /** Absentees a member stands in for today (services/absences.ts, the one resolution). */
  actsFor: (companyId: string, userId: string) => string[]
  isMember: (companyId: string, userId: string) => boolean
  /** The member uses the plugin (services/plugins/plugin-users.ts): what an ordinary consultation's AI may ask of it. */
  usesPlugin: (member: Member, pluginId: string) => boolean
  managedFolders: (companyId: string, userId: string) => string[]
  /** The company has its shared folder (services/company-folder.ts): only then has it company Skills. */
  hasCompanyFolder: (companyId: string) => boolean
  /** 「使う記録」 (F20): a step run by itself does not run for the member now (services/record-switch-work.ts). */
  switchStops?: (companyId: string, userId: string, stepKey: string) => boolean
  /** Whether a step's run on a record waits, and whom it waited for (services/run-waits.ts). */
  standing: (companyId: string, recordId: string, runStep: string) => { waiting: boolean; waitedFor: string | null }
  /** The jobs' writes of a plugin step started by `when:` (services/jobs.ts `saveStepJob` / `retireStepJob`). */
  stepJobWrites: { saveStepJob: JobService['saveStepJob']; retireStepJob: JobService['retireStepJob'] }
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
    opening: {
      create: (member, actor, body, chosen) => deps.recordEngine.create(member, actor, body, chosen),
      share: (member, actor, recordId, body) => deps.recordEngine.share(member, actor, recordId, body),
      sha256: text => sha256TokenDigest.digest(text), foldersOf: deps.foldersOf,
    },
    // 4b-4 §3 ④: the Skills a set watch takes over (job-set-watch.ts, the one copy of which they are).
    skillsTakenOver: companyId => skillsTakenBySetWatches(deps.companyData.forCompany(companyId)),
    switchStops: deps.switchStops,
    standing: deps.standing,
  })
  // A meeting read moves its まとまり to the business plugin's step for it (plan C5, plugin-steps.md).
  deps.recordEngine.useAfterAction((member, actor, done) => pluginSteps.afterAct(member, actor, done))
  deps.runSubjects.usePluginSteps({
    isPluginStep: step => parsePluginRunStep(step) !== null,
    turnOf: (member, recordId, step) => pluginSteps.turnOf(member, recordId, step),
    pinForRun: (member, recordId, step) => pluginSteps.pinForRun(member, recordId, step),
    claimRefusal: (member, recordId, step) => pluginSteps.claimRefusal(member, recordId, step),
    afterDoneRun: (member, run) => pluginSteps.afterDoneRun(member, run),
  })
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
  // own OK of an `ok_by` rule (`direct`), as the engine's `writerOk` asks the holder alone.
  deps.pluginOperations.useRoles((companyId, pluginId, recordId, role, userId, direct) =>
    [userId, ...(direct === true ? [] : deps.actsFor(companyId, userId))].some(u => pluginRoles.holdsForPlugin(companyId, pluginId, recordId, role, u)))
  // C4 「業務×操作の関所」: a step's run uses only the connector roles its step declares
  // (its operations are gated in plugin-operation-checks.ts, through the plugins service).
  const pluginRunGate = createPluginRunGate({ companyData: deps.companyData, shelf: deps.pluginShelf, runStepOf, occurrenceStepOf: (companyId, runId) => pluginSteps.stepJobs.stepOfRunNow(companyId, runId), clock: deps.clock, usesPlugin: deps.usesPlugin })
  return { pluginDistribution, pluginRoles, pluginRunGate, pluginSteps, pluginTrust }
}
