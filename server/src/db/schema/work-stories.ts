import type Database from 'better-sqlite3'

/**
 * 「仕事の説明」 (services/work-stories.ts): what each person is still writing, and the versions handed over. New tables
 * only, so an older server ignores them. Part of the one schema run by db/index.ts.
 */
export const workStorySchema = `
    -- One draft for each writer of a story (the key says whose it is: a writer never has two, and nobody writes in another's).
    -- rev: moved by every save, so a save made from an older reading is refused. base: the version it is written from
    -- (null: none). story: as JSON (shared/core/work-story.ts).
    CREATE TABLE IF NOT EXISTS work_story_drafts (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      story_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      rev INTEGER NOT NULL CHECK (rev >= 1),
      base INTEGER CHECK (base >= 1),
      story TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, story_id, user_id)
    );

    -- What was handed over, one line of numbers for a story, never rewritten (migrateWorkStories). kind: how the work is now,
    -- or how it could be. base: the version it was made from. hash: of the story's canonical text (lib/content-hash.ts), so a
    -- person answers exactly what they saw. story: null once erased (the operator's procedure); the rest stays.
    CREATE TABLE IF NOT EXISTS work_story_versions (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      story_id TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      kind TEXT NOT NULL CHECK (kind IN ('now', 'proposal')),
      base INTEGER CHECK (base >= 1 AND base < version),
      made_by TEXT NOT NULL,
      made_at TEXT NOT NULL,
      hash TEXT NOT NULL CHECK (hash GLOB 'sha256:*' AND length(hash) = 71),
      story TEXT,
      PRIMARY KEY (company_id, story_id, version)
    );
`

/** A version is never rewritten: only its text goes, once. Idempotent. */
export function migrateWorkStories(conn: Database.Database): void {
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS work_story_versions_immutable BEFORE UPDATE ON work_story_versions
    WHEN NEW.company_id IS NOT OLD.company_id OR NEW.story_id IS NOT OLD.story_id OR NEW.version IS NOT OLD.version OR NEW.kind IS NOT OLD.kind
      OR NEW.base IS NOT OLD.base OR NEW.made_by IS NOT OLD.made_by OR NEW.made_at IS NOT OLD.made_at OR NEW.hash IS NOT OLD.hash
      OR NEW.story IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'a version of a story is never rewritten (only its text erased)'); END;
  `)
}
