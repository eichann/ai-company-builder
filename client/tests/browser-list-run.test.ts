// How a list goes (shared/browser-list-run.ts; owner decision 2026-12-24, 案2). Fictional rows. Guards: one name per list; a
// row that ended never goes again under its name nor without a new press; two rows in a row that ended before being sent
// stop the rest; a row in doubt stands everything still.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { LIST_WORDS, listEdited, type ListEdits, type ListRowState, type ListTable } from '../shared/browser-list'
import { again, answered, editedBy, goOn, itemOf, leftOutBefore, markThere, nextRow, pressRest, putRight, reopened, rowEnded, sending, startList, stopped, takeBefore, waits, type ListRun } from '../shared/browser-list-run'
import type { PutRight } from '../shared/browser-already-there'

const table: ListTable = { columns: ['品名', '置き場所', '金額'], rows: Array.from({ length: 20 }, (_, i) => [`机 ${i + 1}`, i % 4 === 0 ? '会議室' : '事務室', `${20_000 + i * 100}円`]) }
let ids = 0
const start = () => startList(table, () => `id${++ids}`)
type Ended = Exclude<ListRowState, 'todo' | 'sending'>
/** Sends the next rows with these ends, as the app does. */
const send = (run: ListRun, ...ends: Ended[]) => ends.reduce((r, state) => {
  const row = nextRow(r)
  assert.notEqual(row, null, `no row to send for ${state}`)
  return rowEnded(sending(r, row as number), row as number, { state })
}, run)
const states = (r: ListRun) => Object.fromEntries(Object.entries(r.states).map(([k, v]) => [k, v.state]))
const pressed = () => pressRest(send(start(), 'done', 'done'))

describe('a list from its first rows to its end', () => {
  it('two rows on their own, the second unlike the first; then nothing until the press, then each once', () => {
    let r = send(start(), 'done')
    assert.equal(nextRow(r), 1)
    r = send(r, 'done')
    assert.deepEqual([r.phase, nextRow(r)], ['rest', null])
    r = pressRest(r)
    assert.equal(r.pressed.length, 18)
    r = send(r, ...Array.from({ length: 18 }, () => 'done' as const))
    assert.deepEqual([r.phase, nextRow(r)], ['finished', null])
  })
  it('the second row is the one least like the first, never an odd one', () => {
    const rows = [['机', '会議室', '1'], ['椅子', '会議室', '1'], ['棚', '', '9'], ['台', '事務室', '2']]
    assert.equal(nextRow(send(startList({ columns: ['品名', '置き場所', '数'], rows }, () => 'x'), 'done')), 3)
  })
  it('a first row not in is not one of the two', () => {
    assert.equal(send(start(), 'done', 'refused').phase, 'first')
  })
  it('a row left out goes on none of the three ways: the first ones, the one press, its own card', () => {
    const out = (r: ListRun, row: number): ListRun => ({ ...r, edits: { ...r.edits, go: { ...r.edits.go, [row]: false } } })
    const first = start()
    assert.notEqual(nextRow(out(first, nextRow(first)!)), nextRow(first))
    const run = pressed()
    const next = nextRow(run)!
    assert.ok(run.pressed.includes(next))
    assert.equal(nextRow(out(run, next)), run.pressed.find(row => row !== next))
    const rest = send(start(), 'done', 'done')
    assert.ok(!pressRest(out(rest, next)).pressed.includes(next))
    const each: ListRun = { ...run, phase: 'each', pressed: [], each: [next] }
    assert.deepEqual([nextRow(each), nextRow(out(each, next))], [next, null])
  })
  it('each list has a name of its own, also for the very same table', () => {
    const [a, b] = [start(), start()]
    assert.notEqual(a.origin, b.origin)
    assert.match(a.origin, /^[A-Za-z0-9._:-]{1,80}$/)
    assert.match(itemOf(a, 0), /^[A-Za-z0-9._:-]{1,80}$/)
  })
  it('one at a time: nothing goes while a row is on its way', () => {
    const r = sending(pressed(), 2)
    assert.equal(nextRow(r), null)
  })
})

describe('standing still', () => {
  it('two rows in a row that did not get in, whichever way, stop the rest with the reason; one in between that did does not', () => {
    for (const [a, b] of [['not-sent', 'not-sent'], ['refused', 'refused'], ['refused', 'not-sent']] as const) {
      assert.equal(send(pressed(), a, 'done', b).phase, 'running')
      let r = send(pressed(), a)
      r = rowEnded(sending(r, nextRow(r) as number), nextRow(r) as number, { state: b, why: '画面が変わりました' })
      assert.deepEqual([r.stop, nextRow(r)], [{ kind: 'could-not', why: '2 件続けて入りませんでした（画面が変わりました）' }, null])
    }
  })
  it('a row in doubt: nothing goes until the answer; in or not, the next row follows and it is not sent again', () => {
    const r = send(pressed(), 'unknown')
    assert.deepEqual([r.stop, nextRow(r), nextRow(goOn(r)), again(r)], [{ kind: 'unknown', row: 2 }, null, null, r])
    for (const was of [true, false]) {
      const on = answered(r, 2, was)
      assert.deepEqual([on.phase, nextRow(on), on.states[2]], ['running', 3, was ? { state: 'done', byPerson: true } : { state: 'not-sent' }])
    }
  })
  it('stopped by the member while a row is in doubt: going on still sends nothing', () => {
    assert.equal(nextRow(goOn(stopped(send(pressed(), 'unknown'), { kind: 'person' }))), null)
  })
  it('stopped by the member or by a login, it goes on with the same press; stopped by the time, only with another', () => {
    for (const stop of [{ kind: 'person' }, { kind: 'login', row: 2 }] as const) assert.equal(nextRow(goOn(stopped(pressed(), stop))), 2)
    const late = stopped(pressed(), { kind: 'could-not', why: '時間' })
    assert.equal(nextRow(goOn(late)), null)
    assert.deepEqual([again(late).phase, nextRow(again(late)), nextRow(pressRest(again(late)))], ['rest', null, 2])
  })
  it('another approval of the Skill: two rows are looked at anew', () => {
    const r = again(stopped(pressed(), { kind: 'could-not', why: '承認', firsts: true }))
    assert.deepEqual([r.phase, nextRow(r) !== null, send(r, 'done').phase, send(r, 'done', 'done').phase], ['first', true, 'first', 'rest'])
  })
})

describe('sending a row again', () => {
  it('a row not in goes again under another name and after another press only; one done never', () => {
    let r = send(pressed(), 'done', 'not-sent', ...Array.from({ length: 16 }, () => 'done' as const))
    assert.equal(r.phase, 'finished')
    const before = itemOf(r, 3)
    r = again(r)
    assert.notEqual(itemOf(r, 3), before)
    assert.deepEqual([r.phase, nextRow(r)], ['rest', null])
    r = pressRest(r)
    assert.deepEqual(r.pressed, [3])
  })
  it('one the site refused waits until its value is put right or it is chosen', () => {
    let r = again(send(pressed(), 'refused', ...Array.from({ length: 17 }, () => 'done' as const)))
    assert.equal(pressRest(r).phase, 'rest')
    r = { ...r, edits: { ...r.edits, go: { 2: true } } }
    assert.deepEqual(pressRest(r).pressed, [2])
  })
})

describe('the app closed on the way', () => {
  it('a row on its way is in doubt, how far it went is kept, and nothing more goes without a new press', () => {
    const r = reopened(sending(send(pressed(), 'done', 'refused'), 4))
    assert.deepEqual(states(r), { 0: 'done', 1: 'done', 2: 'done', 3: 'refused', 4: 'unknown' })
    const on = answered(r, 4, true)
    assert.deepEqual([on.phase, nextRow(on)], ['rest', null])
    const none = reopened(send(pressed(), 'done'))
    assert.deepEqual([none.stop, nextRow(goOn(none)), again(none).phase], [{ kind: 'could-not', why: 'アプリが閉じました' }, null, 'rest'])
  })
  it('closed while signed out with rows in: which account is asked about where nothing tells it', () => {
    const out = stopped(send(pressed(), 'done'), { kind: 'login', row: 3 })
    assert.deepEqual([reopened(out).stop, reopened(out, 'mark').stop].map(s => s?.kind === 'could-not' && s.why), [LIST_WORDS.reopenedLogin, LIST_WORDS.reopened])
  })
})

describe('a row seen at the site', () => {
  const seen = () => markThere(start(), { 0: 'line' }, () => false)
  const edited = (r: ListRun, edits: ListEdits, before: PutRight = {}) => editedBy(r, edits, putRight(before, listEdited(table, r.edits), listEdited(table, edits)))
  const go = (r: ListRun, row: number): ListRun => edited(r, { ...r.edits, go: { ...r.edits.go, [row]: true } })
  it('stays out until the member chose that very row or put it right; other edits, and the rows of an earlier list taken back, do not take it in', () => {
    assert.equal(waits(seen(), 0), false)
    assert.equal(waits(edited(seen(), { cells: { 1: { 1: '倉庫' } }, go: { 1: true } }), 0), false)
    assert.equal(waits(go(seen(), 0), 0), true)
    assert.equal(waits(edited(seen(), { cells: { 0: { 1: '倉庫' } }, go: {} }), 0), true)
    // Put back to what was looked for, it is there again.
    const other = { cells: { 0: { 1: '倉庫' } }, go: {} }
    const put = putRight({}, table, listEdited(table, other))
    assert.deepEqual(put, { 0: table.rows[0] })
    assert.equal(waits(edited(edited(seen(), other), { cells: { 0: { 1: table.rows[0][1] } }, go: {} }, put), 0), false)
    const both = markThere(leftOutBefore(start(), [0, 1]), { 0: 'line' }, () => false)
    const taken = takeBefore({ ...both, phase: 'rest' })
    assert.deepEqual([waits(taken, 0), waits(taken, 1)], [false, true])
  })
  it('looked at anew, a row this list sent is there because of it: it stays done', () => {
    const run = send(start(), 'done')
    assert.deepEqual(markThere(run, { 0: 'line', 1: 'line' }, () => false).states, { 0: { state: 'done' }, 1: { state: 'todo', there: { line: 'line' } } })
  })
  it('the site\'s way of writing its column takes no row in', () => {
    const run = seen()
    assert.equal(waits({ ...run, edits: { ...run.edits, cells: { 0: { 2: '20000' } } } }, 0), false)
  })
  it('chosen, it is never one of the press; not sent or refused after all, it is still one seen at the site', () => {
    const rest = send(start(), 'done', 'done')
    const row = nextRow(pressRest(rest))!
    const run = pressRest(go(markThere(rest, { [row]: 'line' }, () => false), row))
    assert.deepEqual([run.pressed.includes(row), run.each], [false, [row]])
    for (const state of ['not-sent', 'refused'] as const) {
      const at: ListRun = { ...run, phase: 'each', pressed: [] }
      const back = again(rowEnded(sending(at, row), row, { state }))
      assert.deepEqual(back.states[row].there, { line: 'line' }, state)
    }
    // In doubt after it went, the app closed meanwhile or not, whatever the member answers: it never joins the one press.
    const doubt = rowEnded(sending({ ...run, phase: 'each', pressed: [] }, row), row, { state: 'unknown' })
    for (const at of [doubt, reopened(sending({ ...run, phase: 'each', pressed: [] }, row))]) {
      for (const was of [true, false, 'taken'] as const) assert.deepEqual(answered(at, row, was).states[row].there, { line: 'line' }, String(was))
      const back = again(stopped(answered(at, row, false), { kind: 'person' }))
      assert.deepEqual([waits(back, row), pressRest({ ...back, phase: 'rest' }).pressed.includes(row)], [true, false])
    }
  })
})
