// main's read of the member's 所属 (tasks.md "Each member's affiliation"; `companySetup:myAffiliation`): only a whole,
// well-formed answer is `known`; anything else is `unreadable` — never "belongs nowhere" and never 全社, which an
// unknown affiliation must not become (design memo 2026-12-11 §3).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMyAffiliationReader, myAffiliationOf, readMyAffiliation } from '../electron/services/my-affiliation'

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

// Review of #1185–#1194: the company id went into the URL unchecked and a redirect was followed; a refusal (no longer a
// member) was taken for a failure to reach the server, so the kept 所属 went on answering; nothing forgot it at a sign-out.
const signedIn = (userId: string | null = 'u1') => ({ userId: () => userId, cookies: () => ['s=1'] })
const answering = (...replies: Array<number | 'offline'>) => {
  const asked: Array<{ url: string; init: RequestInit | undefined }> = []
  const fetch = (async (url: string, init?: RequestInit) => {
    asked.push({ url, init })
    const reply = replies.length > 1 ? replies.shift()! : replies[0]
    if (reply === 'offline') throw new Error('offline')
    return new Response(JSON.stringify({ success: true, data: good }), { status: reply })
  }) as unknown as typeof globalThis.fetch
  return { fetch, asked }
}

test('a company id that is not one is never put into the URL, and a redirect is refused', async () => {
  const { fetch, asked } = answering(200)
  for (const bad of ['', '../admin', 'a/b', 'x?y', 3]) {
    assert.deepEqual(await readMyAffiliation({ session: signedIn(), serverUrl: () => 'https://s', fetch }, bad), { answer: { state: 'unreadable' }, refused: true })
  }
  assert.equal(asked.length, 0)
  assert.equal((await readMyAffiliation({ session: signedIn(), serverUrl: () => 'https://s', fetch }, 'co_1')).answer.state, 'known')
  assert.equal(asked[0].init?.redirect, 'error')
})

test('the server unreachable: the 所属 read a moment ago still answers; refused (401/403/404): it is dropped', async () => {
  for (const status of [401, 403, 404]) {
    const { fetch } = answering(200, 'offline', status, 'offline')
    const reader = createMyAffiliationReader({ session: signedIn(), serverUrl: () => 'https://s', fetch })
    assert.equal((await reader.read('co')).state, 'known')
    assert.equal((await reader.read('co')).state, 'known', 'offline: the kept one')
    assert.equal((await reader.read('co')).state, 'unreadable', `${status}: no longer theirs`)
    assert.equal((await reader.read('co')).state, 'unreadable', `${status}: and not kept for the next failure`)
  }
  const { fetch } = answering(500)
  assert.equal((await createMyAffiliationReader({ session: signedIn(), serverUrl: () => 'https://s', fetch }).read('co')).state, 'unreadable')
})

test('a sign-out (or another account) forgets what was kept, also for a read still on its way', async () => {
  const { fetch } = answering(200, 'offline')
  const reader = createMyAffiliationReader({ session: signedIn(), serverUrl: () => 'https://s', fetch })
  assert.equal((await reader.read('co')).state, 'known')
  reader.forget()
  assert.equal((await reader.read('co')).state, 'unreadable')

  let release!: () => void
  const slow = (async () => { await new Promise<void>(r => { release = r }); return new Response(JSON.stringify({ success: true, data: good }), { status: 200 }) }) as unknown as typeof globalThis.fetch
  let offline = false
  const mixed = (async (url: string, init?: RequestInit) => (offline ? Promise.reject(new Error('offline')) : slow(url, init))) as unknown as typeof globalThis.fetch
  const reader2 = createMyAffiliationReader({ session: signedIn(), serverUrl: () => 'https://s', fetch: mixed })
  const pending = reader2.read('co')
  await new Promise(r => setTimeout(r, 0))
  reader2.forget()
  release()
  await pending
  offline = true
  assert.equal((await reader2.read('co')).state, 'unreadable', 'the answer to a read begun before the sign-out is not kept')
})

// Codex review of this fix: two reads at once — a newer 403 dropped what was kept, then the older 200 arrived and put the
// 所属 back, which the next failure answered. Only the answer of the read begun last is kept.
test('reads at the same time: only the one begun last decides what is kept', async () => {
  const replies: Array<(status: number) => void> = []
  let offline = false
  const fetch = (async () => {
    if (offline) throw new Error('offline')
    const status = await new Promise<number>(r => { replies.push(r) })
    return new Response(JSON.stringify({ success: true, data: good }), { status })
  }) as unknown as typeof globalThis.fetch
  const reader = createMyAffiliationReader({ session: signedIn(), serverUrl: () => 'https://s', fetch })
  const first = reader.read('co')
  await new Promise(r => setTimeout(r, 0))
  replies[0](200)
  assert.equal((await first).state, 'known')
  const older = reader.read('co')
  const newer = reader.read('co')
  await new Promise(r => setTimeout(r, 0))
  replies[2](403)
  assert.equal((await newer).state, 'unreadable')
  replies[1](200)
  await older
  offline = true
  assert.equal((await reader.read('co')).state, 'unreadable', 'the older 200 does not bring the 所属 back')
})

// Security review 2026-12-13 item 15: an answer to a read begun as A that arrives after B signed in was still handed to
// whoever asked (only what was kept was guarded); and a new consultation took its department texts from the 所属 kept
// from an earlier read, whose permissions nobody could confirm now.
test('a read begun before another sign-in answers "unreadable", never the earlier account\'s 所属', async () => {
  let user = 'A'; let generation = 1; let cookies = ['s=A']
  const session = { userId: () => user, cookies: () => cookies, generation: () => generation }
  let release!: () => void
  const fetch = (async () => { await new Promise<void>(r => { release = r }); return new Response(JSON.stringify({ success: true, data: good }), { status: 200 }) }) as unknown as typeof globalThis.fetch
  const reader = createMyAffiliationReader({ session, serverUrl: () => 'https://s', fetch })
  const pending = reader.read('co')
  await new Promise(r => setTimeout(r, 0))
  user = 'B'; generation = 2; cookies = ['s=B']
  release()
  assert.deepEqual(await pending, { state: 'unreadable' })
})

test('the chat\'s read takes only an answer read now: the 所属 kept from before is for the screen alone', async () => {
  const { fetch } = answering(200, 'offline')
  const reader = createMyAffiliationReader({ session: signedIn(), serverUrl: () => 'https://s', fetch })
  assert.equal((await reader.read('co')).state, 'known')
  assert.equal((await reader.read('co', { kept: false })).state, 'unreadable', 'offline: nothing confirmed now')
  assert.equal((await reader.read('co')).state, 'known', 'the screen still shows the one kept')
})
