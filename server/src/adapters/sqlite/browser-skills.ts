/**
 * SQLite storage of 「Skill の承認」 (ports/browser-skills.ts), bound to one company — built only by the company handle
 * (adapters/sqlite/company-data.ts), every statement limited to `companyId`.
 */
import type Database from 'better-sqlite3'
import type { BrowserFlowApprovalRepository, BrowserFlowApprovalRow, BrowserFlowPinnedChild, BrowserSkillApprovalRepository, BrowserSkillApprovalRow } from '../../ports/browser-skills'

type DbRow = {
  seq: number; skill_path: string; declaration_hash: string; mode: string; how: string; approved_by: string; approved_at: string
  files_seen: string | null; revoked_at: string | null; revoked_by: string | null
}
const COLUMNS = 'seq, skill_path, declaration_hash, mode, how, approved_by, approved_at, files_seen, revoked_at, revoked_by'
const toRow = (r: DbRow): BrowserSkillApprovalRow => ({
  seq: r.seq, skillPath: r.skill_path, declarationHash: r.declaration_hash, mode: r.mode as BrowserSkillApprovalRow['mode'],
  how: r.how as BrowserSkillApprovalRow['how'], approvedBy: r.approved_by, approvedAt: r.approved_at, filesSeen: r.files_seen,
  revokedAt: r.revoked_at, revokedBy: r.revoked_by,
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
      const info = conn.prepare(`INSERT INTO browser_skill_approvals (company_id, skill_path, declaration_hash, mode, how, approved_by, approved_at, files_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(companyId, row.skillPath, row.declarationHash, row.mode, row.how, row.approvedBy, row.approvedAt, row.filesSeen)
      return { ...row, seq: Number(info.lastInsertRowid), revokedAt: null, revokedBy: null }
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
