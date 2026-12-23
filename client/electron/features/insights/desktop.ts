// 気づき's Mac notification (orchestrator design 2026-11-28 §2-5 D3 / D4, §3-4, §5-2; stage 1 PR 1-3;
// .claude/rules/notifications.md "気づき in the app"). Only from a review's answer (`POST /me/insights-review`) that
// the server allowed one for (`review.desktop`: it counts at most the member's `desktopPerDay` (default 2) a member and company day, inside working hours of
// a business day, not absent — on its own clock); here, on top of that, this PC:
//   - shows each insight at most once (`<userData>/insights-notified.json`: company id + insight key, no text), also
//     across a restart; a review whose new ones were all shown here already shows nothing;
//   - shows at most the member's day limit (`perDay`, else `INSIGHTS_DESKTOP_PER_DAY` = 2) a company day, all companies together — the day and the hour are
//     the answer's `checkedAt` (the server's company time), never this PC's clock;
//   - shows nothing outside 9:00–18:00 of that answer (`inWorkingHours`; company holidays the server decided);
//   - leaves out a kind the member muted, and a key that is not among the answer's items.
// The words are `insightsDesktopNotice` (shared/core/insight-words.ts): how many, and where to look — never a title,
// a name or an id, since the lock screen shows them. The record is written **before** the notification is shown, and
// when it cannot be written nothing is shown: a notification lost is better than one shown twice.

import fs from 'node:fs'
import { INSIGHT_LIMITS, inWorkingHours, parseInsightKey } from '../../../../shared/core/insights'
import { insightsDesktopNotice } from '../../../../shared/core/insight-words'
import type { InsightsState } from '../../../shared/insights'
import { safeLog, type SafeLog } from '../../app-log'

/** What a review answered, as main parsed it (watch.ts `onReviewed`). */
export interface InsightsReviewed {
  state: InsightsState
  /** Keys this review put at the head. */
  fresh: string[]
  /** The server allows a Mac notification for them (its day's count, working hours, not absent). */
  desktop: boolean
}

/** What this PC remembers (ids and counts only). */
export interface InsightsNotified {
  /** The company day `count` is for (`YYYY-MM-DD`, from the server's `checkedAt`). */
  day: string
  /** Mac notifications of 気づき shown on this PC that day, all companies together. */
  count: number
  /** `<companyId>/<insight key>` already notified on this PC (the newest `NOTIFIED_KEEP`). */
  keys: string[]
}

export interface InsightsNotifiedStore {
  load(): unknown
  save(record: InsightsNotified): void
}

/**
 * At most this many 気づき Mac notifications on a PC per company day (design D3: 「1日2回まで」) — the default; the member's
 * own tuning of the company on screen (`InsightTuning.desktopPerDay`, `tuning.ts`) replaces it.
 */
export const INSIGHTS_DESKTOP_PER_DAY = INSIGHT_LIMITS.desktopPerDay
/** Keys remembered as notified (older ones were put at the head long ago: they are not fresh again). */
const NOTIFIED_KEEP = 500
const ENTRY_MAX = 300
const DAY = /^\d{4}-\d{2}-\d{2}$/
const EMPTY: InsightsNotified = Object.freeze({ day: '', count: 0, keys: [] }) as InsightsNotified

/** A stored record as it may be read back (anything else: none). */
export function notifiedOf(raw: unknown): InsightsNotified {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return EMPTY
  const r = raw as Record<string, unknown>
  const day = typeof r.day === 'string' && DAY.test(r.day) ? r.day : ''
  const count = typeof r.count === 'number' && Number.isInteger(r.count) && r.count >= 0 ? r.count : 0
  const keys = Array.isArray(r.keys) ? r.keys.filter((k): k is string => typeof k === 'string' && k.length <= ENTRY_MAX) : []
  return { day, count: day ? count : 0, keys: keys.slice(-NOTIFIED_KEEP) }
}

/**
 * The notification one review gives on this PC, and the record after it — or null: nothing to show (the server did
 * not allow one, outside working hours, the day's limit used, nothing new to this PC, the watch off).
 */
export function insightsDesktopDecision(companyId: string, reviewed: InsightsReviewed, before: InsightsNotified, perDay: number = INSIGHTS_DESKTOP_PER_DAY):
  { notice: { title: string; body: string }; record: InsightsNotified } | null {
  const { state } = reviewed
  if (!reviewed.desktop || !state.available || state.unreached || !inWorkingHours(state.checkedAt)) return null
  const day = state.checkedAt.slice(0, 10)
  // A day before the one remembered (another company's zone, a server clock set back): counted as used up — the
  // day never goes back and starts the count again.
  if (before.day !== '' && day < before.day) return null
  const usedToday = before.day === day ? before.count : 0
  if (usedToday >= perDay) return null
  const shown = new Set(before.keys)
  const muted = new Set<string>(state.mutedKinds)
  const onPanel = new Set(state.items.filter(i => i.head).map(i => i.key))
  const fresh = [...new Set(reviewed.fresh)].filter(key => {
    const parsed = parseInsightKey(key)
    return parsed !== null && !muted.has(parsed.kind) && onPanel.has(key) && !shown.has(`${companyId}/${key}`)
  })
  if (fresh.length === 0) return null
  return {
    notice: insightsDesktopNotice(fresh.length),
    record: { day, count: usedToday + 1, keys: [...before.keys, ...fresh.map(k => `${companyId}/${k}`)].slice(-NOTIFIED_KEEP) },
  }
}

export function createInsightsDesktop(deps: {
  /** The shell's notification; its click opens 受け箱 of `companyId` (main.ts). */
  notify: (title: string, body: string, companyId: string) => void
  store: InsightsNotifiedStore
  /** The member's own day limit for this company (`tuning.ts`); left out = `INSIGHTS_DESKTOP_PER_DAY`. */
  perDay?: (companyId: string) => number | undefined
  log?: Pick<SafeLog, 'warn'>
}) {
  const log = deps.log ?? safeLog
  let record: InsightsNotified | null = null
  const current = (): InsightsNotified => {
    if (record === null) {
      try { record = notifiedOf(deps.store.load()) } catch { record = EMPTY }
    }
    return record
  }
  return {
    /** A review's answer for the company on screen (watch.ts, only when kept: not stale, not off). */
    reviewed(companyId: string, reviewed: InsightsReviewed): void {
      const decision = insightsDesktopDecision(companyId, reviewed, current(), deps.perDay?.(companyId) ?? INSIGHTS_DESKTOP_PER_DAY)
      if (!decision) return
      try {
        deps.store.save(decision.record)
      } catch {
        // Not remembered → not shown: after a restart it could be shown a second time.
        log.warn('[insights] the Mac notification was not shown: this PC could not remember it')
        return
      }
      record = decision.record
      try { deps.notify(decision.notice.title, decision.notice.body, companyId) } catch { /* the panel still shows them */ }
    },
  }
}

export type InsightsDesktop = ReturnType<typeof createInsightsDesktop>

/** `<userData>/insights-notified.json` (owner only, ids and counts). A missing or broken file reads as none. */
export function fileInsightsNotifiedStore(file: string): InsightsNotifiedStore {
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown } catch { return null }
    },
    // Replaced whole (a temporary file, flushed, renamed over it): a failed write keeps the last record, never a
    // truncated file that would read as none and notify again.
    save(record) {
      const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
      try {
        const fd = fs.openSync(temporary, 'wx', 0o600)
        try { fs.writeFileSync(fd, JSON.stringify(record)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
        fs.renameSync(temporary, file)
      } finally {
        try { fs.unlinkSync(temporary) } catch { /* renamed, or never made */ }
      }
    },
  }
}
