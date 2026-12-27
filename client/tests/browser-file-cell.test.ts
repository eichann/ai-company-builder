/**
 * One thing's values off a file a site handed out (shared/browser-file-cell.ts), with a stand-in for the AI that points.
 * Two made-up files that share nothing. Guarded: the letters of the file, of the row that has the number in its own column;
 * never another row's or another column's, and nothing where the app cannot tell.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileCells, FILE_CELL_LIMITS as L } from '../shared/browser-file-cell'

type At = [line: string | RegExp, words: string, altered?: boolean] | null
const lineOf = (page: string, at: string | RegExp) => page.split('\n').findIndex(l => (typeof at === 'string' ? l.includes(at) : at.test(l))) + 1
/** `at`: where the AI points, by a piece of the line: the number's heading, then a value and its heading for each item. */
async function read(csv: string, key: string, items: string[], at: At[] | string) {
  let page = ''
  const got = await readFileCells(async function* () { yield Buffer.from(csv) }, { target: '1件を調べる', key, items }, async (_prompt, material) => {
    page = (material as { page: { outside: string } }).page.outside
    return typeof at === 'string' ? at : JSON.stringify({ answers: at.map((a, i) => ({ item: i + 1, line: a && lineOf(page, a[0]), words: a?.[1] ?? '', altered: a?.[2] ?? false })) })
  }, new AbortController().signal)
  return { got, page, values: got.ok ? got.read.map(r => (r.value.kind === 'unsure' ? null : r.value.value)) : got.why, lines: got.ok ? got.read.map(r => r.line) : [] }
}
const COURSE = ['受付番号,名前,会員番号,回数,申込日', 'R-1041,青木,AB 1203,2,2026/12/20', 'R-1042,井上,AB 1204,3,2026/12/21', 'R-1043,上田,0012,1042,2026/12/22']
const HEAD = '受付番号 |'
const course = (key: string, row: string, member: string, at: At[] = [[HEAD, '受付番号'], [row, member], [HEAD, '会員番号']]) => read(COURSE.join('\n'), key, ['会員番号'], at)

test('a value is the letters of the file, on the row whose own column has the number, with where it stood', async () => {
  const { values, lines } = await course('R-1042', 'R-1042', 'AB 1204')
  assert.deepEqual([values, lines], [['AB 1204'], ['「受付番号」が R-1042 の行（3行目）の「会員番号」']])
  assert.deepEqual((await course('Ｒ－１０４３', 'R-1043', '0012')).values, ['0012'])
  const goods = '入荷の一覧,,\n伝票番号,品物,着く日\n0042,継ぎ手,2027/1/20\n42,ねじ,2027/1/21\n'
  assert.deepEqual((await read(goods, '0042', ['着く日'], [['伝票番号', '伝票番号'], ['0042', '2027/1/20'], ['伝票番号', '着く日']])).values, ['2027-01-20'])
})

test('a value of another row, of another column than its heading, or of two rows is not taken', async () => {
  assert.deepEqual((await course('R-1042', 'R-1041', 'AB 1203')).values, [null])
  assert.deepEqual((await course('R-1042', 'R-1042', '井上')).values, [null])
  const twice = `${COURSE.join('\n')}\nR-1042,江藤,AB 1205,1,2026/12/23`
  assert.equal((await read(twice, 'R-1042', ['会員番号', '名前'], [[HEAD, '受付番号'], ['AB 1204', 'AB 1204'], [HEAD, '会員番号'], ['江藤', '江藤'], [HEAD, '名前']])).values, 'not-pointed')
})

test('the number is looked for in its own column; where it stands elsewhere too, the card is told', async () => {
  const csv = '会員番号,名前,数量\n7,青木,42\n42,井上,1\n'
  const at = (heading: string, row: string, name: string): At[] => [['会員番号', heading], [row, name], ['会員番号', '名前']]
  const { values, lines } = await read(csv, '42', ['名前'], at('会員番号', '井上', '井上'))
  assert.deepEqual([values, lines], [['井上'], ['「会員番号」が 42 の行（3行目）の「名前」。「会員番号」でない列に 42 がある行も、1行あります']])
  assert.deepEqual((await read(csv, '42', ['名前'], at('会員番号', '青木', '青木'))).values, [null])
  // The app cannot know which column names the thing: the person is told which one was taken.
  assert.match((await read(csv, '42', ['名前'], at('数量', '青木', '青木'))).lines[0]!, /^「数量」が 42 の行（2行目）.*「数量」でない列に 42 がある行も、1行あります$/)
  // Many of the same letters in another column do not hide the thing's own row.
  const many = ['会員番号,名前,数量', ...Array.from({ length: 300 }, (_, i) => `${i + 100},名${i},1`), '1,井上,5', ...Array.from({ length: 30 }, (_, i) => `${i + 500},後${i},1`)].join('\n')
  assert.deepEqual((await read(many, '1', ['名前'], at('会員番号', '井上', '井上'))).values, ['井上'])
})

test('more rows of one number: the AI\'s choice, told with their number and the row it chose; too many are not shown in part', async () => {
  const csv = (n: number) => ['伝票番号,品物,数', ...Array.from({ length: n }, (_, i) => `D-7,品${i},${i + 1}`)].join('\n')
  const at: At[] = [['伝票番号', '伝票番号'], ['品1 ', '2'], ['伝票番号', '数']]
  const two = await read(csv(2), 'D-7', ['数'], at)
  assert.deepEqual([two.values, two.lines], [[2], ['「伝票番号」が D-7 の行（3行目）の「数」。同じ番号の行が、ほかに1行あります。選んだ行：D-7 | 品1 | 2']])
  assert.deepEqual((await read(csv(L.ofColumn), 'D-7', ['数'], at)).values, [2])
  assert.equal((await read(csv(L.ofColumn + 1), 'D-7', ['数'], at)).values, 'many-of-that-number')
})

test('a heading over two columns, one that is no heading, or one below the row gives nothing', async () => {
  const pay = (heads: string) => read(`番号,${heads}\nP-1,5000,5000`, 'P-1', ['金額'], [[/^1:/, '番号'], ['P-1', '5000'], [/^1:/, heads.split(',')[0]]])
  assert.deepEqual([(await pay('請求額,入金額')).values, (await pay('金額,金額')).values], [[5000], [null]])
  assert.equal((await course('R-1042', 'R-1042', 'AB 1204', [['R-1043', 'R-1043'], ['R-1042', 'AB 1204'], [HEAD, '会員番号']])).values, 'not-pointed')
  assert.deepEqual((await course('R-1042', 'R-1042', 'AB 1204', [[HEAD, '受付番号'], ['R-1042', 'AB 1204'], ['R-1043', '0012']])).values, [null])
})

test('a number is not taken where the file says a scale, wherever it says it; the other values stand', async () => {
  const rows = Array.from({ length: 60 }, (_, i) => `K-${i},店${i},${i}`)
  const at = (row: string, words: string): At[] => [['番号 |', '番号'], [row, words], ['番号 |', '売上'], [row, `店${words}`], ['番号 |', '名前']]
  const values = async (csv: string, a = at('K-3 ', '3')) => (await read(csv, 'K-3', ['売上', '名前'], a)).values
  assert.deepEqual(await values(['番号,名前,売上', ...rows].join('\n')), [3, '店3'])
  assert.deepEqual(await values(['番号,名前,売上', ...rows.slice(0, 30), '以下、単位：千円,,', ...rows.slice(30)].join('\n')), [null, '店3'], 'a note on a line that is not shown')
  assert.deepEqual(await values(['単位：千円,売上の表,', '番号,名前,売上', ...rows].join('\n')), [null, '店3'])
  assert.deepEqual(await values(['番号,名前,売上（千円）', ...rows].join('\n'), [['番号 |', '番号'], ['K-3 ', '3'], ['番号 |', '売上(千円)'], ['K-3 ', '店3'], ['番号 |', '名前']]), [null, '店3'])
  for (const units of [',,千円', '単位,,千円']) assert.deepEqual(await values(['番号,名前,売上', units, ...rows].join('\n')), [null, '店3'], 'a line of units under the headings')
  assert.deepEqual(await values(['番号,名前,売上,割合', ',,,%', ...rows.map(r => `${r},5`)].join('\n')), [null, '店3'], 'one mark alone on a line may be of the whole')
  assert.deepEqual(await values(['番号,名前,売上,割合', '単位,,円,%', ...rows.map(r => `${r},5`)].join('\n')), [3, '店3'], 'a scale of another column is not this one\'s')
  assert.deepEqual((await read('番号,名前,売上,単位\nK-3,店3,3,千円', 'K-3', ['売上'], at('K-3 ', '3').slice(0, 3))).values, [null])
  assert.deepEqual(await values(['番号,名前,売上', ...rows].join('\n'), [['番号 |', '番号'], ['K-3 ', '3', true], ['番号 |', '売上'], ['K-3 ', '店3'], ['番号 |', '名前']]), [null, '店3'], 'the AI\'s own word')
})

test('a row of another width than its headings gives nothing', async () => {
  const at: At[] = [['番号 |', '番号'], ['P-1', '5000'], ['番号 |', '金額']]
  assert.deepEqual([(await read('番号,金額\nP-1,5000', 'P-1', ['金額'], at)).values, (await read('番号,金額\nP-1,5000,青木', 'P-1', ['金額'], at)).values], [[5000], [null]])
})

test('a value with something else in its cell is told as the AI\'s reading; where the AI says that it changes the value, or a scale or sign does, the cell\'s words go back unread', async () => {
  const cell = async (written: string, words: string, altered = false) => {
    const { got } = await read(`番号,参加費,名前\nE-1,"${written}",青木`, 'E-1', ['参加費', '名前'], [['番号', '番号'], ['E-1', words, altered], ['番号', '参加費'], ['E-1', '青木'], ['番号', '名前']])
    assert.ok(got.ok)
    const [fee, name] = got.read
    assert.deepEqual([name.value, name.cell, name.byAi], [{ kind: 'text', value: '青木' }, undefined, undefined], 'the other values stand')
    if (fee.value.kind === 'unsure') return { cell: fee.cell, line: fee.line, over: fee.around?.over }
    assert.equal(fee.line!.includes(`マスには「${written}」とあります`), fee.byAi === 'part')
    return [fee.value.value, fee.byAi]
  }
  for (const [written, words, value] of [['3,000円', '3,000円', 3000], ['¥3,000', '3,000', 3000], ['2027/1/20(水)', '2027/1/20', '2027-01-20'], ['「AB-1」', 'AB-1', 'AB-1'], ['取消', '取消', '取消']] as const) assert.deepEqual(await cell(written, words), [value, undefined], written)
  for (const [written, words, value] of [['1,200円(税込)', '1,200円', 1200], ['取消 3,000円', '3,000円', 3000], ['2027/1/20 予定', '2027/1/20', '2027-01-20'], ['AB-1 本館', 'AB-1', 'AB-1'], ['青木 様', '青木', '青木']] as const) {
    assert.deepEqual(await cell(written, words), [value, 'part'], written)
    assert.deepEqual(await cell(written, words, true), { cell: written, line: null, over: ['参加費'] }, `${written}, by the AI's word`)
  }
  for (const [written, words] of [['3万円', '3'], ['マイナス3', '3'], ['R-300', '300']]) assert.deepEqual(await cell(written, words), { cell: written, line: null, over: ['参加費'] }, written)
})

test('a cell the app is not sure of is not given back as one', async () => {
  const { got } = await course('R-1042', 'R-1041', 'AB 1203')
  assert.deepEqual(got.ok && got.read, [{ value: { kind: 'unsure' }, line: null }])
})

test('a number the file does not have, an answer out of form and an unreadable file say so', async () => {
  assert.equal((await read('番号,名前\nR-1,\n', '　', ['名前'], [['番号', '名前'], ['R-1', 'R-1'], ['番号', '番号']])).values, 'not-there', 'an empty number')
  let asked = 0
  const none = await readFileCells(async function* () { yield Buffer.from(COURSE.join('\n')) }, { target: 'x', key: 'R-104', items: ['名前'] }, async () => { asked++; return null }, new AbortController().signal)
  assert.deepEqual([none, asked], [{ ok: false, why: 'not-there' }, 0])
  assert.equal((await read(COURSE.join('\n'), 'R-1042', ['名前'], 'わかりません')).values, 'not-pointed')
  assert.equal((await read('a,"b', 'a', ['名前'], [])).values, 'not-a-table')
  assert.equal((await read(`番号,名前\nR-1,${'長'.repeat(9000)}\n${`R-1,${'長'.repeat(9000)}\n`.repeat(5)}`, 'R-1', ['名前'], [])).values, 'too-large')
})

test('the app holds what a value stood beside, to keep a secret from being carried', async () => {
  const { got } = await read('会員番号,仮パスワード\nM-1,ab12cd', 'M-1', ['合い言葉'], [['会員番号', '会員番号'], ['M-1', 'ab12cd'], ['会員番号', '仮パスワード']])
  assert.deepEqual(got.ok && got.read[0].around, { line: 'M-1 | ab12cd', over: ['仮パスワード'] })
})
