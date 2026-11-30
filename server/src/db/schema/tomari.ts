/**
 * とまりの数 (the とまり entrance design 2026-11-30 §8-3, piece T16; `notifications.md` "とまりの数"). Part of the one
 * schema run by db/index.ts initDatabase (tables before every migration). Additive only: two new tables, nothing
 * else changed. Behind the company handle (`ports/tomari-counts.ts`). **No text in either**: a metric is a fixed code
 * (the CHECK refuses anything but lower-case ASCII, digits and `_`), every other value a day, a count or an id.
 */
export const tomariSchema = `
    -- The admin's figures: one row per company day and metric, **no user column**, so no member's own number can be
    -- read from it.
    --   day      the company day the report was for (YYYY-MM-DD, company time)
    --   metric   a code of TOMARI_COUNT_METRICS (shared/core/tomari-counts.ts), or 'reported' (members who sent a report)
    --   count    the members' counts added together
    --   members  how many different members the count comes from (one report per member and day: tomari_daily_reports);
    --            the admin's read answers a figure only from 5 members up (TOMARI_COUNTS_MIN_MEMBERS)
    CREATE TABLE IF NOT EXISTS tomari_daily_counts (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
      metric TEXT NOT NULL CHECK (length(metric) BETWEEN 1 AND 48 AND metric NOT GLOB '*[^a-z0-9_]*'),
      count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
      members INTEGER NOT NULL DEFAULT 0 CHECK (members >= 0),
      PRIMARY KEY (company_id, day, metric)
    );

    -- Which members' reports a day has already taken, so each member counts once per day (a retry or a second PC adds
    -- nothing). Never read by any API; rows go, as reports come in, a week after their day can take no report
    -- (TOMARI_REPORTERS_KEPT_EXTRA_DAYS: a server clock stepped back cannot reopen a day for a second report).
    CREATE TABLE IF NOT EXISTS tomari_daily_reports (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (company_id, day, user_id)
    );
`
