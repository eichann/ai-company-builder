/** SQLite storage of 見守り (ports/site-watches.ts), built only by the company handle, every statement limited to `companyId`. */
import type Database from 'better-sqlite3'
import type { SiteWatchEventRow, SiteWatchRepository, SiteWatchRow } from '../../ports/site-watches'

type Row = Omit<SiteWatchRow, 'keys'> & { keys: string | null }
const toRow = (r: Row): SiteWatchRow => ({ ...r, keys: r.keys === null ? null : JSON.parse(r.keys) as string[] })
const COLUMNS = `id, user_id AS userId, press_id AS pressId, record_id AS recordId, title, until_text AS until, site, keys, due, created_at AS createdAt,
  look_id AS lookId, look_started_at AS lookStartedAt, checked_at AS checkedAt, last_state AS lastState, last_said AS lastSaid, unsure_count AS unsureCount,
  next_at AS nextAt, ended_at AS endedAt, end_reason AS endReason`

export function sqliteSiteWatchRepository(conn: Database.Database, companyId: string): SiteWatchRepository {
  const one = (r: unknown) => (r ? toRow(r as Row) : null)
  const many = (r: unknown[]) => (r as Row[]).map(toRow)
  return {
    insert(row) {
      return conn.prepare(`INSERT INTO site_watches (id, company_id, user_id, press_id, record_id, title, until_text, site, keys, thing_key, due, created_at, next_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .run(row.id, companyId, row.userId, row.pressId, row.recordId, row.title, row.until, row.site, JSON.stringify(row.keys), row.thingKey, row.due, row.at, row.at).changes === 1
    },
    byId: id => one(conn.prepare(`SELECT ${COLUMNS} FROM site_watches WHERE company_id = ? AND id = ?`).get(companyId, id)),
    byPress: (userId, pressId) => one(conn.prepare(`SELECT ${COLUMNS} FROM site_watches WHERE company_id = ? AND user_id = ? AND press_id = ?`).get(companyId, userId, pressId)),
    recentOf: (userId, endedSince) => many(conn.prepare(`SELECT ${COLUMNS} FROM site_watches WHERE company_id = ? AND user_id = ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY created_at DESC, id`)
      .all(companyId, userId, endedSince)),
    liveOf: userId => many(conn.prepare(`SELECT ${COLUMNS} FROM site_watches WHERE company_id = ? AND user_id = ? AND ended_at IS NULL ORDER BY created_at, id`).all(companyId, userId)),
    sameThing: (userId, site, thingKey) => conn.prepare('SELECT 1 FROM site_watches WHERE company_id = ? AND user_id = ? AND site = ? AND thing_key = ? AND ended_at IS NULL')
      .get(companyId, userId, site, thingKey) !== undefined,
    live: (after, limit) => many(conn.prepare(`SELECT ${COLUMNS} FROM site_watches WHERE company_id = ? AND ended_at IS NULL AND id > ? ORDER BY id LIMIT ?`).all(companyId, after, limit)),
    startLook: (id, lookId, at) => conn.prepare('UPDATE site_watches SET look_id = ?, look_started_at = ? WHERE company_id = ? AND id = ? AND ended_at IS NULL')
      .run(lookId, at, companyId, id).changes === 1,
    answer: (id, lookId, seen) => conn.prepare(`UPDATE site_watches SET look_id = NULL, look_started_at = NULL, checked_at = ?, last_state = ?, last_said = ?, unsure_count = ?, next_at = ?
        WHERE company_id = ? AND id = ? AND look_id = ? AND ended_at IS NULL`)
      .run(seen.at, seen.state, seen.said, seen.unsureCount, seen.nextAt, companyId, id, lookId).changes === 1,
    end: (id, reason, at) => conn.prepare('UPDATE site_watches SET ended_at = ?, end_reason = ?, look_id = NULL, look_started_at = NULL WHERE company_id = ? AND id = ? AND ended_at IS NULL')
      .run(at, reason, companyId, id).changes === 1,
    addEvent(id, kind, at) {
      return (conn.prepare(`INSERT INTO site_watch_events (company_id, watch_id, seq, kind, at)
          SELECT ?, ?, 1 + COALESCE((SELECT MAX(seq) FROM site_watch_events WHERE company_id = ? AND watch_id = ?), 0), ?, ? RETURNING seq`)
        .get(companyId, id, companyId, id, kind, at) as { seq: number }).seq
    },
    events: id => conn.prepare('SELECT seq, kind, at FROM site_watch_events WHERE company_id = ? AND watch_id = ? ORDER BY seq').all(companyId, id) as SiteWatchEventRow[],
    clearContent(before) {
      conn.prepare(`UPDATE site_watches SET title = NULL, until_text = NULL, site = NULL, keys = NULL, thing_key = NULL, last_said = NULL
          WHERE company_id = ? AND ended_at < ? AND title IS NOT NULL`).run(companyId, before)
    },
  }
}
