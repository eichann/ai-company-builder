/**
 * Reading another person's calendar from Google's answers (services/google-calendar-others.ts), page by page: every
 * page or no answer, titles taken back when a later page shows less, a day asked on each side for all-day events of
 * another zone. Each guard mutation-checked; the end-to-end rules are tests/integration/calendar-others.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { createGoogleOtherCalendars } from '../../src/services/google-calendar-others'
import { calendarReasonOf } from '../../src/services/google-calendar'
import type { GoogleRequest, GoogleResult } from '../../src/services/google-client'

const J = (local: string) => `${local}:00+09:00`
const FROM = Date.parse(J('2026-12-22T09:00'))
const TO = Date.parse(J('2026-12-22T10:00'))
const ev = (id: string, s: string, e: string, extra: Record<string, unknown> = {}) =>
  ({ id, summary: `件名 ${id}`, start: { dateTime: J(s) }, end: { dateTime: J(e) }, ...extra })

function readerWith(pages: Array<Record<string, unknown> | GoogleResult>) {
  const asked: GoogleRequest[] = []
  const reader = createGoogleOtherCalendars({
    reasonOf: calendarReasonOf,
    request: async (_c, _u, req) => {
      asked.push(req)
      const p = pages[asked.length - 1] ?? { accessRole: 'reader', items: [] }
      return 'ok' in p && typeof p.ok === 'boolean' ? p as GoogleResult : { ok: true, status: 200, json: p, text: null }
    },
  })
  return { asked, read: () => reader.eventsOf('co', 'u', 'tanaka@div.example', FROM, TO, 'Asia/Tokyo') }
}

describe('another person\'s calendar, page by page', () => {
  it('every page is read and joined; Google is asked a day more on each side and the answer is cut to the span', async () => {
    const { asked, read } = readerWith([
      { accessRole: 'reader', items: [ev('a', '2026-12-22T08:30', '2026-12-22T09:30')], nextPageToken: 'p2' },
      { accessRole: 'reader', items: [], nextPageToken: 'p3' },
      // A Los Angeles all-day event of the 21st there: in Tokyo it is the 22nd's morning too.
      { accessRole: 'reader', items: [{ id: 'b', summary: '終日', start: { date: '2026-12-22' }, end: { date: '2026-12-23' } }] },
    ])
    const r = await read()
    expect(r.ok && r.events.map(e => [e.id, e.title, e.startMs, e.endMs])).toEqual([
      ['a', '件名 a', FROM, Date.parse(J('2026-12-22T09:30'))],
      ['b', '終日', FROM, TO],
    ])
    expect(asked.map(a => a.query?.pageToken)).toEqual([undefined, 'p2', 'p3'])
    expect([asked[0].query?.timeMin, asked[0].query?.timeMax]).toEqual([new Date(FROM - 86_400_000).toISOString(), new Date(TO + 86_400_000).toISOString()])
  })

  it('more than eight pages, a page that does not read, or a next page that cannot be asked → no answer (never a list cut short)', async () => {
    const page = { accessRole: 'reader', items: [], nextPageToken: 'more' }
    expect(await readerWith(Array(9).fill(page)).read()).toEqual({ ok: false, reason: 'unavailable' })
    expect((await readerWith([...Array(7).fill(page), { accessRole: 'reader', items: [] }]).read()).ok).toBe(true)
    expect(await readerWith([page, { accessRole: 'reader' }]).read()).toEqual({ ok: false, reason: 'unavailable' })
    expect(await readerWith([{ accessRole: 'reader', items: [], nextPageToken: 7 }]).read()).toEqual({ ok: false, reason: 'unavailable' })
    expect(await readerWith([page, { ok: false, kind: 'server-error', reason: 'server-error', status: 500 }]).read()).toEqual({ ok: false, reason: 'unavailable' })
  })

  it('a later page that shows times only takes back the titles read before it', async () => {
    const r = await readerWith([
      { accessRole: 'reader', items: [ev('a', '2026-12-22T09:00', '2026-12-22T09:30')], nextPageToken: 'p2' },
      { accessRole: 'freeBusyReader', items: [{ start: { dateTime: J('2026-12-22T09:30') }, end: { dateTime: J('2026-12-22T09:45') } }] },
    ]).read()
    expect(r.ok && r.detail).toBe('free-busy')
    expect(r.ok && r.events.map(e => e.title)).toEqual([null, null])
  })

  it('Google refusing the calendar on a later page is "not shown": nothing of the earlier pages comes out', async () => {
    const r = await readerWith([
      { accessRole: 'reader', items: [ev('a', '2026-12-22T09:00', '2026-12-22T09:30')], nextPageToken: 'p2' },
      { ok: false, kind: 'refused', reason: 'refused', status: 404 },
    ]).read()
    expect(r).toEqual({ ok: false, reason: 'not-visible' })
  })
})
