/**
 * The free-slot rule (`shared/core/scheduling.ts`, calendar.md "Free slots for the AI"): which of the other side's
 * times is free and which is taken, and which times to propose — company time, business days, working hours, the
 * buffer around every busy time. Each guard mutation-checked.
 */
import { describe, expect, it } from 'vitest'
import {
  candidatesOutcome, candidatesReadSpan, checkCandidates, DEFAULT_SCHEDULING_SETTINGS, mergeBusy, pickCandidate, proposalsReadSpan, proposeSlots,
  type SchedulingContext,
} from '../../shared/core/scheduling'
import { companyNow } from '../../shared/core/calendar'

const TZ = 'Asia/Tokyo'
const at = (local: string) => Date.parse(`${local}:00+09:00`)
const ctx = (now: string, over: Partial<SchedulingContext> = {}): SchedulingContext =>
  ({ nowMs: at(now), timeZone: TZ, companyHolidays: [], settings: DEFAULT_SCHEDULING_SETTINGS, ...over })
const busy = (from: string, to: string) => ({ startMs: at(from), endMs: at(to) })
const local = (ms: number) => companyNow(ms, TZ)
const WIDE = { startMs: at('2026-12-01T00:00'), endMs: at('2027-01-31T00:00') }

describe('the other side offered times', () => {
  it('a time clear of every busy time by the buffer is free; one within 15 minutes of a meeting is busy', () => {
    const c = ctx('2026-12-16T10:00')
    const meeting = busy('2026-12-17T10:00', '2026-12-17T11:00')
    const checks = checkCandidates([
      { date: '2026-12-17', start: '11:00', end: '11:30' }, // right after: within the buffer
      { date: '2026-12-17', start: '09:30', end: '09:50' }, // ends 10 minutes before: within the buffer
      { date: '2026-12-17', start: '11:15', end: '11:45' }, // exactly the buffer after: free
      { date: '2026-12-17', start: '09:00', end: '09:45' }, // exactly the buffer before: free
    ], [meeting], WIDE, c)
    expect(checks.map(x => (x.free ? 'free' : x.why))).toEqual(['busy', 'busy', 'free', 'free'])
  })

  it('weekends, public and company holidays, outside 9–18, past and unreal times are not taken', () => {
    const c = ctx('2026-12-16T10:00', { companyHolidays: ['2026-12-28'] })
    const checks = checkCandidates([
      { date: '2026-12-19', start: '10:00', end: '11:00' }, // Saturday
      { date: '2027-01-11', start: '10:00', end: '11:00' }, // 成人の日
      { date: '2026-12-28', start: '10:00', end: '11:00' }, // the company's own holiday
      { date: '2026-12-17', start: '08:30', end: '09:30' }, // starts before 9:00
      { date: '2026-12-17', start: '17:30', end: '18:30' }, // ends after 18:00
      { date: '2026-12-17', start: '17:30', end: '18:00' }, // ends at 18:00: inside
      { date: '2026-12-16', start: '09:00', end: '09:30' }, // already past
      { date: '2026-02-30', start: '10:00', end: '11:00' }, // no such day
      { date: '2026-12-17', start: '11:00', end: '10:00' }, // ends before it starts
    ], [], WIDE, c)
    expect(checks.map(x => (x.free ? 'free' : x.why))).toEqual([
      'not-business-day', 'not-business-day', 'not-business-day', 'outside-hours', 'outside-hours', 'free', 'past', 'invalid', 'invalid',
    ])
  })

  it('what the times came to: only a time ours to judge is "taken"; past / too far / unreal alone are "unreadable" (audit H06)', () => {
    const c = ctx('2026-12-16T10:00')
    const outcome = (cs: Parameters<typeof checkCandidates>[0]) => candidatesOutcome(checkCandidates(cs, [busy('2026-12-17T10:00', '2026-12-17T11:00')], WIDE, c))
    const past = { date: '2026-12-15', start: '10:00' }
    const far = { date: '2027-12-15', start: '10:00' }
    const unreal = { date: '2026-02-30', start: '10:00' }
    expect(outcome([past, far, unreal])).toBe('unreadable')
    expect(outcome([past, { date: '2026-12-19', start: '10:00' }])).toBe('taken') // a Saturday: ours
    expect(outcome([past, { date: '2026-12-17', start: '10:00' }])).toBe('taken') // busy
    expect(outcome([past, { date: '2026-12-17', start: '14:00' }])).toBe('chosen')
    expect(candidatesOutcome(checkCandidates([{ date: '2026-12-17', start: '14:00' }], [], { startMs: 0, endMs: 0 }, c))).toBe('recheck')
  })

  it('no end written: the default 30 minutes', () => {
    const [check] = checkCandidates([{ date: '2026-12-17', start: '14:00' }], [], WIDE, ctx('2026-12-16T10:00'))
    expect(check.free).toBe(true)
    expect(local(check.slot!.endMs)).toBe('2026-12-17T14:30')
  })

  it('an all-day busy day (as the server answers it: the company\'s midnights) takes every time of that day', () => {
    const allDay = busy('2026-12-17T00:00', '2026-12-18T00:00')
    const checks = checkCandidates([
      { date: '2026-12-17', start: '15:00', end: '16:00' },
      { date: '2026-12-18', start: '09:15', end: '10:00' },
    ], [allDay], WIDE, ctx('2026-12-16T10:00'))
    expect(checks.map(x => x.free)).toEqual([false, true])
  })

  it('a time outside the span the busy times were read for is never called free', () => {
    const read = { startMs: at('2026-12-17T00:00'), endMs: at('2026-12-17T12:00') }
    const checks = checkCandidates([{ date: '2026-12-17', start: '11:30', end: '12:00' }, { date: '2026-12-18', start: '10:00', end: '11:00' }], [], read, ctx('2026-12-16T10:00'))
    expect(checks.map(x => (x.free ? 'free' : x.why))).toEqual(['not-checked', 'not-checked'])
  })

  it('the earliest free candidate is taken, whatever the order they were written in', () => {
    const c = ctx('2026-12-16T10:00')
    const checks = checkCandidates([
      { date: '2026-12-21', start: '10:00', end: '11:00' },
      { date: '2026-12-17', start: '10:00', end: '11:00' }, // busy
      { date: '2026-12-18', start: '13:00', end: '14:00' },
    ], [busy('2026-12-17T10:30', '2026-12-17T12:00')], WIDE, c)
    const chosen = pickCandidate(checks, c.settings)
    expect(chosen && local(chosen.slot.startMs)).toBe('2026-12-18T13:00')
    expect(pickCandidate(checks.filter(x => !x.free), c.settings)).toBeNull()
  })

  it('times are company time whatever zone the clock is in: 10:00 Tokyo is 01:00 UTC', () => {
    const [check] = checkCandidates([{ date: '2026-12-17', start: '10:00', end: '10:30' }], [], WIDE, ctx('2026-12-16T10:00'))
    expect(new Date(check.slot!.startMs).toISOString()).toBe('2026-12-17T01:00:00.000Z')
    // A busy time read as UTC that lies on that Tokyo morning takes it.
    const taken = checkCandidates([{ date: '2026-12-17', start: '10:00', end: '10:30' }],
      [{ startMs: Date.parse('2026-12-17T01:10:00Z'), endMs: Date.parse('2026-12-17T01:20:00Z') }], WIDE, ctx('2026-12-16T10:00'))
    expect(taken[0].free).toBe(false)
    // In another zone the same words are another instant.
    const ny = checkCandidates([{ date: '2026-12-17', start: '10:00', end: '10:30' }], [], WIDE, ctx('2026-12-16T10:00', { timeZone: 'America/New_York' }))
    expect(new Date(ny[0].slot!.startMs).toISOString()).toBe('2026-12-17T15:00:00.000Z')
  })

  it('the read span covers the candidates with the buffer, at most 31 days', () => {
    const c = ctx('2026-12-16T10:00')
    const span = candidatesReadSpan([{ date: '2026-12-18', start: '10:00', end: '11:00' }, { date: '2026-12-17', start: '15:00', end: '16:00' }], c)!
    expect([local(span.startMs), local(span.endMs)]).toEqual(['2026-12-17T14:45', '2026-12-18T11:15'])
    const far = candidatesReadSpan([{ date: '2026-12-17', start: '10:00' }, { date: '2027-03-01', start: '10:00' }], c)!
    expect(far.endMs - far.startMs).toBe(31 * 86_400_000)
    expect(candidatesReadSpan([{ date: '2026-12-01', start: '10:00' }], c)).toBeNull()
  })
})

describe('the other side asks us for times', () => {
  it('three times, one a day, from the next business day, the earliest free time of each day', () => {
    const c = ctx('2026-12-16T10:00')
    const slots = proposeSlots([
      busy('2026-12-17T09:00', '2026-12-17T10:00'),
      busy('2026-12-17T10:00', '2026-12-17T11:00'), // touching: one busy time 9–11
    ], WIDE, c)
    expect(slots.map(s => `${local(s.startMs)}–${local(s.endMs).slice(11)}`)).toEqual([
      '2026-12-17T11:30–12:00', // 11:00 + the buffer, on the half-hour grid
      '2026-12-18T09:00–09:30',
      '2026-12-21T09:00–09:30', // the weekend left out
    ])
  })

  it('a full day is skipped; holidays are skipped; nothing past the 14th day', () => {
    const c = ctx('2026-12-28T12:00', { companyHolidays: ['2026-12-29', '2026-12-30', '2026-12-31'] })
    const slots = proposeSlots([busy('2027-01-04T00:00', '2027-01-05T00:00')], WIDE, c, { count: 3 })
    // 12/29–31 the company's, 1/1 元日, 1/2–3 the weekend, 1/4 all day busy.
    expect(slots.map(s => local(s.startMs).slice(0, 10))).toEqual(['2027-01-05', '2027-01-06', '2027-01-07'])
    const full = proposeSlots([busy('2026-12-16T00:00', '2027-01-12T00:00')], WIDE, ctx('2026-12-16T10:00'))
    expect(full).toEqual([])
    const late = proposeSlots([busy('2026-12-16T00:00', '2026-12-30T00:00')], WIDE, ctx('2026-12-16T10:00'))
    // Today + 14 = 12/30 is the last day a proposal may fall on.
    expect(late.map(s => local(s.startMs).slice(0, 10))).toEqual(['2026-12-30'])
  })

  it('the meeting length is honoured and the last slot of a day ends by 18:00 with the buffer clear of a meeting after', () => {
    const c = ctx('2026-12-16T10:00')
    const slots = proposeSlots([busy('2026-12-17T09:00', '2026-12-17T16:30')], WIDE, c, { durationMinutes: 60, count: 1 })
    expect(slots.map(s => `${local(s.startMs)}–${local(s.endMs).slice(11)}`)).toEqual(['2026-12-17T17:00–18:00'])
    const none = proposeSlots([busy('2026-12-17T09:00', '2026-12-17T17:01')], WIDE, c, { durationMinutes: 60, count: 1 })
    expect(local(none[0].startMs).slice(0, 10)).toBe('2026-12-18')
  })

  it('a candidate too far away never pushes a near one out of the read', () => {
    const c = ctx('2026-12-16T10:00')
    const span = candidatesReadSpan([{ date: '2027-06-11', start: '10:00' }, { date: '2027-06-18', start: '10:00' }], c)
    expect(span).not.toBeNull()
    expect(span!.startMs <= at('2027-06-11T09:45')).toBe(true)
    expect(span!.endMs >= at('2027-06-11T10:45')).toBe(true)
    // The server reads no further than 180 days (+1) ahead: a span past it would make the whole read refused.
    expect(span!.endMs <= at('2026-12-16T10:00') + 181 * 86_400_000).toBe(true)
  })

  it('nothing outside the span actually read: a narrower answer than asked never lets an unread day through', () => {
    const c = ctx('2026-12-16T10:00')
    const read = { startMs: at('2026-12-16T10:00'), endMs: at('2026-12-18T00:00') }
    expect(proposeSlots([], read, c).map(s => local(s.startMs))).toEqual(['2026-12-17T09:00'])
    expect(proposeSlots([], { startMs: Number.NaN, endMs: Number.NaN }, c)).toEqual([])
    const checks = checkCandidates([{ date: '2026-12-17', start: '10:00' }], [], { startMs: Number.NaN, endMs: Number.NaN }, c)
    expect(checks[0].free).toBe(false)
  })

  it('a length outside 5 minutes – 8 hours proposes nothing', () => {
    expect(proposeSlots([], WIDE, ctx('2026-12-16T10:00'), { durationMinutes: 600 })).toEqual([])
    expect(proposeSlots([], WIDE, ctx('2026-12-16T10:00'), { durationMinutes: 0 })).toEqual([])
  })

  it('the read span is now to the end of the 14th day', () => {
    const span = proposalsReadSpan(ctx('2026-12-16T10:00'))
    expect([local(span.startMs), local(span.endMs)]).toEqual(['2026-12-16T10:00', '2026-12-31T00:00'])
  })
})

describe('busy times', () => {
  it('overlapping and touching ones become one; empty and malformed ones are dropped', () => {
    expect(mergeBusy([
      busy('2026-12-17T13:00', '2026-12-17T14:00'),
      busy('2026-12-17T09:00', '2026-12-17T10:00'),
      busy('2026-12-17T09:30', '2026-12-17T11:00'),
      busy('2026-12-17T11:00', '2026-12-17T11:30'),
      busy('2026-12-17T15:00', '2026-12-17T15:00'),
      { startMs: Number.NaN, endMs: 1 },
    ]).map(b => `${local(b.startMs).slice(11)}–${local(b.endMs).slice(11)}`)).toEqual(['09:00–11:30', '13:00–14:00'])
  })
})
