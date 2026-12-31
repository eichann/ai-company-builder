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
 * A table is written by exactly one file (WRITERS lists the others, each with its
 * reason); whose area that file is in, tests/unit/concepts.test.ts holds. A file that
 * writes is part of the company handle (adapters/sqlite/company-data.ts builds it, or
 * a module it builds uses it), or is listed in WITHOUT_HANDLE. The handle's
 * repositories are found in the code and built only by the handle, in src and in tests.
 * So a new table is named in one place only: tests/helpers/concepts.ts.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import ts from 'typescript'
import { withoutComments, writes } from '../helpers/concepts'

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


const HANDLE_SOURCE = 'adapters/sqlite/company-data.ts'

const AT_START = 'the db/ file is a startup migration: rows from before a table or a column, once'
const OLDER_BUILD = 'no writer: rows an older build wrote are still read'
/**
 * Every table whose writers are not exactly one file: all of them, with the reason. A new table needs no line here.
 * A trigger's own write (inside a CREATE TRIGGER in db/) is not a writer here: it runs with the statement that fires it.
 */
const WRITERS: Record<string, [files: string[], reason: string]> = {
  // Two adapters write it while the server runs.
  records: [['adapters/sqlite/record-contents.ts', 'adapters/sqlite/records.ts'], 'record-contents moves older texts into the content store once'],
  record_state: [['adapters/sqlite/record-contents.ts', 'adapters/sqlite/records.ts'], 'the same move of older texts'],
  record_settings: [['adapters/sqlite/record-contents.ts', 'adapters/sqlite/records.ts'], 'the same move marks the company as moved'],
  record_ledger: [['adapters/sqlite/record-contents.ts', 'adapters/sqlite/record-ledger-write.ts'], 'the same move; a new entry is record-ledger-write alone (tests/unit/record-ledger-delivery.test.ts)'],
  run_waits: [['adapters/sqlite/run-questions.ts', 'adapters/sqlite/run-waits.ts'], 'erasing a question erases what its wait kept so far, in one step'],
  scopes: [['adapters/private-folders.ts', 'adapters/sqlite/permission-store.ts'], 'a private folder is made, given back and removed together with its scope'],
  scope_rules: [['adapters/private-folders.ts', 'adapters/sqlite/permission-store.ts', 'db/schema/permissions.ts'], 'as scopes; and the startup backfill of company_id (MIGRATION below)'],
  // One adapter, and a startup migration.
  ai_cloud_member_runners: [['adapters/sqlite/member-runners.ts', 'db/schema/member-runners.ts'], AT_START],
  ai_cloud_runner_removals: [['adapters/sqlite/member-runners.ts', 'db/schema/member-runners.ts'], AT_START],
  ai_job_event_cursors: [['adapters/sqlite/jobs.ts', 'db/schema/jobs.ts'], AT_START],
  ai_job_occurrences: [['adapters/sqlite/jobs.ts', 'db/schema/jobs.ts'], AT_START],
  broker_services: [['adapters/sqlite/key-broker.ts', 'db/schema/broker.ts'], AT_START],
  browser_skill_draft_recordings: [['adapters/sqlite/browser-skill-drafts.ts', 'db/schema/browser-skill-drafts.ts'], AT_START],
  department_managers: [['adapters/sqlite/permission-store.ts', 'db/schema/permissions.ts'], AT_START],
  meeting_auto_read: [['adapters/sqlite/records.ts', 'db/schema/meetings.ts'], AT_START],
  member_work_switches: [['adapters/sqlite/task-settings.ts', 'db/schema/tasks.ts'], AT_START],
  notifications: [['adapters/sqlite/notifications.ts', 'db/schema/jobs.ts'], AT_START],
  outbound_mails: [['adapters/sqlite/outbound-mail.ts', 'db/schema/outbound-mail.ts'], AT_START],
  second_opinion_settings: [['adapters/sqlite/second-opinion.ts', 'db/schema/agents.ts'], AT_START],
  // Nobody writes it.
  browser_frame_run_drafts: [[], OLDER_BUILD],
  browser_draft_trial_results: [[], OLDER_BUILD],
  company_path_salts: [[], 'unused: still created by db/schema/permissions.ts'],
  ssh_keys: [[], 'unused since R1 (CONTROL_PLANE_TABLES)'],
}

const NAMES_COMPANY = 'one repository over every company: each call is given its company'
/** Files that write tables and are not part of the company handle, with those tables. New storage goes behind the handle; this list only shrinks. */
const WITHOUT_HANDLE: Record<string, [tables: string[], reason: string]> = {
  'adapters/sqlite/agent-browser.ts': [['agent_browser_history', 'agent_browser_overrides', 'agent_browser_settings', 'agent_browser_sign_ins', 'agent_browser_site_parts'], NAMES_COMPANY],
  'adapters/sqlite/agent-events.ts': [['agent_event_settings', 'agent_event_settings_history', 'agent_events'], NAMES_COMPANY],
  'adapters/sqlite/agent-sandbox.ts': [['agent_sandbox_history', 'agent_sandbox_overrides', 'agent_sandbox_settings'], NAMES_COMPANY],
  'adapters/sqlite/agent-stops.ts': [['agent_stop_clients', 'agent_stops'], NAMES_COMPANY],
  'adapters/sqlite/browser-blocked-hosts.ts': [['browser_blocked_hosts'], NAMES_COMPANY],
  'adapters/sqlite/browser-read-sends.ts': [['browser_read_sends'], NAMES_COMPANY],
  'adapters/sqlite/client-activity.ts': [['client_activity'], NAMES_COMPANY],
  'adapters/sqlite/cloud-deliveries.ts': [['ai_cloud_deliveries', 'ai_cloud_limits', 'ai_cloud_quota_waits'], 'a cloud runner is found by its pass alone, before a company is known'],
  'adapters/sqlite/companies.ts': [['companies'], 'the registry of companies itself'],
  'adapters/sqlite/compute-confirmations.ts': [['compute_confirmations'], NAMES_COMPANY],
  'adapters/sqlite/job-run-steps.ts': [['ai_job_run_steps'], NAMES_COMPANY],
  'adapters/sqlite/key-broker.ts': [['broker_history', 'broker_keys', 'broker_services', 'broker_settings', 'broker_tokens', 'broker_usage'], 'a broker token is found by its hash, before a company is known'],
  'adapters/sqlite/member-runners.ts': [['ai_cloud_member_disconnects', 'ai_cloud_member_runners', 'ai_cloud_runner_removals'], 'the removals belong to no company'],
  'adapters/sqlite/memberships.ts': [['memberships'], 'who belongs where, read before a company is chosen'],
  'adapters/sqlite/push-rejections.ts': [['push_rejections'], NAMES_COMPANY],
  'adapters/sqlite/slack.ts': [['slack_accounts', 'slack_apps', 'slack_events_seen', 'slack_history'], 'has a handle of its own (sqliteSlackData)'],
  'adapters/sqlite/works.ts': [['ai_work_conversations', 'ai_work_turns', 'ai_works'], NAMES_COMPANY],
}

/** Repositories bound to one company that something besides the handle source builds: the only files that may, with the reason. */
const BUILT_ELSEWHERE: Record<string, [files: string[], reason: string]> = {
  sqliteContentStore: [['adapters/sqlite/record-contents.ts', 'adapters/sqlite/records.ts'], 'a part of the records repository, given its company'],
  sqliteUniqueKeys: [['adapters/sqlite/records.ts'], 'a part of the records repository, given its company'],
  sqliteSlackRepository: [['adapters/sqlite/slack.ts'], 'its own handle in the same file (sqliteSlackData)'],
}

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

/** Every string literal of a source, as written between its quotes (read by the parser: a `/*` inside a string hides nothing). */
function literals(source: string): string[] {
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) found.push(node.getText().slice(1, -1).replace(/^\s*--.*$/gm, '').replace(/\s+/g, ' ').trim())
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('sql.ts', source, ts.ScriptTarget.Latest, true))
  return found
}

const STATEMENT = /^(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/i
/** A schema change: it reads no company's rows to anyone. Only db/ writes them. */
const DDL = /^(CREATE|ALTER|DROP)\b/

/** Every string literal that is a DML statement, whitespace normalized. */
const statements = (source: string) => literals(source).filter(t => STATEMENT.test(t))

const tablesOf = (sql: string) => [...sql.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+(?!SET\b)([A-Za-z_]+)/gi)].map(m => m[1])
/** The table an INSERT / UPDATE / DELETE writes. */
const writtenTable = (sql: string) => /^(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+"?([A-Za-z_]+)/i.exec(sql)?.[1]

/**
 * Whether an OR beside the condition at `at` lets rows through without it: looked for in the clause the condition is
 * in, and in the clause of every parenthesis around it.
 */
function orAround(sql: string, at: number): boolean {
  const text = sql.replace(/'(?:[^']|'')*'/g, q => ' '.repeat(q.length)).replace(/\b(INSERT|UPDATE) OR\b/gi, m => ' '.repeat(m.length))
  const depth: number[] = []
  let d = 0
  for (const ch of text) {
    if (ch === ')') d--
    depth.push(d)
    if (ch === '(') d++
  }
  for (let level = depth[at]; level >= 0; level--) {
    let from = at
    while (from > 0 && depth[from - 1] >= level) from--
    let to = at
    while (to < text.length - 1 && depth[to + 1] >= level) to++
    const own = [...text.slice(from, to + 1)].map((ch, i) => depth[from + i] === level ? ch : '_').join('')
    let start = 0
    let end = own.length
    for (const m of own.matchAll(/\b(SELECT|FROM|WHERE|ON|SET|GROUP BY|ORDER BY|HAVING|LIMIT|UNION|RETURNING)\b/gi)) {
      if (m.index <= at - from) start = m.index
      else { end = m.index; break }
    }
    if (/\bOR\b/i.test(own.slice(start, end))) return true
  }
  return false
}

/** Some match of `condition` that no OR goes around. */
const holds = (sql: string, condition: RegExp) => [...sql.matchAll(condition)].some(m => !orAround(sql, m.index))

/**
 * A bound company: `company_id = ?` or `company_id IN (…)`, also inside a
 * subquery (`scope_id = (SELECT id FROM scopes WHERE id = ? AND company_id = ?)`),
 * with no OR going around it (`company_id = ? OR id = ?` binds nothing).
 * A join condition such as `i.company_id = c.id` binds nothing and does not count.
 * An INSERT names company_id (as a column, or in the SELECT it inserts from).
 */
function hasCompanyCondition(sql: string): boolean {
  const bound = /\bcompany_id\s*=\s*\?|\bcompany_id\s+IN\s*\(/gi
  if (/^(INSERT|REPLACE)\b/i.test(sql)) return /\bcompany_id\b/.test(sql) && (![...sql.matchAll(bound)].length || holds(sql, bound))
  return holds(sql, bound)
}

/**
 * A piece of SQL that starts with no verb of its own (its head is a variable, or it is added to another string) may
 * also take the company from the row around it (`p.company_id = l.company_id`). A piece that opens with `(` or
 * `CASE` is one value or test its statement puts in its place: an OR inside it widens nothing outside.
 */
function pieceHasCompany(sql: string): boolean {
  const named = /\bcompany_id\s*=\s*(?:\?|(?:(?:\w+|\$\{\w+\})\.)?company_id\b)|\bcompany_id\s+IN\s*\(|\w+\.company_id\s*=\s*NEW\.company_id/gi
  return /^(\(|CASE\b)/.test(sql) ? [...sql.matchAll(named)].length > 0 : holds(sql, named)
}

/** The pieces of `source` that read or write a company's table and name no company. */
function loosePieces(source: string, file: string, ofCompany: ReadonlySet<string>): string[] {
  return literals(source).filter(t => !STATEMENT.test(t) && !(file.startsWith('db/') && DDL.test(t))
    && [...t.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([A-Za-z_]+)/g)].some(m => ofCompany.has(m[1])) && !pieceHasCompany(t))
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
const allPieces = tsFiles(SRC).flatMap(file => loosePieces(readFileSync(file, 'utf8'), relative(SRC, file), companyTables).map(sql => `${relative(SRC, file)}: ${sql}`))

/** Table → the files that write it: a statement anywhere in the running code (concepts.ts), and one a literal starts with (db/ too). */
function writers(): Map<string, string[]> {
  const found = [...writes(new Set(tables.keys())), ...allStatements.flatMap(({ file, sql }) => sql.flatMap(s => {
    const table = writtenTable(s)
    return table && tables.has(table) ? [{ file, table }] : []
  }))]
  return new Map([...tables.keys()].map(t => [t, [...new Set(found.filter(w => w.table === t).map(w => w.file))].sort()]))
}

/** The adapters the handle source imports, and what those import. */
function handleModules(): Set<string> {
  const reached = new Set<string>()
  const visit = (file: string) => {
    if (reached.has(file)) return
    reached.add(file)
    for (const m of readFileSync(join(SRC, file), 'utf8').matchAll(/^import (?!type\b)[^'"]*?from ['"](\.[^'"]+)['"]/gm)) {
      const to = `${relative(SRC, resolve(SRC, file, '..', m[1]))}.ts`
      if (to.startsWith('adapters/')) visit(to)
    }
  }
  visit(HANDLE_SOURCE)
  return reached
}

/** Repositories bound to one company: each `sqlite…` / `git…` an adapter exports with (connection, company id), and each the handle builds. */
function handleFactories(): string[] {
  const exported = tsFiles(join(SRC, 'adapters')).flatMap(f =>
    [...readFileSync(f, 'utf8').matchAll(/export (?:function|const) ((?:sqlite|git)\w+)(?: = )?\(\s*\w+: (?:Database\.Database|Conn),\s*\w+: string/g)].map(m => m[1]))
  const built = [...readFileSync(join(SRC, HANDLE_SOURCE), 'utf8').matchAll(/\b((?:sqlite|git)\w+)\(conn, companyId/g)].map(m => m[1])
  return [...new Set([...exported, ...built])].sort()
}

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
    const found = allStatements.filter(f => f.sql.some(s => /\b(?:FROM|JOIN|INTO|UPDATE)\s+\$\{/i.test(s) || /^[A-Z]+ (?:.* )?(?:FROM|JOIN|INTO|UPDATE)$/.test(s))).map(f => f.file).sort()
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

  it('a piece of SQL that starts with no verb names its company too', () => {
    // Write the statement as one string that starts with its verb, or give the piece its company condition.
    expect(allPieces).toEqual([])
  })

  it('the reading catches a variable head, an added piece and an OR around the company (self-test)', () => {
    const ofCompany = new Set(['record_state'])
    for (const code of [
      'db.prepare(`${COLUMNS} FROM record_state WHERE record_id = ?`)',
      "db.prepare('SELECT state ' + 'FROM record_state WHERE record_id = ?')",
      "// /api/*\nconst where = 'JOIN record_state s ON s.record_id = r.id'",
    ]) expect(loosePieces(code, 'adapters/x.ts', ofCompany), code).toHaveLength(1)
    for (const sql of [
      'SELECT state FROM record_state WHERE company_id = ? OR record_id = ?',
      'SELECT state FROM record_state WHERE company_id = ? AND record_id = ? OR 1',
      'SELECT state FROM record_state WHERE (company_id = ? AND record_id = ?) OR record_id = ?',
      'SELECT state FROM record_state WHERE record_id = ? OR id IN (SELECT record_id FROM record_state WHERE company_id = ?)',
    ]) expect(hasCompanyCondition(sql), sql).toBe(false)
    for (const sql of [
      'SELECT state FROM record_state WHERE company_id = ? AND (record_id = ? OR state = ?)',
      'UPDATE record_state SET state = ? WHERE company_id = ? AND (? IS NULL OR record_id = ?)',
    ]) expect(hasCompanyCondition(sql), sql).toBe(true)
  })

  it('a table is written by one file; the others are listed with all their writers and the reason', () => {
    const now = [...writers()].filter(([t, files]) => files.length !== 1 || t in WRITERS)
    // A second writer: write through the first one's port. A table nobody writes: is its adapter missing?
    expect(Object.fromEntries(now)).toEqual(Object.fromEntries(Object.entries(WRITERS).map(([t, [files]]) => [t, files])))
  })

  it('a file that writes a table is part of the company handle, or is listed with its reason', () => {
    const handle = handleModules()
    const outside: Record<string, string[]> = {}
    for (const [table, files] of writers()) {
      for (const f of files) if (!f.startsWith('db/') && !handle.has(f)) (outside[f] ??= []).push(table)
    }
    // A new file or table here: build its repository in the handle source (forCompany).
    expect(Object.fromEntries(Object.entries(outside).map(([f, ts]) => [f, ts.sort()])))
      .toEqual(Object.fromEntries(Object.entries(WITHOUT_HANDLE).map(([f, [ts]]) => [f, [...ts].sort()])))
  })

  it('repositories bound to one company are built only by the handle source, or where listed', () => {
    const factories = handleFactories()
    expect(factories.length).toBeGreaterThan(40)
    const found: Record<string, string[]> = {}
    for (const file of [...tsFiles(SRC), ...tsFiles(resolve(__dirname, '..'))]) {
      const rel = relative(SRC, file)
      if (rel === HANDLE_SOURCE || file === __filename) continue
      const source = withoutComments(readFileSync(file, 'utf8'))
      for (const factory of factories) {
        const uses = [...source.matchAll(new RegExp(`(?<!export (?:function|const) )\\b${factory}\\b`, 'g'))].length
        if (uses > 0) (found[factory] ??= []).push(rel)
      }
    }
    // A new use here: open a handle (forCompany) instead.
    expect(found).toEqual(Object.fromEntries(Object.entries(BUILT_ELSEWHERE).map(([f, [files]]) => [f, files])))
  })
})
