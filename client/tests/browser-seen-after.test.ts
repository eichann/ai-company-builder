/**
 * Which rows are said to be seen on the site's own list after they went (client/shared/browser-seen-after.ts): judged by
 * machine on the app's own copies, whatever the AI pointed at. Every wrong "seen" that can be thought of is here and must
 * stay unseen. Two fictional subjects with nothing in common.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readAlreadyThere, seenPages, type LookedThere } from '../shared/browser-already-there'
import type { ListRowNow } from '../shared/browser-list'
import { seenIn, startList } from '../shared/browser-list-run'
import { rowsAlikeBefore, rowsSeenAfter, type OnPage } from '../shared/browser-seen-after'

/** A look: its pages as the operator went to them, `there` the row pointed at by the text its line begins with. */
function look(pages: ReadonlyArray<string | { stood: string }>, there: Record<number, string> = {}, rows = 9, whole = true): LookedThere {
  const s = seenPages()
  for (const p of pages) { if (typeof p === 'string') s.add(p, false, true); else s.add(p.stood, false, false) }
  const all = s.all()
  const got = readAlreadyThere(JSON.stringify({ there: Object.entries(there).map(([row, line]) => ({ row: Number(row) + 1, line: all.lines.findIndex(l => l.startsWith(line)) + 1 })), all: true, upTo: '' }), rows, all, whole)
  assert.ok(got)
  return got
}
const SUBJECTS = [
  { name: 'a register', columns: ['品名', '場所', '数'], rows: [['机', '会議室', '3'], ['椅子', '倉庫', '12'], ['棚', '倉庫', '4']] },
  { name: 'bookings', columns: ['担当', '日にち', '開始'], rows: [['見本 花子', '2027-02-01', '10:00'], ['見本 次郎', '2027-02-02', '13:00'], ['見本 三郎', '2027-02-03', '15:00']] },
] as const

for (const { name, columns, rows } of SUBJECTS) {
  describe(name, () => {
    const page = (cells: ReadonlyArray<readonly string[]>) => ['一覧', ...cells.map(r => r.join('\t'))].join('\n')
    const starts = (cells: ReadonlyArray<readonly string[]>) => Object.fromEntries(cells.map((r, i) => [i, r[0]]))
    const empty = look([page([['ほかの物', 'x', 'y']])])
    const ask = (over: Partial<Parameters<typeof rowsSeenAfter>[0]> = {}) => rowsSeenAfter({ columns, rows, targets: [0, 1, 2], before: empty, after: look([page(rows)], starts(rows)), ...over })
    const said = (r: ReturnType<typeof rowsSeenAfter>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [v.saw, v.not]]))

    it('each row on its line with what was sent is seen, by the names of what was seen', () => {
      assert.deepEqual(said(ask()), { 0: [columns, []], 1: [columns, []], 2: [columns, []] })
      // The list shows two of the three.
      const two = rows.map(r => r.slice(0, 2))
      assert.deepEqual(said(ask({ after: look([page(two)], starts(two)) })), Object.fromEntries(rows.map((_, i) => [i, [columns.slice(0, 2), [columns[2]]]])))
    })

    it('only the rows asked for, and only those pointed at', () => {
      assert.deepEqual(Object.keys(ask({ targets: [1] })), ['1'])
      assert.deepEqual(Object.keys(ask({ after: look([page(rows)], { 0: rows[0][0], 2: rows[2][0] }) })), ['0', '2'])
    })

    it('one value of the row is not what was sent: not that row, whatever was pointed at', () => {
      const other = rows.map((r, i) => (i === 1 ? [r[0], r[1], '99'] : r))
      assert.deepEqual(Object.keys(ask({ after: look([page(other)], starts(other)) })), ['0', '2'])
      // Compared is what left, not what the table says.
      assert.deepEqual(Object.keys(ask({ rows: rows.map((r, i) => (i === 1 ? [r[0], r[1], '99'] : r)) })), ['0', '2'])
      assert.deepEqual(Object.keys(ask({ rows: rows.map((r, i) => (i === 1 ? [r[0], r[1], null] : r)) })), ['0', '2'])
    })

    it('what was sent in one of its columns is not known: not said, though the list does not show that column', () => {
      const two = rows.map(r => r.slice(0, 2))
      assert.deepEqual(Object.keys(ask({ after: look([page(two)], starts(two)), rows: rows.map((r, i) => (i === 1 ? [r[0], r[1], null] : r)) })), ['0', '2'])
    })

    it('one cell stands for one value: two columns with the same value need two cells', () => {
      const same = [['3', '3', 'a'], ['4', '5', 'b']]
      const after = (cells: string[][]) => Object.keys(ask({ rows: same, targets: [0, 1], after: look([page(cells)], starts(cells)) }))
      assert.deepEqual([after([['3', 'x'], ['4', '5']]), after([['3', '3'], ['4', '5']])], [['1'], ['0', '1']])
    })

    it('one line of the site is one row: pointed at for two of them, neither is said', () => {
      const twin = [['x1', 'y1', 'a'], ['y1', 'x1', 'b']]
      const after = look([page([['x1', 'y1']])], { 0: 'x1', 1: 'x1' })
      assert.deepEqual([ask({ rows: twin, targets: [0, 1], after }), ask({ rows: twin, targets: [0], after })], [{}, {}])
      assert.deepEqual(Object.keys(ask({ rows: twin, targets: [0, 1], after: look([page([['x1', 'y1']])], { 0: 'x1' }) })), ['0'])
    })

    it('it was there before: not said to be this one', () => {
      assert.deepEqual(Object.keys(ask({ before: look([page([rows[2]])]) })), ['0', '1'])
    })

    it('one value alone, or a value inside a longer one, is not enough', () => {
      const one = rows.map(r => ['x', r[2]])
      assert.deepEqual(ask({ after: look([page(one)], { 0: `x | ${rows[0][2]}`, 1: `x | ${rows[1][2]}`, 2: `x | ${rows[2][2]}` }) }), {})
      const longer = rows.map(r => [r[0], `${r[1]} 別`, r[2]])
      // Where no row shows it so, the other two are what the list shows.
      assert.deepEqual(said(ask({ after: look([page(longer)], starts(longer)) }))[0], [[columns[0], columns[2]], [columns[1]]])
      const mixed = rows.map((r, i) => (i === 0 ? [r[0], `${r[1]} 別`, r[2]] : r))
      assert.deepEqual(Object.keys(ask({ after: look([page(mixed)], starts(mixed)) })), ['1', '2'])
    })

    it('a row that sent one value alone is seen by that one', () => {
      const alone = [[rows[0][0], '', ''], [...rows[1]]]
      assert.deepEqual(said(ask({ rows: alone, targets: [0, 1], after: look([page([[rows[0][0], '', 'x'], [...rows[1]]])], starts(alone)) })), { 0: [[columns[0]], []], 1: [columns, []] })
    })

    it('two rows of the table alike in all that is seen: neither', () => {
      const twice = [rows[0], [...rows[0].slice(0, 2), '77'], rows[2]]
      const two = twice.map(r => r.slice(0, 2))
      assert.deepEqual(Object.keys(ask({ rows: twice, after: look([page(two)], { 0: rows[0][0], 1: rows[0][0], 2: rows[2][0] }) })), ['2'])
    })

    it('either look not to its end: nothing', () => {
      assert.deepEqual(ask({ before: look([page([['ほかの物', 'x', 'y']])], {}, 9, false) }), {})
      assert.deepEqual(ask({ after: look([page(rows)], starts(rows), 9, false) }), {})
    })

    it('only on the page the window stood on: it may be the sent form again; the same page gone to counts', () => {
      assert.deepEqual(ask({ after: look([{ stood: page(rows) }, page([['ほか', 'x', 'y']])], starts(rows)) }), {})
      assert.equal(Object.keys(ask({ after: look([{ stood: page(rows) }, page(rows)], starts(rows)) })).length, 3)
      assert.equal(Object.keys(ask({ after: look([{ stood: `写し\n${page(rows)}` }, page(rows)], starts(rows)) })).length, 3)
    })

    it('one thing sent, a table of one row: two of its values on one new line are enough, and the rest is named', () => {
      const alone = (cells: readonly string[], over: Partial<Parameters<typeof rowsSeenAfter>[0]> = {}) => said(rowsSeenAfter({ columns, rows: [rows[0]], targets: [0], before: empty, after: look([page([cells])], { 0: cells[0] }), ...over }))
      assert.deepEqual([alone(rows[0]), alone(rows[0].slice(0, 2)), alone([rows[0][0], 'x'])], [{ 0: [columns, []] }, { 0: [columns.slice(0, 2), [columns[2]]] }, {}])
      assert.deepEqual(alone(rows[0], { before: look([page([rows[0]])]) }), {})
    })

    it('the number the site gave is one more thing to find: with one value it makes two, alone or under another number it says nothing', () => {
      const alone = (cells: readonly string[], before = empty) => Object.keys(rowsSeenAfter({ columns, rows: [rows[0]], targets: [0], given: { 0: 'R-0042' }, before, after: look([page([cells])], { 0: cells[0] }) })).length
      assert.deepEqual([alone([rows[0][0], 'R-0042']), alone(['x', 'R-0042']), alone([rows[0][0], 'R-0041']), alone(rows[0])], [1, 0, 0, 1])
      // Another of the very same things was there already: by its number this one is new, by its values alone nothing says so.
      const twin = look([page([[...rows[0], 'R-0007']])])
      assert.deepEqual([alone([...rows[0], 'R-0042'], twin), alone([...rows[0], 'R-0007'], twin), alone(rows[0], twin)], [1, 0, 0])
      // It tells two rows of the table apart that are alike.
      const twice = [rows[0], rows[0]]
      const cells = [[...rows[0], 'R-0042'], [...rows[0], 'R-0043']]
      const both = (given: Record<number, string>) => Object.keys(rowsSeenAfter({ columns, rows: twice, targets: [0, 1], given, before: empty, after: look([page(cells)], { 0: cells[0].join(' | '), 1: cells[1].join(' | ') }) }))
      assert.deepEqual([both({ 0: 'R-0042', 1: 'R-0043' }), both({})], [['0', '1'], []])
    })

    it('under its own heading stands something else: rounded, cut short or another value, that row is not said to be in', () => {
      const sent = [rows[0][0], rows[0][1], '12000']
      const at = (head: readonly string[], cells: readonly string[], over: Partial<Parameters<typeof rowsSeenAfter>[0]> = {}) =>
        said(rowsSeenAfter({ columns, rows: [sent], targets: [0], before: empty, after: look([page([head, cells])], { 0: cells[0] }), ...over }))
      for (const other of ['1.2万', '12,00…', '11000', '—']) assert.deepEqual(at(columns, [sent[0], sent[1], other]), {}, other)
      // Written another way it is the same.
      for (const way of ['12,000', '12,000円', '¥12,000', '12000件']) assert.deepEqual(at(columns, [sent[0], sent[1], way]), { 0: [columns, []] }, way)
      // By the site's own word for it; by 「見出し：」 in the cell itself, which also shows what is the same.
      const own = ['番号', '所', '額']
      assert.deepEqual([at(own, [sent[0], sent[1], '11000']), at(own, [sent[0], sent[1], '11000'], { labels: own })], [{ 0: [columns.slice(0, 2), [columns[2]]] }, {}])
      const item = (v: string) => rowsSeenAfter({ columns, rows: [sent], targets: [0], before: empty, after: look([page([[`${columns[0]}：${sent[0]}`, `${columns[1]}: ${sent[1]}`, `${columns[2]}：${v}`]])], { 0: columns[0] }) })
      assert.deepEqual([said(item('12000')), said(item('12,000')), said(item('11000'))], [{ 0: [columns, []] }, { 0: [columns, []] }, {}])
      // No heading, another word, the heading twice, or not as many cells: nothing says what it is of, and it is told as not seen.
      for (const head of [['a', 'b', 'c'], [...columns, '操作'], columns.slice(1)]) assert.deepEqual(at(head, [sent[0], sent[1], '11000']), { 0: [columns.slice(0, 2), [columns[2]]] }, head.join())
      // The heading twice: whose of the two it is, nothing says, and neither counts.
      assert.deepEqual(at(['a', columns[2], columns[2]], [sent[0], sent[1], '11000']), {})
      // Of another table on the page, text between them.
      assert.deepEqual(said(rowsSeenAfter({ columns, rows: [sent], targets: [0], before: empty, after: look([`${columns.join('\t')}\n別の表\n${[sent[0], sent[1], '11000'].join('\t')}`], { 0: sent[0] }) })), { 0: [columns.slice(0, 2), [columns[2]]] })
      // A value under another column's heading is not this column's.
      assert.deepEqual(at([columns[1], columns[0], 'x'], [sent[0], sent[1], 'y']), {})
    })

    it('the number the site gave is found under the site\'s own heading for it, letter by letter', () => {
      const at = (given: string, shown: string) => Object.keys(rowsSeenAfter({ columns, rows: [[rows[0][0], rows[0][1], '']], targets: [0], given: { 0: given }, before: empty, after: look([page([['受付番号', columns[0], '備考'], [shown, rows[0][0], 'x']])], { 0: shown }) })).length
      assert.deepEqual([at('1204', '1204'), at('1204', '1,204'), at('1204', '1205')], [1, 0, 0])
    })

    it('a value under a heading that is none of the table\'s is not one of its values: the site\'s own numbering above all', () => {
      const sent = [[rows[0][0], rows[0][1], '1'], [rows[1][0], rows[1][1], '7']]
      const at = (lines: ReadonlyArray<readonly string[]>, head: readonly string[] = ['No.', columns[0], columns[1], '登録日']) => said(rowsSeenAfter({ columns, rows: sent, targets: [0, 1], before: empty, after: look([page([head, ...lines])], { 0: lines[0].join(' | '), 1: lines[1].join(' | ') }) }))
      // The list shows no number of things: the first row's 1 is the site's numbering, and the second row lacks nothing.
      const two = [columns.slice(0, 2), [columns[2]]]
      assert.deepEqual(at([['1', ...sent[0].slice(0, 2), '2027/1/5'], ['2', ...sent[1].slice(0, 2), '2027/1/5']]), { 0: two, 1: two })
      // One name and a numbering that falls on what was sent: somebody else's row.
      assert.deepEqual(at([['1', sent[0][0], 'よその所', '2027/1/5'], ['7', sent[1][0], 'よその所', '2027/1/5']], ['No.', columns[0], '備考', '登録日']), {})
    })

    it('another day tells two apart only where both lines say it, with its year, under that heading', () => {
      const [a, b] = columns
      const head = [a, b, '期限']
      const line = [rows[0][0], rows[0][1]]
      const at = (was: ReadonlyArray<readonly string[]>, now: ReadonlyArray<readonly string[]> = [head, [...line, '2027/2/1']]) => Object.keys(rowsSeenAfter({ columns: head, rows: [[...line, '2027-02-01']], targets: [0], before: look([page(was)]), after: look([page(now)], { 0: line.join(' | ') }) })).length
      assert.equal(at([head, [...line, '2027/1/25']]), 1)
      // Before: no such column, no heading, another one's, no year, no day; after: no heading.
      for (const was of [[[a, b], line], [[...line, '2027/1/25']], [[a, b, '登録日'], [...line, '2027/1/25']], [head, [...line, '1/25']], [head, [...line, '未定']]]) assert.equal(at(was), 0, was.join())
      assert.equal(at([head, [...line, '2027/1/25']], [[...line, '2027-02-01']]), 0)
    })

    it('the number alone is not the thing sent, though only one value was sent with it', () => {
      const one = (cells: readonly string[]) => Object.keys(rowsSeenAfter({ columns, rows: [[rows[0][0], '', '']], targets: [0], given: { 0: 'R-0042' }, before: empty, after: look([page([cells])], { 0: cells[0] }) })).length
      assert.deepEqual([one(['x', 'R-0042']), one([rows[0][0], 'R-0042'])], [0, 1])
    })

    it('a value under the heading of a column that was sent empty is that one\'s, never the second value of this one', () => {
      const at = (head: readonly string[]) => Object.keys(rowsSeenAfter({ columns, rows: [[rows[0][0], '3', '']], targets: [0], before: empty, after: look([page([head, [rows[0][0], '3']])], { 0: rows[0][0] }) })).length
      assert.deepEqual([at([columns[0], columns[2]]), at([columns[0], columns[1]])], [0, 1])
    })

    it('the same values stood there before, though under other headings: still not said to be new', () => {
      const before = look([page([[columns[1], columns[0], columns[2]], rows[0]])])
      const alone = (was: LookedThere) => Object.keys(rowsSeenAfter({ columns, rows: [rows[0]], targets: [0], before: was, after: look([page([columns, rows[0]])], { 0: rows[0][0] }) })).length
      assert.deepEqual([alone(before), alone(empty)], [0, 1])
    })

    it('a day written another way under its heading is the same day; another day is not', () => {
      const [a, , c] = columns
      const at = (day: string) => said(rowsSeenAfter({ columns: [a, '期限', c], rows: [[rows[0][0], '2027-02-01', '5']], targets: [0], before: empty, after: look([page([[a, '期限', c], [rows[0][0], day, '5']])], { 0: rows[0][0] }) }))
      assert.deepEqual([at('2027/2/1'), at('2027年2月1日（月）'), at('2027/2/2')], [{ 0: [[a, '期限', c], []] }, { 0: [[a, '期限', c], []] }, {}])
    })

    it('the same thing on another day was there before: told apart by the day, however the site writes it', () => {
      const [a, b] = columns
      const line = (day: string) => page([[a, b, '期限'], [rows[0][0], rows[0][1], day]])
      const at = (was: string, now = '2027/2/1') => Object.keys(rowsSeenAfter({ columns: [a, b, '期限'], rows: [[rows[0][0], rows[0][1], '2027-02-01']], targets: [0], before: look([line(was)]), after: look([line(now)], { 0: rows[0][0] }) })).length
      assert.deepEqual([at('2027/1/25'), at('2027/2/1'), at('2027年2月1日'), at('2027年2月1日', '2027-02-01'), at('2/1')], [1, 0, 0, 0, 0])
    })

    it('a time beside the day has to be the same one, and a weekday that day\'s own', () => {
      const [a, b] = columns
      const head = [a, b, '期限']
      const at = (sent: string, day: string, was: string[][] = []) => said(rowsSeenAfter({ columns: head, rows: [[rows[0][0], rows[0][1], sent]], targets: [0], before: look([page([head, ...was])]), after: look([page([head, [rows[0][0], rows[0][1], day]])], { 0: rows[0][0] }) }))
      const [all, less] = [{ 0: [head, []] }, { 0: [[a, b], ['期限']] }]
      assert.deepEqual(['2027/2/1 10:00', '2027年2月1日(月) 10:00', '2027-02-01T10:00:00'].map(d => at('2027-02-01 10:00', d)), [all, all, all])
      assert.deepEqual(['2027-02-01 15:00', '2027/2/1 15:00', '2/1 15:00', '2027/2/2 10:00', '2027/2/1 10:00〜12:00', '2027/2/1 10:00:30'].map(d => at('2027-02-01 10:00', d)), Array(6).fill({}))
      assert.deepEqual([at('2027-02-01 10:00', '2027/2/1'), at('2027-02-01', '2027/2/1 10:00'), at('2027-02-01 10:00', '2/1 10:00')], [less, less, less])
      assert.deepEqual(['2027年2月1日（月）', '2027/2/1(月)', '2027年2月1日（火）', '2027/2/1 (日)', '2027/2/31'].map(d => at('2027-02-01', d)), [all, all, {}, {}, {}])
      // The same at another time was there before: another one. At the same time, or one that is not said: maybe this one.
      assert.deepEqual(['2027/2/1 15:00', '2027/2/1 10:00', '2027/2/1'].map(d => at('2027-02-01 10:00', '2027/2/1 10:00', [[rows[0][0], rows[0][1], d]])), [all, {}, {}])
    })

    it('a day without its year proves nothing and says nothing against: the rest has to be enough, and not have been there before', () => {
      const [a, b] = columns
      const head = [a, b, '期限']
      const at = (day: string, was: string[][] = []) => said(rowsSeenAfter({ columns: head, rows: [[rows[0][0], rows[0][1], '2027-12-01']], targets: [0], before: look([page([head, ...was])]), after: look([page([head, [rows[0][0], rows[0][1], day]])], { 0: rows[0][0] }) }))
      for (const day of ['12/1', '12月1日(水)', '2027/12/1 10:00']) assert.deepEqual(at(day), { 0: [[a, b], ['期限']] }, day)
      assert.deepEqual([at('12/2'), at('1/12'), at('2026/12/1'), at('12/1', [[rows[0][0], rows[0][1], '11/24']])], [{}, {}, {}, {}])
      // With the day alone beside one value, one value is all there is.
      assert.deepEqual(rowsSeenAfter({ columns: [a, '期限'], rows: [[rows[0][0], '2027-12-01']], targets: [0], before: empty, after: look([page([[a, '期限'], [rows[0][0], '12/1']])], { 0: rows[0][0] }) }), {})
    })

    it('kept back only because something alike stood there before: told, so that a person can count them', () => {
      const ask1 = { columns, rows, targets: [0, 1, 2], before: look([page([rows[2]])]), after: look([page(rows.slice(1))], { 1: rows[1][0], 2: rows[2][0] }) }
      assert.deepEqual([Object.keys(rowsSeenAfter(ask1)), rowsAlikeBefore(ask1), rowsAlikeBefore({ ...ask1, before: empty })], [['1'], [2], []])
      const run = seenIn({ ...startList({ columns: [...columns], rows: rows.map(r => [...r]) }, () => 'x'), states: { 1: { state: 'done', unseen: true }, 2: { state: 'done', unseen: true }, 0: { state: 'refused' } } }, rowsSeenAfter(ask1), [0, ...rowsAlikeBefore(ask1)])
      assert.deepEqual([run.states[1].unseen, run.states[2], run.states[0]], [undefined, { state: 'done', unseen: true, alike: true }, { state: 'refused' }])
    })

    it('two rows of the table that differ only in how a value is written are alike', () => {
      const twice = [[rows[0][0], rows[0][1], '1200'], [rows[0][0], rows[0][1], '1,200']]
      const cells = [[...twice[0], 'x'], [...twice[0], 'y']]
      const head = [...columns, '別']
      assert.deepEqual(rowsSeenAfter({ columns, rows: twice, targets: [0, 1], before: empty, after: look([page([head, ...cells])], { 0: cells[0].join(' | '), 1: cells[1].join(' | ') }) }), {})
    })

    it('what may be the same by its number or its day is enough to keep a row back, in the table and on the list before', () => {
      const [a, b] = columns
      const at = (head: string, values: string[], shown: string, was: string[]) => {
        const line = (v: string) => [rows[0][0], rows[0][1], v]
        const p = (cells: string[]) => look([page([[a, b, head], ...cells.map(line)])], { 0: line(shown).join(' | ') })
        return Object.keys(rowsSeenAfter({ columns: [a, b, head], rows: values.map(line), targets: [0], before: was.length ? look([page([[a, b, head], ...was.map(line)])]) : empty, after: p([shown]) })).length
      }
      assert.deepEqual([at('数', ['3'], '3', []), at('数', ['3', '3個'], '3', []), at('数', ['3'], '3', ['3個']), at('数', ['3'], '3', ['4個'])], [1, 0, 0, 1])
      assert.deepEqual([at('期限', ['2027-02-01', '2/1'], '2027-02-01', []), at('期限', ['2027-02-01', '2/2'], '2027-02-01', [])], [0, 1])
    })

    it('a code is not a number: 0012 is not 12; and without a heading a value counts only as it was sent', () => {
      const at = (head: readonly string[], sent: string, shown: string) => said(rowsSeenAfter({ columns, rows: [[rows[0][0], rows[0][1], sent]], targets: [0], before: empty, after: look([page([head, [rows[0][0], rows[0][1], shown]])], { 0: rows[0][0] }) }))
      assert.deepEqual([at(columns, '0012', '12'), at(columns, '12', '0012'), at(columns, '0012', '0012')], [{}, {}, { 0: [columns, []] }])
      // What one of the looser comparisons of the app takes for the same.
      for (const [sent, shown] of [['2027.1', '2027.10'], ['1.2', '1.20'], ['1', '①'], ['1234', '12 34'], ['3箱', '3個'], ['ABC', 'abc']]) {
        assert.deepEqual([at(columns, sent, shown), at(columns, shown, sent)], [{}, {}], `${sent} ${shown}`)
        // Nor without a heading, where it is only not seen.
        assert.deepEqual([at(['a', 'b', 'c'], sent, shown), at(['a', 'b', 'c'], shown, sent)], Array(2).fill({ 0: [columns.slice(0, 2), [columns[2]]] }), `${sent} ${shown}`)
      }
      for (const [sent, shown] of [['1234.5', '1,234.5'], ['12000', '12,000円'], ['3', '3名'], ['2027-02-01', '2027年2月1日（月）']]) assert.deepEqual(at(columns, sent, shown), { 0: [columns, []] }, `${sent} ${shown}`)
      assert.deepEqual(at(['a', 'b', 'c'], '12', '12名'), { 0: [columns.slice(0, 2), [columns[2]]] })
    })

    it('of many rows, one written another way under its heading is no reason to leave it out', () => {
      const many = [[rows[0][0], rows[0][1], '900'], [rows[1][0], rows[1][1], '1200']]
      const after = (amount: string) => Object.keys(rowsSeenAfter({ columns, rows: many, targets: [0, 1], before: empty, after: look([page([columns, many[0], [many[1][0], many[1][1], amount]])], starts(many)) }))
      assert.deepEqual([after('1,200'), after('1,300')], [['0', '1'], ['0']])
    })

    it('an empty value was not sent to be seen: it is asked of nobody, and never named', () => {
      const blank = rows.map((r, i) => (i === 0 ? [r[0], r[1], ''] : r))
      const got = said(rowsSeenAfter({ columns, rows: blank, targets: [0], before: empty, after: look([page(blank)], starts(blank)) }))
      assert.deepEqual(got, { 0: [columns.slice(0, 2), []] })
    })
  })
}

it('a table of one column needs that one', () => {
  const rows = [['机 A'], ['机 B']]
  const after = look(['一覧\n机 A\n机 B'], { 0: '机 A', 1: '机 B' })
  assert.deepEqual(Object.keys(rowsSeenAfter({ columns: ['品名'], rows, targets: [0, 1], before: look(['一覧\nなし']), after })), ['0', '1'])
})

it('a table of days alone: a new day is seen, one that stood there however it was written is not', () => {
  const at = (was: string) => Object.keys(rowsSeenAfter({ columns: ['休館日'], rows: [['2027-02-01']], targets: [0], before: look([`一覧\n休館日\t印\n${was}\tx`]), after: look(['一覧\n休館日\t印\n2027/2/1\tx'], { 0: '2027/2/1' }) })).length
  assert.deepEqual([at('2027/1/25'), at('2027年2月1日'), at('2/1')], [1, 0, 0])
})

it('a column picked from a list is seen only by the chosen words: a counter after them is another choice', () => {
  const columns = ['品名', '区分', '数']
  const rows = [['机', '10', '3']]
  const at = (shown: string, chosen?: ReadonlySet<number>) => Object.keys(rowsSeenAfter({ columns, rows, chosen, targets: [0], before: look(['一覧\nなし']), after: look([`一覧\n${columns.join('\t')}\n机\t${shown}\t3`], { 0: '机' }) })).length
  assert.deepEqual([at('10枚'), at('10枚', new Set([1])), at('10', new Set([1]))], [1, 0, 1])
})

it('only a row the site took and nobody saw is said to be in: one refused, in doubt, or read as another value stays as it is', () => {
  const page = { saw: ['a', 'b'], not: [] } as unknown as OnPage
  const run = (now: ListRowNow) => seenIn({ ...startList({ columns: ['a', 'b'], rows: [['1', '2']] }, () => 'x'), states: { 0: now } }, { 0: page }).states[0]
  assert.deepEqual(run({ state: 'done', unseen: true }), { state: 'done', page })
  for (const now of [{ state: 'done' }, { state: 'done', byPerson: true }, { state: 'done', unseen: true, read: 'differs' }, { state: 'refused' }, { state: 'unknown' }, { state: 'not-sent' }, { state: 'todo' }] as const) assert.deepEqual(run(now), now)
})
