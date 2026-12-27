/**
 * 「仕事の説明」: what each person is still writing (services/work-stories.ts). A new table only, so an older server ignores
 * it. What was handed over is in `fixed_payloads`. Part of the one schema run by db/index.ts.
 */
export const workStorySchema = `
    -- One draft for each writer of a story (the key says whose it is: a writer never has two, and nobody writes in another's).
    -- rev: moved by every save, so a save made from an older reading is refused. base: the version it is written from
    -- (null: none). body: the story as JSON (shared/core/work-story.ts).
    CREATE TABLE IF NOT EXISTS work_story_drafts (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      story_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      rev INTEGER NOT NULL CHECK (rev >= 1),
      base INTEGER CHECK (base >= 1),
      body TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, story_id, user_id)
    );
`
