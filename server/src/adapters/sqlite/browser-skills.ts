/**
 * SQLite storage of 「Skill の承認」 (ports/browser-skills.ts), bound to one company — built only by the company handle
 * (adapters/sqlite/company-data.ts), every statement limited to `companyId`.
 */
import type Database from 'better-sqlite3'
import type { BrowserSkillStepFile } from '../../../shared/core/browser-skill-steps'
import type { BrowserSkillApprovalRepository, BrowserSkillApprovalRow, BrowserSkillTextOf } from '../../ports/browser-skills'

type DbRow = {
  seq: number; skill_path: string; declaration_hash: string; mode: string; how: string; approved_by: string; approved_at: string
  files_seen: string | null; approved_files: string | null; revoked_at: string | null; revoked_by: string | null
}
const COLUMNS = 'seq, skill_path, declaration_hash, mode, how, approved_by, approved_at, files_seen, approved_files, revoked_at, revoked_by'
/** The bound of `browser_skill_approval_steps.steps` (its CHECK). */
const APPROVAL_STEPS_BYTES = 262144
const toRow = (r: DbRow): BrowserSkillApprovalRow => ({
  seq: r.seq, skillPath: r.skill_path, declarationHash: r.declaration_hash, mode: r.mode as BrowserSkillApprovalRow['mode'],
  how: r.how as BrowserSkillApprovalRow['how'], approvedBy: r.approved_by, approvedAt: r.approved_at, filesSeen: r.files_seen,
  approvedFiles: r.approved_files, revokedAt: r.revoked_at, revokedBy: r.revoked_by,
})

export function sqliteBrowserSkillApprovalRepository(conn: Database.Database, companyId: string): BrowserSkillApprovalRepository {
  const latest = (skillPath: string): BrowserSkillApprovalRow | null => {
    const r = conn.prepare(`SELECT ${COLUMNS} FROM browser_skill_approvals WHERE company_id = ? AND skill_path = ? ORDER BY seq DESC LIMIT 1`)
      .get(companyId, skillPath) as DbRow | undefined
    return r ? toRow(r) : null
  }
  return {
    latest,
    insert(row) {
      return conn.transaction(() => {
        const info = conn.prepare(`INSERT INTO browser_skill_approvals (company_id, skill_path, declaration_hash, mode, how, approved_by, approved_at, files_seen, approved_files)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(companyId, row.skillPath, row.declarationHash, row.mode, row.how, row.approvedBy, row.approvedAt, row.filesSeen, row.approvedFiles)
        const seq = Number(info.lastInsertRowid)
        // Kept for the admin page only: steps past the column's bound are left out (the page says so), never the approval.
        const steps = row.steps === null ? null : JSON.stringify(row.steps)
        if (steps !== null && Buffer.byteLength(steps, 'utf8') <= APPROVAL_STEPS_BYTES) {
          conn.prepare('INSERT INTO browser_skill_approval_steps (company_id, approval_seq, steps) VALUES (?, ?, ?)').run(companyId, seq, steps)
        }
        return {
          seq, skillPath: row.skillPath, declarationHash: row.declarationHash, mode: row.mode, how: row.how, approvedBy: row.approvedBy,
          approvedAt: row.approvedAt, filesSeen: row.filesSeen, approvedFiles: row.approvedFiles, revokedAt: null, revokedBy: null,
        }
      })()
    },
    revoke(seq, at, by) {
      return conn.transaction(() => {
        const r = conn.prepare('SELECT skill_path FROM browser_skill_approvals WHERE company_id = ? AND seq = ?').get(companyId, seq) as { skill_path: string } | undefined
        if (!r || latest(r.skill_path)?.seq !== seq) return false
        return conn.prepare('UPDATE browser_skill_approvals SET revoked_at = ?, revoked_by = ? WHERE company_id = ? AND seq = ? AND revoked_at IS NULL')
          .run(at, by, companyId, seq).changes === 1
      })()
    },
    sendMark(approvalSeq, frameIdx) {
      const r = conn.prepare('SELECT undo_words, marked_by, marked_at FROM browser_send_list_marks WHERE company_id = ? AND approval_seq = ? AND frame_idx = ? AND ended_at IS NULL')
        .get(companyId, approvalSeq, frameIdx) as { undo_words: string; marked_by: string; marked_at: string } | undefined
      return r ? { approvalSeq, frameIdx, undoWords: r.undo_words, markedBy: r.marked_by, markedAt: r.marked_at } : null
    },
    insertSendMark(m) {
      return conn.prepare('INSERT OR IGNORE INTO browser_send_list_marks (company_id, approval_seq, frame_idx, undo_words, in_house, marked_by, marked_at) VALUES (?, ?, ?, ?, 1, ?, ?)')
        .run(companyId, m.approvalSeq, m.frameIdx, m.undoWords, m.markedBy, m.markedAt).changes === 1
    },
    endSendMark(approvalSeq, frameIdx, at, by) {
      return conn.prepare('UPDATE browser_send_list_marks SET ended_at = ?, ended_by = ? WHERE company_id = ? AND approval_seq = ? AND frame_idx = ? AND ended_at IS NULL')
        .run(at, by, companyId, approvalSeq, frameIdx).changes === 1
    },
    everRevoked(declarationHash) {
      return conn.prepare('SELECT 1 FROM browser_skill_approvals WHERE company_id = ? AND declaration_hash = ? AND revoked_at IS NOT NULL LIMIT 1')
        .get(companyId, declarationHash) !== undefined
    },
    setFilesSeen(seq, files) {
      conn.prepare('UPDATE browser_skill_approvals SET files_seen = ? WHERE company_id = ? AND seq = ?').run(files, companyId, seq)
    },
    approvedSteps(seq) {
      const r = conn.prepare('SELECT steps FROM browser_skill_approval_steps WHERE company_id = ? AND approval_seq = ?').get(companyId, seq) as { steps: string } | undefined
      return r ? JSON.parse(r.steps) as BrowserSkillStepFile[] : null
    },
    noteTextEditor(skillPath, files, editor) {
      conn.prepare('INSERT OR IGNORE INTO browser_skill_text_editors (company_id, skill_path, files, edited_by, by_admin, edited_at, text_of) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(companyId, skillPath, files, editor.userId, editor.byAdmin ? 1 : 0, editor.at, editor.textOf)
    },
    textEditor(skillPath, files) {
      const r = conn.prepare('SELECT edited_by, by_admin, edited_at, text_of FROM browser_skill_text_editors WHERE company_id = ? AND skill_path = ? AND files = ?')
        .get(companyId, skillPath, files) as { edited_by: string; by_admin: number; edited_at: string; text_of: BrowserSkillTextOf } | undefined
      return r ? { userId: r.edited_by, byAdmin: r.by_admin === 1, at: r.edited_at, textOf: r.text_of } : null
    },
    markTextSeen(skillPath, files, userId, at) {
      conn.prepare('INSERT OR IGNORE INTO browser_skill_text_seen (company_id, skill_path, files, user_id, seen_at) VALUES (?, ?, ?, ?, ?)')
        .run(companyId, skillPath, files, userId, at)
    },
    textSeen(skillPath, files, userId) {
      return conn.prepare('SELECT 1 FROM browser_skill_text_seen WHERE company_id = ? AND skill_path = ? AND files = ? AND user_id = ?')
        .get(companyId, skillPath, files, userId) !== undefined
    },
  }
}
