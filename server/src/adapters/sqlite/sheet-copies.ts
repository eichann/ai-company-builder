/**
 * SQLite storage of sheet copies (ports/sheet-copies.ts), bound to one company — built only by the company handle
 * (adapters/sqlite/company-data.ts), every statement limited to `companyId`. The triggers of db/schema/sheet-copies.ts
 * keep an approval unrewritten and a copy in its destination's company.
 */
import type Database from 'better-sqlite3'
import type { SheetCopyRepository, SheetCopyRow, SheetCopyState, SheetDestinationRow } from '../../ports/sheet-copies'

type DRow = {
  id: string; plugin_id: string; sheet: string; spreadsheet_id: string; tab_id: number; shape: string; audience: string
  approved_by: string; approved_at: string; ended_at: string | null; ended_by: string | null; end_reason: string | null
}
const toDestination = (r: DRow): SheetDestinationRow => ({
  id: r.id, pluginId: r.plugin_id, sheet: r.sheet, spreadsheetId: r.spreadsheet_id, tabId: r.tab_id, shape: r.shape, audience: r.audience,
  approvedBy: r.approved_by, approvedAt: r.approved_at, endedAt: r.ended_at, endedBy: r.ended_by, endReason: r.end_reason,
})
const D_COLUMNS = 'id, plugin_id, sheet, spreadsheet_id, tab_id, shape, audience, approved_by, approved_at, ended_at, ended_by, end_reason'

type CRow = {
  id: string; destination_id: string; record_id: string; record_version: number | null; state: SheetCopyState; reason: string | null; cause: string
  actor_kind: 'human' | 'ai'; actor_id: string; run_id: string | null; row_number: number | null; written: string | null; created_at: string; settled_at: string | null
}
const toCopy = (r: CRow): SheetCopyRow => ({
  id: r.id, destinationId: r.destination_id, recordId: r.record_id, recordVersion: r.record_version, state: r.state, reason: r.reason, cause: r.cause,
  actorKind: r.actor_kind, actorId: r.actor_id, runId: r.run_id, rowNumber: r.row_number, written: r.written, createdAt: r.created_at, settledAt: r.settled_at,
})
const C_COLUMNS = 'id, destination_id, record_id, record_version, state, reason, cause, actor_kind, actor_id, run_id, row_number, written, created_at, settled_at'

export function sqliteSheetCopyRepository(conn: Database.Database, companyId: string): SheetCopyRepository {
  return {
    liveDestination(pluginId, sheet) {
      const r = conn.prepare(`SELECT ${D_COLUMNS} FROM sheet_destinations WHERE company_id = ? AND plugin_id = ? AND sheet = ? AND ended_at IS NULL`).get(companyId, pluginId, sheet) as DRow | undefined
      return r ? toDestination(r) : null
    },
    destination(id) {
      const r = conn.prepare(`SELECT ${D_COLUMNS} FROM sheet_destinations WHERE company_id = ? AND id = ?`).get(companyId, id) as DRow | undefined
      return r ? toDestination(r) : null
    },
    insertDestination(row) {
      const r = conn.prepare(
        `INSERT OR IGNORE INTO sheet_destinations (id, company_id, plugin_id, sheet, spreadsheet_id, tab_id, shape, audience, approved_by, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(row.id, companyId, row.pluginId, row.sheet, row.spreadsheetId, row.tabId, row.shape, row.audience, row.approvedBy, row.approvedAt)
      return r.changes === 1
    },
    endDestination(id, by, reason, at) {
      return conn.prepare('UPDATE sheet_destinations SET ended_at = ?, ended_by = ?, end_reason = ? WHERE company_id = ? AND id = ? AND ended_at IS NULL')
        .run(at, by, reason, companyId, id).changes === 1
    },
    insertCopy(row) {
      const r = conn.prepare(
        `INSERT OR IGNORE INTO sheet_copies (${C_COLUMNS}, company_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(row.id, row.destinationId, row.recordId, row.recordVersion, row.state, row.reason, row.cause, row.actorKind, row.actorId, row.runId,
        row.rowNumber, row.written, row.createdAt, row.settledAt, companyId)
      return r.changes === 1
    },
    openCopy(destinationId, recordId) {
      const r = conn.prepare(
        `SELECT ${C_COLUMNS} FROM sheet_copies WHERE company_id = ? AND destination_id = ? AND record_id = ? AND state IN ('pending', 'sending', 'unknown')`,
      ).get(companyId, destinationId, recordId) as CRow | undefined
      return r ? toCopy(r) : null
    },
    moveCopy(id, from, to) {
      const sets: string[] = ['state = ?']
      const args: unknown[] = [to.state]
      if (to.reason !== undefined) { sets.push('reason = ?'); args.push(to.reason) }
      if (to.recordVersion !== undefined) { sets.push('record_version = ?'); args.push(to.recordVersion) }
      if (to.rowNumber !== undefined) { sets.push('row_number = ?'); args.push(to.rowNumber) }
      if (to.written !== undefined) { sets.push('written = ?'); args.push(to.written) }
      if (to.settledAt !== undefined) { sets.push('settled_at = ?'); args.push(to.settledAt) }
      return conn.prepare(`UPDATE sheet_copies SET ${sets.join(', ')} WHERE company_id = ? AND id = ? AND state = ?`).run(...args, companyId, id, from).changes === 1
    },
    copiesOf(recordId, limit) {
      return (conn.prepare(`SELECT ${C_COLUMNS} FROM sheet_copies WHERE company_id = ? AND record_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`)
        .all(companyId, recordId, limit) as CRow[]).map(toCopy)
    },
  }
}
