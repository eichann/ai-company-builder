/**
 * SQLite storage of each member's list of calendars to read (ports/calendar-picks.ts), limited to one company: every
 * statement binds `company_id = ?`. The table is made by db/schema/connectors.ts.
 */
import type Database from 'better-sqlite3'
import type { CalendarPickRepository } from '../../ports/calendar-picks'

export function sqliteCalendarPickRepository(conn: Database.Database, companyId: string): CalendarPickRepository {
  return {
    list(userId) {
      return (conn.prepare('SELECT calendar, added_at FROM calendar_picks WHERE company_id = ? AND user_id = ? ORDER BY added_at, calendar')
        .all(companyId, userId) as Array<{ calendar: string; added_at: string }>).map(r => ({ calendar: r.calendar, addedAt: r.added_at }))
    },
    add(userId, calendar, at) {
      conn.prepare('INSERT INTO calendar_picks (company_id, user_id, calendar, added_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING')
        .run(companyId, userId, calendar, at)
    },
    remove(userId, calendar) {
      return conn.prepare('DELETE FROM calendar_picks WHERE company_id = ? AND user_id = ? AND calendar = ?').run(companyId, userId, calendar).changes > 0
    },
    forgetMember(userId) {
      conn.prepare('DELETE FROM calendar_picks WHERE company_id = ? AND user_id = ?').run(companyId, userId)
    },
  }
}
