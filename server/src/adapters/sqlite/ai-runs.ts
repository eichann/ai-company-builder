/**
 * SQLite storage of execution runs (ports/ai-runs.ts), bound to one company —
 * built only by the company handle (adapters/sqlite/company-data.ts), every
 * statement limited to `companyId`. The unique index on open runs
 * (db/schema/ai-runs.ts) keeps one open run per subject and step.
 *
 * A run's subject (B PR 2, option A: a column added, the table never rebuilt) is stored as
 * `subject_kind` + `record_id`: the column keeps its old name and holds the subject's id for every
 * kind. Only this module knows that; the port speaks `subject: { kind, id }`.
 */
import type Database from 'better-sqlite3'
import type { AiRunEventRow, AiRunOperationRow, AiRunPress, AiRunRepository, AiRunRow } from '../../ports/ai-runs'
import type { RunSubjectKind } from '../../ports/run-subjects'
import { aiRunShapeSql, parseAiRunPhase } from '../../../shared/core/ai-run-machine'

const RUN_COLUMNS = `id, subject_kind, record_id, step, user_id, state, generation, device_id, conversation_id, claim_expires_at, failure_class, failure_code,
  retry_at, attempts, plugin_version, steps_version, procedure, created_at, updated_at, closed_at, revises`
type RunDbRow = {
  id: string; subject_kind: string; record_id: string; step: string; user_id: string; state: string; generation: number; device_id: string | null
  conversation_id: string | null; claim_expires_at: string | null; failure_class: string | null; failure_code: string | null
  retry_at: string | null; attempts: number; plugin_version: string | null; steps_version: string | null; procedure: string | null; created_at: string; updated_at: string
  closed_at: string | null; revises: string | null
}
/**
 * A stored run, or null when its state and columns disagree (`parseAiRunPhase`): the database refuses writing such a
 * row (the shape triggers, db/schema/ai-runs.ts) and no code has written one, so this is a row from outside the app —
 * read as missing rather than guessed into a state.
 */
const toRun = (r: RunDbRow): AiRunRow | null => {
  const phase = parseAiRunPhase({ state: r.state, deviceId: r.device_id, claimExpiresAt: r.claim_expires_at, failureClass: r.failure_class, retryAt: r.retry_at, closedAt: r.closed_at })
  if (!phase) return null
  return {
    // A kind this build does not know is passed on as stored: every record-only path asks `kind === 'record'`.
    id: r.id, subject: { kind: r.subject_kind as RunSubjectKind, id: r.record_id }, step: r.step, userId: r.user_id, generation: r.generation,
    conversationId: r.conversation_id, failureCode: r.failure_code, attempts: r.attempts, pluginVersion: r.plugin_version, stepsVersion: r.steps_version,
    procedure: r.procedure, createdAt: r.created_at, updatedAt: r.updated_at, ...(r.revises !== null ? { revises: r.revises } : {}), ...phase,
  }
}
/** Only rows the reader reads, in SQL (a page's LIMIT counts these). */
const READABLE = aiRunShapeSql('ai_runs')
const toRuns = (rows: RunDbRow[]): AiRunRow[] => rows.map(toRun).filter((r): r is AiRunRow => r !== null)
const runValues = (r: AiRunRow) => [r.subject.kind, r.subject.id, r.step, r.userId, r.state, r.generation, r.deviceId, r.conversationId, r.claimExpiresAt,
  r.failureClass, r.failureCode, r.retryAt, r.attempts, r.pluginVersion, r.stepsVersion, r.procedure, r.createdAt, r.updatedAt, r.closedAt]

const OP_COLUMNS = 'run_id, key, fingerprint, kind, state, generation, ref_kind, ref_id, status, reconciled_by, created_at, updated_at'
type OpDbRow = {
  run_id: string; key: string; fingerprint: string; kind: string; state: AiRunOperationRow['state']; generation: number
  ref_kind: string | null; ref_id: string | null; status: number | null; reconciled_by: string | null; created_at: string; updated_at: string
}
const toOp = (r: OpDbRow): AiRunOperationRow => ({
  runId: r.run_id, key: r.key, fingerprint: r.fingerprint, kind: r.kind, state: r.state, generation: r.generation, refKind: r.ref_kind,
  refId: r.ref_id, status: r.status, reconciledBy: r.reconciled_by, createdAt: r.created_at, updatedAt: r.updated_at,
})
const OP_CHANGE_COLUMNS: Record<string, string> = {
  state: 'state', refKind: 'ref_kind', refId: 'ref_id', status: 'status', reconciledBy: 'reconciled_by', generation: 'generation', fingerprint: 'fingerprint',
}

/** Every kind of run says which record it works on: a new one does not compile until it does. */
const RECORD_OF: { readonly [K in RunSubjectKind]: (conn: Database.Database, companyId: string, id: string) => string | null } = {
  record: (_conn, _companyId, id) => id,
  'step-arrival': (conn, companyId, id) =>
    (conn.prepare('SELECT record_id AS recordId FROM step_arrivals WHERE company_id = ? AND id = ?').get(companyId, id) as { recordId: string | null } | undefined)?.recordId ?? null,
  occurrence: () => null,
  'outside-work': () => null,
  work: () => null,
}

export function sqliteAiRunRepository(conn: Database.Database, companyId: string): AiRunRepository {
  return {
    byId(runId) {
      const r = conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND id = ?`).get(companyId, runId) as RunDbRow | undefined
      return r ? toRun(r) : null
    },
    openRun(subject, step) {
      const r = conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND subject_kind = ? AND record_id = ? AND step = ? AND closed_at IS NULL`)
        .get(companyId, subject.kind, subject.id, step) as RunDbRow | undefined
      return r ? toRun(r) : null
    },
    liveOtherStep(subject, step, nowIso) {
      return conn.prepare(`SELECT 1 FROM ai_runs WHERE company_id = ? AND subject_kind = ? AND record_id = ? AND step <> ? AND closed_at IS NULL
          AND state = 'running' AND claim_expires_at > ? LIMIT 1`)
        .get(companyId, subject.kind, subject.id, step, nowIso) !== undefined
    },
    runsOf(subject) {
      return toRuns(conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND subject_kind = ? AND record_id = ? ORDER BY created_at, id LIMIT 100`)
        .all(companyId, subject.kind, subject.id) as RunDbRow[])
    },
    closedOnRecordsSince(userId, sinceIso, limit) {
      return toRuns(conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND user_id = ? AND closed_at >= ? AND subject_kind = 'record'
          ORDER BY closed_at DESC, id LIMIT ?`)
        .all(companyId, userId, sinceIso, limit) as RunDbRow[])
    },
    newestRunsOf(subject, limit) {
      return toRuns(conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND subject_kind = ? AND record_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
        .all(companyId, subject.kind, subject.id, limit) as RunDbRow[])
    },
    idsOn(kind, subjectIds) {
      return (conn.prepare('SELECT id FROM ai_runs WHERE company_id = ? AND subject_kind = ? AND record_id IN (SELECT value FROM json_each(?))')
        .all(companyId, kind, JSON.stringify(subjectIds)) as Array<{ id: string }>).map(r => r.id)
    },
    madeSince(subject, atIso) {
      return conn.prepare('SELECT 1 FROM ai_runs WHERE company_id = ? AND subject_kind = ? AND record_id = ? AND created_at >= ? LIMIT 1')
        .get(companyId, subject.kind, subject.id, atIso) !== undefined
    },
    madeByCount(userId, kind, step, atIso) {
      return (conn.prepare('SELECT COUNT(*) AS n FROM ai_runs WHERE company_id = ? AND user_id = ? AND subject_kind = ? AND step = ? AND created_at >= ?')
        .get(companyId, userId, kind, step, atIso) as { n: number }).n
    },
    // A kind only a newer build knows (this one put back over its rows): no record here.
    recordOf: run => RECORD_OF[run.subject.kind]?.(conn, companyId, run.subject.id) ?? null,
    openOf(userId) {
      return toRuns(conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND user_id = ? AND closed_at IS NULL ORDER BY created_at DESC, id LIMIT 500`)
        .all(companyId, userId) as RunDbRow[])
    },
    openRecordRunsPage(userId, states, afterId, limit) {
      return toRuns(conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND user_id = ? AND subject_kind = 'record' AND closed_at IS NULL
          AND state IN (SELECT value FROM json_each(?)) AND id > ? AND ${READABLE} ORDER BY id LIMIT ?`)
        .all(companyId, userId, JSON.stringify(states), afterId ?? '', limit) as RunDbRow[])
    },
    insert(move) {
      // Only a new run: a move from an existing one is an update.
      if (move.before !== null) throw new Error('ai_runs: insert of a run that already exists')
      const row = move.after
      conn.prepare(`INSERT INTO ai_runs (company_id, ${RUN_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.id, ...runValues(row), row.revises ?? null)
    },
    update(move) {
      const row = move.after
      const expected = move.before
      if (expected === null) throw new Error('ai_runs: update of a new run')
      return conn.prepare(`UPDATE ai_runs SET subject_kind = ?, record_id = ?, step = ?, user_id = ?, state = ?, generation = ?, device_id = ?, conversation_id = ?,
          claim_expires_at = ?, failure_class = ?, failure_code = ?, retry_at = ?, attempts = ?, plugin_version = ?, steps_version = ?, procedure = ?, created_at = ?,
          updated_at = ?, closed_at = ?
        WHERE company_id = ? AND id = ? AND generation = ? AND state = ?`)
        .run(...runValues(row), companyId, row.id, expected.generation, expected.state).changes === 1
    },

    operation(runId, key) {
      const r = conn.prepare(`SELECT ${OP_COLUMNS} FROM ai_run_operations WHERE company_id = ? AND run_id = ? AND key = ?`)
        .get(companyId, runId, key) as OpDbRow | undefined
      return r ? toOp(r) : null
    },
    operations(runId) {
      return (conn.prepare(`SELECT ${OP_COLUMNS} FROM ai_run_operations WHERE company_id = ? AND run_id = ? ORDER BY created_at, key`)
        .all(companyId, runId) as OpDbRow[]).map(toOp)
    },
    insertOperation(o) {
      return conn.prepare(`INSERT OR IGNORE INTO ai_run_operations (company_id, ${OP_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, o.runId, o.key, o.fingerprint, o.kind, o.state, o.generation, o.refKind, o.refId, o.status, o.reconciledBy, o.createdAt, o.updatedAt)
        .changes === 1
    },
    updateOperation(runId, key, from, change, at, ofGeneration) {
      const sets: string[] = []
      const values: unknown[] = []
      for (const [name, value] of Object.entries(change)) {
        const column = OP_CHANGE_COLUMNS[name]
        if (!column) throw new Error(`ai_run_operations: unknown column ${name}`)
        sets.push(`${column} = ?`)
        values.push(value)
      }
      return conn.prepare(`UPDATE ai_run_operations SET ${[...sets, 'updated_at = ?'].join(', ')}
        WHERE company_id = ? AND run_id = ? AND key = ? AND state IN (SELECT value FROM json_each(?)) AND (? IS NULL OR generation = ?)`)
        .run(...values, at, companyId, runId, key, JSON.stringify(from), ofGeneration ?? null, ofGeneration ?? null).changes === 1
    },
    deleteOperation(runId, key, state, ofGeneration) {
      return conn.prepare('DELETE FROM ai_run_operations WHERE company_id = ? AND run_id = ? AND key = ? AND state = ? AND generation = ?')
        .run(companyId, runId, key, state, ofGeneration).changes === 1
    },

    appendEvent(e) {
      conn.prepare(`INSERT INTO ai_run_events (company_id, run_id, seq, at, event, generation, state_after, code)
          VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM ai_run_events WHERE company_id = ? AND run_id = ?), ?, ?, ?, ?, ?)`)
        .run(companyId, e.runId, companyId, e.runId, e.at, e.event, e.generation, e.stateAfter, e.code)
    },
    press(runId) {
      const r = conn.prepare('SELECT press_state, press_hash, press_claim, press_lease_until, pressed_by, pressed_at FROM ai_runs WHERE company_id = ? AND id = ?')
        .get(companyId, runId) as { press_state: AiRunPress['state'] | null; press_hash: string; press_claim: string; press_lease_until: string; pressed_by: string; pressed_at: string } | undefined
      return r && r.press_state ? { state: r.press_state, hash: r.press_hash, claim: r.press_claim, leaseUntil: r.press_lease_until, by: r.pressed_by, at: r.pressed_at } : null
    },
    claimPress(runId, p, nowIso) {
      return conn.prepare(`UPDATE ai_runs SET press_state = 'pressing', press_hash = ?, press_claim = ?, press_lease_until = ?, pressed_by = ?, pressed_at = ?
        WHERE company_id = ? AND id = ? AND (press_state IS NULL OR press_state != 'pressing' OR press_lease_until < ?)
          AND NOT EXISTS (SELECT 1 FROM ai_runs c WHERE c.company_id = ai_runs.company_id AND c.revises = ai_runs.id)`)
        .run(p.hash, p.claim, p.leaseUntil, p.by, p.at, companyId, runId, nowIso).changes === 1
    },
    correctionOf(runId) {
      const r = conn.prepare(`SELECT ${RUN_COLUMNS} FROM ai_runs WHERE company_id = ? AND revises = ?`).get(companyId, runId) as RunDbRow | undefined
      return r ? toRun(r) : null
    },
    runsThatMade(refKind, refId) {
      return (conn.prepare('SELECT DISTINCT run_id FROM ai_run_operations WHERE company_id = ? AND ref_id = ? AND ref_kind = ?').all(companyId, refId, refKind) as Array<{ run_id: string }>).map(r => r.run_id)
    },
    correctionLeft(runId) {
      return (conn.prepare('SELECT revise_left FROM ai_runs WHERE company_id = ? AND id = ?').get(companyId, runId) as { revise_left: string | null } | undefined)?.revise_left ?? null
    },
    setCorrectionLeft(runId, text) {
      conn.prepare('UPDATE ai_runs SET revise_left = ? WHERE company_id = ? AND id = ? AND revises IS NOT NULL').run(text, companyId, runId)
    },
    forgetCorrectionLeft(userId) {
      conn.prepare('UPDATE ai_runs SET revise_left = NULL WHERE company_id = ? AND user_id = ? AND revise_left IS NOT NULL').run(companyId, userId)
    },
    finishPress(runId, claim, state) {
      return conn.prepare(`UPDATE ai_runs SET press_state = ? WHERE company_id = ? AND id = ? AND press_state = 'pressing' AND press_claim = ?`)
        .run(state, companyId, runId, claim).changes === 1
    },
    lastEvent(runId) {
      const r = conn.prepare(`SELECT run_id, event, generation, state_after, code, at FROM ai_run_events WHERE company_id = ? AND run_id = ? ORDER BY seq DESC LIMIT 1`)
        .get(companyId, runId) as { run_id: string; event: AiRunEventRow['event']; generation: number; state_after: AiRunEventRow['stateAfter']; code: string | null; at: string } | undefined
      return r ? { runId: r.run_id, event: r.event, generation: r.generation, stateAfter: r.state_after, code: r.code, at: r.at } : null
    },
    recentEvents(runId, limit) {
      const rows = conn.prepare(`SELECT run_id, event, generation, state_after, code, at FROM ai_run_events WHERE company_id = ? AND run_id = ? ORDER BY seq DESC LIMIT ?`)
        .all(companyId, runId, limit) as Array<{ run_id: string; event: AiRunEventRow['event']; generation: number; state_after: AiRunEventRow['stateAfter']; code: string | null; at: string }>
      return rows.map(r => ({ runId: r.run_id, event: r.event, generation: r.generation, stateAfter: r.state_after, code: r.code, at: r.at }))
    },
  }
}
