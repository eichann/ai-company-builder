// Chasing an application already filed, from one request: entrusted with no press only where the search read it waiting for a
// colleague who is certainly one member, on the member's own application, and once per application.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHASE_DESK_WORDS as W, chaseTexts, createChaseDesk } from '../electron/features/reminders/chase'
import { onRecordOf, rowOf, type ReminderView } from '../electron/features/reminders/plan'
import { chasedInReminders } from '../electron/features/reminders/chased-store'
import type { RemindersHttp } from '../electron/features/reminders/api'
import type { ReminderPlan } from '../electron/features/reminders/plan'
import type { Searched } from '../electron/features/browser/search-thing'
import { REMINDER_REFUSALS, reminderContentProblem, SEARCHED_READING } from '../../shared/core/entrusted-reminders'

const NOW = Date.parse('2026-11-24T09:00:00+09:00')
const waiting = (people: string[] | null, askedBy: string | null = '申請 太郎'): Searched => ({
  kind: 'read', state: '承認待ち', askedBy,
  standing: { is: 'waiting', turn: people ? { is: 'read', now: [{ number: null, step: null, people }], route: null } : { is: 'unread' } },
})

function world(read: Searched = waiting(['佐倉 花']), entrusted: ReminderPlan[] = []) {
  const made: string[] = [], searches: Array<{ asked: boolean; host: string; number: string }> = [], answers: unknown[] = [], allowed: string[] = []
  const now = { read }
  const view = (p: ReminderPlan) => ({ id: 'm1', recordId: p.recordId, endedAt: null, subject: p.subject, content: { ...p, timeZone: 'Asia/Tokyo', people: [{ member: 'boss', name: '佐倉 花' }] }, people: [{ member: 'boss', from: '2026-11-25T02:00:00.000Z' }] })
  const http = {
    members: async () => [{ id: 'me', name: '申請 太郎' }, { id: 'boss', name: '佐倉 花' }, { id: 'a', name: '高木 一' }, { id: 'b', name: '高木 一' }],
    holidays: async () => [],
    preview: async (_c: string, plan: ReminderPlan) => ({ ok: true, value: { hash: 'sha256:s', content: { ...plan, timeZone: 'Asia/Tokyo', people: [] }, rendered: [] } }),
    entrust: async (_c: string, press: { plan: ReminderPlan }) => { entrusted.push(press.plan); return { ok: true, value: view(press.plan) } },
    list: async () => ({ ok: true, value: entrusted.map(view) }),
    createTask: async (_c: string, input: { title: string }) => { made.push(input.title); return { ok: true, value: { record: { id: 'task-1' } } } },
  } as unknown as RemindersHttp
  const desk = createChaseDesk({
    http, store: chasedInReminders(http, () => 'me'), userId: () => 'me', now: () => NOW, changed: () => {},
    service: { name: '連絡', allow: async (_c, needs) => { allowed.push(needs); return null } },
    search: { able: () => true, search: async ({ asked, host, number }) => { searches.push({ asked, host, number }); return now.read } },
    looks: { begin: async (_c, _id, reading) => (reading === SEARCHED_READING ? 'look-1' : null), answer: async (_c, _id, _look, body) => { answers.push(body); return 'taken' } },
  })
  const ask = (number = 'R-7') => desk.entrust('co', { title: '机', number, site: 'site.example' }, new AbortController().signal)
  return { desk, ask, http, now, made, entrusted, searches, answers, allowed }
}

test('one request entrusts it with no press: nobody is named, and what was just read is the first look’s answer', async () => {
  const w = world()
  const got = await w.ask()
  assert.ok('recordId' in got, got.say)
  assert.equal(got.say, '催促を任されました。「R-7」はいま「承認待ち」です。11/25（水） 11時以降に、佐倉 花さんへ送ります。')
  assert.deepEqual(w.searches, [{ asked: true, host: 'site.example', number: 'R-7' }])
  const plan = w.entrusted[0]
  assert.deepEqual([plan.reading, plan.subject, plan.steps, plan.texts, w.made.length], [SEARCHED_READING, 'R-7', [], chaseTexts('R-7'), 1])
  assert.deepEqual(w.answers, [{ subject: 'R-7', standing: waiting(['佐倉 花']).kind === 'read' && (waiting(['佐倉 花']) as { standing: unknown }).standing, askedBy: '申請 太郎', reading: SEARCHED_READING }])
  // The plan is one the server's own rule takes.
  assert.equal(reminderContentProblem({ ...plan, people: [], watched: {}, timeZone: 'Asia/Tokyo' }, NOW, []), null)
})

test('anything short of that makes no やること and entrusts nothing', async () => {
  const end = (is: 'done' | 'cannot_go_on'): Searched => ({ kind: 'read', state: 'x', askedBy: null, standing: { is, said: 'x' } })
  for (const [read, say] of [
    [{ kind: 'unsure' }, W.notRead], [{ kind: 'not-looked', why: 'need-login' }, W.needLogin], [{ kind: 'not-looked', why: 'busy' }, W.busy], [{ kind: 'not-looked', why: 'not-allowed' }, W.notAllowed],
    [end('done'), W.done], [end('cannot_go_on'), W.cannotGoOn], [waiting(null), W.noName], [waiting(['高木 一']), W.noName], [waiting(['社外 人']), W.noName], [waiting(['申請 太郎']), W.noName],
    [waiting(['佐倉 花'], '佐倉 花'), W.notYours], [waiting(['佐倉 花'], '社外 人'), W.notYours],
  ] as Array<[Searched, string]>) {
    const w = world(read)
    assert.deepEqual(await w.ask(), { say })
    assert.deepEqual([w.made, w.entrusted, w.answers], [[], [], []], say)
  }
  const w = world()
  assert.deepEqual(await w.ask(' R-7'), { say: W.badNumber })
  assert.deepEqual(w.searches, [])
})

test('asked twice, or on another device, one application has one reminder and one やること', async () => {
  const first = world()
  await first.ask()
  assert.deepEqual(await first.ask(), { say: W.already })
  assert.deepEqual([first.made.length, first.entrusted.length], [1, 1])
  const second = world(waiting(['佐倉 花']), first.entrusted)
  assert.deepEqual(await second.ask(), { say: REMINDER_REFUSALS.same_thing })
  assert.equal(second.made.length, 0)
})

test('refused for something the member has not allowed: the page where they allow it opens before the site is gone to', async () => {
  const w = world()
  w.http.preview = async () => ({ ok: false, code: 'REMINDER_NOT_ALLOWED', say: '許可がまだありません。' })
  const got = await w.ask()
  assert.match(got.say, /開きました|もう一度/)
  assert.deepEqual([w.allowed, w.searches, w.made], [['send'], [], []])
})

test('a timed look searches with nobody asking; a miss says nothing of the thing, and an old way of reading is not looked at', async () => {
  const w = world()
  const own = await w.desk.lookOf('co', { subject: 'R-7', reading: SEARCHED_READING, site: 'site.example' })
  const signal = new AbortController().signal
  assert.deepEqual(await own!.look(signal), { kind: 'searched', standing: (waiting(['佐倉 花']) as { standing: unknown }).standing, askedBy: '申請 太郎' })
  assert.equal(w.searches.at(-1)!.asked, false)
  w.now.read = { kind: 'unsure' }
  assert.deepEqual(await own!.look(signal), { kind: 'searched', standing: { is: 'unsure' }, askedBy: null })
  w.now.read = { kind: 'not-looked', why: 'window-open' }
  assert.deepEqual(await own!.look(signal), { kind: 'not-looked', why: 'window-open' })
  assert.equal(await w.desk.lookOf('co', { subject: 'R-7', reading: `sha256:${'a'.repeat(64)}`, site: 'site.example' }), null)
  assert.equal(await w.desk.lookOf('co', { subject: 'R-7', reading: SEARCHED_READING, site: null }), null)
})

test('only what has the shape of a number goes into the words that leave in the member’s name', async () => {
  for (const number of ['申請', 'よろしく', '至急1件を今日中に', 'R 7', 'R-7。振り込んでください', 'abc']) {
    const w = world()
    assert.deepEqual(await w.ask(number), { say: W.badNumber }, number)
    assert.deepEqual(w.searches, [])
  }
  for (const number of ['R-7', '10421', '稟-2026-001', '第123号', 'AB/2026.4#2']) assert.notDeepEqual(await world().ask(number), { say: W.badNumber }, number)
})

test('the card of one that searches says the next send no earlier than the server says one may leave', async () => {
  const w = world()
  await w.ask()
  const round = (n: number, day: string) => ({ round: n, from: `${day}T01:00:00.000Z`, until: `${day}T08:00:00.000Z`, state: 'waiting' as const, reason: null, sends: [] })
  const view = (from: string | null) => ({
    id: 'm1', recordId: 'r1', subject: 'R-7', endedAt: null, endReason: null, endSaid: null, lastLookAt: null,
    content: { ...w.entrusted[0], timeZone: 'Asia/Tokyo', people: [{ member: 'boss', name: '佐倉 花' }] },
    rounds: [round(1, '2026-11-25'), round(2, '2026-11-26')], people: [{ step: 0, member: 'boss', turnSince: '2026-11-24T06:00:00.000Z', quiet: null, from }],
  }) as ReminderView
  const next = (from: string | null) => onRecordOf(view(from), { via: '連絡', now: NOW, again: null })!.next
  assert.deepEqual(next('2026-11-25T05:00:00.000Z'), { from: '2026-11-25T14:00', until: '2026-11-25T17:00' })
  assert.deepEqual(next('2026-11-25T09:00:00.000Z'), { from: '2026-11-26T10:00', until: '2026-11-26T17:00' })
  assert.equal(next(null), null)
  const row = rowOf(view('2026-11-25T09:00:00.000Z'), NOW)
  assert.ok(row?.is === 'going' && row.next?.from === '2026-11-26T10:00')
})
