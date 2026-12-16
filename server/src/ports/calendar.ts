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

/** One event ACB puts on a member's own calendar (a meeting time her reply settled, `shared/core/reply-schedule.ts`). */
export interface CalendarEventDraft {
  /** ACB's own id (`scheduleEventId`): the same draft twice is one event. */
  eventId: string
  title: string
  description: string
  startMs: number
  endMs: number
  timeZone: string
}

/** An event read around a slot: its id, and whether one of the given addresses organizes it or is on its guest list. */
export interface CalendarNeighbour { id: string; withAddress: boolean; attendeeCount: number }

/** Why a write did not happen: no permission (allow again), switched off / stopped, not reachable, or not known (an answer lost). */
export type CalendarWriteFailure = 'not-allowed' | 'stopped' | 'unavailable' | 'unknown'

export interface CalendarWriter {
  /**
   * Creates the event on `userId`'s **own** calendar with their own permission, inviting nobody, its details private.
   * The id was used before (never made twice): `already` when that event is there (a retry after a lost answer),
   * `gone` when it was deleted since. Never throws.
   */
  create(companyId: string, userId: string, draft: CalendarEventDraft): Promise<{ ok: true; outcome: 'created' | 'already' | 'gone' } | { ok: false; reason: CalendarWriteFailure }>
  /** Deletes one event ACB made (by its id) from `userId`'s own calendar; `gone` when it is not there any more. Never throws. */
  remove(companyId: string, userId: string, eventId: string): Promise<{ ok: true; outcome: 'removed' | 'gone' } | { ok: false; reason: CalendarWriteFailure }>
  /**
   * The events of `userId`'s own calendar overlapping [fromMs, toMs) (cancelled and declined ones left out), each with
   * whether one of `addresses` (a whole address, or `@domain` for anyone there) organizes it or is on its guest list.
   * The addresses never leave the implementation. Every page is read; more than a few pages answer `unavailable`
   * (never a partial list: a missed invitation would mean two events).
   */
  around(companyId: string, userId: string, fromMs: number, toMs: number, addresses: readonly string[]): Promise<{ ok: true; events: CalendarNeighbour[] } | { ok: false; reason: CalendarWriteFailure }>
}
