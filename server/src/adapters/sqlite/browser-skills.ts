/**
 * SQLite storage of 「Skill の承認」 (ports/browser-skills.ts), bound to one company — built only by the company handle
 * (adapters/sqlite/company-data.ts), every statement limited to `companyId`.
 */
import type Database from 'better-sqlite3'
import type { BrowserSkillStepFile } from '../../../shared/core/browser-skill-steps'
import type { BrowserFlowApprovalRepository, BrowserFlowApprovalRow, BrowserFlowPinnedChild, BrowserSkillApprovalRepository, BrowserSkillApprovalRow, BrowserSkillTextOf } from '../../ports/browser-skills'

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

type FlowDbRow = {
  seq: number; flow_path: string; flow_hash: string; flow_text: string; children: string; approved_by: string; approved_at: string
  revoked_at: string | null; revoked_by: string | null
}
const FLOW_COLUMNS = 'seq, flow_path, flow_hash, flow_text, children, approved_by, approved_at, revoked_at, revoked_by'
const toFlowRow = (r: FlowDbRow): BrowserFlowApprovalRow => ({
  seq: r.seq, flowPath: r.flow_path, flowHash: r.flow_hash, flowText: r.flow_text, children: JSON.parse(r.children) as BrowserFlowPinnedChild[],
  approvedBy: r.approved_by, approvedAt: r.approved_at, revokedAt: r.revoked_at, revokedBy: r.revoked_by,
})

/** SQLite storage of a flow's approvals (`browser_flow_approvals`), bound to one company. */
export function sqliteBrowserFlowApprovalRepository(conn: Database.Database, companyId: string): BrowserFlowApprovalRepository {
  const latest = (flowPath: string): BrowserFlowApprovalRow | null => {
    const r = conn.prepare(`SELECT ${FLOW_COLUMNS} FROM browser_flow_approvals WHERE company_id = ? AND flow_path = ? ORDER BY seq DESC LIMIT 1`)
      .get(companyId, flowPath) as FlowDbRow | undefined
    return r ? toFlowRow(r) : null
  }
  return {
    latest,
    insert(row) {
      const children = JSON.stringify(row.children.map(c => ({ skill: c.skill, declarationHash: c.declarationHash, approval: c.approval })))
      const info = conn.prepare(`INSERT INTO browser_flow_approvals (company_id, flow_path, flow_hash, flow_text, children, approved_by, approved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(companyId, row.flowPath, row.flowHash, row.flowText, children, row.approvedBy, row.approvedAt)
      return { ...row, seq: Number(info.lastInsertRowid), revokedAt: null, revokedBy: null }
    },
    revoke(seq, at, by) {
      return conn.transaction(() => {
        const r = conn.prepare('SELECT flow_path FROM browser_flow_approvals WHERE company_id = ? AND seq = ?').get(companyId, seq) as { flow_path: string } | undefined
        if (!r || latest(r.flow_path)?.seq !== seq) return false
        return conn.prepare('UPDATE browser_flow_approvals SET revoked_at = ?, revoked_by = ? WHERE company_id = ? AND seq = ? AND revoked_at IS NULL')
          .run(at, by, companyId, seq).changes === 1
      })()
    },
  }
}
