/**
 * SQLite storage of 「会社で使えるようにする」 requests (ports/browser-skill-requests.ts), bound to one company — built only
 * by the company handle (adapters/sqlite/company-data.ts). Every state move is a compare-and-set on the state it leaves.
 */
import type Database from 'better-sqlite3'
import type { BrowserSkillRequestRepository, BrowserSkillRequestRow } from '../../ports/browser-skill-requests'

type DbRow = {
  id: string; user_id: string; draft_id: string; name: string; domain: string; declaration: string; steps: string; version: string
  state: BrowserSkillRequestRow['state']; requested_at: string; writing_at: string | null; decided_by: string | null; decided_at: string | null
  mode: BrowserSkillRequestRow['mode']; closed_at: string | null; stopped: string | null
}
const COLUMNS = 'id, user_id, draft_id, name, domain, declaration, steps, version, state, requested_at, writing_at, decided_by, decided_at, mode, closed_at, stopped'
const toRow = (r: DbRow): BrowserSkillRequestRow => ({
  id: r.id, userId: r.user_id, draftId: r.draft_id, name: r.name, domain: r.domain, declaration: r.declaration, steps: r.steps,
  version: r.version, state: r.state, requestedAt: r.requested_at, writingAt: r.writing_at, decidedBy: r.decided_by,
  decidedAt: r.decided_at, mode: r.mode, closedAt: r.closed_at, stopped: r.stopped === null ? null : JSON.parse(r.stopped) as BrowserSkillRequestRow['stopped'],
})

export function sqliteBrowserSkillRequestRepository(conn: Database.Database, companyId: string): BrowserSkillRequestRepository {
  return {
    insert(row) {
      conn.prepare(`INSERT INTO browser_skill_requests (company_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        companyId, row.id, row.userId, row.draftId, row.name, row.domain, row.declaration, row.steps, row.version, row.state,
        row.requestedAt, row.writingAt, row.decidedBy, row.decidedAt, row.mode, row.closedAt,
        row.stopped === null ? null : JSON.stringify(row.stopped),
      )
    },
    byId(id) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM browser_skill_requests WHERE company_id = ? AND id = ?`).get(companyId, id) as DbRow | undefined
      return r ? toRow(r) : null
    },
    list(limit, userId) {
      const rows = userId === undefined
        ? conn.prepare(`SELECT ${COLUMNS} FROM browser_skill_requests WHERE company_id = ? ORDER BY state IN ('pending', 'writing') DESC, requested_at DESC, rowid DESC LIMIT ?`).all(companyId, limit)
        : conn.prepare(`SELECT ${COLUMNS} FROM browser_skill_requests WHERE company_id = ? AND user_id = ? ORDER BY state IN ('pending', 'writing') DESC, requested_at DESC, rowid DESC LIMIT ?`).all(companyId, userId, limit)
      return (rows as DbRow[]).map(toRow)
    },
    decidedOf(userId, draftIds) {
      if (draftIds.length === 0) return []
      const rows = conn.prepare(`SELECT ${COLUMNS} FROM browser_skill_requests WHERE company_id = ? AND user_id = ? AND state IN ('approved', 'declined')
        AND draft_id IN (SELECT value FROM json_each(?)) ORDER BY decided_at ASC, rowid ASC`)
        .all(companyId, userId, JSON.stringify(draftIds)) as DbRow[]
      return rows.map(toRow)
    },
    openOf(userId, name) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM browser_skill_requests WHERE company_id = ? AND user_id = ? AND name = ? AND state IN ('pending', 'writing')`)
        .get(companyId, userId, name) as DbRow | undefined
      return r ? toRow(r) : null
    },
    openCount(userId) {
      return (conn.prepare("SELECT COUNT(*) AS n FROM browser_skill_requests WHERE company_id = ? AND user_id = ? AND state IN ('pending', 'writing')")
        .get(companyId, userId) as { n: number }).n
    },
    replace(id, at) {
      return conn.prepare("UPDATE browser_skill_requests SET state = 'replaced', closed_at = ? WHERE company_id = ? AND id = ? AND state = 'pending'").run(at, companyId, id).changes === 1
    },
    claim(id, at, staleBefore) {
      return conn.prepare(`UPDATE browser_skill_requests SET state = 'writing', writing_at = ?
        WHERE company_id = ? AND id = ? AND (state = 'pending' OR (state = 'writing' AND writing_at < ?))`).run(at, companyId, id, staleBefore).changes === 1
    },
    release(id, writingAt) {
      return conn.prepare("UPDATE browser_skill_requests SET state = 'pending', writing_at = NULL WHERE company_id = ? AND id = ? AND state = 'writing' AND writing_at = ?")
        .run(companyId, id, writingAt).changes === 1
    },
    approve(id, writingAt, by, at, mode) {
      return conn.prepare(`UPDATE browser_skill_requests SET state = 'approved', writing_at = NULL, decided_by = ?, decided_at = ?, mode = ?, closed_at = ?
        WHERE company_id = ? AND id = ? AND state = 'writing' AND writing_at = ?`).run(by, at, mode, at, companyId, id, writingAt).changes === 1
    },
    decline(id, by, at) {
      return conn.prepare("UPDATE browser_skill_requests SET state = 'declined', decided_by = ?, decided_at = ?, closed_at = ? WHERE company_id = ? AND id = ? AND state = 'pending'")
        .run(by, at, at, companyId, id).changes === 1
    },
    clearClosedTexts(closedBefore) {
      return conn.prepare(`UPDATE browser_skill_requests SET declaration = '', steps = ''
        WHERE company_id = ? AND state IN ('declined', 'replaced') AND closed_at < ? AND (declaration != '' OR steps != '')`).run(companyId, closedBefore).changes
    },
  }
}
