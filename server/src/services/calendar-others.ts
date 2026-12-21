/**
 * Other people's calendars a member chose to read (shared/core/calendar-others.ts): their own list (「見る予定」) and
 * the read itself, for the member's AI (routes/calendar.ts) and the operation `calendar.others` (the door).
 * Provider-neutral: the reader behind `OtherCalendarReader` is the role 「予定を読む」 (Google today).
 *
 * - Only the signed-in member's own list; nothing in a request names another member's.
 * - Every read asks the calendar service again, with the member's own permission: a calendar it does not show the
 *   member now — or that does not answer — is left out whole, its address too (`notShown` counts it). ACB adds no
 *   access: an address goes on the list only after the service showed it to the member, and that proves nothing later.
 * - Read now, nothing stored, nothing logged (no titles, no addresses).
 */
import { CALENDAR_OTHERS_MAX, calendarAddressOf, othersSpanOf } from '../../shared/core/calendar-others'
import type { CalendarOtherCalendar, CalendarOthersView, CalendarPicksView, CalendarTodayReason } from '../../shared/types/calendar'
import type { OtherCalendarRead, OtherCalendarReader } from '../ports/calendar'
import type { CalendarPickRepository } from '../ports/calendar-picks'
import type { Clock } from '../ports/clock'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

export interface CalendarOthersDeps {
  reader: OtherCalendarReader
  picks: (companyId: string) => CalendarPickRepository
  clock: Clock
  timeZoneOf: (companyId: string) => string
  /** The company's own domain (only its addresses can be listed); null: none set up. */
  domainOf: (companyId: string) => string | null
  /** The membership now (null: no longer a member), asked again after the reads' awaits. */
  memberNow: (companyId: string, userId: string) => Member | null
}

/**
 * The name the plugin step gate is asked for before the AI reads colleagues' calendars: not a connector role a step
 * can declare (its bare part is not `calendar`), so a step that may read the member's own calendar does not read others'.
 */
export const CALENDAR_OTHERS_ROLE = 'calendar_others'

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

export function createCalendarOthersService(deps: CalendarOthersDeps) {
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

export type CalendarOthersService = ReturnType<typeof createCalendarOthersService>
