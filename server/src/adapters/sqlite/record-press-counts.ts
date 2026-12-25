/** The ledger's half of ports/press-counts.ts: SELECTs only, the people counted inside the statement. */
import type Database from 'better-sqlite3'
import type { ScreenPressCounts } from '../../ports/press-counts'

export function sqliteScreenPressCounts(conn: Database.Database): ScreenPressCounts {
  return {
    screens(companyId, since) {
      // `origin`: a migration's, the system's or a restored row is nobody's press.
      const rows = conn.prepare(`
        SELECT json_extract(l.via, '$.plugin') AS plugin, r.type AS type, l.action AS action,
          COUNT(*) AS count, COUNT(DISTINCT l.actor_id) AS people,
          COUNT(CASE WHEN l.proposed_by = 'ai' THEN 1 END) AS proposed,
          COUNT(DISTINCT CASE WHEN l.proposed_by = 'ai' THEN l.actor_id END) AS proposed_people
        FROM record_ledger l JOIN records r ON r.company_id = l.company_id AND r.id = l.record_id
        WHERE l.company_id = ? AND l.at >= ? AND l.actor_kind = 'human' AND l.origin IS NULL AND r.personal_owner IS NULL
        GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`).all(companyId, since) as Array<{
        plugin: string | null; type: string; action: string; count: number; people: number; proposed: number; proposed_people: number
      }>
      return rows.map(r => ({
        plugin: r.plugin, type: r.type, action: r.action, count: r.count, people: r.people,
        onProposal: { count: r.proposed, people: r.proposed_people },
      }))
    },
  }
}
