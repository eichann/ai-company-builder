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
import { companySkillTree } from '../lib/skill-trees'
import type { AgentPolicyService } from '../services/agent-policy'
import type { PluginStepRuns } from '../services/run-subjects'
import type { ApprovalRoleHolders } from '../services/approvals'
import { createPluginRunGate } from '../services/plugin-ai-tools'
import { createPluginDistribution } from '../services/plugin-distribution'
import { createPluginTrustService, type PluginTrustService } from '../services/plugin-trust'
import { createPluginSignatures, type PluginSignatures } from '../services/plugin-signatures'
import type { PluginSignatureMode } from '../lib/config'
import { diskPluginTrustFiles } from '../adapters/plugin-trust-files'
import { nodePluginTrustCrypto } from '../adapters/plugin-trust-crypto'
import { createPluginRoleService } from '../services/plugin-roles'
import { parsePluginRunStep, type OperationRoleHolds, type RunStepOf } from '../services/plugin-operation-checks'
import { createPluginStepService } from '../services/plugin-steps'
import { skillsTakenBySetWatches } from '../services/job-set-watch'
import type { PluginShelf } from '../services/plugin-shelf'
import type { Member } from '../services/access'
import type { Outcome } from '../services/outcome'
import type { ActorInput, AfterActionListener, RoleHolders } from '../services/record-engine/types'

/**
 * Plugin trust's server half, built before the plugin service (which asks P3's check): each company's signed list
 * and freshness document from <PLUGINS_DIR>/trust/ (P2: handed to that company's members only), and P3's check of a
 * package against it with the one switch `PLUGIN_SIGNATURES` (plugin-trust.md "P3").
 */
export function wirePluginSignatures(deps: {
  pluginsDir: string | null; publicUrl: () => string; nowMs: () => number; mode: PluginSignatureMode; log?: Pick<Console, 'warn'>
  /** May this company see this release (the shelf: on it and `available_to`): which release certificates it is handed. */
  visible: (companyId: string, id: string, version: string) => boolean
  visibleRevision: () => number
}) {
  const pluginTrust = createPluginTrustService({
    files: diskPluginTrustFiles(deps.pluginsDir), crypto: nodePluginTrustCrypto, clock: { nowMs: deps.nowMs }, publicUrl: deps.publicUrl,
    visible: deps.visible, visibleRevision: deps.visibleRevision,
  })
  const pluginSignatures = createPluginSignatures({ required: deps.mode === 'required', lists: pluginTrust, nowMs: deps.nowMs, log: deps.log })
  return { pluginTrust, pluginSignatures }
}

export interface PluginsLaneDeps {
  conn: Database.Database
  companyData: CompanyDataSource
  clock: Clock
  pluginShelf: PluginShelf
  agentPolicy: Pick<AgentPolicyService, 'usePlugins' | 'usePluginTrust'>
  /** Plugin trust (`wirePluginSignatures`): the documents handed to apps, and P3's check of a package. */
  pluginTrust: PluginTrustService
  pluginSignatures: PluginSignatures
  recordEngine: {
    useRoles(r: RoleHolders): void
    useAfterAction(f: AfterActionListener): void
    act(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown): Promise<Outcome<unknown>>
  }
  approvals: { useRoles(r: ApprovalRoleHolders): void }
  pluginOperations: { useRoles(r: OperationRoleHolds): void; usePinnedSteps(f: RunStepOf): void }
  /** Records as runs' subjects (services/run-subjects.ts): a business plugin's steps are bound here. */
  runSubjects: { usePluginSteps(r: PluginStepRuns): void }
  /** Absentees a member stands in for today (services/absences.ts, the one resolution). */
  actsFor: (companyId: string, userId: string) => string[]
  isMember: (companyId: string, userId: string) => boolean
  managedFolders: (companyId: string, userId: string) => string[]
  /** The company has its shared folder (services/company-folder.ts): only then has it company Skills. */
  hasCompanyFolder: (companyId: string) => boolean
}

export function wirePluginsLane(deps: PluginsLaneDeps) {
  // C5 「手順の自動実行」: a step's work is pinned at its first run; runs of `<pluginId>__<step>` are claimed at its state.
  const pluginSteps = createPluginStepService({
    companyData: deps.companyData, clock: deps.clock, shelf: deps.pluginShelf, skillTree: (companyId, name) => (deps.hasCompanyFolder(companyId) ? companySkillTree(companyId, name) : Promise.resolve(null)), actsFor: deps.actsFor,
    act: (member, actor, recordId, action, body) => deps.recordEngine.act(member, actor, recordId, action, body),
    // 4b-4 §3 ④: the Skills a set watch takes over (job-set-watch.ts, the one copy of which they are).
    skillsTakenOver: companyId => skillsTakenBySetWatches(deps.companyData.forCompany(companyId)),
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
    signatures: deps.pluginSignatures,
  })
  deps.agentPolicy.usePlugins(pluginDistribution)
  // Plugin trust P2: the signed documents handed to the members' apps with their agent policy.
  const pluginTrust = deps.pluginTrust
  deps.agentPolicy.usePluginTrust(pluginTrust)
  // C3 「役割」: the one resolution of business roles' holders, for the engine's `who` and the approvers.
  const pluginRoles = createPluginRoleService({
    companyData: deps.companyData, clock: deps.clock, shelf: deps.pluginShelf,
    isMember: deps.isMember, managedFolders: deps.managedFolders,
  })
  deps.recordEngine.useRoles(pluginRoles.resolver)
  deps.approvals.useRoles(pluginRoles.resolver)
  // A plugin operation's `who` (C4 follow-up): `role:<name>` is held on the operation's record; a
  // delegate stands in for an absent holder, as in the engine (plugin-roles.md "Absence").
  deps.pluginOperations.useRoles((companyId, pluginId, recordId, role, userId) =>
    [userId, ...deps.actsFor(companyId, userId)].some(u => pluginRoles.holdsForPlugin(companyId, pluginId, recordId, role, u)))
  // C4 「業務×操作の関所」: a step's run uses only the connector roles its step declares
  // (its operations are gated in plugin-operation-checks.ts, through the plugins service).
  const pluginRunGate = createPluginRunGate({ companyData: deps.companyData, shelf: deps.pluginShelf, runStepOf })
  return { pluginDistribution, pluginRoles, pluginRunGate, pluginSteps, pluginTrust, pluginSignatures: deps.pluginSignatures }
}
