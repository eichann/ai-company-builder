/**
 * 気づき, the watch (orchestrator design 2026-11-28 §3-5; stage 0 PR 0-2). Part of the one schema run by
 * db/index.ts initDatabase (tables before every migration). Additive only: two new tables, nothing else
 * changed. **No text, no title, no name** in either: keys are `<kind>:<record id>:<material>`
 * (`shared/core/insights.ts` `insightKey`) or `mute:<kind>`, every other value a fixed code, a count or a
 * time. The insights themselves are never stored: they are built again from the records on every read.
 * Behind the company handle (ports/insights.ts). Stage 0 PR 0-3 adds the admin's per-day counts
 * (`insight_daily_counts`, design §3-5, §8: **no user column**, so no per-member figure can be read from it)
 * and the short-lived `insight_daily_members` that only lets those counts know how many members a cell has.
 */
export const insightSchema = `
    -- One member's mark on one insight (or a muted kind). Why each column:
    --   insight_key        what it is about: kind, record id, the version of its material (a changed
    --                      material is a new key, so 要らない holds until the facts change); or mute:<kind>
    --   kind               the kind code, so a muted kind and the marks of one kind are found without parsing
    --   state              surfaced (put at the head) / snoozed (後回し) / dismissed (要らない; also a mute row) /
    --                      acted (the member opened what it pointed to)
    --   surfaced_count     how many times it was put at the head (at most twice: design 2-5)
    --   first_surfaced_at  the company day it first came counts toward 9 new a day
    --   last_surfaced_at   when it was last put at the head
    --   snooze_until       when a 後回し ends (ISO instant)
    --   acted_at, action_code   when and what was pressed (a fixed code: INSIGHT_ACTED_ACTIONS); counting only
    --   dismiss_reason     why 要らない (a fixed code: INSIGHT_DISMISS_REASONS), optional
    --   updated_at         the 90-day forgetting (markKeepDays) counts from it
    CREATE TABLE IF NOT EXISTS insight_marks (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      insight_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('surfaced', 'snoozed', 'dismissed', 'acted')),
      surfaced_count INTEGER NOT NULL DEFAULT 0 CHECK (surfaced_count >= 0),
      first_surfaced_at TEXT,
      last_surfaced_at TEXT,
      snooze_until TEXT,
      acted_at TEXT,
      action_code TEXT,
      dismiss_reason TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, insight_key)
    );

    -- One row per member: the review (見直し) every 30 minutes and the Mac notifications of the day.
    --   last_review_at   compare-and-set: two PCs reading at once make one review
    --   day              the company day reviews_today / desktop_today count for
    --   reviews_today    reviews made that day (measuring only)
    --   desktop_today    Mac notifications allowed that day (at most 2: design D3)
    CREATE TABLE IF NOT EXISTS insight_surfaces (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      last_review_at TEXT,
      day TEXT,
      reviews_today INTEGER NOT NULL DEFAULT 0 CHECK (reviews_today >= 0),
      desktop_today INTEGER NOT NULL DEFAULT 0 CHECK (desktop_today >= 0),
      PRIMARY KEY (company_id, user_id)
    );

    -- The admin's figures (design §8, D9 「種類ごとの合計だけ」): one row per company day and kind, **no user column**.
    --   day                the company day (YYYY-MM-DD, company time)
    --   surfaced           insights put at the head by a review that day
    --   acted, snoozed, dismissed   presses that day, each counted when the mark first goes into that state
    --                      (the same press again, or a retry, counts nothing)
    --   members            how many different members the row's counts come from (insight_daily_members);
    --                      the admin's read shows a row only from 5 members up (INSIGHT_COUNTS_MIN_MEMBERS)
    CREATE TABLE IF NOT EXISTS insight_daily_counts (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      surfaced INTEGER NOT NULL DEFAULT 0 CHECK (surfaced >= 0),
      acted INTEGER NOT NULL DEFAULT 0 CHECK (acted >= 0),
      snoozed INTEGER NOT NULL DEFAULT 0 CHECK (snoozed >= 0),
      dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed >= 0),
      members INTEGER NOT NULL DEFAULT 0 CHECK (members >= 0),
      PRIMARY KEY (company_id, day, kind)
    );

    -- Which members already count in a day's row of a kind, so insight_daily_counts.members counts each once.
    -- Never read by any API; rows older than two days are deleted as counting goes on (the day is over).
    CREATE TABLE IF NOT EXISTS insight_daily_members (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      user_id TEXT NOT NULL,
      PRIMARY KEY (company_id, day, kind, user_id)
    );
`
