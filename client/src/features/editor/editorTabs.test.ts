import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileTabsOf, looksOfOpenTabs, parseRecordLooks, recordIdOfTab, recordTabKey, viewOfTab, viewTabKey } from './editorTabs'

const root = '/Users/me/ACB/会社'
const script = `${root}/コンテンツG/台本.md`
const proposal = `${root}/sales/提案.md`

test('a record tab is never taken for a file: only file tabs load text, and no file path reads as a record', () => {
  const tabs = [script, recordTabKey('task-abc123'), proposal]
  assert.deepEqual(fileTabsOf(tabs), [script, proposal])
  assert.equal(recordIdOfTab(recordTabKey('task-abc123')), 'task-abc123')
  assert.equal(recordIdOfTab(script), null)
  assert.equal(recordIdOfTab('C:\\ACB\\会社\\a.md'), null)
})

test('a screen tab (「記録の一覧」) is neither a file nor a record: never loaded as text', () => {
  const table = viewTabKey('records-table')
  const tabs = [script, table, recordTabKey('task-abc123')]
  assert.deepEqual(fileTabsOf(tabs), [script])
  assert.equal(viewOfTab(table), 'records-table')
  assert.equal(recordIdOfTab(table), null)
  assert.equal(viewOfTab(script), null)
  assert.equal(viewOfTab(recordTabKey('task-abc123')), null)
})

test('saved record titles: only the open record tabs keep theirs; a malformed entry is dropped', () => {
  const looks = { 'task-a00001': { title: 'A', type: 'task' }, 'task-b00002': { title: 'B', type: 'task' } }
  assert.deepEqual(looksOfOpenTabs([recordTabKey('task-a00001'), script], looks), { 'task-a00001': looks['task-a00001'] })
  assert.deepEqual(parseRecordLooks({ ok: { title: 'x', type: 'deal', typeLabel: '案件', implements: ['bundle', 3] }, bad: { title: 1 }, nul: null }), {
    ok: { title: 'x', type: 'deal', typeLabel: '案件', implements: ['bundle'] },
  })
  assert.deepEqual(parseRecordLooks('nonsense'), {})
})
