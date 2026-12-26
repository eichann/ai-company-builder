/**
 * The scheduled jobs' tables (B PR 3a, db/schema/jobs.ts) on the frozen database from before them
 * (tests/fixtures/app-schema-before-jobs.sql, origin/main d973d9bf). Guards (each mutation-checked):
 * - additive: upgrading changes no object that was there (every table, index and trigger the same
 *   text) and only adds the four job tables with their indexes and triggers; a second run changes
 *   nothing; a new database gets exactly the same;
 * - one occurrence per job and due slot; an occurrence id must have its own shape (never a record id's),
 *   and so must a job id;
 * - a version's definition is never rewritten, and approved / accepted are set once.
 */
import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'

const BEFORE = readFileSync(new URL('../fixtures/app-schema-before-jobs.sql', import.meta.url), 'utf8')
const TS = '2026-11-11T00:00:00.000Z'
const JOB = `job.${'1'.repeat(32)}`
const NEW_TABLES = ['ai_jobs', 'ai_job_versions', 'ai_job_occurrences', 'ai_job_settings']
/** Tables later builds add (each its own additive `CREATE TABLE IF NOT EXISTS`): expected beside the job tables. */
const LATER_TABLES = [
  // 事前テスト (db/schema/browser-frames.ts `migrateBrowserFrameTrials`): a run under test and its one result.
  'browser_frame_trials',
  'browser_frame_trial_results',
  // 送らない試し of a draft (the same `migrateBrowserFrameTrials`): which draft a run under test came from, and its one result.
  'browser_frame_run_drafts',
  'browser_draft_trial_results',
  // A real run of the member's own draft (`migrateBrowserFrameDraftRuns`): which draft its frames came from.
  'browser_frame_draft_runs',
  // 業務の関数 (ports/compute.ts): confirmed answers, kept with what they were confirmed for.
  'compute_confirmations',
  // google-drive.md "Picker and its token": the one-time pick tickets.
  'google_drive_pick_tickets',
  // google-drive.md "Continuing a document people edited": what the AI read, and an overwrite waiting for the member's press.
  'google_drive_doc_reads',
  'google_drive_overwrite_confirmations',
  'google_drive_folder_trust',
  // google-drive.md "Viewing a video": a member's choice of one Drive video to play, apart from every other pick.
  'google_drive_view_picks',
  // records.md "Delivery order": the per-company counter of the ledger's delivery numbers.
  'record_ledger_seq',
  // jobs.md "Event-triggered jobs" (stage 4a): each job's cursor and watch target, and the stretches nothing runs in.
  'ai_job_event_cursors',
  'ai_job_event_gaps',
  // jobs.md "Member proposals": a member's candidates (24 h) and the permanent records of the submitted ones.
  'ai_job_candidates',
  'ai_job_proposals',
  // jobs.md "The set watch (schema 5)" (4b-4 PR2): the 「使った」 mark, one per record.
  'ai_job_meeting_reviews',
  // 4b-4 PR3: a set watch's judgement (fixed kinds) and the corrections of it.
  'ai_job_set_reports',
  'ai_job_set_feedback',
  // 「きっかけで動く手順」: a business plugin's step started by when: and the one job the server made for it.
  'ai_job_plugin_steps',
  // クラウド実行 Level 1: a cloud job's deliveries to its member's own runner, and members waiting for their quota.
  'ai_cloud_deliveries',
  'ai_cloud_quota_waits',
  // クラウド実行 Level 2–3: a company's cloud limits, and a run's confirmed steps.
  'ai_cloud_limits',
  // Each member's runner number, and the runner records to remove when they leave.
  'ai_cloud_member_runners',
  'ai_cloud_member_disconnects',
  'ai_cloud_runner_removals',
  'ai_job_run_steps',
  // agent-browser.md 「ブラウザ操作」: the company setting, members' own modes and the history.
  'agent_browser_settings',
  'agent_browser_overrides',
  'agent_browser_history',
  // agent-browser.md "A domain's parts and login helpers" (redesign step ②): each registered domain's 詳しい設定.
  'agent_browser_site_parts',
  // 「外部の読み込み先」 a registered domain's pages tried to load and a member's window refused, for an admin to decide.
  'browser_blocked_hosts',
  // A registered domain's sign-in providers (「ログインの時に移る先」, shared/core/browser-sign-ins.ts).
  'agent_browser_sign_ins',
  // agent-browser.md "Plans, executions, permits and locks": plans, executions, reports, target locks, type grants.
  'browser_plans',
  'browser_executions',
  'browser_execution_reports',
  'browser_target_locks',
  'browser_type_grants',
  // agent-browser.md "Plans of opened lines on the server": line plans, write executions and their writes, reports, locks,
  // per-line grants, the strict read's notices and their daily counts.
  'browser_line_plans',
  'browser_line_executions',
  'browser_execution_steps',
  'browser_line_reports',
  'browser_line_locks',
  'browser_line_grants',
  'browser_site_grants',
  'browser_site_grant_history',
  // Which writes of a pre-approved Skill, the person's own to send, may go from a list with one press (services/send-list-marks).
  'browser_send_list_marks',
  'browser_shape_notices',
  'browser_shape_report_counts',
  // agent-browser.md "This PC's registration": PC registrations, their history, each plan's PC.
  'browser_devices',
  'browser_device_history',
  'browser_device_asked',
  'browser_plan_devices',
  // agent-browser.md "Recording": the recordings members sent.
  'browser_recordings',
  'browser_skill_drafts',
  // Which drafts are one line of work, for an admin's decision on a request (kept after a draft goes).
  'browser_skill_draft_recordings',
  'browser_skill_requests',
  // 「サイトを使えるようにする」: a member's sites, level and PC asked for at once.
  'browser_access_requests',
  // agent-browser.md "A Skill's browser declaration and its approval": which version of a Skill's declaration is approved.
  'browser_skill_approvals',
  // Who changed a Skill's steps, what each member saw, the steps an approval saw (`migrateBrowserSkillTextVersions`).
  'browser_skill_text_editors',
  'browser_skill_text_seen',
  'browser_skill_approval_steps',
  // agent-browser.md "The operator's window tools": the operator's runs and their log.
  'browser_runs',
  'browser_run_log',
  // step ⑤b: a write run's page writes (no value).
  'browser_run_writes',
  // F20: the work a company marked as required (record-switch-work.ts).
  'required_work',
  // agent-browser.md "Writes within frames": a run's frames and the writes permitted.
  'browser_frame_runs',
  'browser_frames',
  'browser_frame_writes',
  // agent-browser.md "Recovering from a failed write": the person's answer about a write in doubt.
  'browser_frame_write_confirms',
  'browser_frame_made',
  // agent-browser.md "The write ledger across requests": each permitted write's target, kept across runs.
  'browser_write_ledger',
  // agent-browser.md "The run's promise" and "Sent is not done": a run's promise and its additions, a refusal found unchanged.
  'browser_frame_promises',
  'browser_frame_promise_adds',
  'browser_frame_refusal_checks',
  // browser design 12-22 §2 (`confirm: person`): a held write registered for the person's press.
  'browser_frame_presses',
  // 申請の1回の土台 (shared/core/browser-request.ts): one application as one operation.
  'browser_requests',
  'browser_request_writes',
  'browser_request_cards',
  // private-folders.md "Access removed: holding tickets": who stopped reading which private folder.
  'holding_tickets',
  // private-folders.md "Holding: the member's upload": what members handed over with their tickets.
  'holding_items',
  'holding_files',
  // minutes.md 「届いた議事録を AI が自動で読む」: a series' 読まない, and each member's setting.
  'meeting_series_off',
  'meeting_auto_read',
  // 「会議で分かったこと」 (services/minutes.ts `createMeetingFindings`).
  'meeting_findings',
  // notifications.md "気づき": each member's marks on insights, and their reviews.
  'insight_marks',
  'insight_surfaces',
  // notifications.md "気づき" (stage 0 PR 0-3): the admin's per-kind day figures (no user column), and who already counts in a day's row.
  'insight_daily_counts',
  'insight_daily_members',
  // notifications.md "とまりの数" (T16): per-metric day totals (no user column), and who already reported a day.
  'tomari_daily_counts',
  'tomari_daily_reports',
  // webhooks.md: webhook endpoints and the events they took.
  'webhook_endpoints',
  'outside_events',
  // outside-works.md: the server's cursor of a connector's events list; outside works and their writes.
  'outside_poll_cursors',
  'outside_poll_runs',
  'outside_works',
  'outside_work_writes',
  'outside_work_routes',
  // outside-works.md "Reading around a work": the ids a work's later reads may take.
  'outside_work_context_ids',
  // records.md "Audiences": the sets of people records point at.
  'record_audiences',
  'record_audience_subjects',
  // plugins.md "Who sees its records": the audience a company chose for a business plugin.
  'plugin_audiences',
  // tasks.md "Each member's record switches".
  'company_record_switches',
  'member_record_switches',
  // plugins.md "Who uses it".
  'plugin_users',
  // records.md "Moving records to new types": a move's runs, the records made per group, where each old record went.
  'record_migration_runs',
  'record_migration_made',
  'record_migration_destinations',
  // outbound-mail.md "Who reads a sent mail".
  'mail_visibility_settings',
  // outbound-mail.md "Who reads a sent mail": who a received message on a sent mail's 「やりとり」 reached.
  'inbox_message_reached',
  // inbox.md "A meeting time settled by her reply": the calendar event a reply's time became.
  'inbox_schedules',
  // 「任せた仕事」 (shared/core/works.ts): the one record a task cut out of a consultation lives in.
  'ai_works',
  // クラウド実行 付録F: a 任せた仕事's turns (［続けて頼む］).
  'ai_work_turns',
  'ai_work_conversations',
  // 「見込みの金額はまとめて承認」: a company's threshold and window per money field (services/plugins/plugin-money-batches.ts).
  'plugin_money_batches',
  // A plugin type's `unique` keys (shared/core/type-create.ts), one per type, key and values.
  'record_unique_keys',
  // Copies of records into ACB's own tab of a company spreadsheet (services/sheet-copies.ts).
  'sheet_destinations',
  'sheet_copies',
  // Whether such a place also takes the records only the business's viewers read (an admin's choice).
  'sheet_viewer_choices',
  // 「OK を省く」 (services/ok-waivers.ts): the waivers given, the writes through them, who declined.
  'ok_waivers',
  'ok_waiver_uses',
  'ok_waiver_declines',
  // 「人に聞いて続ける」 (services/run-questions.ts): a run that waits, its question.
  'run_waits',
  'run_questions',
  // 「任せた催促」 (services/mail/entrusted-reminders.ts): what was entrusted, and its rounds.
  'entrusted_reminders',
  'entrusted_reminder_rounds',
  'entrusted_reminder_people',
  'entrusted_reminder_sends',
]
/** Indexes later builds add on a table that was there before. */
const LATER_INDEXES = [
  // shared/core/approval-machine.ts: an approval request's state moves only as its machine allows.
  'record_state_approval_v1_update',
  // shared/core/ai-run-machine.ts: a run's state and the columns that go with it agree.
  'ai_runs_shape_v1_insert',
  'ai_runs_shape_v1_update',
  // shared/core/roles.ts: a member's and an invitation's role is owner, admin or member only.
  'memberships_role_known_insert',
  'memberships_role_known_update',
  'invitations_role_known_insert',
  'invitations_role_known_update',
  // records.md "Delivery order": a delivery number once per company.
  'idx_record_ledger_delivery',
  // jobs.md "The set watch (schema 5)" (4b-4 PR2): the ledger's rows by the state they went into, in delivery order.
  'idx_record_ledger_into',
  // records.md "Audiences": the records of an audience, the audience of the same company, and whoever is gone leaving it.
  'idx_records_audience',
  'records_audience_insert',
  'records_audience_update',
  'record_audience_subjects_group_gone',
  'record_audience_subjects_department_gone',
  'record_audience_subjects_member_gone',
  // outbound-mail.md "Who reads a sent mail": a sent mail's 「やりとり」.
  'idx_outbound_mails_receipt',
  // outbound-mail.md "Daily send limit": a member's sends of a company day.
  'idx_outbound_sends_user_day',
  // One open update per outside object (services/plugins/plugin-operation-sending.ts).
  'idx_plugin_operations_open',
  // One outside operation per approval (services/plugins/plugin-operation-approvals.ts).
  'idx_plugin_operations_approval',
  // 「直す」 (services/prepared-press.ts): one correction per run, the runs that hold a prepared thing, what a run wrote.
  'idx_ai_runs_revises',
  'idx_ai_run_operations_ref',
  'idx_record_ledger_run',
]
/**
 * Columns later builds add to a table that was there before (each an idempotent `ALTER TABLE … ADD COLUMN`, so
 * the table's text grows by exactly that): taken out before comparing, and nothing else may differ.
 */
const LATER_COLUMNS: Record<string, string[]> = {
  // 「確かめて1回押す」: the person's one press of what a run prepared (services/prepared-press.ts).
  // 「直す」: the run whose set this one corrects, and what it could not correct (the same service).
  ai_runs: ['press_state TEXT', 'press_hash TEXT', 'press_claim TEXT', 'press_lease_until TEXT', 'pressed_by TEXT', 'pressed_at TEXT', 'revises TEXT', 'revise_left TEXT'],
  // records.md "Audiences".
  records: ['audience_id TEXT'],
  // records.md "Audiences": a type's own audience and the plugin that stored it.
  record_types: ['plugin_id TEXT', 'audience TEXT'],
  // google-drive.md "Overwriting": the file a put gave a new revision; "A Google document's own changes": its baseline.
  // 「ブラウザの添付」 D2: whether a put's file came from a private folder (NULL = an earlier receipt, not known).
  google_drive_puts: ['updated_file_id TEXT', 'doc_fingerprint TEXT', 'doc_revision TEXT', 'doc_revision_at TEXT', 'doc_baseline_at TEXT', 'private_source INTEGER'],
  // records.md "Delivery order": each row's delivery number and origin mark; "The AI at the member's request": who asked.
  record_ledger: ['delivery_seq INTEGER', 'origin TEXT', 'asked_by TEXT'],
  // records.md "The AI at the member's request": a member's turn's mark and its count.
  record_ai_tokens: ['member_turn INTEGER', 'asked_closes INTEGER NOT NULL DEFAULT 0'],
  // jobs.md "The set watch (schema 5)": the scheduled job whose approval closed a plugin step's request.
  plugin_step_requests: ['done_by_job TEXT'],
  // identity.md "Approving": the two groups as proposed.
  identity_proposals: ['members_seen TEXT'],
  // identity.md "The mark": whether a member joined carrying the mark (NULL: from before, reads as marked).
  identity_members: ['marked INTEGER CHECK (marked IS NULL OR marked IN (0, 1))'],
  // outbound-mail.md "Who reads a sent mail": a sent mail's 「やりとり」.
  // A first chat message to a colleague: whom it is to (services/mail/outbound-mail.ts, `earlierToSame`).
  outbound_mails: ['receipt_id TEXT', 'to_member TEXT'],
  // 「返事の下調べ」: what the AI looked up for a draft, per version (never sent).
  outbound_mail_versions: ['basis_json TEXT'],
  // inbox.md "A meeting time settled by her reply": who wrote each mail that came in.
  inbox_messages: ['from_digest TEXT'],
  // The outside object an update is still open on, one at a time (services/plugins/plugin-operation-sending.ts).
  plugin_operations: ['open_on TEXT', 'approval_id TEXT'],
}

const objects = (conn: Database.Database) => (conn.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`).all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>)
  .map(o => (o.type === 'table' && o.sql && LATER_COLUMNS[o.name] ? { ...o, sql: LATER_COLUMNS[o.name].reduce((s, col) => s.replace(`, ${col}`, ''), o.sql) } : o))

function frozen(): Database.Database {
  const conn = new Database(':memory:')
  conn.exec(BEFORE)
  conn.pragma('foreign_keys = ON')
  return conn
}

function withJob(conn: Database.Database) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-a', 'A', 'a', 'u', TS, TS)
  conn.prepare(`INSERT INTO ai_jobs (company_id, id, name, state, acting_user_id, latest_version, created_by, created_at, updated_at)
    VALUES ('co-a', ?, '仕事', 'draft', 'u', 1, 'u', ?, ?)`).run(JOB, TS, TS)
  conn.prepare(`INSERT INTO ai_job_versions (company_id, job_id, version, schema, definition, fingerprint, consent_fingerprint, acting_user_id, created_by, created_at)
    VALUES ('co-a', ?, 1, 1, '{}', 'f', 'c', 'u', 'u', ?)`).run(JOB, TS)
}
const occurrence = (conn: Database.Database, id: string, slot: string) => conn.prepare(`INSERT INTO ai_job_occurrences
  (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, created_at, updated_at)
  VALUES ('co-a', ?, ?, 1, ?, 'Asia/Tokyo', ?, ?, 'due', ?, ?)`).run(id, JOB, slot, TS, TS, TS, TS)

describe('the job tables are additive', () => {
  it('upgrading keeps every object there was, adds only the job tables, and a second run changes nothing', () => {
    const conn = frozen()
    const before = objects(conn)
    initDatabase(conn)
    const once = objects(conn)
    initDatabase(conn)
    expect(objects(conn)).toEqual(once)
    for (const o of before) expect(once, o.name).toContainEqual(o)
    const added = once.filter(o => !before.some(b => b.name === o.name) && !LATER_INDEXES.includes(o.name))
    expect([...new Set(added.map(o => o.tbl_name))].sort()).toEqual([...NEW_TABLES, ...LATER_TABLES].sort())
    // A new database: the same objects.
    const fresh = new Database(':memory:')
    initDatabase(fresh)
    expect(objects(fresh)).toEqual(once)
  })
})

describe('the column of the update still open on an outside object is additive', () => {
  it('rows from before keep every value and hold nothing up; a second start changes nothing', () => {
    const conn = frozen()
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-a', 'A', 'a', 'u', TS, TS)
    const cols = conn.prepare('PRAGMA table_info(plugin_operations)').all() as Array<{ name: string; type: string; notnull: number }>
    // Two updates of one object whose answers were lost, as an earlier build could leave them.
    for (const id of ['op-1', 'op-2']) {
      const row: Record<string, unknown> = { company_id: 'co-a', id, operation: 'update_deal', state: 'sent-unknown', external_id: '1', fields: '{}', written: '{"a":"b"}', previous: '{"a":""}', actor_kind: 'human' }
      const used = cols.filter(c => c.notnull === 1 || c.name in row)
      conn.prepare(`INSERT INTO plugin_operations (${used.map(c => c.name).join(', ')}) VALUES (${used.map(() => '?').join(', ')})`)
        .run(...used.map(c => row[c.name] ?? (c.type === 'INTEGER' ? 1 : 'x')))
    }
    const rows = () => conn.prepare('SELECT * FROM plugin_operations ORDER BY id').all() as Array<Record<string, unknown>>
    const before = rows()
    initDatabase(conn)
    const once = rows()
    expect(once.map(r => Object.fromEntries(Object.keys(before[0]).map(k => [k, r[k]])))).toEqual(before)
    expect(once.map(r => r.open_on)).toEqual([null, null])
    initDatabase(conn)
    expect(rows()).toEqual(once)
  })
})

describe('what the tables hold', () => {
  it('one occurrence per job and due slot; ids keep their own shapes', () => {
    const conn = frozen()
    initDatabase(conn)
    withJob(conn)
    occurrence(conn, `occ.${'a'.repeat(32)}`, '2026-11-16T09:00')
    expect(() => occurrence(conn, `occ.${'b'.repeat(32)}`, '2026-11-16T09:00')).toThrow(/UNIQUE/)
    // A record id's shape, or an occurrence id with a dash or upper case, is not an occurrence id.
    for (const bad of ['task-0123456789abcdef', `occ-${'c'.repeat(32)}`, `occ.${'C'.repeat(32)}`, `occ.${'c'.repeat(31)}`]) {
      expect(() => occurrence(conn, bad, `2026-11-2${bad.length % 10}T09:00`), bad).toThrow(/CHECK/)
    }
    expect(() => conn.prepare(`INSERT INTO ai_jobs (company_id, id, name, state, acting_user_id, latest_version, created_by, created_at, updated_at)
      VALUES ('co-a', 'task-0123456789abcdef', 'x', 'draft', 'u', 1, 'u', ?, ?)`).run(TS, TS)).toThrow(/CHECK/)
  })

  it('a version is never rewritten; approved and accepted are set once', () => {
    const conn = frozen()
    initDatabase(conn)
    withJob(conn)
    const v = "WHERE company_id = 'co-a' AND version = 1"
    expect(() => conn.exec(`UPDATE ai_job_versions SET definition = '{"x":1}' ${v}`)).toThrow(/never rewritten/)
    expect(() => conn.exec(`UPDATE ai_job_versions SET fingerprint = 'g' ${v}`)).toThrow(/never rewritten/)
    expect(() => conn.exec(`UPDATE ai_job_versions SET acting_user_id = 'other' ${v}`)).toThrow(/never rewritten/)
    conn.exec(`UPDATE ai_job_versions SET approved_by = 'u', approved_at = '${TS}' ${v}`)
    expect(() => conn.exec(`UPDATE ai_job_versions SET approved_by = 'v', approved_at = '${TS}' ${v}`)).toThrow(/approved once/)
    conn.exec(`UPDATE ai_job_versions SET accepted_by = 'u', accepted_at = '${TS}' ${v}`)
    expect(() => conn.exec(`UPDATE ai_job_versions SET accepted_by = 'v' ${v}`)).toThrow(/accepted once/)
  })
})

describe('a set watch’s report count (4b-4 PR3b, jobs.md "The set watch (schema 5)")', () => {
  // `ai_job_set_reports` as PR3 made it, before `updates`.
  const PR3_REPORTS = `CREATE TABLE ai_job_set_reports (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      occurrence_id TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('proceed', 'decline', 'ask', 'gate_failed')),
      reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 40),
      confidence REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
      unconfirmed TEXT NOT NULL DEFAULT '[]',
      at TEXT NOT NULL,
      PRIMARY KEY (company_id, occurrence_id)
    )`
  const occ = (c: string) => `occ.${c.repeat(32)}`
  const company = (conn: Database.Database) =>
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-a', 'A', 'a', 'u', TS, TS)
  const insert = (conn: Database.Database, id: string, decision: string, updates: number) => conn.prepare(`INSERT INTO ai_job_set_reports
    (company_id, occurrence_id, decision, reason, confidence, unconfirmed, updates, at) VALUES ('co-a', ?, ?, 'requested', NULL, '[]', ?, ?)`).run(id, decision, updates, TS)

  it('a judgement kept before the count reads as 0 after the upgrade', () => {
    const conn = frozen()
    conn.exec(PR3_REPORTS)
    company(conn)
    conn.prepare(`INSERT INTO ai_job_set_reports (company_id, occurrence_id, decision, reason, confidence, unconfirmed, at)
      VALUES ('co-a', ?, 'decline', 'introduction', 0.8, '[]', ?)`).run(occ('a'), TS)
    initDatabase(conn)
    expect(sqliteCompanyData(conn).forCompany('co-a').jobs.setReport(occ('a'))).toMatchObject({ decision: 'decline', updates: 0 })
  })

  it('the database keeps it a count of 0–20, never beside gate_failed', () => {
    const conn = frozen()
    initDatabase(conn)
    company(conn)
    insert(conn, occ('a'), 'decline', 20)
    expect(() => insert(conn, occ('b'), 'decline', 21)).toThrow(/CHECK/)
    expect(() => insert(conn, occ('c'), 'proceed', -1)).toThrow(/CHECK/)
    expect(() => insert(conn, occ('d'), 'gate_failed', 1)).toThrow(/CHECK/)
    insert(conn, occ('e'), 'gate_failed', 0)
  })
})
