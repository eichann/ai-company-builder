/** SQLite storage of the kept read sends (ports/browser-read-sends.ts). */
import type Database from 'better-sqlite3'
import type { BrowserReadSendRepository, BrowserReadSendRow } from '../../ports/browser-read-sends'

const COLUMNS = 'id, company_id AS companyId, user_id AS userId, site, within_key AS withinKey, host, path, rule, shape_key AS shapeKey, created_at AS createdAt'

export function sqliteBrowserReadSendRepository(conn: Database.Database): BrowserReadSendRepository {
  return {
    add(row, cap) {
      return conn.transaction(() => {
        const same = conn.prepare(`SELECT 1 FROM browser_read_sends WHERE company_id = ? AND user_id = ? AND site = ? AND within_key = ? AND host = ? AND path = ? AND shape_key = ?`)
          .get(row.companyId, row.userId, row.site, row.withinKey, row.host, row.path, row.shapeKey)
        if (same) return 'kept' as const
        const { n } = conn.prepare('SELECT COUNT(*) AS n FROM browser_read_sends WHERE company_id = ? AND user_id = ? AND site = ?')
          .get(row.companyId, row.userId, row.site) as { n: number }
        if (n >= cap) return 'full' as const
        conn.prepare(`INSERT INTO browser_read_sends (id, company_id, user_id, site, within_key, host, path, rule, shape_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(row.id, row.companyId, row.userId, row.site, row.withinKey, row.host, row.path, row.rule, row.shapeKey, row.createdAt)
        return 'added' as const
      })()
    },
    ofMember(companyId, userId) {
      return conn.prepare(`SELECT ${COLUMNS} FROM browser_read_sends WHERE company_id = ? AND user_id = ? ORDER BY created_at, rowid`).all(companyId, userId) as BrowserReadSendRow[]
    },
    ofCompany(companyId) {
      return conn.prepare(`SELECT ${COLUMNS} FROM browser_read_sends WHERE company_id = ? ORDER BY created_at, rowid`).all(companyId) as BrowserReadSendRow[]
    },
    byId(companyId, id) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM browser_read_sends WHERE company_id = ? AND id = ?`).get(companyId, id) as BrowserReadSendRow | undefined) ?? null
    },
    remove(companyId, id) {
      conn.prepare('DELETE FROM browser_read_sends WHERE company_id = ? AND id = ?').run(companyId, id)
    },
    forgetOfMember(companyId, userId, site) {
      conn.prepare('DELETE FROM browser_read_sends WHERE company_id = ? AND user_id = ? AND site = ?').run(companyId, userId, site)
    },
    forget(companyId, sites, hosts) {
      const bySite = conn.prepare('DELETE FROM browser_read_sends WHERE company_id = ? AND site = ?')
      const byHost = conn.prepare('DELETE FROM browser_read_sends WHERE company_id = ? AND host = ?')
      for (const site of sites) bySite.run(companyId, site)
      for (const host of hosts) byHost.run(companyId, host)
    },
  }
}
