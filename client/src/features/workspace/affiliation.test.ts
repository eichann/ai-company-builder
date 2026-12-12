import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homeFolderOf, readAffiliation, workDepartmentClue } from './affiliation'
import type { MyAffiliationAnswer } from '../../../../shared/types/task-settings'

const known: MyAffiliationAnswer = {
  state: 'known', departmentIds: ['d'], departments: [{ id: 'd', name: '開発部', folder: '開発部' }],
  home: { id: 'd', name: '開発部', folder: '開発部' }, bundleKind: null,
}

// The department tab is gone (design memo 2026-12-11 §3): 所属 decides, and a 所属 not read is never 全社.
test('所属 comes from the server; an older server is asked the older way; neither readable is unreadable, never none', async () => {
  const older = { success: true, departmentIds: ['s'] }
  const fromServer = await readAffiliation('co', { myAffiliation: async () => known, myDepartments: async () => { throw new Error('not asked') } })
  assert.deepEqual(fromServer.affiliation, { state: 'known', departmentIds: ['d'] })
  assert.equal(fromServer.answer?.home?.folder, '開発部')
  const olderServer = await readAffiliation('co', { myAffiliation: async () => ({ state: 'unreadable' }), myDepartments: async () => older })
  assert.deepEqual(olderServer, { affiliation: { state: 'known', departmentIds: ['s'] }, answer: null })
  // An older main that answers nothing at all is asked the older way too (it once left 所属 loading for good).
  const olderMain = await readAffiliation('co', { myAffiliation: async () => undefined, myDepartments: async () => older })
  assert.deepEqual(olderMain.affiliation, { state: 'known', departmentIds: ['s'] })
  for (const myDepartments of [async () => ({ success: false }), async () => { throw new Error('offline') }, async () => ({ success: true }), async () => undefined]) {
    // A port that throws at once (a preload without the call) counts as not readable too.
    const none = await readAffiliation('co', { myAffiliation: () => { throw new Error('no such call') }, myDepartments })
    assert.deepEqual(none.affiliation, { state: 'unreadable' })
  }
})

test('the home folder is the first department of 所属 in the company order; loading, unreadable or none have none', () => {
  const departments = [{ id: 's', name: '営業部', folder: '営業部' }, { id: 'd', name: '開発部', folder: '開発部' }]
  assert.equal(homeFolderOf({ affiliation: { state: 'known', departmentIds: ['d', 's'] }, answer: null }, departments), '営業部')
  for (const affiliation of [{ state: 'loading' as const }, { state: 'unreadable' as const }, { state: 'known' as const, departmentIds: [] }]) {
    assert.equal(homeFolderOf({ affiliation, answer: null }, departments), null)
  }
})

test('the work clue is the department holding the open file; a record, a root file or another folder gives none', () => {
  const departments = [{ id: 's', name: '営業部', folder: '営業部' }, { id: 'x', name: 'Sales', folder: 'Sales' }]
  const root = '/Users/me/会社'
  assert.equal(workDepartmentClue(`${root}/営業部/見積/A社.md`, root, departments)?.folder, '営業部')
  assert.equal(workDepartmentClue(`${root}/sales/a.md`, `${root}/`, departments)?.folder, 'Sales')
  assert.equal(workDepartmentClue(`${root}/メモ.md`, root, departments), undefined)
  assert.equal(workDepartmentClue(`${root}/総務/a.md`, root, departments), undefined)
  assert.equal(workDepartmentClue('acb-record:task-0123456789', root, departments), undefined)
  assert.equal(workDepartmentClue(`${root}2/営業部/a.md`, root, departments), undefined)
  assert.equal(workDepartmentClue(null, root, departments), undefined)
})
