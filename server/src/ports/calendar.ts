/**
 * Reading a member's own calendar (stage 2 S7a and とまり's N10, `.claude/rules/calendar.md`).
 * Provider-neutral: Google implements it today (`services/google-calendar.ts`);
 * the core role 「予定を読む」 routes each call to the company's connector
 * (`services/connector-role-providers.ts`) without the service or the route
 * knowing which.
 */
import type { CalendarEvent, CalendarTodayReason } from '../../shared/core/calendar'

/** One event as read, before an answer is built: the neutral shape plus what the answer decides on. */
export interface CalendarReadEvent extends CalendarEvent {
  /** Marked private in the calendar (Google: visibility private / confidential). */
  markedPrivate: boolean
}

export type CalendarRead =
  | { ok: true; events: CalendarReadEvent[] }
  | { ok: false; reason: CalendarTodayReason }

export interface CalendarReader {
  /**
   * The events of `userId`'s **own** calendar that overlap [fromMs, toMs), read now
   * with that member's own permission. An all-day event spans its own days, taken in
   * `timeZone` (the company's) and cut to the window. Never throws for a provider
   * failure: it answers the reason instead. Nothing read is stored or logged.
   */
  eventsBetween(companyId: string, userId: string, fromMs: number, toMs: number, timeZone: string): Promise<CalendarRead>
}
