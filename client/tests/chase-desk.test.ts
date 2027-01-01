// Chasing an application already filed: nothing without the press on what was shown, and one per application.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pointPage } from '../shared/browser-point'
import { CHASE_DESK_WORDS, createChaseDesk } from '../electron/features/reminders/chase'
import { chasedInReminders } from '../electron/features/reminders/chased-store'
import type { RemindersHttp } from '../electron/features/reminders/api'
import type { ReminderPlan } from '../electron/features/reminders/plan'
import { REMINDER_REFUSALS, renderedReminders, turnsNow } from '../../shared/core/entrusted-reminders'
import { readReminderOffer } from '../shared/reminder-views'
import { readHtml } from './site-page'

const WATCH = 'screen: https://site.example/list\nwords:\n  waiting: [承認待ち]\n  done: [承認済み]\nstate_heading: [状態]\nkey_heading: [申請番号]\nturn:\n  step: [段階]\n  who: [承認者]\n'

const LIST_PAGE = (state: string) => `<table><tr><th>申請番号</th><th>状態</th><th>段階</th><th>承認者</th></tr><tr><td>R-7</td><td>${state}</td><td>課長承認</td><td>佐倉 花</td></tr></table>`

function world(entrusted: ReminderPlan[] = [], pageOf = LIST_PAGE, at = 'R-7') {
  const made: string[] = []
  let watch = WATCH, state = '承認待ち'
  const http = {
    members: async () => [{ id: 'me', name: '申請 太郎' }, { id: 'boss', name: '佐倉 花' }],
    holidays: async () => [],
    preview: async (_c: string, plan: ReminderPlan) => ({ ok: true, value: { hash: 'sha256:s', content: { ...plan, timeZone: 'Asia/Tokyo', people: [{ member: 'boss', name: '佐倉 花' }] }, rendered: renderedReminders({ ...plan, people: [{ member: 'boss', name: '佐倉 花' }], watched: {} }) } }),
    entrust: async (_c: string, press: { plan: ReminderPlan }) => { entrusted.push(press.plan); return { ok: true, value: {} } },
    list: async () => ({ ok: true, value: entrusted.map(p => ({ endedAt: null, subject: p.subject, content: p })) }),
    createTask: async (_c: string, input: { title: string }) => { made.push(input.title); return { ok: true, value: { record: { id: 'task-1' } } } },
  } as unknown as RemindersHttp
  const asked: boolean[] = []
  const allowed: string[] = []
  const desk = createChaseDesk({
    http, store: chasedInReminders(http, () => 'me'), userId: () => 'me', service: { name: '連絡', allow: async (_c, needs) => { allowed.push(needs); return null } }, changed: () => {},
    readingTexts: async () => [{ name: 'apply', text: watch }],
    look: async ask => {
      asked.push(ask.asked === true)
      const page = pointPage(readHtml(pageOf(state))!)
      const line = page.lines.findIndex(l => l.text.includes(at))
      const got = ask.read(JSON.stringify({ answers: [{ item: 1, line: line + 1, words: state }] }), page)!
      return { kind: 'read', seen: got.seen, pictures: ask.pictures ? [] : null }
    },
  })
  const offer = async () => {
    const got = await desk.offer('co', { title: '机', number: 'R-7', reading: 'apply' })
    assert.ok('id' in got, got.say)
    const card = desk.card('co', got.id)
    assert.ok(card?.is === 'offer')
    return { id: got.id, card }
  }
  return { desk, offer, http, asked, allowed, made, entrusted, setWatch: (t: string) => { watch = t }, setState: (s: string) => { state = s } }
}

test('an offer keeps and entrusts nothing until a press names what was shown, and one application is entrusted once', async () => {
  const w = world()
  const a = await w.offer()
  assert.notEqual(await w.desk.entrust('co', a.id, 'sha256:other'), null)
  assert.deepEqual([w.made.length, w.entrusted.length], [0, 0])
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), null)
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), null)
  const b = await w.offer()
  assert.notEqual(await w.desk.entrust('co', b.id, b.card.offer.hash), null)
  assert.deepEqual([w.made.length, w.entrusted.length], [1, 1])
  assert.equal(w.entrusted[0].subject, 'R-7')
  assert.match(w.entrusted[0].reading!, /^sha256:[0-9a-f]{64}$/)
})

test('nothing is offered for one that no longer waits, and a reading changed since gives no fingerprint to look with', async () => {
  const w = world()
  const a = await w.offer()
  await w.desk.entrust('co', a.id, a.card.offer.hash)
  const pinned = w.entrusted[0].reading!
  assert.equal((await w.desk.lookOf('co', { subject: 'R-7', reading: pinned })).reading, pinned)
  w.setWatch(WATCH.replace('[承認済み]', '[完了]'))
  assert.equal((await w.desk.lookOf('co', { subject: 'R-7', reading: pinned })).reading, undefined)
  w.setWatch(WATCH)
  w.setState('承認済み')
  assert.equal('id' in await w.desk.offer('co', { title: '机', number: 'R-7', reading: 'apply' }), false)
})

test('two cards of one application pressed at once make one やること', async () => {
  const w = world()
  const a = await w.offer()
  const b = await w.offer()
  await Promise.all([w.desk.entrust('co', a.id, a.card.offer.hash), w.desk.entrust('co', b.id, b.card.offer.hash)])
  assert.equal(w.made.length, 1)
  assert.equal(new Set(w.entrusted.map(p => p.recordId)).size, 1)
})

test('on another device, with its own watch.yaml, the same application is not entrusted again and no やること is made', async () => {
  const first = world()
  const a = await first.offer()
  await first.desk.entrust('co', a.id, a.card.offer.hash)
  assert.equal(first.entrusted[0].site, 'site.example')
  const second = world(first.entrusted)
  second.setWatch(WATCH.replace('[承認済み]', '[承認済み, 完了]'))
  const b = await second.offer()
  assert.equal(await second.desk.entrust('co', b.id, b.card.offer.hash), REMINDER_REFUSALS.same_thing)
  assert.deepEqual([second.made.length, second.entrusted.length], [0, 1])
})

test('only the look the member asks for may put a window away; the looks at the times of a reminder never do', async () => {
  const w = world()
  const a = await w.offer()
  await w.desk.entrust('co', a.id, a.card.offer.hash)
  const own = await w.desk.lookOf('co', { subject: 'R-7', reading: w.entrusted[0].reading! })
  await own.look(new AbortController().signal)
  assert.deepEqual(w.asked, [true, false])
})

test('with no way of reading of their own there is nothing to offer', async () => {
  const w = world()
  assert.equal(await w.desk.ready('co'), true)
  for (const text of ['words: nonsense', WATCH.replace('screen: https://site.example/list\n', '')]) {
    w.setWatch(text)
    assert.equal(await w.desk.ready('co'), false)
  }
})

test('refused for something the member has not allowed: the card offers to allow it, and the same press then counts', async () => {
  const w = world()
  const a = await w.offer()
  const preview = w.http.preview
  w.http.preview = async () => ({ ok: false, code: 'REMINDER_NOT_ALLOWED', say: '許可がまだありません。' })
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), '許可がまだありません。')
  const refused = w.desk.card('co', a.id)
  assert.ok(refused?.is === 'offer')
  assert.equal(refused.needs, 'send')
  assert.equal(await w.desk.permit('co', a.id, 'send'), null)
  assert.notEqual(await w.desk.permit('other', a.id, 'send'), null)
  assert.deepEqual(w.allowed, ['send'])
  w.http.preview = preview
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), null)
  assert.deepEqual([w.made.length, w.entrusted.length], [1, 1])
})

test('the member deleted the やること that was made: the next press makes another, not the gone one again', async () => {
  const w = world()
  const a = await w.offer()
  const preview = w.http.preview
  w.http.preview = async (c, plan) => (plan.recordId ? { ok: false, code: 'REMINDER_NO_RECORD', say: 'gone' } : preview(c, plan))
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), 'gone')
  w.http.preview = preview
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), null)
  assert.equal(w.made.length, 2)
})

for (const [when, unmade] of [['before the やること is made', true], ['for the やること made', false]] as const) test(`something else than was shown, ${when}: nothing is entrusted and the new content is shown`, async () => {
  const w = world()
  const a = await w.offer()
  const preview = w.http.preview
  w.http.preview = async (c, plan) => {
    const got = await preview(c, plan)
    return got.ok && !plan.recordId === unmade ? { ok: true, value: { ...got.value, hash: 'sha256:new', rendered: [{ step: 0, member: 'boss', texts: ['別の文'] }] } } : got
  }
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), CHASE_DESK_WORDS.changed)
  assert.equal(w.entrusted.length, 0)
  assert.equal(w.made.length, unmade ? 0 : 1)
  const shown = w.desk.card('co', a.id)
  assert.ok(shown?.is === 'offer' && shown.offer.hash === 'sha256:new' && shown.title === '机')
})

test('a press the server refuses makes no やること', async () => {
  const w = world()
  const a = await w.offer()
  w.http.preview = async () => ({ ok: false, code: 'REMINDER_UNREACHABLE', say: '送る先がありません。' })
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), '送る先がありません。')
  assert.equal(w.made.length, 0)
})

const STEPS_WATCH = WATCH.replace('  who: [承認者]\n', '  who: [承認者]\n  state: [結果]\n  waiting: [確認中]\n  done: [承認]\n  later: [未処理]\n')
const stepsPage = (first: string, second: string, third: string) => (state: string) =>
  `<table><tr><th>申請番号</th><td>R-7</td></tr><tr><th>状態</th><td>${state}</td></tr></table><table><tr><th>段階</th><th>承認者</th><th>結果</th></tr>` +
  `<tr><td>一次確認</td><td>高井 実</td><td>${first}</td></tr><tr><td>課長承認</td><td>佐倉 花</td><td>${second}</td></tr><tr><td>部長承認</td><td>森 一</td><td>${third}</td></tr></table>`

test('a page with the table of its steps: the server judges the entrusted plan as shown, reminds the step that waits, and nobody once another one waits', async () => {
  let page = stepsPage('承認', '確認中', '未処理')
  const w = world([], state => page(state), '状態')
  w.setWatch(STEPS_WATCH)
  const a = await w.offer()
  assert.deepEqual(a.card.offer.steps.map(s => s.name), ['課長承認'])
  assert.deepEqual(a.card.offer.skipped, [{ name: '一次確認', why: 'later' }, { name: '部長承認', why: 'later' }])
  assert.deepEqual(readReminderOffer(a.card.offer)?.skipped, a.card.offer.skipped, 'the card reads it')
  assert.equal(await w.desk.entrust('co', a.id, a.card.offer.hash), null)
  const plan = w.entrusted[0]
  const look = await w.desk.lookOf('co', { subject: 'R-7', reading: plan.reading! })
  const judged = async () => {
    const got = await look.look(new AbortController().signal)
    assert.ok(got.kind === 'kept', got.kind)
    return turnsNow(plan, got.turn!, false)
  }
  assert.deepEqual(await judged(), [{ step: 1, member: 'boss' }])
  page = stepsPage('承認', '承認', '確認中')
  assert.equal(await judged(), 'not_shown')
})
