import type Database from 'better-sqlite3'
import { approvalMoveSql } from '../../../shared/core/approval-machine'

/** One value of a row's fields, null where they cannot be read. */
const field = (column: string, name: string) => `CASE WHEN json_valid(${column}) THEN json_extract(${column}, '$.${name}') END`
const chased = (column: string) => `${field(column, 'chase_number')} IS NOT NULL`
/** The row of this state is a task more than its owner reads (nobody's, or a list: '@members'). */
const sharedTask = `EXISTS (SELECT 1 FROM records r WHERE r.company_id = NEW.company_id AND r.id = NEW.record_id AND r.type = 'task'
  AND (r.personal_owner IS NULL OR r.personal_owner = '@members'))`

/**
 * The company map: types, records, links, server values, the ledger, AI tokens, the index (records.md).
 * Part of the one schema run by db/index.ts initDatabase (tables before every migration).
 */
export const recordSchema = `
    -- The company map of the light ontology (stage 4-2, .claude/rules/records.md).
    -- Every table is behind the company handle (ports/company-data.ts records).
    -- The feature is off per company until an owner/admin turns it on.
    CREATE TABLE IF NOT EXISTS record_settings (
      company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );

    -- Type definitions in force, every version kept (records remember the
    -- version they were made under). source: file (.acb/types/<name>.md), core,
    -- or plugin (a connector plugin's package, plugins.md).
    CREATE TABLE IF NOT EXISTS record_types (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      version INTEGER NOT NULL,
      definition TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('file', 'core', 'plugin')),
      commit_sha TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, name, version)
    );

    -- The record index: rebuildable from the files (path NULL = a record that
    -- lives on the server only; folder = the place its readers are taken from).
    -- scope_id: the private folder holding the file (NULL = company repository).
    CREATE TABLE IF NOT EXISTS records (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      type TEXT NOT NULL,
      type_version INTEGER,
      scope_id TEXT,
      path TEXT,
      folder TEXT,
      title TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      removed_at TEXT,
      PRIMARY KEY (company_id, id)
    );

    -- Links written in record files (rebuildable). target_id for a record,
    -- target_path for a file of the company folder.
    CREATE TABLE IF NOT EXISTS record_links (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      source_id TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL,
      target_id TEXT,
      target_path TEXT,
      PRIMARY KEY (company_id, source_id, name, position)
    );

    -- Server-sourced values (state, assignee, due…): NOT rebuildable from files
    -- (backups). Written only by the state engine; version +1 per change.
    CREATE TABLE IF NOT EXISTS record_state (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      state TEXT,
      fields TEXT NOT NULL DEFAULT '{}',
      version INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, record_id)
    );
    -- A type's \`unique\` keys (shared/core/type-create.ts): a row per record and key it has values for. Written only
    -- with record_state, in its transaction (adapters/sqlite/record-unique-keys.ts), which refuses a second live record
    -- taking one; made again from the values at start, so a server that does not know the table (an older one) leaves
    -- it stale and the next start makes it whole again.
    CREATE TABLE IF NOT EXISTS record_unique_keys (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      key_name TEXT NOT NULL,
      key_value TEXT NOT NULL,
      record_id TEXT NOT NULL,
      PRIMARY KEY (company_id, type, key_name, key_value, record_id)
    );
    CREATE INDEX IF NOT EXISTS idx_record_unique_keys_record ON record_unique_keys(company_id, record_id);
    -- An approval request moves between its six states only as its machine allows (shared/core/approval-machine.ts
    -- approvalNext, which the service asks before every write): a decided request is never approved again in the database
    -- either. A state outside the six (a company's own type file may add one) is not judged here, and a new row is not
    -- checked (a restore writes record_state before records; the service creates in the type's initial state).
    CREATE TRIGGER IF NOT EXISTS record_state_approval_v1_update BEFORE UPDATE OF state ON record_state
      WHEN (SELECT type FROM records WHERE company_id = NEW.company_id AND id = NEW.record_id) = 'approval'
        AND NOT (${approvalMoveSql('OLD.state', 'NEW.state')})
      BEGIN SELECT RAISE(ABORT, 'record_state: an approval request does not move so'); END;

    -- An application whose approval is watched (task \`chase_*\`, shared/core/chase.ts) is its owner's alone for good: its
    -- place is never changed, it is written only on an owner-only row, and which application it is is written once. A row
    -- restored or newly inserted before its index row is not judged.
    CREATE TRIGGER IF NOT EXISTS records_chased_place_v1 BEFORE UPDATE OF scope_id, path, folder, personal_owner ON records
      WHEN OLD.type = 'task'
        AND (NEW.scope_id IS NOT OLD.scope_id OR NEW.path IS NOT OLD.path OR NEW.folder IS NOT OLD.folder OR NEW.personal_owner IS NOT OLD.personal_owner)
        AND EXISTS (SELECT 1 FROM record_state s WHERE s.company_id = OLD.company_id AND s.record_id = OLD.id AND ${chased('s.fields')})
      BEGIN SELECT RAISE(ABORT, 'records: a chased application stays its owner''s alone'); END;
    CREATE TRIGGER IF NOT EXISTS record_state_chase_insert_v1 BEFORE INSERT ON record_state
      WHEN ${chased('NEW.fields')} AND ${sharedTask}
      BEGIN SELECT RAISE(ABORT, 'record_state: only an owner-only task keeps a chased application'); END;
    CREATE TRIGGER IF NOT EXISTS record_state_chase_owner_v1 BEFORE UPDATE OF fields ON record_state
      WHEN ${chased('NEW.fields')} AND ${sharedTask}
      BEGIN SELECT RAISE(ABORT, 'record_state: only an owner-only task keeps a chased application'); END;
    CREATE TRIGGER IF NOT EXISTS record_state_chase_fixed_v1 BEFORE UPDATE OF fields ON record_state
      WHEN ${chased('OLD.fields')} AND (SELECT type FROM records WHERE company_id = NEW.company_id AND id = NEW.record_id) = 'task'
        AND (${['chase_number', 'chase_page', 'chase_reading', 'chase_same'].map(f => `${field('NEW.fields', f)} IS NOT ${field('OLD.fields', f)}`).join(' OR ')})
      BEGIN SELECT RAISE(ABORT, 'record_state: which application is chased is written once'); END;

    -- The ledger of the state engine (4-3): one row per change, never updated
    -- or deleted; an undo is a new row (reverses_version). version = the
    -- record's version after this change (1, 2, …), so "record X at version N"
    -- is the fold of rows 1..N. changes: [{ field, before, after }] for the
    -- state and every server field changed. actor_kind: human / ai / external.
    CREATE TABLE IF NOT EXISTS record_ledger (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      action TEXT NOT NULL,
      from_state TEXT,
      to_state TEXT,
      actor_id TEXT NOT NULL,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'ai', 'external')),
      actor_source TEXT,
      at TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      changes TEXT NOT NULL DEFAULT '[]',
      attachments TEXT NOT NULL DEFAULT '[]',
      decision TEXT,
      is_decision INTEGER NOT NULL DEFAULT 0,
      type_version INTEGER,
      reverses_version INTEGER,
      PRIMARY KEY (company_id, record_id, version)
    );

    -- 「番の人が最初に開いた」 (records.md "Whose turn it was", owner decision
    -- 2026-11-01): one row per record and turn — turn_version = the ledger version
    -- that began the turn (shared/core/record-turns.ts) — written the first time
    -- the turn-holder (or the delegate covering them) opens the record in the app.
    -- A single timestamp, never a view log; insert-or-ignore, never updated.
    -- holder_id: whose turn it was; opened_by: who opened it (the delegate when
    -- they covered). Not in any API answer.
    CREATE TABLE IF NOT EXISTS record_turn_opens (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      turn_version INTEGER NOT NULL,
      holder_id TEXT NOT NULL,
      opened_by TEXT NOT NULL,
      opened_at TEXT NOT NULL,
      PRIMARY KEY (company_id, record_id, turn_version)
    );

    -- The AI's credential for the company map (records.md "Who is acting"): issued
    -- per chat turn by the member's app, sent by the AI's record tools instead of
    -- the member's session (which the AI process never gets). Only the sha256 of
    -- the value is stored. The server records actions made with one as actor_kind
    -- 'ai'. scope: read (look up only) or act (also run actions).
    CREATE TABLE IF NOT EXISTS record_ai_tokens (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL CHECK (scope IN ('read', 'act')),
      agent TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT
    );

    -- What the server handed the member's AI in a consultation, by number only (routes/ai-handed.ts): never a title or a
    -- text. The first time of each. Counted by the operator (cli/handed-counts.ts); forgotten after 90 days.
    CREATE TABLE IF NOT EXISTS ai_handed (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('record', 'file', 'unnamed')),
      ref TEXT NOT NULL,
      how TEXT NOT NULL CHECK (how IN ('opened', 'listed')),
      first_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, conversation_id, kind, ref, how)
    );
    CREATE INDEX IF NOT EXISTS idx_ai_handed_first_at ON ai_handed(company_id, first_at);

    -- The last commit indexed per repository (repo: 'company' or a private
    -- folder's scope id), so a push is indexed from its diff.
    CREATE TABLE IF NOT EXISTS record_index_heads (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      repo TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      indexed_at TEXT NOT NULL,
      PRIMARY KEY (company_id, repo)
    );

    -- What the index could not take (duplicate ids, invalid definitions,
    -- blocked links…), for owners/admins; replaced each time the file is read.
    CREATE TABLE IF NOT EXISTS record_index_problems (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      repo TEXT NOT NULL,
      path TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      found_at TEXT NOT NULL,
      PRIMARY KEY (company_id, repo, path, kind)
    );

    CREATE INDEX IF NOT EXISTS idx_records_company_type ON records(company_id, type);
    CREATE INDEX IF NOT EXISTS idx_records_company_path ON records(company_id, path);
    CREATE INDEX IF NOT EXISTS idx_record_links_target ON record_links(company_id, target_id);
    CREATE INDEX IF NOT EXISTS idx_record_links_path ON record_links(company_id, target_path);
    CREATE INDEX IF NOT EXISTS idx_record_ledger_company_at ON record_ledger(company_id, at);
    CREATE INDEX IF NOT EXISTS idx_record_ai_tokens_member ON record_ai_tokens(company_id, user_id, expires_at);
`

/**
 * The AI at the member's request (records.md "The AI at the member's request", owner decision 2026-11-26),
 * additive and nullable, so an older build keeps inserting without them:
 * record_ai_tokens.member_turn — 1 when the member's app asked for the token for a turn the member started
 * with their own message (never with a run); asked_closes — how many actions the AI ran at the member's
 * request with it (the per-turn cap, counted in the action's own transaction);
 * record_ledger.asked_by — the member who asked their AI for that entry (informational: the server decided
 * when it was written);
 * record_ledger.site_run_id — the work on a site whose end moved the record (`on_result`): a person's entry nobody pressed.
 */
export function migrateAiAskedColumns(conn: Database.Database): void {
  const cols = (table: string) => new Set((conn.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name))
  const tokens = cols('record_ai_tokens')
  if (!tokens.has('member_turn')) conn.exec('ALTER TABLE record_ai_tokens ADD COLUMN member_turn INTEGER')
  if (!tokens.has('asked_closes')) conn.exec('ALTER TABLE record_ai_tokens ADD COLUMN asked_closes INTEGER NOT NULL DEFAULT 0')
  if (!cols('record_ledger').has('asked_by')) conn.exec('ALTER TABLE record_ledger ADD COLUMN asked_by TEXT')
  if (!cols('record_ledger').has('site_run_id')) conn.exec('ALTER TABLE record_ledger ADD COLUMN site_run_id TEXT')
}

/**
 * Where a ledger entry came from (records.md "Provenance"), added after the
 * ledger shipped: nullable, so an older build keeps inserting without them.
 * proposed_by: 'ai' when a person confirmed what their AI suggested;
 * conversation_id: the consultation it came from. Informational only.
 */
export function migrateRecordLedgerProvenance(conn: Database.Database): void {
  const cols = new Set((conn.prepare(`PRAGMA table_info(record_ledger)`).all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('proposed_by')) conn.exec(`ALTER TABLE record_ledger ADD COLUMN proposed_by TEXT`)
  if (!cols.has('conversation_id')) conn.exec(`ALTER TABLE record_ledger ADD COLUMN conversation_id TEXT`)
  // 「外の受領書」 of a connector plugin's entry (JSON of shared/core ExternalReceipt), null otherwise.
  if (!cols.has('receipt')) conn.exec(`ALTER TABLE record_ledger ADD COLUMN receipt TEXT`)
  // A delegate acting for an absent member (records.md "Absence and the delegate"): that member's id.
  if (!cols.has('on_behalf_of')) conn.exec(`ALTER TABLE record_ledger ADD COLUMN on_behalf_of TEXT`)
  // The company's minutes folder (milestone 4, minutes.md): additive, null = not chosen.
  const settings = new Set((conn.prepare(`PRAGMA table_info(record_settings)`).all() as Array<{ name: string }>).map(c => c.name))
  if (!settings.has('minutes_folder')) conn.exec(`ALTER TABLE record_settings ADD COLUMN minutes_folder TEXT`)
  // The content store (records.md): 1 once the company's older rows were moved into it.
  if (!settings.has('content_store')) conn.exec(`ALTER TABLE record_settings ADD COLUMN content_store INTEGER`)
  // Which meetings the intake reads (minutes.md "Which meetings"): null = the default, 'external'.
  if (!settings.has('meeting_intake')) conn.exec(`ALTER TABLE record_settings ADD COLUMN meeting_intake TEXT`)
  // How long 「どのまとまりの会議ですか？」 stays in あなたの番 (minutes.md): null = the default.
  if (!settings.has('meeting_bundle_days')) conn.exec(`ALTER TABLE record_settings ADD COLUMN meeting_bundle_days INTEGER`)
}

/**
 * The ledger's delivery order (records.md "Delivery order", stage 4-0 of event-triggered jobs): a per-company
 * number on every row written from now on (`delivery_seq`, taken from `record_ledger_seq` in the row's own
 * transaction by adapters/sqlite/record-ledger-write.ts) and the row's origin mark (`origin`: migration /
 * system / restore, null = an ordinary change). Additive and nullable: an older build keeps inserting rows
 * without them (NULL: never an event) and every existing row stays NULL. The number is an ordinary column,
 * not the rowid, so a company archive restores it unchanged.
 */
export function migrateRecordLedgerDelivery(conn: Database.Database): void {
  const cols = new Set((conn.prepare(`PRAGMA table_info(record_ledger)`).all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('delivery_seq')) conn.exec(`ALTER TABLE record_ledger ADD COLUMN delivery_seq INTEGER`)
  if (!cols.has('origin')) conn.exec(`ALTER TABLE record_ledger ADD COLUMN origin TEXT`)
  conn.exec(`
    CREATE TABLE IF NOT EXISTS record_ledger_seq (
      company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      next_seq INTEGER NOT NULL CHECK (next_seq >= 1)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_record_ledger_delivery ON record_ledger(company_id, delivery_seq) WHERE delivery_seq IS NOT NULL;
  `)
}

/**
 * Owner-only records (records.md "Owner-only records", owner decision 2026-11-01): the one
 * member who may see a record, nobody else (owners and admins included). Additive and
 * nullable: every existing row stays null, so what each member sees today does not change.
 */
export function migrateRecordPersonalOwner(conn: Database.Database): void {
  const cols = new Set((conn.prepare(`PRAGMA table_info(records)`).all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('personal_owner')) conn.exec(`ALTER TABLE records ADD COLUMN personal_owner TEXT`)
}

/**
 * Members-only records (records.md "Members-only records", owner decision 2026-11-04): who may
 * read a record marked `@members` in `records.personal_owner` (adapters/sqlite/records.ts). Additive: a new table and index, nothing else
 * changes. Idempotent.
 */
export function migrateRecordViewers(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS record_viewers (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      added_at TEXT NOT NULL,
      added_by TEXT NOT NULL,
      PRIMARY KEY (company_id, record_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_record_viewers_user ON record_viewers(company_id, user_id);
  `)
}

/**
 * Groups and departments on a members-only list (records.md "Members-only records", owner direction
 * 2026-11-08: a record's exception is written in the same subjects as a place's rules). People stay
 * in `record_viewers`, untouched; this table adds the lists' groups (見える人のまとまり) and
 * departments (所属), whose members are read with the list, never stored. Additive: an older server
 * build ignores the table, so it reads such a record by its people alone (narrower, never wider).
 * A row's subject is of its own company (triggers); deleting the group or the department takes it
 * off every list (also narrower). Idempotent.
 */
export function migrateRecordViewerSets(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS record_viewer_sets (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      subject_type TEXT NOT NULL CHECK (subject_type IN ('group', 'department')),
      subject_id TEXT NOT NULL,
      added_at TEXT NOT NULL,
      added_by TEXT NOT NULL,
      PRIMARY KEY (company_id, record_id, subject_type, subject_id)
    );
    CREATE INDEX IF NOT EXISTS idx_record_viewer_sets_subject ON record_viewer_sets(company_id, subject_type, subject_id);

    CREATE TRIGGER IF NOT EXISTS record_viewer_sets_company_insert BEFORE INSERT ON record_viewer_sets
    WHEN NOT EXISTS (SELECT 1 FROM member_groups WHERE NEW.subject_type = 'group' AND id = NEW.subject_id AND company_id = NEW.company_id)
      AND NOT EXISTS (SELECT 1 FROM departments WHERE NEW.subject_type = 'department' AND id = NEW.subject_id AND company_id = NEW.company_id)
    BEGIN SELECT RAISE(ABORT, 'record_viewer_sets: the group or department must be of the same company'); END;

    CREATE TRIGGER IF NOT EXISTS record_viewer_sets_no_update BEFORE UPDATE ON record_viewer_sets
    BEGIN SELECT RAISE(ABORT, 'record_viewer_sets rows are added or removed, never changed'); END;

    CREATE TRIGGER IF NOT EXISTS record_viewer_sets_group_gone AFTER DELETE ON member_groups
    BEGIN DELETE FROM record_viewer_sets WHERE company_id = OLD.company_id AND subject_type = 'group' AND subject_id = OLD.id; END;

    CREATE TRIGGER IF NOT EXISTS record_viewer_sets_department_gone AFTER DELETE ON departments
    BEGIN DELETE FROM record_viewer_sets WHERE company_id = OLD.company_id AND subject_type = 'department' AND subject_id = OLD.id; END;
  `)
}

/**
 * The audience of a record (範囲, records.md "Audiences", owner decision 2026-12-11): a named set of
 * people a record points at (`records.audience_id`), one more condition ANDed onto whoever its place
 * lets read it. Only the id is on the record, so changing who is in an audience changes every record
 * in it at once. Additive and nullable: every existing row stays null = read exactly as before.
 *
 * Fails closed: a subject row disappears with its group or department, and a record whose audience has
 * no row left (or does not exist) is read by owners and admins alone. **An older server build ignores the
 * column, so it would read such a record by its place alone (wider)**: once a company has chosen an
 * audience, a build from before this migration is not deployed again. Idempotent.
 */
export function migrateRecordAudiences(conn: Database.Database): void {
  const cols = new Set((conn.prepare(`PRAGMA table_info(records)`).all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('audience_id')) conn.exec(`ALTER TABLE records ADD COLUMN audience_id TEXT`)
  conn.exec(`
    CREATE TABLE IF NOT EXISTS record_audiences (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      PRIMARY KEY (company_id, id)
    );
    -- subject_id is '' for 'everyone', which is the whole company's members.
    CREATE TABLE IF NOT EXISTS record_audience_subjects (
      company_id TEXT NOT NULL,
      audience_id TEXT NOT NULL,
      subject_type TEXT NOT NULL CHECK (subject_type IN ('everyone', 'department', 'group', 'user')),
      subject_id TEXT NOT NULL,
      added_at TEXT NOT NULL,
      added_by TEXT NOT NULL,
      PRIMARY KEY (company_id, audience_id, subject_type, subject_id),
      FOREIGN KEY (company_id, audience_id) REFERENCES record_audiences(company_id, id) ON DELETE CASCADE,
      CHECK ((subject_type = 'everyone') = (subject_id = ''))
    );
    CREATE INDEX IF NOT EXISTS idx_record_audience_subjects_subject ON record_audience_subjects(company_id, subject_type, subject_id);
    CREATE INDEX IF NOT EXISTS idx_records_audience ON records(company_id, audience_id) WHERE audience_id IS NOT NULL;

    CREATE TRIGGER IF NOT EXISTS record_audience_subjects_company_insert BEFORE INSERT ON record_audience_subjects
    WHEN (NEW.subject_type = 'group' AND NOT EXISTS (SELECT 1 FROM member_groups WHERE id = NEW.subject_id AND company_id = NEW.company_id))
      OR (NEW.subject_type = 'department' AND NOT EXISTS (SELECT 1 FROM departments WHERE id = NEW.subject_id AND company_id = NEW.company_id))
      OR (NEW.subject_type = 'user' AND NOT EXISTS (SELECT 1 FROM memberships WHERE user_id = NEW.subject_id AND company_id = NEW.company_id))
    BEGIN SELECT RAISE(ABORT, 'record_audience_subjects: the subject must be of the same company'); END;

    CREATE TRIGGER IF NOT EXISTS record_audience_subjects_no_update BEFORE UPDATE ON record_audience_subjects
    BEGIN SELECT RAISE(ABORT, 'record_audience_subjects rows are added or removed, never changed'); END;

    CREATE TRIGGER IF NOT EXISTS record_audience_subjects_group_gone AFTER DELETE ON member_groups
    BEGIN DELETE FROM record_audience_subjects WHERE company_id = OLD.company_id AND subject_type = 'group' AND subject_id = OLD.id; END;

    CREATE TRIGGER IF NOT EXISTS record_audience_subjects_department_gone AFTER DELETE ON departments
    BEGIN DELETE FROM record_audience_subjects WHERE company_id = OLD.company_id AND subject_type = 'department' AND subject_id = OLD.id; END;

    -- A member who leaves is in no audience any more (re-joining starts from nothing).
    CREATE TRIGGER IF NOT EXISTS record_audience_subjects_member_gone AFTER DELETE ON memberships
    BEGIN DELETE FROM record_audience_subjects WHERE company_id = OLD.company_id AND subject_type = 'user' AND subject_id = OLD.user_id; END;

    CREATE TRIGGER IF NOT EXISTS records_audience_insert BEFORE INSERT ON records
    WHEN NEW.audience_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM record_audiences WHERE company_id = NEW.company_id AND id = NEW.audience_id)
    BEGIN SELECT RAISE(ABORT, 'records: the audience must be of the same company'); END;

    CREATE TRIGGER IF NOT EXISTS records_audience_update BEFORE UPDATE OF audience_id ON records
    WHEN NEW.audience_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM record_audiences WHERE company_id = NEW.company_id AND id = NEW.audience_id)
    BEGIN SELECT RAISE(ABORT, 'records: the audience must be of the same company'); END;
  `)
}

/**
 * A type's own audience (records.md "Audiences", owner decision 2026-12-23 案B): `record_types.audience` is the
 * definition's `audience` (who-subjects.ts) copied at insert, so the read gate's query reads a few bytes instead of the
 * whole definition per record; `plugin_id` is the business plugin that stored the version, whose role holders a `role`
 * subject names (NULL: no plugin, so a role names nobody). Additive and nullable; no stored version has an audience
 * before this build (the parser refused the key), so nothing is copied. **An older server build ignores the column and reads such records by their other rules (wider)**,
 * as with audiences: once a plugin declaring one is on, a build from before this migration is not deployed again (an
 * older build refuses to install such a plugin: its type parser does not know the key). Idempotent.
 */
export function migrateRecordTypeAudience(conn: Database.Database): void {
  const cols = new Set((conn.prepare(`PRAGMA table_info(record_types)`).all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('plugin_id')) conn.exec(`ALTER TABLE record_types ADD COLUMN plugin_id TEXT`)
  if (!cols.has('audience')) conn.exec(`ALTER TABLE record_types ADD COLUMN audience TEXT`)
}

/**
 * Who made a file link (records.md "Links into .personal/", owner decision 2026-11-03): a link into
 * a `.personal/` folder is shown to that member alone. Additive and nullable: older rows stay unknown.
 */
export function migrateRecordLinkCreator(conn: Database.Database): void {
  const cols = new Set((conn.prepare(`PRAGMA table_info(record_links)`).all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('created_by')) conn.exec(`ALTER TABLE record_links ADD COLUMN created_by TEXT`)
  // A Drive link's revision, name as picked, fingerprint and time (records.md "Drive and PC file links", 2026-11-08): JSON, null for every other link. Additive and nullable.
  if (!cols.has('target_meta')) conn.exec(`ALTER TABLE record_links ADD COLUMN target_meta TEXT`)
}

/**
 * record_types.source may be 'plugin' (milestone 3: a connector plugin's
 * types). SQLite cannot change a CHECK, so a table created before is rebuilt
 * once with the same rows (inside one transaction). Idempotent.
 */
export function migrateRecordTypeSources(conn: Database.Database): void {
  const row = conn.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'record_types'`).get() as { sql: string } | undefined
  if (!row || row.sql.includes("'plugin'")) return
  conn.transaction(() => {
    conn.pragma('defer_foreign_keys = ON')
    conn.exec(`
      CREATE TABLE record_types_rebuilt (
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        version INTEGER NOT NULL,
        definition TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('file', 'core', 'plugin')),
        commit_sha TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (company_id, name, version)
      );
      INSERT INTO record_types_rebuilt (company_id, name, version, definition, source, commit_sha, created_at)
        SELECT company_id, name, version, definition, source, commit_sha, created_at FROM record_types;
      DROP TABLE record_types;
      ALTER TABLE record_types_rebuilt RENAME TO record_types;
    `)
  })()
}
