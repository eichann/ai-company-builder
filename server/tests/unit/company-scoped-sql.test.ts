/**
 * Cross-company access is impossible by construction (案 A, 2026-10-31,
 * `.claude/rules/server.md` "Company handle"): a statement that reads or writes
 * a company's rows names its company. This test reads every SQL statement in
 * server/src and fails when one touches a company-owned table without a
 * company condition (`company_id = ?` / `company_id IN (…)`, possibly in a
 * subquery; an INSERT names `company_id`), unless it is listed below with its
 * reason.
 *
 * Every listed exception has a reason that stays: the control plane (lookups
 * that come before a company is known — an invitation or key-broker token —
 * and operator / retention / startup jobs that walk every company), and
 * statements whose WHERE is built by a helper that always starts with
 * `company_id = ?`. The list only shrinks: a new statement gets its company.
 *
 * Tables without a company (the companies registry, memberships, the unused
 * ssh_keys) are the control plane and listed in CONTROL_PLANE_TABLES. Every
 * other table must have a company_id column.
 *
 * A table behind the handle (HANDLE_TABLES) is written only by its handle
 * modules, and the handle repositories are built only by the handle source
 * (adapters/sqlite/company-data.ts), in src and in tests.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

const SRC = resolve(__dirname, '../../src')

const CONTROL_PLANE_TABLES: Record<string, string> = {
  companies: 'the registry of companies itself: a row is a company (its id is the company condition)',
  memberships: 'who belongs where: the sign-in check looks a user up across companies before a company is chosen',
  ai_cloud_runner_removals: 'runners whose member left: it must outlive the company and names nobody, so it holds the runner number and times only',
  ssh_keys: 'per user, unused since R1 (still created by db/schema/company.ts)',
}

/** Better Auth's tables in auth.sqlite: accounts and sessions, shared by every company by design. */
const AUTH_TABLES = new Set(['user', 'session', 'account', 'verification'])
/**
 * SQLite's own catalog (table names, not company rows), and json_each: the
 * table-valued function a bound JSON array of ids is read through
 * (`id IN (SELECT value FROM json_each(?))`, adapters/sqlite/records.ts) — it
 * holds only the values bound to that statement.
 */
const SQLITE_CATALOG = new Set(['sqlite_master', 'json_each'])

/**
 * Modules allowed to build SQL with a table name chosen at run time (which this
 * test cannot read), with the reason. Each such statement must still bind the
 * company — reviewed by hand, covered by that module's own tests.
 */
const DYNAMIC_TABLE_SQL: Record<string, string> = {
  'db/schema/table-rebuild.ts': 'a startup migration that rebuilds one whole table to widen its CHECK (every row of every company copied as it was; agent-browser.md "Recovering from a failed write", tests/unit/browser-frames.test.ts)',
  'adapters/sqlite/company-archive.ts': 'the per-company export / restore walks every company table from the schema: export binds company_id = ?, restore refuses rows of another company (tests/integration/company-archive.test.ts)',
}


/** Tables behind the company handle → the modules that write them (each statement limited to its company). */
const HANDLE_TABLES: Record<string, string[]> = {
  departments: ['adapters/sqlite/departments.ts'],
  invitations: ['adapters/sqlite/invitations.ts'],
  scopes: ['adapters/sqlite/permission-store.ts', 'adapters/private-folders.ts'],
  // db/schema/permissions.ts: the company_id backfill of rows from before the column (MIGRATION below).
  scope_rules: ['adapters/sqlite/permission-store.ts', 'adapters/private-folders.ts', 'db/schema/permissions.ts'],
  department_managers: ['adapters/sqlite/permission-store.ts', 'db/schema/permissions.ts'],
  scope_repos: ['adapters/private-folders.ts'],
  private_folder_archives: ['adapters/private-folders.ts'],
  // 見える人のまとまり and who changed groups / rules (server.md "Groups").
  member_groups: ['adapters/sqlite/groups.ts'],
  member_group_members: ['adapters/sqlite/groups.ts'],
  permission_history: ['adapters/sqlite/groups.ts'],
  // Who stopped reading which private folder (private-folders.md "Access removed: holding tickets").
  holding_tickets: ['adapters/sqlite/holding.ts'],
  // What members handed over with their tickets (private-folders.md "Holding: the member's upload").
  holding_items: ['adapters/sqlite/holding.ts'],
  holding_files: ['adapters/sqlite/holding.ts'],
  orphaned_scopes: ['adapters/orphaned-scopes.ts'],
  // The company map (records.md). record-contents.ts: the startup move of older texts into the content store.
  meeting_findings: ['adapters/sqlite/meeting-findings.ts'],
  record_settings: ['adapters/sqlite/records.ts', 'adapters/sqlite/record-contents.ts'],
  record_types: ['adapters/sqlite/records.ts'],
  records: ['adapters/sqlite/records.ts', 'adapters/sqlite/record-contents.ts'],
  record_links: ['adapters/sqlite/records.ts'],
  record_audiences: ['adapters/sqlite/records.ts'],
  record_audience_subjects: ['adapters/sqlite/records.ts'],
  record_state: ['adapters/sqlite/records.ts', 'adapters/sqlite/record-contents.ts'],
  record_index_heads: ['adapters/sqlite/records.ts'],
  record_index_problems: ['adapters/sqlite/records.ts'],
  record_ledger: ['adapters/sqlite/records.ts', 'adapters/sqlite/record-contents.ts', 'adapters/sqlite/record-ledger-write.ts'],
  record_ledger_seq: ['adapters/sqlite/record-ledger-write.ts'],
  record_ai_tokens: ['adapters/sqlite/records.ts'],
  // Moving records to new types (records.md "Moving records to new types").
  record_migration_runs: ['adapters/sqlite/record-migrations.ts'],
  record_migration_made: ['adapters/sqlite/record-migrations.ts'],
  record_migration_destinations: ['adapters/sqlite/record-migrations.ts'],
  // The content store (records.md "The content store"): written through the records adapter, erased by the eraser.
  record_contents: ['adapters/sqlite/record-contents.ts'],
  // Execution runs of 「AI の番」 (records.md "Execution runs").
  ai_runs: ['adapters/sqlite/ai-runs.ts'],
  ai_run_operations: ['adapters/sqlite/ai-runs.ts'],
  ai_run_events: ['adapters/sqlite/ai-runs.ts'],
  // 「人に聞いて続ける」: a run that waits, what it read, and its question.
  run_waits: ['adapters/sqlite/run-waits.ts', 'adapters/sqlite/run-questions.ts'],
  run_reading: ['adapters/sqlite/run-waits.ts'],
  run_opened_records: ['adapters/sqlite/run-waits.ts', 'adapters/sqlite/run-questions.ts'],
  run_questions: ['adapters/sqlite/run-questions.ts'],
  // Scheduled jobs (jobs.md): definitions, versions, occurrences (the clock and the runner, through the handle), the stop.
  ai_jobs: ['adapters/sqlite/jobs.ts'],
  ai_job_versions: ['adapters/sqlite/jobs.ts'],
  // db/schema/jobs.ts: the startup migration that pins a watch generation on an occurrence whose watch is certain (stage 4b-0.5).
  ai_job_occurrences: ['adapters/sqlite/jobs.ts', 'db/schema/jobs.ts'],
  ai_job_settings: ['adapters/sqlite/jobs.ts'],
  // Member proposals (jobs.md "Member proposals"): candidates and proposal records, through the handle only.
  ai_job_candidates: ['adapters/sqlite/jobs.ts'],
  ai_job_proposals: ['adapters/sqlite/jobs.ts'],
  // The set watch's 「使った」 mark (jobs.md "The set watch (schema 5)"), through the handle only.
  ai_job_meeting_reviews: ['adapters/sqlite/jobs.ts'],
  ai_job_set_reports: ['adapters/sqlite/jobs.ts'],
  ai_job_set_feedback: ['adapters/sqlite/jobs.ts'],
  // Which Skill a consultation used (records.md "Which Skill"); copied by the records / Drive adapters through skillUsesJson.
  consultation_skill_uses: ['adapters/sqlite/skill-uses.ts'],
  // 気づき's marks and reviews (notifications.md "気づき"), through the handle only.
  insight_marks: ['adapters/sqlite/insights.ts'],
  insight_surfaces: ['adapters/sqlite/insights.ts'],
  insight_daily_counts: ['adapters/sqlite/insights.ts'],
  insight_daily_members: ['adapters/sqlite/insights.ts'],
  // とまりの数 (notifications.md "とまりの数"), through the handle only.
  tomari_daily_counts: ['adapters/sqlite/tomari-counts.ts'],
  tomari_daily_reports: ['adapters/sqlite/tomari-counts.ts'],
  // The Skill shelf of a company without the shared folder (plugins.md "The Skill shelf").
  shelf_items: ['adapters/sqlite/skill-shelf.ts'],
  shelf_versions: ['adapters/sqlite/skill-shelf.ts'],
  shelf_history: ['adapters/sqlite/skill-shelf.ts'],
  shelf_requests: ['adapters/sqlite/skill-shelf.ts'],
  // Connector plugins (plugins.md).
  plugin_installs: ['adapters/sqlite/plugins.ts'],
  plugin_access_log: ['adapters/sqlite/plugins.ts'],
  plugin_call_paced: ['adapters/sqlite/plugins.ts'],
  plugin_mappings: ['adapters/sqlite/plugins.ts'],
  plugin_history: ['adapters/sqlite/plugins.ts'],
  plugin_external_links: ['adapters/sqlite/plugins.ts'],
  plugin_policy_acks: ['adapters/sqlite/plugins.ts'],
  plugin_read_scopes: ['adapters/sqlite/plugins.ts'],
  plugin_audiences: ['adapters/sqlite/plugins.ts'],
  plugin_users: ['adapters/sqlite/plugins.ts'],
  plugin_operations: ['adapters/sqlite/plugins.ts'],
  // The Google connection (google-connector.md).
  google_oauth_clients: ['adapters/sqlite/connectors.ts'],
  // db/schema/tasks.ts: read once when member_work_switches is made (MIGRATION below).
  connector_grants: ['adapters/sqlite/connectors.ts', 'db/schema/tasks.ts'],
  oauth_pending: ['adapters/sqlite/connectors.ts'],
  connector_history: ['adapters/sqlite/connectors.ts'],
  // Google Drive (google-drive.md).
  google_drive_picks: ['adapters/sqlite/google-drive.ts'],
  google_drive_puts: ['adapters/sqlite/google-drive.ts'],
  google_drive_pick_tickets: ['adapters/sqlite/google-drive.ts'],
  google_drive_doc_reads: ['adapters/sqlite/google-drive.ts'],
  google_drive_overwrite_confirmations: ['adapters/sqlite/google-drive.ts'],
  google_drive_folder_trust: ['adapters/sqlite/google-drive.ts'],
  google_drive_view_picks: ['adapters/sqlite/google-drive.ts'],
  // Outbound mail (outbound-mail.md).
  // db/schema/outbound-mail.ts: each mail's 「やりとり」 found once when receipt_id is added (outbound-mail.md "Who reads a sent mail").
  outbound_mails: ['adapters/sqlite/outbound-mail.ts', 'db/schema/outbound-mail.ts'],
  outbound_mail_versions: ['adapters/sqlite/outbound-mail.ts'],
  outbound_typed_recipients: ['adapters/sqlite/outbound-mail.ts'],
  outbound_sends: ['adapters/sqlite/outbound-mail.ts'],
  outbound_mail_attachments: ['adapters/sqlite/outbound-mail.ts'],
  // Fixed content of approvals and outbound mail (approvals.md).
  fixed_payloads: ['adapters/sqlite/fixed-payloads.ts'],
  // Task settings and department membership (tasks.md).
  task_settings: ['adapters/sqlite/task-settings.ts'],
  company_features: ['adapters/sqlite/task-settings.ts'],
  company_record_switches: ['adapters/sqlite/task-settings.ts'],
  member_record_switches: ['adapters/sqlite/task-settings.ts'],
  required_work: ['adapters/sqlite/task-settings.ts'],
  department_members: ['adapters/sqlite/task-settings.ts'],
  admin_setup_marks: ['adapters/sqlite/task-settings.ts'],
  member_absences: ['adapters/sqlite/task-settings.ts'],
  // Each member's own switches (tasks.md); db/schema/tasks.ts: the one-time carry-over when the table is made.
  member_work_switches: ['adapters/sqlite/task-settings.ts', 'db/schema/tasks.ts'],
  // 「もう一方の AI に聞く」 (chat-and-agents.md); db/schema/agents.ts: the one-time 'on' for the companies existing when the table is made.
  second_opinion_settings: ['adapters/sqlite/second-opinion.ts', 'db/schema/agents.ts'],
  // Who reads a sent mail (outbound-mail.md).
  mail_visibility_settings: ['adapters/sqlite/mail-visibility.ts'],
  // 「気になる動き」 (security-alerts.md).
  security_alerts: ['adapters/sqlite/security-alerts.ts'],
  security_alert_settings: ['adapters/sqlite/security-alerts.ts'],
  member_download_hours: ['adapters/sqlite/security-alerts.ts'],
  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // 「仕事の道具をつなぐ」: features already shown to a member (google-connector.md).
  connector_setup_seen: ['adapters/sqlite/connectors.ts'],
  // The admin's choice of a core connector per role (connector-roles.md).
  connector_role_choices: ['adapters/sqlite/connectors.ts'],
  // Webhooks (webhooks.md).
  webhook_endpoints: ['adapters/sqlite/webhooks.ts'],
  outside_events: ['adapters/sqlite/webhooks.ts', 'adapters/sqlite/outside-works.ts'],
  // lane A ▲
  // lane B ▼
  // Matching people and companies (identity.md).
  identities: ['adapters/sqlite/identities.ts'],
  identity_members: ['adapters/sqlite/identities.ts'],
  identity_proposals: ['adapters/sqlite/identities.ts'],
  identity_history: ['adapters/sqlite/identities.ts'],
  // The inbox (inbox.md).
  inbox_settings: ['adapters/sqlite/inbox.ts'],
  inbox_messages: ['adapters/sqlite/inbox.ts'],
  inbox_connections: ['adapters/sqlite/inbox.ts'],
  inbox_gaps: ['adapters/sqlite/inbox.ts'],
  inbox_archived: ['adapters/sqlite/inbox.ts'],
  inbox_message_reached: ['adapters/sqlite/inbox.ts'],
  // lane B ▲
  // lane C ▼
  // A plugin step's pins and the company's Skill per step (plugin-steps.md).
  plugin_step_pins: ['adapters/sqlite/plugin-steps.ts'],
  plugin_step_skills: ['adapters/sqlite/plugin-steps.ts'],
  plugin_step_consultations: ['adapters/sqlite/plugin-steps.ts'],
  plugin_step_settings: ['adapters/sqlite/plugin-steps.ts'],
  plugin_step_requests: ['adapters/sqlite/plugin-steps.ts'],
  // Business roles (plugin-roles.md).
  plugin_role_assignments: ['adapters/sqlite/plugin-roles.ts'],
  plugin_role_overrides: ['adapters/sqlite/plugin-roles.ts'],
  plugin_role_history: ['adapters/sqlite/plugin-roles.ts'],
  // 「ブラウザ操作」 plans (agent-browser.md "Plans, executions, permits and locks").
  browser_plans: ['adapters/sqlite/browser-plans.ts'],
  browser_executions: ['adapters/sqlite/browser-plans.ts'],
  browser_execution_reports: ['adapters/sqlite/browser-plans.ts'],
  browser_target_locks: ['adapters/sqlite/browser-plans.ts'],
  browser_type_grants: ['adapters/sqlite/browser-plans.ts'],
  // Plans of opened lines (agent-browser.md "Plans of opened lines on the server").
  browser_line_plans: ['adapters/sqlite/browser-lines.ts'],
  browser_line_executions: ['adapters/sqlite/browser-lines.ts'],
  browser_execution_steps: ['adapters/sqlite/browser-lines.ts'],
  browser_line_reports: ['adapters/sqlite/browser-lines.ts'],
  browser_line_locks: ['adapters/sqlite/browser-lines.ts'],
  browser_line_grants: ['adapters/sqlite/browser-lines.ts'],
  browser_site_grants: ['adapters/sqlite/browser-lines.ts'],
  browser_site_grant_history: ['adapters/sqlite/browser-lines.ts'],
  browser_shape_notices: ['adapters/sqlite/browser-lines.ts'],
  browser_shape_report_counts: ['adapters/sqlite/browser-lines.ts'],
  // The PCs used for 「ブラウザ操作」 (agent-browser.md "This PC's registration").
  browser_devices: ['adapters/sqlite/browser-devices.ts'],
  browser_device_history: ['adapters/sqlite/browser-devices.ts'],
  browser_plan_devices: ['adapters/sqlite/browser-devices.ts'],
  browser_recordings: ['adapters/sqlite/browser-recordings.ts'],
  browser_skill_drafts: ['adapters/sqlite/browser-skill-drafts.ts'],
  // db/schema/browser-skill-drafts.ts: drafts from before the table get a line of their own, once (MIGRATION below).
  browser_skill_draft_recordings: ['adapters/sqlite/browser-skill-drafts.ts', 'db/schema/browser-skill-drafts.ts'],
  browser_skill_requests: ['adapters/sqlite/browser-skill-requests.ts'],
  browser_skill_approvals: ['adapters/sqlite/browser-skills.ts'],
  browser_skill_text_editors: ['adapters/sqlite/browser-skills.ts'],
  browser_skill_text_seen: ['adapters/sqlite/browser-skills.ts'],
  browser_skill_approval_steps: ['adapters/sqlite/browser-skills.ts'],
  // The operator's runs (agent-browser.md "The operator's window tools").
  browser_runs: ['adapters/sqlite/browser-runs.ts'],
  browser_run_log: ['adapters/sqlite/browser-runs.ts'],
  browser_run_writes: ['adapters/sqlite/browser-runs.ts'],
  // Writes within frames (agent-browser.md "Writes within frames").
  browser_frame_runs: ['adapters/sqlite/browser-frames.ts'],
  browser_frames: ['adapters/sqlite/browser-frames.ts'],
  browser_frame_writes: ['adapters/sqlite/browser-frames.ts'],
  // The write ledger across requests (agent-browser.md "The write ledger across requests").
  browser_write_ledger: ['adapters/sqlite/browser-frames.ts'],
  // Outside works (outside-works.md).
  outside_works: ['adapters/sqlite/outside-works.ts'],
  outside_poll_cursors: ['adapters/sqlite/webhooks.ts'],
  outside_poll_runs: ['adapters/sqlite/webhooks.ts'],
  // An event's state has one owner (structure scan 2026-12-18 §1): outside works mark it through the webhooks port.
  outside_events: ['adapters/sqlite/webhooks.ts'],
  outside_work_writes: ['adapters/sqlite/outside-works.ts'],
  outside_work_routes: ['adapters/sqlite/outside-works.ts'],
  // The ids a work's later reads may take (outside-works.md "Reads around a work").
  outside_work_context_ids: ['adapters/sqlite/outside-works.ts'],
  // lane C ▲
}
/** Handle repository factories (each bound to one company): only the handle source builds them. */
const HANDLE_FACTORIES = [
  'sqliteDepartmentRepository', 'sqliteInvitationRepository', 'sqliteScopeRepository', 'sqlitePrivateFolderRepository', 'gitOrphanedScopeReader', 'sqliteRecordRepository', 'sqlitePluginRepository', 'sqliteConnectorRepository', 'sqliteGoogleDriveRepository', 'sqliteOutboundMailRepository', 'sqliteFixedPayloadRepository',
  'sqliteSecondOpinionSettingRepository',
  'sqliteMailVisibilityRepository',
  'sqliteSecurityAlertRepository',
  'sqliteSkillShelfRepository',
  'sqliteGroupRepository', 'sqlitePermissionHistoryRepository',
  'sqliteHoldingTicketRepository', 'sqliteHoldingItemRepository',
  'sqliteJobRepository', 'sqliteRecordLedgerReader',
  'sqliteInsightRepository',
  'sqliteTomariCountRepository',
  'sqliteRecordMigrationRepository',
  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  'sqliteWebhookRepository',
  // lane A ▲
  // lane B ▼
  'sqliteIdentityRepository',
  'sqliteInboxRepository',
  // lane B ▲
  // lane C ▼
  'sqlitePluginStepRepository',
  'sqlitePluginRoleRepository',
  'sqliteBrowserPlanRepository',
  'sqliteBrowserLineRepository',
  'sqliteBrowserDeviceRepository',
  'sqliteBrowserRecordingRepository',
  'sqliteBrowserSkillDraftRepository',
  'sqliteBrowserSkillApprovalRepository',
  'sqliteBrowserRunRepository',
  'sqliteBrowserFrameRepository',
  'sqliteOutsideWorkRepository',
  // lane C ▲
]
const HANDLE_SOURCE = 'adapters/sqlite/company-data.ts'

const BUILT_WHERE = 'WHERE built by a helper in this file whose first clause is always `company_id = ?`'
const MIGRATION = 'startup migration (migrateRuleAndManagerCompanies): only rows without company_id, i.e. from before the column — gives each the company of its parent, or removes it when the parent is gone (it belongs to no company)'
const BY_TOKEN = 'the company is not known before the token: this lookup is what finds it (control plane)'

/** file → statements without a company condition (normalized whitespace; each occurrence listed). */
const UNSCOPED: Record<string, Array<[sql: string, reason: string]>> = {
  'adapters/sqlite/member-runners.ts': [
    ['DELETE FROM ai_cloud_member_disconnects WHERE runner_id = ?', 'the runner confirmed: its mark names no company, and a runner number is one member\'s only (random, unique)'],
  ],
  'adapters/sqlite/agent-events.ts': [
    ['SELECT ${COLUMNS} FROM agent_events WHERE ${w.sql}${cursor} ORDER BY at DESC, seq DESC LIMIT ?', BUILT_WHERE],
    ["SELECT strftime('%Y-%m-%d', at, ?) AS day, user_id, category, ${denied} AS denied, COUNT(*) AS n FROM agent_events WHERE ${w.sql} GROUP BY day, user_id, category, denied ORDER BY day ASC, user_id ASC, category ASC", BUILT_WHERE],
    ['SELECT DISTINCT company_id FROM agent_events', 'the retention job lists the companies it then prunes one at a time (ids only)'],
  ],
  'adapters/sqlite/sheet-copies.ts': [
    ['SELECT 1 FROM sheet_destinations WHERE spreadsheet_id = ? AND tab_id = ? AND ended_at IS NULL', 'a tab of a file is one place whichever company chose it (the unique index spans companies): before an admin adds or keeps ACB\'s tab, only yes or no is read, never which company or what'],
  ],
  'adapters/sqlite/webhooks.ts': [
    ['SELECT company_id FROM webhook_endpoints WHERE id = ?', 'a webhook delivery brings only its endpoint id (unguessable, `wh_` + 256 bits): this lookup is what finds the company (control plane, webhooks.md)'],
    ['SELECT company_id, id, secret_sealed, previous_secret_sealed FROM webhook_endpoints', 'the operator\'s KEK re-wrap (broker-vault.ts rewrapAll): every sealed webhook secret, as every broker key (control plane)'],
  ],
  'adapters/sqlite/browser-plans.ts': [
    ['SELECT company_id, id FROM browser_executions WHERE secret_hash = ?', 'a browser execution\'s report brings only its secret: this lookup by the secret\'s hash is what finds the company (control plane)'],
  ],
  'adapters/sqlite/cloud-deliveries.ts': [
    ['SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE pass_hash = ?', 'a cloud runner\'s claim brings only its one-time pass: this lookup by the pass\'s hash is what finds the company (control plane, クラウド実行 Level 1)'],
    ['SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE run_token_hash = ?', 'a cloud runner\'s call brings only its run\'s pass: this lookup by the pass\'s hash is what finds the company (control plane, クラウド実行 Level 1)'],
  ],
  'adapters/sqlite/browser-lines.ts': [
    ['SELECT company_id, id FROM browser_line_executions WHERE secret_hash = ?', 'a write of an opened line reports with its secret only: this lookup by the secret\'s hash is what finds the company (control plane)'],
  ],
  'adapters/sqlite/connectors.ts': [
    ['SELECT company_id, client_secret_sealed FROM google_oauth_clients', 'the operator\'s KEK re-wrap (broker-vault.ts rewrapAll, cli/rotate-broker-kek.ts): every sealed connector secret, as every broker key (control plane)'],
    ['SELECT company_id, provider, grant_id, refresh_token_sealed FROM connector_grants WHERE refresh_token_sealed IS NOT NULL', 'the operator\'s KEK re-wrap (broker-vault.ts rewrapAll, cli/rotate-broker-kek.ts): every sealed connector secret, as every broker key (control plane)'],
  ],
  'adapters/sqlite/slack.ts': [
    ['SELECT company_id, client_secret_sealed, signing_secret_sealed, bot_token_sealed FROM slack_apps', 'the operator\'s KEK re-wrap (broker-vault.ts rewrapAll, cli/rotate-broker-kek.ts): every sealed connector secret, as every broker key (control plane)'],
  ],
  'adapters/sqlite/google-drive.ts': [
    ['SELECT company_id FROM google_drive_pick_tickets WHERE ticket_hash = ?', BY_TOKEN],
  ],
  'adapters/sqlite/holding.ts': [
    ['SELECT id, company_id FROM holding_tickets WHERE user_id = ? ORDER BY created_at DESC, id', 'a person who left the company has no membership to find it by: their own holding tickets, by their own user id, are what finds the company (control plane; private-folders.md "Holding: the member\'s upload")'],
  ],
  'adapters/sqlite/invitations.ts': [
    ['SELECT i.*, c.name as company_name FROM invitations i JOIN companies c ON i.company_id = c.id WHERE i.token = ?', BY_TOKEN],
    ['UPDATE invitations SET signup_claimed_at = ? WHERE token = ? AND used_by IS NULL AND signup_claimed_at IS NULL AND expires_at > ? RETURNING id, company_id', BY_TOKEN],
  ],
  'adapters/sqlite/key-broker.ts': [
    ['SELECT company_id, id, cipher_scheme, ciphertext, nonce, tag, wrapped_key, kek_id FROM broker_keys ORDER BY rowid', 'operator command: re-wrapping every sealed key under a new KEK (no route reaches it; key-broker.md)'],
    ['DELETE FROM broker_usage WHERE day < ?', 'server-wide cleanup of old daily counters (no row is read); to become per company'],
    ['SELECT * FROM broker_tokens WHERE token_hash = ?', BY_TOKEN],
    ['DELETE FROM broker_tokens WHERE expires_at < ?', 'server-wide cleanup of expired tokens (no row is read); to become per company'],
  ],
  'db/schema/permissions.ts': [
    ['DELETE FROM scope_rules WHERE company_id IS NULL AND scope_id NOT IN (SELECT id FROM scopes)', MIGRATION],
    ['UPDATE scope_rules SET company_id = (SELECT s.company_id FROM scopes s WHERE s.id = scope_rules.scope_id) WHERE company_id IS NULL', MIGRATION],
    ['DELETE FROM department_managers WHERE company_id IS NULL AND department_id NOT IN (SELECT id FROM departments)', MIGRATION],
    ['UPDATE department_managers SET company_id = (SELECT d.company_id FROM departments d WHERE d.id = department_managers.department_id) WHERE company_id IS NULL', MIGRATION],
  ],
  'db/schema/member-runners.ts': [
    ['SELECT company_id, user_id FROM (SELECT company_id, user_id FROM ai_cloud_deliveries UNION SELECT company_id, user_id FROM ai_cloud_quota_waits) AS used WHERE NOT EXISTS (SELECT 1 FROM memberships m WHERE m.company_id = used.company_id AND m.user_id = used.user_id)', MIGRATION],
  ],
  'db/schema/outbound-mail.ts': [
    ['SELECT COUNT(*) AS n FROM outbound_mails WHERE receipt_id IS NOT NULL', MIGRATION],
    [`UPDATE outbound_mails SET receipt_id = ( SELECT r.id FROM records r JOIN record_state st ON st.company_id = r.company_id AND st.record_id = r.id WHERE r.company_id = outbound_mails.company_id AND r.type = 'interaction' AND json_valid(st.fields) AND json_extract(st.fields, '$.channel') = 'email' AND r.id NOT IN (SELECT o.receipt_id FROM outbound_mails o WHERE o.company_id = outbound_mails.company_id AND o.receipt_id IS NOT NULL) AND ( json_extract(st.fields, '$.source_ref') IN ( SELECT 'gmail:' || s.provider_message_id FROM outbound_sends s WHERE s.company_id = outbound_mails.company_id AND s.message_id = outbound_mails.message_id AND s.provider_message_id IS NOT NULL) OR (json_extract(st.fields, '$.source_ref') IS NULL AND json_extract(st.fields, '$.occurred_at') = ( SELECT json_extract(ms.fields, '$.sent_at') FROM record_state ms WHERE ms.company_id = outbound_mails.company_id AND ms.record_id = outbound_mails.message_id AND json_valid(ms.fields))) ) ORDER BY r.created_at, r.id LIMIT 1) WHERE receipt_id IS NULL AND EXISTS (SELECT 1 FROM outbound_sends s WHERE s.company_id = outbound_mails.company_id AND s.message_id = outbound_mails.message_id AND s.outcome = 'sent')`, MIGRATION],
  ],
  'db/schema/browser-skill-drafts.ts': [
    ['SELECT d.company_id, d.id, d.user_id, d.recording_ids FROM browser_skill_drafts d WHERE NOT EXISTS (SELECT 1 FROM browser_skill_draft_recordings l WHERE l.company_id = d.company_id AND l.draft_id = d.id)', 'startup migration (migrateBrowserSkillDraftRecordings): drafts from before the table, each given its recordings in its own company (ids only, nothing read out)'],
  ],
  'db/schema/tasks.ts': [
    ["SELECT company_id, user_id, provider, scopes, features_off FROM connector_grants WHERE status = 'active' AND provider IN ('google', 'slack')", MIGRATION],
  ],
  'adapters/sqlite/push-rejections.ts': [
    ["SELECT COUNT(*) AS n FROM push_rejections WHERE ${where.join(' AND ')}", BUILT_WHERE],
    ["SELECT id, user_id, marker, paths, created_at FROM push_rejections WHERE ${where.join(' AND ')} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?", BUILT_WHERE],
  ],
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** Every string literal that is a DML statement, whitespace normalized. */
function statements(source: string): string[] {
  const found: string[] = []
  for (const m of withoutComments(source).matchAll(/`([^`]*)`|'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)) {
    const text = (m[1] ?? m[2] ?? m[3]).replace(/\s+/g, ' ').trim()
    if (/^(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/i.test(text)) found.push(text)
  }
  return found
}

const tablesOf = (sql: string) => [...sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+(?!SET\b)([A-Za-z_]+)/gi)].map(m => m[1])
/** The table an INSERT / UPDATE / DELETE writes. */
const writtenTable = (sql: string) => /^(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+([A-Za-z_]+)/i.exec(sql)?.[1]

/**
 * A bound company: `company_id = ?` or `company_id IN (…)`, also inside a
 * subquery (`scope_id = (SELECT id FROM scopes WHERE id = ? AND company_id = ?)`).
 * A join condition such as `i.company_id = c.id` binds nothing and does not count.
 * An INSERT names company_id (as a column, or in the SELECT it inserts from).
 */
function hasCompanyCondition(sql: string): boolean {
  if (/^(INSERT|REPLACE)\b/i.test(sql)) return /\bcompany_id\b/.test(sql)
  return /\bcompany_id\s*=\s*\?|\bcompany_id\s+IN\s*\(/i.test(sql)
}

/** The application schema: table → its columns (CREATE TABLE in db/index.ts and db/schema/*.ts, plus ALTER TABLE … ADD COLUMN). */
function schema(): Map<string, Set<string>> {
  const source = [join(SRC, 'db/index.ts'), ...tsFiles(join(SRC, 'db/schema'))].map(f => readFileSync(f, 'utf8')).join('\n')
  const tables = new Map<string, Set<string>>()
  for (const m of source.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\s*\);/g)) {
    const cols = m[2].split('\n').map(l => /^\s*(\w+)\s+[A-Z]/.exec(l)?.[1]).filter((c): c is string => !!c && !/^(PRIMARY|UNIQUE|FOREIGN|CHECK)$/.test(c))
    tables.set(m[1], new Set(cols))
  }
  for (const m of source.matchAll(/ALTER TABLE (\w+) ADD COLUMN (\w+)/g)) tables.get(m[1])?.add(m[2])
  return tables
}

const tables = schema()
const companyTables = new Set([...tables.keys()].filter(t => !(t in CONTROL_PLANE_TABLES)))
const allStatements = tsFiles(SRC).map(file => ({ file: relative(SRC, file), sql: statements(readFileSync(file, 'utf8')) }))

describe('company-scoped SQL (案 A)', () => {
  it('reads the schema and finds the statements', () => {
    expect(tables.size).toBeGreaterThan(20)
    expect(allStatements.reduce((n, f) => n + f.sql.length, 0)).toBeGreaterThan(100)
  })

  it('every table but the control plane has a company_id column', () => {
    for (const t of Object.keys(CONTROL_PLANE_TABLES)) expect(tables.has(t), `control-plane table ${t} is not in the schema`).toBe(true)
    const missing = [...companyTables].filter(t => !tables.get(t)!.has('company_id')).sort()
    expect(missing).toEqual([])
  })

  it('statements name only known tables', () => {
    for (const { file, sql } of allStatements) {
      for (const s of sql) {
        for (const t of tablesOf(s)) {
          expect(tables.has(t) || AUTH_TABLES.has(t) || SQLITE_CATALOG.has(t), `${file}: unknown table ${t} in ${s}`).toBe(true)
        }
      }
    }
  })

  it('table names chosen at run time only in the listed modules', () => {
    const found = allStatements.filter(f => f.sql.some(s => /\b(?:FROM|JOIN|INTO|UPDATE)\s+\$\{/i.test(s))).map(f => f.file).sort()
    expect(found).toEqual(Object.keys(DYNAMIC_TABLE_SQL).sort())
  })

  it('every statement on a company-owned table has a company condition, or is listed with its reason', () => {
    const found: Record<string, string[]> = {}
    for (const { file, sql } of allStatements) {
      const unscoped = sql.filter(s => tablesOf(s).some(t => companyTables.has(t)) && !hasCompanyCondition(s))
      if (unscoped.length > 0) found[file] = unscoped.sort()
    }
    const allowed = Object.fromEntries(Object.entries(UNSCOPED).map(([file, list]) => [file, list.map(([s]) => s).sort()]))
    // A new statement here: give it its company (or a handle). A statement that left: remove its entry.
    expect(found).toEqual(allowed)
  })

  it('a table behind the company handle is written only by its handle modules', () => {
    for (const { file, sql } of allStatements) {
      for (const s of sql) {
        const t = writtenTable(s)
        if (t && t in HANDLE_TABLES) expect(HANDLE_TABLES[t], `${file} writes ${t}: go through the company handle`).toContain(file)
      }
    }
  })

  it('handle repositories are built only by the handle source', () => {
    const testsDir = resolve(__dirname, '..')
    for (const file of [...tsFiles(SRC), ...tsFiles(testsDir)]) {
      const rel = relative(SRC, file)
      if (rel === HANDLE_SOURCE || file === __filename) continue
      const source = withoutComments(readFileSync(file, 'utf8'))
      for (const factory of HANDLE_FACTORIES) {
        const defines = new RegExp(`export function ${factory}\\b`).test(source)
        const uses = source.split(factory).length - 1
        expect(uses - (defines ? 1 : 0), `${rel} uses ${factory}: open a handle (forCompany) instead`).toBe(0)
      }
    }
  })
})
