/**
 * Moving records to new types (型の移行 段C, records.md "Moving records to new types"): new tables only, behind the
 * company handle (`recordMigrations`, adapters/sqlite/record-migrations.ts). An older build never reads them.
 *
 * - `record_migration_runs`: one run of moving an old type. Its state is switching / done / rolled_back, and at most one
 *   run of an old type is switching at a time (the partial unique index).
 * - `record_migration_made`: the new record made for (old type, role, group key) — once per company, whatever the run,
 *   so a run resumed or run again never makes a group twice.
 * - `record_migration_destinations`: where each old record went for each role, with a reason.
 */
export const recordMigrationSchema = `
  CREATE TABLE IF NOT EXISTS record_migration_runs (
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    old_type TEXT NOT NULL,
    new_types TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('switching', 'done', 'rolled_back')),
    package_fingerprint TEXT NOT NULL,
    old_ids TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (company_id, id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_record_migration_runs_switching ON record_migration_runs(company_id, old_type) WHERE state = 'switching';

  CREATE TABLE IF NOT EXISTS record_migration_made (
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    old_type TEXT NOT NULL,
    role TEXT NOT NULL,
    group_key TEXT NOT NULL,
    record_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (company_id, old_type, role, group_key),
    UNIQUE (company_id, record_id),
    FOREIGN KEY (company_id, run_id) REFERENCES record_migration_runs(company_id, id)
  );

  CREATE TABLE IF NOT EXISTS record_migration_destinations (
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    old_type TEXT NOT NULL,
    old_id TEXT NOT NULL,
    role TEXT NOT NULL,
    group_key TEXT,
    result TEXT NOT NULL CHECK (result IN ('migrated', 'needs_review', 'excluded')),
    reason TEXT NOT NULL,
    run_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (company_id, old_type, old_id, role),
    CHECK ((result = 'migrated') = (group_key IS NOT NULL)),
    FOREIGN KEY (company_id, run_id) REFERENCES record_migration_runs(company_id, id)
  );
`
