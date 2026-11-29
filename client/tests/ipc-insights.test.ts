// 気づき through the real main.ts (notifications.md "気づき in the app"): the company the title bar watches is read
// with the session in main, the renderer gets the answer and never the session, a bad press reaches no server, and a
// sign-out drops what was read.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { SERVER_URL, loadMain, type MainHarness } from './ipc-harness/main-harness.ts'
import { BrowserWindow } from './ipc-harness/fake-electron.ts'
import type { InsightsState } from '../shared/insights.ts'

const CO = 'co-insights'
const KEY = 'asked_not_accepted:task-abc123:v4'
let h: MainHarness

const item = {
  key: KEY, kind: 'asked_not_accepted', recordId: 'task-abc123', recordType: 'task', since: '2026-11-24T10:00', head: true,
  evidence: { assignee: 'u2', askedAt: '2026-11-24T10:00', businessDays: 3 },
  words: { line: '中村さんに頼んだ『研修資料の確認』が、まだ引き受けられていません', evidence: '11/24 に頼みました。' },
}
const answer = (items: unknown[]) => ({ success: true, data: { available: true, checkedAt: '2026-11-30T10:00', coverage: [], items, pending: 0, review: { due: false, fresh: [], desktop: false }, mutedKinds: [] } })
let items: unknown[] = [item]
const wait = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)) }

before(async () => {
  h = await loadMain()
  await h.startApp()
  h.server.on('POST', '/api/auth/sign-in/email', { json: { user: { id: 'u1' } }, headers: { 'Set-Cookie': 'better-auth.session_token=tok.sig; Path=/' } })
  h.server.on('POST', '/api/auth/sign-out', { json: { success: true } })
  h.server.on('GET', `/api/companies/${CO}/records/my-turn`, { json: { success: true, data: { total: 0, records: [] } } })
  h.server.on('GET', `/api/companies/${CO}/me/notifications`, { json: { success: true, data: { available: true, unread: 0, items: [] } } })
  h.server.on('GET', `/api/companies/${CO}/me/insights`, () => ({ json: answer(items) }))
  h.server.on('POST', /\/me\/insights\/.+\/dismiss$/, { json: { success: true, data: { key: KEY, state: 'dismissed', snoozeUntil: null } } })
  await h.invoke('auth:signIn', 'me@example.com', 'right', SERVER_URL)
})
after(() => h.shutdown())

test('the company the title bar watches is read with the session in main; the renderer gets the answer and is told, never the session', async () => {
  h.renderer().clearSent()
  await h.invoke('notifications:watch', CO)
  await wait()
  const reads = h.server.to(`/api/companies/${CO}/me/insights`)
  assert.equal(reads.length, 1)
  assert.match(reads[0].headers.get('cookie') ?? '', /better-auth\.session_token=tok\.sig/)
  const state = await h.invoke<InsightsState>('insights:state', CO)
  assert.deepEqual(state.items.map(i => i.key), [KEY])
  assert.ok(!JSON.stringify(state).includes('tok.sig'))
  assert.deepEqual(h.renderer().sentOn('insights:changed'), [[{ companyId: CO }]])
  assert.equal((await h.invoke<InsightsState>('insights:state', 'another')).available, false)

  // The window's focus right after a read reads nothing more.
  BrowserWindow.all[0].emit('focus')
  await wait()
  assert.equal(h.server.to(`/api/companies/${CO}/me/insights`).length, 1)
})

test('a press: a bad one reaches no server; 要らない is sent with the session and the card goes at once', async () => {
  const before = h.server.requests.length
  for (const args of [[CO, 'nope', { mark: 'dismiss' }], [CO, KEY, { mark: 'approve' }], [CO, KEY, { mark: 'acted', action: 'send' }], ['../x', KEY, { mark: 'dismiss' }]]) {
    const r = await h.invoke<{ success: boolean }>('insights:mark', ...args)
    assert.equal(r.success, false)
  }
  assert.equal(h.server.requests.length, before)

  items = []
  const r = await h.invoke<{ success: true; state: InsightsState }>('insights:mark', CO, KEY, { mark: 'dismiss', reason: 'done_already' })
  assert.equal(r.success, true)
  assert.deepEqual(r.state.items, [])
  const sent = h.server.to(`/api/companies/${CO}/me/insights/${encodeURIComponent(KEY)}/dismiss`)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].body, JSON.stringify({ reason: 'done_already' }))
  assert.match(sent[0].headers.get('cookie') ?? '', /tok\.sig/)
})

test('a sign-out drops what was read', async () => {
  items = [item]
  await h.invoke('insights:refresh', CO)
  await h.invoke('auth:signOut')
  assert.equal((await h.invoke<InsightsState>('insights:state', CO)).available, false)
  assert.equal((await h.invoke<InsightsState>('insights:refresh', CO)).available, false)
})
