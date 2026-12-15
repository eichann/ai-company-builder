/**
 * SQLite storage of 気づき's marks and reviews (ports/insights.ts, db/schema/insights.ts), limited to one
 * company: every statement binds `company_id = ?` and the member's `user_id`.
 */
import type Database from 'better-sqlite3'
import { INSIGHT_CHECKED_REASON, insightMuteKey } from '../../../shared/core/insights'
import type { InsightCountEvent, InsightDailyCountRow, InsightMarkRow, InsightRepository, InsightSurfaceRow } from '../../ports/insights'

type MarkRow = {
  insight_key: string; kind: string; state: InsightMarkRow['state']; surfaced_count: number; first_surfaced_at: string | null
  last_surfaced_at: string | null; snooze_until: string | null; acted_at: string | null; action_code: string | null
  dismiss_reason: string | null; updated_at: string
}

const MARK_COLUMNS = 'insight_key, kind, state, surfaced_count, first_surfaced_at, last_surfaced_at, snooze_until, acted_at, action_code, dismiss_reason, updated_at'

const toMark = (r: MarkRow): InsightMarkRow => ({
  key: r.insight_key, kind: r.kind, state: r.state, surfacedCount: r.surfaced_count, firstSurfacedAt: r.first_surfaced_at,
  lastSurfacedAt: r.last_surfaced_at, snoozeUntil: r.snooze_until, actedAt: r.acted_at, actionCode: r.action_code,
  dismissReason: r.dismiss_reason, updatedAt: r.updated_at,
})

/** `insight_daily_members` rows are needed only while their day can still be counted. */
const MEMBER_DAYS_KEPT = 2
const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10)

export function sqliteInsightRepository(conn: Database.Database, companyId: string): InsightRepository {
  /**
   * Add `by` to one figure of the company `day`, `kind` and `event`, the member counted once in its `members`. Called
   * inside the write's own transaction, so the figure moves exactly when the mark or review is written.
   */
  const count = (userId: string, day: string, kind: string, event: InsightCountEvent, by = 1) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('insight count: day is not a company day')
    conn.prepare('DELETE FROM insight_daily_members WHERE company_id = ? AND day < ?').run(companyId, daysBefore(day, MEMBER_DAYS_KEPT))
    const added = conn.prepare('INSERT INTO insight_daily_members (company_id, day, kind, event, user_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(companyId, day, kind, event, userId).changes
    conn.prepare(`INSERT INTO insight_daily_counts (company_id, day, kind, event, count, members) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(company_id, day, kind, event) DO UPDATE SET count = count + excluded.count, members = members + excluded.members`)
      .run(companyId, day, kind, event, by, added)
  }
  const one = (userId: string, key: string) => conn.prepare(`SELECT ${MARK_COLUMNS} FROM insight_marks WHERE company_id = ? AND user_id = ? AND insight_key = ?`)
    .get(companyId, userId, key) as MarkRow | undefined
  return {
    marks(userId) {
      return (conn.prepare(`SELECT ${MARK_COLUMNS} FROM insight_marks WHERE company_id = ? AND user_id = ? ORDER BY insight_key`)
        .all(companyId, userId) as MarkRow[]).map(toMark)
    },
    prune(userId, before) {
      conn.prepare("DELETE FROM insight_marks WHERE company_id = ? AND user_id = ? AND updated_at < ? AND insight_key NOT LIKE 'mute:%'")
        .run(companyId, userId, before)
    },
    surfaces(userId) {
      const r = conn.prepare('SELECT last_review_at, day, reviews_today, desktop_today FROM insight_surfaces WHERE company_id = ? AND user_id = ?')
        .get(companyId, userId) as { last_review_at: string | null; day: string | null; reviews_today: number; desktop_today: number } | undefined
      if (!r) return null
      const row: InsightSurfaceRow = { lastReviewAt: r.last_review_at, day: r.day, reviewsToday: r.reviews_today, desktopToday: r.desktop_today }
      return row
    },
    review(userId, seen, at, day, fresh) {
      return conn.transaction((): boolean => {
        conn.prepare('INSERT INTO insight_surfaces (company_id, user_id) VALUES (?, ?) ON CONFLICT(company_id, user_id) DO NOTHING').run(companyId, userId)
        const moved = conn.prepare(`UPDATE insight_surfaces SET last_review_at = ?, day = ?, reviews_today = ?, desktop_today = ?
            WHERE company_id = ? AND user_id = ? AND last_review_at IS ?`)
          .run(at, day.day, day.reviewsToday, day.desktopToday, companyId, userId, seen)
        if (moved.changes !== 1) return false
        const put = conn.prepare(`INSERT INTO insight_marks (company_id, user_id, insight_key, kind, state, surfaced_count, first_surfaced_at, last_surfaced_at, updated_at)
            VALUES (?, ?, ?, ?, 'surfaced', 1, ?, ?, ?)
          ON CONFLICT(company_id, user_id, insight_key) DO UPDATE SET state = 'surfaced', surfaced_count = surfaced_count + 1,
            first_surfaced_at = coalesce(first_surfaced_at, excluded.first_surfaced_at), last_surfaced_at = excluded.last_surfaced_at,
            snooze_until = NULL, updated_at = excluded.updated_at`)
        for (const f of fresh) put.run(companyId, userId, f.key, f.kind, at, at, at)
        const perKind = new Map<string, number>()
        for (const f of fresh) perKind.set(f.kind, (perKind.get(f.kind) ?? 0) + 1)
        for (const [kind, n] of perKind) count(userId, day.day, kind, 'surfaced', n)
        return true
      })()
    },
    mark(userId, key, kind, change, at, day) {
      return conn.transaction((): InsightMarkRow => {
        const before = one(userId, key)
        // Counted only as an answer to an insight put at the head — acted its first press, 後回し / 要らない once per
        // time at the head (from `surfaced`, or `acted`, which only a surfaced mark becomes): a retry, the same press
        // again, toggling 後回し / 要らない, or a key never shown (made up) counts nothing.
        const shown = !!before && before.surfaced_count > 0
        const enters = change.state === 'acted' ? shown && before!.acted_at === null : shown && (before!.state === 'surfaced' || before!.state === 'acted')
        if (enters) count(userId, day, kind, change.state)
        conn.prepare(`INSERT INTO insight_marks (company_id, user_id, insight_key, kind, state, updated_at) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(company_id, user_id, insight_key) DO NOTHING`).run(companyId, userId, key, kind, change.state === 'checked' ? 'dismissed' : change.state, at)
        if (change.state === 'snoozed') {
          conn.prepare(`UPDATE insight_marks SET state = 'snoozed', snooze_until = ?, updated_at = ?
              WHERE company_id = ? AND user_id = ? AND insight_key = ?`)
            .run(change.snoozeUntil, at, companyId, userId, key)
        } else if (change.state === 'dismissed' || change.state === 'checked') {
          // 確認した is put away as 要らない is (one rule hides both: `reviewDecision`), its own code as the reason.
          conn.prepare(`UPDATE insight_marks SET state = 'dismissed', dismiss_reason = ?, snooze_until = NULL, updated_at = ?
              WHERE company_id = ? AND user_id = ? AND insight_key = ?`)
            .run(change.state === 'checked' ? INSIGHT_CHECKED_REASON : change.reason, at, companyId, userId, key)
        } else {
          // Counted only: a 後回し or 要らない pressed meanwhile (another PC) stays as it is. Pressing again is the
          // same press: the first time and action stay.
          conn.prepare(`UPDATE insight_marks SET state = CASE WHEN state = 'surfaced' THEN 'acted' ELSE state END,
              acted_at = coalesce(acted_at, ?), action_code = coalesce(action_code, ?), updated_at = ?
              WHERE company_id = ? AND user_id = ? AND insight_key = ?`)
            .run(at, change.action, at, companyId, userId, key)
        }
        return toMark(one(userId, key) as MarkRow)
      })()
    },
    dailyCounts(from, to) {
      return conn.prepare(`SELECT day, kind, event, count, members FROM insight_daily_counts
          WHERE company_id = ? AND day >= ? AND day <= ? ORDER BY day, kind, event`).all(companyId, from, to) as InsightDailyCountRow[]
    },
    setMute(userId, kind, on, at) {
      if (on) {
        conn.prepare(`INSERT INTO insight_marks (company_id, user_id, insight_key, kind, state, updated_at) VALUES (?, ?, ?, ?, 'dismissed', ?)
            ON CONFLICT(company_id, user_id, insight_key) DO NOTHING`).run(companyId, userId, insightMuteKey(kind), kind, at)
      } else {
        conn.prepare('DELETE FROM insight_marks WHERE company_id = ? AND user_id = ? AND insight_key = ?').run(companyId, userId, insightMuteKey(kind))
      }
    },
    forgetMember(userId) {
      conn.prepare('DELETE FROM insight_marks WHERE company_id = ? AND user_id = ?').run(companyId, userId)
      conn.prepare('DELETE FROM insight_surfaces WHERE company_id = ? AND user_id = ?').run(companyId, userId)
    },
  }
}
