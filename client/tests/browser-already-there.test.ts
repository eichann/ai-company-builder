// Which rows are at the site already (shared/browser-already-there.ts): what the app holds an AI's answer to. Fictional rows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALREADY_THERE_LIMITS, ALREADY_THERE_WORDS, BROWSER_ALREADY_THERE_PROMPT, alreadyThereMaterial, readAlreadyThere, seenPages } from '../shared/browser-already-there'

const pages = (...texts: string[]) => { const s = seenPages(); for (const t of texts) s.add(t, false); return s.all() }
const TWO = pages('一覧\n机 A\t会議室\n2件中1件', '一覧\n机 B\t倉庫\n2件中2件')
const say = (v: Record<string, unknown>) => JSON.stringify({ there: [], all: true, upTo: '2件中2件まで', ...v })

test('the copies: each page once, in order, its lines numbered as the AI is given them', () => {
  assert.deepEqual(TWO.lines, ['――1つ目に見たページ――', '一覧', '机 A | 会議室', '2件中1件', '――2つ目に見たページ――', '一覧', '机 B | 倉庫', '2件中2件'])
  assert.equal(pages('一覧\n机 A', '一覧\n机 A').pages, 1)
  const { table, site } = alreadyThereMaterial('机を登録', { columns: ['品名', '場所'], rows: [['机 A', '会議\n室']] }, TWO)
  assert.equal(table.outside, '品名 | 場所\n1: 机 A | 会議 室')
  assert.equal(site.outside.split('\n')[2], '3: 机 A | 会議室')
})

test('a row is there only on a line of the copies, which the card shows; anything else and nothing of the answer is used', () => {
  assert.deepEqual(readAlreadyThere(say({ there: [{ row: 2, line: 7 }] }), 2, TWO, true)?.seen, { there: { 1: '机 B | 倉庫' }, pages: 2, all: true, upTo: '2件中2件まで' })
  for (const there of [[{ row: 1, line: 99 }], [{ row: 1 }], [{ row: 1, line: null }], [{ row: 1, line: 5 }], [{ row: 3, line: 7 }], [{ row: 0, line: 7 }], [null], 'x']) {
    assert.equal(readAlreadyThere(say({ there }), 2, TWO, true), null, JSON.stringify(there))
  }
  for (const text of ['', '{}', say({ all: 'yes' }), say({ upTo: 2 })]) assert.equal(readAlreadyThere(text, 2, TWO, true), null, text)
})

test('the prompt counts a list with no total count as seen to the end only when no way forward remains', () => {
  assert.match(BROWSER_ALREADY_THERE_PROMPT, /全部の件数の文が無くても、一覧の終わりまで開いていて、先へ進む所（[^）]*）が site の文に残っていなければ true。/)
  assert.match(BROWSER_ALREADY_THERE_PROMPT, /先があるのに開いていない時、件数の文と見た行の数が合わない時、一覧そのものが見当たらない時は false/)
  assert.match(BROWSER_ALREADY_THERE_PROMPT, /絞られた一覧や、先があるかどうか言い切れない時も false/)
})

test('seen to the end only when the AI, the operator and the copies all say so; and never that a row is not there', () => {
  const all = (seen = TWO, whole = true, v = {}) => readAlreadyThere(say(v), 2, seen, whole)?.seen.all
  const cut = seenPages()
  cut.add('一覧', true)
  const long = seenPages()
  long.add('一覧', false)
  long.add('x'.repeat(ALREADY_THERE_LIMITS.chars), false)
  assert.deepEqual([all(), all(TWO, false), all(cut.all()), all(long.all()), all(TWO, true, { all: false })], [true, false, false, false, false])
  const how = (whole: boolean) => ALREADY_THERE_WORDS.how({ state: 'seen', at: '', pages: 2, all: whole, upTo: '60件中40件まで' }, () => '10:00')
  assert.match(how(false), /まだ見ていない所があるかもしれません（2画面・60件中40件まで）/)
  assert.match(how(true), /最後まで見ました/)
  assert.match(ALREADY_THERE_WORDS.none, /^見た所に/)
})
