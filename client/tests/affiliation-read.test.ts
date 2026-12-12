// main's read of the member's 所属 (tasks.md "Each member's affiliation"; `companySetup:myAffiliation`): only a whole,
// well-formed answer is `known`; anything else is `unreadable` — never "belongs nowhere" and never 全社, which an
// unknown affiliation must not become (design memo 2026-12-11 §3).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { myAffiliationOf } from '../electron/features/company-setup/ipc'

const good = {
  departmentIds: ['d1'], departments: [{ id: 'd1', name: '総務', folder: '総務' }], home: { id: 'd1', name: '総務', folder: '総務' },
  bundleKind: { type: 'project', name: 'プロジェクト', source: 'core' },
}

test('a whole answer is known; belonging nowhere is a known answer with no home', () => {
  assert.deepEqual(myAffiliationOf(good), { state: 'known', ...good })
  assert.deepEqual(myAffiliationOf({ departmentIds: [], departments: [], home: null, bundleKind: null }),
    { state: 'known', departmentIds: [], departments: [], home: null, bundleKind: null })
})

test('anything malformed or missing is unreadable, never an empty affiliation', () => {
  for (const bad of [
    null, undefined, {}, { ...good, departmentIds: undefined }, { ...good, departments: undefined }, { ...good, home: undefined },
    { ...good, home: 'd1' }, { ...good, departments: [{ id: 'd1' }] }, { ...good, departmentIds: [3] },
  ]) assert.deepEqual(myAffiliationOf(bad), { state: 'unreadable' }, JSON.stringify(bad))
})
