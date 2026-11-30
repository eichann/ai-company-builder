/**
 * API contract of today's calendar (stage 2 S7a, `.claude/rules/calendar.md`).
 */
import type { CalendarEvent, CalendarTodayReason } from '../core/calendar'

export type { CalendarEvent, CalendarTodayReason } from '../core/calendar'

/**
 * `GET /api/companies/:id/me/calendar/today` — the member's own meetings today,
 * read now (nothing stored). Not being able to read is not an error: the list is
 * empty and `reason` says why (null when the calendar was read).
 */
export interface CalendarToday {
  /** Today in the company's time zone, `YYYY-MM-DD`. */
  date: string
  /** The IANA time zone "today" was taken in (`Asia/Tokyo`). */
  timeZone: string
  /** All-day events first, then by start time. */
  events: CalendarEvent[]
  reason: CalendarTodayReason | null
}

/**
 * One event of the next days (とまり's N10). The neutral shape, except that an event marked
 * private in the calendar answers its time only: `title` is '' and `private` is true (the same
 * line the minutes draw: a private meeting is never read into ACB's AI).
 */
export interface CalendarUpcomingEvent extends CalendarEvent {
  private: boolean
}

/**
 * `GET /api/companies/:id/me/calendar/upcoming?days=N` — the member's own events from today
 * through `lastDate` (N company days, 1…`CALENDAR_UPCOMING_MAX_DAYS`, default the most), read
 * now (nothing stored). Not being able to read is not an error, as for today.
 */
export interface CalendarUpcoming {
  /** Today in the company's time zone, `YYYY-MM-DD`. */
  firstDate: string
  /** The last day read (inclusive), `YYYY-MM-DD`. */
  lastDate: string
  days: number
  timeZone: string
  /** By start time; at the same start, all-day events first. */
  events: CalendarUpcomingEvent[]
  reason: CalendarTodayReason | null
}
