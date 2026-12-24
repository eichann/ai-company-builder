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

/** An insert that another one beat (a unique index): false. Any other failure (a CHECK, NOT NULL, a trigger) throws. */
function uniqueOrFalse(insert: () => unknown): boolean {
  try { insert(); return true } catch (e) {
    if ((e as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE') return false
    throw e
  }
}

export function sqliteSheetCopyRepository(conn: Database.Database, companyId: string): SheetCopyRepository {
  return {
    viewerChoice(destinationId) {
      const r = conn.prepare('SELECT allowed, chosen_by, reason, chosen_at FROM sheet_viewer_choices WHERE company_id = ? AND destination_id = ? ORDER BY seq DESC LIMIT 1')
        .get(companyId, destinationId) as { allowed: number; chosen_by: string; reason: string | null; chosen_at: string } | undefined
      return r ? { allowed: r.allowed === 1, by: r.chosen_by, reason: r.reason, at: r.chosen_at } : null
    },
    addViewerChoice(destinationId, choice) {
      conn.prepare('INSERT INTO sheet_viewer_choices (company_id, destination_id, allowed, chosen_by, reason, chosen_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(companyId, destinationId, choice.allowed ? 1 : 0, choice.by, choice.reason, choice.at)
    },
    anyLive() {
      return conn.prepare('SELECT 1 FROM sheet_destinations WHERE company_id = ? AND ended_at IS NULL LIMIT 1').get(companyId) !== undefined
    },
    allDestinations() {
      return (conn.prepare(`SELECT ${D_COLUMNS} FROM sheet_destinations WHERE company_id = ? ORDER BY approved_at`).all(companyId) as DRow[]).map(toDestination)
    },
    anyDestination() {
      return conn.prepare('SELECT 1 FROM sheet_destinations WHERE company_id = ? LIMIT 1').get(companyId) !== undefined
    },
    staleUnknown(before, limit) {
      return (conn.prepare(`SELECT ${C_COLUMNS} FROM sheet_copies WHERE company_id = ?
        AND ((state = 'unknown' AND COALESCE(settled_at, created_at) < ?) OR (state = 'sending' AND created_at < ?))
        ORDER BY COALESCE(settled_at, created_at), rowid LIMIT ?`)
        .all(companyId, before, before, limit) as CRow[]).map(toCopy)
    },
    stalePending(before, limit) {
      return (conn.prepare(`SELECT ${C_COLUMNS} FROM sheet_copies WHERE company_id = ? AND state = 'pending' AND created_at < ? ORDER BY created_at, rowid LIMIT ?`)
        .all(companyId, before, limit) as CRow[]).map(toCopy)
    },
    liveDestinations() {
      return (conn.prepare(`SELECT ${D_COLUMNS} FROM sheet_destinations WHERE company_id = ? AND ended_at IS NULL ORDER BY approved_at`).all(companyId) as DRow[]).map(toDestination)
    },
    destinationsOf(pluginId) {
      return (conn.prepare(`SELECT ${D_COLUMNS} FROM sheet_destinations WHERE company_id = ? AND plugin_id = ? ORDER BY approved_at DESC, rowid DESC`).all(companyId, pluginId) as DRow[]).map(toDestination)
    },
    tabHeld(spreadsheetId, tabId) {
      // Any company's (the unique index is across companies: a tab is one place in one file); only yes or no leaves here.
      return conn.prepare('SELECT 1 FROM sheet_destinations WHERE spreadsheet_id = ? AND tab_id = ? AND ended_at IS NULL').get(spreadsheetId, tabId) !== undefined
    },
    recordsInTab(destinationId, after, limit, uncertainSince) {
      // "May have written": settled as written, or its cells were set to leave (whatever it ended as: a lost answer, a
      // copy settled later by someone, a refusal after sending started). A copy that never got that far changes nothing.
      return (conn.prepare(`
        SELECT record_id FROM (
          SELECT record_id, reason, ROW_NUMBER() OVER (PARTITION BY record_id ORDER BY created_at DESC, rowid DESC) AS n
          FROM sheet_copies WHERE company_id = ? AND destination_id = ? AND record_id > ?
            AND (state IN ('applied', 'unchanged', 'checked') OR written IS NOT NULL)
        ) WHERE n = 1 AND (reason IS NULL OR reason <> 'cleared')
        UNION
        SELECT DISTINCT record_id FROM sheet_copies WHERE company_id = ? AND destination_id = ? AND record_id > ?
          AND written IS NOT NULL AND state NOT IN ('applied', 'unchanged', 'checked') AND created_at >= ?
        ORDER BY record_id LIMIT ?`)
        .all(companyId, destinationId, after, companyId, destinationId, after, uncertainSince, limit) as Array<{ record_id: string }>).map(r => r.record_id)
    },
    recordsToFill(destinationId, type, before, after, limit) {
      return (conn.prepare(`
        SELECT r.id AS record_id, COALESCE((
          SELECT c.reason IS NULL OR c.reason <> 'cleared' FROM sheet_copies c
          WHERE c.company_id = r.company_id AND c.record_id = r.id AND c.destination_id = ? AND c.state IN ('applied', 'unchanged', 'checked', 'pending', 'sending', 'unknown')
          ORDER BY c.created_at DESC, c.rowid DESC LIMIT 1), 0) AS there
        FROM records r WHERE r.company_id = ? AND r.type = ? AND r.removed_at IS NULL AND r.created_at <= ? AND r.id > ?
        ORDER BY r.id LIMIT ?`).all(destinationId, companyId, type, before, after, limit) as Array<{ record_id: string; there: number }>)
        .map(r => ({ recordId: r.record_id, there: r.there === 1 }))
    },
    liveDestination(pluginId, sheet) {
      const r = conn.prepare(`SELECT ${D_COLUMNS} FROM sheet_destinations WHERE company_id = ? AND plugin_id = ? AND sheet = ? AND ended_at IS NULL`).get(companyId, pluginId, sheet) as DRow | undefined
      return r ? toDestination(r) : null
    },
    destination(id) {
      const r = conn.prepare(`SELECT ${D_COLUMNS} FROM sheet_destinations WHERE company_id = ? AND id = ?`).get(companyId, id) as DRow | undefined
      return r ? toDestination(r) : null
    },
    insertDestination(row) {
      return uniqueOrFalse(() => conn.prepare(
        `INSERT INTO sheet_destinations (id, company_id, plugin_id, sheet, spreadsheet_id, tab_id, shape, audience, approved_by, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(row.id, companyId, row.pluginId, row.sheet, row.spreadsheetId, row.tabId, row.shape, row.audience, row.approvedBy, row.approvedAt))
    },
    endDestination(id, by, reason, at) {
      return conn.prepare('UPDATE sheet_destinations SET ended_at = ?, ended_by = ?, end_reason = ? WHERE company_id = ? AND id = ? AND ended_at IS NULL')
        .run(at, by, reason, companyId, id).changes === 1
    },
    insertCopy(row) {
      return uniqueOrFalse(() => conn.prepare(
        `INSERT INTO sheet_copies (${C_COLUMNS}, company_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(row.id, row.destinationId, row.recordId, row.recordVersion, row.state, row.reason, row.cause, row.actorKind, row.actorId, row.runId,
        row.rowNumber, row.written, row.createdAt, row.settledAt, companyId))
    },
    lastCopy(destinationId, recordId) {
      const row = conn.prepare(`SELECT ${C_COLUMNS} FROM sheet_copies WHERE company_id = ? AND destination_id = ? AND record_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
        .get(companyId, destinationId, recordId) as CRow | undefined
      return row ? toCopy(row) : null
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
