import { describe, expect, it } from 'vitest'
import {
  mayReadTime, parseScheduleReading, SCHEDULE_STATES, scheduleAction, scheduleEventId, isScheduleEventId, scheduleEventTitle, settledSlot, SCHEDULE_LIMITS,
} from '../../shared/core/reply-schedule'
import { calendarCallAllowed, GOOGLE_SCOPE } from '../../shared/core/google'
import { createGoogleCalendarWriter, googleCalendarWritable } from '../../src/services/google-calendar'

const TZ = 'Asia/Tokyo'
// 2026-12-16 09:00 in Tokyo.
const NOW = Date.parse('2026-12-16T09:00:00+09:00')
const slot = (date: string, start: string, end: string, weekday?: string) =>
  settledSlot({ outcome: 'one', ask: 1, date, start, end, ...(weekday ? { weekday } : {}) }, { timeZone: TZ, nowMs: NOW })

describe('what the member\'s AI read from her reply', () => {
  it('takes exactly one outcome\'s keys, of their form', () => {
    expect(parseScheduleReading({ outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00', end: '10:30', weekday: '水' }))
      .toEqual({ outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00', end: '10:30', weekday: '水' })
    // The asking it answers is required for a time (a stale reading is told apart by it).
    expect(parseScheduleReading({ outcome: 'one', date: '2026-12-23', start: '10:00', end: '10:30' })).toHaveProperty('error')
    expect(parseScheduleReading({ outcome: 'one', ask: 0, date: '2026-12-23', start: '10:00', end: '10:30' })).toHaveProperty('error')
    expect(parseScheduleReading({ outcome: 'none' })).toEqual({ outcome: 'none' })
    expect(parseScheduleReading({ outcome: 'unclear' })).toEqual({ outcome: 'unclear' })
    expect(parseScheduleReading({ outcome: 'proposed', ask: 2 })).toEqual({ outcome: 'proposed', ask: 2 })
    // Proposals answer one asking: without it a stale one could strand a corrected time.
    expect(parseScheduleReading({ outcome: 'proposed' })).toHaveProperty('error')
    for (const bad of [
      null, 'none', { outcome: 'two' }, { outcome: 'none', date: '2026-12-23' },
      { outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00' },
      { outcome: 'one', ask: 1, date: '2026/12/23', start: '10:00', end: '10:30' },
      { outcome: 'one', ask: 1, date: '2026-12-23', start: '24:00', end: '24:30' },
      { outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00', end: '10:30', timeZone: 'UTC' },
      { outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00', end: '10:30', weekday: 'Wed' },
    ]) expect(parseScheduleReading(bad)).toHaveProperty('error')
  })
})

describe('exactly one unambiguous slot in the company time zone', () => {
  it('is the slot in company time, with its label', () => {
    const r = slot('2026-12-23', '10:00', '10:30', '水')
    expect(r).toEqual({ ok: true, slot: { startMs: Date.parse('2026-12-23T10:00:00+09:00'), endMs: Date.parse('2026-12-23T10:30:00+09:00'), label: '12/23 10:00–10:30' } })
  })
  it('refuses anything that does not hold, failing closed', () => {
    expect(settledSlot({ outcome: 'none' }, { timeZone: TZ, nowMs: NOW })).toEqual({ ok: false, why: 'none' })
    expect(settledSlot({ outcome: 'unclear' }, { timeZone: TZ, nowMs: NOW })).toEqual({ ok: false, why: 'unclear' })
    expect(slot('2027-02-30', '10:00', '10:30')).toEqual({ ok: false, why: 'invalid' })
    // The weekday she wrote is not the date's: the AI read the date wrong (or she did).
    expect(slot('2026-12-23', '10:00', '10:30', '木')).toEqual({ ok: false, why: 'weekday' })
    expect(slot('2026-12-23', '10:30', '10:00')).toEqual({ ok: false, why: 'length' })
    expect(slot('2026-12-23', '10:00', '10:04')).toEqual({ ok: false, why: 'length' })
    expect(slot('2026-12-23', '09:00', '17:01')).toEqual({ ok: false, why: 'length' })
    expect(slot('2026-12-23', '10:00', '10:05')).toMatchObject({ ok: true })
    expect(slot('2026-12-16', '08:30', '09:30')).toEqual({ ok: false, why: 'past' })
    expect(slot('2026-12-16', '09:00', '09:30')).toEqual({ ok: false, why: 'past' })
    expect(slot('2027-06-30', '10:00', '11:00')).toEqual({ ok: false, why: 'far' })
    expect(SCHEDULE_LIMITS.maxDaysAhead).toBe(180)
  })
  it('reads the time in the company\'s own zone, not the server\'s', () => {
    const r = settledSlot({ outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00', end: '11:00' }, { timeZone: 'America/New_York', nowMs: NOW })
    expect(r).toMatchObject({ ok: true, slot: { startMs: Date.parse('2026-12-23T10:00:00-05:00') } })
    // A local time New York skips (daylight saving starts 2027-03-14 02:00).
    expect(settledSlot({ outcome: 'one', ask: 1, date: '2027-03-14', start: '02:30', end: '03:30' }, { timeZone: 'America/New_York', nowMs: NOW }))
      .toEqual({ ok: false, why: 'invalid' })
    // A local time Sydney has twice (daylight saving ends 2027-04-04 03:00 → 02:00): which one is not known.
    expect(settledSlot({ outcome: 'one', ask: 1, date: '2027-04-04', start: '02:15', end: '02:45' }, { timeZone: 'Australia/Sydney', nowMs: NOW }))
      .toEqual({ ok: false, why: 'invalid' })
    expect(settledSlot({ outcome: 'one', ask: 1, date: '2027-04-04', start: '03:15', end: '03:45' }, { timeZone: 'Australia/Sydney', nowMs: NOW }))
      .toMatchObject({ ok: true })
  })
})

describe('the event on her calendar', () => {
  it('has one id per 来た連絡, within what calendars take, never another company\'s', () => {
    const id = scheduleEventId('co_1', 'rec_abc')
    expect(id).toBe(scheduleEventId('co_1', 'rec_abc'))
    expect(id).not.toBe(scheduleEventId('co_2', 'rec_abc'))
    expect(id).not.toBe(scheduleEventId('co_1', 'rec_abd'))
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/)
    expect(isScheduleEventId(id)).toBe(true)
    expect(isScheduleEventId('abc123')).toBe(false)
  })
  it('is titled by the other side and the subject', () => {
    expect(scheduleEventTitle('北野 太郎 <kitano@co-labo.example>', 'Re: Re: 打ち合わせの日程')).toBe('北野 太郎様 打ち合わせの日程')
    expect(scheduleEventTitle('山田さん', 'Fw: ご相談')).toBe('山田さん ご相談')
    expect(scheduleEventTitle(null, '')).toBe('打ち合わせ')
    expect(scheduleEventTitle('A', 'x'.repeat(300))).toHaveLength(SCHEDULE_LIMITS.titleMax)
    expect(scheduleEventTitle('A\r\nB', 'C')).toBe('A B様 C')
  })
})

describe('one place decides create / skip / remove (the invitation wins)', () => {
  const own = 'acbrs00'
  it('creates only when nothing of the counterpart\'s is over the slot', () => {
    expect(scheduleAction('pending', own, [])).toBe('create')
    expect(scheduleAction('pending', own, [{ id: 'x', fromCounterpart: false }])).toBe('create')
    expect(scheduleAction('creating', own, [{ id: 'x', fromCounterpart: true }])).toBe('skip_invited')
  })
  it('removes ACB\'s own once theirs arrives, never counting its own event as theirs', () => {
    expect(scheduleAction('created', own, [{ id: own, fromCounterpart: true }])).toBe('keep')
    expect(scheduleAction('created', own, [{ id: own, fromCounterpart: false }, { id: 'inv', fromCounterpart: true }])).toBe('remove_for_invite')
  })
})

describe('who ACB may put a time for (asked before her AI is)', () => {
  it('the company\'s client on with 予定と議事録を読む, her grant active with the write permission, not turned off by her', () => {
    const client = { enabled: true, featuresOff: [] as string[], featuresOn: [] as string[], readIncomingAllowed: false }
    const grant = { status: 'active', scopes: [GOOGLE_SCOPE.calendarEvents], featuresOff: [] as string[] }
    expect(googleCalendarWritable(client, grant)).toBe(true)
    expect(googleCalendarWritable({ ...client, enabled: false }, grant)).toBe(false)
    expect(googleCalendarWritable({ ...client, featuresOff: ['minutes'] }, grant)).toBe(false)
    expect(googleCalendarWritable(null, grant)).toBe(false)
    expect(googleCalendarWritable(client, { ...grant, scopes: [GOOGLE_SCOPE.calendarEventsReadonly] })).toBe(false)
    expect(googleCalendarWritable(client, { ...grant, featuresOff: ['minutes'] })).toBe(false)
    expect(googleCalendarWritable(client, { ...grant, status: 'stopped' })).toBe(false)
  })
})

describe('reading around the slot', () => {
  it('an answer that does not read is no answer (never an empty list: their invitation could be missed)', async () => {
    const writer = createGoogleCalendarWriter({ client: () => null, request: async () => ({ ok: true, status: 200, json: null, text: '' }) as never })
    expect(await writer.around('co', 'u', 0, 1, [])).toEqual({ ok: false, reason: 'unavailable' })
  })
})

describe('the Google client sends nothing else with calendar.events', () => {
  const S = GOOGLE_SCOPE.calendarEvents
  const id = scheduleEventId('co_1', 'rec_abc')
  const insert = (body: unknown, query: Record<string, string> = { sendUpdates: 'none' }) =>
    calendarCallAllowed({ api: 'calendar', method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: S, body, query })
  const event = { id, summary: 's', description: 'd', start: { dateTime: '2026-12-23T10:00:00', timeZone: TZ }, end: { dateTime: '2026-12-23T10:30:00', timeZone: TZ }, visibility: 'private' }
  it('passes only ACB\'s own event, on her own calendar, inviting nobody', () => {
    expect(insert(event)).toBe(true)
    expect(insert({ ...event, attendees: [{ email: 'a@b.example' }] })).toBe(false)
    // Only private: never the calendar's default, never public.
    expect(insert({ ...event, visibility: undefined })).toBe(false)
    expect(insert({ ...event, visibility: 'public' })).toBe(false)
    expect(insert({ ...event, conferenceData: {} })).toBe(false)
    expect(insert({ ...event, id: 'someoneelse0' })).toBe(false)
    expect(insert(event, {})).toBe(false)
    expect(insert(event, { sendUpdates: 'all' })).toBe(false)
    expect(insert(event, { sendUpdates: 'none', conferenceDataVersion: '1' })).toBe(false)
    expect(calendarCallAllowed({ api: 'calendar', method: 'POST', path: '/calendar/v3/calendars/other@x.example/events', scope: S, body: event, query: { sendUpdates: 'none' } })).toBe(false)
    expect(calendarCallAllowed({ api: 'calendar', method: 'PATCH', path: `/calendar/v3/calendars/primary/events/${id}`, scope: S, body: event, query: { sendUpdates: 'none' } })).toBe(false)
    expect(calendarCallAllowed({ api: 'calendar', method: 'POST', path: `/calendar/v3/calendars/primary/events/${id}/move`, scope: S, query: { sendUpdates: 'none' } })).toBe(false)
  })
  it('deletes only an event of ACB\'s own', () => {
    const del = (path: string) => calendarCallAllowed({ api: 'calendar', method: 'DELETE', path, scope: S, query: { sendUpdates: 'none' } })
    expect(del(`/calendar/v3/calendars/primary/events/${id}`)).toBe(true)
    expect(del('/calendar/v3/calendars/primary/events/abcdef123')).toBe(false)
    expect(del(`/calendar/v3/calendars/x@y.example/events/${id}`)).toBe(false)
  })
  it('writes with no other scope, and reads as before', () => {
    expect(calendarCallAllowed({ api: 'calendar', method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: GOOGLE_SCOPE.calendarEventsReadonly, body: event, query: { sendUpdates: 'none' } })).toBe(false)
    expect(calendarCallAllowed({ api: 'calendar', method: 'GET', path: '/calendar/v3/calendars/primary/events', scope: GOOGLE_SCOPE.calendarEventsReadonly })).toBe(true)
    expect(calendarCallAllowed({ api: 'gmail', method: 'POST', path: '/gmail/v1/users/me/messages/send', scope: GOOGLE_SCOPE.gmailSend })).toBe(true)
    expect(calendarCallAllowed({ api: 'gmail', method: 'GET', path: '/calendar/v3/calendars/primary/events', scope: S, query: { sendUpdates: 'none' } })).toBe(false)
  })
})

// The one rule whether a reply of hers to a 来た連絡 may be read for a meeting time (or settle her draft's): every state a
// row can be in, walked. Only none yet, still asked (`reading`) or proposals only (`proposed`, their pick to come) — and only
// her own row; a time put, being put, refused, skipped, undone or replaced is never read again (no second event).
describe('may a reply of hers be read for a time (one rule, every state)', () => {
  const READABLE = new Set(['reading', 'proposed'])
  it('none read yet: yes', () => { expect(mayReadTime(null, 'u-alice')).toBe(true) })
  for (const state of SCHEDULE_STATES) {
    it(`${state}: ${READABLE.has(state) ? 'read again' : 'never again'}; never on someone else's row`, () => {
      expect(mayReadTime({ state, userId: 'u-alice' }, 'u-alice')).toBe(READABLE.has(state))
      expect(mayReadTime({ state, userId: 'u-bob' }, 'u-alice')).toBe(false)
    })
  }
  it('proposals settle nothing and say nothing', () => {
    expect(settledSlot({ outcome: 'proposed', ask: 1 }, { timeZone: TZ, nowMs: NOW })).toEqual({ ok: false, why: 'none' })
  })
})
