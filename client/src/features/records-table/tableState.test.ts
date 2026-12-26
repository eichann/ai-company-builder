import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { RecordsTablePage, RecordsTableQuery, RecordsTableRow } from '../../../shared/records-table'
import type { RecordsTableReads } from './api'
import { inPlace } from './model'
import { useAuthStore } from '../../stores/authStore'
import { chooseKind, followOutside, followWaitMs, openRecordsTable, readMore, reloadTable, resetRecordsTable, setSort, setText, useRecordsTableState } from './tableState'

const row = (id: string): RecordsTableRow => ({ id, title: id, stateLabel: null, finished: false, updatedAt: '2026-11-20T00:00:00Z', cells: {} })
const ok = (kind: string, ids: string[], total = ids.length): Extract<RecordsTablePage, { success: true }> => ({
  success: true, available: true, kinds: [{ name: 'task', label: 'やること' }, { name: 'decision', label: '決めたこと' }],
  kind, columns: [], total, offset: 0, rows: ids.map(row),
})

/** Answers each question when the test says so (in any order). */
function manualReads() {
  const asked: Array<{ query: RecordsTableQuery; answer: (p: RecordsTablePage) => void }> = []
  const reads: RecordsTableReads = {
    getRecordsTablePage: (_c, query) => new Promise(resolve => { asked.push({ query, answer: resolve }) }),
  }
  return { reads, asked }
}
const ids = () => useRecordsTableState.getState().page?.rows.map(r => r.id)

beforeEach(() => resetRecordsTable())

test('rows are exactly what the server answered: a record it did not return is never shown', async () => {
  const { reads, asked } = manualReads()
  const done = openRecordsTable('u1:c1', 'c1', 'task', reads)
  const first = ok('task', ['task-1', 'task-3', 'task-5'])
  first.rows[1] = { ...first.rows[1], personal: true, cells: { assignee: { text: '佐藤', sort: '佐藤' } } }
  first.rows[2] = { ...first.rows[2], membersOnly: true, finished: true }
  asked[0].answer(first)
  await done
  assert.deepEqual(useRecordsTableState.getState().page?.rows, first.rows, 'the rows answered, whole: none added, left out or changed')
  // Read again: what the server no longer returns (made owner-only, moved private) is gone.
  const again = reloadTable('c1', reads)
  asked[1].answer(ok('task', ['task-3']))
  await again
  assert.deepEqual(ids(), ['task-3'])
})

test('switching kinds fast: an older answer arriving last never replaces the newer one', async () => {
  const { reads, asked } = manualReads()
  const first = openRecordsTable('u1:c1', 'c1', 'task', reads)
  const second = chooseKind('c1', 'decision', reads)
  asked[1].answer(ok('decision', ['decision-1']))
  await second
  asked[0].answer(ok('task', ['task-1']))
  await first
  const s = useRecordsTableState.getState()
  assert.equal(s.page?.kind, 'decision')
  assert.deepEqual(ids(), ['decision-1'])
  assert.equal(s.loading, null)
})

test('another member or company starts from nothing, and an answer for the earlier one is dropped', async () => {
  const { reads, asked } = manualReads()
  const a = openRecordsTable('u1:c1', 'c1', 'task', reads)
  asked[0].answer(ok('task', ['task-1']))
  await a
  const late = reloadTable('c1', reads)
  const b = openRecordsTable('u2:c1', 'c1', undefined, reads)
  assert.equal(useRecordsTableState.getState().page, null, 'u2 never sees u1\'s rows, even while loading')
  asked[1].answer(ok('task', ['task-1', 'task-secret']))
  await late
  assert.equal(useRecordsTableState.getState().page, null)
  asked[2].answer(ok('task', ['task-2']))
  await b
  assert.deepEqual(ids(), ['task-2'])
})

test('さらに読む asks from the end of what is read and adds each record once', async () => {
  const { reads, asked } = manualReads()
  const a = openRecordsTable('u1:c1', 'c1', 'task', reads)
  asked[0].answer(ok('task', ['t1', 't2'], 4))
  await a
  const more = readMore('c1', reads)
  assert.equal(asked[1].query.offset, 2)
  asked[1].answer(ok('task', ['t3', 't4'], 4))
  await more
  assert.deepEqual(ids(), ['t1', 't2', 't3', 't4'])
  assert.equal(useRecordsTableState.getState().page?.stopped, undefined)
})

test('a record added ahead between pages: the next page counts by the server offset, reading stops and says the list changed', async () => {
  const { reads, asked } = manualReads()
  const a = openRecordsTable('u1:c1', 'c1', 'task', reads)
  asked[0].answer(ok('task', ['t1', 't2'], 6))
  await a
  const more = readMore('c1', reads)
  // t0 came in ahead: the server's page 2 starts with t2 again.
  asked[1].answer(ok('task', ['t2', 't3'], 7))
  await more
  const page = useRecordsTableState.getState().page!
  assert.deepEqual(ids(), ['t1', 't2', 't3'])
  assert.equal(page.consumed, 4, 'the offset reached, not the rows shown')
  assert.equal(page.stopped, 'changed')
  void readMore('c1', reads)
  assert.equal(asked.length, 2, 'stopped: the same tail is never asked again')
  // A record already read in the next page (same total: one moved ahead) also stops; so does a page adding nothing.
  const b = reloadTable('c1', reads)
  asked[2].answer(ok('task', ['t1', 't2'], 4))
  await b
  const again = readMore('c1', reads)
  assert.equal(asked[3].query.offset, 2)
  asked[3].answer(ok('task', ['t1', 't2'], 4))
  await again
  assert.equal(useRecordsTableState.getState().page?.stopped, 'changed')
  // Same total, one record moved ahead: page 2 repeats t2 and another may be skipped — stop too.
  const c = reloadTable('c1', reads)
  asked[4].answer(ok('task', ['t1', 't2'], 6))
  await c
  const shifted = readMore('c1', reads)
  asked[5].answer(ok('task', ['t2', 't3'], 6))
  await shifted
  assert.deepEqual(ids(), ['t1', 't2', 't3'])
  assert.equal(useRecordsTableState.getState().page?.stopped, 'changed')
})

test('さらに読む answered with another kind (the kind gone) keeps the rows read and stops', async () => {
  const { reads, asked } = manualReads()
  const a = openRecordsTable('u1:c1', 'c1', 'decision', reads)
  asked[0].answer(ok('decision', ['d1'], 3))
  await a
  const more = readMore('c1', reads)
  asked[1].answer(ok('task', ['t1']))
  await more
  const page = useRecordsTableState.getState().page!
  assert.equal(page.kind, 'decision')
  assert.deepEqual(ids(), ['d1'])
  assert.equal(page.stopped, 'kindGone')
})

test('past the query\'s reach (offset 10000) nothing more is asked; the page says to narrow', async () => {
  const { reads, asked } = manualReads()
  const a = openRecordsTable('u1:c1', 'c1', 'task', reads)
  asked[0].answer(ok('task', ['t1'], 20_000))
  await a
  useRecordsTableState.setState(s => ({ page: { ...s.page!, consumed: 10_001 } }))
  void readMore('c1', reads)
  assert.equal(asked.length, 1)
  assert.equal(useRecordsTableState.getState().page?.stopped, 'limit')
})

test('nobody signed in reads nothing; signing out forgets the rows and drops an answer on its way', async () => {
  const { reads, asked } = manualReads()
  await openRecordsTable(null, 'c1', 'task', reads)
  void reloadTable('c1', reads)
  void readMore('c1', reads)
  assert.equal(asked.length, 0)
  assert.equal(useRecordsTableState.getState().scope, null)
  useAuthStore.setState({ user: { id: 'u1', name: 'a', email: 'a@example.com' } as never })
  const a = openRecordsTable('u1:c1', 'c1', 'task', reads)
  asked[0].answer(ok('task', ['t1']))
  await a
  const late = reloadTable('c1', reads)
  useAuthStore.setState({ user: null })
  assert.equal(useRecordsTableState.getState().page, null)
  asked[1].answer(ok('task', ['t1']))
  await late
  assert.equal(useRecordsTableState.getState().page, null)
})

test('a failed read keeps the same question\'s rows and says why; another kind\'s rows are not left under it', async () => {
  const { reads, asked } = manualReads()
  const a = openRecordsTable('u1:c1', 'c1', 'task', reads)
  asked[0].answer(ok('task', ['t1']))
  await a
  const again = reloadTable('c1', reads)
  asked[1].answer({ success: false, offline: true, error: 'サーバーにつながらないため、表示できません。' })
  await again
  assert.deepEqual(ids(), ['t1'])
  assert.equal(useRecordsTableState.getState().error?.offline, true)
  const other = chooseKind('c1', 'decision', reads)
  asked[2].answer({ success: false, offline: true, error: 'x' })
  await other
  assert.equal(useRecordsTableState.getState().page, null)
})

const outside = (state: 'read' | 'reading' | 'not-read', readAt = '2026-12-27T05:02:00Z') => ({ outside: { name: '見本CRM', state, readAt } })
/** The table opened on an outside system's list whose changes are being read. */
async function openedReading(ids: string[], total = ids.length) {
  const m = manualReads()
  const done = openRecordsTable('u1:c1', 'c1', 'task', m.reads)
  m.asked[0].answer({ ...ok('task', ids, total), ...outside('reading') })
  await done
  return m
}

test("an outside list being read again: the rows stay until the read is over, then change at once, in the order they stood, a new one last", async () => {
  const { reads, asked } = await openedReading(['a', 'b', 'c'])
  setText('打ちかけ')
  setSort({ key: 'title', dir: 'desc' })
  const early = followOutside('c1', reads)
  asked[1].answer({ ...ok('task', ['new', 'c']), ...outside('reading') })
  await early
  assert.deepEqual(ids(), ['a', 'b', 'c'], 'half of a read is not shown')
  assert.equal(useRecordsTableState.getState().loading, null, 'nothing is disabled meanwhile')
  const over = followOutside('c1', reads)
  asked[2].answer({ ...ok('task', ['new', 'c', 'a']), ...outside('read', '2026-12-27T06:00:00Z') })
  await over
  const s = useRecordsTableState.getState()
  assert.deepEqual(s.page?.held, { order: ['c', 'b', 'a', 'new'], added: 1 })
  assert.deepEqual(inPlace(s.page?.rows ?? [], s.page?.held?.order ?? []).map(r => r.id), ['c', 'a', 'new'])
  assert.deepEqual([s.text, s.sort, s.page?.outside?.readAt], ['打ちかけ', { key: 'title', dir: 'desc' }, '2026-12-27T06:00:00Z'])
  setSort({ key: 'title', dir: 'asc' })
  assert.equal(useRecordsTableState.getState().page?.held, undefined, "the member's own sorting is not held back")
  await followOutside('c1', reads)
  assert.equal(asked.length, 3, 'once read, it is not asked again')
})

test('the pages the member had read are all read again, and what they ask for meanwhile wins', async () => {
  const { reads, asked } = await openedReading(['a', 'b'], 4)
  const more = readMore('c1', reads)
  await followOutside('c1', reads)
  assert.equal(asked.length, 2, 'not while the member waits for something')
  asked[1].answer({ ...ok('task', ['c', 'd'], 4), ...outside('read') })
  await more
  assert.equal(useRecordsTableState.getState().page?.outside?.state, 'reading', 'the first page is still of before the read')
  const dropped = followOutside('c1', reads)
  const again = reloadTable('c1', reads)
  asked[2].answer({ ...ok('task', ['x'], 1), ...outside('read') })
  await dropped
  assert.deepEqual(ids(), ['a', 'b', 'c', 'd'])
  asked[3].answer({ ...ok('task', ['a', 'b'], 4), ...outside('reading') })
  await again
  const next = readMore('c1', reads)
  asked[4].answer({ ...ok('task', ['c', 'd'], 4), ...outside('reading') })
  await next
  const over = followOutside('c1', reads)
  asked[5].answer({ ...ok('task', ['b', 'a'], 4), ...outside('read') })
  await new Promise(r => setImmediate(r))
  assert.deepEqual(asked[6].query.offset, 2)
  asked[6].answer({ ...ok('task', ['c', 'd'], 4), ...outside('read') })
  await over
  assert.deepEqual([ids(), useRecordsTableState.getState().page?.consumed], [['b', 'a', 'c', 'd'], 4])
})

test('a slow reading behind the table is not started a second time', async () => {
  const { reads, asked } = await openedReading(['a'])
  const slow = followOutside('c1', reads)
  await followOutside('c1', reads)
  assert.equal(asked.length, 2)
  asked[1].answer({ ...ok('task', ['a']), ...outside('reading') })
  await slow
  const next = followOutside('c1', reads)
  assert.equal(asked.length, 3, 'the next one goes once it is over')
  asked[2].answer({ ...ok('task', ['a']), ...outside('read') })
  await next
})

test('dropped for a reload that failed, the reading behind the table goes on', async () => {
  const { reads, asked } = await openedReading(['a'])
  const dropped = followOutside('c1', reads)
  const failed = reloadTable('c1', reads)
  asked[2].answer({ success: false, offline: true, error: 'x' })
  await failed
  asked[1].answer({ ...ok('task', ['a']), ...outside('read') })
  await dropped
  const next = followOutside('c1', reads)
  assert.equal(asked.length, 4)
  asked[3].answer({ ...ok('task', ['a', 'b']), ...outside('read') })
  await next
  assert.deepEqual(ids(), ['a', 'b'])
})

test('the kind gone, or records turned off, meanwhile: no longer said to be read, and not asked again', async () => {
  const gone = await openedReading(['a'])
  const p = followOutside('c1', gone.reads)
  gone.asked[1].answer(ok('decision', ['x']))
  await p
  const { page } = useRecordsTableState.getState()
  assert.deepEqual([ids(), page?.kind, page?.stopped, page?.outside], [['a'], 'task', 'kindGone', undefined])

  resetRecordsTable()
  const off = await openedReading(['a'])
  const q = followOutside('c1', off.reads)
  const none = { ...ok('task', []), available: false }
  off.asked[1].answer(none)
  await new Promise(r => setImmediate(r))
  off.asked[2].answer(none)
  await q
  assert.deepEqual([useRecordsTableState.getState().page?.available, ids(), useRecordsTableState.getState().page?.outside], [false, [], undefined])
})

for (const [how, second] of [['a record comes twice', ok('task', ['b', 'c'], 4)], ['another total', ok('task', ['c', 'd'], 5)]] as const) {
  test(`the list moves while its pages are read again (${how}): nothing half-read is shown, it is read again later`, async () => {
    const { reads, asked } = await openedReading(['a', 'b'], 4)
    const more = readMore('c1', reads)
    asked[1].answer({ ...ok('task', ['c', 'd'], 4), ...outside('reading') })
    await more
    const p = followOutside('c1', reads)
    asked[2].answer({ ...ok('task', ['a', 'b'], 4), ...outside('read') })
    await new Promise(r => setImmediate(r))
    asked[3].answer({ ...second, ...outside('read') })
    await p
    const { page } = useRecordsTableState.getState()
    assert.deepEqual([ids(), page?.outside?.state, page?.followed], [['a', 'b', 'c', 'd'], 'reading', 1])
  })
}

test('a failure while waiting keeps the rows, and asking gets rarer', async () => {
  const { reads, asked } = await openedReading(['a'])
  const p = followOutside('c1', reads)
  asked[1].answer({ success: false, offline: true, error: 'x' })
  await p
  const s = useRecordsTableState.getState()
  assert.deepEqual([ids(), s.error, s.page?.followed], [['a'], null, 1])
  assert.ok(followWaitMs(1) > followWaitMs(0) && followWaitMs(50) === 30_000)
})
