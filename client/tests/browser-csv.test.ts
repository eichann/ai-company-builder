/** A CSV file as a table (shared/browser-csv.ts): every cell as the file writes it, or no table at all. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CSV_LIMITS, readCsvTable } from '../shared/browser-csv'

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
