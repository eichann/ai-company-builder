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
 * - `browser_send_list_marks`: an owner / admin's 「表で見て、まとめて押してよい」 for one write a person sends (`confirm: person`)
 *   of one approval (`frame_idx`: its place among the declaration's writes, from 1), with where such a send is taken back
 *   and that the admin confirmed it reaches nobody outside and is no contract (`in_house`).
 *   It says only that; sending without a press is another permission, never a column here. In force while `ended_at` is
 *   null and that approval is; another approval starts with none. One in force per write; ending is written once.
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
    CREATE TABLE IF NOT EXISTS browser_send_list_marks (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      approval_seq INTEGER NOT NULL,
      frame_idx INTEGER NOT NULL CHECK (frame_idx >= 1),
      undo_words TEXT NOT NULL CHECK (length(undo_words) BETWEEN 1 AND 200),
      in_house INTEGER NOT NULL CHECK (in_house = 1),
      marked_by TEXT NOT NULL,
      marked_at TEXT NOT NULL,
      ended_by TEXT,
      ended_at TEXT,
      PRIMARY KEY (company_id, approval_seq, frame_idx, marked_at),
      CHECK ((ended_at IS NULL) = (ended_by IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_send_list_marks_one ON browser_send_list_marks(company_id, approval_seq, frame_idx) WHERE ended_at IS NULL;
    CREATE TRIGGER IF NOT EXISTS browser_send_list_marks_fixed BEFORE UPDATE ON browser_send_list_marks
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.approval_seq IS NOT OLD.approval_seq OR NEW.frame_idx IS NOT OLD.frame_idx
        OR NEW.undo_words IS NOT OLD.undo_words OR NEW.in_house IS NOT OLD.in_house OR NEW.marked_by IS NOT OLD.marked_by OR NEW.marked_at IS NOT OLD.marked_at OR OLD.ended_at IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'a mark is fixed once written, and ends once');
    END;
  `)
}
