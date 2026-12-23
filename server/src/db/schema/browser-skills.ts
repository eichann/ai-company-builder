import type Database from 'better-sqlite3'
/**
 * 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval", redesign step ⑥; owner decisions
 * 2026-11-25): which version of a company Skill's `browser.yaml` an owner / admin approved. **A new table only.**
 * Behind the company handle (ports/browser-skills.ts).
 *
 * - One row per approval, newest last (`seq`); only a skill's **latest** row counts, and only for the declaration hash it
 *   names: approving another version supersedes it, and a declaration put back to an older text needs approving again.
 * - `how`: `approved` (pressed on the admin page) or `edited` (an owner / admin changed the declaration: that counts as
 *   approving it, and who did is kept in `approved_by`).
 * - `files_seen`: the Skill's whole-folder fingerprint the approver saw, or the one the first run's card was shown for (null:
 *   approved without a run shown yet — that first run shows the card). What the approval itself saw is `approved_files`
 *   (`migrateBrowserSkillTextVersions`); owners / admins are told 「手順が直りました」 once per folder version by the
 *   notice's own dedupe key, and a text change adds a card only as services/browser-skills.ts says (owner decision 2026-12-23).
 * - Who, what and when are fixed once written (trigger); revoking sets `revoked_at` / `revoked_by` once.
 *
 * `browser_flow_approvals` (design 12-23 §3-2, B2a): which version of a browser **flow** (`flow.yaml`, shared/core/browser-flow.ts)
 * an owner / admin approved, **with the exact approval of each step's Skill it was approved over** (`children`: the
 * ordered `[{ skill, declarationHash, approval }]`, the Skill approvals' `seq`) and the flow's text as approved (`flow_text`,
 * at most the file's 4 KB: what a run of it follows, never re-read from a later version). Only a flow's latest row counts;
 * it is in force only while the flow's file hashes the same and every step's Skill approval is still exactly the pinned
 * one (services/browser-flows.ts). A flow approval has no mode of its own: each step keeps its own Skill's card.
 * Fixed once written (trigger); revoking sets `revoked_at` / `revoked_by` once.
 */
export const browserSkillSchema = `
    CREATE TABLE IF NOT EXISTS browser_skill_approvals (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      skill_path TEXT NOT NULL,
      declaration_hash TEXT NOT NULL CHECK (declaration_hash GLOB 'sha256:*'),
      mode TEXT NOT NULL CHECK (mode IN ('per_run', 'pre_approved')),
      how TEXT NOT NULL CHECK (how IN ('approved', 'edited')),
      approved_by TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      files_seen TEXT,
      revoked_at TEXT,
      revoked_by TEXT,
      CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_browser_skill_approvals_skill ON browser_skill_approvals(company_id, skill_path, seq);
    CREATE TRIGGER IF NOT EXISTS browser_skill_approvals_fixed BEFORE UPDATE ON browser_skill_approvals
    WHEN NEW.seq IS NOT OLD.seq OR NEW.company_id IS NOT OLD.company_id OR NEW.skill_path IS NOT OLD.skill_path OR NEW.declaration_hash IS NOT OLD.declaration_hash
      OR NEW.mode IS NOT OLD.mode OR NEW.how IS NOT OLD.how OR NEW.approved_by IS NOT OLD.approved_by OR NEW.approved_at IS NOT OLD.approved_at
      OR (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NOT OLD.revoked_at OR NEW.revoked_by IS NOT OLD.revoked_by))
    BEGIN
      SELECT RAISE(ABORT, 'an approval is fixed once written (approve again instead)');
    END;
    CREATE TABLE IF NOT EXISTS browser_flow_approvals (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      flow_path TEXT NOT NULL,
      flow_hash TEXT NOT NULL CHECK (flow_hash GLOB 'sha256:*'),
      flow_text TEXT NOT NULL CHECK (length(CAST(flow_text AS BLOB)) <= 4096),
      children TEXT NOT NULL CHECK (json_valid(children) AND json_type(children) = 'array'),
      approved_by TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      revoked_at TEXT,
      revoked_by TEXT,
      CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_browser_flow_approvals_flow ON browser_flow_approvals(company_id, flow_path, seq);
    CREATE TRIGGER IF NOT EXISTS browser_flow_approvals_fixed BEFORE UPDATE ON browser_flow_approvals
    WHEN NEW.seq IS NOT OLD.seq OR NEW.company_id IS NOT OLD.company_id OR NEW.flow_path IS NOT OLD.flow_path OR NEW.flow_hash IS NOT OLD.flow_hash
      OR NEW.flow_text IS NOT OLD.flow_text OR NEW.children IS NOT OLD.children OR NEW.approved_by IS NOT OLD.approved_by
      OR NEW.approved_at IS NOT OLD.approved_at OR (OLD.revoked_at IS NOT NULL AND (NEW.revoked_at IS NOT OLD.revoked_at OR NEW.revoked_by IS NOT OLD.revoked_by))
    BEGIN
      SELECT RAISE(ABORT, 'a flow approval is fixed once written (approve again instead)');
    END;
`

/**
 * Who changed a Skill's steps, and what each member has seen (owner decision 2026-12-23, review of #1653). Additive:
 *
 * - `browser_skill_approvals.approved_files`: the folder's fingerprint at the approval itself (the approver's page, an owner
 *   / admin's own change, a request approved), apart from `files_seen` (which a run's card moves). Null on rows made before
 *   it (then `files_seen` stands in). Fixed once written, by a trigger of its own.
 * - `browser_skill_text_editors`: per Skill path and folder version, who landed it (the pusher or publisher), whether they
 *   were an owner / admin at that time, and whose text the version holds (`text_of`, carried from the version before it:
 *   `admins`, `user:<id>` or `mixed`). The first landing of a version is kept; never changed.
 * - `browser_skill_text_seen`: per Skill path, folder version and member, that the member pressed the run's card for that
 *   version — once per member, never for the company (one person's press does not speak for the others). Never changed.
 * - `browser_skill_approval_steps`: the step files as the approval saw them (JSON, the step files' shapes), for the admin
 *   page to set beside today's text. Kept from now on; never changed.
 *
 * No delete trigger on the new tables: the company's own delete cascades through them. Idempotent.
 */
export function migrateBrowserSkillTextVersions(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(browser_skill_approvals)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('approved_files')) conn.exec('ALTER TABLE browser_skill_approvals ADD COLUMN approved_files TEXT')
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS browser_skill_approvals_fixed_files BEFORE UPDATE ON browser_skill_approvals
      WHEN NEW.approved_files IS NOT OLD.approved_files
    BEGIN
      SELECT RAISE(ABORT, 'an approval''s files at approval never change');
    END;
    CREATE TABLE IF NOT EXISTS browser_skill_text_editors (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      skill_path TEXT NOT NULL,
      files TEXT NOT NULL,
      edited_by TEXT NOT NULL,
      by_admin INTEGER NOT NULL CHECK (by_admin IN (0, 1)),
      edited_at TEXT NOT NULL,
      text_of TEXT NOT NULL CHECK (text_of IN ('admins', 'mixed') OR (text_of GLOB 'user:?*')),
      PRIMARY KEY (company_id, skill_path, files)
    );
    CREATE TRIGGER IF NOT EXISTS browser_skill_text_editors_fixed BEFORE UPDATE ON browser_skill_text_editors
    BEGIN
      SELECT RAISE(ABORT, 'who landed a version never changes');
    END;
    CREATE TABLE IF NOT EXISTS browser_skill_text_seen (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      skill_path TEXT NOT NULL,
      files TEXT NOT NULL,
      user_id TEXT NOT NULL,
      seen_at TEXT NOT NULL,
      PRIMARY KEY (company_id, skill_path, files, user_id)
    );
    CREATE TRIGGER IF NOT EXISTS browser_skill_text_seen_fixed BEFORE UPDATE ON browser_skill_text_seen
    BEGIN
      SELECT RAISE(ABORT, 'a member''s seen version never changes');
    END;
    CREATE TABLE IF NOT EXISTS browser_skill_approval_steps (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      approval_seq INTEGER NOT NULL,
      steps TEXT NOT NULL CHECK (json_valid(steps) AND json_type(steps) = 'array' AND length(CAST(steps AS BLOB)) <= 262144),
      PRIMARY KEY (company_id, approval_seq)
    );
    CREATE TRIGGER IF NOT EXISTS browser_skill_approval_steps_fixed BEFORE UPDATE ON browser_skill_approval_steps
    BEGIN
      SELECT RAISE(ABORT, 'the steps an approval saw never change');
    END;
  `)
}
