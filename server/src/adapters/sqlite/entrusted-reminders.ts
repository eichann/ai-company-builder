/**
 * SQLite storage of 任せた催促 (ports/entrusted-reminders.ts), bound to one company — built only by the company handle
 * (adapters/sqlite/company-data.ts), every statement limited to `companyId`. The keys and triggers of
 * db/schema/entrusted-reminders.ts keep it unrewritten, and one person reminded once in a round.
 */
import type Database from 'better-sqlite3'
import type { EntrustedReminderRepository, EntrustedReminderRow, ReminderPersonRow, ReminderRoundRow, ReminderSendRow } from '../../ports/entrusted-reminders'

type RRow = {
  id: string; user_id: string; press_id: string; record_id: string; content: string | null; content_hash: string; round_count: number; text_count: number; subject: string | null
  entrusted_at: string; look_id: string | null; look_started_at: string | null; look_answered: number; ended_at: string | null; end_reason: string | null; end_said: string | null
}
const toReminder = (r: RRow): EntrustedReminderRow => ({
  id: r.id, userId: r.user_id, pressId: r.press_id, recordId: r.record_id, content: r.content, hash: r.content_hash, rounds: r.round_count, texts: r.text_count, subject: r.subject,
  entrustedAt: r.entrusted_at, lookId: r.look_id, lookStartedAt: r.look_started_at, lookAnswered: r.look_answered === 1, endedAt: r.ended_at, endReason: r.end_reason, endSaid: r.end_said,
})
const COLUMNS = 'id, user_id, press_id, record_id, content, content_hash, round_count, text_count, subject, entrusted_at, look_id, look_started_at, look_answered, ended_at, end_reason, end_said'

export function sqliteEntrustedReminderRepository(conn: Database.Database, companyId: string): EntrustedReminderRepository {
  const one = (r: unknown) => (r ? toReminder(r as RRow) : null)
  return {
    insert(row, rounds, people) {
      return conn.transaction(() => {
        const made = conn.prepare(`INSERT INTO entrusted_reminders (id, company_id, user_id, press_id, record_id, content, content_hash, round_count, text_count, subject, entrusted_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM entrusted_reminders WHERE company_id = ? AND ((user_id = ? AND press_id = ?) OR (record_id = ? AND ended_at IS NULL)))`)
          .run(row.id, companyId, row.userId, row.pressId, row.recordId, row.content, row.hash, rounds.length, row.texts, row.subject, row.entrustedAt,
            companyId, row.userId, row.pressId, row.recordId)
        if (made.changes !== 1) return false
        const add = conn.prepare('INSERT INTO entrusted_reminder_rounds (company_id, reminder_id, round, from_at, until_at) VALUES (?, ?, ?, ?, ?)')
        rounds.forEach((r, i) => add.run(companyId, row.id, i + 1, r.from, r.until))
        const put = conn.prepare('INSERT INTO entrusted_reminder_people (company_id, reminder_id, step, member) VALUES (?, ?, ?, ?)')
        for (const p of people) put.run(companyId, row.id, p.step, p.member)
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
    sentInto(conversation) {
      return (conn.prepare(`SELECT ${COLUMNS} FROM entrusted_reminders r WHERE company_id = ? AND ended_at IS NULL
            AND EXISTS (SELECT 1 FROM entrusted_reminder_sends t WHERE t.company_id = r.company_id AND t.reminder_id = r.id AND t.sent_ref = ?) ORDER BY id`)
        .all(companyId, conversation) as RRow[]).map(toReminder)
    },
    rounds(id) {
      return conn.prepare(`SELECT round, from_at AS "from", until_at AS "until", state, reason
          FROM entrusted_reminder_rounds WHERE company_id = ? AND reminder_id = ? ORDER BY round`).all(companyId, id) as ReminderRoundRow[]
    },
    people(id) {
      return conn.prepare(`SELECT step, member, turn, since_at AS since, turn_no AS turnNo, quiet_at AS quietAt, quiet_why AS quietWhy, name, destination
          FROM entrusted_reminder_people WHERE company_id = ? AND reminder_id = ? ORDER BY step, member`).all(companyId, id) as ReminderPersonRow[]
    },
    sends(id) {
      return conn.prepare(`SELECT round, to_user AS "to", step, turn_no AS turnNo, nth, state, reason, look_id AS lookId, claimed_at AS claimedAt, settled_at AS settledAt, sent_ref AS sentRef
          FROM entrusted_reminder_sends WHERE company_id = ? AND reminder_id = ? ORDER BY round, step, to_user`).all(companyId, id) as ReminderSendRow[]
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
    addPerson(id, person) {
      conn.prepare('INSERT OR IGNORE INTO entrusted_reminder_people (company_id, reminder_id, step, member, name, destination) VALUES (?, ?, ?, ?, ?, ?)')
        .run(companyId, id, person.step, person.member, person.name, person.destination)
    },
    moved(id, member, destination, since) {
      return conn.prepare(`UPDATE entrusted_reminder_people SET destination = ?, since_at = ?, turn_no = turn_no + 1
          WHERE company_id = ? AND reminder_id = ? AND member = ? AND destination IS NOT NULL AND destination <> ?`)
        .run(destination, since, companyId, id, member, destination).changes > 0
    },
    seeTurns(id, now) {
      conn.transaction(() => {
        const on = new Set(now.map(p => JSON.stringify([p.step, p.member])))
        const off = conn.prepare("UPDATE entrusted_reminder_people SET turn = 'off' WHERE company_id = ? AND reminder_id = ? AND step = ? AND member = ?")
        for (const p of this.people(id)) if (p.turn !== 'off' && !on.has(JSON.stringify([p.step, p.member]))) off.run(companyId, id, p.step, p.member)
        const put = conn.prepare(`UPDATE entrusted_reminder_people SET since_at = CASE WHEN turn = 'off' THEN ? ELSE since_at END,
              turn_no = CASE WHEN turn = 'off' THEN turn_no + 1 ELSE turn_no END, turn = 'on'
            WHERE company_id = ? AND reminder_id = ? AND step = ? AND member = ?`)
        for (const p of now) put.run(p.since, companyId, id, p.step, p.member)
      })()
    },
    turnsUnread(id) {
      conn.prepare("UPDATE entrusted_reminder_people SET turn = 'unread' WHERE company_id = ? AND reminder_id = ? AND turn = 'on'").run(companyId, id)
    },
    quiet(id, person, why, at) {
      return conn.prepare('UPDATE entrusted_reminder_people SET quiet_at = ?, quiet_why = ? WHERE company_id = ? AND reminder_id = ? AND step = ? AND member = ? AND quiet_at IS NULL')
        .run(at, why, companyId, id, person.step, person.member).changes > 0
    },
    claimSend(id, send) {
      return conn.prepare(`INSERT INTO entrusted_reminder_sends (company_id, reminder_id, round, to_user, step, turn_no, nth, look_id, claimed_at)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM entrusted_reminders WHERE company_id = ? AND id = ? AND ended_at IS NULL)
            AND EXISTS (SELECT 1 FROM entrusted_reminder_rounds WHERE company_id = ? AND reminder_id = ? AND round = ? AND state = 'waiting')
            AND EXISTS (SELECT 1 FROM entrusted_reminder_people WHERE company_id = ? AND reminder_id = ? AND step = ? AND member = ? AND turn = 'on' AND turn_no = ? AND quiet_at IS NULL)
          ON CONFLICT DO NOTHING`)
        .run(companyId, id, send.round, send.to, send.step, send.turnNo, send.nth, send.lookId, send.at,
          companyId, id, companyId, id, send.round, companyId, id, send.step, send.to, send.turnNo).changes === 1
    },
    settleSend(id, round, to, end) {
      return conn.prepare(`UPDATE entrusted_reminder_sends SET state = ?, reason = ?, sent_ref = ?, settled_at = ?
          WHERE company_id = ? AND reminder_id = ? AND round = ? AND to_user = ? AND state = 'sending'`)
        .run(end.state, end.reason, end.sentRef, end.at, companyId, id, round, to).changes === 1
    },
    roundOver(id, round, reason, at) {
      return conn.prepare(`UPDATE entrusted_reminder_rounds SET state = 'over', reason = ?, over_at = ?
          WHERE company_id = ? AND reminder_id = ? AND round = ? AND state = 'waiting'`)
        .run(reason, at, companyId, id, round).changes === 1
    },
    end(id, reason, said, at) {
      return conn.prepare('UPDATE entrusted_reminders SET ended_at = ?, end_reason = ?, end_said = ? WHERE company_id = ? AND id = ? AND ended_at IS NULL')
        .run(at, reason, said, companyId, id).changes === 1
    },
    sendingBefore(before, limit) {
      return conn.prepare(`SELECT reminder_id AS id, round, to_user AS "to" FROM entrusted_reminder_sends
          WHERE company_id = ? AND state = 'sending' AND claimed_at <= ? ORDER BY claimed_at, reminder_id, round, to_user LIMIT ?`)
        .all(companyId, before, limit) as Array<{ id: string; round: number; to: string }>
    },
    remindedSince(about, to, since, but) {
      return conn.prepare(`SELECT 1 FROM entrusted_reminder_sends t JOIN entrusted_reminders r ON r.company_id = t.company_id AND r.id = t.reminder_id
          WHERE t.company_id = ? AND t.to_user = ? AND t.state IN ('sending', 'sent', 'unknown') AND t.claimed_at >= ? AND (r.record_id = ? OR r.subject = ?)
            AND NOT (t.reminder_id IS ? AND t.round IS ?) LIMIT 1`)
        .get(companyId, to, since, about.recordId, about.subject, but?.id ?? null, but?.round ?? null) !== undefined
    },
    lastTo(userId, recordId, to) {
      const row = conn.prepare(`SELECT t.reminder_id AS id, t.round, t.state, t.claimed_at AS claimedAt, t.settled_at AS settledAt
          FROM entrusted_reminder_sends t JOIN entrusted_reminders r ON r.company_id = t.company_id AND r.id = t.reminder_id
          WHERE t.company_id = ? AND t.to_user = ? AND t.state IN ('sending', 'sent', 'unknown') AND r.user_id = ? AND r.record_id = ?
          ORDER BY t.claimed_at DESC, t.reminder_id, t.round DESC LIMIT 1`).get(companyId, to, userId, recordId)
      return (row as ReturnType<EntrustedReminderRepository['lastTo']> | undefined) ?? null
    },
    clearContent(before, at) {
      return conn.transaction(() => {
        conn.prepare(`UPDATE entrusted_reminder_people SET name = NULL, destination = NULL WHERE company_id = ?
            AND reminder_id IN (SELECT id FROM entrusted_reminders WHERE company_id = ? AND ended_at < ? AND content IS NOT NULL)`)
          .run(companyId, companyId, before)
        return conn.prepare('UPDATE entrusted_reminders SET content = NULL, subject = NULL, end_said = NULL, content_cleared_at = ? WHERE company_id = ? AND ended_at < ? AND content IS NOT NULL')
          .run(at, companyId, before).changes
      })()
    },
  }
}
