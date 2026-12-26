/** SQLite storage of a run's waits (ports/run-waits.ts), bound to one company. */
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
    allWaiting: () => (conn.prepare(`SELECT ${COLUMNS} FROM run_waits WHERE company_id = ? AND state = 'waiting' ORDER BY created_at, id`).all(companyId) as WaitDbRow[]).map(toWait),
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
  }
}
