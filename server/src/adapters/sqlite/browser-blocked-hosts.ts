/** SQLite storage of the refused 「外部の読み込み先」 (ports/browser-blocked-hosts.ts). */
import type Database from 'better-sqlite3'
import type { BrowserBlockedHostRepository, BrowserBlockedHostRow } from '../../ports/browser-blocked-hosts'

type Row = { site: string; host: string; kind: 'script' | 'part'; first_seen_at: string; first_seen_by: string; last_seen_at: string; seen_count: number; decision: 'added' | 'declined' | null }
const toRow = (r: Row): BrowserBlockedHostRow => ({
  site: r.site, host: r.host, kind: r.kind, firstSeenAt: r.first_seen_at, firstSeenBy: r.first_seen_by, lastSeenAt: r.last_seen_at, seenCount: r.seen_count, decision: r.decision,
})
const COLUMNS = 'site, host, kind, first_seen_at, first_seen_by, last_seen_at, seen_count, decision'

export function sqliteBrowserBlockedHostRepository(conn: Database.Database): BrowserBlockedHostRepository {
  return {
    seen(companyId, site, found, by, at, waitingCap) {
      return conn.transaction(() => {
        const asked: string[] = []
        for (const { host, kind } of found) {
          const r = conn.prepare(`SELECT ${COLUMNS} FROM browser_blocked_hosts WHERE company_id = ? AND site = ? AND host = ?`).get(companyId, site, host) as Row | undefined
          if (r) {
            // A picture host now seen loading a program: a program needs its own yes (an `added` row waits again).
            const upgrade = kind === 'script' && r.kind === 'part'
            const askAgain = upgrade && r.decision === 'added'
            conn.prepare(`
              UPDATE browser_blocked_hosts SET last_seen_at = ?, seen_count = seen_count + 1, kind = ?,
                decision = CASE WHEN ? THEN NULL ELSE decision END,
                decided_at = CASE WHEN ? THEN NULL ELSE decided_at END,
                decided_by = CASE WHEN ? THEN NULL ELSE decided_by END
              WHERE company_id = ? AND site = ? AND host = ?
            `).run(at, upgrade ? 'script' : r.kind, askAgain ? 1 : 0, askAgain ? 1 : 0, askAgain ? 1 : 0, companyId, site, host)
            if (askAgain) asked.push(host)
            continue
          }
          const waitingNow = conn.prepare('SELECT COUNT(*) FROM browser_blocked_hosts WHERE company_id = ? AND site = ? AND decision IS NULL').pluck().get(companyId, site) as number
          if (waitingNow >= waitingCap) continue
          conn.prepare(`
            INSERT INTO browser_blocked_hosts (company_id, site, host, kind, first_seen_at, first_seen_by, last_seen_at, seen_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1)
          `).run(companyId, site, host, kind, at, by, at)
          asked.push(host)
        }
        return asked
      })()
    },
    waiting(companyId) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM browser_blocked_hosts WHERE company_id = ? AND decision IS NULL ORDER BY site, first_seen_at, host`)
        .all(companyId) as Row[]).map(toRow)
    },
    get(companyId, site, host) {
      const r = conn.prepare(`SELECT ${COLUMNS} FROM browser_blocked_hosts WHERE company_id = ? AND site = ? AND host = ?`).get(companyId, site, host) as Row | undefined
      return r ? toRow(r) : null
    },
    decide(companyId, site, host, kind, decision, by, at) {
      return conn.prepare(`
        UPDATE browser_blocked_hosts SET decision = ?, decided_at = ?, decided_by = ?
        WHERE company_id = ? AND site = ? AND host = ? AND kind = ? AND decision IS NULL
      `).run(decision, at, by, companyId, site, host, kind).changes === 1
    },
  }
}
