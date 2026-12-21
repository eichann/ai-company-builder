/**
 * SQLite storage of 「任せた仕事」 (ports/works.ts, db/schema/works.ts). Every statement names its company; a change is
 * compare-and-set on the version and the state the caller read.
 */
import type Database from 'better-sqlite3'
import type { WorkChange, WorkRepository, WorkRow, WorkTurnRow } from '../../ports/works'

const COLUMNS = 'company_id, id, user_id, title, goal, inputs, done_when, due, checker_id, place, kind, source, conversation_id, ref, state, runner, lease_until, lease_id, progress_done, progress_total, progress_unit, progress_step, result, turn, version, created_at, updated_at'
type DbRow = {
  company_id: string; id: string; user_id: string; title: string; goal: string; inputs: string; done_when: string; due: string | null; checker_id: string
  place: WorkRow['place']; kind: WorkRow['kind']; source: WorkRow['source']; conversation_id: string | null; ref: string | null; state: WorkRow['state']; runner: WorkRow['runner']
  lease_until: string | null; lease_id: string | null; progress_done: number | null; progress_total: number | null; progress_unit: string | null; progress_step: string | null; result: string | null; turn: number
  version: number; created_at: string; updated_at: string
}
const inputsOf = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json)
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : []
  } catch { return [] }
}
const toRow = (r: DbRow): WorkRow => ({
  companyId: r.company_id, id: r.id, userId: r.user_id, title: r.title, goal: r.goal, inputs: inputsOf(r.inputs), doneWhen: r.done_when, due: r.due,
  checkerId: r.checker_id, place: r.place, kind: r.kind, source: r.source, conversationId: r.conversation_id, ref: r.ref, state: r.state, runner: r.runner,
  leaseUntil: r.lease_until, leaseId: r.lease_id, progressDone: r.progress_done, progressTotal: r.progress_total, progressUnit: r.progress_unit, progressStep: r.progress_step, result: r.result, turn: r.turn,
  version: r.version, createdAt: r.created_at, updatedAt: r.updated_at,
})
const CHANGE_COLUMNS = {
  state: 'state', place: 'place', runner: 'runner', leaseUntil: 'lease_until', leaseId: 'lease_id', progressDone: 'progress_done', progressTotal: 'progress_total',
  progressUnit: 'progress_unit', progressStep: 'progress_step', result: 'result',
} as const satisfies Record<keyof WorkChange, string>

export function sqliteWorks(conn: Database.Database): WorkRepository {
  const many = (sql: string, ...args: unknown[]) => (conn.prepare(sql).all(...args) as DbRow[]).map(toRow)
  return {
    insert(row) {
      conn.prepare(`INSERT INTO ai_works (company_id, id, user_id, title, goal, inputs, done_when, due, checker_id, place, kind, source, conversation_id, ref, state, runner,
        lease_until, lease_id, progress_done, progress_total, progress_unit, progress_step, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        row.companyId, row.id, row.userId, row.title, row.goal, JSON.stringify(row.inputs), row.doneWhen, row.due, row.checkerId, row.place, row.kind,
        row.source, row.conversationId, row.ref, row.state, row.runner, row.leaseUntil, row.leaseId, row.progressDone, row.progressTotal, row.progressUnit, row.progressStep,
        row.version, row.createdAt, row.updatedAt,
      )
    },
    byId(companyId, id) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND id = ?`).get(companyId, id) as DbRow | undefined
      return r ? toRow(r) : null
    },
    byRef(companyId, userId, ref) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND user_id = ? AND ref = ?`).get(companyId, userId, ref) as DbRow | undefined
      return r ? toRow(r) : null
    },
    ofUser: (companyId, userId, limit) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND user_id = ? ORDER BY state IN ('done', 'stopped', 'dropped'), created_at DESC, rowid DESC LIMIT ?`, companyId, userId, limit),
    ofChecker: (companyId, userId, limit) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND checker_id = ? AND user_id <> ? AND state NOT IN ('draft', 'dropped') ORDER BY state IN ('done', 'stopped'), created_at DESC, rowid DESC LIMIT ?`, companyId, userId, userId, limit),
    lapsedHolds: (companyId, now, limit) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND state = 'running' AND lease_until IS NOT NULL AND lease_until <= ? ORDER BY lease_until, rowid LIMIT ?`, companyId, now, limit),
    cloudCandidates: (companyId, limit) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND state = 'waiting' AND place <> 'pc' AND kind = 'company' ORDER BY updated_at, rowid LIMIT ?`, companyId, limit),
    openCount(companyId, userId) {
      return (conn.prepare("SELECT COUNT(*) AS n FROM ai_works WHERE company_id = ? AND user_id = ? AND state IN ('draft', 'waiting', 'running', 'check')").get(companyId, userId) as { n: number }).n
    },
    move(companyId, id, version, from, change, at) {
      const keys = (Object.keys(change) as Array<keyof WorkChange>).filter(k => change[k] !== undefined)
      const sets = [...keys.map(k => `${CHANGE_COLUMNS[k]} = ?`), 'version = version + 1', 'updated_at = ?']
      const byVersion = version === null ? '' : ' AND version = ?'
      return conn.prepare(`UPDATE ai_works SET ${sets.join(', ')} WHERE company_id = ? AND id = ?${byVersion} AND state IN (${from.map(() => '?').join(', ')})`)
        .run(...keys.map(k => change[k]), at, companyId, id, ...(version === null ? [] : [version]), ...from).changes === 1
    },
    followUp: (companyId, id, version, request, at) => conn.transaction(() => {
      const was = conn.prepare("SELECT turn, result, created_at, updated_at FROM ai_works WHERE company_id = ? AND id = ? AND version = ? AND state = 'check' AND turn < 10")
        .get(companyId, id, version) as { turn: number; result: string | null; created_at: string; updated_at: string } | undefined
      if (!was) return false
      // The turn it was on is kept with what it made (turn 1's row is made here when the cloud did not answer it: a PC's).
      if (was.turn === 1) {
        conn.prepare('INSERT OR IGNORE INTO ai_work_turns (company_id, work_id, turn, request, result, asked_at, answered_at) VALUES (?, ?, 1, NULL, ?, ?, ?)')
          .run(companyId, id, was.result, was.created_at, was.updated_at)
      }
      const moved = conn.prepare(`UPDATE ai_works SET state = 'waiting', turn = turn + 1, result = NULL, runner = NULL, lease_until = NULL, lease_id = NULL,
        progress_done = NULL, progress_total = NULL, progress_unit = NULL, progress_step = NULL, version = version + 1, updated_at = ?
        WHERE company_id = ? AND id = ? AND version = ? AND state = 'check'`).run(at, companyId, id, version).changes === 1
      if (!moved) return false
      conn.prepare('INSERT INTO ai_work_turns (company_id, work_id, turn, request, asked_at) VALUES (?, ?, ?, ?, ?)').run(companyId, id, was.turn + 1, request, at)
      return true
    })(),
    answerTurn(companyId, id, turn, { result, continuity, attempt }, at) {
      if (turn === 1) {
        return conn.prepare('INSERT OR IGNORE INTO ai_work_turns (company_id, work_id, turn, request, result, continuity, attempt, asked_at, answered_at) SELECT company_id, id, 1, NULL, ?, ?, ?, created_at, ? FROM ai_works WHERE company_id = ? AND id = ?')
          .run(result, continuity, attempt, at, companyId, id).changes === 1
      }
      return conn.prepare('UPDATE ai_work_turns SET result = ?, continuity = ?, attempt = ?, answered_at = ? WHERE company_id = ? AND work_id = ? AND turn = ? AND answered_at IS NULL')
        .run(result, continuity, attempt, at, companyId, id, turn).changes === 1
    },
    turns: (companyId, id) => (conn.prepare('SELECT turn, request, result, continuity, attempt, asked_at, answered_at FROM ai_work_turns WHERE company_id = ? AND work_id = ? ORDER BY turn')
      .all(companyId, id) as Array<{ turn: number; request: string | null; result: string | null; continuity: WorkTurnRow['continuity']; attempt: string | null; asked_at: string; answered_at: string | null }>)
      .map(r => ({ turn: r.turn, request: r.request, result: r.result, continuity: r.continuity, attempt: r.attempt, askedAt: r.asked_at, answeredAt: r.answered_at })),
  }
}
