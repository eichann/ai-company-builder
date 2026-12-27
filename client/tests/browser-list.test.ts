// The same input many times (shared/browser-list.ts): the app's own rules for rows unlike the others, over two unlike,
// fictional subjects with no word of either in the rules.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { nextRow } from '../shared/browser-list-run'
import { LIST_WORDS, NO_LIST_EDITS, listForeignAtOnce, listCountsWords, listOdds, listStateWords, listStopWords, listTableProblem, listTableView, listVerb, type ListTable } from '../shared/browser-list'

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
  it('an empty cell and the same name twice, also in another width or spacing; how large an amount is, or how rare a word, is the member\'s to see', () => {
    assert.deepEqual(why(put(EQUIPMENT, [16, 2, '900,000円'], [30, 1, ''], [41, 0, '机　９'], [45, 1, '倉庫'])), { 30: ['置き場所が空です'], 41: ['9行目と、品名が同じです（机 9）'] })
    assert.deepEqual(why(put(TRAINING, [3, 2, '30'], [5, 0, '1002'], [7, 1, ''])), { 5: ['2行目と、社員番号が同じです（1002）'], 7: ['時間帯が空です'] })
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
})

describe('what goes', () => {
  const odd = put(EQUIPMENT, [16, 0, '机 9'], [30, 1, ''])
  it('an odd row stays out until it is chosen, and the total is of the rows that go', () => {
    const v = listTableView(odd, NO_LIST_EDITS, { 0: { state: 'done' }, 7: { state: 'done' } })
    assert.deepEqual([v.going, v.left], [46, 2])
    const chosen = listTableView(odd, { cells: {}, go: { 16: true, 3: false } }, { 0: { state: 'done' }, 7: { state: 'done' } })
    assert.deepEqual([chosen.rows[16].goes, chosen.rows[3].goes, chosen.going], [true, false, 46])
    const sum = (x: typeof v) => Number(x.sums[0].text.replace(/\D/g, ''))
    const amountOf = (row: number) => Number(odd.rows[row][2].replace(/\D/g, ''))
    assert.equal(sum(chosen) - sum(v), amountOf(16) - amountOf(3))
    assert.equal(v.sums.length, 1)
    assert.match(v.sums[0].text, /円$/)
  })
  it('an empty cell put right in place goes by itself; an ordinary one made odd stays out', () => {
    const v = listTableView(odd, { cells: { 30: { 1: '事務室' }, 5: { 0: '机 1' } }, go: {} }, {})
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
    assert.equal(listCountsWords(v.rows), '入りました 1 件・入ったか分かりません 1 件・断られました（入っていません） 1 件・まだ 47 件')
  })
  it('a row in doubt says that the rest waits, and what each answer does', () => {
    const w = listStopWords({ kind: 'unknown', row: 22 }, r => `${r + 1}行目（机 23）`, '50件中22件入れて、止まりました')
    assert.equal(w.headline, '50件中22件入れて、止まりました。23行目（机 23）が入ったか分かりません')
    assert.match(w.note, /残りも止めています/)
  })
})

describe('a list of the person\'s own to send', () => {
  const table = { columns: ['宛先', '金額', '控え'], rows: [['見本A', '1,000円', ''], ['見本B', '1,200円', ''], ['見本C', '980円', ''], ['見本D', '120,000円', ''], ['見本E', '1,100円', '至急'], ['見本F', '1,300円', '']] }
  const person = { foreign: [5], firsts: [0, 1], money: [1] }
  it('an amount two digits apart, another shape than the first two, or values the member did not give together: each on its own card, with why', () => {
    const v = listTableView(table, NO_LIST_EDITS, { 0: { state: 'done' }, 1: { state: 'done' } }, person)
    assert.deepEqual(v.rows.map(r => r.alone?.length ?? 0), [0, 0, 0, 1, 1, 1])
    assert.match(v.rows[3].alone![0], /金額の桁が、ほかの行と大きく違います（120,000円）/)
    assert.deepEqual([v.rows[4].alone, v.rows[5].alone], [[LIST_WORDS.otherShape], [LIST_WORDS.foreign]])
    assert.deepEqual([v.going, v.each, v.sums], [1, 3, [{ label: '金額', text: '980円' }]])
    // Put right in place, it is a row like the others.
    const fixed = listTableView(table, { cells: { 3: { 1: '1,250円' } }, go: {} }, {}, person)
    assert.equal(fixed.rows[3].alone, null)
  })
  it('one amount nobody can read, or in another unit, goes on its own card and never stops the others from being compared', () => {
    const rows = ['12,000', '8,000円', '9,500', '1,200,000', 'お見積り', '11,000'].map((v, i) => [`見本${i}`, v, ''])
    const v = listTableView({ ...table, rows }, NO_LIST_EDITS, {}, { foreign: [], firsts: [], money: [1] })
    assert.deepEqual(v.rows.map(r => r.alone), [null, ['金額の単位が、ほかの行と違います（8,000円）'], null, ['金額の桁が、ほかの行と大きく違います（1,200,000）'], ['金額が、金額として読めません（お見積り）'], null])
    assert.deepEqual(v.sums, [{ label: '金額', text: '32,500' }])
  })
  it('the same where the Skill names no amount: a column nearly all of amounts', () => {
    const at = (cells: string[]) => [...listOdds({ columns: ['品', '額'], rows: cells.map((v, i) => [`品${i}`, v]) }).keys()].sort()
    assert.deepEqual(at(['12,000', '9,500', '11,000', '10,500', '1,200,000', '8,000', '9,000', 'お見積り']), [4, 7])
    // Half words, half numbers: a column of words.
    assert.deepEqual(at(['12,000', '応相談', '11,000', '未定']), [])
  })
  it('a cell the AI changed, put back by the member: the row is theirs again; put otherwise, the card says as what it goes', () => {
    const by = { foreign: [2], changed: { 2: { column: '金額', from: '980円', to: '9,800円' } }, copied: true as const, firsts: [], money: [1] }
    const now = (v: string) => listTableView({ ...table, rows: table.rows.map((r, i) => (i === 2 ? [r[0], '9,800円', r[2]] : r)) }, { cells: { 2: { 1: v } }, go: {} }, {}, by).rows[2].alone
    assert.equal(now('980円'), null)
    assert.deepEqual(now('990円'), [LIST_WORDS.changed({ column: '金額', from: '980円', to: '990円' })])
  })
  it('a row whose every value stands in an earlier one, sent already or written another way, says so', () => {
    const rows = [...table.rows.slice(0, 3), ['見本A', '1000円', ''], ['見本A', '1,100円', '']]
    const v = listTableView({ ...table, rows }, NO_LIST_EDITS, { 0: { state: 'done' } }, { foreign: [], firsts: [], money: [1] })
    assert.ok(v.rows[3].alone?.includes(LIST_WORDS.twin(0)))
    assert.ok(!v.rows[4].alone?.includes(LIST_WORDS.twin(0)))
  })
  it('rows that are not theirs are said at once when none is, or when most of what is left changed since', () => {
    const at = (foreign: number[], left: number[], copied?: true) => listForeignAtOnce({ foreign, firsts: [], money: [], ...(copied ? { copied } : {}) }, left)
    assert.equal(at([0, 1, 2], [1, 2]), LIST_WORDS.unproven.unknown)
    assert.equal(listForeignAtOnce({ foreign: [0], firsts: [], money: [], noCopy: 'by-ai' }, [0]), LIST_WORDS.unproven['by-ai'])
    assert.equal(at([1], [0, 1, 2]), null)
    assert.equal(at([1, 2], [0, 1, 2], true), LIST_WORDS.changedSince)
    assert.equal(at([1, 2], [0, 1, 2, 3], true), null)
    assert.equal(at([], [0], true), null)
  })
  it('the first rows to look at are ordinary ones of theirs, while there are any', () => {
    const at = (foreign: number[]) => nextRow({ table, edits: NO_LIST_EDITS, states: {}, phase: 'first', firstDone: 0, pressed: [], stop: null, person: { ...person, foreign, firsts: [] } } as never)
    assert.equal(at([0, 1]), 2)
    assert.equal(at([0, 1, 2, 3, 4, 5]), 0)
  })
  it('a total only of what the Skill names an amount and every row has; else it is said that there is none', () => {
    const sum = (rows: string[][], money: number[]) => { const v = listTableView({ ...table, rows }, NO_LIST_EDITS, {}, { foreign: [], firsts: [], money }); return [v.sums.length, v.noSum] }
    const plain = table.rows.slice(0, 3)
    assert.deepEqual(sum(plain, [1]), [1, false])
    assert.deepEqual(sum(plain, []), [0, true])
    assert.deepEqual(sum(plain, [-1]), [0, true])
    assert.deepEqual(sum(plain.map(r => [r[0], '応相談', '']), [1]), [0, true])
    // Nothing that looks like an amount, and none named: nothing to say.
    assert.deepEqual(sum(plain.map(r => [r[0], '会議室', '']), []), [0, false])
  })
  it('in any list, a slip of two digits is a row unlike the others; one digit is not', () => {
    const odd = (last: string) => listOdds({ columns: ['品', '額'], rows: ['1,000円', '1,200円', '1,100円', last].map((v, i) => [`品${i}`, v]) }).size
    assert.deepEqual([odd('110,000円'), odd('11,000円'), odd('10円')], [1, 0, 1])
  })
})

describe('the words of the press', () => {
  it('the Skill\'s own word in every form, and the plain one where it cannot be bent; the numbers add up to all the rows', () => {
    const [v, plain] = [listVerb('申請する'), listVerb('送信')]
    assert.equal(LIST_WORDS.rest({ going: 47, each: 1, left: 0 }, v), '47件をまとめて申請します（1件は、あとで1件ずつ）')
    assert.equal(LIST_WORDS.rest({ going: 45, each: 2, left: 1 }, v), '45件をまとめて申請します（2件は、あとで1件ずつ・1件は申請しません）')
    assert.equal(LIST_WORDS.rest({ going: 0, each: 3, left: 0 }, v), '3件を、1件ずつ確かめます')
    assert.deepEqual([v.wentOf(50), plain.wentOf(50), plain.go], ['50件を申請しました', '50件が入りました', '送信'])
    assert.equal(listStateWords({ state: 'done', is: 'unknown' }, v), '送りました（入ったかは未確認）')
  })
})
