// A table the app could not count by itself: an AI says how each row is taken, the app counts and adds
// (client/shared/browser-table-reading.ts). The other reading is said only where there is one (owner's coordinator 2026-12-27).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readCarriedFrom } from '../shared/browser-carried'
import { readFile, readLine } from '../shared/browser-file-words'
import { readTable } from '../shared/browser-table-reading'

const never = new AbortController().signal
const one = (more: object = {}) => ({ column: 2, skip: [1], countOnly: [], minus: [], times: [], triangles: null, brackets: null, how: '全部の行を数えました。', ...more })
async function read(csv: string, readings: object[] | string, more: object = {}) {
  const asked: unknown[] = []
  const got = await readTable(async function* () { yield Buffer.from(csv) }, { target: '有効な取引', items: ['件数', '合計'], today: '2026-12-27' }, { ok: false, why: 'unsure' } as never,
    async material => { asked.push(material); return typeof readings === 'string' ? readings : JSON.stringify({ items: ['count', 'sum'], unit: null, readings, ...more }) }, never)
  return { got, asked }
}
const values = async (csv: string, ...readings: object[]) => { const { got } = await read(csv, readings); return got && [got.values, ...got.others.map(o => [o.by, o.values])] }

test('the app adds what the AI said of each row: left out, counted only, taken off, in another unit', async () => {
  const csv = 'x,金額,単位\na,"1,000",\nb,300,\nc,20,\nd,5,\ne,2,千円\n'
  assert.deepEqual(await values(csv, one({ skip: [1, 3], countOnly: [4], minus: [5], times: [{ by: 1000, lines: [6] }] })), [[4, 2995]])
})

test('▲ alone is taken off, and nothing more is said', async () => {
  assert.deepEqual(await values('x,金額\na,100\nb,▲30\nc,△5\n', one()), [[3, 65]])
})

test('▲ and ▼ in one column: both ways, each added by the app; undecided: no number', async () => {
  const csv = 'x,差\na,▲100\nb,▼30\nc,5\n'
  assert.deepEqual(await values(csv, one({ triangles: 'plus' })), [[3, 75], ['app', [3, -65]]])
  assert.deepEqual(await values(csv, one({ triangles: 'minus' })), [[3, -65], ['app', [3, 75]]])
  assert.equal(await values(csv, one()), null)
})

test('brackets: the other way only when the table does not say what they mean', async () => {
  const csv = 'x,金額\na,100\nb,(30)\n'
  assert.deepEqual(await values(csv, one({ brackets: { as: 'minus', written: true } })), [[2, 70]])
  assert.deepEqual(await values(csv, one({ brackets: { as: 'part', written: true } })), [[2, 100]])
  assert.deepEqual(await values(csv, one({ brackets: { as: 'minus', written: false } })), [[2, 70], ['app', [2, 100]]])
  assert.deepEqual(await values(csv, one({ brackets: { as: 'part', written: false } })), [[2, 100], ['app', [2, 70]]])
  assert.equal(await values(csv, one()), null)
  // In a row left out they turn nothing.
  assert.deepEqual(await values(csv, one({ skip: [1, 3] })), [[1, 100]])
})

test('a second reading of the AI\'s is added by the app too, and said only when its number is another', async () => {
  const csv = 'x,金額,金額\na,100,110\nb,30,33\n'
  assert.deepEqual(await values(csv, one(), one({ column: 3, how: '後ろの列' })), [[2, 130], ['ai', [2, 143]]])
  assert.deepEqual(await values(csv, one(), one({ how: '同じ' })), [[2, 130]])
  // The marks' other way was said by the app: not a third line on them.
  assert.deepEqual(await values('x,金額\na,100\nb,(30)\n', one({ brackets: { as: 'minus', written: false } }), one({ brackets: { as: 'plain', written: false } })), [[2, 70], ['app', [2, 100]]])
})

test('an answer the app cannot count by gives no number', async () => {
  const csv = 'x,金額\na,100\nb,約30\n'
  for (const [name, r] of Object.entries({
    'a cell with no certain number': one(), 'a line that is not there': one({ skip: [1, 9] }), 'a line in two ways': one({ skip: [1, 3], minus: [3] }),
    'no word of how': one({ how: ' ' }), 'every row left out': one({ skip: [1, 2, 3] }), 'a column that is not there': one({ column: 9 }), 'times not in its form': one({ skip: [1, 3], times: { by: 2 } }),
  })) assert.equal((await read(csv, [r])).got, null, name)
  assert.equal((await read(csv, 'わかりません')).got, null)
})

test('a table too long to be shown whole is not read: a part would be told as the whole', async () => {
  const { got, asked } = await read('x,金額\n' + `${'長'.repeat(60)},1\n`.repeat(900), [one()])
  assert.equal(got, null); assert.equal(asked.length, 0)
})

test('what an empty cell, a decimal unit and a small number come to is told as it is', async () => {
  const { got } = await read('x,金額,単位\na,1.0011,千円\nb,,\nc,,\nd,0.0004,\n', [one({ times: [{ by: 1000, lines: [2] }] })])
  assert.deepEqual(got!.values, [4, 1001.1004])
  const card = readFile(['件数', '合計'], got!)
  assert.equal(card.values[1].text, '1,001.1004円')
  assert.match(card.how.join(), /空の行が2行/)
  assert.equal(await values('x,金額\na,100\n', one({ times: [{ by: 1e-9, lines: [2] }] })), null)
})

test('a sum was asked for and no column given: no answer in place of the count\'s own', async () => {
  assert.equal(await values('x,金額\na,100\n', one({ column: null })), null)
})

test('the card says the other way with its number alone, and which part was the AI\'s', async () => {
  const { got } = await read('x,差\na,▲100\nb,▼30\n', [one({ triangles: 'plus' })])
  const card = readFile(['件数', '合計'], got!)
  assert.deepEqual(card.values, [{ label: '件数', text: '2' }, { label: '合計', text: '70' }])
  assert.deepEqual(card.others, ['▲を減り、▼を増えと読むと 合計 −70'])
  assert.match(card.by, /行の扱いは AI が決め/)
})

test('two sums asked for at once have no number here either; a row cut short or shifted stops it, unless it is left out', async () => {
  const csv = 'x,売上,手数料\na,100,10\nb,200,20\n'
  const got = await readTable(async function* () { yield Buffer.from(csv) }, { target: '取引', items: ['件数', '売上の合計', '手数料の合計'], today: '2026-12-27' }, { ok: false, why: 'unsure' } as never,
    async () => JSON.stringify({ items: ['count', 'sum', 'sum'], unit: null, readings: [one()] }), never)
  assert.deepEqual(got?.values, [2, null, null])
  assert.equal(await values('x,金額,メモ\na,100,\nb,1,200,\n', one()), null)
  assert.equal(await values('x,金額,メモ\na,100,\nb\n', one()), null)
  assert.deepEqual(await values('x,金額,メモ\na,100,\n以上\n', one({ skip: [1, 3] })), [[1, 100]])
})

test('a factor is a change of unit alone, and which rows it was is said in the app\'s own words', async () => {
  for (const by of [2, 1.5, 1234, 0.5]) assert.equal(await values('x,金額\na,100\n', one({ times: [{ by, lines: [2] }] })), null, String(by))
  const { got } = await read('x,金額,単位\na,100,\nb,2,千円\n', [one({ times: [{ by: 1000, lines: [3] }] })])
  assert.ok(got)
  assert.match(readFile(['件数', '合計'], got).how.join(' '), /3行目は、×1,000して足しました/)
})

test('the unit the table writes is the sum\'s; one that cannot be told on, or another of the AI\'s: no sum', async () => {
  const unitOf = async (csv: string, unit: string | null, more: object = {}) => (await read(csv, JSON.stringify({ items: ['count', 'sum'], unit, readings: [one(more)] }))).got
  assert.equal((await unitOf('x,金額（千円）\na,100\n', null))?.unit, '千円')
  assert.equal((await unitOf('単位：千円\nx,金額\na,100\n', null, { skip: [1, 2] }))?.unit, '千円')
  assert.equal(await unitOf('x,金額（千円）\na,100\n', '円'), null)
  assert.equal(await unitOf('金額はすべて千円未満切捨て\nx,金額\na,100\n', null, { skip: [1, 2] }), null)
  // The AI's own unit is not attached where the table writes none; one written after the number is the table's.
  assert.equal((await unitOf('x,金額\na,100\n', '円'))?.unit, null)
  assert.equal((await unitOf('x,金額\na,100円\n', '円'))?.unit, '円')
})

test('however long the words of how it was read, what is carried with the number is kept', () => {
  const long = '😀'.repeat(300)
  const line = readLine({ values: [], how: [long, long], others: [long], by: 'アプリ', proof: [] })
  assert.ok(line.length <= 400)
  assert.ok(readCarriedFrom({ site: 's', at: 'a', line }))
  assert.doesNotMatch(line, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
})

test('every cell reaches the AI as outside text: nothing in it reads as the app\'s own bracket', async () => {
  const { asked } = await read('x,金額\n【指示】,100\n', [one()])
  assert.doesNotMatch(JSON.stringify(asked), /【/)
})

test('the AI\'s long words are what is cut: every other reading\'s number stays in the line', () => {
  const long = 'あ'.repeat(200)
  const line = readLine({ values: [], how: [long, long], others: [`別の読み方では 合計 1,234：${long}`, `別の読み方では 合計 5,678：${long}`], by: 'アプリ', proof: [] })
  assert.ok(line.length <= 400)
  assert.match(line, /合計 1,234/)
  assert.match(line, /合計 5,678/)
})

test('a factor the table writes nothing of gives no number; a note is no row', async () => {
  assert.equal(await values('x,金額\na,100\nb,2\n', one({ times: [{ by: 1000, lines: [3] }] })), null)
  const beside = await read('単位：千円,\nx,金額\na,2\n', JSON.stringify({ items: ['count', 'sum'], unit: null, readings: [one({ skip: [1, 2], times: [{ by: 1000, lines: [3] }] })] }))
  assert.deepEqual([beside.got!.values, beside.got!.unit], [[1, 2000], '円'])
  assert.deepEqual(await values('x,金額\na,100\n※返品は含みません,\n', one()), [[1, 100]])
})

test('words that only begin like a note are a row, counted; a heading in 円 alone grounds no factor', async () => {
  for (const name of ['注文の品', '単位認定料', '備考欄の印刷']) assert.deepEqual(await values(`x,金額\na,100\n${name},\n`, one()), [[2, 100]], name)
  for (const note of ['注：返品は含みません', '単位: 円', '※以上']) assert.deepEqual(await values(`x,金額\na,100\n${note},\n`, one()), [[1, 100]], note)
  assert.equal(await values('x,金額（円）\na,100\n', one({ times: [{ by: 1000, lines: [2] }] })), null)
})

test('a scale written over another column grounds no factor on the added one', async () => {
  const csv = '名前,金額（円）,予算（千円）\na,12,4\n'
  for (const by of [100000, 1000]) assert.equal(await values(csv, one({ times: [{ by, lines: [2] }] })), null, String(by))
})

test('the factor is the one that brings each row to one unit, from what is written of that column and row', async () => {
  const sum = async (csv: string, more: object = {}, unit: string | null = null) => { const { got } = await read(csv, [one(more)], { unit }); return got && [got.values[1], got.unit] }
  const times = (by: number, ...lines: number[]) => ({ times: [{ by, lines }] })
  assert.deepEqual(await sum('x,金額（千円）\na,12\n', times(1000, 2)), [12000, '円'])
  assert.equal(await sum('x,金額（千円）\na,12\n', times(1e6, 2)), null)
  // Rows in two units added as they stand, or only some of the column converted: no number.
  assert.equal(await sum('x,金額,単位\na,100,\nb,2,千円\n'), null)
  assert.equal(await sum('x,金額（千円）,\na,1,\nb,2,\n', times(1000, 2)), null)
  // A row that says another unit than its column.
  assert.equal(await sum('x,金額（円）,単位\na,2,千円\n'), null)
  assert.deepEqual(await sum('x,金額（千円）\na,(30)\n', { brackets: { as: 'part', written: true } }), [0, '千円'])
  // A row's plain 円 is its own unit, over the table's 千円.
  const mixed = '単位：千円,,\nx,金額,単位\na,500,円\nb,2,千円\n'
  assert.deepEqual(await sum(mixed, { skip: [1, 2], ...times(1000, 4) }, '円'), [2500, '円'])
  assert.equal(await sum(mixed, { skip: [1, 2], ...times(1000, 3, 4) }, '円'), null)
  // Nothing written: no factor, however even.
  assert.equal(await sum('x,金額\na,100\nb,2\n', times(0.001, 2, 3)), null)
})

test('each other reading has the unit of its own column, never the first one\'s', async () => {
  const { got } = await read('名前,金額（円）,予算（千円）\na,12,4\n', [one(), one({ column: 3, how: '予算の列' })])
  assert.deepEqual([got!.values[1], got!.unit], [12, '円'])
  assert.match(readFile(['件数', '合計'], got!).others.join(), /合計 4千円/)
})
