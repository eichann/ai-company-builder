import type Database from 'better-sqlite3'
import { earlierRunnerNumber } from '../../lib/cloud-runner-number'

/**
 * Which cloud runner is a member's, and which runners' records are to be removed (ports/member-runners.ts).
 *
 * `ai_cloud_member_runners`: a member's current runner number. It hangs on the membership, so it goes with it, whichever way
 * that goes: removed by an admin, or with the company (its memberships cascade; no service function runs then).
 *
 * `ai_cloud_runner_removals`: written by the trigger in the same statement that ends the membership. It hangs on nothing — it
 * must outlive the company until the runner confirms — and holds the runner's number and times only: no company, no person.
 * A row stays after it is confirmed: a removed number never acts again (services/jobs/cloud-runs.ts).
 */
const TABLES = `
    CREATE TABLE IF NOT EXISTS ai_cloud_member_runners (
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      runner_id TEXT NOT NULL UNIQUE CHECK (length(runner_id) BETWEEN 8 AND 64 AND runner_id NOT GLOB '*[^A-Za-z0-9_-]*'),
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id),
      FOREIGN KEY (user_id, company_id) REFERENCES memberships(user_id, company_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS ai_cloud_runner_removals (
      runner_id TEXT PRIMARY KEY,
      marked_at TEXT NOT NULL,
      asked_at TEXT,
      confirmed_at TEXT,
      warned_at TEXT
    );
    CREATE INDEX idx_cloud_runner_removals_waiting ON ai_cloud_runner_removals(asked_at) WHERE confirmed_at IS NULL;
    CREATE TRIGGER ai_cloud_member_runners_fixed BEFORE UPDATE ON ai_cloud_member_runners
      BEGIN SELECT RAISE(ABORT, 'ai_cloud_member_runners: a member''s runner number never changes'); END;
    CREATE TRIGGER ai_cloud_member_runners_gone AFTER DELETE ON ai_cloud_member_runners
      BEGIN INSERT OR IGNORE INTO ai_cloud_runner_removals (runner_id, marked_at) VALUES (OLD.runner_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')); END;
`

/**
 * The runners a member disconnected themselves whose removal is not confirmed: what their settings say until it is
 * (「まだ消えたと確かめられていません」). Kept apart from the marks, which name nobody; it goes with the membership, and with the
 * runner's confirmation.
 */
export const memberRunnerDisconnectSchema = `
    CREATE TABLE IF NOT EXISTS ai_cloud_member_disconnects (
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      runner_id TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, runner_id),
      FOREIGN KEY (user_id, company_id) REFERENCES memberships(user_id, company_id) ON DELETE CASCADE
    );
`

/**
 * Made once. The members of that day keep the number the builds before gave them; anyone without a row afterwards (joined, or
 * back after leaving) gets a new one when they first connect — so this must never fill the table a second time. Those who had
 * left already are marked where a delivery or a quota wait of theirs says a runner of theirs was used.
 */
export function migrateMemberRunners(conn: Database.Database): void {
  if (conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_cloud_member_runners'").get()) return
  conn.transaction(() => {
    conn.exec(TABLES)
    const at = new Date().toISOString()
    const own = conn.prepare('INSERT INTO ai_cloud_member_runners (company_id, user_id, runner_id, created_at) VALUES (?, ?, ?, ?)')
    for (const m of conn.prepare('SELECT company_id, user_id FROM memberships').all() as Array<{ company_id: string; user_id: string }>) {
      own.run(m.company_id, m.user_id, earlierRunnerNumber(m.company_id, m.user_id), at)
    }
    const mark = conn.prepare('INSERT OR IGNORE INTO ai_cloud_runner_removals (runner_id, marked_at) VALUES (?, ?)')
    const left = conn.prepare(`SELECT company_id, user_id FROM (SELECT company_id, user_id FROM ai_cloud_deliveries UNION SELECT company_id, user_id FROM ai_cloud_quota_waits) AS used
      WHERE NOT EXISTS (SELECT 1 FROM memberships m WHERE m.company_id = used.company_id AND m.user_id = used.user_id)`)
    for (const m of left.all() as Array<{ company_id: string; user_id: string }>) mark.run(earlierRunnerNumber(m.company_id, m.user_id), at)
  })()
}
