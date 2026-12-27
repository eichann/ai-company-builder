/** SQLite storage of 「仕事の説明」 (ports/work-stories.ts), bound to one company. */
import type Database from 'better-sqlite3'
import { storyVersionKind } from '../../../shared/core/work-story'
import type { WorkStoryRepository, WorkStoryVersionLine } from '../../ports/work-stories'

/** A draft its writer cleared away: no text, only how far its `rev` had come, so that an older screen never matches a later draft. */
const FORGOTTEN = ''

type DraftRow = { rev: number; base: number | null; story: string; updated_at: string }
type LineRow = { version: number; kind: string; base: number | null; made_by: string; made_at: string; hash: string; has_text: number }

export function sqliteWorkStoryRepository(conn: Database.Database, companyId: string): WorkStoryRepository {
  const lines = (storyId: string, version: number | null) => (conn.prepare(
    `SELECT version, kind, base, made_by, made_at, hash,
       EXISTS (SELECT 1 FROM work_story_version_texts t WHERE t.company_id = v.company_id AND t.story_id = v.story_id AND t.version = v.version) AS has_text
     FROM work_story_versions v WHERE company_id = ? AND story_id = ? AND version = COALESCE(?, version) ORDER BY version`,
  ).all(companyId, storyId, version) as LineRow[]).map((r): WorkStoryVersionLine => ({
    storyId, version: r.version, kind: storyVersionKind(r.kind) ?? 'unknown', base: r.base, madeBy: r.made_by, madeAt: r.made_at, hash: r.hash, erased: r.has_text === 0,
  }))
  return {
    draftOf(storyId, userId) {
      const r = conn.prepare('SELECT rev, base, story, updated_at FROM work_story_drafts WHERE company_id = ? AND story_id = ? AND user_id = ? AND story <> ?')
        .get(companyId, storyId, userId, FORGOTTEN) as DraftRow | undefined
      return r ? { storyId, userId, rev: r.rev, base: r.base, story: r.story, updatedAt: r.updated_at } : null
    },
    saveDraft(d, seen) {
      if (seen === 0) {
        const made = conn.prepare(`INSERT INTO work_story_drafts (company_id, story_id, user_id, rev, base, story, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)
          ON CONFLICT (company_id, story_id, user_id) DO UPDATE SET rev = rev + 1, base = excluded.base, story = excluded.story, updated_at = excluded.updated_at WHERE story = ? RETURNING rev`)
          .get(companyId, d.storyId, d.userId, d.base, d.story, d.updatedAt, FORGOTTEN) as { rev: number } | undefined
        return made?.rev ?? null
      }
      return conn.prepare('UPDATE work_story_drafts SET rev = rev + 1, base = ?, story = ?, updated_at = ? WHERE company_id = ? AND story_id = ? AND user_id = ? AND rev = ? AND story <> ?')
        .run(d.base, d.story, d.updatedAt, companyId, d.storyId, d.userId, seen, FORGOTTEN).changes === 1 ? seen + 1 : null
    },
    addVersion(v) {
      if (!storyVersionKind(v.kind)) throw new Error('a version of a story of no known kind')
      return conn.transaction(() => {
        if (lines(v.storyId, v.version).length > 0) return false
        // The text first: none is taken once its line is there (db/schema/work-stories.ts).
        conn.prepare('INSERT INTO work_story_version_texts (company_id, story_id, version, story) VALUES (?, ?, ?, ?)').run(companyId, v.storyId, v.version, v.story)
        conn.prepare('INSERT INTO work_story_versions (company_id, story_id, version, kind, base, made_by, made_at, hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(companyId, v.storyId, v.version, v.kind, v.base, v.madeBy, v.madeAt, v.hash)
        return true
      })()
    },
    version(storyId, version) {
      const [line] = lines(storyId, version)
      const text = line && conn.prepare('SELECT story FROM work_story_version_texts WHERE company_id = ? AND story_id = ? AND version = ?').get(companyId, storyId, version) as { story: string } | undefined
      return line ? { ...line, story: text?.story ?? null } : null
    },
    versions: storyId => lines(storyId, null),
    erase(storyId) {
      const drafts = conn.prepare('DELETE FROM work_story_drafts WHERE company_id = ? AND story_id = ? RETURNING story').all(companyId, storyId).filter(d => (d as { story: string }).story !== FORGOTTEN).length
      return drafts + conn.prepare('DELETE FROM work_story_version_texts WHERE company_id = ? AND story_id = ?').run(companyId, storyId).changes
    },
    dropDraft(storyId, userId, seen) {
      return conn.prepare('UPDATE work_story_drafts SET rev = rev + 1, base = NULL, story = ? WHERE company_id = ? AND story_id = ? AND user_id = ? AND rev = ? AND story <> ?')
        .run(FORGOTTEN, companyId, storyId, userId, seen, FORGOTTEN).changes === 1
    },
  }
}
