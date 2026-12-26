/** SQLite storage of the questions of runs (ports/run-questions.ts), bound to one company. */
import type Database from 'better-sqlite3'
import type { RunQuestionRepository, RunQuestionRow } from '../../ports/run-questions'

const COLUMNS = 'id, wait_id, asked_by, asked_to, state, question, answer, answered_by, pressed_by, created_at, sent_at, answered_at'
type DbRow = {
  id: string; wait_id: string; asked_by: string; asked_to: string; state: RunQuestionRow['state']; question: string | null; answer: string | null
  answered_by: string | null; pressed_by: string | null; created_at: string; sent_at: string | null; answered_at: string | null
}
const toRow = (r: DbRow): RunQuestionRow => ({
  id: r.id, waitId: r.wait_id, askedBy: r.asked_by, askedTo: r.asked_to, state: r.state, question: r.question, answer: r.answer,
  answeredBy: r.answered_by, pressedBy: r.pressed_by, createdAt: r.created_at, sentAt: r.sent_at, answeredAt: r.answered_at,
})

export function sqliteRunQuestionRepository(conn: Database.Database, companyId: string): RunQuestionRepository {
  const one = (column: 'id' | 'wait_id', value: string): RunQuestionRow | null => {
    const r = conn.prepare(`SELECT ${COLUMNS} FROM run_questions WHERE company_id = ? AND ${column} = ?`).get(companyId, value) as DbRow | undefined
    return r ? toRow(r) : null
  }
  return {
    byId: id => one('id', id),
    ofWait: waitId => one('wait_id', waitId),
    openTo(userId, limit) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM run_questions WHERE company_id = ? AND asked_to = ? AND state = 'open' ORDER BY sent_at DESC, id LIMIT ?`)
        .all(companyId, userId, limit) as DbRow[]).map(toRow)
    },
    propose(q) {
      conn.prepare("INSERT INTO run_questions (company_id, id, wait_id, asked_by, asked_to, state, question, created_at) VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?)")
        .run(companyId, q.id, q.waitId, q.askedBy, q.askedTo, q.question, q.createdAt)
    },
    move(id, from, to, c) {
      return conn.prepare(`UPDATE run_questions SET state = ?, pressed_by = COALESCE(?, pressed_by), sent_at = COALESCE(?, sent_at),
          answer = COALESCE(?, answer), answered_by = COALESCE(?, answered_by), answered_at = COALESCE(?, answered_at)
        WHERE company_id = ? AND id = ? AND state = ?`)
        .run(to, c.pressedBy ?? null, c.sentAt ?? null, c.answer ?? null, c.answeredBy ?? null, c.answeredAt ?? null, companyId, id, from).changes === 1
    },
    giveBackFrom(userId) {
      conn.prepare("UPDATE run_questions SET state = 'not_mine' WHERE company_id = ? AND asked_to = ? AND state = 'open'").run(companyId, userId)
    },
    eraseWordsAbout(recordId) {
      const about = `SELECT w.id FROM run_waits w WHERE w.company_id = ? AND (w.record_id = ? OR EXISTS (SELECT 1 FROM record_links l
        WHERE l.company_id = w.company_id AND ((l.source_id = w.record_id AND l.target_id = ?) OR (l.source_id = ? AND l.target_id = w.record_id))))`
      const at = [companyId, companyId, recordId, recordId, recordId]
      conn.prepare(`UPDATE run_questions SET question = NULL, answer = NULL WHERE company_id = ? AND wait_id IN (${about})`).run(...at)
      conn.prepare(`UPDATE run_waits SET so_far = NULL WHERE company_id = ? AND id IN (${about})`).run(...at)
    },
  }
}
