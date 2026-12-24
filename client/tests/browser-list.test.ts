// The same input many times (shared/browser-list.ts): the app's own rules for rows unlike the others, over two unlike,
// fictional subjects with no word of either in the rules.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { LIST_WORDS, NO_LIST_EDITS, listOdds, listSecondRow, listStopWords, listTableProblem, listTableView, type ListTable } from '../shared/browser-list'

const yen = (n: number) => `${n.toLocaleString('ja-JP')}円`
const equipment = (): string[][] => Array.from({ length: 50 }, (_, i) => [`机 ${i + 1}`, i % 7 === 0 ? '会議室' : '事務室', yen(20_000 + ((i * 3_700) % 19_000))])
const EQUIPMENT: ListTable = { columns: ['品名', '置き場所', '金額'], rows: equipment() }
const training = (): string[][] => Array.from({ length: 24 }, (_, i) => [String(1001 + i), ['午前', '午後', '夕方'][i % 3], String(1 + (i % 3)), ''])
const TRAINING: ListTable = { columns: ['社員番号', '時間帯', '人数', 'メモ'], rows: training() }
const put = (t: ListTable, ...cells: Array<[number, number, string]>): ListTable => ({ columns: t.columns, rows: t.rows.map((r, i) => r.map((c, k) => cells.find(x => x[0] === i && x[1] === k)?.[2] ?? c)) })
const why = (t: ListTable) => Object.fromEntries([...listOdds(t)].map(([row, odds]) => [row, odds.map(o => o.why)]))

describe('rows unlike the others', () => {
  it('ordinary rows of either table have none (an optional column left empty, staff numbers and all)', () => {
    assert.deepEqual(why(EQUIPMENT), {})
    assert.deepEqual(why(TRAINING), {})
  })
  it('an empty cell, an amount far from the others, the same name twice, a word used once', () => {
    const odd = why(put(EQUIPMENT, [16, 2, '900,000円'], [30, 1, ''], [41, 0, '机 9'], [45, 1, '倉庫'], [46, 2, '300円']))
    assert.deepEqual(Object.keys(odd), ['16', '30', '41', '45', '46'])
    assert.match(odd[16][0], /^金額が、ふつうの行（.*円 ほど）の約 \d+ 倍です$/)
    assert.deepEqual(odd[30], ['置き場所が空です'])
    assert.deepEqual(odd[41], ['9行目と、品名が同じです（机 9）'])
    assert.deepEqual(odd[45], ['置き場所が「倉庫」なのは、この行だけです'])
    assert.match(odd[46][0], /分の1です$/)
    const other = why(put(TRAINING, [3, 2, '30'], [5, 0, '1002'], [7, 1, '']))
    assert.deepEqual(other[5], ['2行目と、社員番号が同じです（1002）'])
    assert.match(other[3][0], /^人数が/)
    assert.deepEqual(other[7], ['時間帯が空です'])
  })
  it('the same name in another width or spacing is the same name; two amounts a hundred times too large are both seen', () => {
    assert.deepEqual(why(put(EQUIPMENT, [41, 0, '机　９']))[41], ['9行目と、品名が同じです（机 9）'])
    assert.deepEqual(Object.keys(why(put(EQUIPMENT, [4, 2, '2,000,000円'], [9, 2, '2,100,000円']))), ['4', '9'])
  })
  it('a cell still holding a formula is odd; a phone number with a + is not', () => {
    assert.deepEqual(why(put(EQUIPMENT, [4, 0, '=A1&"机"'], [5, 0, '+81 3 0000 0000'])), { 4: ['品名が、計算した値でなく式のままです（=A1&"机"）'] })
  })
  it('a table whose headings do not tell its columns apart is not taken', () => {
    const named = (...columns: string[]): ListTable => ({ columns, rows: [['a', 'b']] })
    assert.equal(listTableProblem(named('品名', '数')), null)
    assert.match(listTableProblem(named('品名', '品名　')) ?? '', /2つあります/)
    assert.match(listTableProblem(named('品名', ' ')) ?? '', /2列目の見出しが空/)
    assert.match(listTableProblem({ columns: ['品名'], rows: [] }) ?? '', /行がありません/)
  })
  it('the second row to look at differs from the first in its choices, and is not an odd one', () => {
    assert.equal(listSecondRow(EQUIPMENT, 0), 1)
    assert.equal(listSecondRow(EQUIPMENT, 1), 0)
    assert.equal(listSecondRow(put(EQUIPMENT, [0, 2, '900,000円']), 1), 7)
  })
})

describe('what goes', () => {
  const odd = put(EQUIPMENT, [16, 2, '900,000円'], [30, 1, ''])
  it('an odd row stays out until it is chosen, and the total is of the rows that go', () => {
    const v = listTableView(odd, NO_LIST_EDITS, { 0: { state: 'done' }, 7: { state: 'done' } })
    assert.deepEqual([v.going, v.left], [46, 2])
    const chosen = listTableView(odd, { cells: {}, go: { 16: true, 3: false } }, { 0: { state: 'done' }, 7: { state: 'done' } })
    assert.deepEqual([chosen.rows[16].goes, chosen.rows[3].goes, chosen.going], [true, false, 46])
    const sum = (x: typeof v) => Number(x.sums[0].text.replace(/\D/g, ''))
    const amountOf = (row: number) => Number(odd.rows[row][2].replace(/\D/g, ''))
    assert.equal(sum(chosen) - sum(v), 900_000 - amountOf(3))
    assert.equal(v.sums.length, 1)
    assert.match(v.sums[0].text, /円$/)
  })
  it('an empty cell put right in place goes by itself; an ordinary one made odd stays out', () => {
    const v = listTableView(odd, { cells: { 30: { 1: '事務室' }, 5: { 2: '9,000,000円' } }, go: {} }, {})
    assert.equal(v.rows[30].goes, true)
    assert.deepEqual(v.rows[30].cells.map(c => c.edited), [false, true, false])
    assert.equal(v.rows[5].goes, false)
    assert.equal(odd.rows[30][1], '')
  })
  it('a row sent before never goes again, whatever is chosen', () => {
    for (const state of ['done', 'sending', 'unknown', 'refused', 'not-sent'] as const) assert.equal(listTableView(odd, { cells: {}, go: { 2: true } }, { 2: { state } }).rows[2].goes, false)
  })
  it('numbers that name things are not added up', () => {
    assert.deepEqual(listTableView(TRAINING, NO_LIST_EDITS, {}).sums, [{ label: '人数', text: '48' }])
  })
})

describe('words', () => {
  it('every state is counted in words', () => {
    const v = listTableView(EQUIPMENT, NO_LIST_EDITS, { 0: { state: 'done' }, 1: { state: 'refused' }, 2: { state: 'unknown' } })
    assert.equal(LIST_WORDS.counts(v.rows), 'まだ 47 件・入りました 1 件・断られました（入っていません） 1 件・入ったか分かりません 1 件')
  })
  it('a row in doubt says that the rest waits, and what each answer does', () => {
    const w = listStopWords({ kind: 'unknown', row: 22 }, r => `${r + 1}行目（机 23）`)
    assert.equal(w.headline, '23行目（机 23）が入ったか分かりません')
    assert.match(w.note, /残りも止めています/)
  })
})
