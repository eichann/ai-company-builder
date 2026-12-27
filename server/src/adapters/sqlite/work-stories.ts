/** SQLite storage of 「仕事の説明」 (ports/work-stories.ts), bound to one company. */
import type Database from 'better-sqlite3'
import { storyVersionKind } from '../../../shared/core/work-story'
import type { WorkStoryRepository, WorkStoryVersionRow } from '../../ports/work-stories'

type DraftRow = { rev: number; base: number | null; story: string; updated_at: string }
type VersionRow = { version: number; kind: string; base: number | null; made_by: string; made_at: string; hash: string; story: string | null }

export function sqliteWorkStoryRepository(conn: Database.Database, companyId: string): WorkStoryRepository {
  const versions = (storyId: string, version: number | null) => (conn.prepare(
    `SELECT version, kind, base, made_by, made_at, hash, story FROM work_story_versions LEFT JOIN work_story_version_texts USING (company_id, story_id, version)
     WHERE company_id = ? AND story_id = ? AND version = COALESCE(?, version) ORDER BY version`,
  ).all(companyId, storyId, version) as VersionRow[]).map((r): WorkStoryVersionRow => ({
    storyId, version: r.version, kind: storyVersionKind(r.kind) ?? 'unknown', base: r.base, madeBy: r.made_by, madeAt: r.made_at, hash: r.hash, story: r.story,
  }))
  return {
    draftOf(storyId, userId) {
      const r = conn.prepare('SELECT rev, base, story, updated_at FROM work_story_drafts WHERE company_id = ? AND story_id = ? AND user_id = ?')
        .get(companyId, storyId, userId) as DraftRow | undefined
      return r ? { storyId, userId, rev: r.rev, base: r.base, story: r.story, updatedAt: r.updated_at } : null
    },
    saveDraft(d, seen) {
      if (seen === 0) {
        return conn.prepare('INSERT OR IGNORE INTO work_story_drafts (company_id, story_id, user_id, rev, base, story, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)')
          .run(companyId, d.storyId, d.userId, d.base, d.story, d.updatedAt).changes === 1
      }
      return conn.prepare('UPDATE work_story_drafts SET rev = rev + 1, base = ?, story = ?, updated_at = ? WHERE company_id = ? AND story_id = ? AND user_id = ? AND rev = ?')
        .run(d.base, d.story, d.updatedAt, companyId, d.storyId, d.userId, seen).changes === 1
    },
    addVersion(v) {
      if (!storyVersionKind(v.kind)) throw new Error('a version of a story of no known kind')
      return conn.transaction(() => {
        if (versions(v.storyId, v.version).length > 0) return false
        // The text first: none is taken once its line is there (db/schema/work-stories.ts).
        conn.prepare('INSERT INTO work_story_version_texts (company_id, story_id, version, story) VALUES (?, ?, ?, ?)').run(companyId, v.storyId, v.version, v.story)
        conn.prepare('INSERT INTO work_story_versions (company_id, story_id, version, kind, base, made_by, made_at, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(companyId, v.storyId, v.version, v.kind, v.base, v.madeBy, v.madeAt, v.hash)
        return true
      })()
    },
    version: (storyId, version) => versions(storyId, version)[0] ?? null,
    versions: storyId => versions(storyId, null),
    erase(storyId) {
      const drafts = conn.prepare('DELETE FROM work_story_drafts WHERE company_id = ? AND story_id = ?').run(companyId, storyId).changes
      return drafts + conn.prepare('DELETE FROM work_story_version_texts WHERE company_id = ? AND story_id = ?').run(companyId, storyId).changes
    },
    dropDraft(storyId, userId, seen) {
      return conn.prepare('DELETE FROM work_story_drafts WHERE company_id = ? AND story_id = ? AND user_id = ? AND rev = ?').run(companyId, storyId, userId, seen).changes === 1
    },
  }
}
