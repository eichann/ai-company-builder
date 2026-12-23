import type Database from 'better-sqlite3'

/**
 * 「OK を省く」 (shared/core/ok-waivers.ts, services/ok-waivers.ts): the ranges in which a person who gives a type rule's
 * OK let it be skipped, and each write that went through one. Part of the one schema run by db/index.ts initDatabase.
 */
export const okWaiverSchema = `
    -- One row per press of the person who gives the OK (or the admin): never rewritten; ending one sets ended_*
    -- once (trigger below). A changed range is a new row naming the one it replaces. At most one in force per
    -- company, type, rule and giver. rule_hash binds it to the rule and its fields as they were (a different one
    -- lapses it); bounds is the chosen range (JSON, inside the rule's skippable.up_to); shown is what the card
    -- showed (counts and dates, never a record's values beyond the bounds).
    CREATE TABLE IF NOT EXISTS ok_waivers (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      rule TEXT NOT NULL,
      rule_hash TEXT NOT NULL,
      bounds TEXT NOT NULL,
      per_day INTEGER NOT NULL CHECK (per_day >= 1),
      shown TEXT NOT NULL,
      granted_by TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      granted_how TEXT NOT NULL CHECK (granted_how IN ('card', 'list', 'setup')),
      replaces TEXT,
      ended_at TEXT,
      ended_by TEXT,
      end_reason TEXT,
      CHECK ((ended_at IS NULL) = (end_reason IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ok_waivers_live ON ok_waivers(company_id, type, rule, granted_by) WHERE ended_at IS NULL;

    -- Each write that skipped an OK through a waiver: written in the write's own transaction (its record version).
    -- day is the company day it counts against (the giver's per_day, whichever of their waivers it went through).
    -- undone_* is set once when it is undone.
    CREATE TABLE IF NOT EXISTS ok_waiver_uses (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      waiver_id TEXT NOT NULL REFERENCES ok_waivers(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      rule TEXT NOT NULL,
      granted_by TEXT NOT NULL,
      record_id TEXT NOT NULL,
      record_version INTEGER NOT NULL,
      day TEXT NOT NULL,
      at TEXT NOT NULL,
      undone_at TEXT,
      undone_by TEXT,
      PRIMARY KEY (company_id, record_id, record_version, rule)
    );
    CREATE INDEX IF NOT EXISTS idx_ok_waiver_uses_day ON ok_waiver_uses(company_id, type, rule, granted_by, day);
    CREATE INDEX IF NOT EXISTS idx_ok_waiver_uses_waiver ON ok_waiver_uses(company_id, waiver_id, at);
    CREATE INDEX IF NOT EXISTS idx_ok_waiver_uses_on ON ok_waiver_uses(company_id, day);

    -- 「今のままにする」: per person, so another giver may still be asked. count is how many OKs the card showed.
    CREATE TABLE IF NOT EXISTS ok_waiver_declines (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      rule TEXT NOT NULL,
      user_id TEXT NOT NULL,
      declined_at TEXT NOT NULL,
      count INTEGER NOT NULL,
      PRIMARY KEY (company_id, type, rule, user_id)
    );
`

/** A waiver is never rewritten: only ended, once; a use keeps its waiver and record, and is undone once. Idempotent. */
export function migrateOkWaivers(conn: Database.Database): void {
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS ok_waivers_fixed BEFORE UPDATE ON ok_waivers
    WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.type IS NOT OLD.type OR NEW.rule IS NOT OLD.rule
      OR NEW.rule_hash IS NOT OLD.rule_hash OR NEW.bounds IS NOT OLD.bounds OR NEW.per_day IS NOT OLD.per_day OR NEW.shown IS NOT OLD.shown
      OR NEW.granted_by IS NOT OLD.granted_by OR NEW.granted_at IS NOT OLD.granted_at OR NEW.granted_how IS NOT OLD.granted_how
      OR NEW.replaces IS NOT OLD.replaces OR OLD.ended_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'an OK waiver is never rewritten (only ended, once)'); END;
    CREATE TRIGGER IF NOT EXISTS ok_waiver_uses_fixed BEFORE UPDATE ON ok_waiver_uses
    WHEN NEW.company_id IS NOT OLD.company_id OR NEW.waiver_id IS NOT OLD.waiver_id OR NEW.type IS NOT OLD.type OR NEW.rule IS NOT OLD.rule
      OR NEW.granted_by IS NOT OLD.granted_by OR NEW.record_id IS NOT OLD.record_id OR NEW.record_version IS NOT OLD.record_version
      OR NEW.day IS NOT OLD.day OR NEW.at IS NOT OLD.at OR OLD.undone_at IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'a skipped OK keeps its waiver and record, and is undone once'); END;
    CREATE TRIGGER IF NOT EXISTS ok_waiver_uses_company BEFORE INSERT ON ok_waiver_uses
    WHEN NOT EXISTS (SELECT 1 FROM ok_waivers w WHERE w.id = NEW.waiver_id AND w.company_id = NEW.company_id AND w.granted_by = NEW.granted_by
      AND w.type = NEW.type AND w.rule = NEW.rule)
    BEGIN SELECT RAISE(ABORT, 'a skipped OK belongs to its waiver'); END;
  `)
}
