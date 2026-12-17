// `calendar_free_slots` (calendar.md "Free slots for the AI"): ACB's own calendar tool asks the server's busy route with the
// turn's record token — times only — and answers the slot to write or the times to propose; never an event, never the
// busy times themselves, never a time called free that was not read. Each guard mutation-checked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFreeSlotsTools } from '../electron/features/calendar/free-slots-tool'
import { RecordsApiError, type RecordTurnAccess } from '../electron/records/api'

const NOW = Date.parse('2026-12-16T10:00:00+09:00')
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

function view(path: string, busy: Array<[string, string]>, extra: Record<string, unknown> = {}) {
  const q = new URLSearchParams(path.split('?')[1])
  return { from: q.get('from'), to: q.get('to'), timeZone: 'Asia/Tokyo', busy: busy.map(([s, e]) => ({ start: iso(s), end: iso(e) })), companyHolidays: [], reason: null, ...extra }
}

const run = async (access: RecordTurnAccess, input: unknown) =>
  JSON.parse(await createFreeSlotsTools(access, undefined, { now: () => NOW }).execute('calendar_free_slots', input))

test('the other side\'s times: the earliest free one is chosen; a taken one says only that it is taken', async () => {
  const { access, calls } = accessWith(p => view(p, [['2026-12-17T10:00', '2026-12-17T11:00']]))
  const out = await run(access, { candidates: [
    { date: '2026-12-18', start: '14:00', end: '15:00' },
    { date: '2026-12-17', start: '10:30', end: '11:00' },
  ] })
  assert.equal(out.read, true)
  assert.equal(out.chosen.label, '12/18（金）14:00〜15:00')
  assert.equal(out.candidates[1].free, false)
  assert.match(out.candidates[1].why, /ほかの予定と重なる/)
  // The read covers the candidates with the buffer, through the AI route with the record token (never the session's).
  assert.deepEqual(calls, [`GET /calendar/busy?from=${encodeURIComponent(iso('2026-12-17T10:15'))}&to=${encodeURIComponent(iso('2026-12-18T15:15'))}`])
  // Nothing of the busy times themselves is handed to the AI.
  assert.doesNotMatch(JSON.stringify(out), /2026-12-17T01:00/)
})

test('times to propose: three, one a day, from the next business day, clear of busy times', async () => {
  const { access, calls } = accessWith(p => view(p, [['2026-12-17T00:00', '2026-12-18T00:00']], { companyHolidays: ['2026-12-21'] }))
  const out = await run(access, {})
  assert.deepEqual(out.proposals.map((p: { label: string }) => p.label), ['12/18（金）09:00〜09:30', '12/22（火）09:00〜09:30', '12/23（水）09:00〜09:30'])
  assert.equal(calls.length, 1)
  assert.match(calls[0], /^GET \/calendar\/busy\?from=/)
})

test('a calendar that cannot be read never yields a time: read false with fixed words', async () => {
  for (const answer of [
    (p: string) => view(p, [], { reason: 'not-connected' }),
    (p: string) => view(p, [], { reason: 'unavailable' }),
    () => ({ busy: 'nope' }),
    () => new RecordsApiError('NOT_IN_STEP', 'server text that must not show'),
    () => new Error('offline'),
  ]) {
    const { access } = accessWith(answer)
    for (const input of [{}, { candidates: [{ date: '2026-12-17', start: '10:00' }] }]) {
      const out = await run(access, input)
      assert.equal(out.read, false)
      assert.equal(out.chosen, undefined)
      assert.equal(out.proposals, undefined)
      assert.match(out.error, /要確認：日程/)
      assert.doesNotMatch(out.error, /server text/)
    }
  }
})

test('a candidate outside the span the server read is never called free', async () => {
  // The server answers a narrower span than asked: the later candidate was not read.
  const { access } = accessWith(() => ({ from: iso('2026-12-17T09:00'), to: iso('2026-12-17T12:00'), timeZone: 'Asia/Tokyo', busy: [], companyHolidays: [], reason: null }))
  const out = await run(access, { candidates: [{ date: '2026-12-17', start: '10:00' }, { date: '2026-12-18', start: '10:00' }] })
  assert.equal(out.chosen.date, '2026-12-17')
  assert.equal(out.candidates[1].free, false)
})

test('a malformed answer — span not instants or reversed, a busy time reversed, an unknown zone — is no answer; a candidate begun during the read is past', async () => {
  for (const bad of [
    (p: string) => ({ ...view(p, []), from: 'soon' }),
    (p: string) => ({ ...view(p, []), from: iso('2026-12-20T00:00'), to: iso('2026-12-17T00:00') }),
    (p: string) => view(p, [['2026-12-17T11:00', '2026-12-17T10:00']]),
    (p: string) => ({ ...view(p, []), timeZone: 'Mars/Olympus' }),
    // A busy time without its zone (read in this PC's time it could miss the taken hour).
    (p: string) => { const v = view(p, [['2026-12-17T10:00', '2026-12-17T11:00']]); return { ...v, busy: v.busy.map(b => ({ start: b.start.replace(/Z$|[+-]\d\d:\d\d$/, ''), end: b.end.replace(/Z$|[+-]\d\d:\d\d$/, '') })) } },
  ]) {
    const { access } = accessWith(bad)
    const out = await run(access, { candidates: [{ date: '2026-12-17', start: '10:00' }] })
    assert.equal(out.read, false)
    assert.equal(out.chosen, undefined)
  }
  // The clock moves past 10:00 while the calendar is read.
  let t = Date.parse('2026-12-17T09:59:59+09:00')
  const access = { scope: 'read', async call(_m: string, p: string) { t += 3000; return view(p, []) } } as unknown as RecordTurnAccess
  const out = JSON.parse(await createFreeSlotsTools(access, undefined, { now: () => t }).execute('calendar_free_slots', { candidates: [{ date: '2026-12-17', start: '10:00' }, { date: '2026-12-17', start: '11:00' }] }))
  assert.equal(out.chosen.start, '11:00')
})

test('a candidate that could not be checked is not called taken: the AI is told to ask again for it', async () => {
  const { access } = accessWith(p => view(p, [['2026-12-17T09:00', '2026-12-17T12:00']]))
  const out = await run(access, { candidates: [{ date: '2026-12-17', start: '10:00' }, { date: '2027-03-01', start: '10:00' }] })
  assert.equal(out.chosen, null)
  assert.match(out.note, /もう一度呼んで/)
})

test('input: other keys, a person or a calendar, too many candidates are refused before any request', async () => {
  const { access, calls } = accessWith(p => view(p, []))
  for (const input of [{ calendarId: 'boss@x' }, { candidates: [{ date: '2026-12-17', start: '10:00', who: 'x' }] },
    { candidates: Array.from({ length: 11 }, () => ({ date: '2026-12-17', start: '10:00' })) }, { durationMinutes: 600 },
    { candidates: [{ date: '2026-12-17', start: '10:00' }], durationMinutes: 30 }]) {
    const out = await run(access, input)
    assert.ok(out.error, JSON.stringify(input))
  }
  assert.equal(calls.length, 0)
  // Every candidate already past: nothing to read, nothing chosen.
  const past = await run(access, { candidates: [{ date: '2026-12-15', start: '10:00' }] })
  assert.equal(past.chosen, null)
  assert.equal(calls.length, 0)
})

test('candidates all past or unreadable are never told as 「こちらの都合が合わない」 (audit H06): the date stays 要確認', async () => {
  const { access, calls } = accessWith(p => view(p, []))
  const out = await run(access, { candidates: [
    { date: '2026-12-15', start: '14:00', end: '15:00' }, // past
    { date: '2026-12-40', start: '10:00', end: '11:00' }, // not a date
  ] })
  assert.equal(calls.length, 0)
  assert.equal(out.chosen, null)
  assert.equal(out.outcome, 'unreadable')
  assert.doesNotMatch(out.note, /都合が合わない/)
  assert.match(out.note, /要確認：日程/)
})

test('a candidate really taken (busy) says our side does not fit', async () => {
  const { access } = accessWith(p => view(p, [['2026-12-17T10:00', '2026-12-17T11:00']]))
  const out = await run(access, { candidates: [{ date: '2026-12-17', start: '10:00', end: '10:30' }, { date: '2026-12-15', start: '10:00', end: '10:30' }] })
  assert.equal(out.outcome, 'taken')
  assert.match(out.note, /都合が合わない/)
})
