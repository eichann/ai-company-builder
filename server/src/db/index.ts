import Database from 'better-sqlite3'
import fs from 'fs'
import { seedPermissionScopes } from '../adapters/sqlite/permission-store'
import { migrateCompanyContents } from '../adapters/sqlite/record-contents'
import { migrateCompanyBundleParts, migrateCompanyCoreInterfaceLinks, migrateCompanyDecisionVersion, migrateCompanyInteractionVersion, migrateCompanyOutsideTimes, migrateCompanyProjectVersion, migrateCompanyReplyRequestVersion, migrateCompanyRetiredInterfaceNames, migrateCompanyTaskVersion } from '../adapters/sqlite/records'
import { DECISION_VERSION, INTERACTION_VERSION, PROJECT_VERSION, REPLY_REQUEST_VERSION, TASK_VERSION } from '../../shared/core/core-types'
import { APP_DB_PATH, DATA_DIR } from '../lib/config'
import { agentSchema, migrateAgentEventSandbox, migrateSecondOpinionSetting } from './schema/agents'
import { aiRunSchema, migrateAiRunColumns, migrateAiRunSubjects } from './schema/ai-runs'
import { memberRunnerDisconnectSchema, migrateMemberRunners } from './schema/member-runners'
import { cloudDeliverySchema, cloudLimitsSchema, migrateCloudDeliveryReason } from './schema/cloud-deliveries'
import { jobRunStepSchema } from './schema/job-run-steps'
import { jobSchema, migrateJobAcceptedPlace, migrateJobEvents, migrateJobOccurrenceCheckedUntil, migrateJobOccurrenceRetries, migrateJobSetWatch, migrateJobWatchGenerations } from './schema/jobs'
import { brokerSchema, migrateBrokerSettings } from './schema/broker'
import { companySchema, migrateCompanyFolderKind, migrateInvitationClaims } from './schema/company'
import { connectorSchema, migrateConnectorProviders, migrateGooglePicker } from './schema/connectors'
import { contentStoreSchema } from './schema/content-store'
import { fixedPayloadSchema, migrateFixedPayloads } from './schema/fixed-payloads'
import { migrateWorkStories, workStorySchema } from './schema/work-stories'
import { migrateNotificationsForUser, notificationSchema } from './schema/notifications'
import { migrateMailVisibility, migrateOutboundAttachments, migrateOutboundBasis, migrateOutboundSendSources, migrateOutboundSentNumber, migrateOutboundToMember, outboundMailSchema } from './schema/outbound-mail'
import { migrateDepartmentRuleSubject, migrateGroupRuleSubject, migrateRuleAndManagerCompanies, permissionSchema } from './schema/permissions'
import { migratePluginInstallKeyReference, migratePluginLeftOut, migratePluginOperationCreates, migratePluginTables, pluginSchema } from './schema/plugins'
import { migrateMeetingAutoRead, migrateMeetingAutoSeries, migrateMeetingFindings } from './schema/meetings'
import { migrateAiAskedColumns, migrateRecordLedgerDelivery, migrateRecordLedgerProvenance, migrateRecordLinkCreator, migrateRecordPersonalOwner, migrateRecordAudiences, migrateRecordTypeAudience, migrateRecordTypeSources, migrateRecordViewerSets, migrateRecordViewers, recordSchema } from './schema/records'
import { migrateMemberAbsenceHistory, migrateMemberWorkSwitches, taskSchema } from './schema/tasks'
import { migrateSkillUseColumns, skillUseSchema } from './schema/skill-uses'
import { insightSchema, migrateInsightCheckedEvent } from './schema/insights'
import { tomariSchema } from './schema/tomari'
import { securityAlertSchema } from './schema/security-alerts'
import { migrateShelfHistoryRequester, skillShelfSchema } from './schema/skill-shelf'
import { recordMigrationSchema } from './schema/record-migrations'
import { migrateWorkCheckTask, migrateWorkResult, migrateWorkTurn, workSchema } from './schema/works'
import { holdingSchema, migrateHoldingErased } from './schema/holding'

// Lanes (server.md "Lane markers"): add only right under your lane's ▼.
// lane A ▼
import { slackSchema } from './schema/slack'
import { migrateSheetCopies, sheetCopySchema } from './schema/sheet-copies'
import { entrustedReminderSchema, migrateEntrustedReminders } from './schema/entrusted-reminders'
import { siteWatchSchema } from './schema/site-watches'
import { migrateOkWaivers, okWaiverSchema } from './schema/ok-waivers'
import { migrateRunQuestions, runQuestionSchema } from './schema/run-questions'
import { webhookSchema } from './schema/webhooks'
import { migrateDrivePickTicketPurpose, migrateDrivePutConfirmations, migrateDrivePutDocFingerprints, migrateDrivePutPrivateSource, migrateDrivePutUpdates, migrateGoogleCompanyFeatures, migrateGoogleRelay } from './schema/connectors'
// lane A ▲
// lane B ▼
import { identitySchema, migrateIdentityMemberMarked, migrateIdentityProposalMembersSeen } from './schema/identities'
import { inboxSchema, migrateInboxArchiveColumns, migrateInboxMessageSender, migrateInboxMessageSourceRef } from './schema/inbox'
import { computeConfirmationSchema, migrateComputeConfirmationFields, migrateRecordLedgerVia } from './schema/plugin-bridge'
// lane B ▲
// lane C ▼
import { migratePluginStepRequestCloser, pluginStepSchema } from './schema/plugin-steps'
import { pluginRoleSchema } from './schema/plugin-roles'
import { browserPlanSchema, migrateBrowserExecutionMonotonic, migrateBrowserPlanSummary } from './schema/browser-plans'
import { browserLineSchema } from './schema/browser-lines'
import { browserDeviceSchema } from './schema/browser-devices'
import { browserBlockedHostSchema } from './schema/browser-blocked-hosts'
import { browserReadSendSchema } from './schema/browser-read-sends'
import { browserRecordingSchema } from './schema/browser-recordings'
import { browserSkillDraftRecordingsSchema, browserSkillDraftSchema, migrateBrowserSkillDraftRecordings } from './schema/browser-skill-drafts'
import { browserAccessRequestSchema } from './schema/browser-access-requests'
import { browserSkillRequestSchema, migrateBrowserSkillRequestStopped } from './schema/browser-skill-requests'
import { browserSkillSchema, migrateBrowserSkillTextVersions } from './schema/browser-skills'
import { browserRunSchema, migrateBrowserRunBudget, migrateBrowserRunPreviewBudget, migrateBrowserRunWriteSiteRefused } from './schema/browser-runs'
import { browserFrameSchema, migrateBrowserFramePresses, migrateBrowserFrameTrials, migrateBrowserFrameDraftRuns, migrateBrowserFrameRunSteps, migrateBrowserRequests, migrateBrowserFramePromise, migrateBrowserFrameQuery, migrateBrowserFrameWriteRefused } from './schema/browser-frames'
import { migrateOutsideWorkEvents, outsideWorkSchema } from './schema/outside-works'
import { stepArrivalSchema } from './schema/step-arrivals'
// lane C ▲
// The migrations tests run on their own against older databases.
export { migrateCompanyFolderKind, migrateInvitationClaims } from './schema/company'
export { migrateDepartmentRuleSubject, migrateGroupRuleSubject, migrateRuleAndManagerCompanies } from './schema/permissions'
export { migratePluginInstallKeyReference, migratePluginLeftOut, migratePluginOperationCreates, migratePluginTables } from './schema/plugins'
export { migrateMeetingAutoRead, migrateMeetingAutoSeries } from './schema/meetings'
export { migrateRecordLedgerDelivery, migrateRecordLedgerProvenance, migrateRecordPersonalOwner, migrateRecordAudiences, migrateRecordTypeAudience, migrateRecordTypeSources, migrateRecordViewerSets, migrateRecordViewers } from './schema/records'
export { migrateConnectorProviders } from './schema/connectors'
export { migrateFixedPayloads } from './schema/fixed-payloads'
export { migrateMailVisibility, migrateOutboundAttachments, migrateOutboundBasis, migrateOutboundSendSources, migrateOutboundSentNumber, migrateOutboundToMember } from './schema/outbound-mail'
export { migrateAiRunColumns, migrateAiRunSubjects } from './schema/ai-runs'
export { migrateJobAcceptedPlace, migrateJobEvents, migrateJobOccurrenceCheckedUntil, migrateJobOccurrenceRetries, migrateJobSetWatch, migrateJobWatchGenerations } from './schema/jobs'
export { migrateMemberAbsenceHistory, migrateMemberWorkSwitches } from './schema/tasks'
export { migrateSkillUseColumns } from './schema/skill-uses'
export { migrateSecondOpinionSetting } from './schema/agents'
export { migrateShelfHistoryRequester } from './schema/skill-shelf'
export { migrateBrowserExecutionMonotonic, migrateBrowserPlanSummary } from './schema/browser-plans'
export { migrateBrowserRunBudget, migrateBrowserRunPreviewBudget, migrateBrowserRunWriteSiteRefused } from './schema/browser-runs'
export { migrateBrowserFramePresses, migrateBrowserFrameTrials, migrateBrowserFrameDraftRuns, migrateBrowserFrameRunSteps, migrateBrowserRequests, migrateBrowserFramePromise, migrateBrowserFrameQuery, migrateBrowserFrameWriteRefused } from './schema/browser-frames'
export { migrateInsightCheckedEvent } from './schema/insights'
import { logId, logInfo } from '../lib/error-log'

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true })
}

const dbPath = APP_DB_PATH
const sqlite = new Database(dbPath)

// Enable WAL mode for better concurrent access
sqlite.pragma('journal_mode = WAL')

// Export the raw SQLite connection for direct queries
export const db = sqlite

/**
 * One module per area under db/schema/ (its tables, indexes and migrations),
 * in the order the tables have always been created. Every area's
 * `CREATE … IF NOT EXISTS` runs first, in one batch; then the migrations, in
 * the fixed order of initDatabase.
 */
const SCHEMA = [
  companySchema,
  permissionSchema,
  agentSchema,
  brokerSchema,
  recordSchema,
  pluginSchema,
  connectorSchema,
  fixedPayloadSchema,
  workStorySchema,
  taskSchema,
  contentStoreSchema,
  outboundMailSchema,
  notificationSchema,
  aiRunSchema,
  // Scheduled jobs (jobs.md): definitions, versions, occurrences, the company's stop switch.
  jobSchema,
  // Cloud deliveries (クラウド実行 Level 1): an occurrence handed to its member's own cloud runner. A new table only.
  cloudDeliverySchema,
  // クラウド実行 Level 2–3: a company's cloud limits, and the confirmed steps a continuation reads back. New tables only.
  cloudLimitsSchema,
  jobRunStepSchema,
  // Runners a member disconnected, until their removal is confirmed. A new table only.
  memberRunnerDisconnectSchema,
  skillUseSchema,
  // 気づき, the watch: marks and reviews (notifications.md "気づき").
  insightSchema,
  // とまりの数: per-metric day totals, no user column (notifications.md "とまりの数").
  tomariSchema,
  // 「気になる動き」 (security-alerts.md).
  securityAlertSchema,
  // The Skill shelf of a company without the shared folder (plugins.md "The Skill shelf").
  skillShelfSchema,
  // Holding tickets: who stopped reading which private folder (private-folders.md "Access removed").
  holdingSchema,
  // Moving records to new types (records.md "Moving records to new types"): new tables only.
  recordMigrationSchema,
  // 「任せた仕事」 (shared/core/works.ts): a new table only.
  workSchema,
  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // Copies of records into ACB's own tab of a company spreadsheet (services/sheet-copies.ts): new tables only.
  sheetCopySchema,
  // 「OK を省く」 (services/ok-waivers.ts): new tables only.
  okWaiverSchema,
  // 「人に聞いて続ける」 (services/run-questions.ts): new tables only.
  runQuestionSchema,
  // 「任せた催促」 (services/mail/entrusted-reminders.ts): new tables only.
  entrustedReminderSchema,
  // 「見守り」 (services/site-watches.ts): new tables only.
  siteWatchSchema,
  // The Slack connection (slack-connector.md).
  slackSchema,
  // Webhooks (webhooks.md).
  webhookSchema,
  // lane A ▲
  // lane B ▼
  identitySchema,
  inboxSchema,
  // lane B ▲
  // lane C ▼
  pluginStepSchema,
  pluginRoleSchema,
  // 業務の関数: confirmed answers, kept with what they were confirmed for (new table only).
  computeConfirmationSchema,
  // 「ブラウザ操作」 plans (agent-browser.md "Plans, executions, permits and locks").
  browserPlanSchema,
  // Plans of opened lines (agent-browser.md "Plans of opened lines on the server"): new tables only.
  browserLineSchema,
  // The PCs used for 「ブラウザ操作」 (agent-browser.md "This PC's registration"): new tables only.
  browserDeviceSchema,
  // 「ブラウザ操作」 recordings (agent-browser.md "Recording"): a new table only.
  browserRecordingSchema,
  // Skill drafts from a member's own recordings (agent-browser.md "A Skill's draft from a recording"): a new table only.
  browserSkillDraftSchema,
  // Which recordings each draft held, for an admin's decision on a request per recording (a new table only; kept after a draft goes).
  browserSkillDraftRecordingsSchema,
  // 「会社で使えるようにする」: a member's draft asked to become a company Skill (services/browser-skill-requests.ts): a new table only.
  browserSkillRequestSchema,
  // 「サイトを使えるようにする」: a member's sites, level and PC asked for at once (services/browser-access-requests.ts): a new table only.
  browserAccessRequestSchema,
  // 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"): a new table only.
  browserSkillSchema,
  // The operator's runs and their log (agent-browser.md "The operator's window tools"): new tables only.
  browserRunSchema,
  // Writes within frames (agent-browser.md "Writes within frames"): new tables only.
  browserFrameSchema,
  // 「外部の読み込み先」 the members' windows refused, for an owner / admin to decide: a new table only.
  browserBlockedHostSchema,
  browserReadSendSchema,
  // Outside works: one work about one outside subject, and its writes (outside-works.md).
  outsideWorkSchema,
  stepArrivalSchema,
  // lane C ▲
]

// Initialize application tables (separate from Better Auth tables).
// Takes the connection so tests can run it against a copy of an older database.
// Every change here must stay additive: an older server build must keep
// working on a database this version has initialized.
export function initDatabase(conn: Database.Database = sqlite) {
  conn.exec(SCHEMA.join('\n'))

  // Single-use invitation links (services/invitations.ts signUp).
  migrateInvitationClaims(conn)
  migrateBrowserSkillRequestStopped(conn)
  migrateCompanyFolderKind(conn)
  migrateRecordLedgerProvenance(conn)
  // The ledger's delivery numbers and origin marks (records.md "Delivery order"); before any migration writes a ledger row.
  migrateRecordLedgerDelivery(conn)
  migrateRecordPersonalOwner(conn)
  migrateRecordLinkCreator(conn)
  // Members-only records (records.md "Members-only records").
  migrateRecordViewers(conn)
  migrateMeetingAutoSeries(conn)
  // 「届いた議事録を AI が自動で読む」: the members of that day start at off, once (minutes.md).
  migrateMeetingAutoRead(conn)
  // 「会議で分かったこと」: a new table only.
  migrateMeetingFindings(conn)
  migrateAgentEventSandbox(conn)
  // 「もう一方の AI に聞く」: made once, on for the companies that exist then (agents.ts).
  migrateSecondOpinionSetting(conn)
  migrateBrokerSettings(conn)
  migratePluginInstallKeyReference(conn)
  migratePluginOperationCreates(conn)
  migratePluginLeftOut(conn)
  migratePluginTables(conn)
  // After migratePluginTables (which may rebuild plugin_operations).
  migrateAiRunColumns(conn)
  migrateInsightCheckedEvent(conn)
  migrateAiRunSubjects(conn)
  // Which Skill a consultation used, copied onto the AI's ledger entries and Drive puts (records.md "Which Skill").
  migrateSkillUseColumns(conn)
  migrateRecordTypeSources(conn)
  // Stored definitions say the interfaces' current names (owner decision 2026-12-18: work / actor / artifact).
  migrateRetiredInterfaceNames(conn)
  // Core types link to interfaces, `minutes` became `meeting` (records.md "Core interfaces").
  migrateCoreInterfaceLinks(conn)
  // Meeting version 2: the common outside time (records.md "Outside time").
  migrateOutsideTimes(conn)
  // Meeting version 4: no AI run for a まとまり chosen later (minutes.md "A まとまり chosen later").
  migrateBundleParts(conn)
  // Tasks to the core version (9: 完了 from any state, 「終わったら」; 10: origin links) — records.md "Task version 9".
  migrateTaskVersion(conn)
  migrateDecisionVersion(conn)
  migrateReplyRequestVersion(conn)
  migrateInteractionVersion(conn)
  migrateProjectVersion(conn)
  migrateConnectorProviders(conn)
  migrateGooglePicker(conn)
  migrateFixedPayloads(conn)
  // PDFs attached to outbound mail, per version (outbound-mail.md "Attachments").
  migrateOutboundAttachments(conn)
  migrateOutboundSendSources(conn)
  migrateOutboundSentNumber(conn)
  migrateOutboundToMember(conn)
  // What the AI looked up for a draft (「返事の下調べ」), per version; never sent.
  migrateOutboundBasis(conn)
  // Who reads a sent mail: the company's setting and each mail's 「やりとり」 (outbound-mail.md "Who reads a sent mail").
  migrateMailVisibility(conn)
  migrateRecordContents(conn)
  migrateNotificationsForUser(conn)
  // Scheduled jobs: where an occurrence's check stopped (jobs.md "The app's runner").
  migrateJobOccurrenceCheckedUntil(conn)
  // The holding place: an item the operator erased is told apart from one received (private-folders.md).
  migrateHoldingErased(conn)
  migrateJobOccurrenceRetries(conn)
  // クラウド実行 Level 2–3: why a delivery was made; a member's open deliveries counted by the company's limit.
  migrateCloudDeliveryReason(conn)
  // Each member's runner number, and the runners' records to remove when they leave (made once; reads memberships and deliveries).
  migrateMemberRunners(conn)
  // クラウド実行: what the cloud made for a 任せた仕事, kept on the work.
  migrateWorkResult(conn)
  // 概念の棚卸し 12-21 2-8: the checker's やること of a finished 任せた仕事.
  migrateWorkCheckTask(conn)
  // クラウド実行 付録F: which turn a 任せた仕事 is on (［続けて頼む］).
  migrateWorkTurn(conn)
  // Scheduled jobs: the deliverable place the responsible person chose when accepting (jobs.md).
  migrateJobAcceptedPlace(conn)
  // Event-triggered jobs (stage 4a, jobs.md "Event-triggered jobs"): the event on an occurrence, the cursors, the gaps.
  migrateJobEvents(conn)
  // Watch generations (stage 4b-0.5, jobs.md "Event-triggered jobs"): after the cursors exist; it reads memberships.
  migrateJobWatchGenerations(conn)
  // The set watch's scan (4b-4 PR2, jobs.md "The set watch (schema 5)"): the meeting on an occurrence, the boundary, the mark.
  migrateJobSetWatch(conn)
  // Absences are history: removed periods are marked, never deleted (records.md "Whose turn it was").
  migrateMemberAbsenceHistory(conn)
  // 「ブラウザ操作」 permits counted on the monotonic clock too (agent-browser.md, the clock fix).
  migrateBrowserExecutionMonotonic(conn)
  // The open-plans list's copies of a plan's target and consultation (agent-browser.md).
  migrateBrowserPlanSummary(conn)
  // An operator run's budget and its step count (agent-browser.md "Room for a Skill run").
  migrateBrowserRunBudget(conn)
  // A Skill run's preview has its own budget (agent-browser.md "Room for a Skill run"): the budget CHECK widened, once.
  migrateBrowserRunPreviewBudget(conn)
  // A write the site refused (4xx) is its own state and step outcome (agent-browser.md "Recovering from a failed write").
  migrateBrowserFrameWriteRefused(conn)
  // A frame's exact query (agent-browser.md "A write with an exact query"): a nullable column, old rows = none.
  migrateBrowserFrameQuery(conn)
  migrateBrowserFramePromise(conn)
  // A write the person sends from ACB (`confirm: person`): its held-write confirmations, a new table.
  migrateBrowserFramePresses(conn)
  migrateBrowserRequests(conn)
  // 事前テスト: a run under test and its result (after the writes' and presses' tables: its triggers name them).
  migrateBrowserFrameTrials(conn)
  // A real run of the member's own draft (after the trial's tables: its triggers name them).
  migrateBrowserFrameDraftRuns(conn)
  // Which wait of a business record a run works for (after the trial's table: its trigger names it).
  migrateBrowserFrameRunSteps(conn)
  // Drafts made before the recordings table: their recordings (after SCHEMA made the table).
  migrateBrowserSkillDraftRecordings(conn)
  // Who changed a Skill's steps and what each member saw (services/browser-skills.ts): additive columns and tables.
  migrateBrowserSkillTextVersions(conn)
  migrateBrowserRunWriteSiteRefused(conn)
  // Before the seeding below: it deletes stale manager rows per company.
  migrateRuleAndManagerCompanies(conn)
  // After it: the rebuild keeps company_id and recreates its triggers.
  migrateDepartmentRuleSubject(conn)
  // After it: groups as a rule subject (server.md "Groups").
  migrateGroupRuleSubject(conn)
  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // The Google features the admin turned off for the company (google-connector.md).
  migrateGoogleCompanyFeatures(conn)
  // The Google relay's cap and stops (google-connector.md "The relay").
  migrateGoogleRelay(conn)
  // Drive puts that updated a file ACB made (google-drive.md "Overwriting").
  migrateDrivePutUpdates(conn)
  migrateDrivePutDocFingerprints(conn)
  migrateDrivePutPrivateSource(conn)
  // A files pick for linking offers every file type (google-drive.md "Linking any file").
  migrateDrivePickTicketPurpose(conn)
  // A put waiting for the member's press also for a new file of any kind (google-drive.md "Asking before a put").
  migrateDrivePutConfirmations(conn)
  // Copies of records into a spreadsheet: an approval is only ended, a copy stays in its company.
  migrateSheetCopies(conn)
  // 「OK を省く」: a waiver is only ended, a use stays with its waiver.
  migrateOkWaivers(conn)
  // 「人に聞いて続ける」: a wait ends once, a question only goes forward.
  migrateRunQuestions(conn)
  // 「仕事の説明」: a version handed over is never rewritten.
  migrateWorkStories(conn)
  // 「任せた催促」: never rewritten, each round sent at most once.
  migrateEntrustedReminders(conn)
  // lane A ▲
  // lane B ▼
  // The groups as proposed, so an approval after they changed is reviewed again (identity.md "Approving").
  migrateIdentityProposalMembersSeen(conn)
  migrateIdentityMemberMarked(conn)
  migrateInboxMessageSourceRef(conn)
  migrateInboxArchiveColumns(conn)
  migrateInboxMessageSender(conn)
  // The plugin screen a ledger entry came through (plugin-frame.md, B6).
  migrateRecordLedgerVia(conn)
  migrateComputeConfirmationFields(conn)
  // lane B ▲
  // lane C ▼
  // Groups and departments on members-only lists (records.md "Members-only records"); after the
  // groups and departments tables, whose deletion takes them off the lists.
  migrateRecordViewerSets(conn)
  // Audiences (records.md "Audiences"); after the groups, departments and memberships tables, whose deletions narrow them.
  migrateRecordAudiences(conn)
  // A type's own audience (records.md "Audiences"); after the plugin role tables its role subjects read.
  migrateRecordTypeAudience(conn)
  // A step's request closed by a scheduled job's approval (jobs.md "The set watch (schema 5)").
  migratePluginStepRequestCloser(conn)
  // An event's work and a stopped work's closing (outside-works.md "From an event to a work").
  migrateOutsideWorkEvents(conn)
  // lane C ▲
  // Each member's own switches (自分の設定); after the connector migrations (it reads their grants).
  migrateMemberWorkSwitches(conn)
  // Who asked for a version published from a request (plugins.md "Requests to publish").
  migrateShelfHistoryRequester(conn)
  // The AI at the member's request (records.md "The AI at the member's request"): tokens' turn mark and count, the ledger's mark.
  migrateAiAskedColumns(conn)

  // Company scope + default `everyone: read + write` rule, one scope per
  // department. Idempotent; repairs drift left by older server builds.
  seedPermissionScopes(conn)

  if (conn === sqlite) logInfo('db', 'application database initialized')
}

/**
 * The content store (records.md "The content store"): content is never
 * rewritten — only its text cleared once (erasure, retention) together with
 * erased_at / erased_reason. Then every company whose rows were written before
 * the store gets them moved in (adapters/sqlite/record-contents.ts
 * `migrateCompanyContents`: idempotent; a company once done is skipped).
 * It stays here rather than in schema/content-store.ts because it runs an adapter,
 * which only this module and the composition root may import (layering test).
 */
export function migrateRecordContents(conn: Database.Database): void {
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS record_contents_immutable BEFORE UPDATE ON record_contents
    WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.record_id IS NOT OLD.record_id OR NEW.hash IS NOT OLD.hash
      OR NEW.retention_class IS NOT OLD.retention_class OR NEW.created_at IS NOT OLD.created_at OR NEW.expires_at IS NOT OLD.expires_at
      OR (NEW.text IS NOT OLD.text AND NEW.text IS NOT NULL)
      OR (OLD.erased_at IS NOT NULL AND (NEW.erased_at IS NOT OLD.erased_at OR NEW.erased_reason IS NOT OLD.erased_reason))
    BEGIN SELECT RAISE(ABORT, 'content is never rewritten (only its text erased)'); END;
  `)
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const done = conn.prepare('SELECT content_store FROM record_settings WHERE company_id = ?').get(id) as { content_store: number | null } | undefined
    if (!done || done.content_store === 1) continue
    const { moved } = migrateCompanyContents(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'content store: texts moved', { moved, company: logId(id) })
  }
}

/**
 * Every company's stored type definitions say the interfaces' current names (adapters/sqlite/records.ts
 * `migrateCompanyRetiredInterfaceNames`): forward only, idempotent. Here because it runs an adapter (layering test).
 */
export function migrateRetiredInterfaceNames(conn: Database.Database): void {
  // No log line of its own (the console ratchet): the rewrite is idempotent and its test says what it changes.
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) migrateCompanyRetiredInterfaceNames(conn, id)
}

/**
 * Records made before the core types linked to interfaces (records.md "Core
 * interfaces"): every company's staging rows carried over, idempotently
 * (adapters/sqlite/records.ts `migrateCompanyCoreInterfaceLinks`). Here, not in
 * schema/records.ts, because it runs an adapter (layering test).
 */
export function migrateCoreInterfaceLinks(conn: Database.Database): void {
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const { records, links } = migrateCompanyCoreInterfaceLinks(conn, id)
    if ((records > 0 || links > 0) && conn === sqlite) logInfo('records', 'core interfaces: meetings and links carried over', { meetings: records, links, company: logId(id) })
  }
}

/**
 * Every company's meetings get `occurred_at` from `meeting_at` (adapters/sqlite/records.ts
 * `migrateCompanyOutsideTimes`): one ledger entry each, idempotent.
 */
/**
 * Every company's meetings left in version 3's まとまり's part go back to `read`
 * (adapters/sqlite/records.ts `migrateCompanyBundleParts`): one ledger entry each, idempotent.
 */
export function migrateBundleParts(conn: Database.Database): void {
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const moved = migrateCompanyBundleParts(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'meeting version 4: meetings back to read', { moved, company: logId(id) })
  }
}

/** Every company's tasks move to the core task version (`TASK_VERSION`) (adapters/sqlite/records.ts `migrateCompanyTaskVersion`), idempotent. */
export function migrateTaskVersion(conn: Database.Database): void {
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const moved = migrateCompanyTaskVersion(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'task version: tasks moved', { version: TASK_VERSION, moved, company: logId(id) })
  }
}

/** Every company's 返事のお願い move to the core reply_request version (`REPLY_REQUEST_VERSION`), idempotent. */
export function migrateReplyRequestVersion(conn: Database.Database): void {
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const moved = migrateCompanyReplyRequestVersion(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'reply_request version: records moved', { version: REPLY_REQUEST_VERSION, moved, company: logId(id) })
  }
}

/** Every company's 来た連絡 move to the core interaction version (`INTERACTION_VERSION`), idempotent. */
export function migrateInteractionVersion(conn: Database.Database): void {
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const moved = migrateCompanyInteractionVersion(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'interaction version: records moved', { version: INTERACTION_VERSION, moved, company: logId(id) })
  }
}

/** Every company's core プロジェクト move to the core project version (`PROJECT_VERSION`), idempotent. */
export function migrateProjectVersion(conn: Database.Database): void {
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const moved = migrateCompanyProjectVersion(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'project version: records moved', { version: PROJECT_VERSION, moved, company: logId(id) })
  }
}

/** Every company's decisions move to the core decision version (`DECISION_VERSION`), idempotent. */
export function migrateDecisionVersion(conn: Database.Database): void {
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const moved = migrateCompanyDecisionVersion(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'decision version: decisions moved', { version: DECISION_VERSION, moved, company: logId(id) })
  }
}

export function migrateOutsideTimes(conn: Database.Database): void {
  const at = new Date().toISOString()
  for (const { id } of conn.prepare('SELECT id FROM companies').all() as Array<{ id: string }>) {
    const moved = migrateCompanyOutsideTimes(conn, id, at)
    if (moved > 0 && conn === sqlite) logInfo('records', 'outside time: meetings carried over', { moved, company: logId(id) })
  }
}
