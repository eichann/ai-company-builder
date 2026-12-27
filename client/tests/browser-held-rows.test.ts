/** Rows held between a site's file and where they go (features/browser/held-rows.ts): whose they are, how long, and what an AI is told. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHeldRows } from '../electron/features/browser/held-rows'
import type { TakenRows } from '../shared/browser-table-count'

const taken = (n = 2): TakenRows => ({ columns: ['番号', '名前'], rows: Array.from({ length: n }, (_, i) => [`A-${i}`, `見本${i}`]), key: 0, keyTrouble: null })
function world() {
  const at = { server: 's1', user: 'u1' as string | null, now: 0 }
  return { at, store: createHeldRows({ server: () => at.server, userId: () => at.user, now: () => at.now }) }
}

test('an AI is told a name, how many and whether they are named: never a heading or a cell', () => {
  const { store } = world()
  const told = store.begin('c1', 'talk')!.hold(taken())!
  assert.deepEqual({ ...told, rows: '' }, { rows: '', count: 2, named: true })
  assert.match(told.rows, /^rows_[0-9a-f]{16}$/)
  assert.deepEqual(store.of('c1', 'talk', told.rows)?.rows, [['A-0', '見本0'], ['A-1', '見本1']])
  const twice = store.begin('c1', 'talk')!.hold({ ...taken(), key: null, keyTrouble: { column: 0, empty: [], twice: [0, 1] } })!
  assert.equal(twice.named, false)
  assert.deepEqual(store.of('c1', 'talk', twice.rows)?.keyTrouble, { column: 0, empty: [], twice: [0, 1] })
})

test('only the member, company, consultation and server they were read for get them', () => {
  const { at, store } = world()
  const { rows } = store.begin('c1', 'talk')!.hold(taken())!
  assert.equal(store.of('c2', 'talk', rows), null)
  assert.equal(store.of('c1', 'other', rows), null)
  assert.equal(store.of('c1', null, rows), null)
  at.user = 'u2'; assert.equal(store.of('c1', 'talk', rows), null)
  at.user = 'u1'; at.server = 's2'; assert.equal(store.of('c1', 'talk', rows), null)
  at.server = 's1'; assert.notEqual(store.of('c1', 'talk', rows), null)
  assert.equal(store.begin('c1', null), null)
  at.user = null; assert.equal(store.begin('c1', 'talk'), null)
})

test('what was begun before a sign-out holds nothing after it, for the same member either', () => {
  const { store } = world()
  const begun = store.begin('c1', 'talk')!
  const { rows } = begun.hold(taken())!
  store.clear()
  assert.equal(store.of('c1', 'talk', rows), null)
  assert.equal(begun.hold(taken()), null)
  assert.notEqual(store.begin('c1', 'talk')!.hold(taken()), null)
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

test('nobody changes what is held, nor by what they gave', () => {
  const { store } = world()
  const given = taken()
  const { rows } = store.begin('c1', 'talk')!.hold(given)!
  given.rows[0][0] = 'x'
  const got = store.of('c1', 'talk', rows)!
  assert.equal(got.rows[0][0], 'A-0')
  assert.throws(() => { (got.rows[0] as string[])[0] = 'x' })
  assert.throws(() => { (got.rows as string[][]).push([]) })
})
