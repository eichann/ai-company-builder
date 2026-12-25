import type Database from 'better-sqlite3'

/**
 * Copies of records into ACB's own tab of a company spreadsheet (design 「係数表のセルを書く op」 12/22 §9;
 * services/sheet-copies.ts). Part of the one schema run by db/index.ts initDatabase.
 */
export const sheetCopySchema = `
    -- Where a business plugin's declared sheet is copied, per company: one row per admin approval, never
    -- rewritten (a new approval is a new row; ending one sets ended_* once — trigger below). At most one in
    -- force per company, plugin and sheet. tab_id is the tab's own id inside the spreadsheet (stable across a
    -- rename); shape is the declaration it was approved for (type, fields, labels: a different one lapses it);
    -- audience is who could open the file when the admin approved (a summary, never cell contents).
    CREATE TABLE IF NOT EXISTS sheet_destinations (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      sheet TEXT NOT NULL,
      spreadsheet_id TEXT NOT NULL,
      tab_id INTEGER NOT NULL,
      shape TEXT NOT NULL,
      audience TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      ended_at TEXT,
      ended_by TEXT,
      end_reason TEXT,
      CHECK ((ended_at IS NULL) = (end_reason IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sheet_destinations_live ON sheet_destinations(company_id, plugin_id, sheet) WHERE ended_at IS NULL;
    -- One live destination per tab of a file, whichever sheet: two declarations never write one tab.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sheet_destinations_tab ON sheet_destinations(spreadsheet_id, tab_id) WHERE ended_at IS NULL;

    -- Each copy of one record into one destination (控え). pending = wanted, not sent yet (a later change only
    -- keeps it pending: the values are read when it is sent); sending = written before the call leaves;
    -- unknown = the answer was lost (never re-sent until a person checks); refused = stopped before anything
    -- left (reason is a code, never a value); checked = an unknown copy a person looked at and settled.
    -- written holds the cells sent, or found there already (unchanged) — only here, never in a log (a screen showing it asks the record's read check).
    -- At most one open copy (pending, sending, unknown) per destination and record.
    CREATE TABLE IF NOT EXISTS sheet_copies (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      destination_id TEXT NOT NULL REFERENCES sheet_destinations(id) ON DELETE CASCADE,
      record_id TEXT NOT NULL,
      record_version INTEGER,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'applied', 'unchanged', 'failed', 'unknown', 'refused', 'checked')),
      reason TEXT,
      cause TEXT NOT NULL,
      actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'ai')),
      actor_id TEXT NOT NULL,
      run_id TEXT,
      row_number INTEGER,
      written TEXT,
      created_at TEXT NOT NULL,
      settled_at TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sheet_copies_open ON sheet_copies(company_id, destination_id, record_id) WHERE state IN ('pending', 'sending', 'unknown');
    CREATE INDEX IF NOT EXISTS idx_sheet_copies_record ON sheet_copies(company_id, record_id, created_at);

    -- Whether an approved destination also takes the records only the business's viewers read (its 見られる人): an
    -- admin's choice, off until made. One row per choice, never rewritten; the newest one holds. ACB takes a choice
    -- back itself (by 'acb', with the reason) when the file is found open to the whole company.
    CREATE TABLE IF NOT EXISTS sheet_viewer_choices (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      destination_id TEXT NOT NULL REFERENCES sheet_destinations(id) ON DELETE CASCADE,
      allowed INTEGER NOT NULL CHECK (allowed IN (0, 1)),
      chosen_by TEXT NOT NULL,
      reason TEXT,
      chosen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sheet_viewer_choices ON sheet_viewer_choices(company_id, destination_id, seq);
`

/** An approval is never rewritten: only ended, once. Idempotent. */
export function migrateSheetCopies(conn: Database.Database): void {
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS sheet_destinations_fixed BEFORE UPDATE ON sheet_destinations
    WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.plugin_id IS NOT OLD.plugin_id OR NEW.sheet IS NOT OLD.sheet
      OR NEW.spreadsheet_id IS NOT OLD.spreadsheet_id OR NEW.tab_id IS NOT OLD.tab_id OR NEW.shape IS NOT OLD.shape
      OR NEW.audience IS NOT OLD.audience OR NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at
      OR OLD.ended_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'a sheet destination is never rewritten (only ended, once)'); END;
    CREATE TRIGGER IF NOT EXISTS sheet_copies_fixed BEFORE UPDATE ON sheet_copies
    WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.destination_id IS NOT OLD.destination_id
      OR NEW.record_id IS NOT OLD.record_id OR NEW.cause IS NOT OLD.cause OR NEW.actor_kind IS NOT OLD.actor_kind
      OR NEW.actor_id IS NOT OLD.actor_id OR NEW.run_id IS NOT OLD.run_id OR NEW.created_at IS NOT OLD.created_at
    BEGIN SELECT RAISE(ABORT, 'a sheet copy keeps its destination, record and actor'); END;
    CREATE TRIGGER IF NOT EXISTS sheet_copies_company BEFORE INSERT ON sheet_copies
    WHEN NOT EXISTS (SELECT 1 FROM sheet_destinations d WHERE d.id = NEW.destination_id AND d.company_id = NEW.company_id)
    BEGIN SELECT RAISE(ABORT, 'a sheet copy belongs to its destination''s company'); END;
    CREATE TRIGGER IF NOT EXISTS sheet_viewer_choices_fixed BEFORE UPDATE ON sheet_viewer_choices
    BEGIN SELECT RAISE(ABORT, 'a choice is never rewritten (a new one is added)'); END;
    CREATE TRIGGER IF NOT EXISTS sheet_viewer_choices_company BEFORE INSERT ON sheet_viewer_choices
    WHEN NOT EXISTS (SELECT 1 FROM sheet_destinations d WHERE d.id = NEW.destination_id AND d.company_id = NEW.company_id)
    BEGIN SELECT RAISE(ABORT, 'a choice belongs to its destination''s company'); END;
  `)
}
