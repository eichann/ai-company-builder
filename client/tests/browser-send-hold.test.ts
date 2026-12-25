// The hold of a site's window opened to show work without sending it (electron/browser-send-hold.ts): it never says it holds
// before a send was seen to be stopped, nothing takes it back while the window is there, and nothing that could change the
// site leaves without the person's answer to that one send.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSendHold, heldWindow, SEND_HOLD_LIMITS, type HeldQuestion, type HeldSend, type HeldWindowSteps, type HoldableRequest } from '../electron/browser-send-hold'
import { HELD_SEND_WORDS } from '../shared/browser-show/example-card'
import type { BrowserRecordingObservation, BrowserRecordingObserver } from '../shared/browser-recorder'

const SITE = 'https://parts.example.test'
const SAMPLE = `${SITE}/?acb=1`
function world(over: { waiting?: (s: HeldSend) => void; stay?: () => void; off?: boolean } = {}) {
  let clock = 1_000
  const timers = new Set<{ at: number; fn: () => void }>()
  const log: string[] = []
  const asked: HeldSend[] = []
  const hold = createSendHold({
    waiting: over.waiting ?? (s => { asked.push(s) }),
    answered: (s, stopped) => log.push(`${stopped ? 'stopped' : 'went'} ${s.id}`),
    stay: over.stay ?? (() => log.push('stay')),
    now: () => clock,
    after: (ms, fn) => { const t = { at: clock + ms, fn }; timers.add(t); return () => timers.delete(t) },
  })
  const ask = (r: Partial<HoldableRequest> = {}) => {
    const answers: boolean[] = []
    const taken = hold.take({ url: `${SITE}/requests`, method: 'POST', resourceType: 'xhr', fromWindow: true, ...r }, goes => { answers.push(goes); log.push(`answer ${goes}`) })
    return { taken, answers }
  }
  if (!over.off) {
    hold.prove(SAMPLE)
    assert.deepEqual(ask({ url: SAMPLE }), { taken: true, answers: [false] })
    assert.equal(hold.begin(), true)
    hold.acted()
    log.length = 0
  }
  const pass = (ms: number) => { clock += ms; for (const t of [...timers]) if (t.at <= clock) { timers.delete(t); t.fn() } }
  return { hold, ask, pass, log, asked, timers }
}

test('it does not begin before its own send was seen to be stopped, from the window itself', () => {
  const w = world({ off: true })
  assert.equal(w.hold.begin(), false, 'not even looked for')
  w.hold.prove(SAMPLE)
  assert.equal(w.hold.begin(), false, 'the hook never asked')
  w.ask({ url: `${SITE}/other` })
  w.ask({ url: SAMPLE, fromWindow: false })
  w.ask({ url: SAMPLE, method: 'GET' })
  assert.equal(w.hold.begin(), false, 'another send, one from elsewhere, or a read shows nothing')
  assert.deepEqual(w.ask({ url: SAMPLE }), { taken: true, answers: [false] })
  assert.equal(w.hold.begin(), true)
})

test('while the person logs in nothing is stopped; from the proof on nothing takes the hold back', () => {
  const w = world({ off: true })
  assert.deepEqual(w.ask(), { taken: false, answers: [] })
  w.hold.prove(SAMPLE)
  w.hold.acted()
  assert.deepEqual(w.ask(), { taken: true, answers: [false] }, 'stopped without a question while it is being shown')
  w.ask({ url: SAMPLE })
  w.hold.begin()
  // Every call there is, in every order that could undo it.
  for (const call of [() => w.hold.prove(`${SITE}/?acb=2`), () => w.hold.begin(), () => w.hold.acted(), () => w.hold.decide(1, true), () => w.hold.end(), () => w.hold.begin(), () => w.hold.prove(SAMPLE)]) {
    call()
    const s = w.ask()
    assert.equal(s.taken, true)
    assert.equal(s.answers.includes(true), false)
  }
})

test('a read goes by itself; every other method waits, one the app does not know included', () => {
  for (const method of ['GET', 'HEAD', 'get']) assert.deepEqual(world().ask({ method }), { taken: false, answers: [] })
  for (const method of ['POST', 'put', 'PATCH', 'DELETE', 'OPTIONS', 'REPORT']) assert.deepEqual(world().ask({ method }), { taken: true, answers: [] }, method)
})

test('letting one go lets that one go only: the same address again waits again', () => {
  const w = world()
  const confirm = w.ask()
  assert.equal(w.hold.decide(w.asked[0].id, true), true)
  assert.deepEqual(confirm.answers, [true])
  const real = w.ask()
  assert.deepEqual(real.answers, [])
  assert.equal(w.hold.decide(w.asked[0].id, true), false, 'an old answer pressed again does nothing')
  assert.deepEqual(real.answers, [])
})

test('no answer in time is a stop, and a late answer sends nothing', () => {
  const w = world()
  const s = w.ask()
  w.pass(SEND_HOLD_LIMITS.waitMs - 1)
  assert.deepEqual(s.answers, [])
  w.pass(1)
  assert.deepEqual(s.answers, [false])
  assert.equal(w.hold.decide(w.asked[0].id, true), false)
  assert.deepEqual(s.answers, [false], 'answered once')
})

test('the window going stops everything waiting, and what still comes', () => {
  const w = world()
  const a = w.ask()
  const b = w.ask({ url: `${SITE}/other` })
  w.hold.end()
  assert.deepEqual([a.answers, b.answers], [[false], [false]])
  assert.equal(w.hold.decide(w.asked[0].id, true), false)
  assert.deepEqual(w.ask(), { taken: true, answers: [false] })
  assert.equal(w.timers.size, 0)
})

test('one that ended cannot be shown to hold again: a window is held once', () => {
  const w = world()
  w.hold.end()
  w.hold.prove(SAMPLE)
  w.ask({ url: SAMPLE })
  assert.equal(w.hold.begin(), false)
})

test('what the person did not press is stopped without a question: a save of the page\'s own, the background program, a connection kept open', () => {
  const w = world()
  assert.deepEqual(w.ask({ fromWindow: false }), { taken: true, answers: [false] })
  assert.deepEqual(w.ask({ url: 'wss://parts.example.test/live', method: 'GET', resourceType: 'webSocket' }), { taken: true, answers: [false] })
  w.pass(SEND_HOLD_LIMITS.pressedMs + 1)
  assert.deepEqual(w.ask(), { taken: true, answers: [false] })
  assert.equal(w.asked.length, 0)
  assert.equal(w.log.at(-1), 'stopped 1', 'told all the same: the recording marks it')
})

test('a stopped move of the page stops the page first, so it stays where it was; one let go does not', () => {
  const w = world()
  w.ask({ resourceType: 'mainFrame' })
  w.hold.decide(w.asked[0].id, false)
  assert.deepEqual(w.log, ['stay', 'answer false', 'stopped 1'])
  w.ask({ resourceType: 'mainFrame' })
  w.hold.decide(w.asked[1].id, true)
  assert.deepEqual(w.log.slice(3), ['answer true', 'went 2'])
  const gone = world({ stay: () => { throw new Error('destroyed') } })
  const s = gone.ask({ resourceType: 'mainFrame' })
  gone.hold.end()
  assert.deepEqual(s.answers, [false])
})

test('a page sending again and again is stopped past the limit, and a question that cannot be shown is a stop', () => {
  const w = world()
  for (let i = 0; i < SEND_HOLD_LIMITS.waiting; i++) assert.deepEqual(w.ask().answers, [])
  assert.deepEqual(w.ask().answers, [false])
  assert.equal(w.asked.length, SEND_HOLD_LIMITS.waiting)
  assert.deepEqual(world({ waiting: () => { throw new Error('no question') } }).ask().answers, [false])
})

// ── The window's start and end ──

function shown(over: Partial<HeldWindowSteps> & { recordStarts?: boolean } = {}) {
  const log: string[] = []
  let observer: BrowserRecordingObserver | null = null
  const answers: Array<(goes: boolean) => void> = []
  const asked: HeldQuestion[] = []
  const w: ReturnType<typeof heldWindow> = heldWindow({
    async start(o) { log.push('record'); observer = o; return over.recordStarts !== false },
    async stop() { log.push('record stops'); observer = null },
    active: () => observer !== null,
  }, {
    site: 'parts.example.test',
    sample: () => SAMPLE,
    empty: async () => { log.push('empty'); return true },
    cutOff: async () => { log.push('cut off') },
    trySend: async url => { log.push('try'); w.hold.take({ url, method: 'POST', resourceType: 'xhr', fromWindow: true }, goes => log.push(`tried ${goes}`)) },
    connect: async () => { log.push('connect') },
    open: async () => { log.push('open'); return true },
    stay: () => {},
    heard: () => new Promise(resolve => { setImmediate(resolve) }),
    ask: about => new Promise(resolve => { asked.push(about); answers.push(resolve) }),
    close: () => log.push('close'),
    ...over,
  })
  const heard: BrowserRecordingObservation[] = []
  const ends: string[] = []
  let refused = 0
  const to: BrowserRecordingObserver = { observe: o => heard.push(o), ended: r => ends.push(r), socketRefused: () => { refused++ } }
  const sends = (url = `${SITE}/requests`) => { const got: boolean[] = []; w.hold.take({ url, method: 'POST', resourceType: 'xhr', fromWindow: true }, g => got.push(g)); return got }
  const press = (label: string | null = '申請する') => observer?.observe({ kind: 'action', payload: JSON.stringify({ type: 'click', role: 'button', label }) })
  const pressElsewhere = () => observer?.observe({ kind: 'action', payload: JSON.stringify({ type: 'press' }) })
  return { ...w, log, heard, ends, to, sends, press, pressElsewhere, refused: () => refused, answers, asked, lose: () => observer?.ended('lost') }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('the site is reached again only after the send made on purpose was stopped and the recording observes', async () => {
  const s = shown()
  assert.equal(await s.record.start(s.to), true)
  assert.deepEqual(s.log, ['empty', 'cut off', 'try', 'tried false', 'record', 'connect', 'open'])
})

test('it does not start, and the window closes, when the hold cannot be shown to work or anything on the way fails', async () => {
  const fail = async () => { throw new Error('no') }
  const cases: Array<[string, Parameters<typeof shown>[0]]> = [
    ['the hook does not ask', { trySend: async () => {} }], ['the page stays', { empty: async () => false }], ['not cut off', { cutOff: fail }],
    ['the send throws', { trySend: fail }], ['no recording', { recordStarts: false }], ['no way back', { connect: fail }], ['the site does not open', { open: async () => false }],
  ]
  for (const [what, over] of cases) {
    const s = shown(over)
    assert.equal(await s.record.start(s.to), false, what)
    assert.equal(s.log.at(-1), 'close', what)
    assert.equal(s.record.notOpened(), what === 'the site does not open', 'only then is it the page and not the hold')
    assert.deepEqual(s.sends(), [false], what)
    if (what !== 'no way back' && what !== 'the site does not open') assert.equal(s.log.includes('connect'), false, what)
  }
})

test('a press then a send: asked over the window, one at a time, and the recording is told what became of each', async () => {
  const s = shown()
  await s.record.start(s.to)
  s.press()
  const first = s.sends(`${SITE}/confirm`)
  const second = s.sends()
  await tick()
  assert.equal(s.answers.length, 1)
  s.answers[0](true)
  await tick(); await tick()
  assert.deepEqual([first, second], [[true], []])
  assert.equal(s.answers.length, 2)
  s.answers[1](false)
  await tick()
  assert.deepEqual(second, [false])
  assert.deepEqual(s.heard.filter(o => o.kind === 'held'), [
    { kind: 'held', method: 'POST', url: `${SITE}/confirm`, nth: 1, stopped: false }, { kind: 'held', method: 'POST', url: `${SITE}/requests`, nth: 2, stopped: true },
  ])
})

test('the showing over, by the person or by itself: what waits is stopped and told, and the window closes', async () => {
  const s = shown()
  await s.record.start(s.to)
  s.press()
  const waiting = s.sends()
  await tick()
  await s.record.stop()
  assert.deepEqual(waiting, [false])
  assert.equal(s.heard.at(-1)?.kind, 'held')
  assert.equal(s.log.at(-1), 'close')
  s.answers[0](true)
  await tick()
  assert.deepEqual(waiting, [false], 'an answer after the end sends nothing')
  const lost = shown()
  await lost.record.start(lost.to)
  lost.press()
  const last = lost.sends()
  assert.deepEqual(last, [])
  lost.lose()
  assert.deepEqual(last, [false])
  assert.deepEqual(lost.ends, ['lost'])
  assert.equal(lost.log.at(-1), 'close')
  assert.deepEqual(lost.sends(), [false])
})

test('the question says what was pressed, where it goes without its values, and that a second send of one press may be the real one', async () => {
  const s = shown()
  await s.record.start(s.to)
  s.press('確認へ')
  s.sends(`${SITE}/orders/48213/confirm?name=${encodeURIComponent('山田')}`)
  s.sends(`${SITE}/orders`)
  await tick()
  s.answers[0](true)
  await tick(); await tick()
  s.answers[1](false)
  await tick()
  // The next press counts from one again; one with no words of its own says so.
  s.press(null)
  s.sends()
  await tick(); await tick()
  // Nor does one on a part the recording knows nothing of borrow the words of the press before it.
  s.answers[2](false)
  s.press('確認へ')
  s.pressElsewhere()
  s.sends()
  await tick(); await tick()
  await s.record.stop()
  assert.deepEqual(s.asked, [
    { pressed: '確認へ', to: '/orders/{n}/confirm', nth: 1 }, { pressed: '確認へ', to: '/orders', nth: 2 }, { pressed: null, to: '/requests', nth: 1 }, { pressed: null, to: '/requests', nth: 1 },
  ])
  assert.match(HELD_SEND_WORDS.message('確認へ'), /「確認へ」/)
  assert.doesNotMatch(HELD_SEND_WORDS.message(null), /「/)
  assert.doesNotMatch(HELD_SEND_WORDS.detail({ to: '/orders', nth: 1 }), /本当の申請かもしれません/)
  assert.match(HELD_SEND_WORDS.detail({ to: '/orders', nth: 2 }), /送り先：\/orders\n.*2件目.*本当の申請かもしれません/)
})

test('a connection kept open is refused and told once, and the showing goes on', async () => {
  const s = shown()
  const socket = () => { const got: boolean[] = []; s.hold.take({ url: 'wss://parts.example.test/live', method: 'GET', resourceType: 'webSocket', fromWindow: true }, g => got.push(g)); return got }
  await s.record.start(s.to)
  assert.deepEqual([socket(), socket()], [[false], [false]])
  assert.equal(s.refused(), 1)
  assert.deepEqual([s.ends, s.log.includes('close')], [[], false])
})

test('a send that is here before its own press is told: asked about by that press, not the one before; with none on its way, stopped as the page\'s own', async () => {
  const s = shown({ heard: () => new Promise(resolve => { setImmediate(resolve) }) })
  await s.record.start(s.to)
  const alone = s.sends(`${SITE}/draft`)
  await tick(); await tick()
  assert.deepEqual([alone, s.asked], [[false], []])
  s.press('日程を見る')
  s.sends()
  s.press('申し込む')
  await tick(); await tick()
  await s.record.stop()
  assert.deepEqual(s.asked, [{ pressed: '申し込む', to: '/requests', nth: 1 }])
})
