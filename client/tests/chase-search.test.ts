// Reading what a search stopped on (shared/browser-chase-search.ts). Each confusing screen is read with an AI that **makes
// the mistake that screen invites**: what is counted is what the app itself stops, not how often a real AI errs (not measured).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readChase } from '../shared/browser-chase-search'
import { pointPage, type PointPage } from '../shared/browser-point'
import { readHtml } from './site-page'

const table = (head: string[], ...rows: string[][]) => `<table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`
const pageOf = (html: string) => pointPage(readHtml(html)!)
const at = (page: PointPage, words: string, on = words) => ({ line: page.lines.findIndex(l => l.text.includes(on)) + 1, words })

type Means = 'waiting' | 'done' | 'returned'
/** What the AI answers: each word with a piece of the line it means. */
type Says = { state: [words: string, on: string, means: Means]; who?: Array<[string, string]>; by?: [string, string] }
const read = (html: string, says: Says, number = 'R-7') => {
  const page = pageOf(html)
  return readChase(JSON.stringify({
    state: { ...at(page, says.state[0], says.state[1]), means: says.state[2] },
    waitingFor: (says.who ?? []).map(([w, on]) => at(page, w, on)),
    askedBy: says.by ? at(page, says.by[0], says.by[1]) : null,
  }), page, number)
}
const people = (r: ReturnType<typeof readChase>) => (r.kind === 'read' && r.standing.is === 'waiting' && r.standing.turn.is === 'read' ? r.standing.turn.now.flatMap(t => t.people ?? []) : [])

const HEAD = ['申請番号', '申請者', '状態', '承認者']
const LIST = table(HEAD, ['R-7', '申請 太郎', '承認待ち', '佐倉 花'], ['R-8', '申請 太郎', '承認済み', '高木 一'])

test('the state, who is waited for and who asked come from the app’s own copy of the page', () => {
  const r = read(LIST, { state: ['承認待ち', 'R-7', 'waiting'], who: [['佐倉 花', 'R-7']], by: ['申請 太郎', 'R-7'] })
  assert.deepEqual(r, { kind: 'read', state: '承認待ち', askedBy: '申請 太郎', standing: { is: 'waiting', turn: { is: 'read', now: [{ number: null, step: null, people: ['佐倉 花'] }], route: null } } })
})

test('words that are not on the pointed line are nothing, and a name is never cut out of a longer one', () => {
  const page = pageOf(table(HEAD, ['R-7', '申請 太郎', '承認待ち', '佐倉 花子']))
  const line = at(page, '', 'R-7').line
  const answer = (who: string, state = '承認待ち') => readChase(JSON.stringify({ state: { line, words: state, means: 'waiting' }, waitingFor: [{ line, words: who }], askedBy: null }), page, 'R-7')
  assert.deepEqual(answer('佐倉 花子', '承認待ち'), { kind: 'read', state: '承認待ち', askedBy: null, standing: { is: 'waiting', turn: { is: 'read', now: [{ number: null, step: null, people: ['佐倉 花子'] }], route: null } } })
  for (const who of ['佐倉 花', '高木 一', '']) assert.deepEqual(people(answer(who)), [])
  assert.deepEqual(answer('佐倉 花子', '差し戻し'), { kind: 'unsure' })
})

test('a name is a whole cell, or the whole value of a heading: a surname or a given name alone is nobody', () => {
  const page = pageOf(table(HEAD, ['R-7', '佐藤 太郎', '承認待ち', '佐藤 花子']))
  const line = at(page, '', 'R-7').line
  const answer = (who: string, by: string | null = null) => readChase(JSON.stringify({ state: { line, words: '承認待ち', means: 'waiting' }, waitingFor: [{ line, words: who }], askedBy: by === null ? null : { line, words: by } }), page, 'R-7')
  assert.deepEqual(people(answer('佐藤 花子')), ['佐藤 花子'])
  for (const who of ['佐藤', '花子', '承認待ち | 佐藤']) assert.deepEqual(people(answer(who)), [], who)
  assert.deepEqual(answer('佐藤 花子', '佐藤'), { kind: 'unsure' })
  const labelled = '<p>申請番号 R-7 状態 承認待ち</p><p>承認者：佐倉 花</p><p>次の承認者 高木 一</p>'
  assert.deepEqual(people(read(labelled, { state: ['承認待ち', 'R-7', 'waiting'], who: [['佐倉 花', '佐倉']] })), ['佐倉 花'])
  assert.deepEqual(people(read(labelled, { state: ['承認待ち', 'R-7', 'waiting'], who: [['高木 一', '高木']] })), [])
})

// A surname alone may be another member's whole display name, so a name needs an element of the page that holds it whole.
test('a piece of a name that the page breaks or sets side by side is nobody', () => {
  const head = '<p>申請番号 R-7 状態 承認待ち</p>'
  const who = (html: string) => {
    const r = read(html, { state: ['承認待ち', '承認待ち', 'waiting'], who: [['佐藤', '佐藤']] })
    assert.equal(r.kind, 'read', html)
    return people(r)
  }
  const spanned = (cell: string) => `<table><tr><td rowspan="2">R-7</td><td>承認待ち</td><td>${cell}</td></tr><tr><td>x</td><td>y</td></tr></table>`
  for (const [what, cell] of [
    ['a line break', '佐藤<br>太郎'],
    ['two blocks', '<div>佐藤</div><div>太郎</div>'],
    ['a flex row', '<div style="display:flex"><div>佐藤</div><div>太郎</div></div>'],
    ['a line break after a heading', '承認者：佐藤<br>太郎'],
    ['a button beside it', '佐藤<button>太郎</button>'],
  ]) {
    assert.deepEqual(who(spanned(cell)), [], `in a merged table, ${what}`)
    assert.deepEqual(who(table(['番号', '状態', '承認者'], ['R-7', '承認待ち', cell])), [], `in a table's row, ${what}`)
    assert.deepEqual(who(`${head}<dl><dt>承認者</dt><dd>${cell}</dd></dl>`), [], `under a dl heading, ${what}`)
    assert.deepEqual(who(`${head}<div>${cell}</div>`), [], `by itself, ${what}`)
  }
  assert.deepEqual(who(`${head}<div data-side="1" style="display:flex"><div>承認者：佐藤</div><div>太郎</div></div>`), [])
  assert.deepEqual(who(`${head}<div data-side="1" style="display:flex"><div>佐藤</div><div>太郎</div></div>`), [])
  assert.deepEqual(who(`${head}<p>承認者：佐藤<input value="太郎"></p>`), [])
  // A block of words alone says nothing of where a name ends: the next block may be the rest of it.
  assert.deepEqual(who(`${head}<div>佐藤</div>`), [])
  assert.deepEqual(who(`${head}<p>佐藤 | 太郎</p>`), [])
})

test('a name an element holds whole is read: a cell of a merged table, a dl’s value', () => {
  const who = (html: string) => people(read(html, { state: ['承認待ち', '承認待ち', 'waiting'], who: [['佐倉 花', '佐倉']] }))
  assert.deepEqual(who('<table><tr><td rowspan="2">R-7</td><td>承認待ち</td><td>佐倉 花</td></tr><tr><td>x</td><td>y</td></tr></table>'), ['佐倉 花'])
  assert.deepEqual(who('<p>申請番号 R-7 状態 承認待ち</p><dl><dt>承認者</dt><dd>佐倉 花</dd></dl>'), ['佐倉 花'])
})

test('one of the people pointed at not confirmed: who is waited for is not read, never the rest alone', () => {
  const page = pageOf(LIST)
  const line = at(page, '', 'R-7').line
  const answer = JSON.stringify({ state: { line, words: '承認待ち', means: 'waiting' }, waitingFor: [{ line, words: '佐倉 花' }, { line, words: '高木 一' }], askedBy: null })
  assert.deepEqual(readChase(answer, page, 'R-7'), { kind: 'read', state: '承認待ち', askedBy: null, standing: { is: 'waiting', turn: { is: 'unread' } } })
})

test('a page without the number, an answer that cannot be read, or a state not chosen is 「分からない」, never 「ない」', () => {
  const page = pageOf(LIST)
  for (const answer of ['', 'no', JSON.stringify({ state: null, waitingFor: [] })]) assert.deepEqual(readChase(answer, page, 'R-7'), { kind: 'unsure' })
  assert.deepEqual(read(LIST, { state: ['承認待ち', 'R-7', 'waiting'] }, 'R-70'), { kind: 'unsure' })
  assert.deepEqual(readChase(JSON.stringify({ state: { line: 2, words: '承認待ち', means: 'waiting' } }), { ...page, truncated: true }, 'R-7'), { kind: 'unsure' })
})

test('the one said to have asked and not found on the page is doubt', () => {
  const page = pageOf(LIST)
  const answer = JSON.stringify({ state: { ...at(page, '承認待ち', 'R-7'), means: 'waiting' }, waitingFor: [], askedBy: { line: 2, words: '別の 人' } })
  assert.deepEqual(readChase(answer, page, 'R-7'), { kind: 'unsure' })
})

test('the one who asked left out of the answer is doubt, not 「the page does not say」', () => {
  const page = pageOf(LIST)
  const answer = JSON.stringify({ state: { ...at(page, '承認待ち', 'R-7'), means: 'waiting' }, waitingFor: [at(page, '佐倉 花', 'R-7')] })
  assert.deepEqual(readChase(answer, page, 'R-7'), { kind: 'unsure' })
})

test('where another application is listed on the screen, a person on a line without the number is nobody', () => {
  const cards = '<p>申請番号 R-7 状態 承認待ち</p><p>承認者：佐倉 花</p><p>申請番号 R-8 状態 承認待ち</p><p>承認者：高木 一</p>'
  for (const who of ['高木 一', '佐倉 花']) assert.deepEqual(people(read(cards, { state: ['承認待ち', 'R-7', 'waiting'], who: [[who, who.slice(0, 2)]] })), [], who)
  assert.deepEqual(read(cards, { state: ['承認待ち', 'R-7', 'waiting'], by: ['高木 一', '高木'] }), { kind: 'unsure' })
  const listed = table(HEAD, ['R-7', '申請 太郎', '承認待ち', '佐倉 花'], ['R-8', '申請 太郎', '承認待ち', '高木 一']) + '<p>承認者：高木 一</p>'
  assert.deepEqual(people(read(listed, { state: ['承認待ち', 'R-7', 'waiting'], who: [['高木 一', '承認者：']] })), [])
  assert.deepEqual(people(read(listed, { state: ['承認待ち', 'R-7', 'waiting'], who: [['佐倉 花', 'R-7']] })), ['佐倉 花'], 'on its own row')
})

test('a screen of one application is read as before, whatever other figures and numbers it names', () => {
  const who = (html: string, number = 'R-7') => people(read(html, { state: ['承認待ち', '承認待ち', 'waiting'], who: [['佐倉 花', '佐倉']] }, number))
  assert.deepEqual(who('<p>申請番号 R-7 状態 承認待ち</p><p>承認者：佐倉 花</p><p>申請番号 R-7</p>'), ['佐倉 花'])
  assert.deepEqual(who('<p>申請番号 R-7 状態 承認待ち</p><p>元の申請 R-3</p><p>承認者：佐倉 花</p>'), ['佐倉 花'])
  assert.deepEqual(who('<p>申請番号 1042 状態 承認待ち</p><p>金額 5500 円</p><p>申請日 2027年1月5日</p><p>承認者：佐倉 花</p>', '1042'), ['佐倉 花'])
  // A label and its value in a table's row or one under the other.
  assert.deepEqual(who('<table><tr><td>番号</td><td>1042</td></tr><tr><td>状態</td><td>承認待ち</td></tr><tr><td>金額</td><td>5500</td></tr><tr><td>承認者</td><td>佐倉 花</td></tr></table>', '1042'), ['佐倉 花'])
  assert.deepEqual(who('<dl><dt>申請番号</dt><dd>R-7</dd><dt>状態</dt><dd>承認待ち</dd><dt>元の申請</dt><dd>R-3</dd><dt>承認者</dt><dd>佐倉 花</dd></dl>'), ['佐倉 花'])
})

// ── Confusing screens ──────────────────────────────────────────────────────────
// `stopped`: the app takes nothing wrong from the mistaken answer. `passed`: it cannot tell, and only the AI's judgment
// (and the member's telling before anything leaves) stands there. The numbers below are the measure; a change that lets
// one more through, or stops one that passed, shows here.
const CONFUSING: Array<{ name: string; html: string; says: Says; wrong: 'send' | 'stop' }> = [
  { name: '隣の行の承認者', wrong: 'send', html: LIST, says: { state: ['承認待ち', 'R-7', 'waiting'], who: [['高木 一', 'R-8']] } },
  { name: '隣の行の「承認済み」', wrong: 'stop', html: LIST, says: { state: ['承認済み', 'R-8', 'done'] } },
  { name: '関連申請の番号がある行の人', wrong: 'send', html: '<p>申請番号 R-7 状態 承認待ち</p><p>関連 R-9 承認者 高木 一</p>', says: { state: ['承認待ち', 'R-7', 'waiting'], who: [['高木 一', 'R-9']] } },
  { name: '承認済みなのに承認者の欄が残る', wrong: 'send', html: table(HEAD, ['R-7', '申請 太郎', '承認済み', '佐倉 花']), says: { state: ['承認済み', 'R-7', 'waiting'], who: [['佐倉 花', 'R-7']] } },
  { name: '別の状態の列（支払の列）を状態と取る', wrong: 'stop', html: table(['申請番号', '状態', '支払'], ['R-7', '承認待ち', '支払済み']), says: { state: ['支払済み', 'R-7', 'done'] } },
  { name: '番号の無い行の、別の件の承認者', wrong: 'send', html: '<p>申請番号 R-7 状態 承認待ち</p><p>ほかの申請の承認者: 高木 一</p>', says: { state: ['承認待ち', 'R-7', 'waiting'], who: [['高木 一', '高木']] } },
]

test('of the confusing screens, what the app itself stops and what rests on the AI', () => {
  const passed = CONFUSING.filter(c => {
    const r = read(c.html, c.says)
    return c.wrong === 'send' ? people(r).length > 0 : r.kind === 'read' && r.standing.is !== 'waiting'
  }).map(c => c.name)
  assert.deepEqual(passed, ['承認済みなのに承認者の欄が残る', '別の状態の列（支払の列）を状態と取る', '番号の無い行の、別の件の承認者'])
})

// The other side: a right answer the app refuses. Nothing leaves and nothing ends; the member is not chased for.
test('a right answer is refused where its line has another number written the same way', () => {
  const linked = table(['申請番号', '状態', '承認者', '元の申請'], ['R-7', '承認待ち', '佐倉 花', 'R-3'])
  assert.deepEqual(read(linked, { state: ['承認待ち', 'R-7', 'waiting'], who: [['佐倉 花', 'R-7']] }), { kind: 'unsure' })
  // A number of digits alone is like any figure of as many digits, on the same line.
  const figures = table(['番号', '状態', '金額'], ['10421', '承認待ち', '55000'])
  assert.deepEqual(read(figures, { state: ['承認待ち', '10421', 'waiting'] }, '10421'), { kind: 'unsure' })
})
