// 見守り on this PC (features/reminders/watch.ts): made from one request with no press, looked at when the server says it
// is time, and nothing is ever said to be done that was not read. Made-up names.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWatchDesk, WATCH_DESK_WORDS as W, WATCH_LOOKS, type WatchAsk } from '../electron/features/reminders/watch'
import { createWatchHttp, watchViewOf, type WatchHttp, type WatchView } from '../electron/features/reminders/watch-api'
import { WATCH_REFUSALS, type WatchSeen } from '../../shared/core/site-watches'
import { readRecordReminderAct, readReminderCardAct } from '../shared/reminder-views'

const NOW = Date.parse('2027-01-04T10:00:00+09:00')
const ASK: WatchAsk = { what: 'A社の7月分の入金', until: '入金済になった', site: 'ledger.example', find: ['A社', '7月'], due: '2027-07-31' }
type Found = { kind: 'read'; seen: Exclude<WatchSeen, { is: 'unsure' }> } | { kind: 'unsure' } | { kind: 'not-looked'; why: 'need-login' | 'window-open' | 'busy' | 'not-allowed'; unopened?: true }

function world(found: Found = { kind: 'read', seen: { is: 'not_yet' } }) {
  const now = { found, at: NOW, me: 'me' as string | null, may: true, list: true }
  const begun: number[] = [], made: string[] = [], answers: WatchSeen[] = [], searches: boolean[] = [], told: string[] = [], kept: WatchView[] = []
  const view = (id: string, recordId: string, p: { title: string; until: string; site: string; keys: string[]; due: string | null }): WatchView => ({
    id, recordId, title: p.title, until: p.until, site: p.site, keys: p.keys, due: p.due, checkedAt: null, state: null, said: null, nextAt: new Date(now.at).toISOString(), endedAt: null, endReason: null,
  })
  const http: WatchHttp = {
    list: async () => (now.list ? { ok: true, value: kept.map(w => ({ ...w })) } : { ok: false, code: 'NOT_THERE', say: null }),
    register: async (_c, { plan }) => { const w = view(`w${kept.length + 1}`, plan.recordId, plan); kept.push(w); return { ok: true, value: w } },
    stop: async (_c, id) => ({ ok: true, value: kept.find(w => w.id === id)! }),
    begin: async () => { begun.push(1); return 'look-1' },
    answer: async (_c, id, _l, seen) => { answers.push(seen); kept.find(w => w.id === id)!.nextAt = new Date(now.at + 86_400_000).toISOString(); return true },
  }
  const desk = createWatchDesk({
    http, userId: () => now.me, now: () => now.at, changed: () => {}, mayRun: async () => now.may, tell: (_c, _w, words) => { told.push(words) },
    records: { createTask: async (_c, input) => { made.push(input.title); return { ok: true, value: { record: { id: `task-${made.length}` } } } } },
    search: { able: () => true, find: async ask => { searches.push(ask.asked); return now.found as never } },
  })
  const start = (ask: Partial<WatchAsk> = {}) => desk.start('co', { ...ASK, ...ask }, new AbortController().signal)
  return { desk, start, now, begun, made, answers, searches, told, kept }
}

test('one request starts it with no press, and what was just read is the first look’s answer', async () => {
  const w = world()
  const got = await w.start()
  assert.ok('recordId' in got, got.say)
  assert.equal(got.say, '見守りを始めました。「入金済になった」になったら知らせます。期限は7/31（土）で、過ぎた時も知らせます。1日1回、このパソコンで ACB が開いている間に見に行きます。誰にも何も送りません。')
  assert.deepEqual([w.made, w.answers, w.searches], [['A社の7月分の入金'], [{ is: 'not_yet' }], [true]])
})

test('not read is started as unsure and said so, never as done', async () => {
  const w = world({ kind: 'unsure' })
  const got = await w.start()
  assert.ok(got.say.endsWith(W.unsureNow(ASK.find)), got.say)
  assert.deepEqual(w.answers, [{ is: 'unsure' }])
})

test('what cannot or need not be watched makes no やること', async () => {
  for (const [found, say] of [
    [{ kind: 'read', seen: { is: 'done' } }, W.already],
    [{ kind: 'not-looked', why: 'need-login' }, W.needLogin], [{ kind: 'not-looked', why: 'busy', unopened: true }, W.busy], [{ kind: 'not-looked', why: 'busy' }, W.notRead], [{ kind: 'not-looked', why: 'not-allowed' }, W.notAllowed],
  ] as Array<[Found, string]>) {
    const w = world(found)
    assert.deepEqual(await w.start(), { say })
    assert.deepEqual([w.made, w.kept], [[], []], say)
  }
  const old = world()
  old.now.list = false
  assert.deepEqual(await old.start(), { say: W.oldServer })
  // Reminders are still listed and shown there: such a server has no watch, which is not 「could not be read」.
  assert.deepEqual((await old.desk.items('co'))?.items, [])
  const twice = world()
  await twice.start()
  assert.deepEqual(await twice.start({ find: ['7月', 'A社'] }), { say: WATCH_REFUSALS.same_thing })
  assert.deepEqual([twice.made.length, twice.searches.length], [1, 1])
  const past = world()
  assert.match((await past.start({ due: '2027-01-03' })).say, /期限は/)
  assert.deepEqual(past.searches, [])
})

test('looked at when it is time, with nobody asking; only by the one who asked, and only while AI may run', async () => {
  const w = world()
  await w.start()
  w.desk.know('co')
  w.desk.halt()
  await w.desk.tick()
  assert.equal(w.answers.length, 1, 'not yet time')
  w.now.at += 2 * 86_400_000
  w.now.may = false
  await w.desk.tick()
  assert.equal(w.answers.length, 1, 'AI may not run')
  w.now.may = true
  w.now.found = { kind: 'read', seen: { is: 'done' } }
  w.now.at += 60 * 60_000
  await w.desk.tick()
  assert.deepEqual([w.answers.at(-1), w.searches.at(-1)], [{ is: 'done' }, false])
  w.now.me = null
  w.now.at += 10 * 86_400_000
  await w.desk.tick()
  assert.equal(w.answers.length, 2)
})

test('a login found missing answers nothing and is told once; a window the member has open is tried at the next tick', async () => {
  const w = world()
  await w.start()
  w.desk.know('co')
  w.desk.halt()
  w.now.at += 2 * 86_400_000
  w.now.found = { kind: 'not-looked', why: 'window-open', unopened: true }
  await w.desk.tick()
  await w.desk.tick()
  assert.deepEqual([w.searches.length, w.told], [3, []])
  w.now.found = { kind: 'not-looked', why: 'need-login' }
  await w.desk.tick()
  await w.desk.tick()
  w.now.at += 2 * 60 * 60_000
  await w.desk.tick()
  assert.deepEqual([w.searches.length, w.told, w.answers.length], [5, [W.tellLogin], 1])
})

test('a run turned down after it was asked waits its turn, and no look is begun by a PC that read nothing', async () => {
  const w = world()
  await w.start()
  w.desk.know('co')
  w.desk.halt()
  w.now.at += 2 * 86_400_000
  w.now.found = { kind: 'not-looked', why: 'busy' }
  await w.desk.tick()
  w.now.at += WATCH_LOOKS.tickMs
  await w.desk.tick()
  assert.deepEqual([w.searches.length, w.begun.length, w.answers.length], [2, 1, 1])
  w.now.at += WATCH_LOOKS.againMs
  await w.desk.tick()
  assert.equal(w.searches.length, 3)
})

test('signed out while it reads: nothing of the one before is answered', async () => {
  const w = world()
  await w.start()
  w.desk.know('co')
  w.desk.halt()
  w.now.at += 2 * 86_400_000
  Object.defineProperty(w.now, 'found', { get: () => { w.desk.forget(); return { kind: 'read', seen: { is: 'done' } } } })
  await w.desk.tick()
  assert.deepEqual([w.searches.length, w.begun.length, w.answers.length], [2, 1, 1])
})

test('a server released before 見守り answers 404 with its own not-found body: it has no such door, and nothing else is read that way', async () => {
  const answering = (status: number, body: unknown) => createWatchHttp({ baseUrl: () => 'http://server.test', cookies: () => ['s=1'], fetch: async () => new Response(JSON.stringify(body), { status }) })
  // server/src/app.ts NOT_FOUND, as it is sent.
  assert.deepEqual(await answering(404, { error: 'Not found', code: 'NOT_FOUND' }).list('co'), { ok: false, code: 'NOT_THERE', say: null })
  assert.equal(((await answering(404, { error: 'x', code: 'WATCH_NOT_FOUND' }).stop('co', 'w')) as { code: string }).code, 'WATCH_NOT_FOUND')
  assert.equal(((await answering(500, {}).list('co')) as { code: string | null }).code, null)
})

test('a view of a shape it does not know is left out, and ［見守りをやめる］ is a press of its own', () => {
  assert.equal(watchViewOf({ id: 'w', recordId: 'r' }), null)
  assert.equal(watchViewOf({ kind: 'turn', id: 'w', recordId: 'r' }), null)
  assert.deepEqual(readRecordReminderAct({ do: 'unwatch', id: 'w-1' }), { do: 'unwatch', id: 'w-1' })
  assert.equal(readReminderCardAct({ do: 'unwatch', id: 'w-1' }), null)
})
