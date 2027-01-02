// How a watched thing is read off a page (shared/browser-watch-search.ts), on two made-up practice screens as the app's own
// reader gives them: a ledger of payments, and a sheet of evaluations where a blank cell means 「まだ」. What is not certain is
// 「分からない」, never 「済み」.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readWatch, type WatchedThing } from '../shared/browser-watch-search'
import { pointPage, type PointPage } from '../shared/browser-point'
import { readHtml } from './site-page'

const page = (html: string): PointPage => pointPage(readHtml(html)!)
const table = (heads: string[], ...rows: string[][]) => `<table><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`
const lineOf = (p: PointPage, ...words: string[]) => p.lines.findIndex(l => words.every(w => l.text.includes(w))) + 1

const PAYMENT: WatchedThing = { title: 'A社の7月分の入金', until: '入金された', keys: ['A社', '7月'] }
const HEADS = ['取引先', '対象月', '請求額', '状態']
const LEDGER = page(`<h2>入金の台帳</h2>${table(HEADS,
  ['A社', '2027年6月', '120,000円', '入金済'], ['A社', '2027年7月', '120,000円', '未入金'], ['B社', '2027年7月', '80,000円', '入金済'])}`)
const answer = (o: object) => JSON.stringify(o)
const at = (p: PointPage, words: string[], o: object, thing = PAYMENT) => readWatch(answer({ line: lineOf(p, ...words), ...o }), p, thing)

test('a ledger: the row of the thing’s own words says how it stands', () => {
  assert.deepEqual(at(LEDGER, ['A社', '7月'], { state: 'not_yet', words: '未入金' }), { kind: 'read', seen: { is: 'not_yet' } })
  const paid = page(table(HEADS, ['A社', '2027年7月', '120,000円', '入金済']))
  assert.deepEqual(at(paid, ['A社'], { state: 'done', words: '入金済' }), { kind: 'read', seen: { is: 'done' } })
})

test('another month’s or another company’s row is never the thing’s', () => {
  assert.deepEqual(at(LEDGER, ['A社', '6月'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  assert.deepEqual(at(LEDGER, ['B社'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  // The 7月 row is not there yet: the 6月 one is not it, whatever the page's heading says of the company.
  const before = page(`<h2>A社の入金</h2>${table(['対象月', '状態'], ['2027年6月', '入金済'])}`)
  assert.deepEqual(at(before, ['6月'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
})

test('two rows that both could be it are unsure', () => {
  const two = page(table(HEADS, ['A社', '2027年7月', '120,000円', '入金済'], ['A社', '2027年7月', '30,000円', '未入金']))
  assert.deepEqual(at(two, ['入金済'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
})

test('a word in the page’s heading does not make one of two rows the thing', () => {
  const two = page(`<h2>A社</h2>${table(['対象月', '状態'], ['2027年7月', '入金済'], ['2027年7月', '未入金'])}`)
  assert.deepEqual(at(two, ['入金済'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  const one = page(`<h2>A社</h2>${table(['対象月', '状態'], ['2027年6月', '未入金'], ['2027年7月', '入金済'])}`)
  assert.deepEqual(at(one, ['7月'], { state: 'done', words: '入金済' }), { kind: 'read', seen: { is: 'done' } })
})

test('lines and blocks that are no table: another one’s words never stand in for the thing’s', () => {
  const lines = page('<h2>入金</h2><div>A社 2027年6月 入金済</div><div>B社 2027年7月 未入金</div>')
  assert.deepEqual(at(lines, ['A社'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  const line = page('<h2>入金</h2><div>A社 2027年7月 入金済</div>')
  assert.deepEqual(at(line, ['A社'], { state: 'done', words: '入金済' }), { kind: 'read', seen: { is: 'done' } })
  assert.deepEqual(at(page('<div>A社 2027年7月 入金済</div><div>A社 2027年7月 未入金</div>'), ['入金済'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  const card = (month: string, state: string) => `<dl><dt>対象月</dt><dd>${month}</dd><dt>状態</dt><dd>${state}</dd></dl>`
  assert.deepEqual(at(page(`<h2>A社</h2>${card('2027年6月', '入金済')}${card('2027年7月', '未入金')}`), ['入金済'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  assert.deepEqual(at(page(`<h2>A社</h2>${card('2027年7月', '入金済')}${card('2027年7月', '未入金')}`), ['入金済'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  assert.deepEqual(at(page(`<h2>A社</h2>${card('2027年7月', '入金済')}`), ['入金済'], { state: 'done', words: '入金済' }), { kind: 'read', seen: { is: 'done' } })
})

test('the thing’s own page: its headings and values carry its words', () => {
  const own = page('<table><tr><th>取引先</th><td>A社</td></tr><tr><th>対象月</th><td>2027年7月</td></tr><tr><th>状態</th><td>入金済</td></tr></table>')
  assert.deepEqual(at(own, ['状態'], { state: 'done', words: '入金済' }), { kind: 'read', seen: { is: 'done' } })
})

test('words that are not on the line, a page cut short, no answer: unsure', () => {
  assert.deepEqual(at(LEDGER, ['A社', '7月'], { state: 'done', words: '入金済' }), { kind: 'unsure' })
  assert.deepEqual(readWatch(answer({ line: lineOf(LEDGER, 'A社', '7月'), state: 'not_yet', words: '未入金' }), { ...LEDGER, truncated: true }, PAYMENT), { kind: 'unsure' })
  for (const a of ['{"state":null}', 'なし', answer({ line: 99, state: 'done', words: '入金済' })]) assert.deepEqual(readWatch(a, LEDGER, PAYMENT), { kind: 'unsure' }, a)
})

test('no word of the screen is handed on, an amount least of all', () => {
  assert.deepEqual(at(LEDGER, ['A社', '7月'], { state: 'done', words: '120,000円' }), { kind: 'read', seen: { is: 'done' } })
})

test('a name is found where a cell or a word starts, and not inside a longer name', () => {
  const thing = (key: string): WatchedThing => ({ ...PAYMENT, keys: [key] })
  const paid = (cell: string, key: string) => at(page(table(['取引先', '状態'], [cell, '入金済'])), ['入金済'], { state: 'done', words: '入金済' }, thing(key)).kind
  for (const [cell, key] of [['山田様', '山田'], ['青空商事の分', '青空商事'], ['南青空商事', '青空商事'], ['小山田', '山田'], ['山田花子', '山田'], ['青空商事販売', '青空商事'], ['さくらい商事', 'さくら'], ['山田ゆうこ', '山田']]) assert.equal(paid(cell, key), 'unsure', cell)
  for (const [cell, key] of [['青空商事', '青空商事'], ['青空商事 御中', '青空商事'], ['担当：山田', '山田'], ['青空商事（本社）', '青空商事']]) assert.equal(paid(cell, key), 'read', cell)
})

const REVIEW: WatchedThing = { title: '佐倉さんの評価', until: '評価が入力された', keys: ['佐倉 花'] }
const SHEET_HEADS = ['氏名', '自己評価', '上長評価']
const sheet = (cell: string) => page(table(SHEET_HEADS, ['佐倉 花', 'A', cell], ['高木 一', '', 'B']))
const blank = (p: PointPage, column = '上長評価', state = 'not_yet') => readWatch(answer({ line: lineOf(p, '佐倉'), state, column }), p, REVIEW)

test('an evaluation sheet: a blank under the heading is 「まだ」', () => {
  assert.deepEqual(blank(sheet('')), { kind: 'read', seen: { is: 'not_yet' } })
  assert.deepEqual(at(sheet('B'), ['佐倉'], { state: 'done', words: 'B' }, REVIEW), { kind: 'read', seen: { is: 'done' } })
})

test('a blank is told from what is missing or hidden, and never says 「済み」', () => {
  assert.deepEqual(blank(sheet('A')), { kind: 'unsure' }, 'filled')
  assert.deepEqual(blank(sheet(''), '役員評価'), { kind: 'unsure' }, 'no such column')
  assert.deepEqual(blank(sheet(''), '上長評価', 'done'), { kind: 'unsure' }, 'a blank is not done')
  assert.deepEqual(blank(sheet('<input value="A">')), { kind: 'unsure' }, 'a field whose words are not read')
  assert.deepEqual(blank(sheet('<img src="a.png" alt="提出済">')), { kind: 'unsure' }, 'a picture')
  assert.deepEqual(blank(page(table(SHEET_HEADS, ['佐倉 花', 'A']))), { kind: 'unsure' }, 'the cell is not there')
  assert.deepEqual(blank(page(table(['氏名', '自己評価', '上長評価', '上長評価'], ['佐倉 花', 'A', '', 'B']))), { kind: 'unsure' }, 'two columns of one name')
})
