/**
 * SQLite storage of outside works (ports/outside-works.ts, db/schema/outside-works.ts), limited to one company:
 * every statement binds `company_id = ?`.
 */
import type Database from 'better-sqlite3'
import type { OutsideWorkRepository, OutsideWorkRow, OutsideWriteRow } from '../../ports/outside-works'

interface WorkDbRow {
  id: string; plugin_id: string; work: string; subject: string; responsible_user_id: string; connection_id: string; state: string; stop_code: string | null
  seen_version: string | null; attempt: number; created_at: string; created_by: string; updated_at: string
}
interface WriteDbRow {
  id: string; work_id: string; attempt: number; version: string; body_hash: string; state: string; code: string | null; created_at: string; settled_at: string | null
}
const WORK_COLUMNS = 'id, plugin_id, work, subject, responsible_user_id, connection_id, state, stop_code, seen_version, attempt, created_at, created_by, updated_at'
const WRITE_COLUMNS = 'id, work_id, attempt, version, body_hash, state, code, created_at, settled_at'
const workOf = (r: WorkDbRow): OutsideWorkRow => ({
  id: r.id, pluginId: r.plugin_id, work: r.work, subject: r.subject, responsibleUserId: r.responsible_user_id, connectionId: r.connection_id, state: r.state, stopCode: r.stop_code,
  seenVersion: r.seen_version, attempt: r.attempt, createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at,
})
const writeOf = (r: WriteDbRow): OutsideWriteRow => ({
  id: r.id, workId: r.work_id, attempt: r.attempt, version: r.version, bodyHash: r.body_hash, state: r.state, code: r.code, createdAt: r.created_at, settledAt: r.settled_at,
})

export function sqliteOutsideWorkRepository(conn: Database.Database, companyId: string): OutsideWorkRepository {
  return {
    add(row) {
      conn.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, state, stop_code, seen_version, attempt,
          created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.id, companyId, row.pluginId, row.work, row.subject, row.responsibleUserId, row.connectionId, row.state, row.stopCode, row.seenVersion, row.attempt,
          row.createdAt, row.createdBy, row.updatedAt)
    },
    work(id) {
      const r = conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND id = ?`).get(companyId, id) as WorkDbRow | undefined
      return r ? workOf(r) : null
    },
    setSeenVersion(id, attempt, version, at) {
      return conn.prepare(`UPDATE outside_works SET seen_version = ?, updated_at = ? WHERE company_id = ? AND id = ? AND state = 'open' AND attempt = ?
          AND NOT EXISTS (SELECT 1 FROM outside_work_writes WHERE company_id = ? AND work_id = ? AND attempt = ?)`)
        .run(version, at, companyId, id, attempt, companyId, id, attempt).changes === 1
    },
    changeWork(id, from, to, at) {
      const r = conn.prepare(`UPDATE outside_works SET state = ?, attempt = ?, stop_code = ?, seen_version = ?, updated_at = ?
          WHERE company_id = ? AND id = ? AND state = ? AND attempt = ?`)
      const current = conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND id = ?`).get(companyId, id) as WorkDbRow | undefined
      if (!current) return false
      return r.run(to.state, to.attempt ?? current.attempt, to.stopCode === undefined ? current.stop_code : to.stopCode,
        to.seenVersion === undefined ? current.seen_version : to.seenVersion, at, companyId, id, from.state, from.attempt).changes === 1
    },
    writeOf(workId, attempt) {
      const r = conn.prepare(`SELECT ${WRITE_COLUMNS} FROM outside_work_writes WHERE company_id = ? AND work_id = ? AND attempt = ?`).get(companyId, workId, attempt) as WriteDbRow | undefined
      return r ? writeOf(r) : null
    },
    latestWrite(workId) {
      const r = conn.prepare(`SELECT ${WRITE_COLUMNS} FROM outside_work_writes WHERE company_id = ? AND work_id = ? ORDER BY attempt DESC LIMIT 1`).get(companyId, workId) as WriteDbRow | undefined
      return r ? writeOf(r) : null
    },
    addWrite(row) {
      return conn.prepare(`INSERT INTO outside_work_writes (id, company_id, work_id, attempt, version, body_hash, state, code, created_at, settled_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .run(row.id, companyId, row.workId, row.attempt, row.version, row.bodyHash, row.state, row.code, row.createdAt, row.settledAt).changes === 1
    },
    dropUnsent(id) {
      conn.prepare(`DELETE FROM outside_work_writes WHERE company_id = ? AND id = ? AND state = 'pending'`).run(companyId, id)
    },
    settleWrite(id, state, code, at) {
      conn.prepare('UPDATE outside_work_writes SET state = ?, code = ?, settled_at = ? WHERE company_id = ? AND id = ?').run(state, code, at, companyId, id)
    },
  }
}
