// とまり's calendar tool (U3, N10; electron/features/calendar/tool.ts, .claude/rules/calendar.md "The next days").
//
// Guards (each test fails when its guard is removed):
// - only the member's own calendar: the session's own route `/me/calendar/upcoming`, never `/me/calendar/today` (whose
//   answer keeps a private title), and no input can name a person or a calendar;
// - the account the turn began with: a sign-in changed since reads nothing;
// - at most 14 days: anything else is refused before any request;
// - a private event's title never reaches the AI, even when a server sent one;
// - nothing about an event is logged; a refusal or a reason gives no events and no server text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCalendarApi } from '../electron/features/calendar/ipc'
import { createCalendarTool } from '../electron/features/calendar/tool'
import type { CalendarUpcoming } from '../shared/calendar'

const UPCOMING: CalendarUpcoming = {
  firstDate: '2026-12-01', lastDate: '2026-12-14', days: 14, timeZone: 'Asia/Tokyo', reason: null,
  events: [
    { id: 'ev1', title: '研修導入のご相談', start: '2026-12-02T01:00:00.000Z', end: '2026-12-02T02:00:00.000Z', allDay: false, online: true, attendeeCount: 3, hasExternalAttendees: true, private: false },
    { id: 'ev2', title: '', start: '2026-12-03T05:00:00.000Z', end: '2026-12-03T06:00:00.000Z', allDay: false, online: false, attendeeCount: 2, hasExternalAttendees: false, private: true },
    { id: 'ev3', title: '出張', start: '2026-12-04T15:00:00.000Z', end: '2026-12-06T15:00:00.000Z', allDay: true, online: false, attendeeCount: 0, hasExternalAttendees: false, private: false },
  ],
}

function harness(answer: { status: number; body: unknown } | 'offline', account: () => string | null = () => 'u1') {
  const logs: string[] = []
  const urls: string[] = []
  const cookies: Array<string | null> = []
  const api = createCalendarApi({
    baseUrl: () => 'https://acb.test',
    cookies: () => ['session=abc'],
    log: { warn: (line: string) => logs.push(line) },
    fetch: (async (url: string, init: RequestInit) => {
      if (answer === 'offline') throw new TypeError('fetch failed')
      urls.push(url)
      cookies.push(new Headers(init.headers).get('cookie'))
      return new Response(JSON.stringify(answer.body), { status: answer.status })
    }) as unknown as typeof fetch,
  })
  const tool = createCalendarTool({ upcoming: api.upcoming, account }, 'co/1')
  const call = async (input: unknown) => JSON.parse(await tool.execute('calendar_upcoming', input))
  return { call, logs, urls, cookies }
}

test('reads only the member\'s own next days with the session (never today\'s route); the times in company time', async () => {
  const h = harness({ status: 200, body: { success: true, data: UPCOMING } })
  const out = await h.call({})
  assert.deepEqual(h.urls, ['https://acb.test/api/companies/co%2F1/me/calendar/upcoming?days=14'])
  assert.deepEqual(h.cookies, ['session=abc'])
  assert.equal(out.read, true)
  assert.deepEqual(out.events[0], {
    start: '2026-12-02 10:00', end: '2026-12-02 11:00', allDay: false, online: true, attendeeCount: 3, hasExternalAttendees: true,
    title: out.events[0].title,
  })
  assert.ok(JSON.stringify(out.events[0].title).includes('研修導入のご相談'))
  // An all-day event says its own days (the end is the midnight after its last day).
  assert.equal(out.events[2].start, '2026-12-05')
  assert.equal(out.events[2].end, '2026-12-06')
  await h.call({ days: 3 })
  assert.equal(h.urls[1], 'https://acb.test/api/companies/co%2F1/me/calendar/upcoming?days=3')
})

test('no input names a person or a calendar, and more than 14 days is refused before any request', async () => {
  const h = harness({ status: 200, body: { data: UPCOMING } })
  for (const input of [{ days: 15 }, { days: 0 }, { days: 1.5 }, { days: '3' }, { userId: 'u2' }, { calendarId: 'boss@example.com' }, { days: 3, member: 'u2' }]) {
    const out = await h.call(input)
    assert.ok(out.error, `refused: ${JSON.stringify(input)}`)
  }
  assert.deepEqual(h.urls, [])
})

test('a private event gives its time only — a title a server sent anyway is dropped', async () => {
  const leaky = { ...UPCOMING, events: [{ ...UPCOMING.events[1], title: '人事面談：山田さんの評価' }] }
  const out = await harness({ status: 200, body: { data: leaky } }).call({})
  assert.equal(out.events[0].private, true)
  assert.equal(out.events[0].start, '2026-12-03 14:00')
  assert.ok(!JSON.stringify(out).includes('人事面談'))
})

test('a reason, a refusal, a malformed answer or no server: nothing read, no server text, no title logged', async () => {
  const notConnected = await harness({ status: 200, body: { data: { ...UPCOMING, events: [], reason: 'not-connected' } } }).call({})
  assert.equal(notConnected.read, false)
  assert.ok(notConnected.why.includes('許可'))
  const refused = harness({ status: 500, body: { error: 'SECRET server text' } })
  const r = await refused.call({})
  assert.equal(r.read, false)
  assert.ok(!JSON.stringify(r).includes('SECRET'))
  const malformed = await harness({ status: 200, body: { data: { ...UPCOMING, events: [{ title: 'x', email: 'a@b.example' }] } } }).call({})
  assert.equal(malformed.read, false)
  assert.equal((await harness('offline').call({})).read, false)
  const ok = harness({ status: 200, body: { data: UPCOMING } })
  await ok.call({})
  const bad = harness({ status: 403, body: { data: UPCOMING } })
  await bad.call({})
  assert.ok(![...ok.logs, ...bad.logs].join('\n').includes('研修'))
})

test('a sign-in that changed since the turn began (or nobody signed in) reads nothing', async () => {
  let who: string | null = 'u1'
  const h = harness({ status: 200, body: { data: UPCOMING } }, () => who)
  who = 'u2'
  const out = await h.call({})
  assert.equal(out.read, false)
  assert.deepEqual(h.urls, [])
  const nobody = harness({ status: 200, body: { data: UPCOMING } }, () => null)
  assert.equal((await nobody.call({})).read, false)
  assert.deepEqual(nobody.urls, [])
})
