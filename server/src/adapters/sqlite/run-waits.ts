/** SQLite storage of a run's waits and of what it read (ports/run-waits.ts), bound to one company. */
import type Database from 'better-sqlite3'
import type { RunWaitRepository, RunWaitRow } from '../../ports/run-waits'

const COLUMNS = 'id, record_id, run_id, generation, user_id, state, so_far, created_at, ended_at'
type WaitDbRow = {
  id: string; record_id: string; run_id: string; generation: number; user_id: string; state: RunWaitRow['state']; so_far: string | null
  created_at: string; ended_at: string | null
}
const toWait = (r: WaitDbRow): RunWaitRow => ({
  id: r.id, recordId: r.record_id, runId: r.run_id, generation: r.generation, userId: r.user_id, state: r.state, soFar: r.so_far,
  createdAt: r.created_at, endedAt: r.ended_at,
})

export function sqliteRunWaitRepository(conn: Database.Database, companyId: string): RunWaitRepository {
  const one = (where: string, ...values: unknown[]): RunWaitRow | null => {
    const r = conn.prepare(`SELECT ${COLUMNS} FROM run_waits WHERE company_id = ? AND ${where}`).get(companyId, ...values) as WaitDbRow | undefined
    return r ? toWait(r) : null
  }
  return {
    byId: id => one('id = ?', id),
    waitingOn: recordId => one("record_id = ? AND state = 'waiting'", recordId),
    ofRun(runId) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM run_waits WHERE company_id = ? AND run_id = ? ORDER BY generation, created_at, id`).all(companyId, runId) as WaitDbRow[]).map(toWait)
    },
    insert(w) {
      conn.prepare(`INSERT INTO run_waits (company_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, w.id, w.recordId, w.runId, w.generation, w.userId, w.state, w.soFar, w.createdAt, w.endedAt)
    },
    end(id, state, at) {
      return conn.prepare("UPDATE run_waits SET state = ?, ended_at = ? WHERE company_id = ? AND id = ? AND state = 'waiting'").run(state, at, companyId, id).changes === 1
    },

    reading(runId) {
      const r = conn.prepare('SELECT generation, known, said FROM run_reading WHERE company_id = ? AND run_id = ?').get(companyId, runId) as { generation: number; known: number; said: number } | undefined
      return r ? { generation: r.generation, known: r.known === 1, said: r.said === 1 } : null
    },
    startReading(runId, generation) {
      conn.prepare('INSERT INTO run_reading (company_id, run_id, generation, known, said) VALUES (?, ?, ?, 1, 0)').run(companyId, runId, generation)
    },
    nextReading(runId, generation, known) {
      conn.prepare('UPDATE run_reading SET generation = ?, known = MIN(known, ?), said = 0 WHERE company_id = ? AND run_id = ?').run(generation, known ? 1 : 0, companyId, runId)
    },
    sayReading(runId) {
      conn.prepare('UPDATE run_reading SET said = 1 WHERE company_id = ? AND run_id = ?').run(companyId, runId)
    },
    forgetReading(runId) {
      conn.prepare('UPDATE run_reading SET known = 0 WHERE company_id = ? AND run_id = ? AND known = 1').run(companyId, runId)
    },
    openedMore(runId, recordIds) {
      conn.prepare(`INSERT OR IGNORE INTO run_opened_records (company_id, run_id, record_id)
        SELECT r.company_id, r.run_id, j.value FROM run_reading r, json_each(?) j WHERE r.company_id = ? AND r.run_id = ?`).run(JSON.stringify(recordIds), companyId, runId)
    },
    opened(runId) {
      return (conn.prepare('SELECT record_id FROM run_opened_records WHERE company_id = ? AND run_id = ?').all(companyId, runId) as Array<{ record_id: string }>).map(r => r.record_id)
    },
  }
}
