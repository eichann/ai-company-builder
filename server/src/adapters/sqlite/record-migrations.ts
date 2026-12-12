import type Database from 'better-sqlite3'
import type {
  MigrationDestinationRow, MigrationMadeRow, MigrationRunRow, RecordMigrationRepository,
} from '../../ports/record-migrations'

type RunRow = {
  id: string; old_type: string; new_types: string; state: MigrationRunRow['state']; package_fingerprint: string; old_ids: string
  approved_by: string; approved_at: string; started_at: string; updated_at: string
}
type MadeRow = { old_type: string; role: string; group_key: string; record_id: string; run_id: string; created_at: string }
type DestinationRow = {
  old_type: string; old_id: string; role: string; group_key: string | null; result: MigrationDestinationRow['result']
  reason: string; run_id: string; created_at: string
}

const RUN_COLUMNS = 'id, old_type, new_types, state, package_fingerprint, old_ids, approved_by, approved_at, started_at, updated_at'
const DESTINATION_COLUMNS = 'old_type, old_id, role, group_key, result, reason, run_id, created_at'

const toRun = (r: RunRow): MigrationRunRow => ({
  id: r.id, oldType: r.old_type, newTypes: JSON.parse(r.new_types) as string[], state: r.state, packageFingerprint: r.package_fingerprint,
  oldIds: JSON.parse(r.old_ids) as string[], approvedBy: r.approved_by, approvedAt: r.approved_at, startedAt: r.started_at, updatedAt: r.updated_at,
})
const toMade = (r: MadeRow): MigrationMadeRow => ({
  oldType: r.old_type, role: r.role, groupKey: r.group_key, recordId: r.record_id, runId: r.run_id, createdAt: r.created_at,
})
const toDestination = (r: DestinationRow): MigrationDestinationRow => ({
  oldType: r.old_type, oldId: r.old_id, role: r.role, groupKey: r.group_key, result: r.result, reason: r.reason, runId: r.run_id, createdAt: r.created_at,
})

/** The migration bookkeeping of one company (ports/record-migrations.ts); built only by its handle (company-data.ts). */
export function sqliteRecordMigrationRepository(conn: Database.Database, companyId: string): RecordMigrationRepository {
  return {
    startRun(row) {
      // One switching run per old type: the partial unique index refuses a second one.
      const inserted = conn.prepare(`
        INSERT OR IGNORE INTO record_migration_runs (company_id, ${RUN_COLUMNS}) VALUES (?, ?, ?, ?, 'switching', ?, ?, ?, ?, ?, ?)
      `).run(companyId, row.id, row.oldType, JSON.stringify(row.newTypes), row.packageFingerprint, JSON.stringify(row.oldIds),
        row.approvedBy, row.approvedAt, row.startedAt, row.updatedAt)
      return inserted.changes === 1
    },
    run(id) {
      const r = conn.prepare(`SELECT ${RUN_COLUMNS} FROM record_migration_runs WHERE company_id = ? AND id = ?`).get(companyId, id) as RunRow | undefined
      return r ? toRun(r) : null
    },
    switchingRun(oldType) {
      const r = conn.prepare(`SELECT ${RUN_COLUMNS} FROM record_migration_runs WHERE company_id = ? AND old_type = ? AND state = 'switching'`)
        .get(companyId, oldType) as RunRow | undefined
      return r ? toRun(r) : null
    },
    runs() {
      return (conn.prepare(`SELECT ${RUN_COLUMNS} FROM record_migration_runs WHERE company_id = ? ORDER BY started_at, id`).all(companyId) as RunRow[]).map(toRun)
    },
    setRunState(id, from, to, at) {
      return conn.prepare('UPDATE record_migration_runs SET state = ?, updated_at = ? WHERE company_id = ? AND id = ? AND state = ?')
        .run(to, at, companyId, id, from).changes === 1
    },
    made(oldType, role, groupKey) {
      const r = conn.prepare(`SELECT old_type, role, group_key, record_id, run_id, created_at FROM record_migration_made
        WHERE company_id = ? AND old_type = ? AND role = ? AND group_key = ?`).get(companyId, oldType, role, groupKey) as MadeRow | undefined
      return r ? toMade(r) : null
    },
    madeFor(oldType) {
      return (conn.prepare(`SELECT old_type, role, group_key, record_id, run_id, created_at FROM record_migration_made
        WHERE company_id = ? AND old_type = ? ORDER BY role, group_key`).all(companyId, oldType) as MadeRow[]).map(toMade)
    },
    insertMade(row) {
      conn.prepare(`INSERT INTO record_migration_made (company_id, old_type, role, group_key, record_id, run_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.oldType, row.role, row.groupKey, row.recordId, row.runId, row.createdAt)
    },
    destination(oldType, oldId, role) {
      const r = conn.prepare(`SELECT ${DESTINATION_COLUMNS} FROM record_migration_destinations WHERE company_id = ? AND old_type = ? AND old_id = ? AND role = ?`)
        .get(companyId, oldType, oldId, role) as DestinationRow | undefined
      return r ? toDestination(r) : null
    },
    insertDestination(row) {
      conn.prepare(`INSERT INTO record_migration_destinations (company_id, ${DESTINATION_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.oldType, row.oldId, row.role, row.groupKey, row.result, row.reason, row.runId, row.createdAt)
    },
    destinations(oldType) {
      return (conn.prepare(`SELECT ${DESTINATION_COLUMNS} FROM record_migration_destinations WHERE company_id = ? AND old_type = ? ORDER BY old_id, role`)
        .all(companyId, oldType) as DestinationRow[]).map(toDestination)
    },
  }
}
