/**
 * Which rows are said to be seen on the site's own list after they went (client/shared/browser-list-seen.ts): judged by
 * machine on the app's own copies, whatever the AI pointed at. Every wrong "seen" that can be thought of is here and must
 * stay unseen. Two fictional subjects with nothing in common.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readAlreadyThere, seenPages, type LookedThere } from '../shared/browser-already-there'
import type { ListRowNow } from '../shared/browser-list'
import { seenIn, startList } from '../shared/browser-list-run'
import { rowsSeenAfter, type OnPage } from '../shared/browser-list-seen'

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

    it('one row alone: nothing tells what the list shows, so all of it has to be there', () => {
      const alone = (cells: readonly string[]) => rowsSeenAfter({ columns, rows: [rows[0]], targets: [0], before: empty, after: look([page([cells])], { 0: cells[0] }) })
      assert.equal(Object.keys(alone(rows[0])).length, 1)
      assert.deepEqual(alone(rows[0].slice(0, 2)), {})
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

it('only a row the site took and nobody saw is said to be in: one refused, in doubt, or read as another value stays as it is', () => {
  const page = { saw: ['a', 'b'], not: [] } as unknown as OnPage
  const run = (now: ListRowNow) => seenIn({ ...startList({ columns: ['a', 'b'], rows: [['1', '2']] }, () => 'x'), states: { 0: now } }, { 0: page }).states[0]
  assert.deepEqual(run({ state: 'done', unseen: true }), { state: 'done', page })
  for (const now of [{ state: 'done' }, { state: 'done', byPerson: true }, { state: 'done', unseen: true, read: 'differs' }, { state: 'refused' }, { state: 'unknown' }, { state: 'not-sent' }, { state: 'todo' }] as const) assert.deepEqual(run(now), now)
})
