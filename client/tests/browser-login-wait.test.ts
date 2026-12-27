// A run stopped at a site's sign-in while its member is away (electron/features/browser/login-wait.ts): when the server is
// asked to tell them, and when it never is.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createLoginWaits } from '../electron/features/browser/login-wait'
import type { BrowserLinesAnswer, BrowserRunsApi } from '../electron/features/browser/lines-api'

const MIN = 60_000
const CO = 'co-1'
const HOST = 'shop.example.com'

function world() {
  const w = { at: 0, user: 'u-1' as string | null, front: false, idle: 0, told: [] as string[][], answer: { kind: 'ok', value: { told: true } } as BrowserLinesAnswer, look: null as (() => void) | null, runs: 0, heard: true }
  const waits = createLoginWaits({
    userId: () => w.user, now: () => w.at,
    person: { inFront: () => w.front, idleMs: () => w.idle },
    tell: async (companyId, runId) => { w.told.push([companyId, runId]); return w.answer },
    every: look => { w.look = look; return () => { w.look = null } },
  })
  const api = waits.watching<Pick<BrowserRunsApi, 'runStart' | 'runFinish'>>({
    runStart: async () => ({ kind: 'ok', value: { runId: `bo_${++w.runs}` } }),
    runFinish: async () => (w.heard ? { kind: 'ok', value: { state: 'stopped' } } : { kind: 'no-answer' }),
  })
  const start = (host = HOST, conversationId = 'conv-1') => api.runStart(CO, { host, conversationId })
  const finish = (reason: 'need-login' | 'need-person' = 'need-login') => api.runFinish(CO, `bo_${w.runs}`, { outcome: 'stopped', reason, steps: [] })
  const stop = async (reason?: 'need-login' | 'need-person') => { await start(); await finish(reason) }
  /** Time passes; the watcher looks every 30 seconds, while it looks at all. */
  const pass = async (minutes: number) => {
    for (let i = 0; i < minutes * 2; i++) { w.at += MIN / 2; w.idle += MIN / 2; w.look?.(); await new Promise(r => setImmediate(r)) }
  }
  return { w, waits, start, finish, stop, pass }
}

test('away for five minutes: the server is asked once, with the run\'s id alone; nothing keeps looking after', async () => {
  const { w, stop, pass } = world()
  await stop()
  await pass(4.5)
  assert.deepEqual(w.told, [])
  await pass(0.5)
  assert.deepEqual(w.told, [[CO, 'bo_1']])
  await pass(20)
  assert.equal(w.told.length, 1)
  assert.equal(w.look, null)
})

test('a stop for another reason is not waited for', async () => {
  const { w, stop, pass } = world()
  await stop('need-person')
  await pass(10)
  assert.deepEqual(w.told, [])
})

test('gone on: a new run on that site, or an answered card of the consultation, ends the wait; another site or consultation does not', async () => {
  for (const [act, told] of [
    [(x: ReturnType<typeof world>) => x.start(), 0], [(x: ReturnType<typeof world>) => x.start('other.example.net'), 1],
    [(x: ReturnType<typeof world>) => x.waits.answered(CO, 'conv-1'), 0], [(x: ReturnType<typeof world>) => x.waits.answered(CO, 'conv-2'), 1],
  ] as const) {
    const x = world()
    await x.stop()
    await x.pass(2)
    await act(x)
    await x.pass(10)
    assert.equal(x.w.told.length, told)
  }
})

test('at ACB (its window in front and the PC used) the member is not told; five minutes after they left, they are', async () => {
  const { w, stop, pass } = world()
  await stop()
  w.front = true
  for (let i = 0; i < 8; i++) { w.idle = 0; await pass(1) }
  assert.deepEqual(w.told, [])
  w.front = false
  await pass(5)
  assert.equal(w.told.length, 1)
})

test('ACB left in front on a PC nobody touches is not someone looking at it', async () => {
  const { w, stop, pass } = world()
  w.front = true
  w.idle = 10_000
  await stop()
  await pass(5)
  assert.equal(w.told.length, 1)
})

test('the server not reached is asked again, until the card\'s time is over', async () => {
  const { w, stop, pass } = world()
  await stop()
  w.answer = { kind: 'no-answer' }
  await pass(6)
  assert.equal(w.told.length, 3)
  w.answer = { kind: 'refused', code: null }
  await pass(5)
  assert.equal(w.told.length, 4)

  const gone = world()
  await gone.stop()
  gone.w.at += 31 * MIN
  await gone.pass(1)
  assert.deepEqual(gone.w.told, [])
  assert.equal(gone.w.look, null)
})

test('signed out, or another account signed in: nothing is told', async () => {
  const out = world()
  await out.stop()
  out.waits.clear()
  await out.pass(10)
  const other = world()
  await other.stop()
  other.w.user = 'u-2'
  await other.pass(10)
  assert.deepEqual([...out.w.told, ...other.w.told], [])
})

test('an end the server hears only on a later try: waited for from then — unless the member answered its card meanwhile', async () => {
  for (const [answered, told] of [[false, 1], [true, 0]] as const) {
    const { w, waits, stop, finish, pass } = world()
    w.heard = false
    await stop()
    if (answered) waits.answered(CO, 'conv-1')
    w.heard = true
    await finish()
    await pass(6)
    assert.equal(w.told.length, told)
  }
})

test('what became of a stop: waiting, then told once the server answered; never told when the wait ran out', async () => {
  const { w, waits, stop, pass } = world()
  await stop()
  assert.equal(waits.settled('bo_1'), 'waiting')
  w.answer = { kind: 'no-answer' }
  await pass(5)
  assert.equal(waits.settled('bo_1'), 'waiting', 'asked, and not heard')
  w.answer = { kind: 'ok', value: { told: true } }
  await pass(1)
  assert.equal(waits.settled('bo_1'), 'told')
  const out = world()
  await out.stop()
  out.w.at += 31 * MIN
  await out.pass(1)
  assert.equal(out.waits.settled('bo_1'), 'no')
})
