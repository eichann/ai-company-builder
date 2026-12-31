/**
 * The scheduled jobs' tables (B PR 3a, db/schema/jobs.ts) on the frozen database from before them
 * (tests/fixtures/app-schema-before-jobs.sql, origin/main d973d9bf). Guards (each mutation-checked):
 * - additive: upgrading changes no object that was there (every table, index and trigger the same
 *   text) and adds every table of the concept registry (tests/helpers/concepts.ts) that was not there,
 *   with their indexes and triggers, and no other; a second run changes nothing; a new database gets
 *   exactly the same;
 * - one occurrence per job and due slot; an occurrence id must have its own shape (never a record id's),
 *   and so must a job id;
 * - a version's definition is never rewritten, and approved / accepted are set once.
 */
import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { tableOwners } from '../helpers/concepts'

const BEFORE = readFileSync(new URL('../fixtures/app-schema-before-jobs.sql', import.meta.url), 'utf8')
const TS = '2026-11-11T00:00:00.000Z'
const JOB = `job.${'1'.repeat(32)}`
/** Indexes later builds add on a table that was there before. */
const LATER_INDEXES = [
  // shared/core/chase.ts: a chased application's row stays its owner's alone, and which application it is stays.
  'records_chased_place_v1',
  'record_state_chase_insert_v1',
  'record_state_chase_owner_v1',
  'record_state_chase_fixed_v1',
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
  // services/mail/sent-numbers.ts: a sent mail by its real number, and by the pointer of its copy.
  'idx_outbound_sends_number',
  'idx_inbox_messages_source',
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
  // The runs of one subject, closed ones too.
  'idx_ai_runs_subject',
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
  // "The work on a site": the one whose end moved the record there (`on_result`).
  record_ledger: ['delivery_seq INTEGER', 'origin TEXT', 'asked_by TEXT', 'site_run_id TEXT'],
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
  inbox_messages: ['from_digest TEXT', 'automatic INTEGER'],
  // services/mail/sent-numbers.ts: the number a sent mail really has.
  outbound_sends: ['sent_number TEXT'],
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

describe('the tables since then are additive', () => {
  it('upgrading keeps every object there was, adds the registered tables that were missing, and a second run changes nothing', () => {
    const conn = frozen()
    const before = objects(conn)
    initDatabase(conn)
    const once = objects(conn)
    initDatabase(conn)
    expect(objects(conn)).toEqual(once)
    for (const o of before) expect(once, o.name).toContainEqual(o)
    const added = once.filter(o => !before.some(b => b.name === o.name) && !LATER_INDEXES.includes(o.name))
    const had = new Set(before.filter(o => o.type === 'table').map(o => o.name))
    // A registered table missing here is not made on an update (or is made only on a new database).
    expect([...new Set(added.map(o => o.tbl_name))].sort()).toEqual([...tableOwners().keys()].filter(t => !had.has(t)).sort())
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
