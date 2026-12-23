/**
 * SQLite storage of 「OK を省く」 (ports/ok-waivers.ts), bound to one company — built only by the company handle
 * (adapters/sqlite/company-data.ts), every statement limited to `companyId`. The triggers of db/schema/ok-waivers.ts keep
 * a waiver unrewritten and a use with its waiver.
 */
import type Database from 'better-sqlite3'
import type { OkWaiverEndReason, OkWaiverRepository, OkWaiverRow, OkWaiverUseRow } from '../../ports/ok-waivers'

type WRow = {
  id: string; type: string; rule: string; rule_hash: string; bounds: string; per_day: number; shown: string; granted_by: string; granted_at: string
  granted_how: OkWaiverRow['grantedHow']; replaces: string | null; ended_at: string | null; ended_by: string | null; end_reason: string | null
}
const toWaiver = (r: WRow): OkWaiverRow => ({
  id: r.id, type: r.type, rule: r.rule, ruleHash: r.rule_hash, bounds: r.bounds, perDay: r.per_day, shown: r.shown, grantedBy: r.granted_by,
  grantedAt: r.granted_at, grantedHow: r.granted_how, replaces: r.replaces, endedAt: r.ended_at, endedBy: r.ended_by, endReason: r.end_reason,
})
type URow = {
  waiver_id: string; type: string; rule: string; granted_by: string; record_id: string; record_version: number; day: string; at: string
  undone_at: string | null; undone_by: string | null
}
const toUse = (r: URow): OkWaiverUseRow => ({
  waiverId: r.waiver_id, type: r.type, rule: r.rule, grantedBy: r.granted_by, recordId: r.record_id, recordVersion: r.record_version, day: r.day,
  at: r.at, undoneAt: r.undone_at, undoneBy: r.undone_by,
})
const U_COLUMNS = 'waiver_id, type, rule, granted_by, record_id, record_version, day, at, undone_at, undone_by'
const W_COLUMNS = 'id, type, rule, rule_hash, bounds, per_day, shown, granted_by, granted_at, granted_how, replaces, ended_at, ended_by, end_reason'


export function sqliteOkWaiverRepository(conn: Database.Database, companyId: string): OkWaiverRepository {
  return {
    live(type, rule) {
      return (conn.prepare(`SELECT ${W_COLUMNS} FROM ok_waivers WHERE company_id = ? AND type = ? AND rule = ? AND ended_at IS NULL ORDER BY granted_at, id`)
        .all(companyId, type, rule) as WRow[]).map(toWaiver)
    },
    byId(id) {
      const r = conn.prepare(`SELECT ${W_COLUMNS} FROM ok_waivers WHERE company_id = ? AND id = ?`).get(companyId, id) as WRow | undefined
      return r ? toWaiver(r) : null
    },
    insert(w) {
      try {
        conn.prepare(`INSERT INTO ok_waivers (id, company_id, type, rule, rule_hash, bounds, per_day, shown, granted_by, granted_at, granted_how, replaces)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(w.id, companyId, w.type, w.rule, w.ruleHash, w.bounds, w.perDay, w.shown, w.grantedBy, w.grantedAt, w.grantedHow, w.replaces)
        return true
      } catch (e) {
        if ((e as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE') return false
        throw e
      }
    },
    end(id, by, reason: OkWaiverEndReason, at) {
      return conn.prepare('UPDATE ok_waivers SET ended_at = ?, ended_by = ?, end_reason = ? WHERE company_id = ? AND id = ? AND ended_at IS NULL')
        .run(at, by, reason, companyId, id).changes === 1
    },
    usedOn(type, rule, grantedBy, day) {
      return (conn.prepare('SELECT COUNT(*) AS n FROM ok_waiver_uses WHERE company_id = ? AND type = ? AND rule = ? AND granted_by = ? AND day = ?')
        .get(companyId, type, rule, grantedBy, day) as { n: number }).n
    },
    recordUse(u) {
      conn.prepare(`INSERT INTO ok_waiver_uses (company_id, waiver_id, type, rule, granted_by, record_id, record_version, day, at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, u.waiverId, u.type, u.rule, u.grantedBy, u.recordId, u.recordVersion, u.day, u.at)
    },
    declined(type, rule, userId) {
      const r = conn.prepare('SELECT declined_at, count FROM ok_waiver_declines WHERE company_id = ? AND type = ? AND rule = ? AND user_id = ?')
        .get(companyId, type, rule, userId) as { declined_at: string; count: number } | undefined
      return r ? { at: r.declined_at, count: r.count } : null
    },
    decline(type, rule, userId, at, count) {
      conn.prepare(`INSERT INTO ok_waiver_declines (company_id, type, rule, user_id, declined_at, count) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(company_id, type, rule, user_id) DO UPDATE SET declined_at = excluded.declined_at, count = excluded.count`)
        .run(companyId, type, rule, userId, at, count)
    },
    liveAll() {
      return (conn.prepare(`SELECT ${W_COLUMNS} FROM ok_waivers WHERE company_id = ? AND ended_at IS NULL ORDER BY granted_at, id`).all(companyId) as WRow[]).map(toWaiver)
    },
    endedSince(since) {
      return (conn.prepare(`SELECT ${W_COLUMNS} FROM ok_waivers WHERE company_id = ? AND ended_at IS NOT NULL AND ended_at >= ? ORDER BY ended_at, id`)
        .all(companyId, since) as WRow[]).map(toWaiver)
    },
    givenBy(userId, since) {
      return (conn.prepare(`SELECT ${W_COLUMNS} FROM ok_waivers WHERE company_id = ? AND granted_by = ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY granted_at DESC, id`)
        .all(companyId, userId, since) as WRow[]).map(toWaiver)
    },
    usesOf(recordId, version) {
      return (conn.prepare(`SELECT ${U_COLUMNS} FROM ok_waiver_uses WHERE company_id = ? AND record_id = ? AND record_version = ?`)
        .all(companyId, recordId, version) as URow[]).map(toUse)
    },
    usesOfWaiver(waiverId, since, limit) {
      return (conn.prepare(`SELECT ${U_COLUMNS} FROM ok_waiver_uses WHERE company_id = ? AND waiver_id = ? AND at >= ? ORDER BY at DESC, record_id DESC LIMIT ?`)
        .all(companyId, waiverId, since, limit) as URow[]).map(toUse)
    },
    usesOnDay(day, limit) {
      return (conn.prepare(`SELECT ${U_COLUMNS} FROM ok_waiver_uses WHERE company_id = ? AND day = ? ORDER BY at, record_id LIMIT ?`)
        .all(companyId, day, limit) as URow[]).map(toUse)
    },
    markUndone(recordId, version, by, at) {
      const rows = (conn.prepare(`SELECT ${U_COLUMNS} FROM ok_waiver_uses WHERE company_id = ? AND record_id = ? AND record_version = ? AND undone_at IS NULL`)
        .all(companyId, recordId, version) as URow[]).map(toUse)
      if (rows.length === 0) return []
      conn.prepare('UPDATE ok_waiver_uses SET undone_at = ?, undone_by = ? WHERE company_id = ? AND record_id = ? AND record_version = ? AND undone_at IS NULL')
        .run(at, by, companyId, recordId, version)
      return rows.map(r => ({ ...r, undoneAt: at, undoneBy: by }))
    },
    undoneSince(waiverId, since) {
      return (conn.prepare('SELECT COUNT(*) AS n FROM ok_waiver_uses WHERE company_id = ? AND waiver_id = ? AND undone_at IS NOT NULL AND undone_at >= ?')
        .get(companyId, waiverId, since) as { n: number }).n
    },
  }
}
