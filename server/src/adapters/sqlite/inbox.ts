/**
 * SQLite storage of the inbox (ports/inbox.ts), limited to one company:
 * every statement binds `company_id = ?`.
 */
import type Database from 'better-sqlite3'
import type { ScheduleState } from '../../../shared/core/reply-schedule'
import type { InboxChannel, InboxConnectionRow, InboxGapRow, InboxMessageRow, InboxRepository, InboxScheduleRow } from '../../ports/inbox'

type MessageRow = { channel: string; message_id: string; interaction_id: string; direction: string; occurred_at: string; seen_at: string; source_ref: string | null; reporter_id: string | null; from_digest: string | null; automatic: number | null }
type ConnectionRow = { user_id: string; channel: string; connected_at: string; checked_until: string; left_cursor: string | null }
type GapRow = { user_id: string; channel: string; gap_from: string; gap_to: string; noted_at: string }

const MESSAGE_COLS = 'channel, message_id, interaction_id, direction, occurred_at, seen_at, source_ref, reporter_id, from_digest, automatic'
const CONNECTION_COLS = 'user_id, channel, connected_at, checked_until'
const CONNECTION_READ_COLS = `${CONNECTION_COLS}, left_cursor`
const message = (r: MessageRow): InboxMessageRow => ({
  channel: r.channel as InboxChannel, messageId: r.message_id, interactionId: r.interaction_id,
  direction: r.direction as 'in' | 'out', occurredAt: r.occurred_at, seenAt: r.seen_at, sourceRef: r.source_ref ?? null, reporterId: r.reporter_id ?? null,
  fromDigest: r.from_digest ?? null,
  automatic: r.automatic === 1,
})
const connection = (r: ConnectionRow): InboxConnectionRow => ({
  userId: r.user_id, channel: r.channel as InboxChannel, connectedAt: r.connected_at, checkedUntil: r.checked_until, leftCursor: r.left_cursor ?? null,
})
type ScheduleRow = {
  interaction_id: string; user_id: string; state: string; event_id: string; start_ms: number | null; end_ms: number | null
  entry_version: number | null; attempts: number; next_try_ms: number; asked: number; created_at: string; updated_at: string
}
const SCHEDULE_COLS = 'interaction_id, user_id, state, event_id, start_ms, end_ms, entry_version, attempts, next_try_ms, asked, created_at, updated_at'
const schedule = (r: ScheduleRow): InboxScheduleRow => ({
  interactionId: r.interaction_id, userId: r.user_id, state: r.state as ScheduleState, eventId: r.event_id, startMs: r.start_ms, endMs: r.end_ms,
  entryVersion: r.entry_version, attempts: r.attempts, nextTryMs: r.next_try_ms, asked: r.asked, createdAt: r.created_at, updatedAt: r.updated_at,
})
const gap = (r: GapRow): InboxGapRow => ({ userId: r.user_id, channel: r.channel as InboxChannel, from: r.gap_from, to: r.gap_to, notedAt: r.noted_at })

export function sqliteInboxRepository(conn: Database.Database, companyId: string): InboxRepository {
  return {
    settings() {
      const r = conn.prepare('SELECT settings, updated_at, updated_by FROM inbox_settings WHERE company_id = ?').get(companyId) as
        { settings: string; updated_at: string; updated_by: string | null } | undefined
      return r ? { settings: r.settings, updatedAt: r.updated_at, updatedBy: r.updated_by } : null
    },
    saveSettings(settings, at, by) {
      conn.prepare(`INSERT INTO inbox_settings (company_id, settings, updated_at, updated_by) VALUES (?, ?, ?, ?)
        ON CONFLICT(company_id) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
        .run(companyId, settings, at, by)
    },

    message(channel, messageId) {
      const r = conn.prepare(`SELECT ${MESSAGE_COLS} FROM inbox_messages WHERE company_id = ? AND channel = ? AND message_id = ?`)
        .get(companyId, channel, messageId) as MessageRow | undefined
      return r ? message(r) : null
    },
    sentBySource(reporterId, sourceRef) {
      const r = conn.prepare(`SELECT ${MESSAGE_COLS} FROM inbox_messages WHERE company_id = ? AND source_ref = ? AND channel = 'email' AND direction = 'out' AND reporter_id = ?
          ORDER BY seen_at, message_id LIMIT 1`).get(companyId, sourceRef, reporterId) as MessageRow | undefined
      return r ? message(r) : null
    },
    interactionsOf(channel, messageIds) {
      if (messageIds.length === 0) return []
      const marks = messageIds.map(() => '?').join(', ')
      const rows = conn.prepare(`SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND channel = ? AND message_id IN (${marks})
          ORDER BY occurred_at, message_id`).all(companyId, channel, ...messageIds) as Array<{ interaction_id: string }>
      return [...new Set(rows.map(r => r.interaction_id))]
    },
    messagesOf(interactionId) {
      return (conn.prepare(`SELECT ${MESSAGE_COLS} FROM inbox_messages WHERE company_id = ? AND interaction_id = ? ORDER BY occurred_at, message_id`)
        .all(companyId, interactionId) as MessageRow[]).map(message)
    },
    latestIncoming(channel, prefix, since, before) {
      const r = conn.prepare(`SELECT ${MESSAGE_COLS} FROM inbox_messages WHERE company_id = ? AND channel = ? AND direction = 'in'
          AND substr(message_id, 1, ?) = ? AND occurred_at >= ? AND occurred_at < ? ORDER BY occurred_at DESC, message_id DESC LIMIT 1`)
        .get(companyId, channel, prefix.length, prefix, since, before) as MessageRow | undefined
      return r ? message(r) : null
    },
    recentSourceRefs(reporterId, channel, limit) {
      return (conn.prepare(`SELECT source_ref FROM inbox_messages WHERE company_id = ? AND channel = ? AND reporter_id = ? AND source_ref IS NOT NULL
          ORDER BY occurred_at DESC, message_id DESC LIMIT ?`).all(companyId, channel, reporterId, Math.max(0, Math.floor(limit))) as Array<{ source_ref: string }>)
        .map(r => r.source_ref)
    },
    insertMessage(row) {
      const r = conn.prepare(`INSERT OR IGNORE INTO inbox_messages (company_id, ${MESSAGE_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.channel, row.messageId, row.interactionId, row.direction, row.occurredAt, row.seenAt, row.sourceRef, row.reporterId ?? null, row.fromDigest ?? null, row.automatic ? 1 : null)
      return r.changes === 1
    },
    addReached(interactionId, userIds) {
      const put = conn.prepare('INSERT OR IGNORE INTO inbox_message_reached (company_id, interaction_id, user_id) VALUES (?, ?, ?)')
      for (const u of new Set(userIds)) put.run(companyId, interactionId, u)
    },
    reachedOf(interactionIds, userId) {
      if (interactionIds.length === 0) return []
      const ids = JSON.stringify(interactionIds)
      return (conn.prepare(`SELECT interaction_id FROM inbox_message_reached WHERE company_id = ? AND user_id = ? AND interaction_id IN (SELECT value FROM json_each(?))
          UNION SELECT interaction_id FROM inbox_messages WHERE company_id = ? AND reporter_id = ? AND direction = 'in' AND interaction_id IN (SELECT value FROM json_each(?))`)
        .all(companyId, userId, ids, companyId, userId, ids) as Array<{ interaction_id: string }>).map(r => r.interaction_id)
    },
    receivedOn(interactionIds) {
      if (interactionIds.length === 0) return []
      return (conn.prepare(`SELECT DISTINCT interaction_id FROM inbox_messages WHERE company_id = ? AND direction = 'in' AND interaction_id IN (SELECT value FROM json_each(?))`)
        .all(companyId, JSON.stringify(interactionIds)) as Array<{ interaction_id: string }>).map(r => r.interaction_id)
    },

    connection(userId, channel) {
      const r = conn.prepare(`SELECT ${CONNECTION_READ_COLS} FROM inbox_connections WHERE company_id = ? AND user_id = ? AND channel = ?`)
        .get(companyId, userId, channel) as ConnectionRow | undefined
      return r ? connection(r) : null
    },
    connections(userId) {
      return (conn.prepare(`SELECT ${CONNECTION_READ_COLS} FROM inbox_connections WHERE company_id = ? AND user_id = ? ORDER BY channel`)
        .all(companyId, userId) as ConnectionRow[]).map(connection)
    },
    connected(channel) {
      return (conn.prepare(`SELECT ${CONNECTION_READ_COLS} FROM inbox_connections WHERE company_id = ? AND channel = ? ORDER BY user_id`)
        .all(companyId, channel) as ConnectionRow[]).map(connection)
    },
    putConnection(row) {
      conn.prepare(`INSERT INTO inbox_connections (company_id, ${CONNECTION_COLS}) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(company_id, user_id, channel) DO UPDATE SET connected_at = excluded.connected_at, checked_until = excluded.checked_until`)
        .run(companyId, row.userId, row.channel, row.connectedAt, row.checkedUntil)
    },
    setCheckedUntil(userId, channel, at) {
      conn.prepare('UPDATE inbox_connections SET checked_until = ? WHERE company_id = ? AND user_id = ? AND channel = ?').run(at, companyId, userId, channel)
    },
    setLeftCursor(userId, channel, cursor) {
      conn.prepare('UPDATE inbox_connections SET left_cursor = ? WHERE company_id = ? AND user_id = ? AND channel = ?').run(cursor, companyId, userId, channel)
    },
    putArchived(interactionId, entryVersion, sourceRefs) {
      conn.prepare(`INSERT INTO inbox_archived (company_id, interaction_id, entry_version, source_refs) VALUES (?, ?, ?, ?)
        ON CONFLICT(company_id, interaction_id, entry_version) DO UPDATE SET source_refs = excluded.source_refs`)
        .run(companyId, interactionId, entryVersion, JSON.stringify(sourceRefs))
    },
    archived(interactionId, entryVersion) {
      const r = conn.prepare('SELECT source_refs FROM inbox_archived WHERE company_id = ? AND interaction_id = ? AND entry_version = ?')
        .get(companyId, interactionId, entryVersion) as { source_refs: string } | undefined
      if (!r) return null
      try {
        const v = JSON.parse(r.source_refs) as unknown
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null
      } catch { return null }
    },
    addGap(row) {
      conn.prepare('INSERT INTO inbox_gaps (company_id, user_id, channel, gap_from, gap_to, noted_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(companyId, row.userId, row.channel, row.from, row.to, row.notedAt)
    },
    gaps(userId) {
      return (conn.prepare('SELECT user_id, channel, gap_from, gap_to, noted_at FROM inbox_gaps WHERE company_id = ? AND user_id = ? ORDER BY seq')
        .all(companyId, userId) as GapRow[]).map(gap)
    },
    schedule(interactionId) {
      const r = conn.prepare(`SELECT ${SCHEDULE_COLS} FROM inbox_schedules WHERE company_id = ? AND interaction_id = ?`).get(companyId, interactionId) as ScheduleRow | undefined
      return r ? schedule(r) : null
    },
    startSchedule(row) {
      return conn.prepare(`INSERT INTO inbox_schedules (company_id, interaction_id, user_id, state, event_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, interaction_id) DO NOTHING`)
        .run(companyId, row.interactionId, row.userId, row.state, row.eventId, row.createdAt, row.createdAt).changes === 1
    },
    moveSchedule(interactionId, from, change, at) {
      if (from.length === 0) return false
      const cols: Array<[string, unknown]> = []
      if (change.state !== undefined) cols.push(['state', change.state])
      if (change.startMs !== undefined) cols.push(['start_ms', change.startMs])
      if (change.endMs !== undefined) cols.push(['end_ms', change.endMs])
      if (change.entryVersion !== undefined) cols.push(['entry_version', change.entryVersion])
      if (change.attempts !== undefined) cols.push(['attempts', change.attempts])
      if (change.nextTryMs !== undefined) cols.push(['next_try_ms', change.nextTryMs])
      if (change.createdAt !== undefined) cols.push(['created_at', change.createdAt])
      const set = [...cols.map(([c]) => `${c} = ?`), 'updated_at = ?'].join(', ')
      return conn.prepare(`UPDATE inbox_schedules SET ${set} WHERE company_id = ? AND interaction_id = ? AND state IN (${from.map(() => '?').join(', ')})`)
        .run(...cols.map(([, v]) => v), at, companyId, interactionId, ...from).changes === 1
    },
    leaseSchedule(interactionId, state, seenNextTryMs, nowMs, untilMs, at) {
      return conn.prepare(`UPDATE inbox_schedules SET next_try_ms = ?, updated_at = ? WHERE company_id = ? AND interaction_id = ? AND state = ? AND next_try_ms = ? AND next_try_ms <= ?`)
        .run(untilMs, at, companyId, interactionId, state, seenNextTryMs, nowMs).changes === 1
    },
    askScheduleAgain(interactionId, at) {
      return conn.prepare(`UPDATE inbox_schedules SET asked = asked + 1, updated_at = ? WHERE company_id = ? AND interaction_id = ? AND state = 'reading'`)
        .run(at, companyId, interactionId).changes === 1
    },
    schedulesDue(states, nowMs, limit) {
      if (states.length === 0) return []
      return (conn.prepare(`SELECT ${SCHEDULE_COLS} FROM inbox_schedules WHERE company_id = ? AND state IN (${states.map(() => '?').join(', ')}) AND next_try_ms <= ?
        ORDER BY next_try_ms, created_at LIMIT ?`).all(companyId, ...states, nowMs, limit) as ScheduleRow[]).map(schedule)
    },
  }
}
