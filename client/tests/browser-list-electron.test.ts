/**
 * The same input for each row of a CSV, in a real Electron window through the real wiring
 * (tests/browser-window-harness/list.ts), on two pages that have nothing in common. The rules without a window:
 * browser-list-work.test.ts. Runs where a window can be made (macOS in CI, `client-tests.mjs` MACOS); never shown.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { runHarness } from './browser-window-harness/run'
import { electronPath, skip } from './real-electron'

interface Listed { error?: string; phase: string; states: string[]; sitesAtFirstCard: number; log: string[]; runs: number; respelled: Array<{ column: string }>; site: Array<{ body: string }> }
let result: Record<'goods' | 'seats', Listed> & { again: { error?: string; first: string[]; sent: number; again: { phase: string; look: { state: string; pages: number }; states: string[]; there: string[]; sent: number } } }

before(async () => { if (!skip) result = await runHarness(electronPath(), 'list.ts', 600_000) })

/** Every row went in once, none before the first press; the first was entered again in the site's own way of writing. */
function assertThrough(r: Listed) {
  assert.equal(r.error, undefined, r.error)
  const all = JSON.stringify(r)
  assert.deepEqual([r.phase, r.states], ['finished', ['done', 'done', 'done', 'done']], all)
  assert.equal(r.sitesAtFirstCard, 0, 'nothing reached the site before the first press')
  assert.equal(r.log.filter(l => l === 'press').length, 3, all)
  assert.equal(r.runs, 5, 'four rows, and the first one entered again in the site\'s way')
}

test('a list by a form the browser submits: every row of a CSV goes in once, nothing before the first press, a number in the site\'s own way', { skip }, () => {
  const { goods } = result
  assertThrough(goods)
  const forms = goods.site.map(s => new URLSearchParams(s.body)).map(f => ['nm', 'plc', 'amt', 'kind'].map(k => f.get(k)).join('|'))
  assert.deepEqual(forms.sort(), ['台車|事務室|21000|own', '机 A|会議室|12000|own', '机 B|事務室|13500|own', '棚|会議室|9800|own'].sort())
  assert.deepEqual(goods.respelled.map(x => x.column), ['取得額'])
})

test('a list by a page that saves by itself: every row of a CSV goes in once, nothing before the first press, a day in the site\'s own way', { skip }, () => {
  const { seats } = result
  assertThrough(seats)
  const saved = seats.site.map(s => JSON.parse(s.body) as Record<string, string>).map(b => `${b.day}|${b.who}|${b.status}`)
  assert.deepEqual(saved.sort(), ['2027-02-01|見本 一郎|open', '2027-02-02|見本 花子|open', '2027-02-03|見本 次郎|open', '2027-02-04|見本 三郎|open'].sort())
  assert.deepEqual(seats.respelled.map(x => x.column), ['日にち'])
})

test('the same file again on another PC: the site\'s own list is opened first, and not one row goes in twice', { skip }, () => {
  const { again, first, sent, error } = result.again
  assert.equal(error, undefined, error)
  const all = JSON.stringify(result.again)
  assert.deepEqual([first, sent], [['done', 'done', 'done'], 3], all)
  assert.deepEqual([again.phase, again.look.state, again.sent, again.states], ['finished', 'seen', 0, ['todo', 'todo', 'todo']], all)
  assert.deepEqual(again.there.map(l => l.split(' | ')[0]), ['長机', '演台', '譜面台'], all)
})
