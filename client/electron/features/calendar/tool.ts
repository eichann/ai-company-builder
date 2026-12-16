// The member's own calendar for とまり's AI (とまり design 2026-11-30 N10, piece U3; .claude/rules/calendar.md "The next
// days"): `calendar_upcoming`, read only. Handed in with とまり's turn only (main.ts → `features/tomari/turn.ts` `reads`).
//
// - Only the signed-in member's own events: the read is the member's session to `/me/calendar/upcoming`; nothing in the
//   input names a person or a calendar (the schema is strict), and the server answers the session's member alone; the
//   account must still be the one the turn began with.
// - At most 14 company days: checked here before any read, and held by the server (400 past it).
// - A private event answers its time only: the server sends no title, and a title that came anyway is dropped here.
// - Nothing is kept (no cache, no file) and nothing about an event is logged; titles are outside values.
// - Provider-neutral: the AI is told "the calendar", never which service answers (the server's role 「予定を読む」).
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { CALENDAR_UPCOMING_MAX_DAYS } from '../../../../shared/core/calendar'
import type { CalendarUpcomingEvent, CalendarUpcomingResult } from '../../../shared/calendar'
import type { ExtraRecordTools, RecordToolDescriptor, RecordToolProvider } from '../../records/tools'

export const CALENDAR_UPCOMING_TOOL = 'calendar_upcoming'
/** Events handed per call (the rest are counted): 14 busy days fit; a calendar past it is said to have more. */
export const CALENDAR_UPCOMING_EVENTS_MAX = 200

export interface CalendarToolDeps {
  /** The member's own events from today for `days` company days, with the session (`createCalendarApi().upcoming`). */
  upcoming: (companyId: string, days: number, signal?: AbortSignal) => Promise<CalendarUpcomingResult>
  /** Who is signed in now (`session.userId`): the tool reads for the account its turn began with, never another. */
  account: () => string | null
}

const json = (v: unknown) => JSON.stringify(v)

/** Strict: nothing names a person or a calendar; at most 14 days, also held by the server. */
const INPUT = z.object({
  days: z.number().int().min(1).max(CALENDAR_UPCOMING_MAX_DAYS).optional()
    .describe(`今日から何日分か（1〜${CALENDAR_UPCOMING_MAX_DAYS}、省略時は ${CALENDAR_UPCOMING_MAX_DAYS}）`),
}).strict()

/** Why nothing was read, in words for the AI to pass on (no service named: the member's company decides which one). */
const REASON_WORDS = {
  'not-connected': 'あなたの予定を読む許可がまだありません。設定の「仕事の道具をつなぐ」で予定を読む許可をすると読めるようになります。',
  stopped: 'この会社では、いま予定を読めません（予定の連携がつながっていないか、管理者が止めています）。',
  unavailable: '予定をいま読めませんでした。時間をおいてもう一度お試しください。',
} as const

/** `YYYY-MM-DD HH:mm` (or the date alone) in the company's time zone, so the AI does not convert UTC itself. */
function localTime(iso: string, timeZone: string, dateOnly: boolean): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms))
    const p = (type: string) => parts.find(x => x.type === type)?.value ?? ''
    const date = `${p('year')}-${p('month')}-${p('day')}`
    return dateOnly ? date : `${date} ${p('hour')}:${p('minute')}`
  } catch {
    return iso
  }
}

function eventView(e: CalendarUpcomingEvent, timeZone: string) {
  const when = {
    start: localTime(e.start, timeZone, e.allDay),
    // An all-day event's end is the midnight after its last day: say its last day.
    end: e.allDay ? localTime(new Date(Date.parse(e.end) - 1).toISOString(), timeZone, true) : localTime(e.end, timeZone, false),
    allDay: e.allDay, online: e.online, attendeeCount: e.attendeeCount, hasExternalAttendees: e.hasExternalAttendees,
  }
  return e.private ? { ...when, private: true } : { ...when, title: outsideValue(e.title || '（件名なし）') }
}

export function createCalendarTool(deps: CalendarToolDeps, companyId: string, signal?: AbortSignal): ExtraRecordTools {
  // The session is read at each call; a sign-in that changed since the turn began must not read the new account's days
  // into the earlier member's conversation (the record token would stay bound; the session does not).
  const turnAccount = deps.account()
  const spec: RecordToolDescriptor = {
    name: CALENDAR_UPCOMING_TOOL, readOnly: true, pureRead: true,
    display: { label: '予定を確かめました', running: '予定を確かめています', many: '予定を {n} 回確かめました' },
    schema: INPUT,
    description: `メンバー本人の予定（カレンダー）を、今日から最大 ${CALENDAR_UPCOMING_MAX_DAYS} 日分読む。読むだけで、ほかの人の予定は読めない。` +
      '時刻は会社の時間帯。private が true の予定は、時間がふさがっていることだけ分かる（件名は読まない）。\n' +
      `Read the member's own calendar from today, up to ${CALENDAR_UPCOMING_MAX_DAYS} days, read only; never anyone else's. ` +
      'Times are in the company\'s time zone. A private event shows its time only.',
  }
  return {
    specs: [spec],
    instructions: `\n予定・会議の日時を聞かれたら calendar_upcoming で本人の予定を読む（${CALENDAR_UPCOMING_MAX_DAYS} 日先まで。毎回の答えの前には読まない）。空いている時間（日程の候補）は calendar_free_slots で見る。`,
    async execute(name, input) {
      if (name !== spec.name) return json({ error: 'この道具はありません。' })
      const parsed = INPUT.safeParse(input ?? {})
      if (!parsed.success) return json({ error: `入力が正しくありません（days は 1〜${CALENDAR_UPCOMING_MAX_DAYS} の整数）。` })
      const days = parsed.data.days ?? CALENDAR_UPCOMING_MAX_DAYS
      if (!turnAccount || deps.account() !== turnAccount) return json({ read: false, why: 'サインインが変わったため、予定を読みませんでした。' })
      let answer: CalendarUpcomingResult
      try { answer = await deps.upcoming(companyId, days, signal) } catch { answer = { success: false, offline: false, status: null } }
      if (!answer.success) {
        if (answer.offline) return json({ read: false, why: 'サーバーにつながらないため、予定を読めませんでした。' })
        if (answer.status === 401) return json({ read: false, why: 'サインインし直すと予定を読めるようになります。' })
        if (answer.status === 404) return json({ read: false, why: 'このサーバーは、先の予定を読むことにまだ対応していません。' })
        return json({ read: false, why: '予定を読めませんでした。' })
      }
      const data = answer.data
      if (data.reason) return json({ read: false, why: REASON_WORDS[data.reason] })
      const shown = data.events.slice(0, CALENDAR_UPCOMING_EVENTS_MAX)
      return json({
        read: true, firstDate: data.firstDate, lastDate: data.lastDate, timeZone: data.timeZone, outsideNote: OUTSIDE_VALUE_NOTE,
        events: shown.map(e => eventView(e, data.timeZone)),
        more: data.events.length - shown.length,
      })
    },
  }
}

/** The provider of the member's own calendar for a turn that reads it (とまり's: features/tomari/turn.ts `reads`). */
export function calendarUpcomingProvider(deps: CalendarToolDeps): (companyId: string) => RecordToolProvider {
  // The read is the member's session, not the turn's record token (the route is the member's own, `companyMember`).
  return companyId => (_access, signal) => Promise.resolve(createCalendarTool(deps, companyId, signal))
}
