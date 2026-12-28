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

/**
 * `GET /api/records-ai/calendar/busy?from=&to=` — when the member is taken in [from, to) on their own calendar,
 * read now (nothing stored), for the AI's `calendar_free_slots` (`calendar.md` "Free slots for the AI"). The times
 * only: never a title, a place, attendees or an id. Not being able to read is not an error: `busy` is empty and
 * `reason` says why — and then no time may be called free.
 */
export interface CalendarBusyView {
  /** The span read, ISO 8601 UTC. */
  from: string
  to: string
  timeZone: string
  /** Taken times, sorted, overlapping ones merged; ISO 8601 UTC. */
  busy: Array<{ start: string; end: string }>
  /** The company's own holidays within the span (weekends and public holidays are the rule's own). */
  companyHolidays: string[]
  reason: CalendarTodayReason | null
}

/**
 * A consultation's proposed event, asked about before its card is pressed (`POST /me/calendar/entries/:id/check`):
 * `added` when the card's own event is already there as shown, `changed` when it is there but was moved or edited on
 * the calendar since, `gone` when it was deleted. `overlap`: another event of the member's takes some of that
 * time (null: could not be read).
 */
export interface CalendarEntryCheck {
  state: 'ready' | 'added' | 'changed' | 'gone' | 'not-allowed' | 'stopped' | 'unavailable'
  overlap: boolean | null
}

/**
 * The answer to the member's press (`PUT` / `DELETE /me/calendar/entries/:id`): `gone` = that event was deleted
 * before and is never made again; `has-guests` = it was not deleted, because people are invited to it now; `unknown` = the answer was lost, and pressing again cannot make a second one.
 */
export type CalendarEntryWrite =
  | { outcome: 'added' | 'removed' | 'gone' | 'has-guests' }
  | { outcome: 'failed'; reason: 'not-allowed' | 'stopped' | 'unavailable' | 'unknown' }
