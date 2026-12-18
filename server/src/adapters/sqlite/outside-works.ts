/**
 * SQLite storage of outside works (ports/outside-works.ts, db/schema/outside-works.ts), limited to one company:
 * every statement binds `company_id = ?`.
 */
import type Database from 'better-sqlite3'
import type { OutsideWorkContextIdRow, OutsideWorkOutcomeRow, OutsideWorkRepository, OutsideWorkRouteRow, OutsideWorkRow, OutsideWriteRow, UnroutedEvent } from '../../ports/outside-works'

interface WorkDbRow {
  id: string; plugin_id: string; work: string; subject: string; responsible_user_id: string; connection_id: string; state: string; stop_code: string | null
  seen_version: string | null; attempt: number; created_at: string; created_by: string; updated_at: string
  event_id: string | null; closed_by: string | null; closed_at: string | null
  candidates: string | null; handover_minutes: number | null; taken_at: string | null; taken_rank: number | null
  whose_ref: string | null; context_stop: string | null; context_generation: number; reads_used: number; chars_used: number
}
interface RouteDbRow {
  plugin_id: string; work: string; responsible_user_id: string; enabled: number; enabled_at: string; daily_cap: number; start_on: string; connector_id: string; updated_at: string; updated_by: string
  backup_user_ids: string; handover_minutes: number
}
const ROUTE_COLUMNS = 'plugin_id, work, responsible_user_id, enabled, enabled_at, daily_cap, start_on, connector_id, updated_at, updated_by, backup_user_ids, handover_minutes'
/** A stored JSON list of strings (anything else: none). */
const strings = (raw: string | null): string[] | null => {
  if (raw === null) return null
  try { const v = JSON.parse(raw) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] }
}
interface WriteDbRow {
  id: string; work_id: string; attempt: number; version: string; body_hash: string; state: string; code: string | null; created_at: string; settled_at: string | null
}
const WORK_COLUMNS = 'id, plugin_id, work, subject, responsible_user_id, connection_id, state, stop_code, seen_version, attempt, created_at, created_by, updated_at, event_id, closed_by, closed_at, candidates, handover_minutes, taken_at, taken_rank, whose_ref, context_stop, context_generation, reads_used, chars_used'
const WRITE_COLUMNS = 'id, work_id, attempt, version, body_hash, state, code, created_at, settled_at'
const workOf = (r: WorkDbRow): OutsideWorkRow => ({
  id: r.id, pluginId: r.plugin_id, work: r.work, subject: r.subject, responsibleUserId: r.responsible_user_id, connectionId: r.connection_id, state: r.state, stopCode: r.stop_code,
  seenVersion: r.seen_version, attempt: r.attempt, createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at,
  eventId: r.event_id, closedBy: r.closed_by, closedAt: r.closed_at,
  candidates: strings(r.candidates), handoverMinutes: r.handover_minutes, takenAt: r.taken_at, takenRank: r.taken_rank,
  whoseRef: r.whose_ref, contextStop: r.context_stop, contextGeneration: r.context_generation, readsUsed: r.reads_used, charsUsed: r.chars_used,
})
const routeOf = (r: RouteDbRow): OutsideWorkRouteRow => ({
  pluginId: r.plugin_id, work: r.work, responsibleUserId: r.responsible_user_id, enabled: r.enabled === 1, enabledAt: r.enabled_at, dailyCap: r.daily_cap,
  startOn: strings(r.start_on) ?? [],
  connectorId: r.connector_id,
  updatedAt: r.updated_at, updatedBy: r.updated_by,
  backupUserIds: strings(r.backup_user_ids) ?? [], handoverMinutes: r.handover_minutes,
})
const writeOf = (r: WriteDbRow): OutsideWriteRow => ({
  id: r.id, workId: r.work_id, attempt: r.attempt, version: r.version, bodyHash: r.body_hash, state: r.state, code: r.code, createdAt: r.created_at, settledAt: r.settled_at,
})

export function sqliteOutsideWorkRepository(conn: Database.Database, companyId: string): OutsideWorkRepository {
  return {
    add(row) {
      conn.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, state, stop_code, seen_version, attempt,
          created_at, created_by, updated_at, event_id, candidates, handover_minutes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.id, companyId, row.pluginId, row.work, row.subject, row.responsibleUserId, row.connectionId, row.state, row.stopCode, row.seenVersion, row.attempt,
          row.createdAt, row.createdBy, row.updatedAt, row.eventId, row.candidates ? JSON.stringify(row.candidates) : null, row.candidates ? row.handoverMinutes ?? null : null)
    },
    work(id) {
      const r = conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND id = ?`).get(companyId, id) as WorkDbRow | undefined
      return r ? workOf(r) : null
    },
    setSeenVersion(id, attempt, version, at) {
      return conn.prepare(`UPDATE outside_works SET seen_version = ?, updated_at = ? WHERE company_id = ? AND id = ? AND state = 'open' AND attempt = ?
          AND NOT EXISTS (SELECT 1 FROM outside_work_writes WHERE company_id = ? AND work_id = ? AND attempt = ?)`)
        .run(version, at, companyId, id, attempt, companyId, id, attempt).changes === 1
    },
    changeWork(id, from, to, at) {
      const r = conn.prepare(`UPDATE outside_works SET state = ?, attempt = ?, stop_code = ?, seen_version = ?, updated_at = ?
          WHERE company_id = ? AND id = ? AND state = ? AND attempt = ?`)
      const current = conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND id = ?`).get(companyId, id) as WorkDbRow | undefined
      if (!current) return false
      return r.run(to.state, to.attempt ?? current.attempt, to.stopCode === undefined ? current.stop_code : to.stopCode,
        to.seenVersion === undefined ? current.seen_version : to.seenVersion, at, companyId, id, from.state, from.attempt).changes === 1
    },
    writeOf(workId, attempt) {
      const r = conn.prepare(`SELECT ${WRITE_COLUMNS} FROM outside_work_writes WHERE company_id = ? AND work_id = ? AND attempt = ?`).get(companyId, workId, attempt) as WriteDbRow | undefined
      return r ? writeOf(r) : null
    },
    latestWrite(workId) {
      const r = conn.prepare(`SELECT ${WRITE_COLUMNS} FROM outside_work_writes WHERE company_id = ? AND work_id = ? ORDER BY attempt DESC LIMIT 1`).get(companyId, workId) as WriteDbRow | undefined
      return r ? writeOf(r) : null
    },
    addWrite(row) {
      return conn.prepare(`INSERT INTO outside_work_writes (id, company_id, work_id, attempt, version, body_hash, state, code, created_at, settled_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
        .run(row.id, companyId, row.workId, row.attempt, row.version, row.bodyHash, row.state, row.code, row.createdAt, row.settledAt).changes === 1
    },
    dropUnsent(id) {
      conn.prepare(`DELETE FROM outside_work_writes WHERE company_id = ? AND id = ? AND state = 'pending'`).run(companyId, id)
    },
    routes() {
      return (conn.prepare(`SELECT ${ROUTE_COLUMNS} FROM outside_work_routes WHERE company_id = ? ORDER BY plugin_id, work`)
        .all(companyId) as RouteDbRow[]).map(routeOf)
    },
    route(pluginId, work) {
      const r = conn.prepare(`SELECT ${ROUTE_COLUMNS} FROM outside_work_routes WHERE company_id = ? AND plugin_id = ? AND work = ?`)
        .get(companyId, pluginId, work) as RouteDbRow | undefined
      return r ? routeOf(r) : null
    },
    setRoute(row) {
      conn.prepare(`INSERT INTO outside_work_routes (company_id, plugin_id, work, responsible_user_id, enabled, enabled_at, daily_cap, start_on, connector_id, updated_at, updated_by,
          backup_user_ids, handover_minutes)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(company_id, plugin_id, work) DO UPDATE SET responsible_user_id = excluded.responsible_user_id, enabled = excluded.enabled,
          enabled_at = excluded.enabled_at, daily_cap = excluded.daily_cap, start_on = excluded.start_on, connector_id = excluded.connector_id,
          updated_at = excluded.updated_at, updated_by = excluded.updated_by, backup_user_ids = excluded.backup_user_ids, handover_minutes = excluded.handover_minutes`)
        .run(companyId, row.pluginId, row.work, row.responsibleUserId, row.enabled ? 1 : 0, row.enabledAt, row.dailyCap, JSON.stringify(row.startOn), row.connectorId,
          row.updatedAt, row.updatedBy, JSON.stringify(row.backupUserIds), row.handoverMinutes)
    },
    unroutedEvents(connectorId, connectionId, types, since, limit) {
      if (types.length === 0) return []
      return conn.prepare(`SELECT id, type, fields, received_at AS receivedAt FROM outside_events
          WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND state = 'received' AND received_at > ? AND type IN (SELECT value FROM json_each(?))
          ORDER BY received_at, id LIMIT ?`).all(companyId, connectorId, connectionId, since, JSON.stringify(types), limit) as UnroutedEvent[]
    },
    openWorkAbout(pluginId, work, subject, connectionId, responsibleUserId) {
      const r = conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND plugin_id = ? AND work = ? AND subject = ? AND connection_id = ?
          AND responsible_user_id = ? AND state = 'open' ORDER BY created_at DESC LIMIT 1`).get(companyId, pluginId, work, subject, connectionId, responsibleUserId) as WorkDbRow | undefined
      return r ? workOf(r) : null
    },
    openEventWorkAbout(pluginId, work, subject, connectionId) {
      const r = conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND plugin_id = ? AND work = ? AND subject = ? AND connection_id = ?
          AND event_id IS NOT NULL AND state = 'open' ORDER BY created_at DESC LIMIT 1`).get(companyId, pluginId, work, subject, connectionId) as WorkDbRow | undefined
      return r ? workOf(r) : null
    },
    markRouted(eventId, workId) {
      return conn.prepare(`UPDATE outside_events SET state = 'routed', routed_work_id = ? WHERE company_id = ? AND id = ? AND state = 'received'`)
        .run(workId, companyId, eventId).changes === 1
    },
    eventWorksSince(pluginId, work, since) {
      return (conn.prepare(`SELECT COUNT(*) AS n FROM outside_works WHERE company_id = ? AND plugin_id = ? AND work = ? AND event_id IS NOT NULL AND created_at >= ?`)
        .get(companyId, pluginId, work, since) as { n: number }).n
    },
    waitingEvents(connectorId, connectionId, types, since) {
      if (types.length === 0) return 0
      return (conn.prepare(`SELECT COUNT(*) AS n FROM outside_events WHERE company_id = ? AND plugin_id = ? AND connection_id = ? AND state = 'received' AND received_at > ?
          AND type IN (SELECT value FROM json_each(?))`).get(companyId, connectorId, connectionId, since, JSON.stringify(types)) as { n: number }).n
    },
    overdueRunWorks(cutoff, limit) {
      return (conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works w WHERE w.company_id = ? AND w.state = 'open' AND w.event_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM ai_runs r WHERE r.company_id = ? AND r.subject_kind = 'outside-work' AND r.record_id = w.id AND r.closed_at IS NULL AND r.created_at <= ?)
          ORDER BY w.created_at LIMIT ?`).all(companyId, companyId, cutoff, limit) as WorkDbRow[]).map(workOf)
    },
    lateEventWorks(createdBefore, pending, limit) {
      return (conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works w WHERE w.company_id = ? AND w.state = 'open' AND w.event_id IS NOT NULL
          AND w.created_at <= ? AND ${pending ? '' : 'NOT '}EXISTS (SELECT 1 FROM outside_work_writes x WHERE x.company_id = ? AND x.work_id = w.id AND x.state = 'pending')
          ORDER BY w.created_at, w.id LIMIT ?`).all(companyId, createdBefore, companyId, limit) as WorkDbRow[]).map(workOf)
    },
    outcomeFacts(createdSince, perKind) {
      const rows = conn.prepare(`SELECT plugin_id AS pluginId, work, created_at AS createdAt, state, stop_code AS stopCode, closed_from AS closedFrom, claimed FROM (
          SELECT w.plugin_id, w.work, w.created_at, w.state, w.stop_code, w.closed_from,
            EXISTS (SELECT 1 FROM ai_runs r WHERE r.company_id = ? AND r.subject_kind = 'outside-work' AND r.record_id = w.id) AS claimed,
            ROW_NUMBER() OVER (PARTITION BY w.plugin_id, w.work ORDER BY w.created_at DESC, w.id DESC) AS n
          FROM outside_works w WHERE w.company_id = ? AND w.event_id IS NOT NULL AND w.created_at >= ?
        ) WHERE n <= ? ORDER BY created_at`).all(companyId, companyId, createdSince, perKind) as Array<Omit<OutsideWorkOutcomeRow, 'claimed'> & { claimed: number }>
      return rows.map(r => ({ ...r, claimed: r.claimed === 1 }))
    },
    markBeforeStart(connectorId, types, enabledAt) {
      if (types.length === 0) return 0
      return conn.prepare(`UPDATE outside_events SET state = 'before-start' WHERE company_id = ? AND plugin_id = ? AND state = 'received'
          AND received_at > ? AND occurred_at < ? AND type IN (SELECT value FROM json_each(?))`)
        .run(companyId, connectorId, enabledAt, enabledAt, JSON.stringify(types)).changes
    },
    markUnroutable(eventId) {
      conn.prepare(`UPDATE outside_events SET state = 'unroutable' WHERE company_id = ? AND id = ? AND state = 'received'`).run(companyId, eventId)
    },
    works(filter, limit) {
      const states = filter.states ? JSON.stringify(filter.states) : null
      const plugin = filter.pluginId ?? null
      const at = filter.before?.updatedAt ?? null
      const id = filter.before?.id ?? null
      return (conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND (? IS NULL OR responsible_user_id = ?)
          AND (? IS NULL OR state IN (SELECT value FROM json_each(?))) AND (? = 0 OR event_id IS NOT NULL) AND (? IS NULL OR plugin_id = ?)
          AND (? IS NULL OR updated_at < ? OR (updated_at = ? AND id < ?)) ORDER BY updated_at DESC, id DESC LIMIT ?`)
        .all(companyId, filter.responsibleUserId ?? null, filter.responsibleUserId ?? null, states, states, filter.startedByEvent ? 1 : 0, plugin, plugin,
          at, at, at, id, limit) as WorkDbRow[]).map(workOf)
    },
    untakenFor(userId, limit) {
      return (conn.prepare(`SELECT ${WORK_COLUMNS} FROM outside_works WHERE company_id = ? AND state = 'open' AND event_id IS NOT NULL AND candidates IS NOT NULL
          AND taken_at IS NULL AND EXISTS (SELECT 1 FROM json_each(candidates) WHERE value = ?) ORDER BY created_at, id LIMIT ?`)
        .all(companyId, userId, limit) as WorkDbRow[]).map(workOf)
    },
    take(workId, userId, rank, at) {
      return conn.prepare(`UPDATE outside_works SET responsible_user_id = ?, taken_at = ?, taken_rank = ?, updated_at = ?
          WHERE company_id = ? AND id = ? AND state = 'open' AND candidates IS NOT NULL AND taken_at IS NULL`)
        .run(userId, at, rank, at, companyId, workId).changes === 1
    },
    close(id, from, by, at) {
      return conn.prepare(`UPDATE outside_works SET state = 'closed', closed_from = state, closed_by = ?, closed_at = ?, updated_at = ? WHERE company_id = ? AND id = ? AND state = ? AND attempt = ?`)
        .run(by, at, at, companyId, id, from.state, from.attempt).changes === 1
    },
    settleWrite(id, state, code, at) {
      conn.prepare('UPDATE outside_work_writes SET state = ?, code = ?, settled_at = ? WHERE company_id = ? AND id = ?').run(state, code, at, companyId, id)
    },
    nextContextGeneration(id) {
      return conn.transaction(() => {
        if (conn.prepare('UPDATE outside_works SET context_generation = context_generation + 1 WHERE company_id = ? AND id = ?').run(companyId, id).changes !== 1) return null
        conn.prepare('DELETE FROM outside_work_context_ids WHERE company_id = ? AND work_id = ?').run(companyId, id)
        return (conn.prepare('SELECT context_generation AS g FROM outside_works WHERE company_id = ? AND id = ?').get(companyId, id) as { g: number }).g
      })()
    },
    setWhose(id, generation, whose) {
      return conn.prepare(`UPDATE outside_works SET whose_ref = ? WHERE company_id = ? AND id = ? AND whose_ref IS NULL AND context_stop IS NULL
          AND context_generation = ? AND state = 'open'`).run(whose, companyId, id, generation).changes === 1
    },
    stopContext(id, code) {
      return conn.transaction(() => {
        const stopped = conn.prepare(`UPDATE outside_works SET context_stop = ?, context_generation = context_generation + 1 WHERE company_id = ? AND id = ?
            AND context_stop IS NULL`).run(code, companyId, id).changes === 1
        conn.prepare('DELETE FROM outside_work_context_ids WHERE company_id = ? AND work_id = ?').run(companyId, id)
        return stopped
      })()
    },
    addContextIds(id, generation, rows, max) {
      return conn.transaction(() => {
        const count = conn.prepare('SELECT COUNT(*) AS n FROM outside_work_context_ids WHERE company_id = ? AND work_id = ?')
        const insert = conn.prepare(`INSERT INTO outside_work_context_ids (company_id, work_id, generation, source, field, value) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT DO NOTHING`)
        let left = 0
        for (const r of rows) {
          if ((count.get(companyId, id) as { n: number }).n >= max) { left++; continue }
          insert.run(companyId, id, generation, r.source, r.field, r.value)
        }
        return left
      })()
    },
    contextIds(id, generation) {
      return conn.prepare('SELECT source, field, value FROM outside_work_context_ids WHERE company_id = ? AND work_id = ? AND generation = ?')
        .all(companyId, id, generation) as OutsideWorkContextIdRow[]
    },
    reserveRead(id, limits) {
      return conn.prepare(`UPDATE outside_works SET reads_used = reads_used + 1 WHERE company_id = ? AND id = ? AND state = 'open'
          AND reads_used < ? AND chars_used < ?`).run(companyId, id, limits.reads, limits.chars).changes === 1
    },
    refundRead(id) {
      conn.prepare('UPDATE outside_works SET reads_used = reads_used - 1 WHERE company_id = ? AND id = ? AND reads_used > 0').run(companyId, id)
    },
    addChars(id, chars) {
      conn.prepare('UPDATE outside_works SET chars_used = chars_used + ? WHERE company_id = ? AND id = ?').run(Math.max(0, Math.ceil(chars)), companyId, id)
    },
    pruneContextIds() {
      return conn.prepare(`DELETE FROM outside_work_context_ids WHERE company_id = ? AND NOT EXISTS (SELECT 1 FROM outside_works w
          WHERE w.company_id = ? AND w.id = outside_work_context_ids.work_id AND w.state = 'open' AND w.context_stop IS NULL
          AND w.context_generation = outside_work_context_ids.generation)`).run(companyId, companyId).changes
    },
  }
}
