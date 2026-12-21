import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readAffiliation, workDepartmentClue } from './affiliation'
import type { MyAffiliationAnswer } from '../../../../shared/types/task-settings'

const known: MyAffiliationAnswer = {
  state: 'known', departmentIds: ['d'], departments: [{ id: 'd', name: '開発部', folder: '開発部' }],
  home: { id: 'd', name: '開発部', folder: '開発部' }, bundleKind: null,
}

// The department tab is gone (design memo 2026-12-11 §3): 所属 decides, and a 所属 not read is never 全社.
test('所属 comes from the server; an answer that cannot be read is unreadable, never none', async () => {
  const fromServer = await readAffiliation('co', { myAffiliation: async () => known })
  assert.deepEqual(fromServer.affiliation, { state: 'known', departmentIds: ['d'] })
  assert.equal(fromServer.answer?.home?.folder, '開発部')
  for (const myAffiliation of [async () => ({ state: 'unreadable' as const }), async () => undefined, async () => { throw new Error('offline') }, () => { throw new Error('no such call') }]) {
    const none = await readAffiliation('co', { myAffiliation })
    assert.deepEqual(none, { affiliation: { state: 'unreadable' }, answer: null })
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
const NO_KIND = () => null
type Read = Parameters<typeof affiliationPlaces>[0]['read']
// What the server answers for these ids: its departments in the company's order, the first one the home.
const read = (affiliation: Read['affiliation']): Read => {
  if (affiliation.state !== 'known') return { affiliation, answer: null }
  const departments = DEPTS.filter(d => affiliation.departmentIds.includes(d.id)).map(({ id, name, folder }) => ({ id, name, folder }))
  return { affiliation, answer: { departmentIds: [...affiliation.departmentIds], departments, home: departments[0] ?? null, bundleKind: null } }
}

test('where work goes: the home department; belonging nowhere or unreadable asks; loading waits; this PC only what is here', () => {
  const mine = affiliationPlaces({ read: read({ state: 'known', departmentIds: ['g', 's'] }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: NO_KIND })
  assert.equal(mine.homeFolder, '営業部')
  assert.deepEqual(mine.mine.map(d => d.folder), ['営業部', '総務'])
  assert.deepEqual(mine.request, { state: 'known', choices: DEPTS, home: DEPTS[0] })
  assert.deepEqual(mine.onThisPc, { state: 'known', choices: [DEPTS[0], DEPTS[2]], home: DEPTS[0] })
  for (const affiliation of [{ state: 'known', departmentIds: [] }, { state: 'unreadable' }] as const) {
    const none = affiliationPlaces({ read: read(affiliation), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: NO_KIND })
    assert.deepEqual(none.request, { state: 'known', choices: DEPTS }, 'asked, never 全社')
    assert.deepEqual(none.onThisPc, { state: 'known', choices: [DEPTS[0], DEPTS[2]] })
  }
  assert.deepEqual(affiliationPlaces({ read: read({ state: 'loading' }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: NO_KIND }).request, { state: 'loading' })
  // One department of mine on this PC is the home there even when the home itself is not downloaded.
  const devHome = affiliationPlaces({ read: read({ state: 'known', departmentIds: ['d', 'g'] }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: NO_KIND })
  assert.deepEqual(devHome.onThisPc, { state: 'known', choices: [DEPTS[2]], home: DEPTS[2] })
})

// Codex review P2: in a company with no department at all, a request without a 案件 was always refused (nothing to pick,
// 全社 not offered). Known to have no department — not 所属 unreadable — so the company itself is the place.
test('a company known to have no department puts work at the company; departments not read (or failed) wait', () => {
  for (const affiliation of [{ state: 'known', departmentIds: [] }, { state: 'unreadable' }] as const) {
    const p = affiliationPlaces({ read: read(affiliation), departments: [], departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: NO_KIND })
    assert.deepEqual(p.request, { state: 'company' })
    assert.deepEqual(p.onThisPc, { state: 'company' })
  }
  for (const departmentsRead of ['loading', 'failed'] as const) {
    assert.deepEqual(affiliationPlaces({ read: read({ state: 'unreadable' }), departments: [], departmentsRead, isDownloaded: here, unreadBundleKind: NO_KIND }).request, { state: 'loading' })
  }
})

// Review of #1185–#1194: the server's `home` and `bundleKind` were read and then thrown away; the screen worked them out
// again from the department list and the task list, so the 案件's name waited for (and depended on) the task list.
test('the server\'s answer decides the home and its kind; only an unreadable 所属 takes the company\'s own kind', () => {
  const kind = { type: 'deal', name: '案件', source: 'plugin' as const }
  const answer = { departmentIds: ['g', 's'], departments: [{ id: 'g', name: '総務', folder: '総務' }, { id: 's', name: '営業部', folder: '営業部' }], home: { id: 'g', name: '総務', folder: '総務' }, bundleKind: kind }
  let asked = 0
  const companyKind = { type: 'project', name: 'プロジェクト', source: 'core' as const }
  const older = () => { asked++; return companyKind }
  const server = affiliationPlaces({ read: { affiliation: { state: 'known', departmentIds: ['g', 's'] }, answer }, departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: older })
  assert.equal(server.homeFolder, '総務', 'the server\'s home, not the first in the list here')
  assert.deepEqual(server.bundleKind, kind)
  assert.deepEqual(server.mine.map(d => d.folder), ['総務', '営業部'])
  assert.deepEqual(server.request, { state: 'known', choices: DEPTS, home: DEPTS[2] })
  assert.equal(asked, 0, 'the task list is not asked')
  const none = affiliationPlaces({ read: { affiliation: { state: 'known', departmentIds: [] }, answer: { ...answer, departmentIds: [], departments: [], home: null, bundleKind: null } }, departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: older })
  assert.equal(none.bundleKind, null)
  assert.equal(asked, 0)
  const unread = affiliationPlaces({ read: read({ state: 'unreadable' }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: older })
  assert.equal(unread.homeFolder, null)
  assert.deepEqual(unread.mine, [])
  assert.deepEqual(unread.bundleKind, companyKind)
  assert.equal(affiliationPlaces({ read: read({ state: 'loading' }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: older }).bundleKind, null)
})

test('所属が読めないときは部署なし・会社の案件の種類で描き、古い部署ごとの読み方には戻らない', () => {
  const companyKind = { type: 'project', name: 'プロジェクト', source: 'core' as const }
  const unread = affiliationPlaces({ read: read({ state: 'unreadable' }), departments: DEPTS, departmentsRead: 'ready', isDownloaded: here, unreadBundleKind: () => companyKind })
  assert.equal(unread.homeFolder, null)
  assert.deepEqual(unread.mine, [])
  assert.deepEqual(unread.bundleKind, companyKind)
})
