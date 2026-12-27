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
    -- or how it could be; which kinds there are is storyVersionKind's to say (shared/core/work-story.ts), not this table's: a
    -- CHECK could not take a third without the table being made again. base: the version it was made from. hash: of the
    -- story's canonical text (lib/content-hash.ts), so a person answers exactly what they saw.
    CREATE TABLE IF NOT EXISTS work_story_versions (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      story_id TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version >= 1),
      kind TEXT NOT NULL,
      base INTEGER CHECK (base >= 1 AND base < version),
      made_by TEXT NOT NULL,
      made_at TEXT NOT NULL,
      hash TEXT NOT NULL CHECK (hash GLOB 'sha256:*' AND length(hash) = 71),
      PRIMARY KEY (company_id, story_id, version)
    );

    -- A version's text, apart from its line so that neither is ever updated: erasing (the operator's procedure) deletes the
    -- text and the line stays. Its name sorts before the lines': a company's restore writes the texts first, as the guard asks.
    CREATE TABLE IF NOT EXISTS work_story_version_texts (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      story_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      story TEXT NOT NULL,
      PRIMARY KEY (company_id, story_id, version)
    );
`

/**
 * A version is never rewritten: any UPDATE of its line or its text is refused, whatever the column (one added later too), and
 * so is a line put in place of another (INSERT OR REPLACE). A text goes in before its line and never after it, so neither
 * another text nor an erased one can come later. Idempotent.
 */
export function migrateWorkStories(conn: Database.Database): void {
  const never = "SELECT RAISE(ABORT, 'a version of a story is never rewritten (only its text erased)')"
  const there = 'EXISTS (SELECT 1 FROM work_story_versions WHERE company_id = NEW.company_id AND story_id = NEW.story_id AND version = NEW.version)'
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS work_story_versions_no_update BEFORE UPDATE ON work_story_versions BEGIN ${never}; END;
    CREATE TRIGGER IF NOT EXISTS work_story_versions_no_replace BEFORE INSERT ON work_story_versions WHEN ${there} BEGIN ${never}; END;
    CREATE TRIGGER IF NOT EXISTS work_story_version_texts_no_update BEFORE UPDATE ON work_story_version_texts BEGIN ${never}; END;
    CREATE TRIGGER IF NOT EXISTS work_story_version_texts_no_later BEFORE INSERT ON work_story_version_texts WHEN ${there} BEGIN ${never}; END;
  `)
}
