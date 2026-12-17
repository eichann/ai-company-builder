/**
 * SQLite storage of who reads a sent mail (ports/mail-visibility.ts), limited to one company: every statement binds
 * `company_id = ?`. The table is made by db/schema/outbound-mail.ts. A stored value that is not a level reads as none
 * (the default, the narrower side).
 */
import type Database from 'better-sqlite3'
import { isMailVisibility } from '../../../shared/core/mail-visibility'
import type { MailVisibilityRepository } from '../../ports/mail-visibility'

export function sqliteMailVisibilityRepository(conn: Database.Database, companyId: string): MailVisibilityRepository {
  return {
    get() {
      const r = conn.prepare('SELECT level, updated_at, updated_by FROM mail_visibility_settings WHERE company_id = ?')
        .get(companyId) as { level: string; updated_at: string; updated_by: string } | undefined
      return r && isMailVisibility(r.level) ? { level: r.level, updatedAt: r.updated_at, updatedBy: r.updated_by } : null
    },
    save(stored) {
      conn.prepare(`
        INSERT INTO mail_visibility_settings (company_id, level, updated_at, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(company_id) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at, updated_by = excluded.updated_by
      `).run(companyId, stored.level, stored.updatedAt, stored.updatedBy)
    },
  }
}
