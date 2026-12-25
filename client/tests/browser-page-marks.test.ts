/**
 * Which words belong together, as the page's reader marks them (BROWSER_POINT_SCRIPT, `PageMarks`), on made-up pages in jsdom:
 * a merged cell in every place it reaches over, and no row at all of a table that does not come out whole.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readBrowserPageWords } from '../shared/browser-point'
import { readHtml } from './site-page'

function marksOf(body: string) {
  const words = readHtml(body)
  assert.ok(words?.marks, body)
  return words.marks
}
/** `~2` after a cell: over two rows, `>2`: over two columns. */
const html = (...rows: string[]) => `<table>${rows.map(r => `<tr>${r.split('|').map(c => {
  const [, text, down, across] = /^(.*?)(?:~(\d+))?(?:>(\d+))?$/.exec(c)!
  return `<td${down ? ` rowspan="${down}"` : ''}${across ? ` colspan="${across}"` : ''}>${text}</td>`
}).join('')}</tr>`).join('')}</table>`
const rowsOf = (body: string) => marksOf(body).tables[0].rows?.map(r => r.cells.map((c, i) => c.join('+') + { own: '', left: '<', above: '^' }[r.from[i]]).join('|')) ?? null

test('a cell over several rows or columns stands in each of them, marked', () => {
  assert.deepEqual(rowsOf(html('1次~2|佐倉', '木村', '2次|森下')), ['1次|佐倉', '1次^|木村', '2次|森下'])
  assert.deepEqual(rowsOf(html('品番~2|数>2', '入|出')), ['品番|数|数<', '品番^|入|出'])
  assert.deepEqual(rowsOf(html('a|b~0', 'c', 'd')), ['a|b', 'c|b^', 'd|b^'])
  assert.deepEqual(rowsOf(html('<div>佐倉</div><div>木村</div>|x')), ['佐倉+木村|x'])
})

test('a table that does not come out whole gives no row', () => {
  for (const [what, body] of [
    ['a cell past the last row', html('1次|佐倉', '2次~3|木村', '森下')],
    ['past the last row of its part', '<table><tbody><tr><td rowspan="2">1次</td><td>佐倉</td></tr></tbody><tbody><tr><td>木村</td></tr></tbody></table>'],
    ['a row it covers is not drawn', '<table><tr><td rowspan="3">2次</td><td>佐倉</td></tr><tr style="display:none"><td>木村</td></tr><tr><td>森下</td></tr></table>'],
    ['a row a cell short', html('a|b|c', 'd|e')],
    ['two cells in one place', html('a|b~2|c', 'd>2|e')],
    ['a cell drawn elsewhere', html('a|b', 'c|d').replace('<td>c', '<td style="display:block">c')],
    ['a row drawn as something else', html('a|b', 'c|d').replace('</tr><tr>', '</tr><tr style="display:flex">')],
    ['a cell of many blocks', html(`a|${'<div>x</div>'.repeat(21)}`)],
    ['more columns than are held', html('a>61')],
    ['more words than are held', html(`${'あ'.repeat(1_000)}>40`)],
    ['rows it says are not drawn', html('a|b').replace('<table', '<table aria-rowcount="40"')],
    ['a table within it', html(`a|${html('b')}`)],
  ] as const) assert.equal(rowsOf(body), null, what)
  assert.deepEqual(marksOf('<dl><dt style="display:inline">a</dt><dd style="display:inline">b</dd></dl>').lists.map(l => l.items), [null])
  assert.deepEqual(marksOf('<dl><dd>b</dd><dt>a</dt></dl>').lists.map(l => l.items), [null])
})

test('a picture in a cell comes with the words the page keeps for it, and is told from an empty cell without any', () => {
  const of = (cell: string) => { return marksOf(html(`1|${cell}`)).tables[0].rows![0].pictures[1] }
  for (const [cell, expected] of [
    ['', []], ['済', []], ['<img alt="済">', ['済']], ['<img title="済">', ['済']], ['<img>', ['']], ['<svg><title>済</title><path/></svg>', ['済']], ['<i role="img" aria-label="済"><svg></svg></i>', ['済']],
    ['<span title="済"><img></span>', ['済']], ['<img alt="済" style="visibility: hidden">', []], ['<img alt="済"><img alt="戻し">', ['済', '戻し']], ['佐倉 <img alt="済">', ['済']],
    ['<i title="済" style="background-image: url(/x.png)"></i>', ['済']], ['<i style="background-image: url(/x.png)"></i>', ['']], ['<i style="background-image: linear-gradient(red, blue)"></i>', []],
  ] as const) assert.deepEqual(of(cell), expected, cell)
})

test('marks out of shape make the whole page none', () => {
  const page = { lines: [{ row: true, places: ['a', 'b'] }], truncated: false, frames: false }
  const row = { at: [0], cells: [['a'], ['b']], from: ['own', 'left'], head: [true, false], more: [false, false], pictures: [[], ['']] }
  const item = { at: [0], names: ['a'], values: ['b'], more: false }
  const good = { ...page, marks: { tables: [{ at: [0], rows: [row] }, { at: [], rows: null }], lists: [{ at: [0], items: [item] }] } }
  assert.deepEqual(readBrowserPageWords(JSON.stringify(good)), good)
  const table = (r: unknown) => ({ tables: [{ at: [0], rows: [row, r] }], lists: [] })
  for (const marks of [null, {}, { tables: [] }, table(null), table({ ...row, at: [1] }), table({ ...row, cells: [['a']] }), table({ ...row, cells: ['a', 'b'] }), table({ ...row, from: ['own', 'x'] }), table({ ...row, head: [true] }), table({ ...row, more: undefined }), table({ ...row, pictures: undefined }), table({ ...row, pictures: [[]] }), table({ ...row, pictures: ['', ''] }),
    { tables: [], lists: [{ at: [0], items: [{ ...item, values: 'b' }] }] }, { tables: [], lists: [{ at: [-1], items: null }] }]) {
    assert.equal(readBrowserPageWords(JSON.stringify({ ...page, marks })), null, JSON.stringify(marks))
  }
})
