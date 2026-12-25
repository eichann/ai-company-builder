// The hold of a site's window opened to show work without sending it (electron/browser-send-hold.ts): nothing that could
// change the site leaves without the person's answer to that one send.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSendHold, SEND_HOLD_LIMITS, type HeldSend, type HoldableRequest } from '../electron/browser-send-hold'

const SITE = 'https://parts.example.test'
function world(over: { waiting?: (s: HeldSend) => void; stay?: () => void } = {}) {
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
  const pass = (ms: number) => { clock += ms; for (const t of [...timers]) if (t.at <= clock) { timers.delete(t); t.fn() } }
  return { hold, ask, pass, log, asked, timers }
}

test('a read goes by itself; every other method waits, one the app does not know included', () => {
  const w = world()
  for (const method of ['GET', 'HEAD', 'get']) assert.deepEqual(w.ask({ method }), { taken: false, answers: [] })
  for (const method of ['POST', 'put', 'PATCH', 'DELETE', 'OPTIONS', 'REPORT']) assert.deepEqual(w.ask({ method }), { taken: true, answers: [] }, method)
  assert.equal(w.hold.waiting().length, 6)
})

test('letting one go lets that one go only: the same address again waits again', () => {
  const w = world()
  const confirm = w.ask()
  assert.equal(w.hold.decide(w.asked[0].id, true), true)
  assert.deepEqual(confirm.answers, [true])
  const real = w.ask()
  assert.deepEqual(real.answers, [])
  assert.deepEqual(w.asked.map(s => s.nth), [1, 2])
  assert.equal(w.hold.decide(w.asked[0].id, true), false, 'an old answer pressed again does nothing')
  assert.deepEqual(real.answers, [])
})

test('no answer in time is a stop, and a late 「通す」 sends nothing', () => {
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

test('what nobody is in front of is stopped at once: the background program, a connection kept open', () => {
  const w = world()
  assert.deepEqual(w.ask({ fromWindow: false }), { taken: true, answers: [false] })
  assert.deepEqual(w.ask({ url: 'wss://parts.example.test/live', method: 'GET', resourceType: 'webSocket' }), { taken: true, answers: [false] })
  assert.equal(w.asked.length, 0)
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

test('whether the person just did something is told with the send, and never lets anything go', () => {
  const w = world()
  w.ask()
  w.hold.acted()
  w.pass(SEND_HOLD_LIMITS.pressedMs)
  const soon = w.ask()
  w.pass(1)
  w.ask()
  assert.deepEqual(w.asked.map(s => s.pressed), [false, true, false])
  assert.deepEqual(soon.answers, [])
})

test('a page sending again and again is stopped past the limit, and a card that cannot be shown is a stop', () => {
  const w = world()
  for (let i = 0; i < SEND_HOLD_LIMITS.waiting; i++) assert.deepEqual(w.ask().answers, [])
  assert.deepEqual(w.ask().answers, [false])
  assert.equal(w.asked.length, SEND_HOLD_LIMITS.waiting)
  const broken = world({ waiting: () => { throw new Error('no card') } })
  assert.deepEqual(broken.ask().answers, [false])
})
