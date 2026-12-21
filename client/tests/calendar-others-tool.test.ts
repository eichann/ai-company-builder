// `calendar_others` (shared/core/calendar-others.ts): the AI reads the calendars on the member's own list through the
// server's AI route with the turn's record token — nothing in the input names a calendar; titles are outside values;
// a calendar showing times only says so; one left out by the server is only counted; a refusal is fixed words.
// Each guard mutation-checked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCalendarOthersTools } from '../electron/features/calendar/others-tool'
import { RecordsApiError, type RecordTurnAccess } from '../electron/records/api'

const iso = (local: string) => new Date(Date.parse(`${local}:00+09:00`)).toISOString()

function accessWith(answer: (path: string) => unknown) {
  const calls: string[] = []
  const access = {
    scope: 'read',
    async call(method: string, path: string) {
      calls.push(`${method} ${path}`)
      const a = answer(path)
      if (a instanceof Error) throw a
      return a
    },
  } as unknown as RecordTurnAccess
  return { access, calls }
}
const NOW = Date.parse('2026-12-21T09:00:00+09:00')
const run = async (access: RecordTurnAccess, input: unknown) => JSON.parse(await createCalendarOthersTools(access, undefined, () => NOW).execute('calendar_others', input))

const VIEW = {
  from: iso('2026-12-21T00:00'), to: iso('2026-12-26T00:00'), timeZone: 'Asia/Tokyo', notShown: 1, reason: null,
  calendars: [
    {
      calendar: 'tanaka@div.example', detail: 'full', events: [
        { id: 'e1', title: '受講生メンタリング', start: iso('2026-12-22T10:00'), end: iso('2026-12-22T11:00'), allDay: false, busy: true },
        { id: 'e2', title: '面談', start: iso('2026-12-22T10:30'), end: iso('2026-12-22T12:00'), allDay: false, busy: true },
        { id: 'e3', title: null, start: iso('2026-12-23T15:00'), end: iso('2026-12-23T16:00'), allDay: false, busy: true },
        { id: 'e4', title: '作業（空き）', start: iso('2026-12-23T17:00'), end: iso('2026-12-23T18:00'), allDay: false, busy: false },
        { id: 'e5', title: '研修', start: iso('2026-12-24T00:00'), end: iso('2026-12-25T00:00'), allDay: true, busy: true },
      ],
    },
    { calendar: 'yamada@div.example', detail: 'free-busy', events: [{ id: null, title: null, start: iso('2026-12-22T13:00'), end: iso('2026-12-22T17:00'), allDay: false, busy: true }] },
  ],
}

test('the member\'s list read through the AI route: company days as instants, times in company time, busy minutes merged', async () => {
  const { access, calls } = accessWith(() => VIEW)
  const out = await run(access, { from: '2026-12-21', to: '2026-12-25' })
  assert.deepEqual(calls, [`GET /calendar/others?from=${encodeURIComponent(iso('2026-12-21T00:00'))}&to=${encodeURIComponent(iso('2026-12-26T00:00'))}`])
  assert.equal(out.read, true)
  const [tanaka, yamada] = out.calendars
  // 10:00–12:00 merged (120) + 15:00–16:00 (60); shown-as-available and all-day not counted.
  assert.equal(tanaka.busyMinutes, 180)
  assert.equal(tanaka.timesOnly, false)
  assert.deepEqual(tanaka.events[0], { start: '2026-12-22 10:00', end: '2026-12-22 11:00', allDay: false, busy: true, title: tanaka.events[0].title })
  assert.match(JSON.stringify(tanaka.events[0].title), /受講生メンタリング/)
  assert.notEqual(typeof tanaka.events[0].title, 'string', 'a title is an outside value, never a bare string')
  assert.equal(tanaka.events[2].title, null)
  assert.deepEqual([tanaka.events[4].start, tanaka.events[4].end], ['2026-12-24', '2026-12-24'])
  assert.deepEqual([yamada.timesOnly, yamada.busyMinutes, yamada.events[0].title], [true, 240, null])
  assert.equal(out.notShown, 1)
  assert.match(out.note, /1 人の予定は、いま読めませんでした/)
})

test('nothing in the input names a calendar or a person; a span over 31 days or backwards is refused before the server', async () => {
  const { access, calls } = accessWith(() => VIEW)
  for (const input of [
    { from: '2026-12-21', to: '2026-12-22', calendars: ['kimura@div.example'] },
    { from: '2026-12-21', to: '2026-12-22', userId: 'u' },
    { from: '2026-12-22', to: '2026-12-21' },
    { from: '2026-12-01', to: '2027-01-01' },
    { from: '12/21', to: '12/22' },
    // A date that does not exist (never quietly another day), and a span past the reach of ±93 days.
    { from: '2027-02-29', to: '2027-03-01' },
    { from: '2026-12-21', to: '2026-12-32' },
    { from: '2027-03-30', to: '2027-03-31' },
    { from: '2026-09-01', to: '2026-09-02' },
  ]) assert.ok((await run(access, input)).error, JSON.stringify(input))
  assert.deepEqual(calls, [])
  assert.equal((await run(access, { from: '2026-12-01', to: '2026-12-31' })).read, true)
  assert.equal((await run(access, { from: '2028-02-29', to: '2028-02-29' })).error !== undefined, true, 'out of reach, though a real date')
})

test('not readable: fixed words, never the server\'s text; an empty list says how to add people', async () => {
  for (const [answer, words] of [
    [{ ...VIEW, calendars: [], notShown: 0, reason: 'not-connected' }, /予定を読む許可/],
    [{ ...VIEW, calendars: [], notShown: 0, reason: 'stopped' }, /管理者が止めています/],
    [new RecordsApiError('NOT_IN_STEP', 'サーバーの文 kimura@div.example'), /この仕事ではカレンダーを見られません/],
    [new RecordsApiError('X', 'サーバーの文 kimura@div.example'), /予定をいま読めませんでした/],
    [{ nonsense: true }, /予定をいま読めませんでした/],
  ] as const) {
    const out = await run(accessWith(() => answer).access, { from: '2026-12-21', to: '2026-12-22' })
    assert.equal(out.read, false)
    assert.match(out.why, words)
    assert.doesNotMatch(JSON.stringify(out), /kimura|サーバーの文/)
  }
  const empty = await run(accessWith(() => ({ ...VIEW, calendars: [], notShown: 0 })).access, { from: '2026-12-21', to: '2026-12-22' })
  assert.match(empty.note, /見る予定に入っている人がいません/)
})
