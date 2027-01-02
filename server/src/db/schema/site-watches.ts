/**
 * 見守り (services/site-watches.ts). Part of the one schema run by db/index.ts initDatabase; new tables only.
 * Two things are kept apart: what was asked to be watched (`site_watches`) and what came about (`site_watch_events`), so
 * that something else may later wait on the same happenings. There is no recipient, text or send of any kind here: a watch
 * cannot reach anybody but the member who asked.
 */
export const siteWatchSchema = `
    -- title, until_text, site, keys are the member's words (cleared some days after the end). last_said is the only thing
    -- kept off the screen: one short word of how it stands, never a figure. press_id: the same press again makes nothing.
    CREATE TABLE IF NOT EXISTS site_watches (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      press_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      title TEXT,
      until_text TEXT,
      site TEXT,
      keys TEXT,
      thing_key TEXT,
      due TEXT,
      created_at TEXT NOT NULL,
      look_id TEXT,
      look_started_at TEXT,
      checked_at TEXT,
      last_state TEXT CHECK (last_state IN ('done', 'not_yet', 'unsure')),
      last_said TEXT CHECK (length(last_said) <= 20 AND last_said NOT GLOB '*[0-9]*'),
      unsure_count INTEGER NOT NULL DEFAULT 0,
      next_at TEXT NOT NULL,
      ended_at TEXT,
      end_reason TEXT,
      UNIQUE (company_id, user_id, press_id),
      CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
      CHECK ((look_id IS NULL) = (look_started_at IS NULL)),
      CHECK (ended_at IS NOT NULL OR (title IS NOT NULL AND until_text IS NOT NULL AND site IS NOT NULL AND keys IS NOT NULL AND thing_key IS NOT NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_site_watches_record ON site_watches(company_id, record_id) WHERE ended_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_site_watches_thing ON site_watches(company_id, user_id, site, thing_key) WHERE ended_at IS NULL;

    CREATE TABLE IF NOT EXISTS site_watch_events (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      watch_id TEXT NOT NULL REFERENCES site_watches(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (company_id, watch_id, seq)
    );
`
