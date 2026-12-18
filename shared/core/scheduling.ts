/**
 * Finding a meeting time in the member's own calendar (owner decision 2026-12-16, `.claude/rules/calendar.md`
 * "Free slots for the AI"): the one rule that says, from the member's busy times, whether a time the other side
 * offered is free, which of several to take, and which times to propose when they ask us. Pure: imports only
 * shared/core. The busy times come from the server (`GET /api/records-ai/calendar/busy`: times only, never what
 * an event is); this module never reads a calendar.
 *
 * Every knob is in one object (`SchedulingSettings`) with the company's defaults, so a member's own settings can
 * replace it later without touching the rule.
 */
import { companyNow, companyTimeMs } from './calendar'
import { addDays, isBusinessDay, isCalendarDate, WORKING_HOURS } from './business-days'
import { SCHEDULE_LIMITS } from './reply-schedule'

/** The knobs of the rule (a member's own later; the defaults below now). */
export interface SchedulingSettings {
  /** Working hours of a business day, company time (`HH:MM`): a slot lies wholly inside them. */
  workingHours: { from: string; until: string }
  /** Kept free before and after every busy time (minutes): no back-to-back meetings. */
  bufferMinutes: number
  /** A meeting's length when the mail names none (minutes). */
  defaultDurationMinutes: number
  /** Proposals lie within this many days from today (company days, today counted as day 0). */
  horizonDays: number
  /** How many times to propose when the other side asks us. */
  proposalCount: number
  /** At most this many proposals on one day (spread over days, not three in a row on one morning). */
  proposalsPerDay: number
  /** Proposals start on this grid (minutes past the hour: 30 → :00 and :30). */
  slotStepMinutes: number
  /** A proposal starts no earlier than the next business day (a reply is read later; today is too soon). */
  proposeFromNextBusinessDay: boolean
  /** Which of the other side's free candidates to take. */
  pick: 'earliest'
}

/** The company's defaults (owner decision 2026-12-16): 9–18 on business days, 15 min buffer, 30 min, 14 days, 3. */
export const DEFAULT_SCHEDULING_SETTINGS: Readonly<SchedulingSettings> = Object.freeze({
  workingHours: Object.freeze({ from: WORKING_HOURS.from, until: WORKING_HOURS.until }),
  bufferMinutes: 15,
  defaultDurationMinutes: 30,
  horizonDays: 14,
  proposalCount: 3,
  proposalsPerDay: 1,
  slotStepMinutes: 30,
  proposeFromNextBusinessDay: true,
  pick: 'earliest' as const,
})

/** The most days one busy read covers (the server refuses more). */
export const BUSY_READ_MAX_DAYS = 31
/** The most candidates one check takes. */
export const CANDIDATES_MAX = 10

/** A busy (or proposed) time, as instants. */
export interface Interval { startMs: number; endMs: number }

/** A time the other side offered, as written in their mail (company time). `end` absent: the default length. */
export interface CandidateInput { date: string; start: string; end?: string }

export interface SchedulingContext {
  nowMs: number
  timeZone: string
  /** The company's own holidays (`YYYY-MM-DD`); weekends and Japanese public holidays are always off. */
  companyHolidays: readonly string[]
  settings: SchedulingSettings
}

/** Why a candidate was not taken. */
export type CandidateWhy = 'invalid' | 'past' | 'too-far' | 'not-business-day' | 'outside-hours' | 'busy' | 'not-checked'

export type CandidateCheck =
  | { input: CandidateInput; free: true; slot: Interval }
  | { input: CandidateInput; free: false; why: CandidateWhy; slot: Interval | null }

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const MINUTE = 60_000

/**
 * The busy times as the rule reads them: well-formed, sorted, overlapping or touching ones merged (the answer
 * says no more than when the member is taken).
 */
export function mergeBusy(busy: readonly Interval[]): Interval[] {
  const sorted = busy
    .filter(b => Number.isFinite(b.startMs) && Number.isFinite(b.endMs) && b.endMs > b.startMs)
    .map(b => ({ startMs: b.startMs, endMs: b.endMs }))
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  const out: Interval[] = []
  for (const b of sorted) {
    const last = out[out.length - 1]
    if (last && b.startMs <= last.endMs) last.endMs = Math.max(last.endMs, b.endMs)
    else out.push(b)
  }
  return out
}

/** Whether [slot − buffer, slot + buffer) meets any busy time. */
function meetsBusy(slot: Interval, busy: readonly Interval[], bufferMinutes: number): boolean {
  const from = slot.startMs - bufferMinutes * MINUTE
  const to = slot.endMs + bufferMinutes * MINUTE
  return busy.some(b => b.startMs < to && b.endMs > from)
}

/** A local `YYYY-MM-DD` + `HH:MM` as an instant, only when it exists exactly once there (no clock-change gap or repeat). */
function exactInstant(date: string, time: string, timeZone: string): number | null {
  const local = `${date}T${time}`
  const ms = companyTimeMs(local, timeZone)
  if (Number.isNaN(ms) || companyNow(ms, timeZone) !== local) return null
  if ([-60, -30, 30, 60].some(min => companyNow(ms + min * MINUTE, timeZone) === local)) return null
  return ms
}

/** Whether the slot lies on one business day, wholly inside the working hours (company time). */
function inWorkingTime(slot: Interval, ctx: SchedulingContext): CandidateWhy | null {
  const s = companyNow(slot.startMs, ctx.timeZone)
  const e = companyNow(slot.endMs, ctx.timeZone)
  const day = s.slice(0, 10)
  if (!isBusinessDay(day, ctx.companyHolidays)) return 'not-business-day'
  const { from, until } = ctx.settings.workingHours
  // The end may be exactly the closing time; it must be the same day.
  if (e.slice(0, 10) !== day || s.slice(11) < from || e.slice(11) > until) return 'outside-hours'
  return null
}

/** A candidate as an interval in company time, or null when it does not name one real, unambiguous time. */
export function candidateSlot(c: CandidateInput, ctx: Pick<SchedulingContext, 'timeZone' | 'settings'>): Interval | null {
  if (!isCalendarDate(c.date) || !TIME_RE.test(c.start) || (c.end !== undefined && !TIME_RE.test(c.end))) return null
  const startMs = exactInstant(c.date, c.start, ctx.timeZone)
  if (startMs === null) return null
  const endMs = c.end === undefined ? startMs + ctx.settings.defaultDurationMinutes * MINUTE : exactInstant(c.date, c.end, ctx.timeZone)
  if (endMs === null) return null
  const minutes = (endMs - startMs) / MINUTE
  if (minutes < SCHEDULE_LIMITS.minMinutes || minutes > SCHEDULE_LIMITS.maxMinutes) return null
  return { startMs, endMs }
}

/**
 * Each candidate checked against the busy times read for `read` (the span the busy read covered): free only when
 * it is a real time, after now, within the reply rule's reach (`SCHEDULE_LIMITS.maxDaysAhead`), on a business day
 * inside the working hours, and clear of every busy time by the buffer. A candidate outside the span read is
 * `not-checked` — never free.
 */
export function checkCandidates(candidates: readonly CandidateInput[], busy: readonly Interval[], read: Interval, ctx: SchedulingContext): CandidateCheck[] {
  // A span that is not one (NaN, empty) reads nothing: every candidate is then not-checked.
  const readOk = read.endMs > read.startMs
  const merged = mergeBusy(busy)
  const buffer = ctx.settings.bufferMinutes * MINUTE
  return candidates.map((input): CandidateCheck => {
    const slot = candidateSlot(input, ctx)
    if (!slot) return { input, free: false, why: 'invalid', slot: null }
    if (slot.startMs <= ctx.nowMs) return { input, free: false, why: 'past', slot }
    if (slot.startMs > ctx.nowMs + SCHEDULE_LIMITS.maxDaysAhead * 86_400_000) return { input, free: false, why: 'too-far', slot }
    const hours = inWorkingTime(slot, ctx)
    if (hours) return { input, free: false, why: hours, slot }
    if (!readOk || !(slot.startMs - buffer >= read.startMs && slot.endMs + buffer <= read.endMs)) return { input, free: false, why: 'not-checked', slot }
    if (meetsBusy(slot, merged, ctx.settings.bufferMinutes)) return { input, free: false, why: 'busy', slot }
    return { input, free: true, slot }
  })
}

/** The candidate to take, by the settings' policy (`earliest`: the free one that starts first), or null. */
export function pickCandidate(checks: readonly CandidateCheck[], settings: Pick<SchedulingSettings, 'pick'>): (CandidateCheck & { free: true }) | null {
  const free = checks.filter((c): c is CandidateCheck & { free: true } => c.free)
  if (free.length === 0) return null
  // `earliest`, the one policy today (`settings.pick`): the free one that starts first.
  void settings.pick
  return free.reduce((a, b) => (b.slot.startMs < a.slot.startMs ? b : a))
}

/**
 * What the other side's times came to, as a whole — the one answer the AI's words are keyed by (audit H06): `chosen` (one is
 * free), `recheck` (one could not be read: ask again for it), `taken` (one was ours to judge and does not fit — busy, a day
 * off, outside working hours), `unreadable` (every one is past, too far or not a time: nothing says our side does not fit).
 */
export type CandidatesOutcome = 'chosen' | 'recheck' | 'taken' | 'unreadable'
const OURS_TAKEN: ReadonlySet<CandidateWhy> = new Set(['busy', 'not-business-day', 'outside-hours'])

export function candidatesOutcome(checks: readonly CandidateCheck[]): CandidatesOutcome {
  if (checks.some(c => c.free)) return 'chosen'
  if (checks.some(c => !c.free && c.why === 'not-checked')) return 'recheck'
  if (checks.some(c => !c.free && OURS_TAKEN.has(c.why))) return 'taken'
  return 'unreadable'
}

/**
 * The candidates' busy read: from the earliest start to the latest end, widened by the buffer, at most
 * `BUSY_READ_MAX_DAYS` (the later candidates are then `not-checked`). Null when none names a time.
 */
export function candidatesReadSpan(candidates: readonly CandidateInput[], ctx: SchedulingContext): Interval | null {
  // Only candidates that could be free (after now, within reach): one too far never pushes the others out of the read.
  const reach = ctx.nowMs + SCHEDULE_LIMITS.maxDaysAhead * 86_400_000
  const slots = candidates.map(c => candidateSlot(c, ctx)).filter((s): s is Interval => s !== null && s.startMs > ctx.nowMs && s.startMs <= reach)
  if (slots.length === 0) return null
  const buffer = ctx.settings.bufferMinutes * MINUTE
  const startMs = Math.min(...slots.map(s => s.startMs)) - buffer
  const endMs = Math.min(Math.max(...slots.map(s => s.endMs)) + buffer, startMs + BUSY_READ_MAX_DAYS * 86_400_000)
  return { startMs, endMs }
}

/** The proposals' busy read: now to the end of the horizon's last day (company time). */
export function proposalsReadSpan(ctx: SchedulingContext): Interval {
  const today = companyNow(ctx.nowMs, ctx.timeZone).slice(0, 10)
  const lastDay = addDays(today, Math.min(ctx.settings.horizonDays, BUSY_READ_MAX_DAYS - 1))
  return { startMs: ctx.nowMs, endMs: companyTimeMs(`${addDays(lastDay, 1)}T00:00`, ctx.timeZone) }
}

/**
 * Times to propose when the other side asks us (`read`: the span the busy times were read for — nothing outside it): `count` (default the settings') slots of `durationMinutes` (default
 * the settings'), the earliest free ones on the grid, at most `proposalsPerDay` a day, on business days from
 * the next one (or today, after now) through the horizon, inside the working hours and clear of every busy
 * time by the buffer. Fewer (or none) when the calendar is that full.
 */
export function proposeSlots(busy: readonly Interval[], read: Interval, ctx: SchedulingContext, opts: { durationMinutes?: number; count?: number } = {}): Interval[] {
  const s = ctx.settings
  const duration = opts.durationMinutes ?? s.defaultDurationMinutes
  const count = opts.count ?? s.proposalCount
  if (!(duration >= SCHEDULE_LIMITS.minMinutes && duration <= SCHEDULE_LIMITS.maxMinutes) || !(count >= 1)) return []
  if (!(read.endMs > read.startMs)) return []
  const merged = mergeBusy(busy)
  const span = proposalsReadSpan(ctx)
  const buffer = s.bufferMinutes * MINUTE
  const today = companyNow(ctx.nowMs, ctx.timeZone).slice(0, 10)
  const out: Interval[] = []
  for (let d = s.proposeFromNextBusinessDay ? 1 : 0; d <= s.horizonDays && out.length < count; d++) {
    const day = addDays(today, d)
    if (!isBusinessDay(day, ctx.companyHolidays)) continue
    const open = exactInstant(day, s.workingHours.from, ctx.timeZone)
    const close = exactInstant(day, s.workingHours.until, ctx.timeZone)
    if (open === null || close === null) continue
    let onDay = 0
    for (let start = open; start + duration * MINUTE <= close && onDay < s.proposalsPerDay && out.length < count; start += s.slotStepMinutes * MINUTE) {
      const slot = { startMs: start, endMs: start + duration * MINUTE }
      // Only inside what was asked and what was actually read (a narrower answer never lets an unread time through).
      if (slot.startMs <= ctx.nowMs || slot.endMs + buffer > span.endMs || slot.startMs - buffer < read.startMs || slot.endMs + buffer > read.endMs) continue
      if (meetsBusy(slot, merged, s.bufferMinutes)) continue
      out.push(slot)
      onDay++
    }
  }
  return out
}
