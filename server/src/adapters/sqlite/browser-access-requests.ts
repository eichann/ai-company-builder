/**
 * SQLite storage of 「サイトを使えるようにする」 requests (ports/browser-access-requests.ts), bound to one company — built only
 * by the company handle (adapters/sqlite/company-data.ts).
 */
import type Database from 'better-sqlite3'
import type { BrowserAccessRequestRepository, BrowserAccessRequestRow } from '../../ports/browser-access-requests'

type DbRow = {
  id: string; user_id: string; sites: string; device_id: string; content: string; state: BrowserAccessRequestRow['state']
  requested_at: string; decided_by: string | null; decided_at: string | null
}
const COLUMNS = 'id, user_id, sites, device_id, content, state, requested_at, decided_by, decided_at'
const toRow = (r: DbRow): BrowserAccessRequestRow => ({
  id: r.id, userId: r.user_id, sites: JSON.parse(r.sites) as BrowserAccessRequestRow['sites'], deviceId: r.device_id, content: r.content,
  state: r.state, requestedAt: r.requested_at, decidedBy: r.decided_by, decidedAt: r.decided_at,
})

export function sqliteBrowserAccessRequestRepository(conn: Database.Database, companyId: string): BrowserAccessRequestRepository {
  return {
    insert(row) {
      conn.prepare(`INSERT INTO browser_access_requests (company_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.id, row.userId, JSON.stringify(row.sites), row.deviceId, row.content, row.state, row.requestedAt, row.decidedBy, row.decidedAt)
    },
    byId(id) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM browser_access_requests WHERE company_id = ? AND id = ?`).get(companyId, id) as DbRow | undefined
      return r ? toRow(r) : null
    },
    list(limit, userId) {
      const rows = userId === undefined
        ? conn.prepare(`SELECT ${COLUMNS} FROM browser_access_requests WHERE company_id = ? ORDER BY state = 'pending' DESC, requested_at DESC, rowid DESC LIMIT ?`).all(companyId, limit)
        : conn.prepare(`SELECT ${COLUMNS} FROM browser_access_requests WHERE company_id = ? AND user_id = ? ORDER BY state = 'pending' DESC, requested_at DESC, rowid DESC LIMIT ?`).all(companyId, userId, limit)
      return (rows as DbRow[]).map(toRow)
    },
    decide(id, state, by, at) {
      return conn.prepare("UPDATE browser_access_requests SET state = ?, decided_by = ?, decided_at = ? WHERE company_id = ? AND id = ? AND state = 'pending'")
        .run(state, by, at, companyId, id).changes === 1
    },
  }
}
