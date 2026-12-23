/**
 * SQLite storage of cloud deliveries (ports/cloud-runner.ts, db/schema/cloud-deliveries.ts). One repository over every
 * company: the runner's route finds a delivery by its pass alone; every other statement names its company. State changes
 * are compare-and-set on the current state (`changes === 1`); the database's own indexes and triggers refuse a second
 * open delivery and a closed one opening again.
 */
import type Database from 'better-sqlite3'
import type { CloudDeliveryReason } from '../../../shared/core/cloud-continue'
import type { CloudDeliveryRepository, CloudDeliveryRow, CloudDeliveryState } from '../../ports/cloud-runner'

const INSERTED = 'id, occurrence_id, attempt, user_id, state, deadline_at, night, minutes, runner_id, external_start_id, pass_hash, run_token_hash, run_id, outcome_code, quota_until, reason, subject_kind, lease_id, created_at, updated_at'
const COLUMNS = `company_id, ${INSERTED}, run_generation`
type DbRow = {
  company_id: string; id: string; occurrence_id: string; attempt: number; user_id: string; state: CloudDeliveryState; deadline_at: string; night: string; minutes: number
  runner_id: string | null; external_start_id: string | null; pass_hash: string | null; run_token_hash: string | null; run_id: string | null; run_generation: number | null
  outcome_code: string | null; quota_until: string | null; reason: CloudDeliveryReason; subject_kind: 'occurrence' | 'work'; lease_id: string | null; created_at: string; updated_at: string
}
const toRow = (r: DbRow): CloudDeliveryRow => ({
  companyId: r.company_id, id: r.id, occurrenceId: r.occurrence_id, attempt: r.attempt, userId: r.user_id, state: r.state, deadlineAt: r.deadline_at,
  night: r.night, minutes: r.minutes, runnerId: r.runner_id, externalStartId: r.external_start_id, passHash: r.pass_hash, runTokenHash: r.run_token_hash,
  runId: r.run_id, runGeneration: r.run_generation, outcomeCode: r.outcome_code, quotaUntil: r.quota_until, reason: r.reason, kind: r.subject_kind, leaseId: r.lease_id, createdAt: r.created_at, updatedAt: r.updated_at,
})
const CHANGE_COLUMNS = {
  state: 'state', deadlineAt: 'deadline_at', runnerId: 'runner_id', externalStartId: 'external_start_id', passHash: 'pass_hash',
  runTokenHash: 'run_token_hash', runId: 'run_id', runGeneration: 'run_generation', outcomeCode: 'outcome_code', quotaUntil: 'quota_until',
} as const

export function sqliteCloudDeliveries(conn: Database.Database): CloudDeliveryRepository {
  const one = (sql: string, ...args: unknown[]) => {
    const r = conn.prepare(sql).get(...args) as DbRow | undefined
    return r ? toRow(r) : null
  }
  const many = (sql: string, ...args: unknown[]) => (conn.prepare(sql).all(...args) as DbRow[]).map(toRow)
  return {
    insert(row) {
      // The open index (one per occurrence) and the attempt's uniqueness say "already there" (false); any
      // other constraint (a bad state, a bad code) is a bug and throws.
      try {
        return conn.prepare(`INSERT INTO ai_cloud_deliveries (company_id, ${INSERTED}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          row.companyId, row.id, row.occurrenceId, row.attempt, row.userId, row.state, row.deadlineAt, row.night, row.minutes, row.runnerId,
          row.externalStartId, row.passHash, row.runTokenHash, row.runId, row.outcomeCode, row.quotaUntil, row.reason, row.kind ?? 'occurrence', row.leaseId ?? null, row.createdAt, row.updatedAt,
        ).changes === 1
      } catch (e) {
        if ((e as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE' || (e as { code?: string }).code === 'SQLITE_CONSTRAINT_PRIMARYKEY') return false
        throw e
      }
    },
    move(companyId, id, from, change, at) {
      const keys = (Object.keys(change) as Array<keyof typeof CHANGE_COLUMNS>).filter(k => change[k] !== undefined)
      const sets = [...keys.map(k => `${CHANGE_COLUMNS[k]} = ?`), 'updated_at = ?']
      return conn.prepare(`UPDATE ai_cloud_deliveries SET ${sets.join(', ')} WHERE company_id = ? AND id = ? AND state IN (${from.map(() => '?').join(', ')})`)
        .run(...keys.map(k => change[k]), at, companyId, id, ...from).changes === 1
    },
    byId: (companyId, id) => one(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE company_id = ? AND id = ?`, companyId, id),
    byPassHash: passHash => one(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE pass_hash = ?`, passHash),
    byRunTokenHash: hash => one(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE run_token_hash = ?`, hash),
    open: companyId => many(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE company_id = ? AND state IN ('reserved', 'started', 'claimed') ORDER BY created_at, rowid`, companyId),
    ofOccurrence: (companyId, occurrenceId) => many(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE company_id = ? AND occurrence_id = ? ORDER BY attempt`, companyId, occurrenceId),
    ofNight: (companyId, userId, night) => many(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE company_id = ? AND user_id = ? AND night = ? AND state <> 'refused'`, companyId, userId, night),
    closeUnstarted(companyId, id, state, outcomeCode, at) {
      return conn.prepare("UPDATE ai_cloud_deliveries SET state = ?, outcome_code = ?, updated_at = ? WHERE company_id = ? AND id = ? AND state = 'reserved' AND pass_hash IS NULL")
        .run(state, outcomeCode, at, companyId, id).changes === 1
    },
    issuePass(companyId, id, passHash, at) {
      return conn.prepare("UPDATE ai_cloud_deliveries SET pass_hash = ?, updated_at = ? WHERE company_id = ? AND id = ? AND state = 'reserved' AND pass_hash IS NULL")
        .run(passHash, at, companyId, id).changes === 1
    },
    quotaWaitUntil(companyId, userId) {
      return (conn.prepare('SELECT until FROM ai_cloud_quota_waits WHERE company_id = ? AND user_id = ?').get(companyId, userId) as { until: string } | undefined)?.until ?? null
    },
    byLease: (companyId, leaseId) => one(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE company_id = ? AND lease_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`, companyId, leaseId),
    openOfMember: (companyId, userId) => many(`SELECT ${COLUMNS} FROM ai_cloud_deliveries WHERE company_id = ? AND user_id = ? AND state IN ('reserved', 'started', 'claimed')`, companyId, userId),
    limits(companyId) {
      return (conn.prepare('SELECT limits FROM ai_cloud_limits WHERE company_id = ?').get(companyId) as { limits: string } | undefined)?.limits ?? null
    },
    setLimits(companyId, limits, by, at) {
      conn.prepare(`INSERT INTO ai_cloud_limits (company_id, limits, updated_by, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (company_id) DO UPDATE SET limits = excluded.limits, updated_by = excluded.updated_by, updated_at = excluded.updated_at`).run(companyId, limits, by, at)
    },
    waitForQuota(companyId, userId, until, at) {
      conn.prepare(`INSERT INTO ai_cloud_quota_waits (company_id, user_id, until, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (company_id, user_id) DO UPDATE SET until = MAX(until, excluded.until), updated_at = excluded.updated_at`).run(companyId, userId, until, at)
    },
  }
}
