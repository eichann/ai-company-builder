/**
 * SQLite storage of 「任せた仕事」 (ports/works.ts, db/schema/works.ts). Every statement names its company; a change is
 * compare-and-set on the version and the state the caller read.
 */
import type Database from 'better-sqlite3'
import { AI_RUN_PERSON_STATES } from '../../../shared/core/ai-runs'
import { WORK_CLOUD_WAITS, type WorkCloudWait } from '../../../shared/core/works'
import type { WorkChange, WorkPageEnd, WorkRepository, WorkRow, WorkTurnRow } from '../../ports/works'

const COLUMNS = 'company_id, id, user_id, title, goal, inputs, done_when, due, checker_id, place, kind, source, conversation_id, ref, state, runner, lease_until, lease_id, progress_done, progress_total, progress_unit, progress_step, result, cloud_wait, check_task_id, turn, version, created_at, updated_at'
type DbRow = {
  company_id: string; id: string; user_id: string; title: string; goal: string; inputs: string; done_when: string; due: string | null; checker_id: string
  place: WorkRow['place']; kind: WorkRow['kind']; source: WorkRow['source']; conversation_id: string | null; ref: string | null; state: WorkRow['state']; runner: WorkRow['runner']
  lease_until: string | null; lease_id: string | null; progress_done: number | null; progress_total: number | null; progress_unit: string | null; progress_step: string | null; result: string | null; cloud_wait: string | null
  check_task_id: string | null; turn: number; version: number; created_at: string; updated_at: string
}
const inputsOf = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json)
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string') : []
  } catch { return [] }
}
/** A kept code this server does not know (written by a newer one) reads as 「始められませんでした」, never as itself. */
const cloudWaitOf = (v: string | null): WorkCloudWait | null =>
  v === null ? null : (WORK_CLOUD_WAITS as readonly string[]).includes(v) ? v as WorkCloudWait : 'NOT_STARTED'
const toRow = (r: DbRow): WorkRow => ({
  companyId: r.company_id, id: r.id, userId: r.user_id, title: r.title, goal: r.goal, inputs: inputsOf(r.inputs), doneWhen: r.done_when, due: r.due,
  checkerId: r.checker_id, place: r.place, kind: r.kind, source: r.source, conversationId: r.conversation_id, ref: r.ref, state: r.state, runner: r.runner,
  leaseUntil: r.lease_until, leaseId: r.lease_id, progressDone: r.progress_done, progressTotal: r.progress_total, progressUnit: r.progress_unit, progressStep: r.progress_step, result: r.result, cloudWait: cloudWaitOf(r.cloud_wait),
  checkTaskId: r.check_task_id, turn: r.turn, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at,
})
const CHANGE_COLUMNS = {
  state: 'state', place: 'place', runner: 'runner', leaseUntil: 'lease_until', leaseId: 'lease_id', progressDone: 'progress_done', progressTotal: 'progress_total',
  progressUnit: 'progress_unit', progressStep: 'progress_step', result: 'result', cloudWait: 'cloud_wait',
  checkTaskId: 'check_task_id',
} as const satisfies Record<keyof WorkChange, string>

export function sqliteWorks(conn: Database.Database): WorkRepository {
  const many = (sql: string, ...args: unknown[]) => (conn.prepare(sql).all(...args) as DbRow[]).map(toRow)
  /** The rest of a query read a page at a time, after `after` (oldest change first). */
  const page = (after: WorkPageEnd | null | undefined) => ({
    sql: `${after ? 'AND (updated_at > ? OR (updated_at = ? AND id > ?)) ' : ''}ORDER BY updated_at, id LIMIT ?`, args: after ? [after.updatedAt, after.updatedAt, after.id] : [],
  })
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
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND state = 'running' AND lease_id IS NOT NULL AND lease_until IS NOT NULL AND lease_until <= ? ORDER BY lease_until, rowid LIMIT ?`, companyId, now, limit),
    runningWithoutHold: (companyId, limit, after) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND state = 'running' AND lease_id IS NULL ${page(after).sql}`, companyId, ...page(after).args, limit),
    cloudCandidates: (companyId, limit, after) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND state = 'waiting' AND place <> 'pc' AND kind = 'company'
        AND NOT EXISTS (SELECT 1 FROM ai_runs r WHERE r.company_id = ai_works.company_id AND r.subject_kind = 'work' AND r.record_id = ai_works.id
          AND r.closed_at IS NULL AND r.state IN (${AI_RUN_PERSON_STATES.map(() => '?').join(', ')}))
        ${page(after).sql}`, companyId, ...AI_RUN_PERSON_STATES, ...page(after).args, limit),
    byCheckTask: (companyId, taskId) => many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND check_task_id = ? LIMIT 1`, companyId, taskId)[0] ?? null,
    checksNotAsked: (companyId, limit, after) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND state = 'check' AND check_task_id IS NULL AND checker_id <> user_id ${page(after).sql}`, companyId, ...page(after).args, limit),
    checkedElsewhere: (companyId, limit, after) =>
      many(`SELECT ${COLUMNS} FROM ai_works WHERE company_id = ? AND state = 'check' AND check_task_id IN
        (SELECT record_id FROM record_state WHERE company_id = ? AND state = 'done') ${page(after).sql}`, companyId, companyId, ...page(after).args, limit),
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
    followUp: conn.transaction((companyId: string, id: string, version: number, request: string, at: string) => {
      const was = conn.prepare("SELECT turn, result, created_at FROM ai_works WHERE company_id = ? AND id = ? AND version = ? AND state = 'check'")
        .get(companyId, id, version) as { turn: number; result: string | null; created_at: string } | undefined
      if (!was) return false
      // What the present turn made moves to its row (turn 1 has none until now).
      if (was.turn === 1) conn.prepare('INSERT INTO ai_work_turns (company_id, work_id, turn, request, result, asked_at) VALUES (?, ?, 1, NULL, ?, ?)').run(companyId, id, was.result, was.created_at)
      else conn.prepare('UPDATE ai_work_turns SET result = ? WHERE company_id = ? AND work_id = ? AND turn = ?').run(was.result, companyId, id, was.turn)
      conn.prepare(`UPDATE ai_works SET state = 'waiting', turn = turn + 1, result = NULL, check_task_id = NULL, cloud_wait = NULL, runner = NULL, lease_until = NULL, lease_id = NULL,
        progress_done = NULL, progress_total = NULL, progress_unit = NULL, progress_step = NULL, version = version + 1, updated_at = ? WHERE company_id = ? AND id = ?`).run(at, companyId, id)
      conn.prepare('INSERT INTO ai_work_turns (company_id, work_id, turn, request, asked_at) VALUES (?, ?, ?, ?, ?)').run(companyId, id, was.turn + 1, request, at)
      return true
    }),
    turns: (companyId, id) => conn.prepare('SELECT turn, request, result FROM ai_work_turns WHERE company_id = ? AND work_id = ? ORDER BY turn').all(companyId, id) as WorkTurnRow[],
    conversationOf(companyId, id) {
      const r = conn.prepare('SELECT conversation_id, kept_at FROM ai_work_conversations WHERE company_id = ? AND work_id = ?').get(companyId, id) as { conversation_id: string; kept_at: string } | undefined
      return r ? { id: r.conversation_id, keptAt: r.kept_at } : null
    },
    keepConversation(companyId, id, conversationId, at) {
      conn.prepare('DELETE FROM ai_work_conversations WHERE company_id = ? AND work_id = ?').run(companyId, id)
      if (conversationId === null) return
      conn.prepare(`INSERT INTO ai_work_conversations (company_id, work_id, runner_id, conversation_id, kept_at)
        SELECT w.company_id, w.id, r.runner_id, ?, ? FROM ai_works w JOIN ai_cloud_member_runners r ON r.company_id = w.company_id AND r.user_id = w.user_id WHERE w.company_id = ? AND w.id = ?`)
        .run(conversationId, at, companyId, id)
    },
    dropConversations(companyId, keptBefore) {
      conn.prepare(`DELETE FROM ai_work_conversations WHERE company_id = ? AND kept_at <= ?
        AND NOT EXISTS (SELECT 1 FROM ai_works w WHERE w.company_id = ai_work_conversations.company_id AND w.id = ai_work_conversations.work_id AND w.state = 'running')`).run(companyId, keptBefore)
    },
  }
}
