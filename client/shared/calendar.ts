// 「今日の予定」 in the app (stage 2 S7a, .claude/rules/calendar.md): the IPC result and the
// words built from status codes only. The server's answer is CalendarToday
// (shared/types/calendar.ts); not being able to read the calendar is part of
// that answer (an empty list with a reason), not a failure here.
import type { CalendarToday, CalendarUpcoming } from '../../shared/types/calendar'

export type { CalendarEvent, CalendarToday, CalendarTodayReason, CalendarUpcoming, CalendarUpcomingEvent } from '../../shared/types/calendar'

export type CalendarTodayResult =
  | { success: true; data: CalendarToday }
  | { success: false; offline: boolean; error: string }

/** `fresh`: read after something that changes the answer (the Google permission): never a read begun before it. */
export interface CalendarTodayOptions { fresh?: boolean }

export const CALENDAR_OFFLINE_TEXT = 'サーバーに接続できませんでした。時間をおいてもう一度お試しください。'

/** A refusal as plain Japanese, from the status only (never the server's text). */
export function calendarErrorText(status: number): string {
  if (status === 401) return 'サインインし直してから、もう一度お試しください。'
  if (status === 404) return 'このサーバーは今日の予定にまだ対応していません。'
  return `今日の予定を読めませんでした（サーバーの応答 ${status}）。`
}

/** The next days (とまり's N10): the server's CalendarUpcoming, or a failure built from the status only. */
export type CalendarUpcomingResult =
  | { success: true; data: CalendarUpcoming }
  | { success: false; offline: boolean; status: number | null }

const isEvent = (v: unknown): boolean => {
  const e = v as Record<string, unknown> | null
  return !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.title === 'string'
    && typeof e.start === 'string' && typeof e.end === 'string' && typeof e.allDay === 'boolean'
    && typeof e.online === 'boolean' && typeof e.attendeeCount === 'number' && typeof e.hasExternalAttendees === 'boolean'
}

/** The server's answer, when it has the expected shape. */
export function isCalendarToday(v: unknown): v is CalendarToday {
  const t = v as Record<string, unknown> | null
  return !!t && typeof t === 'object' && typeof t.date === 'string' && typeof t.timeZone === 'string'
    && Array.isArray(t.events) && t.events.every(isEvent)
    && (t.reason === null || t.reason === 'not-connected' || t.reason === 'stopped' || t.reason === 'unavailable')
}

const isReason = (r: unknown): boolean => r === null || r === 'not-connected' || r === 'stopped' || r === 'unavailable'

/** The server's answer for the next days, when it has the expected shape (each event says whether it is private). */
export function isCalendarUpcoming(v: unknown): v is CalendarUpcoming {
  const t = v as Record<string, unknown> | null
  return !!t && typeof t === 'object' && typeof t.firstDate === 'string' && typeof t.lastDate === 'string'
    && typeof t.days === 'number' && typeof t.timeZone === 'string' && isReason(t.reason)
    && Array.isArray(t.events) && t.events.every(e => isEvent(e) && typeof (e as { private?: unknown }).private === 'boolean')
}
