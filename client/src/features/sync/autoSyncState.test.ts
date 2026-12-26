// What survives an app restart in the stored automatic-sync state (autoSyncState.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('a wait of 「自動で受け取る」 already told is read back after a restart (said once, not at every launch)', async () => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } },
  })
  const { updateAutoSyncState } = await import('./autoSyncState')
  updateAutoSyncState('c1', s => ({ ...s, receiveTold: [{ reason: 'local-changes', folder: '' }] }))
  // A fresh module (empty cache) reads what the last session stored.
  const fresh = await import(`./autoSyncState?restart=${Date.now()}`) as typeof import('./autoSyncState')
  assert.deepEqual(fresh.readAutoSyncState('c1').receiveTold, [{ reason: 'local-changes', folder: '' }])
  // What an older version stored, or a reason this version does not know, is no wait.
  store.set('acb.autoSync.state:c2', JSON.stringify({ openFilesHeld: 'a.xlsx', receiveTold: [{ reason: 'other', folder: '' }, null] }))
  assert.deepEqual(fresh.readAutoSyncState('c2').receiveTold, [])
})
