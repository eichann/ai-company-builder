/**
 * The member's own calendar (`.claude/rules/calendar.md`): 「今日の予定」 for the task list
 * (stage 2 S7a), and the next days for とまり's tool (N10). Provider-neutral — the reader
 * behind the `CalendarReader` port is the core role 「予定を読む」, served by Google today
 * (`adapters/google-calendar.ts`, `connector-roles.md`).
 *
 * - Only the signed-in member's own calendar: the member comes from the
 *   session, and nothing in the request can name another person.
 * - "Today" is the company's day (`timeZoneOf`, Japan time until a company
 *   setting exists); the next days are at most `CALENDAR_UPCOMING_MAX_DAYS` of them.
 * - Read now, **nothing stored**, nothing logged (no titles, no attendees).
 * - Not being able to read (no permission, the connection off or stopped,
 *   the calendar not answering) is not an error: an empty list with a reason.
 */
import { CALENDAR_UPCOMING_MAX_DAYS, dayWindow, daysWindow, type CalendarEvent } from '../../shared/core/calendar'
import { BUSY_READ_MAX_DAYS, mergeBusy } from '../../shared/core/scheduling'
import { SCHEDULE_LIMITS } from '../../shared/core/reply-schedule'
import { companyNow } from '../../shared/core/calendar'
import type { CalendarBusyView, CalendarToday, CalendarUpcoming, CalendarUpcomingEvent } from '../../shared/types/calendar'
import type { CalendarRead, CalendarReadEvent, CalendarReader } from '../ports/calendar'
import type { Clock } from '../ports/clock'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

export interface CalendarServiceDeps {
  reader: CalendarReader
  clock: Clock
  /** The IANA time zone of the company's day. */
  timeZoneOf: (companyId: string) => string
  /** The company's own holidays (`YYYY-MM-DD`), handed with the busy times for the free-slot rule. */
  holidaysOf: (companyId: string) => readonly string[]
}

const byDay = (a: CalendarEvent, b: CalendarEvent) =>
  Number(b.allDay) - Number(a.allDay) || Date.parse(a.start) - Date.parse(b.start) || Date.parse(a.end) - Date.parse(b.end)
const byStart = (a: CalendarEvent, b: CalendarEvent) =>
  Date.parse(a.start) - Date.parse(b.start) || Number(b.allDay) - Number(a.allDay) || Date.parse(a.end) - Date.parse(b.end)

/** The answer's fields, named one by one: whatever else a reader carries never reaches an answer. */
const neutralOf = (e: CalendarReadEvent): CalendarEvent => ({
  id: e.id, title: e.title, start: e.start, end: e.end, allDay: e.allDay,
  online: e.online, attendeeCount: e.attendeeCount, hasExternalAttendees: e.hasExternalAttendees,
})

const DAYS_RE = /^[1-9]\d{0,2}$/
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/
const DAY_MS = 86_400_000
const BUSY_REFUSED = `from and to must be instants (ISO 8601 with a zone), to after from, at most ${BUSY_READ_MAX_DAYS} days apart, from no earlier than yesterday and to within ${SCHEDULE_LIMITS.maxDaysAhead} days`
const DAYS_REFUSED = `days must be an integer from 1 to ${CALENDAR_UPCOMING_MAX_DAYS}`

export function createCalendarService(deps: CalendarServiceDeps) {
  const read = (member: Member, from: number, to: number, timeZone: string): Promise<CalendarRead> =>
    deps.reader.eventsBetween(member.companyId, member.userId, from, to, timeZone)
      .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))

  return {
    /** `GET /me/calendar/today`. Always answers (a member); an unreadable calendar is an empty list with a reason. */
    async today(member: Member): Promise<Outcome<CalendarToday>> {
      const timeZone = deps.timeZoneOf(member.companyId)
      const { date, from, to } = dayWindow(deps.clock.nowMs(), timeZone)
      const r = await read(member, from, to, timeZone)
      if (!r.ok) return ok({ date, timeZone, events: [], reason: r.reason })
      return ok({ date, timeZone, events: r.events.map(neutralOf).sort(byDay), reason: null })
    },

    /**
     * `GET /me/calendar/upcoming?days=N` (とまり's N10): today and the following days, N of them
     * (default and most `CALENDAR_UPCOMING_MAX_DAYS`; anything else is refused before any read).
     * An event marked private answers its time only (no title).
     */
    async upcoming(member: Member, rawDays: string | undefined): Promise<Outcome<CalendarUpcoming>> {
      const days = rawDays === undefined ? CALENDAR_UPCOMING_MAX_DAYS : DAYS_RE.test(rawDays) ? Number(rawDays) : NaN
      if (!(days >= 1 && days <= CALENDAR_UPCOMING_MAX_DAYS)) return refuse('bad-request', DAYS_REFUSED)
      const timeZone = deps.timeZoneOf(member.companyId)
      const { firstDate, lastDate, from, to } = daysWindow(deps.clock.nowMs(), timeZone, days)
      const base = { firstDate, lastDate, days, timeZone }
      const r = await read(member, from, to, timeZone)
      if (!r.ok) return ok({ ...base, events: [], reason: r.reason })
      const events: CalendarUpcomingEvent[] = r.events.map(e =>
        ({ ...neutralOf(e), title: e.markedPrivate ? '' : e.title, private: e.markedPrivate }))
      return ok({ ...base, events: events.sort(byStart), reason: null })
    },

    /**
     * `GET /api/records-ai/calendar/busy?from=&to=` (the AI's `calendar_free_slots`, `calendar.md` "Free slots for
     * the AI"): when the member is taken in [from, to) — the times only, merged, never what an event is —, with the
     * company's time zone and its own holidays in that span. At most `BUSY_READ_MAX_DAYS`, from yesterday on, up
     * to the reply rule's reach; anything else is refused before any read.
     */
    async busy(member: Member, rawFrom: string | undefined, rawTo: string | undefined): Promise<Outcome<CalendarBusyView>> {
      const fromMs = rawFrom && INSTANT_RE.test(rawFrom) ? Date.parse(rawFrom) : NaN
      const toMs = rawTo && INSTANT_RE.test(rawTo) ? Date.parse(rawTo) : NaN
      const now = deps.clock.nowMs()
      if (!(toMs > fromMs) || toMs - fromMs > BUSY_READ_MAX_DAYS * DAY_MS || fromMs < now - DAY_MS
        || toMs > now + (SCHEDULE_LIMITS.maxDaysAhead + 1) * DAY_MS) return refuse('bad-request', BUSY_REFUSED)
      const timeZone = deps.timeZoneOf(member.companyId)
      const firstDay = companyNow(fromMs, timeZone).slice(0, 10)
      const lastDay = companyNow(toMs, timeZone).slice(0, 10)
      const base = {
        from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), timeZone,
        companyHolidays: deps.holidaysOf(member.companyId).filter(d => d >= firstDay && d <= lastDay),
      }
      const r = await deps.reader.busyBetween(member.companyId, member.userId, fromMs, toMs, timeZone)
        .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))
      if (!r.ok) return ok({ ...base, busy: [], reason: r.reason })
      const busy = mergeBusy(r.busy).map(b => ({ start: new Date(b.startMs).toISOString(), end: new Date(b.endMs).toISOString() }))
      return ok({ ...base, busy, reason: null })
    },
  }
}

export type CalendarService = ReturnType<typeof createCalendarService>
