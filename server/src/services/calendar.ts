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
 * - Not being able to read (no permission, the connection off or stopped,
 *   the calendar not answering) is not an error: an empty list with a reason.
 */
import { CALENDAR_UPCOMING_MAX_DAYS, dayWindow, daysWindow, type CalendarEvent } from '../../shared/core/calendar'
import { CALENDAR_OTHERS_MAX, calendarAddressOf, othersSpanOf } from '../../shared/core/calendar-others'
import { BUSY_READ_MAX_DAYS, mergeBusy } from '../../shared/core/scheduling'
import { SCHEDULE_LIMITS } from '../../shared/core/reply-schedule'
import { companyNow } from '../../shared/core/calendar'
import type { CalendarBusyView, CalendarOtherCalendar, CalendarOthersView, CalendarPicksView, CalendarToday, CalendarTodayReason, CalendarUpcoming, CalendarUpcomingEvent } from '../../shared/types/calendar'
import type { CalendarRead, CalendarReadEvent, CalendarReader, OtherCalendarRead, OtherCalendarReader } from '../ports/calendar'
import type { CalendarPickRepository } from '../ports/calendar-picks'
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
  /** Other people's calendars on each member's list (absent: not wired, `others` is null). */
  others?: CalendarOthersDeps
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

// ---------------------------------------------------------------------------
// Other people's calendars a member chose to read (shared/core/calendar-others.ts): their own list (「見る予定」) and
// the read itself, for the member's AI (routes/calendar.ts) and the operation `calendar.others` (the door).
//
// - Only the signed-in member's own list; nothing in a request names another member's.
// - Every read asks the calendar service again, with the member's own permission: a calendar it does not show the
//   member now — or that does not answer — is left out whole, its address too (`notShown` counts it). ACB adds no
//   access: an address goes on the list only after the service showed it to the member, and that proves nothing later.
// - Read now, nothing stored, nothing logged (no titles, no addresses).

export interface CalendarOthersDeps {
  reader: OtherCalendarReader
  picks: (companyId: string) => CalendarPickRepository
  /** The company's own domain (only its addresses can be listed); null: none set up. */
  domainOf: (companyId: string) => string | null
  /** The membership now (null: no longer a member), asked again after the reads' awaits. */
  memberNow: (companyId: string, userId: string) => Member | null
}

/** Calendars read at the same time. */
const PARALLEL = 4
const HOUR_MS = 3_600_000

const ADDRESS_REFUSED = '会社のアドレス（同じドメインの人）のカレンダーだけ追加できます。'
const FULL_REFUSED = `見る予定は ${CALENDAR_OTHERS_MAX} 人までです。使わない人を外してから追加してください。`
const NOT_SHOWN_REFUSED = 'このカレンダーは、あなたのカレンダーから見られないため追加できませんでした。相手に予定の共有をお願いしてください。'
const SPAN_REFUSED = 'from and to must be instants (ISO 8601 with a zone), to after from, within the allowed span'
const REASON_REFUSED: Record<CalendarTodayReason, string> = {
  'not-connected': '予定を読む許可がまだありません。「仕事の道具をつなぐ」で予定を読む許可をしてから追加してください。',
  stopped: 'この会社では、いま予定を読めません（予定の連携がつながっていないか、管理者が止めています）。',
  unavailable: '予定をいま確かめられませんでした。時間をおいてもう一度お試しください。',
}
const GONE = () => refuse('forbidden', 'Forbidden')

function calendarOthers(deps: CalendarOthersDeps & Pick<CalendarServiceDeps, 'clock' | 'timeZoneOf'>) {
  const listOf = (member: Member): CalendarPicksView => ({
    calendars: deps.picks(member.companyId).list(member.userId).map(p => ({ calendar: p.calendar, addedAt: p.addedAt })),
    domain: deps.domainOf(member.companyId),
    max: CALENDAR_OTHERS_MAX,
  })
  const readOne = (member: Member, calendar: string, fromMs: number, toMs: number, timeZone: string): Promise<OtherCalendarRead> =>
    deps.reader.eventsOf(member.companyId, member.userId, calendar, fromMs, toMs, timeZone)
      .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))

  return {
    /** The member's own list. */
    list(member: Member): Outcome<CalendarPicksView> {
      return ok(listOf(member))
    },

    /**
     * Puts one address on the member's list: of the company's domain, at most `CALENDAR_OTHERS_MAX`, and only when the
     * calendar service shows that calendar to the member now (asked once; every later read asks again).
     */
    async add(member: Member, body: unknown): Promise<Outcome<CalendarPicksView>> {
      const raw = typeof body === 'object' && body !== null ? (body as { calendar?: unknown }).calendar : undefined
      const calendar = calendarAddressOf(raw, deps.domainOf(member.companyId))
      if (!calendar) return refuse('bad-request', ADDRESS_REFUSED)
      const listed = deps.picks(member.companyId).list(member.userId)
      if (listed.some(p => p.calendar === calendar)) return ok(listOf(member))
      if (listed.length >= CALENDAR_OTHERS_MAX) return refuse('conflict', FULL_REFUSED)
      const now = deps.clock.nowMs()
      const r = await readOne(member, calendar, now, now + HOUR_MS, deps.timeZoneOf(member.companyId))
      // Awaited: the membership asked again before anything is kept.
      const held = deps.memberNow(member.companyId, member.userId)
      if (!held) return GONE()
      if (!r.ok) {
        if (r.reason === 'not-visible') return refuse('not-found', NOT_SHOWN_REFUSED)
        return refuse(r.reason === 'unavailable' ? 'unavailable' : 'forbidden', REASON_REFUSED[r.reason])
      }
      const picks = deps.picks(held.companyId)
      if (picks.list(held.userId).length >= CALENDAR_OTHERS_MAX) return refuse('conflict', FULL_REFUSED)
      picks.add(held.userId, calendar, deps.clock.now())
      return ok(listOf(held))
    },

    /** Takes one address off the member's list (not there: the list as it is). */
    remove(member: Member, rawCalendar: unknown): Outcome<CalendarPicksView> {
      if (typeof rawCalendar === 'string') deps.picks(member.companyId).remove(member.userId, rawCalendar.trim().toLowerCase())
      return ok(listOf(member))
    },

    /**
     * The calendars on the member's list in [from, to), each read now with the member's permission. A calendar the
     * service does not show now, or that does not answer, is left out whole (`notShown`); the member's permission or
     * the company's connection missing is the answer's `reason`. `stillHeld`: the caller's own check after the awaits
     * (the AI's token): false → refused, nothing answered.
     */
    async read(member: Member, rawFrom: unknown, rawTo: unknown, stillHeld: () => boolean = () => true): Promise<Outcome<CalendarOthersView>> {
      const span = othersSpanOf(rawFrom, rawTo, deps.clock.nowMs())
      if (!span) return refuse('bad-request', SPAN_REFUSED)
      const timeZone = deps.timeZoneOf(member.companyId)
      const base = { from: new Date(span.fromMs).toISOString(), to: new Date(span.toMs).toISOString(), timeZone }
      const asked = deps.picks(member.companyId).list(member.userId).map(p => p.calendar)
      const reads: OtherCalendarRead[] = new Array(asked.length)
      for (let i = 0; i < asked.length; i += PARALLEL) {
        const part = await Promise.all(asked.slice(i, i + PARALLEL).map(c => readOne(member, c, span.fromMs, span.toMs, timeZone)))
        part.forEach((r, j) => { reads[i + j] = r })
        // The member's permission or the company's connection is gone: the rest would answer the same.
        if (part.some(r => !r.ok && (r.reason === 'not-connected' || r.reason === 'stopped'))) break
      }
      // Awaited: the membership, the caller's own hold and the list asked again before anything is answered.
      const held = deps.memberNow(member.companyId, member.userId)
      if (!held || !stillHeld()) return GONE()
      const stopped = reads.find((r): r is Extract<OtherCalendarRead, { ok: false }> => !!r && !r.ok && (r.reason === 'not-connected' || r.reason === 'stopped'))
      if (stopped) return ok({ ...base, calendars: [], notShown: 0, reason: stopped.reason as CalendarTodayReason })
      const listedNow = new Set(deps.picks(held.companyId).list(held.userId).map(p => p.calendar))
      const calendars: CalendarOtherCalendar[] = []
      let notShown = 0
      asked.forEach((calendar, i) => {
        if (!listedNow.has(calendar)) return
        const r = reads[i]
        if (!r || !r.ok) { notShown++; return }
        calendars.push({
          calendar, detail: r.detail,
          events: [...r.events].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs).map(e => ({
            id: e.id, title: e.title, start: new Date(e.startMs).toISOString(), end: new Date(e.endMs).toISOString(), allDay: e.allDay, busy: e.busy,
          })),
        })
      })
      return ok({ ...base, calendars, notShown, reason: null })
    },
  }
}

export function createCalendarService(deps: CalendarServiceDeps) {
  const read = (member: Member, from: number, to: number, timeZone: string): Promise<CalendarRead> =>
    deps.reader.eventsBetween(member.companyId, member.userId, from, to, timeZone)
      .catch(() => ({ ok: false as const, reason: 'unavailable' as const }))

  return {
    /** Other people's calendars on the member's own list (null: not wired). */
    others: deps.others ? calendarOthers({ ...deps.others, clock: deps.clock, timeZoneOf: deps.timeZoneOf }) : null,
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
