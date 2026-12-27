/** SQLite storage of the drafts of 「仕事の説明」 (ports/work-story-drafts.ts), bound to one company. */
import type Database from 'better-sqlite3'
import type { WorkStoryDraftRepository } from '../../ports/work-story-drafts'

type Row = { rev: number; base: number | null; body: string; updated_at: string }

export function sqliteWorkStoryDraftRepository(conn: Database.Database, companyId: string): WorkStoryDraftRepository {
  return {
    of(storyId, userId) {
      const r = conn.prepare('SELECT rev, base, body, updated_at FROM work_story_drafts WHERE company_id = ? AND story_id = ? AND user_id = ?')
        .get(companyId, storyId, userId) as Row | undefined
      return r ? { storyId, userId, rev: r.rev, base: r.base, body: r.body, updatedAt: r.updated_at } : null
    },
    save(d, seen) {
      if (seen === 0) {
        return conn.prepare('INSERT OR IGNORE INTO work_story_drafts (company_id, story_id, user_id, rev, base, body, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)')
          .run(companyId, d.storyId, d.userId, d.base, d.body, d.updatedAt).changes === 1
      }
      return conn.prepare('UPDATE work_story_drafts SET rev = rev + 1, base = ?, body = ?, updated_at = ? WHERE company_id = ? AND story_id = ? AND user_id = ? AND rev = ?')
        .run(d.base, d.body, d.updatedAt, companyId, d.storyId, d.userId, seen).changes === 1
    },
    erase(storyId) {
      conn.prepare('DELETE FROM work_story_drafts WHERE company_id = ? AND story_id = ?').run(companyId, storyId)
    },
  }
}
