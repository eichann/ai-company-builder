/** A CSV file as a table (shared/browser-csv.ts): every cell as the file writes it, or no table at all. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CSV_LIMITS, CsvUnreadable, csvWriting, readCsvLines, readCsvTable, type CsvSource } from '../shared/browser-csv'

const read = (text: string | Buffer) => readCsvTable(Buffer.from(text as string))
const table = (columns: string[], ...rows: string[][]) => ({ ok: true, table: { columns, rows } })
const no = (why: string) => ({ ok: false, why })

test('two unlike files read by the same part: a stock list, and a card statement in Shift_JIS', () => {
  assert.deepEqual(read('\ufeff品番,品名,残り,棚\r\n0012,"万年筆, 黒",48,\r\n="0031",ノート,"1,200",C列\r\n'),
    table(['品番', '品名', '残り', '棚'], ['0012', '万年筆, 黒', '48', ''], ['0031', 'ノート', '1,200', 'C列']))
  // 「日付,金額」「12/3,▼300円」「合計,９」
  const statement = Buffer.concat([Buffer.from('93fa95742c8be08a7a0d0a', 'hex'), Buffer.from('12/3,'), Buffer.from('81a5', 'hex'), Buffer.from('300'), Buffer.from('897e0d0a', 'hex'), Buffer.from('8d878c762c8258', 'hex')])
  assert.deepEqual(read(statement), table(['日付', '金額'], ['12/3', '▼300円'], ['合計', '９']))
})

test('a cell is the file\'s letters: quotes, line breaks and spaces inside it kept, nothing worked out', () => {
  assert.deepEqual(read('a,b\n"x ""y""\nz", 1 \n=1+2,"=""0012"""\n-5,5" pipe'), table(['a', 'b'], ['x "y"\nz', ' 1 '], ['=1+2', '0012'], ['-5', '5" pipe']))
  assert.deepEqual(read('a\tb,c\n1\t2'), table(['a', 'b,c'], ['1', '2']))
  assert.deepEqual(read('a,b\r1,'), table(['a', 'b'], ['1', '']))
  assert.deepEqual(read('a,b\n1,2\n\n\n'), table(['a', 'b'], ['1', '2']))
})

test('what is not one clean table gives none, never a part of it', () => {
  for (const text of ['', 'a,b', 'a,b\n', 'お知らせ\n1\n2', '明細一覧\na,b\n1,2', 'a,b\n1', 'a,b\n1,2,3', 'a,b\n\n1,2', 'a,b\n"1,2', 'a,b\n1,"2', 'a,b\n1,"2"x', 'a,b\n"1"x,2', 'a,b\n1,\u00002', '<html>,x\n<p>']) assert.deepEqual(read(text), no('not-a-table'), JSON.stringify(text))
  assert.deepEqual(read(Buffer.from('612c620a31ff', 'hex')), no('letters'))
})

test('past a limit there is no table, not its first rows', () => {
  const rows = (n: number) => `a,b\n${'1,2\n'.repeat(n)}`
  assert.equal(read(rows(CSV_LIMITS.rows)).ok, true)
  assert.deepEqual(read(rows(CSV_LIMITS.rows + 1)), no('too-large'))
  const wide = (n: number) => `${Array(n).fill('x').join(',')}\n${Array(n).fill('1').join(',')}`
  assert.equal(read(wide(CSV_LIMITS.columns)).ok, true)
  assert.deepEqual(read(wide(CSV_LIMITS.columns + 1)), no('too-large'))
  assert.deepEqual(read(`a,b\n1,${'x'.repeat(CSV_LIMITS.bytes)}`), no('too-large'))
})

// ── A file of any length ──

const never = new AbortController().signal
const pieces = (bytes: Uint8Array, size: number): CsvSource => async function* () { for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size) }
async function lines(bytes: Uint8Array | string, size = 1) {
  const source = pieces(Buffer.from(bytes as string), size)
  const all: string[][] = []
  for await (const some of readCsvLines(source, await csvWriting(source, never), never)) all.push(...some)
  return all
}
const unread = (why: string) => (e: unknown) => e instanceof CsvUnreadable && e.why === why

test('however the file is cut into pieces, its lines are the same: a letter, a quote, a line end cut in two', async () => {
  const text = '\ufeff売上一覧\r\n\r\n日付,店,金額\r\n12/1,"青山 ""本店""\r\n2階","1,200"\r\n12/2,,\r\n\r\n\r\n'
  const want = [['売上一覧'], [''], ['日付', '店', '金額'], ['12/1', '青山 "本店"\r\n2階', '1,200'], ['12/2', '', '']]
  for (const size of [1, 2, 3, 7, 1000]) assert.deepEqual(await lines(text, size), want, String(size))
  const sjis = Buffer.from('93fa95742c8be08a7a0d0a31322f332c81a5333030', 'hex')
  for (const size of [1, 2, 5, 100]) assert.deepEqual(await lines(sjis, size), [['日付', '金額'], ['12/3', '▼300']], String(size))
  assert.deepEqual(await lines('a\tb,c\r1\t2'), [['a', 'b,c'], ['1', '2']])
})

test('Shift_JIS is found out even when its first letter comes late in the file', async () => {
  const late = Buffer.concat([Buffer.from('a,b\n' + '1,2\n'.repeat(50_000)), Buffer.from('93fa2c33', 'hex')])
  const all = await lines(late, 4096)
  assert.deepEqual([all.length, all.at(-1)], [50_002, ['日', '3']])
})

test('a file that cannot be read to its end throws, and says why', async () => {
  await assert.rejects(lines('a,b\n1,"2'), unread('not-a-table'))
  await assert.rejects(lines('a,b\n1,\u00002'), unread('not-a-table'))
  await assert.rejects(lines(Buffer.from('612c620a31ff', 'hex')), unread('letters'))
  await assert.rejects(lines(`${Array(201).fill('x').join(',')}\n`, 100), unread('too-large'))
  await assert.rejects(lines(`a,${'x'.repeat(10_001)}\n`, 5000), unread('too-large'))
  // A quote nobody closes is not held to the end of a large file.
  let read = 0
  const open: CsvSource = async function* () { yield Buffer.from('a,b\n"'); for (let i = 0; i < 1000; i++) { read = i; yield Buffer.alloc(100_000, 'x') } }
  await assert.rejects(async () => { for await (const some of readCsvLines(open, { encoding: 'utf-8', separator: ',' }, never)) void some }, unread('too-large'))
  assert.ok(read < 20, String(read))
})

test('reading stops when the run is cut', async () => {
  const cut = new AbortController()
  let given = 0
  const source: CsvSource = async function* () { for (let i = 0; i < 100; i++) { if (i === 3) cut.abort(new Error('cut')); given = i; yield Buffer.from('a,b\n') } }
  await assert.rejects(async () => { for await (const some of readCsvLines(source, { encoding: 'utf-8', separator: ',' }, cut.signal)) void some }, /cut/)
  assert.equal(given, 3)
})
