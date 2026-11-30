/**
 * The member's own calendar for today (stage 2 S7a, `.claude/rules/calendar.md`):
 * the task list shows today's meetings next to the tasks, read now and never
 * stored. Provider-neutral on purpose — Google today, the core role
 * 「予定を読む」 (stage 3) later — so nothing here names a service.
 */

/**
 * The time zone "today" is taken in. There is no per-company setting yet;
 * every company works in Japan time until one exists (the server asks
 * `timeZoneOf(companyId)`, so a setting replaces this in one place).
 */
export const DEFAULT_COMPANY_TIME_ZONE = 'Asia/Tokyo'

/**
 * Why today's list is empty without being "no meetings" — a plain flag, never an error:
 * - `not-connected`: the member has not allowed reading their calendar (or the permission ended);
 * - `stopped`: the company's connection is off, not set up or stopped;
 * - `unavailable`: the calendar could not be read just now.
 */
export type CalendarTodayReason = 'not-connected' | 'stopped' | 'unavailable'

/** One meeting of the member's own calendar. No attendee address or name, ever. */
export interface CalendarEvent {
  /** The calendar's own opaque id of the event (for list keys and later links). */
  id: string
  title: string
  /** ISO 8601 (UTC). An all-day event spans its own days (the company's midnights), cut to the window read. */
  start: string
  end: string
  allDay: boolean
  /** It has a video call (Meet and the like) rather than only a place. */
  online: boolean
  /** People invited, the member included (rooms and other resources not counted). */
  attendeeCount: number
  /** Someone outside the company's own domain is invited. */
  hasExternalAttendees: boolean
}

/** The offset of `timeZone` from UTC at instant `atMs`, in milliseconds. */
function offsetMs(timeZone: string, atMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(atMs))
  const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(p => p.type === type)?.value ?? 0)
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'))
  return asUtc - Math.floor(atMs / 1000) * 1000
}

/** Local midnight of the calendar day (y, m, d) in `timeZone`, as an instant. */
function midnight(timeZone: string, y: number, m: number, d: number, nearMs: number): number {
  const guess = Date.UTC(y, m, d) - offsetMs(timeZone, nearMs)
  return Date.UTC(y, m, d) - offsetMs(timeZone, guess)
}

/** The calendar date (y, m, d) as `YYYY-MM-DD` (d may run past the month: it is normalized). */
function dateText(y: number, m: number, d: number): string {
  const t = new Date(Date.UTC(y, m, d))
  return `${String(t.getUTCFullYear()).padStart(4, '0')}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`
}

/**
 * The most company days 「予定を見る」 reads at once (とまり's N10, `calendar.md` "The next days"):
 * today and the 13 days after it — enough for "next week" from any day of this one.
 */
export const CALENDAR_UPCOMING_MAX_DAYS = 14

/**
 * `days` company days from today in `timeZone` at `nowMs`: the first and last date (`YYYY-MM-DD`)
 * and [from, to) as instants (local midnight of today to local midnight after the last day).
 */
export function daysWindow(nowMs: number, timeZone: string, days: number): { firstDate: string; lastDate: string; from: number; to: number } {
  const local = new Date(nowMs + offsetMs(timeZone, nowMs))
  const y = local.getUTCFullYear()
  const m = local.getUTCMonth()
  const d = local.getUTCDate()
  const from = midnight(timeZone, y, m, d, nowMs)
  const to = midnight(timeZone, y, m, d + days, from + days * 24 * 60 * 60 * 1000)
  return { firstDate: dateText(y, m, d), lastDate: dateText(y, m, d + days - 1), from, to }
}

/** Today in `timeZone` at `nowMs`: its date (`YYYY-MM-DD`) and [from, to) as instants. */
export function dayWindow(nowMs: number, timeZone: string): { date: string; from: number; to: number } {
  const { firstDate, from, to } = daysWindow(nowMs, timeZone, 1)
  return { date: firstDate, from, to }
}

/**
 * The company's local date and time at `nowMs` in `timeZone`, `YYYY-MM-DDTHH:MM` (no zone). Rules
 * that speak of company time compare these as text (they sort as time). Moved here from the
 * server's notices (which re-export it) so `shared/core` rules (`insights.ts`) use the same one.
 */
export function companyNow(nowMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(nowMs))
  const p = (type: Intl.DateTimeFormatPartTypes) => parts.find(x => x.type === type)?.value ?? '00'
  return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}`
}

/**
 * The instant of a company-local `YYYY-MM-DDTHH:MM` in `timeZone` (the inverse of `companyNow`;
 * a time a clock change skips or repeats lands on one of its instants). NaN when malformed.
 */
export function companyTimeMs(local: string, timeZone: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local)
  if (!m) return NaN
  const asUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]))
  const guess = asUtc - offsetMs(timeZone, asUtc)
  return asUtc - offsetMs(timeZone, guess)
}

/** An overdue notice is written from this hour (company time) of the first business day after the due's day (A-2, `notifications.md`). */
export const OVERDUE_NOTICE_HOUR = 9
