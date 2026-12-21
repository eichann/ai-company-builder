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
 * One event of another person's calendar the member may see (shared/core/calendar-others.ts). Only these: never a
 * description, a place, a guest, an attachment or a call link. `title` is null when the calendar shows that person's
 * times only (free/busy) or the event is marked private.
 */
export interface CalendarOtherEvent {
  /** The calendar's own id of the event; null when the calendar shows times only and gives none. */
  id: string | null
  title: string | null
  /** ISO 8601 (UTC). An all-day event spans its own days (the company's midnights), cut to the span read. */
  start: string
  end: string
  allDay: boolean
  /** Takes the time (false: shown as available). */
  busy: boolean
}

/** One calendar of the member's list, as read now. */
export interface CalendarOtherCalendar {
  /** The calendar's address (its owner), as the member put it on their list. */
  calendar: string
  /** `full`: titles and times; `free-busy`: the calendar shows this member its times only. */
  detail: 'full' | 'free-busy'
  /** By start time. */
  events: CalendarOtherEvent[]
}

/**
 * `GET /api/records-ai/calendar/others?from=&to=` and the operation `calendar.others`: the calendars on the member's
 * list, each read now with the member's own permission (nothing stored). A calendar that cannot be read now — not
 * shown to the member any more, or not answering — is left out whole, its address too; `notShown` counts them.
 * Not being able to read at all is not an error: `calendars` is empty and `reason` says why.
 */
export interface CalendarOthersView {
  from: string
  to: string
  timeZone: string
  calendars: CalendarOtherCalendar[]
  notShown: number
  reason: CalendarTodayReason | null
}

/** `GET /api/companies/:id/me/calendar/others`: the member's own list of calendars to read (「見る予定」). */
export interface CalendarPicksView {
  calendars: Array<{ calendar: string; addedAt: string }>
  /** The company's own domain: only addresses there can be added (null: not set up, nothing can be added). */
  domain: string | null
  max: number
}
