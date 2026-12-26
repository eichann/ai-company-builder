/**
 * The business operations' one door (services/operations/door.ts): what it reaches, all as the member. Part of the
 * composition root; like composition.ts, this module may import adapters.
 *
 * A new operation's way to a service already named here is added in this file alone; composition.ts only hands the
 * services over. The plugins' lane is built after the door: it comes as a closure, called only after construction.
 */
import { randomBytes } from 'crypto'
import { quickJsSandbox } from '../adapters/compute-sandbox'
import { createTextSealer } from '../adapters/sealed-text'
import type { sqliteComputeConfirmations } from '../adapters/sqlite/compute-confirmations'
import type { Member } from '../services/access'
import type { ApprovalService } from '../services/approvals'
import type { createOutboundMailService } from '../services/mail'
import type { OperationsDoorDeps } from '../services/operations'
import type { createPeopleNames } from '../services/people-names'
import type { createPluginOperationService, PluginImportService, PluginShelf } from '../services/plugins'
import type { RecordEngine } from '../services/record-engine'
import type { createRecordService } from '../services/records'
import type { createSheetCopyService } from '../services/sheet-copies'
import type { createWorkService } from '../services/works'
import type { CoreConnectorsWiring } from './connectors'
import type { wirePluginsLane } from './plugins'
import type { CompositionShared } from './shared'

export interface OperationsWiringDeps {
  shared: Pick<CompositionShared, 'clock'>
  /** access.ts's own: null when they are not in the company. */
  memberOf: (companyId: string, userId: string) => Member | null
  records: Pick<ReturnType<typeof createRecordService>, 'query' | 'queryAll' | 'detailNow' | 'changesAfter' | 'typeOf'>
  recordEngine: Pick<RecordEngine, 'checkPlace' | 'create' | 'act' | 'planAct' | 'shownHistory'>
  approvals: Pick<ApprovalService, 'request' | 'requestAction' | 'get' | 'onRecord'>
  pluginShelf: PluginShelf
  pluginImport: Pick<PluginImportService, 'outsidePage' | 'recordContacts' | 'listOnUse'>
  pluginOperations: Pick<ReturnType<typeof createPluginOperationService>, 'run' | 'undo' | 'undoableOn' | 'operationsOn'>
  sheetCopies: Pick<ReturnType<typeof createSheetCopyService>, 'statusOf' | 'leftOutOf'>
  outboundMail: Pick<ReturnType<typeof createOutboundMailService>, 'ownMailsAbout'>
  peopleNames: Pick<ReturnType<typeof createPeopleNames>, 'namesIn'>
  works: Pick<ReturnType<typeof createWorkService>, 'list' | 'create' | 'confirm' | 'drop' | 'stop' | 'followUp'>
  /** The core role メールを読む (connector-roles.md). */
  roleProviders: Pick<CoreConnectorsWiring['roleProviders'], 'mailReader'>
  /** Where a 業務の関数's confirmed answers are kept. */
  computeConfirmations: ReturnType<typeof sqliteComputeConfirmations>
  /** Lane C (built later): called only after construction. */
  pluginsLane: () => Pick<ReturnType<typeof wirePluginsLane>, 'pluginDistribution' | 'pluginRoles' | 'pluginRunGate' | 'pluginSteps'>
}

export function operationsDoorDeps(deps: OperationsWiringDeps): OperationsDoorDeps {
  const {
    shared, records, recordEngine, approvals, pluginShelf, pluginImport, pluginOperations, sheetCopies, outboundMail, peopleNames, works,
    pluginsLane,
  } = deps
  return {
    // Lane C's list (built below; called only after construction): what the company's apps may keep now.
    listed: companyId => pluginsLane().pluginDistribution.pluginsFor(companyId),
    listedNow: (companyId, pluginId, version, fingerprint) => pluginsLane().pluginDistribution.listedNow(companyId, pluginId, version, fingerprint),
    shelf: pluginShelf,
    // Under the server's own secret, so a cursor still opens after a restart (the auth setup stops the server
    // without it); a test run without one gets a key of its own.
    cursors: createTextSealer(process.env.AUTH_SECRET || randomBytes(32).toString('base64'), 'changes.since cursor'),
    records: { query: (m, b) => records.query(m, b), get: (m, id) => records.detailNow(m, id), all: (m, b) => records.queryAll(m, b), changesAfter: (m, type, afterSeq, want) => records.changesAfter(m, type, afterSeq, want), typeOf: (m, t) => records.typeOf(m, t) },
    listOutside: (m, type, opts) => pluginImport.listOnUse(m, type, opts),
    // A record's page on the outside service (plugin-pages.ts), from its link to the plugin's connection.
    outsidePage: (companyId, pluginId, recordId) => pluginImport.outsidePage(companyId, pluginId, recordId),
    names: (m, ids) => peopleNames.namesIn(m, ids),
    // Lane C's steps (built below; called only after construction): what a plugin's step made for a record (係 C3).
    madeFiles: (m, recordId, pluginId) => pluginsLane().pluginSteps.madeFiles(m, recordId, pluginId),
    // Lane C's roles (built below; called only after construction): the company's assignment, no まとまり's override.
    holdsRole: (companyId, pluginId, role, userId) => pluginsLane().pluginRoles.resolver.holders(companyId, pluginId, role, null).includes(userId),
    roleHolders: (companyId, pluginId, role, bundleId) => pluginsLane().pluginRoles.resolver.holders(companyId, pluginId, role, bundleId),
    checkPlace: (m, b) => recordEngine.checkPlace(m, b),
    create: (m, actor, b, chosen, held) => recordEngine.create(m, actor, b, chosen, held),
    memberNow: (companyId, userId) => deps.memberOf(companyId, userId),
    // Lane C's step gate (built below; called only after construction): the C4 gate of a plugin step's run.
    runRoleRefusal: (member, runId, role, conversationId) => pluginsLane().pluginRunGate.connectorRoleRefusal(member, runId, role, conversationId),
    computeRefusal: (member, actor, pluginId, name) => pluginsLane().pluginRunGate.computeRefusal(member, actor, pluginId, name),
    nobodyThere: (member, actor) => pluginsLane().pluginRunGate.nobodyThere(member, actor),
    // メールを読む for the member's AI (services/operations/mail-tools.ts): a record's counterparts as outbound mail reads them.
    mail: {
      reader: deps.roleProviders.mailReader,
      contactsOf: (member, recordId) => pluginImport.recordContacts(member, recordId),
      nowMs: () => shared.clock.nowMs(),
    },
    act: (m, actor, recordId, action, b, held) => recordEngine.act(m, actor, recordId, action, b, held),
    requestApproval: (m, actor, pluginId, recordId, operation, b, held) => approvals.request(m, actor, pluginId, recordId, operation, b, held),
    runUpdate: (m, actor, pluginId, recordId, operation, b) => pluginOperations.run(m, actor, pluginId, recordId, operation, b, 'update'),
    undoLast: (m, pluginId, operationId, last) => pluginOperations.undo(m, pluginId, operationId, {}, last),
    undoableOn: (m, pluginId, recordId, ops, call, handed) => pluginOperations.undoableOn(m, pluginId, recordId, ops, call, handed),
    approvalCard: (m, approvalId) => approvals.get(m, approvalId),
    operationsOn: (m, pluginId, recordId) => pluginOperations.operationsOn(m, pluginId, recordId),
    sheetStatus: (companyId, pluginId, recordId) => sheetCopies.statusOf(companyId, pluginId, recordId),
    sheetsLeftOut: (companyId, pluginId, recordId) => sheetCopies.leftOutOf(companyId, pluginId, recordId),
    shownEntries: (m, recordId) => {
      const h = recordEngine.shownHistory(m, recordId)
      return h.ok ? new Map(h.value.entries.map(e => [e.version, {
        note: e.note, changes: e.changes, at: e.at, action: e.action, actorId: e.actorId, cause: e.cause, whole: e.whole,
        decisionReason: e.decision && e.decision.reason !== '' && e.decision.reason !== e.note ? e.decision.reason : null,
        // Its source records: the materials the 経緯 still names for this reader (evidence.ts scrubs the rest).
        from: (e.decision?.materials ?? []).flatMap(m => (m.kind === 'record' ? [m.id] : [])),
      }])) : null
    },
    requestActionApproval: (m, actor, pluginId, recordId, action, b) => approvals.requestAction(m, actor, pluginId, recordId, action, b),
    planAction: (m, actor, recordId, action, b) => recordEngine.planAct(m, actor, recordId, action, b),
    // v3 段15: the member's own mails about a まとまり a plugin screen reads (outbound mail's own rule of whose they are).
    mailsAbout: (m, recordId) => outboundMail.ownMailsAbout(m, recordId),
    approvalsOn: (m, pluginId, operations, recordId) => approvals.onRecord(m, pluginId, operations, recordId),
    // 業務の関数: the sandbox its function files run in, and where confirmed answers are kept.
    compute: quickJsSandbox,
    confirmations: deps.computeConfirmations,
    now: () => shared.clock.now(),
    // A plugin's person steps as runs its screen starts (lane C's steps, built below; called only after construction).
    steps: {
      start: (m, recordId, pluginId, step) => pluginsLane().pluginSteps.startPerson(m, recordId, pluginId, step),
      runsOn: (m, recordId, pluginId, limit) => pluginsLane().pluginSteps.personRunsOn(m, recordId, pluginId, limit),
    },
    // 任せた仕事 for the phone's entrance (built above; the door reaches them only as the member's own).
    works: {
      list: (m, view) => works.list(m, view),
      create: (m, b) => works.create(m, b),
      confirm: (m, id, b) => works.confirm(m, id, b),
      drop: (m, id, b) => works.drop(m, id, b),
      stop: (m, id) => works.stop(m, id),
      followUp: (m, id, b) => works.followUp(m, id, b),
    },
  }
}
