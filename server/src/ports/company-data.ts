/**
 * The company handle (「会社つきの手形」): the one way services reach a
 * company's own rows. A handle is opened for ONE company id; the repositories
 * it carries take no company parameter and every statement they run is
 * limited to that company, so a call with another company's object id finds,
 * changes or deletes nothing. Cross-company access cannot be written through
 * it — not "is checked before", but has no signature to express it.
 *
 * Where the company id comes from: always from the server, never from what a
 * client sent. In a request it is `member.companyId`, the company of a
 * membership `services/access.ts` just looked up for the signed-in account;
 * otherwise the company the service itself just created, the company a key
 * broker token row or a Google Picker pick ticket row belongs to (each found
 * by its hash in the control plane), or a startup / retention loop over the
 * companies registry. Routes never see a handle (composition.ts does not hand
 * the source to them).
 *
 * Today every handle reads the one SQLite database (案 A, 2026-10-31). Moving
 * to a database per company (B) or PostgreSQL with row-level security (C)
 * changes only where `forCompany` opens its connection.
 *
 * Tables still reached outside a handle (to be migrated, or the control plane:
 * the companies registry, memberships, accounts) are listed with their reason
 * in tests/unit/company-scoped-sql.test.ts, which fails on any new statement
 * that touches a company's rows without a company condition.
 */
import type { AiRunRepository } from './ai-runs'
import type { ConnectorRepository } from './connectors'
import type { DepartmentRepository } from './departments'
import type { GoogleDriveRepository } from './google-drive'
import type { FixedPayloadRepository } from './fixed-payloads'
import type { WorkStoryRepository } from './work-stories'
import type { SheetCopyRepository } from './sheet-copies'
import type { EntrustedReminderRepository } from './entrusted-reminders'
import type { SiteWatchRepository } from './site-watches'
import type { OkWaiverRepository } from './ok-waivers'
import type { RunQuestionRepository } from './run-questions'
import type { RunWaitRepository } from './run-waits'
import type { GroupRepository, PermissionHistoryRepository } from './groups'
import type { HoldingItemRepository, HoldingTicketRepository } from './holding'
import type { InvitationRepository } from './invitations'
import type { JobRepository } from './jobs'
import type { NotificationRepository } from './notifications'
import type { OrphanedScopeReader } from './orphaned-scopes'
import type { OutboundMailRepository } from './outbound-mail'
import type { PluginRepository } from './plugins'
import type { PrivateFolderRepository } from './private-folders'
import type { RecordLedgerReader, RecordRepository } from './records'
import type { RecordMigrationRepository } from './record-migrations'
import type { ScopeRepository } from './scopes'
import type { SecondOpinionSettingRepository } from './second-opinion'
import type { MeetingFindingsRepository } from './meeting-findings'
import type { MailVisibilityRepository } from './mail-visibility'
import type { SecurityAlertRepository } from './security-alerts'
import type { SkillUseRepository } from './skill-uses'
import type { InsightRepository } from './insights'
import type { TomariCountRepository } from './tomari-counts'
import type { SkillShelfRepository } from './skill-shelf'
import type { TaskSettingsRepository } from './task-settings'

// Lanes (server.md "Lane markers"): add only right under your lane's ▼.
// lane A ▼
import type { WebhookRepository } from './webhooks'
// lane A ▲
// lane B ▼
import type { IdentityRepository } from './identities'
import type { InboxRepository } from './inbox'
// lane B ▲
// lane C ▼
import type { PluginStepRepository } from './plugin-steps'
import type { PluginRoleRepository } from './plugin-roles'
import type { BrowserPlanRepository } from './browser-plans'
import type { BrowserLineRepository } from './browser-lines'
import type { BrowserDeviceRepository } from './browser-devices'
import type { BrowserRecordingRepository } from './browser-recordings'
import type { BrowserSkillDraftRepository } from './browser-skill-drafts'
import type { BrowserAccessRequestRepository } from './browser-access-requests'
import type { BrowserSkillRequestRepository } from './browser-skill-requests'
import type { BrowserSkillApprovalRepository } from './browser-skills'
import type { BrowserRunRepository } from './browser-runs'
import type { BrowserFrameRepository } from './browser-frames'
import type { OutsideWorkRepository } from './outside-works'
import type { StepArrivalRepository } from './step-arrivals'
// lane C ▲
export interface CompanyData {
  /** The company this handle is limited to. */
  readonly companyId: string
  readonly departments: DepartmentRepository
  readonly invitations: InvitationRepository
  /** Permission scopes, rules and department managers. */
  readonly scopes: ScopeRepository
  readonly privateFolders: PrivateFolderRepository
  /** 見える人のまとまり: groups and who is in them (ports/groups.ts). */
  readonly groups: GroupRepository
  /** Who changed groups and permission rules, when, what (append-only, ports/groups.ts). */
  readonly permissionHistory: PermissionHistoryRepository
  /** Who stopped reading which private folder: holding tickets (ports/holding.ts, private-folders.md "Access removed"). */
  readonly holding: HoldingTicketRepository
  /** What members handed over with their tickets: items and their files (ports/holding.ts, private-folders.md "Holding: the member's upload"). */
  readonly holdingItems: HoldingItemRepository
  /** Rules whose folder disappeared from the shared branch (git + orphaned_scopes). */
  readonly orphanedScopes: OrphanedScopeReader
  /** The company map of the light ontology: switch, types, record index, links, state (ports/records.ts). */
  readonly records: RecordRepository
  /** 「会議で分かったこと」: what a meeting's first reading kept (ports/meeting-findings.ts). */
  readonly meetingFindings: MeetingFindingsRepository
  /** Moving records to new types: runs, the new records made per group, where each old record went (ports/record-migrations.ts). */
  readonly recordMigrations: RecordMigrationRepository
  /** Connector plugins: installs, mapping versions, history (ports/plugins.ts). */
  readonly plugins: PluginRepository
  /** The Google connection: the OAuth client, members' grants, pending starts (ports/connectors.ts). */
  readonly connectors: ConnectorRepository
  /** Google Drive: what members picked with Google Picker, and the puts' receipts (ports/google-drive.ts). */
  readonly googleDrive: GoogleDriveRepository
  /** Outbound mail: drafts, their recipients per version, typed addresses, send attempts (ports/outbound-mail.ts). */
  readonly outbound: OutboundMailRepository
  /** Fixed content of approval requests and outbound mail, per version (ports/fixed-payloads.ts). */
  readonly fixedPayloads: FixedPayloadRepository
  /** 「仕事の説明」: what each person is still writing, and the versions handed over (ports/work-stories.ts). */
  readonly workStories: WorkStoryRepository
  /** Copies of records into ACB's own tab of a company spreadsheet: approved destinations and each copy (ports/sheet-copies.ts). */
  readonly sheetCopies: SheetCopyRepository
  /** 「OK を省く」: waivers given, the writes through them, who declined (ports/ok-waivers.ts). */
  readonly okWaivers: OkWaiverRepository
  /** A run that waits (ports/run-waits.ts); the question it waits for (ports/run-questions.ts). */
  readonly runWaits: RunWaitRepository
  readonly runQuestions: RunQuestionRepository
  /** 「任せた催促」: what a member entrusted, and what became of each round (ports/entrusted-reminders.ts). */
  readonly entrustedReminders: EntrustedReminderRepository
  /** 「見守り」: what a member asked to be watched, and what came about (ports/site-watches.ts). */
  readonly siteWatches: SiteWatchRepository
  /** Notices per member, their read state and kind switches (ports/notifications.ts). */
  readonly notifications: NotificationRepository
  /** Task settings (task list departments, reply 目安, auto-run) and department membership (ports/task-settings.ts). */
  readonly tasks: TaskSettingsRepository
  /** Execution runs of 「AI の番」 and their outside operations by idempotency key (ports/ai-runs.ts, S10b). */
  readonly aiRuns: AiRunRepository
  /** Scheduled jobs: definitions, their append-only versions, the company's stop switch (ports/jobs.ts, jobs.md). */
  readonly jobs: JobRepository
  /** The ledger's rows by delivery number, read only (ports/records.ts `RecordLedgerReader`). */
  readonly ledger: RecordLedgerReader
  /** Which company Skills members' consultations used (ports/skill-uses.ts, records.md "Which Skill"). */
  readonly skillUses: SkillUseRepository
  /** 気づき: each member's marks on insights and their reviews; never a title or a name (ports/insights.ts, notifications.md "気づき"). */
  readonly insights: InsightRepository
  /** とまりの数: per-metric day totals with no member in them, and who already reported a day (ports/tomari-counts.ts, notifications.md "とまりの数"). */
  readonly tomariCounts: TomariCountRepository
  /** 「もう一方の AI に聞く」: allowed for this company or not (ports/second-opinion.ts). */
  readonly secondOpinion: SecondOpinionSettingRepository
  /** Who reads a sent mail: 案件のメンバー全員 / 当事者だけ（送ったことだけ） / 当事者だけ (ports/mail-visibility.ts). */
  readonly mailVisibility: MailVisibilityRepository
  /** 「気になる動き」: alerts, their setting, download counters, and the rules' reads (ports/security-alerts.ts). */
  readonly securityAlerts: SecurityAlertRepository
  /** The Skill shelf of a company without the shared folder: Skills, instruction texts, rule files and their versions (ports/skill-shelf.ts). */
  readonly skillShelf: SkillShelfRepository
  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  /** Webhooks: mouths outside services send events to, and the events kept (ports/webhooks.ts, webhooks.md). */
  readonly webhooks: WebhookRepository
  // lane A ▲
  // lane B ▼
  /** Matching people and companies (名寄せ): identities, proposals, history (ports/identities.ts, identity.md). */
  readonly identities: IdentityRepository
  /** The inbox (来た連絡): settings, messages seen, connections and unchecked gaps (ports/inbox.ts, inbox.md). */
  readonly inbox: InboxRepository
  // lane B ▲
  // lane C ▼
  /** A business plugin's steps: each work's pinned procedure, the company's Skill per step (ports/plugin-steps.ts, plugin-steps.md). */
  readonly pluginSteps: PluginStepRepository
  /** Business roles (役割): the company's assignments, まとまり overrides, history (ports/plugin-roles.ts, plugin-roles.md). */
  readonly pluginRoles: PluginRoleRepository
  /** 「ブラウザ操作」 plans, executions, reports, target locks, type grants (ports/browser-plans.ts, agent-browser.md). */
  readonly browserPlans: BrowserPlanRepository
  /** Plans of opened lines, write executions and one row per write, reports, locks, per-line grants, shape notices (ports/browser-lines.ts, agent-browser.md). */
  readonly browserLines: BrowserLineRepository
  /** The PCs used for 「ブラウザ操作」: registrations, their history, each plan's PC (ports/browser-devices.ts, agent-browser.md "This PC's registration"). */
  readonly browserDevices: BrowserDeviceRepository
  /** 「ブラウザ操作」 recordings members sent (ports/browser-recordings.ts, agent-browser.md "Recording"). */
  readonly browserRecordings: BrowserRecordingRepository
  /** Skill drafts made from a member's own recordings, each its author's alone (ports/browser-skill-drafts.ts, agent-browser.md "A Skill's draft from a recording"). */
  readonly browserSkillDrafts: BrowserSkillDraftRepository
  /** 「会社で使えるようにする」: requests that a member's own Skill draft becomes a company Skill (ports/browser-skill-requests.ts). */
  readonly browserSkillRequests: BrowserSkillRequestRepository
  /** 「サイトを使えるようにする」: the sites, level and PC a member asks an owner / admin for (ports/browser-access-requests.ts). */
  readonly browserAccessRequests: BrowserAccessRequestRepository
  /** 「Skill の承認」: which version of a company Skill's `browser.yaml` is approved (ports/browser-skills.ts, agent-browser.md). */
  readonly browserSkills: BrowserSkillApprovalRepository
  /** The operator's runs of 「ブラウザ操作」 and their log (ports/browser-runs.ts, agent-browser.md "The operator's window tools"). */
  readonly browserRuns: BrowserRunRepository
  /** Writes within frames: a run's frames and the writes permitted (ports/browser-frames.ts, agent-browser.md "Writes within frames"). */
  readonly browserFrames: BrowserFrameRepository
  /** Outside works: one work about one outside subject, and its writes by idempotency key (ports/outside-works.ts, outside-works.md). */
  readonly outsideWorks: OutsideWorkRepository
  /** What arrived from outside for a business plugin's step (ports/step-arrivals.ts). */
  readonly stepArrivals: StepArrivalRepository
  // lane C ▲
  /** Every row of the company, table by table (the per-company export, src/cli/company-archive.ts). */
  readonly archive: CompanyRowsExport
}

/** Rows by table name; blobs as { $base64 }. */
export type ArchivedRows = Record<string, Array<Record<string, unknown>>>

export interface CompanyRowsExport {
  /** The company's row in the registry and its rows of every company table, read in one transaction. */
  exportRows(): ArchivedRows
}

export interface CompanyDataSource {
  /** The handle for one company (see above for where `companyId` may come from). */
  forCompany(companyId: string): CompanyData
}
