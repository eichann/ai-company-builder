/**
 * SQLite storage of 任せた催促 (ports/entrusted-reminders.ts), bound to one company — built only by the company handle
 * (adapters/sqlite/company-data.ts), every statement limited to `companyId`. The triggers of
 * db/schema/entrusted-reminders.ts keep it unrewritten and each round sent once.
 */
import type Database from 'better-sqlite3'
import type { EntrustedReminderRepository, EntrustedReminderRow, ReminderRoundRow, ReminderRoundState } from '../../ports/entrusted-reminders'

type RRow = {
  id: string; user_id: string; press_id: string; record_id: string; content: string | null; content_hash: string; round_count: number; subject: string | null
  entrusted_at: string; look_id: string | null; look_started_at: string | null; look_answered: number; ended_at: string | null; end_reason: string | null; end_said: string | null
}
const toReminder = (r: RRow): EntrustedReminderRow => ({
  id: r.id, userId: r.user_id, pressId: r.press_id, recordId: r.record_id, content: r.content, hash: r.content_hash, rounds: r.round_count, subject: r.subject,
  entrustedAt: r.entrusted_at, lookId: r.look_id, lookStartedAt: r.look_started_at, lookAnswered: r.look_answered === 1, endedAt: r.ended_at, endReason: r.end_reason, endSaid: r.end_said,
})
type TRow = {
  round: number; from_at: string; until_at: string; state: string; reason: string | null; to_user: string | null; look_id: string | null
  claimed_at: string | null; settled_at: string | null; sent_ref: string | null
}
const toRound = (r: TRow): ReminderRoundRow => ({
  round: r.round, from: r.from_at, until: r.until_at, state: r.state as ReminderRoundState, reason: r.reason, to: r.to_user, lookId: r.look_id,
  claimedAt: r.claimed_at, settledAt: r.settled_at, sentRef: r.sent_ref,
})
const COLUMNS = 'id, user_id, press_id, record_id, content, content_hash, round_count, subject, entrusted_at, look_id, look_started_at, look_answered, ended_at, end_reason, end_said'

export function sqliteEntrustedReminderRepository(conn: Database.Database, companyId: string): EntrustedReminderRepository {
  const one = (r: unknown) => (r ? toReminder(r as RRow) : null)
  return {
    insert(row, rounds) {
      return conn.transaction(() => {
        const made = conn.prepare(`INSERT INTO entrusted_reminders (id, company_id, user_id, press_id, record_id, content, content_hash, round_count, subject, entrusted_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM entrusted_reminders WHERE company_id = ? AND ((user_id = ? AND press_id = ?) OR (record_id = ? AND ended_at IS NULL)))`)
          .run(row.id, companyId, row.userId, row.pressId, row.recordId, row.content, row.hash, rounds.length, row.subject, row.entrustedAt,
            companyId, row.userId, row.pressId, row.recordId)
        if (made.changes !== 1) return false
        const add = conn.prepare('INSERT INTO entrusted_reminder_rounds (company_id, reminder_id, round, from_at, until_at) VALUES (?, ?, ?, ?, ?)')
        rounds.forEach((r, i) => add.run(companyId, row.id, i + 1, r.from, r.until))
        return true
      })()
    },
    byId(id) {
      return one(conn.prepare(`SELECT ${COLUMNS} FROM entrusted_reminders WHERE company_id = ? AND id = ?`).get(companyId, id))
    },
    byPress(userId, pressId) {
      return one(conn.prepare(`SELECT ${COLUMNS} FROM entrusted_reminders WHERE company_id = ? AND user_id = ? AND press_id = ?`).get(companyId, userId, pressId))
    },
    live(after, limit) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM entrusted_reminders WHERE company_id = ? AND ended_at IS NULL AND id > ? ORDER BY id LIMIT ?`)
        .all(companyId, after, limit) as RRow[]).map(toReminder)
    },
    recentOf(userId, endedSince) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM entrusted_reminders WHERE company_id = ? AND user_id = ? AND (ended_at IS NULL OR ended_at >= ?) ORDER BY entrusted_at DESC, id`)
        .all(companyId, userId, endedSince) as RRow[]).map(toReminder)
    },
    liveOf(userId) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM entrusted_reminders WHERE company_id = ? AND user_id = ? AND ended_at IS NULL ORDER BY entrusted_at, id`)
        .all(companyId, userId) as RRow[]).map(toReminder)
    },
    rounds(id) {
      return (conn.prepare(`SELECT round, from_at, until_at, state, reason, to_user, look_id, claimed_at, settled_at, sent_ref
          FROM entrusted_reminder_rounds WHERE company_id = ? AND reminder_id = ? ORDER BY round`).all(companyId, id) as TRow[]).map(toRound)
    },
    setSubject(id, subject) {
      return conn.prepare('UPDATE entrusted_reminders SET subject = ? WHERE company_id = ? AND id = ? AND subject IS NULL AND ended_at IS NULL')
        .run(subject, companyId, id).changes === 1
    },
    startLook(id, lookId, at) {
      return conn.prepare('UPDATE entrusted_reminders SET look_id = ?, look_started_at = ?, look_answered = 0 WHERE company_id = ? AND id = ? AND ended_at IS NULL')
        .run(lookId, at, companyId, id).changes === 1
    },
    takeAnswer(id, lookId) {
      return conn.prepare('UPDATE entrusted_reminders SET look_answered = 1 WHERE company_id = ? AND id = ? AND look_id = ? AND look_answered = 0 AND ended_at IS NULL')
        .run(companyId, id, lookId).changes === 1
    },
    holdRound(id, round, reason) {
      conn.prepare("UPDATE entrusted_reminder_rounds SET reason = ? WHERE company_id = ? AND reminder_id = ? AND round = ? AND state = 'waiting'")
        .run(reason, companyId, id, round)
    },
    claimRound(id, round, by) {
      return conn.prepare(`UPDATE entrusted_reminder_rounds SET state = 'sending', reason = NULL, to_user = ?, look_id = ?, claimed_at = ?
          WHERE company_id = ? AND reminder_id = ? AND round = ? AND state = 'waiting'`)
        .run(by.to, by.lookId, by.at, companyId, id, round).changes === 1
    },
    settleRound(id, round, end) {
      return conn.prepare(`UPDATE entrusted_reminder_rounds SET state = ?, reason = ?, sent_ref = ?, settled_at = ?
          WHERE company_id = ? AND reminder_id = ? AND round = ? AND state = 'sending'`)
        .run(end.state, end.reason, end.sentRef, end.at, companyId, id, round).changes === 1
    },
    skipRound(id, round, reason, at) {
      return conn.prepare(`UPDATE entrusted_reminder_rounds SET state = 'skipped', reason = ?, settled_at = ?
          WHERE company_id = ? AND reminder_id = ? AND round = ? AND state = 'waiting'`)
        .run(reason, at, companyId, id, round).changes === 1
    },
    end(id, reason, said, at) {
      return conn.prepare('UPDATE entrusted_reminders SET ended_at = ?, end_reason = ?, end_said = ? WHERE company_id = ? AND id = ? AND ended_at IS NULL')
        .run(at, reason, said, companyId, id).changes === 1
    },
    sendingBefore(before, limit) {
      return conn.prepare(`SELECT reminder_id AS id, round FROM entrusted_reminder_rounds
          WHERE company_id = ? AND state = 'sending' AND claimed_at <= ? ORDER BY claimed_at, reminder_id, round LIMIT ?`)
        .all(companyId, before, limit) as Array<{ id: string; round: number }>
    },
    remindedSince(about, to, since) {
      return conn.prepare(`SELECT 1 FROM entrusted_reminder_rounds t JOIN entrusted_reminders r ON r.company_id = t.company_id AND r.id = t.reminder_id
          WHERE t.company_id = ? AND t.to_user = ? AND t.state IN ('sending', 'sent', 'unknown') AND t.claimed_at >= ? AND (r.record_id = ? OR r.subject = ?) LIMIT 1`)
        .get(companyId, to, since, about.recordId, about.subject) !== undefined
    },
    clearContent(before, at) {
      return conn.prepare('UPDATE entrusted_reminders SET content = NULL, subject = NULL, end_said = NULL, content_cleared_at = ? WHERE company_id = ? AND ended_at < ? AND content IS NOT NULL')
        .run(at, companyId, before).changes
    },
  }
}
