// 任せた催促 on this PC (client/electron/features/reminders): what is offered, the one press, and what a lost answer comes to.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReminderDesk, REMINDER_DESK_WORDS as W, type ReminderDeskDeps, type RunReminder } from '../electron/features/reminders/desk'
import type { Answered, RemindersHttp } from '../electron/features/reminders/api'
import type { ReminderAskInput, ReminderPlan, ReminderView, ShownContent } from '../electron/features/reminders/plan'
import { readReminderCard, readReminderCardAct, type ReminderOffer } from '../shared/reminder-views'
import type { BrowserPageWords } from '../shared/browser-browse'
import { reminderContentProblem, renderedReminders } from '../../shared/core/entrusted-reminders'

const NAMES: Record<string, string> = { me: '申請 花子', a: '柏木 透', b: '森下 葵', c: '野々村 空' }
const NO_ANSWER = { ok: false as const, code: null, say: null }
const MONDAY = Date.parse('2026-12-14T01:00:00Z')
const ASK: ReminderAskInput = {
  record: 'r1', title: '研修の契約', texts: null, writtenFrom: [],
  steps: [{ number: null, name: '1次承認', asks: 'all', people: [{ seenAs: '柏木　透' }] }, { number: null, name: '確認', asks: 'nobody', people: [{ seenAs: '高梨 光' }] }, { number: null, name: '2次承認', asks: 'one', people: [{ seenAs: '森下 葵' }, { seenAs: '野々村 空' }] }],
}

/** The server's part, faked with its own rules of what can be entrusted. */
function world(o: { number?: string; turn?: object; names?: Record<string, string> } = {}) {
  const names = { ...NAMES, ...o.names }
  const kept: ReminderView[] = [], calls: string[] = [], pressed = new Map<string, ReminderView>()
  const s = { number: o.number ?? null as string | null, me: 'me' as string | null, refuse: null as Answered<never> | null, offline: false, lose: 0, losesAnswer: 0, now: MONDAY, offered: true }
  const shown = (p: ReminderPlan): ShownContent => ({ ...p, timeZone: 'Asia/Tokyo', people: [...new Set(p.steps.flatMap(x => x.people.flatMap(y => y.member ?? [])))].map(member => ({ member, name: names[member] })) })
  const full = (c: ShownContent) => ({ ...c, people: c.people.map(p => ({ ...p, destination: 'x' })), watched: {} })
  const hash = (p: ReminderPlan) => `h${JSON.stringify(p).length}-${JSON.stringify(p)}`.slice(0, 180) + JSON.stringify(p.steps.map(x => x.chosen)) 
  const http: RemindersHttp = {
    async preview(_c, plan) {
      if (s.refuse) return s.refuse
      const content = shown(plan), problem = reminderContentProblem(full(content), s.now)
      return problem ? { ok: false, code: 'REMINDER_BAD_PLAN', say: problem } : { ok: true, value: { hash: hash(plan), content, rendered: renderedReminders(full(content)) } }
    },
    async entrust(_c, press) {
      calls.push(`entrust ${press.pressId}`)
      if (s.lose > 0) { s.lose--; return { ok: false, code: null, say: null } }
      if (press.shownHash !== hash(press.plan)) return { ok: false, code: 'REMINDER_CHANGED', say: 'x' }
      const had = pressed.get(press.pressId)
      if (!had && kept.some(v => v.recordId === press.plan.recordId && v.endedAt === null)) return { ok: false, code: 'REMINDER_IN_FORCE', say: 'もう任されています' }
      const v: ReminderView = had ?? { id: `e${kept.length + 1}`, recordId: press.plan.recordId, subject: press.plan.subject, content: shown(press.plan), people: [], lastLookAt: null, endedAt: null, endReason: null, endSaid: null, rounds: press.plan.times.map((t, i) => ({ round: i + 1, from: `${t.from}:00+09:00`, until: `${t.until}:00+09:00`, state: 'waiting', reason: null, sends: [] })) }
      if (!had) { kept.push(v); pressed.set(press.pressId, v) }
      if (s.losesAnswer > 0) { s.losesAnswer--; return { ok: false, code: null, say: null } }
      return { ok: true, value: v }
    },
    list: async () => (s.offline ? NO_ANSWER : { ok: true, value: kept.map(v => ({ ...v })) }),
    async subject(_c, id, subject) { calls.push(`subject ${id} ${subject}`); const v = kept.find(x => x.id === id)!; v.subject = subject; return { ok: true, value: { ...v } } },
    async stop(_c, id) { calls.push(`stop ${id}`); if (s.offline) return NO_ANSWER; const v = kept.find(x => x.id === id)!; v.endedAt = new Date(s.now).toISOString(); v.endReason = 'person'; return { ok: true, value: { ...v } } },
    record: async (_c, id) => (id === 'r1' ? { id, type: 'contract', fields: { number: s.number } } as never : null),
    types: async () => [{ definition: { name: 'contract', fields: { number: { label: '番号' }, state: { label: '様子', seenOnSite: { key: 'number', means: { w: 'waiting' }, turn: o.turn ?? { who: ['番'] }, route: { step: ['段'], who: ['人'], how: { words: { any: ['1人'], look: ['確認'] } } } } } } } }] as never,
    members: async () => Object.entries(names).map(([id, name]) => ({ id, name })),
    holidays: async () => [],
  }
  const deps: ReminderDeskDeps = { http, userId: () => s.me, service: { name: '連絡ツール', offered: async () => s.offered, allow: async () => null }, changed: () => {}, now: () => s.now }
  return { s, calls, kept, desk: createReminderDesk(deps) }
}
async function prepared(w: ReturnType<typeof world>, ask = ASK): Promise<RunReminder> {
  const r = await w.desk.prepare('c1', ask)
  assert.ok(r && !('refused' in r), JSON.stringify(r))
  return r
}
/** The offer as a screen reads it: one it cannot draw whole is none. */
function offerOf(r: RunReminder): ReminderOffer {
  const card = readReminderCard(r.card())
  assert.equal(card?.is, 'offer')
  return (card as { offer: ReminderOffer }).offer
}

test('everyone the site names stands in the offer from the start; one who only looks gets none; of several, one is proposed', async () => {
  const o = offerOf(await prepared(world()))
  assert.deepEqual(o.steps.map(s => [s.name, s.people.map(p => p.name), s.unnamed]), [['1次承認', ['柏木 透'], undefined], ['2次承認', ['森下 葵', '野々村 空'], { to: 0 }]])
  assert.deepEqual(o.letters.map(l => l.name), ['柏木 透', '森下 葵'])
  assert.deepEqual(o.skipped, [{ name: '確認', why: 'only_look' }])
  assert.deepEqual([o.times.length, o.times[0].from, o.on], [5, '2026-12-15T10:00', true])
})

test('a name that is nobody’s, or two members’, is taken for no colleague; nobody at all goes back to the AI', async () => {
  const w = world()
  const ask = (name: string): ReminderAskInput => ({ ...ASK, steps: [ASK.steps[0], { number: null, name: '2次承認', asks: 'all', people: [{ seenAs: name }] }] })
  assert.equal(offerOf(await prepared(w, ask('知らない 人'))).steps[1].people[0].name, null)
  assert.equal(offerOf(await prepared(w, ask(NAMES.me))).steps[1].people[0].name, null)
  assert.deepEqual(await w.desk.prepare('c1', { ...ASK, steps: ask('知らない 人').steps.slice(1) }), { refused: W.nobody })
})

test('a colleague called as the member is may be either of them: left for the member to pick, from the AI’s words and from the site’s table', async () => {
  const w = world({ names: { a: NAMES.me } }), named: ReminderAskInput = { ...ASK, steps: [{ number: null, name: '1次承認', asks: 'all', people: [{ seenAs: NAMES.me }] }, ASK.steps[2]] }
  const r = await prepared(w, named)
  assert.deepEqual(offerOf(r).steps[0].people, [{ name: null, seenAs: NAMES.me }])
  await r.page(drawn(['1次承認', NAMES.me], ['3次承認', '森下 葵']), 1)
  const o = offerOf(r)
  assert.deepEqual(o.steps.map(s => s.people[0].name), [null, '森下 葵'])
  // Picked by the member, whom they may pick from never includes themselves.
  assert.deepEqual(o.members.map(m => m.id), ['a', 'b', 'c'])
  assert.equal(await r.revise(o.hash, { step: 0, person: 0, member: 'a' }), null)
  assert.equal(offerOf(r).steps[0].people[0].name, NAMES.me)
})

test('a record that has a number already is of something else: nothing is offered for it', async () => {
  assert.deepEqual(await world({ number: 'R-1' }).desk.prepare('c1', ASK), { refused: W.hasNumber })
})

/** A page with one table, as the page's reader gives it: 段 and 人. */
const drawn = (...rows: Array<[string, ...string[]]>): BrowserPageWords => {
  const cells = [[['段'], ['人']], ...rows.map(([step, ...people]) => [step.split('／'), people])]
  return {
    lines: cells.map(([a, b]) => ({ row: true, places: [a.join(' '), b.join(' ')] })), truncated: false, frames: false,
    marks: { tables: [{ at: cells.map((_, i) => i), rows: cells.map((c, i) => ({ at: [i], cells: c, heads: c.map(() => i === 0), from: c.map(() => 'own' as const), more: c.map(() => false), pictures: c.map(() => []) })) }], lists: [] },
  }
}

test('the site’s own table stands in the place of what the AI read; what it does not say in words stays the AI’s', async () => {
  const w = world(), r = await prepared(w)
  await r.page(drawn(['1次承認', '森下 葵'], ['内容の確認／確認', '高梨 光'], ['2次承認', '森下 葵', '野々村 空'], ['3次承認', '柏木 透']), 1)
  const o = offerOf(r)
  assert.deepEqual(o.steps.map(s => [s.name, s.people.map(p => p.name), s.unnamed]), [['1次承認', ['森下 葵'], undefined], ['2次承認', ['森下 葵', '野々村 空'], { to: 0 }], ['3次承認', ['柏木 透'], undefined]])
  assert.equal(await r.press({ hash: o.hash }), null)
  assert.deepEqual(w.kept[0].content?.steps.map(s => s.number), [1, 2, 3, 4])
})

test('where the site’s own table cannot be read, what the AI read is not taken for it: the card says so and the box is off, for this request alone', async () => {
  const w = world(), r = await prepared(w), first = offerOf(r)
  assert.deepEqual([first.on, first.notSeen], [true, undefined])
  await r.page(null, 1)
  assert.deepEqual([offerOf(r).hash, offerOf(r).on, offerOf(r).notSeen], [first.hash, false, W.notSeen])
  // Left off: nothing is entrusted, and the next one comes with its box on as ever.
  assert.equal(await r.press(null), null)
  assert.equal(w.kept.length, 0)
  const next = await prepared(w)
  assert.equal(offerOf(next).on, true)
  // Ticked by the member, who has seen the people: entrusted. Read after all: as ever.
  await next.page(null, 1)
  assert.equal(await next.press({ hash: offerOf(next).hash }), null)
  assert.equal(w.kept.length, 1)
  const read = await prepared(world())
  await read.page(null, 1)
  await read.page(drawn(['1次承認', '森下 葵']), 1)
  assert.deepEqual([offerOf(read).on, offerOf(read).notSeen], [true, undefined])
  // Of the site from then on: a later look that reads less does not make them the AI's, and they stand while the AI did nothing.
  const { hash } = offerOf(read)
  const plain: BrowserPageWords = { lines: [{ row: true, places: ['件名', '見本'] }], truncated: false, frames: false, marks: { tables: [], lists: [] } }
  for (const page of [null, plain]) {
    await read.page(page, 1)
    const o = offerOf(read)
    assert.deepEqual([o.hash, o.on, o.notSeen, o.warnings.includes(W.noTable)], [hash, true, undefined, false])
  }
  // It did something since: whom it goes through may have changed with it, and nobody saw.
  for (const page of [null, plain]) {
    await read.page(page, 2)
    const o = offerOf(read)
    assert.deepEqual([o.on, o.notSeen, o.warnings.includes(W.noTable)], [false, W.notSeen, false])
  }
  await read.page(drawn(['1次承認', '柏木 透']), 3)
  assert.deepEqual([offerOf(read).on, offerOf(read).notSeen, offerOf(read).steps.map(s => s.people[0].name)], [true, undefined, ['柏木 透']])
})

test('a page read whole that has no such table: the people stand as the AI gave them, the box as ever, and the card says where they are from', async () => {
  const w = world(), r = await prepared(w), first = offerOf(r)
  const plain = drawn(['件名', '見本'])
  plain.marks!.tables = []
  plain.lines = [{ row: true, places: ['件名', '見本'] }]
  await r.page(plain, 1)
  const o = offerOf(r)
  assert.deepEqual([o.hash, o.on, o.warnings[0]], [first.hash, true, W.noTable])
  // One of its headings is there, or the page has a frame or more than was read: that is not "none".
  for (const page of [{ ...plain, lines: [{ row: true, places: ['人', '見本'] }] }, { ...plain, frames: true }, { ...plain, truncated: true }, { ...plain, marks: undefined }, { ...plain, lines: [] }]) {
    await r.page(page, 1)
    assert.deepEqual([offerOf(r).on, offerOf(r).notSeen], [false, W.notSeen], JSON.stringify(page).slice(0, 120))
  }
  // Turned off by the member on such a card is their own choice, kept for the next.
  await r.page(plain, 1)
  assert.equal(await r.press(null), null)
  assert.equal(offerOf(await prepared(w)).on, false)
})

test('a page not read whole changes no one in it; one that names no colleague takes the AI’s own list away', async () => {
  const r = await prepared(world()), before = offerOf(r).hash
  for (const page of [null, { ...drawn(['1次承認', '森下 葵']), frames: true }, { ...drawn(['1次承認', '森下 葵']), truncated: true }]) await r.page(page, 1)
  assert.equal(offerOf(r).hash, before)
  await r.page(drawn(['1次承認', '知らない 人']), 1)
  assert.deepEqual(r.card(), { is: 'none' })
})

test('what the site shows and cannot be offered now is never replaced by what the AI read', async () => {
  const w = world(), r = await prepared(w)
  w.s.refuse = { ok: false, code: null, say: null }
  await r.page(drawn(['1次承認', '森下 葵']), 1)
  assert.deepEqual(r.card(), { is: 'none' })
})

test('where the site names no one the card says so; where nothing says how to read the turn, nothing is offered', async () => {
  assert.equal(offerOf(await prepared(world())).stepNamesOnly, false)
  assert.equal(offerOf(await prepared(world({ turn: { step: ['段'] } }))).stepNamesOnly, true)
  assert.deepEqual(await world({ turn: { onlyOne: true } }).desk.prepare('c1', ASK), { refused: W.noNumberField })
})

test('a press entrusts only what stands on the screen', async () => {
  const w = world(), r = await prepared(w), before = offerOf(r)
  assert.equal(await r.revise(before.hash, { texts: ['{相手}さん、お願いします。'] }), null)
  assert.equal(await r.press({ hash: before.hash }), W.gone)
  assert.equal(w.kept.length, 0)
  assert.equal(await r.press({ hash: offerOf(r).hash }), null)
  assert.deepEqual(w.kept[0].content?.texts, ['{相手}さん、お願いします。'])
  assert.equal(r.card()?.is, 'on')
})

test('a change the server refuses leaves what stood there, and says why', async () => {
  const r = await prepared(world()), before = offerOf(r)
  assert.match(await r.revise(before.hash, { times: [{ from: '2026-12-15T22:00', until: '2026-12-15T23:00' }] }) ?? '', /09:00/)
  assert.equal(offerOf(r).hash, before.hash)
})

test('an answer lost on the way is asked for under the same press: entrusted once', async () => {
  const w = world(), r = await prepared(w)
  w.s.losesAnswer = 1
  assert.equal(await r.press({ hash: offerOf(r).hash }), null)
  assert.equal(w.kept.length, 1)
  assert.equal(new Set(w.calls.filter(c => c.startsWith('entrust'))).size, 1)
})

test('never known to be entrusted: the request waits, and with the box off nothing of it stays', async () => {
  const w = world(), r = await prepared(w)
  w.s.losesAnswer = 2
  assert.equal(await r.press({ hash: offerOf(r).hash }), W.unsure)
  assert.equal(await r.press(null), null)
  assert.deepEqual(w.kept.map(v => v.endReason), ['person'])
  assert.equal(r.card(), undefined)
})

test('a request that did not go takes its 催促 back', async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  await r.notSent()
  assert.equal(w.kept[0].endReason, 'person')
})

for (const lost of [0, 2]) {
  test(`offline when the request did not go${lost ? ', and never told it was entrusted' : ''}: taken back as soon as the server answers, and given no number meanwhile`, async () => {
    const w = world(), r = await prepared(w)
    w.s.losesAnswer = lost
    await r.press({ hash: offerOf(r).hash })
    w.s.offline = true
    await r.notSent()
    assert.equal(await w.desk.list('c1'), null)
    assert.equal(w.kept[0].endedAt, null)
    w.s.offline = false
    // The record has a number by now, of another request.
    w.s.number = 'R-1042'
    assert.equal((await w.desk.list('c1'))?.[0].endReason, 'person')
    assert.deepEqual(w.calls.filter(c => c.startsWith('subject')), [])
    const stops = w.calls.filter(c => c.startsWith('stop')).length
    await w.desk.list('c1')
    assert.equal(w.calls.filter(c => c.startsWith('stop')).length, stops, 'once')
  })
}

test('the same record asked for again: what is left of the one before goes first, and never the new one', async () => {
  const w = world(), before = await prepared(w)
  await before.press({ hash: offerOf(before).hash })
  w.s.offline = true
  await before.notSent()
  const r = await prepared(w), hash = offerOf(r).hash
  assert.equal(await r.press({ hash }), W.unsure, 'not while the one before is still there')
  assert.equal(w.kept.length, 1)
  w.s.offline = false
  assert.equal(await r.press({ hash }), null)
  await w.desk.list('c1')
  assert.deepEqual(w.kept.map(v => v.endReason), ['person', null])
})

test('asked for again with the box on: it takes the place of what an earlier try left, its end not known; one that has its number stays', async () => {
  const w = world(), before = await prepared(w)
  await before.press({ hash: offerOf(before).hash })
  const r = await prepared(w)
  assert.equal(await r.press({ hash: offerOf(r).hash }), null, 'the request is not held back')
  assert.deepEqual(w.kept.map(v => v.endReason), ['person', null])
  w.kept[1].subject = 'R-1042'
  const third = await prepared(w)
  assert.equal(await third.press({ hash: offerOf(third).hash }), 'もう任されています')
  assert.deepEqual(w.kept.map(v => v.endReason), ['person', null])
})

for (const offline of [false, true]) {
  test(`asked for again with the box off${offline ? ', while the server does not answer' : ''}: what an earlier try left, its end not known, is not sent with the new number`, async () => {
    const w = world(), before = await prepared(w)
    await before.press({ hash: offerOf(before).hash })
    // Whether that request arrived is not known: its 催促 stays. The member tries again and wants none.
    const r = await prepared(w)
    w.s.offline = offline
    assert.equal(await r.press(null), offline ? W.stillWaiting : null, 'without an answer the request waits: a restarted app would not know to stop the old one')
    w.s.offline = false
    if (offline) assert.equal(await r.press(null), null, 'pressed again, it is stopped and the request goes')
    w.s.number = 'R-1042'
    await w.desk.list('c1')
    assert.deepEqual([w.kept[0].endReason, w.calls.filter(c => c.startsWith('subject'))], ['person', []])
  })
}

for (const [name, offline] of [['', false], [', while the server does not answer', true]] as const) {
  for (const card of ['permit', 'none', 'not prepared'] as const) {
    test(`asked for again and pressed with nothing to choose (${card})${name}: what an earlier try left waiting never gets the new number`, async () => {
      const w = world(), before = await prepared(w)
      await before.press({ hash: offerOf(before).hash })
      if (card === 'permit') w.s.refuse = { ok: false, code: 'REMINDER_CANNOT_HEAR', say: 'x' }
      if (card === 'not prepared') w.s.offered = false
      const r = await w.desk.prepare('c1', ASK) as RunReminder | null
      if (card === 'none') await r?.page(drawn(['1次承認', '知らない 人']), 1)
      assert.equal(r?.card()?.is, card === 'not prepared' ? undefined : card)
      w.s.offline = offline
      const go = () => (r ? r.press(undefined) : w.desk.clearWaiting('c1', 'r1'))
      assert.equal(await go(), offline ? W.stillWaiting : null)
      w.s.offline = false
      if (offline) assert.equal(await go(), null)
      w.s.number = 'R-1042'
      await w.desk.list('c1')
      assert.deepEqual([w.kept[0].endReason, w.calls.filter(c => c.startsWith('subject'))], ['person', []])
    })
  }
}

test('pressed with nothing to choose: one that has its number, one of another record and the one this request entrusted stay', async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  assert.equal(await r.press(undefined), null)
  assert.equal(w.kept[0].endedAt, null, 'its own')
  await w.desk.clearWaiting('c1', 'r2')
  assert.equal(w.kept[0].endedAt, null, 'of another record')
  w.kept[0].subject = 'R-1042'
  await w.desk.clearWaiting('c1', 'r1')
  assert.deepEqual([w.kept[0].endedAt, w.calls.filter(c => c.startsWith('stop'))], [null, []], 'with its number')
})

test('what one person left waiting and could not be stopped is no word about another’s on the same record', async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  w.s.offline = true
  w.s.me = 'b'
  await w.desk.clearWaiting('c1', 'r1')
  w.s.offline = false
  w.s.me = 'me'
  w.s.number = 'R-1042'
  assert.deepEqual((await w.desk.list('c1'))?.map(v => [v.subject, v.endedAt]), [['R-1042', null]])
})

test('not allowed at the press, it may still be allowed and entrusted after it', async () => {
  const w = world()
  w.s.refuse = { ok: false, code: 'REMINDER_CANNOT_HEAR', say: 'x' }
  const r = await prepared(w)
  assert.equal(await r.press(undefined), null)
  assert.equal(r.card()?.is, 'permit')
})

test('the number comes from the record’s own field, whenever it is there: an app closed after the press loses nothing', async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  assert.equal((await w.desk.list('c1'))?.[0].subject, null)
  assert.match((await w.desk.onRecord('c1', 'r1'))[0].notes[0], /番号が入ると/)
  w.s.number = 'R-1042'
  assert.equal((await w.desk.list('c1'))?.[0].subject, 'R-1042')
  await w.desk.list('c1')
  assert.equal(w.calls.filter(c => c.startsWith('subject')).length, 1)
})

test('stopped, what is left is entrusted again as it stands on the record, at times to come', async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  await w.desk.stop('c1', 'e1')
  w.s.now += 7 * 86_400_000
  const [on] = await w.desk.onRecord('c1', 'r1')
  // What they are about comes with it to the screen: a card away from the record says it.
  const read = readReminderCard({ is: 'on', reminder: on })
  assert.equal(read?.is === 'on' && read.reminder.about, '研修の契約')
  assert.equal(on.ended, '催促を止めました。')
  assert.equal(on.again?.times[0].from, '2026-12-22T10:00')
  assert.equal(await w.desk.entrustAgain('c1', 'r1', 'other'), W.gone)
  assert.equal(await w.desk.reviseAgain('c1', 'r1', on.again!.hash, { waitHours: 24 }), null)
  const [now] = await w.desk.onRecord('c1', 'r1')
  assert.equal(now.again?.waitHours, 24)
  assert.equal(await w.desk.entrustAgain('c1', 'r1', now.again!.hash), null)
  assert.equal(w.kept.length, 2)
})

test('not allowed yet asks for that alone; stopped by the company, or no service: no row', async () => {
  const w = world()
  w.s.refuse = { ok: false, code: 'REMINDER_CANNOT_HEAR', say: 'x' }
  const r = await prepared(w)
  assert.deepEqual(r.card(), { is: 'permit', via: '連絡ツール', needs: 'hear' })
  w.s.refuse = null
  w.s.now += 10_000
  r.card()
  await new Promise(done => setImmediate(done))
  assert.equal(r.card()?.is, 'offer')
  w.s.refuse = { ok: false, code: 'REMINDER_HEARING_OFF', say: 'x' }
  assert.equal(await w.desk.prepare('c1', ASK), null)
  w.s.refuse = null
  w.s.offered = false
  assert.equal(await w.desk.prepare('c1', ASK), null)
})

test('another person at this PC presses nothing of the one before', async () => {
  const w = world(), r = await prepared(w), { hash } = offerOf(r)
  w.s.me = 'a'
  assert.equal(r.card(), undefined)
  assert.equal(await r.press({ hash }), W.gone)
  assert.equal(w.kept.length, 0)
})

test('a press from a screen is read whole or refused', () => {
  assert.deepEqual(readReminderCardAct({ do: 'revise', hash: 'h', change: { step: 0, person: 1, member: 'a', extra: 1 } }), { do: 'revise', hash: 'h', change: { step: 0, person: 1, member: 'a' } })
  for (const bad of [{ do: 'revise', hash: 'h', change: {} }, { do: 'revise', hash: 'h', change: { step: -1, to: 0 } }, { do: 'entrust' }, { do: 'stop' }, { do: 'send', hash: 'h' }, { do: 'permit', needs: 'mail' }, null]) assert.equal(readReminderCardAct(bad), null, JSON.stringify(bad))
})

test('on the task list a record says one thing of the member’s own 催促: what goes on, else why the last one ended; never what they stopped', async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  const row = async () => (await w.desk.items('c1'))?.items[0]?.row ?? null
  assert.deepEqual((await w.desk.items('c1'))?.items, [{ recordId: 'r1', title: '研修の契約', row: { is: 'before_number' } }])
  w.s.number = 'R-1042'
  const v = w.kept[0]
  const going = async () => { const x = await row(); assert.equal(x?.is, 'going'); return x as Extract<typeof x, { is: 'going' }> }
  v.rounds = [{ round: 1, from: '2026-12-15T01:00:00Z', until: '2026-12-15T08:00:00Z', state: 'waiting', reason: null, sends: [] }, { round: 2, from: '2026-12-16T01:00:00Z', until: '2026-12-16T08:00:00Z', state: 'waiting', reason: null, sends: [] }]
  assert.deepEqual([(await going()).turn, (await going()).next], [null, { from: '2026-12-15T10:00', until: '2026-12-15T17:00' }])
  v.people = [{ step: 0, member: 'a', turnSince: '2026-12-14T01:00:00Z', quiet: null }]
  assert.deepEqual([(await going()).turn, (await going()).enough], [{ step: 0, people: ['柏木 透'] }, false])
  // A time that passed while the PC was shut is not the next one.
  w.s.now = Date.parse('2026-12-15T09:00:00Z')
  assert.equal((await going()).next?.from, '2026-12-16T10:00')
  v.people[0].quiet = { at: '2026-12-15T09:00:00Z', why: 'replied' }
  assert.equal((await going()).enough, true)
  v.people[0].quiet = null
  v.rounds[0].sends = [1, 2].map(nth => ({ step: 0, to: 'a', nth, state: 'sent', reason: null }))
  assert.equal((await going()).enough, true, 'every text went')
  Object.assign(v, { endedAt: '2026-12-15T09:00:00Z', endReason: 'done', endSaid: '承認' })
  assert.deepEqual(await row(), { is: 'ended', why: '「承認」になっていたので、催促を止めました。' })
  // One that goes on stands before one that ended; one the member stopped says nothing, nor lets an older one speak.
  w.kept.push({ ...v, id: 'e2', endedAt: null, endReason: null, endSaid: null })
  assert.equal((await row())?.is, 'going')
  Object.assign(w.kept[1], { endedAt: '2026-12-15T09:30:00Z', endReason: 'person' })
  assert.equal(await row(), null)
})

test('the rows are the signed-in member’s, or none', async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  assert.equal((await w.desk.items('c1'))?.member, 'me')
  const asked = w.desk.items('c1')
  w.s.me = 'other'
  assert.equal(await asked, null)
  w.s.me = 'me'
  w.s.offline = true
  assert.equal(await w.desk.items('c1'), null)
})

const TODAY = '2026-12-15T01:30:00Z', LAST_NIGHT = '2026-12-14T14:00:00Z'
for (const [name, waitHours, reason, days, since, next] of [
  // Found out in today's own time that the turn went on: that time is over for them, though it is not past.
  ['held for the day', 12, 'just_began', [15, 16], TODAY, '2026-12-16T10:00'],
  // Looked at an hour too early: the wait is over within today's time, but it is not looked at again.
  ['held for the day, the wait over later in it', 12, 'just_began', [15, 16], LAST_NIGHT, '2026-12-16T10:00'],
  ['a wait of three days', 72, null, [15, 16, 17, 18], TODAY, '2026-12-18T10:00'],
  ['only not readable just now', 12, 'unsure', [15, 16], LAST_NIGHT, '2026-12-15T10:00'],
  ['no time left after the wait', 72, null, [15, 16], TODAY, null],
] as const) test(`the next time is one the server would send in: ${name}`, async () => {
  const w = world(), r = await prepared(w)
  await r.press({ hash: offerOf(r).hash })
  w.s.number = 'R-1042'
  const v = w.kept[0]
  v.content = { ...v.content!, waitHours }
  w.s.now = Date.parse('2026-12-15T02:00:00Z')
  v.rounds = days.map((d, i) => ({ round: i + 1, from: `2026-12-${d}T01:00:00Z`, until: `2026-12-${d}T08:00:00Z`, state: 'waiting' as const, reason: i === 0 ? reason : null, sends: [] }))
  v.people = [{ step: 2, member: 'b', turnSince: since, quiet: null }]
  const row = (await w.desk.items('c1'))?.items[0]?.row, [card] = await w.desk.onRecord('c1', 'r1')
  assert.equal(row?.is === 'going' && (row.next?.from ?? null), next)
  assert.equal(card.next?.from ?? null, next, 'the card says the same')
  // The first step waits for nothing.
  if (waitHours === 72) { v.people[0].step = 0; assert.equal((await w.desk.onRecord('c1', 'r1'))[0].next?.from, '2026-12-15T10:00') }
})
