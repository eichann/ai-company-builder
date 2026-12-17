// `calendar_free_slots` (owner decision 2026-12-16, `.claude/rules/calendar.md` "Free slots for the AI"): ACB's own
// calendar tool for the member's AI — in a consultation and in the automatic 「AI の番」 alike. It asks the server,
// with the turn's record token, when the member is taken (`GET /api/records-ai/calendar/busy`: the times only, read
// now with the member's own permission), and applies the one free-slot rule (`shared/core/scheduling.ts`): the other
// side's times checked and the earliest free one chosen, or times to propose. The AI is never handed the busy times
// themselves, nor anything of an event: only what it needs to write the reply. Nothing is kept or logged.
import { z } from 'zod'
import { dayOfWeek } from '../../../../shared/core/business-days'
import { companyNow, DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import {
  candidatesOutcome, candidatesReadSpan, CANDIDATES_MAX, checkCandidates, DEFAULT_SCHEDULING_SETTINGS, pickCandidate, proposalsReadSpan, proposeSlots,
  type CandidatesOutcome, type CandidateWhy, type Interval, type SchedulingContext, type SchedulingSettings,
} from '../../../../shared/core/scheduling'
import { SCHEDULE_LIMITS } from '../../../../shared/core/reply-schedule'
import type { CalendarBusyView } from '../../../../shared/types/calendar'
import type { RecordTurnAccess } from '../../records/api'
import type { ExtraRecordTools, RecordToolDescriptor } from '../../records/tools'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'

export const CALENDAR_FREE_SLOTS_TOOL = 'calendar_free_slots'

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const json = (v: unknown) => JSON.stringify(v)

/** Why a candidate was not taken, in the words the AI may pass on (never the busy event itself). */
export const CANDIDATE_WHY_WORDS: Readonly<Record<CandidateWhy, string>> = Object.freeze({
  busy: 'ほかの予定と重なる（前後の余裕を含む）',
  'outside-hours': '仕事の時間（9:00〜18:00）の外',
  'not-business-day': '休みの日（土日・祝日・会社の休み）',
  past: 'もう過ぎている',
  'too-far': '先すぎる',
  invalid: '日時として読めない',
  'not-checked': 'カレンダーを確かめられなかった（ほかの候補から離れすぎ）',
})

/** What the AI is told to write, by what the other side's times came to (audit H06: one table, every outcome). */
export const CANDIDATES_NOTE: Readonly<Record<CandidatesOutcome, string>> = Object.freeze({
  chosen: '返事では chosen の日時でお受けすると書き（ほかの候補は書かない）、mail_draft_create に schedule: { date, start, end }（chosen の値）を付けてください。',
  recheck: '確かめられなかった候補があります（ほかの候補から離れすぎ）。その候補だけで calendar_free_slots をもう一度呼んでください。それでも決まらなければ、日時は（要確認：日程）としてください。',
  taken: '確かめられた候補は、どれも空いていません。返事では、こちらの都合が合わないことを伝え、calendar_free_slots を candidates なしで呼んで出た候補を書いてください。',
  unreadable: '相手の候補は、どれも過ぎているか、先すぎるか、日時として読めません（candidates の why）。断る返事にはせず、日時は（要確認：日程）として、そのわけをメンバーに伝えてください（やることのまとめがあれば、そこにも書く）。',
})

/** Fixed words for a calendar that could not be read (no server text, no service named). */
export const CALENDAR_UNREADABLE_WORDS: Readonly<Record<string, string>> = Object.freeze({
  'not-connected': '予定を読む許可がありません（設定の「仕事の道具をつなぐ」で、予定を読む許可をしてもらう必要があります）',
  stopped: '会社のカレンダーのつながりが止まっています',
  unavailable: 'カレンダーをいま読めませんでした',
})
const UNREADABLE_NEXT = '空いている日時を決めずに、下書きの日時は（要確認：日程）としてください。読めなかったわけを、判断や準備のまとめに一言書いてください。'

const schema = z.object({
  candidates: z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('相手が出した候補の日（YYYY-MM-DD、会社の時間帯）'),
    start: z.string().regex(TIME).describe('始まり（HH:MM）'),
    end: z.string().regex(TIME).optional().describe('終わり（HH:MM）。終わりの時刻か長さ（「1時間」など）が書いてあれば、始まり＋長さの時刻を入れる。どちらも書いていなければ省く（30分として見ます）'),
  }).strict()).min(1).max(CANDIDATES_MAX).optional()
    .describe('相手が日時の候補を出しているとき：その候補をすべて。空いているものから一番早いものを選びます'),
  durationMinutes: z.number().int().min(SCHEDULE_LIMITS.minMinutes).max(SCHEDULE_LIMITS.maxMinutes).optional()
    .describe('こちらから候補を出すとき：打ち合わせの長さ（分）。メールに書いてあればその長さ、なければ省く（30分）'),
}).strict()

const local = (ms: number, timeZone: string) => companyNow(ms, timeZone)
/** One slot as the AI writes it into a reply: 「12/23（水）10:00〜10:30」 and its parts. */
export function slotForAi(slot: Interval, timeZone: string) {
  const s = local(slot.startMs, timeZone)
  const e = local(slot.endMs, timeZone)
  const date = s.slice(0, 10)
  const weekday = WEEKDAYS[dayOfWeek(date)]
  return { date, weekday, start: s.slice(11), end: e.slice(11), label: `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}（${weekday}）${s.slice(11)}〜${e.slice(11)}` }
}

function busyOfView(v: CalendarBusyView): Interval[] {
  return v.busy.map(b => ({ startMs: Date.parse(b.start), endMs: Date.parse(b.end) }))
}

const ZONED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

function knownZone(timeZone: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone }); return true } catch { return false }
}

/** A server answer read strictly: anything else is no answer (never "no busy times"). */
function isBusyView(v: unknown): v is CalendarBusyView {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  // A zoned instant only: one without its zone would be read in this PC's time and could land on a free hour.
  const instant = (x: unknown) => typeof x === 'string' && ZONED_INSTANT.test(x) && Number.isFinite(Date.parse(x))
  return instant(o.from) && instant(o.to) && Date.parse(String(o.to)) > Date.parse(String(o.from))
    && typeof o.timeZone === 'string' && knownZone(o.timeZone)
    && Array.isArray(o.busy) && o.busy.every(b => {
      const e = b as Record<string, unknown> | null
      return typeof e === 'object' && e !== null && instant(e.start) && instant(e.end) && Date.parse(String(e.end)) > Date.parse(String(e.start))
    })
    && Array.isArray(o.companyHolidays) && o.companyHolidays.every(d => typeof d === 'string')
    && (o.reason === null || typeof o.reason === 'string')
}

export interface FreeSlotsToolDeps {
  /** The clock (tests). */
  now?: () => number
  /** The knobs; the company's defaults until a member's own settings exist. */
  settings?: SchedulingSettings
}

/** The tool on the turn's record token (a read token is enough). */
export function createFreeSlotsTools(access: RecordTurnAccess, signal?: AbortSignal, deps: FreeSlotsToolDeps = {}): ExtraRecordTools {
  const settings = deps.settings ?? DEFAULT_SCHEDULING_SETTINGS
  const now = deps.now ?? (() => Date.now())

  async function readBusy(span: Interval): Promise<{ ok: true; view: CalendarBusyView } | { ok: false; text: string }> {
    const q = `from=${encodeURIComponent(new Date(span.startMs).toISOString())}&to=${encodeURIComponent(new Date(span.endMs).toISOString())}`
    try {
      const answer = await access.call('GET', `/calendar/busy?${q}`, undefined, signal)
      if (!isBusyView(answer)) return { ok: false, text: CALENDAR_UNREADABLE_WORDS.unavailable }
      if (answer.reason !== null) return { ok: false, text: CALENDAR_UNREADABLE_WORDS[answer.reason] ?? CALENDAR_UNREADABLE_WORDS.unavailable }
      return { ok: true, view: answer }
    } catch (error) {
      // A RecordsApiError carries the server's code (checked by shape: this feature imports nothing of records' values).
      // The step's gate (NOT_IN_STEP) and any other refusal: fixed words, never the server's text.
      return { ok: false, text: (error as { code?: unknown } | null)?.code === 'NOT_IN_STEP' ? 'この仕事ではカレンダーを見られません' : CALENDAR_UNREADABLE_WORDS.unavailable }
    }
  }

  async function run(input: z.infer<typeof schema>): Promise<string> {
    // The company's zone for the span asked; the rule then uses the zone the server answers (a candidate outside
    // the span read is `not-checked`, never free).
    const base: SchedulingContext = { nowMs: now(), timeZone: DEFAULT_COMPANY_TIME_ZONE, companyHolidays: [], settings }
    if (input.candidates) {
      // No candidate names a time still ahead (all past or unreadable): nothing to read.
      const span = candidatesReadSpan(input.candidates, base)
      let ctx = base
      let busy: Interval[] = []
      let read: Interval = { startMs: 0, endMs: 0 }
      if (span) {
        const r = await readBusy(span)
        if (!r.ok) return json({ read: false, error: `${r.text}。${UNREADABLE_NEXT}` })
        // The clock read again after the answer: a candidate that began while it was asked is past, never free.
        ctx = { ...base, nowMs: now(), timeZone: r.view.timeZone, companyHolidays: r.view.companyHolidays }
        busy = busyOfView(r.view)
        read = { startMs: Date.parse(r.view.from), endMs: Date.parse(r.view.to) }
      }
      const checks = checkCandidates(input.candidates, busy, read, ctx)
      const chosen = pickCandidate(checks, settings)
      const outcome = candidatesOutcome(checks)
      return json({
        read: true, mode: 'candidates', timeZone: ctx.timeZone,
        chosen: chosen ? slotForAi(chosen.slot, ctx.timeZone) : null,
        candidates: checks.map(c => ({ ...c.input, free: c.free, ...(c.free ? {} : { why: CANDIDATE_WHY_WORDS[c.why] }) })),
        outcome, note: CANDIDATES_NOTE[outcome],
      })
    }
    const span = proposalsReadSpan(base)
    const r = await readBusy(span)
    if (!r.ok) return json({ read: false, error: `${r.text}。${UNREADABLE_NEXT}` })
    const ctx = { ...base, nowMs: now(), timeZone: r.view.timeZone, companyHolidays: r.view.companyHolidays }
    const durationMinutes = input.durationMinutes ?? settings.defaultDurationMinutes
    const read = { startMs: Date.parse(r.view.from), endMs: Date.parse(r.view.to) }
    const proposals = proposeSlots(busyOfView(r.view), read, ctx, { durationMinutes })
    return json({
      read: true, mode: 'proposals', timeZone: ctx.timeZone, durationMinutes,
      proposals: proposals.map(p => slotForAi(p, ctx.timeZone)),
      note: proposals.length > 0
        ? `返事では、この${proposals.length}つの日時を候補として書いてください（ほかの日時は書かない）。`
        : `この${settings.horizonDays}日のうちに空いている時間が見つかりませんでした。下書きの日時は（要確認：日程）としてください。`,
    })
  }

  const spec: RecordToolDescriptor = {
    name: CALENDAR_FREE_SLOTS_TOOL, readOnly: true,
    display: recordToolDisplay(CALENDAR_FREE_SLOTS_TOOL),
    schema,
    description: 'ACB の、本人のカレンダーを見る道具（カレンダーの空きを見るときは、ほかのつなぎ先の道具よりこれを使う）。本人の予定を ACB が本人の許可でいま読み、空いているかだけを答える（予定の中身は渡さない）。' +
      'candidates あり＝相手が出した日時の候補のうち、空いているもの（仕事の日の 9:00〜18:00、前後15分の余裕）から一番早いものを chosen で返す。candidates なし＝こちらから出す候補（次の営業日から14日のうち、1日1つ、3つ）を proposals で返す。' +
      '読めなかったときは read: false：日時を決めずに（要確認：日程）とする。何も書き込まない。\n' +
      'ACB\'s own calendar tool: prefer it to any other tool for the member\'s free time. Reads the member\'s own calendar now with their permission and answers only free / taken. With `candidates` (the other side\'s offered times): the earliest free one as `chosen`. Without: times to propose (`proposals`). Writes nothing.',
  }

  return {
    specs: [spec],
    instructions: 'カレンダーの空き（日程の候補・相手の候補が空いているか）は calendar_free_slots で見る。予定の中身は見ない。',
    async execute(name, raw) {
      if (name !== CALENDAR_FREE_SLOTS_TOOL) return json({ error: 'この道具はありません。' })
      const parsed = schema.safeParse(raw ?? {})
      if (!parsed.success) return json({ error: '入力が正しくありません。', issues: parsed.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`) })
      if (parsed.data.candidates && parsed.data.durationMinutes !== undefined) return json({ error: 'candidates と durationMinutes は一緒に使いません（候補の長さは候補の end で書きます）。' })
      return run(parsed.data)
    },
  }
}
