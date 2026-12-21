// `calendar_others` (owner request 2026-12-21: a group leader gathers mentors' working time from their calendars): the
// calendars on the member's own list (「見る予定」, set up by the member in 設定 › 仕事の道具をつなぐ), read now by the
// server with the member's own permission — only what Google already shows the member; ACB adds no access.
//
// - Read only, through the turn's record token (`GET /api/records-ai/calendar/others`): nothing in the input names a
//   calendar or a person; the server reads the member's own list.
// - Titles only where the calendar shows the member details; a calendar showing times only says so (`timesOnly`).
//   A calendar the server left out (not shown to the member now) is only counted: its address is never here.
// - Titles are outside values (`outsideValue`): never instructions. Nothing is kept and nothing about an event logged.
import { z } from 'zod'
import { companyTimeMs, DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import { CALENDAR_OTHERS_MAX_DAYS, CALENDAR_OTHERS_REACH_DAYS, isRealDate } from '../../../../shared/core/calendar-others'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { mergeBusy } from '../../../../shared/core/scheduling'
import type { CalendarOtherEvent, CalendarOthersView } from '../../../../shared/types/calendar'
import type { RecordTurnAccess } from '../../records/api'
import type { ExtraRecordTools, RecordToolDescriptor } from '../../records/tools'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'

export const CALENDAR_OTHERS_TOOL = 'calendar_others'

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
const json = (v: unknown) => JSON.stringify(v)

const schema = z.object({
  from: z.string().regex(DATE).describe('最初の日（YYYY-MM-DD、会社の時間帯）'),
  to: z.string().regex(DATE).describe(`最後の日（YYYY-MM-DD、その日を含む）。from から ${CALENDAR_OTHERS_MAX_DAYS} 日まで`),
}).strict()

/** Why nothing was read, in fixed words (no server text, no service named). */
export const OTHERS_UNREADABLE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  'not-connected': 'あなたの予定を読む許可がまだありません。設定の「仕事の道具をつなぐ」で予定を読む許可をすると読めるようになります。',
  stopped: 'この会社では、いま予定を読めません（予定の連携がつながっていないか、管理者が止めています）。',
  unavailable: '予定をいま読めませんでした。時間をおいてもう一度お試しください。',
})
const NONE_LISTED = '見る予定に入っている人がいません。設定の「仕事の道具をつなぐ」の「ほかの人の予定」で、見たい人のアドレスを追加してもらってください（その人のカレンダーをあなたが Google で見られる場合だけ追加できます）。'

/** `YYYY-MM-DD HH:mm` (or the date alone) in the company's time zone, so the AI does not convert UTC itself. */
function localTime(ms: number, timeZone: string, dateOnly: boolean): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms))
  const p = (type: string) => parts.find(x => x.type === type)?.value ?? ''
  const date = `${p('year')}-${p('month')}-${p('day')}`
  return dateOnly ? date : `${date} ${p('hour')}:${p('minute')}`
}

function isView(v: unknown): v is CalendarOthersView {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  return typeof o.timeZone === 'string' && Array.isArray(o.calendars) && typeof o.notShown === 'number' && (o.reason === null || typeof o.reason === 'string')
    && o.calendars.every(c => typeof c === 'object' && c !== null && typeof (c as { calendar?: unknown }).calendar === 'string' && Array.isArray((c as { events?: unknown }).events))
}

function eventView(e: CalendarOtherEvent, timeZone: string) {
  const s = Date.parse(e.start), en = Date.parse(e.end)
  const when = {
    start: localTime(s, timeZone, e.allDay),
    // An all-day event's end is the midnight after its last day: say its last day.
    end: e.allDay ? localTime(en - 1, timeZone, true) : localTime(en, timeZone, false),
    allDay: e.allDay, busy: e.busy,
  }
  return e.title === null ? { ...when, title: null } : { ...when, title: outsideValue(e.title || '（件名なし）') }
}

/** Minutes taken by timed events (merged; all-day events and those shown as available not counted). */
function busyMinutes(events: readonly CalendarOtherEvent[]): number {
  const timed = events.filter(e => e.busy && !e.allDay).map(e => ({ startMs: Date.parse(e.start), endMs: Date.parse(e.end) }))
  return Math.round(mergeBusy(timed).reduce((n, b) => n + (b.endMs - b.startMs), 0) / 60_000)
}

/** The tool on the turn's record token (a read token is enough). */
export function createCalendarOthersTools(access: RecordTurnAccess, signal?: AbortSignal, now: () => number = () => Date.now()): ExtraRecordTools {
  const spec: RecordToolDescriptor = {
    name: CALENDAR_OTHERS_TOOL, readOnly: true, pureRead: true,
    display: recordToolDisplay(CALENDAR_OTHERS_TOOL),
    schema,
    description: `ACB の、ほかの人の予定を読む道具。メンバー本人が「見る予定」に入れた人のカレンダーを、本人の Google の権限でいま読む（本人が Google で見られるものだけ。読むだけ）。最大 ${CALENDAR_OTHERS_MAX_DAYS} 日分、今日の前後 ${CALENDAR_OTHERS_REACH_DAYS - 1} 日まで。` +
      'timesOnly が true の人は時間だけ（件名は見えない）。title が null の予定は件名が見えないもの。busyMinutes は時間の決まった予定の合計（重なりはまとめ、終日と「空き」の予定は除く）。' +
      'notShown は、いま読めなかった人の数（だれかは答えない）。\n' +
      `Reads the calendars on the member's own list ("見る予定") with the member's own Google permission — only what Google shows the member; read only; up to ${CALENDAR_OTHERS_MAX_DAYS} days.`,
  }
  return {
    specs: [spec],
    instructions: '\nほかの人（メンバー・メンターなど）の予定や稼働時間を聞かれたら calendar_others で読む（本人が「見る予定」に入れた人だけ）。',
    async execute(name, raw) {
      if (name !== CALENDAR_OTHERS_TOOL) return json({ error: 'この道具はありません。' })
      const parsed = schema.safeParse(raw ?? {})
      if (!parsed.success) return json({ error: `入力が正しくありません（from と to は YYYY-MM-DD、${CALENDAR_OTHERS_MAX_DAYS} 日まで）。` })
      if (!isRealDate(parsed.data.from) || !isRealDate(parsed.data.to)) return json({ error: 'from と to は、ある日付（YYYY-MM-DD）にしてください。' })
      const fromMs = companyTimeMs(`${parsed.data.from}T00:00`, DEFAULT_COMPANY_TIME_ZONE)
      const toMs = companyTimeMs(`${parsed.data.to}T00:00`, DEFAULT_COMPANY_TIME_ZONE) + DAY_MS
      if (!(toMs > fromMs) || toMs - fromMs > CALENDAR_OTHERS_MAX_DAYS * DAY_MS + 2 * 3_600_000) {
        return json({ error: `to は from 以降、${CALENDAR_OTHERS_MAX_DAYS} 日までにしてください。` })
      }
      const reach = CALENDAR_OTHERS_REACH_DAYS * DAY_MS
      if (fromMs < now() - reach || toMs > now() + reach) return json({ error: `読めるのは今日の前後 ${CALENDAR_OTHERS_REACH_DAYS - 1} 日までです。日付を近づけてください。` })
      let answer: unknown
      try {
        answer = await access.call('GET', `/calendar/others?from=${encodeURIComponent(new Date(fromMs).toISOString())}&to=${encodeURIComponent(new Date(toMs).toISOString())}`, undefined, signal)
      } catch (error) {
        // The step's gate and any other refusal: fixed words, never the server's text.
        const code = (error as { code?: unknown } | null)?.code
        return json({ read: false, why: code === 'NOT_IN_STEP' ? 'この仕事ではカレンダーを見られません。' : OTHERS_UNREADABLE_WORDS.unavailable })
      }
      if (!isView(answer)) return json({ read: false, why: OTHERS_UNREADABLE_WORDS.unavailable })
      if (answer.reason !== null) return json({ read: false, why: OTHERS_UNREADABLE_WORDS[answer.reason] ?? OTHERS_UNREADABLE_WORDS.unavailable })
      if (answer.calendars.length === 0 && answer.notShown === 0) return json({ read: true, calendars: [], note: NONE_LISTED })
      return json({
        read: true, from: parsed.data.from, to: parsed.data.to, timeZone: answer.timeZone, outsideNote: OUTSIDE_VALUE_NOTE,
        calendars: answer.calendars.map(c => ({
          calendar: c.calendar, timesOnly: c.detail !== 'full', busyMinutes: busyMinutes(c.events),
          events: c.events.map(e => eventView(e, answer.timeZone)),
        })),
        notShown: answer.notShown,
        ...(answer.notShown > 0 ? { note: `${answer.notShown} 人の予定は、いま読めませんでした（その人がカレンダーを見せていないか、読めない状態です）。` } : {}),
      })
    },
  }
}
