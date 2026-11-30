/**
 * SQLite storage of とまりの数 (ports/tomari-counts.ts, db/schema/tomari.ts), limited to one company: every statement
 * binds `company_id = ?`.
 */
import type Database from 'better-sqlite3'
import { TOMARI_REPORTED } from '../../../shared/core/tomari-counts'
import type { TomariCountRepository, TomariDailyCountRow } from '../../ports/tomari-counts'

export function sqliteTomariCountRepository(conn: Database.Database, companyId: string): TomariCountRepository {
  return {
    report(userId, day, counts, keepFrom) {
      return conn.transaction((): boolean => {
        conn.prepare('DELETE FROM tomari_daily_reports WHERE company_id = ? AND day < ?').run(companyId, keepFrom)
        const taken = conn.prepare('INSERT INTO tomari_daily_reports (company_id, day, user_id) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
          .run(companyId, day, userId).changes
        if (taken !== 1) return false
        const add = conn.prepare(`INSERT INTO tomari_daily_counts (company_id, day, metric, count, members) VALUES (?, ?, ?, ?, 1)
            ON CONFLICT(company_id, day, metric) DO UPDATE SET count = count + excluded.count, members = members + 1`)
        add.run(companyId, day, TOMARI_REPORTED, 1)
        for (const c of counts) if (c.count > 0) add.run(companyId, day, c.metric, c.count)
        return true
      })()
    },
    dailyCounts(from, to) {
      return conn.prepare(`SELECT day, metric, count, members FROM tomari_daily_counts
          WHERE company_id = ? AND day >= ? AND day <= ? ORDER BY day, metric`).all(companyId, from, to) as TomariDailyCountRow[]
    },
  }
}
