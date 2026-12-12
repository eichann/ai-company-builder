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

// One answer for where the member's work goes (Codex review): the screen only receives it.
import { affiliationPlaces } from './affiliation'

const DEPTS = [
  { id: 's', name: '営業部', folder: '営業部', color: '#1' },
  { id: 'd', name: '開発部', folder: '開発部', color: '#2' },
  { id: 'g', name: '総務', folder: '総務', color: '#3' },
]
const here = (f: string) => f !== '開発部'
const read = (affiliation: unknown) => ({ affiliation, answer: null }) as Parameters<typeof affiliationPlaces>[0]['read']

test('where work goes: the home department; belonging nowhere or unreadable asks; loading waits; this PC only what is here', () => {
  const mine = affiliationPlaces({ read: read({ state: 'known', departmentIds: ['g', 's'] }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here })
  assert.equal(mine.homeFolder, '営業部')
  assert.deepEqual(mine.mine.map(d => d.folder), ['営業部', '総務'])
  assert.deepEqual(mine.request, { state: 'known', choices: DEPTS, home: DEPTS[0] })
  assert.deepEqual(mine.onThisPc, { state: 'known', choices: [DEPTS[0], DEPTS[2]], home: DEPTS[0] })
  for (const affiliation of [{ state: 'known', departmentIds: [] }, { state: 'unreadable' }]) {
    const none = affiliationPlaces({ read: read(affiliation), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here })
    assert.deepEqual(none.request, { state: 'known', choices: DEPTS }, 'asked, never 全社')
    assert.deepEqual(none.onThisPc, { state: 'known', choices: [DEPTS[0], DEPTS[2]] })
  }
  assert.deepEqual(affiliationPlaces({ read: read({ state: 'loading' }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here }).request, { state: 'loading' })
  // One department of mine on this PC is the home there even when the home itself is not downloaded.
  const devHome = affiliationPlaces({ read: read({ state: 'known', departmentIds: ['d', 'g'] }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here })
  assert.deepEqual(devHome.onThisPc, { state: 'known', choices: [DEPTS[2]], home: DEPTS[2] })
})

// Codex review P2: in a company with no department at all, a request without a 案件 was always refused (nothing to pick,
// 全社 not offered). Known to have no department — not 所属 unreadable — so the company itself is the place.
test('a company known to have no department puts work at the company; departments not read (or failed) wait', () => {
  for (const affiliation of [{ state: 'known', departmentIds: [] }, { state: 'unreadable' }]) {
    const p = affiliationPlaces({ read: read(affiliation), departments: [], departmentsRead: 'ready', isDownloaded: here })
    assert.deepEqual(p.request, { state: 'company' })
    assert.deepEqual(p.onThisPc, { state: 'company' })
  }
  for (const departmentsRead of ['loading', 'failed'] as const) {
    assert.deepEqual(affiliationPlaces({ read: read({ state: 'unreadable' }), departments: [], departmentsRead, isDownloaded: here }).request, { state: 'loading' })
  }
})
