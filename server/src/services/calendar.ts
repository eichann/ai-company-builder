/**
 * The member's own calendar (`.claude/rules/calendar.md`): 「今日の予定」 for the task list
 * (stage 2 S7a), and the next days for とまり's tool (N10). Provider-neutral — the reader
 * behind the `CalendarReader` port is the core role 「予定を読む」, served by Google today
 * (`google-calendar.ts`, `connector-roles.md`).
 *
 * - Only the signed-in member's own calendar: the member comes from the
 *   session, and nothing in the request can name another person.
 * - "Today" is the company's day (`timeZoneOf`, Japan time until a company
 *   setting exists); the next days are at most `CALENDAR_UPCOMING_MAX_DAYS` of them.
 * - Read now, **nothing stored**, nothing logged (no titles, no attendees).
 * - An event a member puts on their calendar by pressing a consultation's card (`shared/core/calendar-entry.ts`):
 *   written through the role 「予定を入れる」 with no guest, by the member's session only (no AI token reaches the
 *   routes). The event's id is made from the card's: pressing twice, or again after a lost answer, is one event, and
 *   one deleted since is never made again.
 * - Not being able to read (no permission, the connection off or stopped,
 *   the calendar not answering) is not an error: an empty list with a reason.
 */
import { CALENDAR_UPCOMING_MAX_DAYS, dayWindow, daysWindow, type CalendarEvent } from '../../shared/core/calendar'
import { BUSY_READ_MAX_DAYS, mergeBusy } from '../../shared/core/scheduling'
import { SCHEDULE_LIMITS } from '../../shared/core/reply-schedule'
import { companyNow, companyTimeMs } from '../../shared/core/calendar'
import type { CalendarBusyView, CalendarEntryCheck, CalendarEntryWrite, CalendarToday, CalendarUpcoming, CalendarUpcomingEvent } from '../../shared/types/calendar'
import { calendarEntryEventId, CALENDAR_ENTRY_ID_RE, parseCalendarEntry, type CalendarEntry } from '../../shared/core/calendar-entry'
import type { CalendarRead, CalendarReadEvent, CalendarReader, CalendarWriter } from '../ports/calendar'
import type { Clock } from '../ports/clock'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

export interface CalendarServiceDeps {
  reader: CalendarReader
  writer: CalendarWriter
  /** Whether the member allowed putting events on their calendar (asked without a call). */
  writable: (companyId: string, userId: string) => boolean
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

const ENTRY_REFUSED = 'title, date (YYYY-MM-DD), start and end (HH:MM, end after start) are required'

export function createCalendarService(deps: CalendarServiceDeps) {
  const read = (member: Member, from: number, to: number, timeZone: string): Promise<CalendarRead> =>
    deps.reader.eventsBetween(member.companyId, member.userId, from, to, timeZone)
      .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))

  const entryAt = (member: Member, entryId: string, raw: unknown) => {
    const entry: CalendarEntry | null = parseCalendarEntry(raw)
    if (!entry || !CALENDAR_ENTRY_ID_RE.test(entryId)) return null
    const timeZone = deps.timeZoneOf(member.companyId)
    return {
      entry, timeZone, eventId: calendarEntryEventId(member.companyId, entryId),
      startMs: companyTimeMs(`${entry.date}T${entry.start}`, timeZone),
      endMs: companyTimeMs(`${entry.date}T${entry.end}`, timeZone),
    }
  }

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

    /** Whether the member's AI may propose an event at all (a company that cannot write calendars gets no tool). */
    async entriesOffered(companyId: string): Promise<boolean> {
      return deps.writer.available(companyId).catch(() => false)
    },

    async checkEntry(member: Member, entryId: string, raw: unknown): Promise<Outcome<CalendarEntryCheck>> {
      const at = entryAt(member, entryId, raw)
      if (!at) return refuse('bad-request', ENTRY_REFUSED)
      // By its id, not by its time: the member may have moved or edited it on their calendar since.
      const found = await deps.writer.find(member.companyId, member.userId, at.eventId)
      if (!found.ok) return ok({ state: found.reason === 'unknown' ? 'unavailable' : found.reason, overlap: null })
      if (found.event === 'gone') return ok({ state: 'gone', overlap: null })
      if (found.event !== 'none') {
        const e = found.event
        const same = e.startMs === at.startMs && e.endMs === at.endMs && e.title === at.entry.title
          && e.location === (at.entry.location ?? '') && e.description === (at.entry.memo ?? '')
        return ok({ state: same ? 'added' : 'changed', overlap: null })
      }
      if (!deps.writable(member.companyId, member.userId)) return ok({ state: 'not-allowed', overlap: null })
      const busy = await deps.reader.busyBetween(member.companyId, member.userId, at.startMs, at.endMs, at.timeZone)
      return ok({ state: 'ready', overlap: busy.ok ? busy.busy.some(b => b.startMs < at.endMs && b.endMs > at.startMs) : null })
    },

    async putEntry(member: Member, entryId: string, raw: unknown): Promise<Outcome<CalendarEntryWrite>> {
      const at = entryAt(member, entryId, raw)
      if (!at) return refuse('bad-request', ENTRY_REFUSED)
      const made = await deps.writer.create(member.companyId, member.userId, {
        eventId: at.eventId, title: at.entry.title, description: at.entry.memo ?? '',
        ...(at.entry.location ? { location: at.entry.location } : {}),
        startMs: at.startMs, endMs: at.endMs, timeZone: at.timeZone,
      })
      if (!made.ok) return ok({ outcome: 'failed', reason: made.reason })
      return ok({ outcome: made.outcome === 'gone' ? 'gone' : 'added' })
    },

    /** Deletes only the event this card made (its id), never another. */
    async removeEntry(member: Member, entryId: string): Promise<Outcome<CalendarEntryWrite>> {
      if (!CALENDAR_ENTRY_ID_RE.test(entryId)) return refuse('bad-request', 'bad entry id')
      const eventId = calendarEntryEventId(member.companyId, entryId)
      // Read first: one with guests (added on the calendar since) is left alone — a delete that tells nobody would cancel
      // their meeting without a word. Not readable: nothing is deleted.
      const found = await deps.writer.find(member.companyId, member.userId, eventId)
      if (!found.ok) return ok({ outcome: 'failed', reason: found.reason })
      if (found.event === 'gone' || found.event === 'none') return ok({ outcome: 'removed' })
      if (found.event.guests) return ok({ outcome: 'has-guests' })
      const r = await deps.writer.remove(member.companyId, member.userId, eventId)
      return ok(r.ok ? { outcome: 'removed' } : { outcome: 'failed', reason: r.reason })
    },
  }
}

export type CalendarService = ReturnType<typeof createCalendarService>
