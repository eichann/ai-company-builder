/**
 * Looks at the times of an entrusted 催促 (electron/features/browser/reminder-looks.ts): only the member's own, only when a look
 * can say something, what is not certain never told as waiting, and the site's open window waited out and then said.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createReminderLooks, entrustedReminderOf, REMINDER_LOOK_WORDS, reminderLooksHttp, standingOf, type EntrustedReminder, type ReminderLooksDeps, type Standing } from '../electron/features/browser/reminder-looks'
import type { SeenOutcome } from '../shared/seen-on-site'

const T0 = Date.parse('2026-12-28T00:00:00Z'), MIN = 60_000, HOUR = 60 * MIN
const SEARCHED = 'sha256:searched'
const shown = { value: 'waiting', valueLabel: '待ち', number: 'R-7', site: 'site.example', at: '', how: { where: 'list' as const, headings: { state: '状態', number: '番号' }, address: '/list' } }
const now1 = [{ number: null, step: '2次', people: null }]
const WAITS: SeenOutcome = { kind: 'kept', ...shown, means: 'waiting', turn: { is: 'read', now: now1, route: null } }
const UNCONFIRMED: SeenOutcome = { kind: 'unsure', why: 'not-confirmed', line: null }
const OPEN: SeenOutcome = { kind: 'not-looked', why: 'window-open' }

function world(over: Partial<EntrustedReminder> = {}) {
  const w = {
    clock: T0, user: 'u1' as string | null, may: true, seen: WAITS as SeenOutcome, ends: false, again: false, noAnswer: false, during: () => {},
    looks: [] as string[], answers: [] as Array<{ subject: string; standing: Standing }>, told: [] as string[], taken: 0, lists: 0, begun: 0,
    reminders: [{ id: 'm1', recordId: 'r1', subject: 'R-7', subjectIn: 'no', title: '見本', ended: false, lastLookAt: T0, rounds: [{ round: 1, from: T0 + HOUR, until: T0 + 2 * HOUR, over: false }], ...over }] as EntrustedReminder[] | null,
  }
  const deps: ReminderLooksDeps = {
    api: {
      list: async () => { w.lists++; return structuredClone(w.reminders) },
      begin: async () => `look-${++w.begun}`,
      answer: async (_c, _id, _look, body) => { w.answers.push(body); return w.noAnswer ? null : w.ends ? 'ended' : w.again ? 'again' : 'taken' },
    },
    look: async ask => { w.looks.push(`${ask.recordId} ${ask.waitsBy} ${ask.person}`); w.during(); return w.seen },
    mayRun: async () => w.may, userId: () => w.user, tell: (_c, _r, words) => { w.told.push(words) }, seen: () => { w.taken++ }, now: () => w.clock,
  }
  const looks = createReminderLooks(deps)
  looks.know('co')
  const at = async (ms: number) => { w.clock = T0 + ms; await looks.tick() }
  return { w, looks, at, stop: () => looks.stop() }
}

test('in a round it looks once, answers what was read with the number off the page, and not again in that round', async t => {
  const { w, at, stop } = world()
  t.after(stop)
  await at(0)
  assert.deepEqual(w.looks, [], 'before the time')
  await at(HOUR)
  await at(HOUR + 15 * MIN)
  assert.deepEqual(w.looks, ['r1 no false'], 'nobody is there to press')
  assert.deepEqual(w.answers, [{ subject: 'R-7', standing: { is: 'waiting', turn: { is: 'read', now: now1, route: null } } }])
})

test('nothing certain is never told as waiting', () => {
  const of = (r: SeenOutcome) => standingOf(r).standing
  assert.deepEqual(of({ kind: 'kept', ...shown, valueLabel: '承認', means: 'done', turn: null }), { is: 'done', said: '承認' })
  assert.deepEqual(of({ kind: 'kept', ...shown, valueLabel: 'あ'.repeat(41), means: 'done', turn: null }), { is: 'done' }, 'a word the server would refuse costs the word alone, not the end')
  assert.deepEqual(of({ kind: 'kept', ...shown, means: 'waiting', turn: null }), { is: 'waiting', turn: { is: 'unread' } })
  const route = [{ number: 1, step: '1次' }, { number: 2, step: '2次' }]
  assert.deepEqual(of({ ...WAITS, turn: { is: 'read', now: now1, route } } as SeenOutcome), { is: 'waiting', turn: { is: 'read', now: now1, route } }, 'the steps of its table go with it')
  assert.deepEqual(of({ kind: 'not-looked', why: 'not-found' }), { is: 'not_found' })
  for (const r of [
    { kind: 'kept', ...shown, means: null, turn: null }, { kind: 'to-confirm', id: 'x', line: '', pictures: [], ...shown, means: 'waiting', turn: null }, { kind: 'unsure', why: 'several', line: null },
    UNCONFIRMED, { kind: 'not-looked', why: 'cannot-see' }, { kind: 'changed' }, { kind: 'unknown' }, { kind: 'not-kept', why: 'refused' },
  ] as SeenOutcome[]) assert.deepEqual(of(r), { is: 'unsure' }, r.kind)
})

for (const [why, looked] of [['interrupted', 3], ['busy', 5]] as const) test(`a look that came to nothing (${why}) is not answered, and tried again ${why === 'busy' ? 'at the next tick' : 'after ten minutes: a slow site is not opened every minute'}`, async t => {
  const { w, at, stop } = world()
  t.after(stop)
  w.seen = { kind: 'not-looked', why }
  for (const m of [0, 5, 10, 19, 20]) await at(HOUR + m * MIN)
  assert.deepEqual([w.looks.length, w.answers.length], [looked, 0])
})

test('what could not be read is tried again within the round, every ten minutes', async t => {
  const { w, at, stop } = world()
  t.after(stop)
  w.seen = { kind: 'unsure', why: 'several', line: null }
  for (const m of [0, 5, 10, 19, 20]) await at(HOUR + m * MIN)
  assert.equal(w.looks.length, 3)
  assert.ok(w.answers.every(a => a.standing.is === 'unsure'))
})

test('read for certain but held for what may be gone in a while: looked at again within the round, every ten minutes, until it is taken', async t => {
  const { w, at, stop } = world()
  t.after(stop)
  w.again = true
  for (const m of [0, 5, 10]) await at(HOUR + m * MIN)
  assert.equal(w.looks.length, 2)
  w.again = false
  for (const m of [20, 30, 40]) await at(HOUR + m * MIN)
  assert.equal(w.looks.length, 3)
  // Between rounds nothing is sent anyway: still once a day.
  const between = world({ rounds: [], lastLookAt: null })
  t.after(between.stop)
  between.w.again = true
  for (const h of [0, 1, 2, 12]) await between.at(h * HOUR)
  assert.equal(between.w.looks.length, 1)
})

test('it waits, but whose turn it is could not be read: looked at again within the round, until it is read', async t => {
  const { w, at, stop } = world()
  t.after(stop)
  w.seen = { ...WAITS, turn: { is: 'unread' } }
  for (const m of [0, 5, 10]) await at(HOUR + m * MIN)
  assert.equal(w.looks.length, 2)
  w.seen = WAITS
  for (const m of [20, 30, 40]) await at(HOUR + m * MIN)
  assert.equal(w.looks.length, 3)
})

test('while the site\'s window is open nothing is answered; closed, it looks; open to the end, the member is told once', async t => {
  const a = world(), b = world()
  t.after(() => { a.stop(); b.stop() })
  a.w.seen = b.w.seen = OPEN
  for (const m of [0, 1, 2]) await a.at(HOUR + m * MIN)
  assert.deepEqual([a.w.looks.length, a.w.answers.length, a.w.told], [3, 0, []])
  a.w.seen = WAITS
  await a.at(HOUR + 3 * MIN)
  assert.equal(a.w.answers.length, 1)
  await a.at(2 * HOUR)
  assert.deepEqual(a.w.told, [])
  await b.at(HOUR + 59 * MIN)
  await b.at(2 * HOUR)
  await b.at(2 * HOUR + MIN)
  assert.deepEqual(b.w.told, [REMINDER_LOOK_WORDS.windowOpen])
})

test('a login that ran out and a place nobody confirmed are each told once, with what to do', async t => {
  for (const [seen, words] of [[{ kind: 'not-looked', why: 'need-login' }, REMINDER_LOOK_WORDS.needLogin], [UNCONFIRMED, REMINDER_LOOK_WORDS.notConfirmed]] as const) {
    const { w, at, stop } = world()
    t.after(stop)
    w.seen = seen
    for (const m of [0, 10, 20]) await at(HOUR + m * MIN)
    assert.deepEqual(w.told, [words])
  }
})

test('a place confirmed meanwhile: read again in the same round; in the way another time, it is said again', async t => {
  const { w, at, stop } = world({ rounds: [1, 3].map((h, i) => ({ round: i + 1, from: T0 + h * HOUR, until: T0 + (h + 1) * HOUR, over: false })) })
  t.after(stop)
  w.seen = UNCONFIRMED
  await at(HOUR)
  w.seen = WAITS
  await at(HOUR + 10 * MIN)
  assert.deepEqual(w.answers.map(a => a.standing.is), ['unsure', 'waiting'])
  w.seen = UNCONFIRMED
  await at(3 * HOUR)
  assert.deepEqual(w.told, [REMINDER_LOOK_WORDS.notConfirmed, REMINDER_LOOK_WORDS.notConfirmed])
})

test('between rounds it looks once a day, and at once when it was never seen', async t => {
  const { w, at, stop } = world({ lastLookAt: null, rounds: [{ round: 1, from: T0 + 90 * HOUR, until: T0 + 91 * HOUR, over: false }] })
  t.after(stop)
  await at(0)
  assert.equal(w.looks.length, 1)
  w.reminders![0].lastLookAt = T0
  await at(10 * HOUR)
  assert.equal(w.looks.length, 1)
  await at(24 * HOUR)
  assert.equal(w.looks.length, 2)
})

test('not looked at: ended, without its number, the company\'s switches not confirmed, a round that is over', async t => {
  for (const over of [{ ended: true }, { subject: null }, { subjectIn: null }, { rounds: [{ round: 1, from: T0 + HOUR, until: T0 + 2 * HOUR, over: true }] }]) {
    const { w, at, stop } = world(over)
    t.after(stop)
    await at(HOUR)
    assert.deepEqual([w.looks.length, w.begun], [0, 0], JSON.stringify(over))
  }
  const { w, at, stop } = world()
  t.after(stop)
  w.may = false
  await at(HOUR)
  assert.equal(w.looks.length, 0)
})

test('ended by the server: not looked at again; one entrusted here is read at the next tick', async t => {
  const { w, at, stop, looks } = world({ rounds: [{ round: 1, from: T0, until: T0 + HOUR, over: false }, { round: 2, from: T0 + 2 * HOUR, until: T0 + 3 * HOUR, over: false }] })
  t.after(stop)
  w.ends = true
  await at(0)
  w.reminders![0].ended = true
  await at(2 * HOUR)
  assert.equal(w.looks.length, 1)
  const lists = w.lists
  await at(2 * HOUR + MIN)
  assert.equal(w.lists, lists, 'nothing in force: read seldom')
  looks.changed('co')
  await at(2 * HOUR + 2 * MIN)
  assert.equal(w.lists, lists + 1)
})

test('signed out or another person during a look: nothing is answered or told, and theirs begins anew', async t => {
  const { w, at, stop } = world()
  t.after(stop)
  w.during = () => { w.user = 'u2' }
  w.seen = { kind: 'not-looked', why: 'need-login' }
  await at(HOUR)
  assert.deepEqual([w.answers, w.told], [[], []])
  w.user = null
  const { lists } = w
  await at(HOUR + MIN)
  assert.equal(w.lists, lists)
})

test('a look that took longer than an answer is good for is not answered', async t => {
  const { w, at, stop } = world()
  t.after(stop)
  w.during = () => { w.clock += 11 * MIN }
  await at(HOUR)
  assert.equal(w.answers.length, 0)
})

test('a search that keeps taking longer than its answer is good for is counted all the same: two in a round, not round and round', async t => {
  const { w, deps } = searched()
  let searches = 0
  const looks = createReminderLooks({ ...deps, own: async () => ({ reading: SEARCHED, look: async () => { searches++; w.clock += 11 * MIN; return { kind: 'searched', standing: { is: 'unsure' }, askedBy: null } } }) })
  t.after(() => looks.stop())
  looks.know('co')
  w.clock = T0 + HOUR
  for (let i = 0; i < 12; i++) { await looks.tick(); w.clock += MIN }
  assert.deepEqual([searches, w.answers.length], [2, 0])
})

test('the routes: the member\'s session, an older server has none, and a reminder that cannot be read is left out', async () => {
  const asked: string[] = []
  const http = (status: number, data: unknown) => reminderLooksHttp({
    baseUrl: () => 'https://acb.example/', cookies: () => ['s=1'],
    fetch: (async (url: string, init: RequestInit) => { asked.push(`${init.method} ${url} ${(init.headers as Record<string, string>).Cookie}`); return new Response(JSON.stringify({ data }), { status }) }) as unknown as typeof fetch,
  })
  assert.deepEqual(await http(404, null).list('co'), [])
  assert.equal(await http(500, null).list('co'), null)
  const whole = { id: 'm1', recordId: 'r1', subject: 'R-7', content: { title: '見本', subjectIn: 'no' }, rounds: [{ round: 1, from: '2026-12-28T01:00:00Z', until: '2026-12-28T02:00:00Z', state: 'waiting' }], lastLookAt: null, endedAt: null }
  assert.deepEqual(await http(200, { reminders: [whole, { id: 'x' }] }).list('co'), [entrustedReminderOf(whole)])
  assert.equal(await http(200, { lookId: 'l1' }).begin('co', 'm1'), 'l1')
  for (const [data, is] of [[{ is: 'sends' }, 'taken'], [{ is: 'sends', sends: [{ to: 'a', state: 'unknown' }], held: [{ to: 'b', why: 'unavailable' }] }, 'taken'], [{ is: 'held' }, 'taken'],
    ...['stale', 'cannot_check', 'unavailable', 'not_now'].map(why => [{ is: 'held', why }, 'again'] as const),
    ...['day_off', 'not_asked', 'just_began', 'too_soon', 'enough', 'quiet', 'destination_changed', 'other_subject', 'not_found', 'a newer word'].map(why => [{ is: 'held', why }, 'taken'] as const),
    [{ is: 'ended' }, 'ended'], [{}, null]] as const) assert.equal(await http(200, data).answer('co', 'm1', 'l1', { subject: 'R-7', standing: { is: 'unsure' } }), is)
  assert.equal(asked.at(-1), 'POST https://acb.example/api/companies/co/entrusted-reminders/m1/looks/l1/answer s=1')
})

test('the screens are told when the server took what was seen, and not when no answer came', async t => {
  for (const [noAnswer, taken] of [[false, 1], [true, 0]] as const) {
    const { w, at, stop } = world()
    t.after(stop)
    w.noAnswer = noAnswer
    await at(HOUR)
    assert.deepEqual([w.answers.length, w.taken], [1, taken])
  }
})

test('one pinned to the member\'s own way of reading is looked at without a field of its record, and its fingerprint goes with the start and the answer', async t => {
  const said: Array<string | undefined> = []
  const answers: Array<string | undefined> = []
  const own: EntrustedReminder = { id: 'm1', recordId: 'r1', subject: 'R-7', subjectIn: null, reading: 'sha256:pinned', title: '見本', ended: false, lastLookAt: T0, rounds: [{ round: 1, from: T0 + HOUR, until: T0 + 2 * HOUR, over: false }] }
  let clock = T0
  const looks = createReminderLooks({
    api: { list: async () => [structuredClone(own)], begin: async (_c, _id, reading) => { said.push(reading); return 'look-1' }, answer: async (_c, _id, _l, body) => { answers.push(body.reading); return 'taken' } },
    look: async () => { throw new Error('the record type says nothing of it') },
    own: async (_c, of) => ({ reading: of.reading, look: async () => WAITS }),
    mayRun: async () => true, userId: () => 'u1', tell: () => {}, now: () => clock,
  })
  t.after(() => looks.stop())
  looks.know('co')
  clock = T0 + HOUR
  await looks.tick()
  assert.deepEqual([said, answers], [['sha256:pinned'], ['sha256:pinned']])
})

test('one that searches says who asked, runs at most two searches in a round, and one read another way is not looked at', async t => {
  const { w, deps } = searched()
  const looks = createReminderLooks(deps)
  t.after(() => looks.stop())
  looks.know('co')
  for (let i = 0; i < 6; i++) { w.clock = T0 + HOUR + i * 10 * MIN; await looks.tick() }
  assert.deepEqual(w.answers, Array(2).fill({ subject: 'R-7', standing: { is: 'unsure' }, askedBy: null, reading: SEARCHED }))
  const old = searched()
  const other = createReminderLooks({ ...old.deps, own: async () => null })
  t.after(() => other.stop())
  other.know('co')
  old.w.clock = T0 + HOUR
  await other.tick()
  await other.tick()
  assert.deepEqual([old.w.answers, old.w.page, old.w.told], [[], 0, [REMINDER_LOOK_WORDS.oldReading]])
  // A newer app may have entrusted it: stopping it is not the first thing to do.
  assert.match(old.w.told[0], /^この催促は、このパソコンの ACB では見に行けません。ACB が最新の版かを確かめてください。/)
})

test('a search kept from the page by a login does not use up the round', async t => {
  const { w, deps } = searched()
  let login = true
  const looks = createReminderLooks({ ...deps, own: async () => ({ reading: SEARCHED, look: async () => (login ? { kind: 'not-looked', why: 'need-login' } : { kind: 'searched', standing: { is: 'done' }, askedBy: null }) }) })
  t.after(() => looks.stop())
  looks.know('co')
  for (let i = 0; i < 4; i++) { w.clock = T0 + HOUR + i * 10 * MIN; await looks.tick() }
  login = false
  w.clock = T0 + HOUR + 40 * MIN
  await looks.tick()
  assert.deepEqual((w.answers.at(-1) as { standing: unknown }).standing, { is: 'done' })
})

function searched() {
  const w = { clock: T0, answers: [] as unknown[], page: 0, told: [] as string[] }
  const deps: ReminderLooksDeps = {
    api: {
      list: async () => [{ id: 'm1', recordId: 'r1', subject: 'R-7', subjectIn: null, reading: SEARCHED, site: 'site.example', title: '見本', ended: false, lastLookAt: T0, rounds: [{ round: 1, from: T0 + HOUR, until: T0 + 3 * HOUR, over: false }] }],
      begin: async () => 'look-1', answer: async (_c, _id, _l, body) => { w.answers.push(body); return 'taken' },
    },
    own: async () => ({ reading: SEARCHED, look: async () => ({ kind: 'searched', standing: { is: 'unsure' }, askedBy: null }) }),
    look: async () => { w.page++; return WAITS }, mayRun: async () => true, userId: () => 'u1', tell: (_c, _r, words) => { w.told.push(words) }, now: () => w.clock,
  }
  return { w, deps }
}
