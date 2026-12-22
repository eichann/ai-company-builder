/**
 * Google's event → the neutral 「今日の予定」 shape (`adapters/google-calendar.ts`,
 * `.claude/rules/calendar.md`): the cases the fake Google's seed has no example of.
 */
import { describe, expect, it } from 'vitest'
import { busyOf, calendarEventOf, createGoogleCalendar } from '../../src/adapters/google-calendar'

const FROM = Date.parse('2026-11-05T00:00:00+09:00')
const TO = Date.parse('2026-11-06T00:00:00+09:00')
const TZ = 'Asia/Tokyo'
const timed = (extra: Record<string, unknown> = {}) => ({
  id: 'ev1', status: 'confirmed', summary: ' 打ち合わせ ',
  start: { dateTime: '2026-11-05T10:00:00+09:00' }, end: { dateTime: '2026-11-05T11:00:00+09:00' }, ...extra,
})

describe('calendarEventOf', () => {
  it('drops what is not a meeting of the member\'s day: cancelled, declined by the member, a working-location marker, outside the day', () => {
    expect(calendarEventOf(timed({ status: 'cancelled' }), 'div.example', FROM, TO, TZ)).toBeNull()
    expect(calendarEventOf(timed({ attendees: [{ email: 'sato@div.example', self: true, responseStatus: 'declined' }] }), 'div.example', FROM, TO, TZ)).toBeNull()
    expect(calendarEventOf(timed({ eventType: 'workingLocation' }), 'div.example', FROM, TO, TZ)).toBeNull()
    expect(calendarEventOf(timed({ start: { dateTime: '2026-11-06T10:00:00+09:00' }, end: { dateTime: '2026-11-06T11:00:00+09:00' } }), 'div.example', FROM, TO, TZ)).toBeNull()
    expect(calendarEventOf(timed({ attendees: [{ email: 'sato@div.example', self: true, responseStatus: 'accepted' }] }), 'div.example', FROM, TO, TZ)).not.toBeNull()
  })

  it('an all-day event spans the day; rooms are not people; a video link in the place counts as online', () => {
    const e = calendarEventOf({
      id: 'ev2', summary: '展示会', start: { date: '2026-11-05' }, end: { date: '2026-11-06' },
      location: 'https://us02web.zoom.us/j/123',
      attendees: [
        { email: 'sato@div.example', self: true, responseStatus: 'accepted' },
        { email: 'room-1@resource.calendar.google.com', resource: true, responseStatus: 'accepted' },
        { email: 'guest@a-corp.example', responseStatus: 'needsAction' },
      ],
    }, 'div.example', FROM, TO, TZ)
    expect(e).toEqual({
      id: 'ev2', title: '展示会', start: new Date(FROM).toISOString(), end: new Date(TO).toISOString(),
      allDay: true, online: true, attendeeCount: 2, hasExternalAttendees: true, markedPrivate: false,
    })
    const inPerson = calendarEventOf(timed({ location: '本社 3F 会議室' }), 'div.example', FROM, TO, TZ)
    expect(inPerson).toMatchObject({ title: '打ち合わせ', online: false, attendeeCount: 0, hasExternalAttendees: false })
  })

  it('over several days, an all-day event spans its own days (company midnights), cut to the window', () => {
    const from = Date.parse('2026-11-05T00:00:00+09:00')
    const to = Date.parse('2026-11-19T00:00:00+09:00')
    const trip = calendarEventOf({ id: 'ev3', summary: '出張', start: { date: '2026-11-09' }, end: { date: '2026-11-12' } }, 'div.example', from, to, TZ)
    expect(trip).toMatchObject({ allDay: true, start: '2026-11-08T15:00:00.000Z', end: '2026-11-11T15:00:00.000Z' })
    // Begun before the window, ending inside it: from the window's start.
    const before = calendarEventOf({ id: 'ev4', summary: '休暇', start: { date: '2026-11-03' }, end: { date: '2026-11-06' } }, 'div.example', from, to, TZ)
    expect(before).toMatchObject({ start: new Date(from).toISOString(), end: '2026-11-05T15:00:00.000Z' })
    // A one-day window (「今日の予定」): an all-day event of another day that Google returned
    // (a calendar in another time zone) is not today's.
    expect(calendarEventOf({ id: 'ev6', summary: '翌日', start: { date: '2026-11-06' }, end: { date: '2026-11-07' } }, 'div.example', FROM, TO, TZ)).toBeNull()
    // Ended at the window's start: not in it.
    expect(calendarEventOf({ id: 'ev5', summary: '前日', start: { date: '2026-11-04' }, end: { date: '2026-11-05' } }, 'div.example', from, to, TZ)).toBeNull()
  })

  it('visibility private / confidential is marked, default is not', () => {
    expect(calendarEventOf(timed({ visibility: 'private' }), 'div.example', FROM, TO, TZ)?.markedPrivate).toBe(true)
    expect(calendarEventOf(timed({ visibility: 'confidential' }), 'div.example', FROM, TO, TZ)?.markedPrivate).toBe(true)
    expect(calendarEventOf(timed({ visibility: 'default' }), 'div.example', FROM, TO, TZ)?.markedPrivate).toBe(false)
  })
})

/**
 * Busy times for the free-slot rule (`busyOf`, `busyBetween`; calendar.md "Free slots for the AI"): what takes the
 * member's time, times only, and never a list cut short. Each guard mutation-checked.
 */
describe('busyOf', () => {
  const W_FROM = Date.parse('2026-11-05T00:00:00+09:00')
  const W_TO = Date.parse('2026-11-12T00:00:00+09:00')
  const me = (responseStatus: string) => ({ attendees: [{ email: 'sato@div.example', self: true, responseStatus }] })

  it('taken: an accepted, tentative or unanswered meeting; not taken: declined, cancelled, a working location, shown as available', () => {
    expect(busyOf(timed(me('accepted')), W_FROM, W_TO, TZ)).toEqual({ startMs: Date.parse('2026-11-05T10:00:00+09:00'), endMs: Date.parse('2026-11-05T11:00:00+09:00') })
    expect(busyOf(timed(me('tentative')), W_FROM, W_TO, TZ)).not.toBeNull()
    expect(busyOf(timed(me('needsAction')), W_FROM, W_TO, TZ)).not.toBeNull()
    expect(busyOf(timed(me('declined')), W_FROM, W_TO, TZ)).toBeNull()
    expect(busyOf(timed({ status: 'cancelled' }), W_FROM, W_TO, TZ)).toBeNull()
    expect(busyOf(timed({ eventType: 'workingLocation' }), W_FROM, W_TO, TZ)).toBeNull()
    expect(busyOf(timed({ transparency: 'transparent' }), W_FROM, W_TO, TZ)).toBeNull()
    expect(busyOf(timed({ transparency: 'opaque' }), W_FROM, W_TO, TZ)).not.toBeNull()
  })

  it('an all-day event takes its company days even when shown as available; cut to the window', () => {
    expect(busyOf({ start: { date: '2026-11-06' }, end: { date: '2026-11-07' }, transparency: 'transparent' }, W_FROM, W_TO, TZ))
      .toEqual({ startMs: Date.parse('2026-11-06T00:00:00+09:00'), endMs: Date.parse('2026-11-07T00:00:00+09:00') })
    expect(busyOf({ start: { date: '2026-11-01' }, end: { date: '2026-11-06' } }, W_FROM, W_TO, TZ))
      .toEqual({ startMs: W_FROM, endMs: Date.parse('2026-11-06T00:00:00+09:00') })
    expect(busyOf({ start: { date: '2026-11-01' }, end: { date: '2026-11-05' } }, W_FROM, W_TO, TZ)).toBeNull()
  })

  it('an event whose times cannot be read is unreadable, never "not taken"; one read that holds such an event is no answer', async () => {
    expect(busyOf(timed({ end: {} }), W_FROM, W_TO, TZ)).toBe('unreadable')
    expect(busyOf(timed({ start: { dateTime: '2026-11-05T10:00:00' }, end: { dateTime: '2026-11-05T11:00:00' }, timeZone: 'America/Los_Angeles' }), W_FROM, W_TO, TZ)).toBe('unreadable')
    expect(busyOf({ start: { date: '2026-11-06' } }, W_FROM, W_TO, TZ)).toBe('unreadable')
    expect(busyOf('x', W_FROM, W_TO, TZ)).toBe('unreadable')
    // Half an all-day event, or one of no length, is unreadable — never "shown as available".
    expect(busyOf({ transparency: 'transparent', start: {}, end: { date: '2026-11-06' } }, W_FROM, W_TO, TZ)).toBe('unreadable')
    expect(busyOf({ start: { date: '2026-11-06' }, end: { date: '2026-11-06' } }, W_FROM, W_TO, TZ)).toBe('unreadable')
    // Declined or cancelled: not taken, whatever its times.
    expect(busyOf({ status: 'cancelled' }, W_FROM, W_TO, TZ)).toBeNull()
    const reader = createGoogleCalendar({ request: async () => ({ ok: true, status: 200, json: { items: [timed(), timed({ end: {} })] } }), internalDomain: () => null } as never)
    expect(await reader.busyBetween('co', 'u', W_FROM, W_TO, TZ)).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('a next page named in a way that cannot be asked is no answer; hidden invitations are asked for', async () => {
    let query: Record<string, string> = {}
    const reader = createGoogleCalendar({ request: async (_c: string, _u: string, req: { query: Record<string, string> }) => {
      query = req.query
      return { ok: true, status: 200, json: { items: [], nextPageToken: 123 } }
    }, internalDomain: () => null } as never)
    expect(await reader.busyBetween('co', 'u', W_FROM, W_TO, TZ)).toEqual({ ok: false, reason: 'unavailable' })
    expect(query.showHiddenInvitations).toBe('true')
  })

  it('Google is asked a day more on each side (all-day events of a calendar in another zone), the times cut to the span', async () => {
    let query: Record<string, string> = {}
    // An all-day day of a Los Angeles calendar that Google returns only to the wider ask: 17:00 Tokyo on.
    const reader = createGoogleCalendar({ request: async (_c: string, _u: string, req: { query: Record<string, string> }) => {
      query = req.query
      return { ok: true, status: 200, json: { items: [{ start: { date: '2026-11-04' }, end: { date: '2026-11-06' } }] } }
    }, internalDomain: () => null } as never)
    const from = Date.parse('2026-11-05T09:45:00+09:00')
    const to = Date.parse('2026-11-05T10:45:00+09:00')
    const r = await reader.busyBetween('co', 'u', from, to, TZ)
    expect([query.timeMin, query.timeMax]).toEqual([new Date(from - 86_400_000).toISOString(), new Date(to + 86_400_000).toISOString()])
    expect(r).toEqual({ ok: true, busy: [{ startMs: from, endMs: to }] })
  })

  it('only times come out: nothing of what the event is', () => {
    const b = busyOf(timed({ visibility: 'private', location: '本社', ...me('accepted') }), W_FROM, W_TO, TZ)
    expect(Object.keys(b as object)).toEqual(['startMs', 'endMs'])
  })
})

describe('busyBetween', () => {
  const page = (n: number, next: string | null) => ({ ok: true as const, status: 200, json: { items: Array.from({ length: n }, () => timed()), ...(next ? { nextPageToken: next } : {}) } })

  it('reads every page; more pages than it reads is no answer, never a list cut short', async () => {
    let calls = 0
    const reader = createGoogleCalendar({ request: async () => { calls++; return page(250, calls < 3 ? `p${calls}` : null) }, internalDomain: () => null } as never)
    const r = await reader.busyBetween('co', 'u', FROM, TO, TZ)
    expect(r.ok && r.busy.length).toBe(750)
    calls = 0
    const endless = createGoogleCalendar({ request: async () => { calls++; return page(250, `p${calls}`) }, internalDomain: () => null } as never)
    expect(await endless.busyBetween('co', 'u', FROM, TO, TZ)).toEqual({ ok: false, reason: 'unavailable' })
    expect(calls).toBe(8)
  })

  it('an answer without a list of events is no answer (an empty list would call every time free)', async () => {
    const reader = createGoogleCalendar({ request: async () => ({ ok: true, status: 200, json: {} }), internalDomain: () => null } as never)
    expect(await reader.busyBetween('co', 'u', FROM, TO, TZ)).toEqual({ ok: false, reason: 'unavailable' })
  })
})
