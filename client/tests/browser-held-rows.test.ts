/** Rows held between a site's file and where they go (features/browser/held-rows.ts): whose they are, how long, and what an AI is told. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHeldRows } from '../electron/features/browser/held-rows'
import type { ReceivedRows } from '../shared/browser-rows-to-list'

const taken = (n = 2): ReceivedRows => ({ columns: ['番号', '名前'], rows: Array.from({ length: n }, (_, i) => [`A-${i}`, `見本${i}`]), above: [], leftOut: [], from: { site: 'a.test', at: '', asked: '', period: null } })
function world() {
  const at = { server: 's1', user: 'u1' as string | null, signIn: 1, now: 0 }
  return { at, store: createHeldRows({ serverUrl: () => at.server, cookies: () => ['same'], userId: () => at.user, generation: () => at.signIn }, () => at.now) }
}

test('an AI is told a name and how many: never a heading or a cell', () => {
  const { store } = world()
  const told = store.begin('c1', 'talk')!.hold(taken())!
  assert.deepEqual({ ...told, rows: '' }, { rows: '', count: 2 })
  assert.match(told.rows, /^rows_[0-9a-f]{16}_2$/)
  assert.deepEqual(store.of('c1', 'talk', told.rows), taken())
})

test('only the member, company, consultation and server they were read for get them', () => {
  const { at, store } = world()
  const { rows } = store.begin('c1', 'talk')!.hold(taken())!
  assert.equal(store.of('c2', 'talk', rows), null)
  assert.equal(store.of('c1', 'other', rows), null)
  assert.equal(store.of('c1', null, rows), null)
  assert.deepEqual(store.of('c1', 'talk', rows), taken())
  for (const other of [{ user: 'u2' }, { server: 's2' }, { signIn: 2 }]) {
    const w = world()
    const mine = w.store.begin('c1', 'talk')!.hold(taken())!.rows
    Object.assign(w.at, other)
    assert.equal(w.store.of('c1', 'talk', mine), null, JSON.stringify(other))
  }
  assert.equal(store.begin('c1', null), null)
  at.user = null; assert.equal(store.begin('c1', 'talk'), null)
})

test('what was begun before a sign-out holds nothing after it, for the same member either', () => {
  const { at, store } = world()
  const begun = store.begin('c1', 'talk')!
  at.signIn++
  assert.equal(begun.hold(taken()), null)
  assert.notEqual(store.begin('c1', 'talk')!.hold(taken()), null)
})

test('a sign-out empties it at once', () => {
  const { store } = world()
  const { rows } = store.begin('c1', 'talk')!.hold(taken())!
  store.clear()
  assert.equal(store.of('c1', 'talk', rows), null)
})

test('two hours, and three to a consultation: the oldest goes, another consultation keeps its own', () => {
  const { at, store } = world()
  const hold = (talk: string) => store.begin('c1', talk)!.hold(taken())!.rows
  const other = hold('other')
  const all = [1, 2, 3, 4].map(() => hold('talk'))
  assert.deepEqual(all.map(r => store.of('c1', 'talk', r) !== null), [false, true, true, true])
  assert.notEqual(store.of('c1', 'other', other), null)
  at.now = 2 * 60 * 60_000 - 1; assert.notEqual(store.of('c1', 'talk', all[3]), null)
  at.now++; assert.equal(store.of('c1', 'talk', all[3]), null)
})
