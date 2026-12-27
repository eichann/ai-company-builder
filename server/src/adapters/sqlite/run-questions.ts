/** SQLite storage of the questions of runs (ports/run-questions.ts), bound to one company. */
import type Database from 'better-sqlite3'
import { memberAsked, nameAsked } from '../../../shared/core/run-questions'
import type { RunQuestionRepository, RunQuestionRow } from '../../ports/run-questions'

const COLUMNS = 'id, wait_id, asked_by, asked_to, asked_name, state, question, answer, answered_by, heard, pressed_by, created_at, sent_at, answered_at, remind, reminded, reminded_at'
type DbRow = {
  id: string; wait_id: string; asked_by: string; asked_to: string | null; asked_name: string | null; state: RunQuestionRow['state']; question: string | null; answer: string | null
  answered_by: string | null; heard: number; pressed_by: string | null; created_at: string; sent_at: string | null; answered_at: string | null; remind: number; reminded: number; reminded_at: string | null
}
const toRow = (r: DbRow): RunQuestionRow => ({
  id: r.id, waitId: r.wait_id, askedBy: r.asked_by, asked: r.asked_to !== null ? { member: r.asked_to } : r.asked_name !== null ? { name: r.asked_name } : null, state: r.state, question: r.question, answer: r.answer,
  answeredBy: r.answered_by, heard: r.heard === 1, pressedBy: r.pressed_by, createdAt: r.created_at, sentAt: r.sent_at, answeredAt: r.answered_at, remind: r.remind === 1, reminded: r.reminded, remindedAt: r.reminded_at,
})

export function sqliteRunQuestionRepository(conn: Database.Database, companyId: string): RunQuestionRepository {
  const all = (column: 'id' | 'wait_id', value: string): RunQuestionRow[] =>
    (conn.prepare(`SELECT ${COLUMNS} FROM run_questions WHERE company_id = ? AND ${column} = ? ORDER BY nth`).all(companyId, value) as DbRow[]).map(toRow)
  return {
    byId: id => all('id', id)[0] ?? null,
    ofWait: waitId => all('wait_id', waitId).at(-1) ?? null,
    askedIn: waitId => all('wait_id', waitId).map(q => q.asked),
    openTo(userId, limit) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM run_questions WHERE company_id = ? AND asked_to = ? AND state = 'open'
        AND EXISTS (SELECT 1 FROM run_waits w WHERE w.company_id = run_questions.company_id AND w.id = run_questions.wait_id AND w.state = 'waiting')
        ORDER BY sent_at DESC, id LIMIT ?`)
        .all(companyId, userId, limit) as DbRow[]).map(toRow)
    },
    toRemind(max) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM run_questions WHERE company_id = ? AND state = 'open' AND remind = 1 AND reminded <= ?
        AND EXISTS (SELECT 1 FROM run_waits w WHERE w.company_id = run_questions.company_id AND w.id = run_questions.wait_id AND w.state = 'waiting')
        ORDER BY sent_at, id`).all(companyId, max) as DbRow[]).map(toRow)
    },
    lastReminded: userId => (conn.prepare('SELECT MAX(reminded_at) AS at FROM run_questions WHERE company_id = ? AND asked_to = ?').get(companyId, userId) as { at: string | null }).at,
    remindedOnce(id, from, at) {
      return conn.prepare(`UPDATE run_questions SET reminded = reminded + 1, reminded_at = COALESCE(?, reminded_at)
        WHERE company_id = ? AND id = ? AND state = 'open' AND remind = 1 AND reminded = ?`).run(at, companyId, id, from).changes === 1
    },
    stopReminding(id) {
      conn.prepare('UPDATE run_questions SET remind = 0 WHERE company_id = ? AND id = ?').run(companyId, id)
    },
    propose(q) {
      conn.prepare(`INSERT INTO run_questions (company_id, id, wait_id, asked_by, asked_to, asked_name, state, question, created_at, nth)
        SELECT ?, ?, ?, ?, ?, ?, 'proposed', ?, ?, COALESCE(MAX(nth), 0) + 1 FROM run_questions WHERE company_id = ? AND wait_id = ?`)
        .run(companyId, q.id, q.waitId, q.askedBy, memberAsked(q.asked), nameAsked(q.asked), q.question, q.createdAt, companyId, q.waitId)
    },
    move(id, from, to, c) {
      return conn.prepare(`UPDATE run_questions SET state = ?, pressed_by = COALESCE(?, pressed_by), sent_at = COALESCE(?, sent_at),
          answer = COALESCE(?, answer), answered_by = COALESCE(?, answered_by), heard = COALESCE(?, heard), answered_at = COALESCE(?, answered_at), remind = COALESCE(?, remind)
        WHERE company_id = ? AND id = ? AND state = ?`)
        .run(to, c.pressedBy ?? null, c.sentAt ?? null, c.answer ?? null, c.answeredBy ?? null, c.heard === undefined ? null : Number(c.heard), c.answeredAt ?? null, c.remind === undefined ? null : Number(c.remind), companyId, id, from).changes === 1
    },
    giveBackFrom(userId) {
      conn.prepare("UPDATE run_questions SET state = 'not_mine' WHERE company_id = ? AND asked_to = ? AND state = 'open'").run(companyId, userId)
    },
    eraseWordsAbout(recordId) {
      const about = `SELECT w.id FROM run_waits w WHERE w.company_id = ? AND (w.record_id = ? OR EXISTS (SELECT 1 FROM record_links l
        WHERE l.company_id = w.company_id AND ((l.source_id = w.record_id AND l.target_id = ?) OR (l.source_id = ? AND l.target_id = w.record_id))))`
      const at = [companyId, companyId, recordId, recordId, recordId]
      conn.prepare(`UPDATE run_questions SET question = NULL, answer = NULL, asked_name = CASE WHEN asked_name IS NULL THEN NULL ELSE '' END WHERE company_id = ? AND wait_id IN (${about})`).run(...at)
      conn.prepare(`UPDATE run_waits SET so_far = NULL WHERE company_id = ? AND id IN (${about})`).run(...at)
    },
  }
}
