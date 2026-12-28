/**
 * One event the member puts on their own calendar from a consultation: the AI proposes it, the app's card shows it,
 * and only the member's press writes it. Nothing about it is stored by ACB — the calendar holds it, under an id made
 * from the card's, so a second press or a retry after a lost answer finds the one event.
 *
 * The same rule reads the AI's proposal, the card and the server's request: what the card shows is what is written.
 * No guest, no other calendar and no other person can be named: there is no field for one.
 */
import { parseCompanyDay } from './company-day'

export interface CalendarEntry {
  title: string
  /** The company's day, `YYYY-MM-DD`. */
  date: string
  /** The company's clock, `HH:MM`; the event ends on the day it starts. */
  start: string
  end: string
  location: string | null
  memo: string | null
}

export const CALENDAR_ENTRY_LIMITS = Object.freeze({ title: 200, location: 300, memo: 2000 })

/** A card's own id (a UUID). */
export const CALENDAR_ENTRY_ID_RE = /^[A-Za-z0-9-]{8,64}$/

export const CALENDAR_ENTRY_EVENT_PREFIX = 'acbev'

/** The event's id on the calendar: within the characters calendars take for client ids (a–v, 0–9). */
export function calendarEntryEventId(companyId: string, entryId: string): string {
  let hex = ''
  for (const b of new TextEncoder().encode(`${companyId}:${entryId}`)) hex += b.toString(16).padStart(2, '0')
  return `${CALENDAR_ENTRY_EVENT_PREFIX}${hex}`
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
// Controls, and characters that draw nothing or reorder a line (what is read on the card must be what is written).
const HIDDEN_RE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2060\u2066-\u2069\ufeff]/

function text(v: unknown, max: number, lines: boolean): string | null | undefined {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string') return undefined
  const t = v.replace(/\r\n?/g, '\n').trim()
  if (!t) return null
  if (t.length > max || HIDDEN_RE.test(t) || (!lines && t.includes('\n'))) return undefined
  return t
}

/** The entry, or null when any part of it cannot be shown and written as it is. */
export function parseCalendarEntry(raw: unknown): CalendarEntry | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const title = text(r.title, CALENDAR_ENTRY_LIMITS.title, false)
  const location = text(r.location, CALENDAR_ENTRY_LIMITS.location, false)
  const memo = text(r.memo, CALENDAR_ENTRY_LIMITS.memo, true)
  const date = parseCompanyDay(r.date)
  const { start, end } = r
  if (!title || location === undefined || memo === undefined || !date) return null
  if (typeof start !== 'string' || typeof end !== 'string' || !TIME_RE.test(start) || !TIME_RE.test(end) || end <= start) return null
  return { title, date, start, end, location, memo }
}
