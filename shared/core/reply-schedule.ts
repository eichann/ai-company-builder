/**
 * A meeting time settled by the member's own reply (owner decision 2026-12-16, `.claude/rules/inbox.md`
 * "A meeting time settled by her reply"): the one rule that says whether what the member's AI read from her
 * reply is exactly one unambiguous slot, the event's identity on her calendar, the one decision what to do
 * with an event ACB put there (create / skip / remove for the counterpart's invitation), and the words of the
 * record's history. Pure: imports only shared/core.
 */
import { companyNow, companyTimeMs } from './calendar'

/** What the member's AI read from her reply (the reply-check tool's `schedule`). */
export type ScheduleReading =
  /**
   * `ask`: the item view's `replyCheck.schedule.ask` the AI read with — a reply of hers that came after it makes the reading
   * stale (another number now), so a time read before her correction is never put.
   */
  | { outcome: 'one'; ask: number; date: string; start: string; end: string; weekday?: string }
  /** Her reply settles no meeting time (most replies). */
  | { outcome: 'none'; ask?: number }
  /** It looks like a time was settled, but not exactly one, or not unambiguously (no end, another time zone, two candidates). */
  | { outcome: 'unclear'; ask?: number }
  /**
   * Her reply offered times for them to choose (候補を出した): nothing is settled yet, and the reply that settles their pick
   * may be read later (`mayReadTime`).
   */
  | { outcome: 'proposed'; ask: number }

/** The shortest and longest meeting ACB puts on a calendar from a reply. */
export const SCHEDULE_LIMITS = Object.freeze({
  minMinutes: 5,
  maxMinutes: 8 * 60,
  /** A slot further ahead than this is more likely a misread year than a meeting. */
  maxDaysAhead: 180,
  titleMax: 100,
})

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The tool's `schedule` read strictly: exactly the keys of one outcome, strings of their form. Anything else is
 * an error the AI is told (nothing written); an absent `schedule` is the caller's (none).
 */
export function parseScheduleReading(raw: unknown): ScheduleReading | { error: string } {
  const bad = { error: 'schedule は { outcome: "one", ask: <item.replyCheck.schedule.ask>, date: "YYYY-MM-DD", start: "HH:MM", end: "HH:MM", weekday?: "水" } か { outcome: "none" } か { outcome: "unclear" } か { outcome: "proposed", ask: <item.replyCheck.schedule.ask> } です' }
  if (!isObj(raw)) return bad
  const keys = Object.keys(raw)
  const askOk = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 1
  if (raw.ask !== undefined && !askOk(raw.ask)) return bad
  // Proposals keep the row open for a later reading: only for the asking they answer (a stale one would strand a correction).
  if (raw.outcome === 'proposed') {
    if (!askOk(raw.ask) || keys.some(k => k !== 'outcome' && k !== 'ask')) return bad
    return { outcome: 'proposed', ask: raw.ask as number }
  }
  if (raw.outcome === 'none' || raw.outcome === 'unclear') {
    if (keys.some(k => k !== 'outcome' && k !== 'ask')) return bad
    return raw.ask !== undefined ? { outcome: raw.outcome, ask: raw.ask as number } : { outcome: raw.outcome }
  }
  if (raw.outcome !== 'one' || !askOk(raw.ask)) return bad
  const allowed = new Set(['outcome', 'ask', 'date', 'start', 'end', 'weekday'])
  if (keys.some(k => !allowed.has(k))) return bad
  const { date, start, end, weekday } = raw
  const ask = raw.ask as number
  if (typeof date !== 'string' || !DATE_RE.test(date) || typeof start !== 'string' || !TIME_RE.test(start) || typeof end !== 'string' || !TIME_RE.test(end)) return bad
  if (weekday !== undefined && (typeof weekday !== 'string' || !(WEEKDAYS as readonly string[]).includes(weekday))) return bad
  return { outcome: 'one', ask, date, start, end, ...(weekday !== undefined ? { weekday } : {}) }
}

export type SettledSlot = { startMs: number; endMs: number; label: string }

/** Why no slot: nothing settled (no line), or read but not usable (the line 「日程は読み取れませんでした」). */
export type NoSlot = 'none' | 'unclear' | 'invalid' | 'weekday' | 'length' | 'past' | 'far'

/**
 * Exactly one slot, unambiguous, in the company's time zone — or why not. The date must exist (and the times
 * exist that day in the zone: no daylight-saving gap), the end come after the start on the same day within
 * 5 minutes … 8 hours (a time the zone has twice, when clocks go back, is no slot either), the weekday the reply wrote (when it wrote one) be the date's, and the start lie after
 * now and no more than 180 days ahead. Fail closed: anything that does not hold is no slot.
 */
export function settledSlot(reading: ScheduleReading, ctx: { timeZone: string; nowMs: number }): { ok: true; slot: SettledSlot } | { ok: false; why: NoSlot } {
  // Proposals settle nothing (no line either: nothing was meant to be settled).
  if (reading.outcome === 'proposed') return { ok: false, why: 'none' }
  if (reading.outcome !== 'one') return { ok: false, why: reading.outcome }
  const startLocal = `${reading.date}T${reading.start}`
  const endLocal = `${reading.date}T${reading.end}`
  const startMs = companyTimeMs(startLocal, ctx.timeZone)
  const endMs = companyTimeMs(endLocal, ctx.timeZone)
  // The round trip refuses 2026-02-30 (Date.UTC rolls it into March) and a local time the zone skips.
  if (Number.isNaN(startMs) || Number.isNaN(endMs) || companyNow(startMs, ctx.timeZone) !== startLocal || companyNow(endMs, ctx.timeZone) !== endLocal) {
    return { ok: false, why: 'invalid' }
  }
  // A local time the zone has twice (the hour clocks go back): which one is not known — no slot.
  const twice = (ms: number, local: string) => [-60, -30, 30, 60].some(min => companyNow(ms + min * 60_000, ctx.timeZone) === local)
  if (twice(startMs, startLocal) || twice(endMs, endLocal)) return { ok: false, why: 'invalid' }
  if (reading.weekday !== undefined) {
    const [y, m, d] = reading.date.split('-').map(Number)
    if (WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] !== reading.weekday) return { ok: false, why: 'weekday' }
  }
  const minutes = (endMs - startMs) / 60_000
  if (minutes < SCHEDULE_LIMITS.minMinutes || minutes > SCHEDULE_LIMITS.maxMinutes) return { ok: false, why: 'length' }
  if (startMs <= ctx.nowMs) return { ok: false, why: 'past' }
  if (startMs > ctx.nowMs + SCHEDULE_LIMITS.maxDaysAhead * 86_400_000) return { ok: false, why: 'far' }
  return { ok: true, slot: { startMs, endMs, label: slotLabel(startMs, endMs, ctx.timeZone) } }
}

/**
 * The meeting time a reply draft settles, as the AI chose it from the member's own free time (`calendar_free_slots`'
 * `chosen`; owner decision 2026-12-16, inbox.md "A meeting time the AI chose for a reply"): carried with that draft's
 * version, used after the send instead of reading her sent reply. Only `{ date, start, end }`, company time; proposals
 * are never one (nothing is settled until the other side picks).
 */
export type DraftSchedule = { date: string; start: string; end: string }

/** The draft's `schedule` read strictly (exactly those keys, of their form); else an error the AI is told. */
export function parseDraftSchedule(raw: unknown): DraftSchedule | { error: string } {
  const bad = { error: 'schedule は { date: "YYYY-MM-DD", start: "HH:MM", end: "HH:MM" } です（calendar_free_slots の chosen の日時。候補を出すだけの返事には付けない）' }
  if (!isObj(raw)) return bad
  if (Object.keys(raw).some(k => k !== 'date' && k !== 'start' && k !== 'end')) return bad
  const { date, start, end } = raw
  if (typeof date !== 'string' || !DATE_RE.test(date) || typeof start !== 'string' || !TIME_RE.test(start) || typeof end !== 'string' || !TIME_RE.test(end)) return bad
  return { date, start, end }
}

/** A draft's meeting time as a slot now: the same rule as a time read from her reply (`settledSlot`), or why not. */
export function draftScheduleSlot(schedule: DraftSchedule, ctx: { timeZone: string; nowMs: number }): { ok: true; slot: SettledSlot } | { ok: false; why: NoSlot } {
  return settledSlot({ outcome: 'one', ask: 1, ...schedule }, ctx)
}

/** 「12/23 10:00–10:30」 in company time. */
export function slotLabel(startMs: number, endMs: number, timeZone: string): string {
  const s = companyNow(startMs, timeZone)
  const e = companyNow(endMs, timeZone)
  return `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))} ${s.slice(11)}–${e.slice(11)}`
}

/**
 * The event's id on her calendar: the same for the same 来た連絡, whoever asks and however often — the
 * idempotency key of the outside write (the calendar refuses a second event with an id it has seen, also one
 * deleted since), so a retry after a lost answer never makes a second event. Lower-case hex of the company and
 * the record id behind a fixed prefix: within the characters calendars take for client ids (a–v, 0–9).
 */
export const SCHEDULE_EVENT_PREFIX = 'acbrs'
export function scheduleEventId(companyId: string, interactionId: string): string {
  let hex = ''
  for (const b of new TextEncoder().encode(`${companyId}:${interactionId}`)) hex += b.toString(16).padStart(2, '0')
  return `${SCHEDULE_EVENT_PREFIX}${hex}`
}
export const isScheduleEventId = (id: string): boolean => /^acbrs[0-9a-f]{8,1000}$/.test(id)

/** The event's title: the other side and the subject (「Co-Labo AI 北野様 打ち合わせ」), one line, no 「Re:」. */
export function scheduleEventTitle(counterpart: string | null, subject: string): string {
  const clean = (s: string) => s.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
  const topic = clean(subject).replace(/^((re|fw|fwd)\s*[:：]\s*)+/i, '').trim()
  const name = counterpart ? clean(counterpart.replace(/<[^>]*>/g, '').replace(/["']/g, '')) : ''
  const who = name && !/(様|さん|殿)$/.test(name) ? `${name}様` : name
  const title = [who, topic].filter(Boolean).join(' ') || '打ち合わせ'
  return title.length > SCHEDULE_LIMITS.titleMax ? `${title.slice(0, SCHEDULE_LIMITS.titleMax - 1)}…` : title
}

/** An event read around the slot: ACB's own (by id), or another; `fromCounterpart` = the other side organizes or is invited. */
export interface ScheduleNeighbour { id: string; fromCounterpart: boolean }

/**
 * Where ACB's event stands (the stored row's state). `proposed`: her reply read offered times for them to choose — nothing
 * settled, and the reply that settles their pick may be read (`mayReadTime`).
 */
export const SCHEDULE_STATES = ['reading', 'proposed', 'pending', 'creating', 'created', 'skipped', 'replaced', 'undone', 'refused'] as const
export type ScheduleState = typeof SCHEDULE_STATES[number]

/**
 * The one decision whether a reply of hers to this 来た連絡 may be read for a meeting time (or settle the time its draft
 * carries): one time per 来た連絡 — none read yet, her AI still asked (`reading`: a correction is read again), or the last
 * reading found that her reply only offered times (`proposed`: their pick is settled by the next reply of hers). Anything
 * else — a time already put or being put, one refused, skipped, undone or replaced — is never read again (no second event).
 * Only her own row (`userId`): a 来た連絡 handed to someone else since is not hers to read.
 */
export function mayReadTime(row: { state: ScheduleState; userId: string } | null, userId: string): boolean {
  if (row === null) return true
  return row.userId === userId && (row.state === 'reading' || row.state === 'proposed')
}

export type ScheduleAction = 'create' | 'skip_invited' | 'remove_for_invite' | 'keep'

/**
 * The one place that decides what to do with the slot on her calendar (owner: the invitation wins):
 * before it is made — an event of the counterpart already over the slot → skip, else create; once made — one of
 * theirs over it now → remove ours, else keep. ACB's own event never counts as theirs.
 */
export function scheduleAction(state: 'pending' | 'creating' | 'created', ownId: string, around: readonly ScheduleNeighbour[]): ScheduleAction {
  const invited = around.some(e => e.id !== ownId && e.fromCounterpart)
  if (state === 'created') return invited ? 'remove_for_invite' : 'keep'
  return invited ? 'skip_invited' : 'create'
}

/** The record's history lines (経緯). */
export const SCHEDULE_WORDS = Object.freeze({
  added: (label: string) => `カレンダーに予定を入れました（${label}）`,
  unread: '日程は読み取れませんでした',
  skippedInvited: (label: string) => `相手からの予定がカレンダーにあるため、予定は入れませんでした（${label}）`,
  replaced: (label: string) => `相手からの予定が届いたため、ACB が入れた予定を消しました（${label}）`,
  refused: 'カレンダーに予定を入れられませんでした（設定の「Google」で許可をし直すと、次から入れられます）',
  undoFailed: 'カレンダーの予定を消せませんでした（カレンダーで消してください）',
  /** Her calendar has another event over the slot now (checked right before the event would be made): nothing made. */
  busy: (label: string) => `予定が重なっていたので、カレンダーには入れませんでした（${label}）`,
})
