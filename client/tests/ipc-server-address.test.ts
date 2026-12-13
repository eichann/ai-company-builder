// This computer's server address through the real main.ts (audit 2026-12-05 High #3): a
// renderer call alone never changes it (main's own message box names the address and decides),
// http elsewhere than this computer is refused before anything is asked or fetched, the renderer's
// check never makes main reach a private host, and a confirmed change signs out of the old server
// — its session cookie gone, the page shown afresh — before the new address is saved.
// The rules themselves: server-address.test.ts.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { commitRepo, git, loadMain, SERVER_URL, type MainHarness } from './ipc-harness/main-harness.ts'
import { OTHER_SERVER_MESSAGE } from '../electron/sync/remote.ts'
import { SERVER_ADDRESS_NOT_HTTPS, SERVER_ADDRESS_PRIVATE } from '../electron/services/server-address.ts'
import { SERVER_CHANGE_CANCELLED } from '../electron/features/settings/server-address-ipc.ts'

let h: MainHarness
// Another ACB server, on this computer (https, so no name lookup is needed in the test).
const OTHER = 'https://127.0.0.1:8443'

before(async () => {
  h = await loadMain()
  await h.startApp()
  h.server.otherOrigins.add(OTHER)
  h.server.on('GET', '/api/config', { json: { success: true, data: { name: 'AI Company Builder', version: '1.2.3' } } })
})
after(() => h.shutdown())

const boxMessages = () => h.fake.messageBoxes.map(args => (args.at(-1) as { message: string }).message)

test('validateServerUrl never makes main fetch a private host, a non-https address or one with credentials', async () => {
  const before = h.server.requests.length
  for (const raw of ['https://10.0.0.5', 'https://169.254.169.254', 'https://192.168.1.1:3001', 'https://[fd00::1]']) {
    assert.deepEqual(await h.invoke('config:validateServerUrl', raw), { valid: false, error: SERVER_ADDRESS_PRIVATE }, raw)
  }
  assert.deepEqual(await h.invoke('config:validateServerUrl', 'http://acb.example.org'), { valid: false, error: SERVER_ADDRESS_NOT_HTTPS })
  assert.equal((await h.invoke<{ valid: boolean }>('config:validateServerUrl', 'https://me:pw@acb.example.org')).valid, false)
  assert.equal(h.server.requests.length, before)
  assert.deepEqual(await h.invoke('config:validateServerUrl', `${OTHER}/`), { valid: true, serverName: 'AI Company Builder', version: '1.2.3' })
})

test('a renderer call alone never changes the server: main asks, naming the address, and キャンセル changes nothing', async () => {
  h.fake.messageBoxes.length = 0
  h.fake.messageBoxResponses.push(0)
  assert.deepEqual(await h.invoke('config:setServerUrl', OTHER), { success: false, error: SERVER_CHANGE_CANCELLED })
  assert.deepEqual(boxMessages(), [`接続先のサーバーを ${OTHER} に変えます。今のログインは終わります。`])
  assert.equal(await h.invoke('config:getServerUrl'), SERVER_URL)
  // Nothing answered: still no change (the box's default is キャンセル).
  assert.deepEqual(await h.invoke('config:setServerUrl', OTHER), { success: false, error: SERVER_CHANGE_CANCELLED })
  assert.equal(await h.invoke('config:getServerUrl'), SERVER_URL)
})

test('a non-https address is refused before the member is asked', async () => {
  h.fake.messageBoxes.length = 0
  assert.deepEqual(await h.invoke('config:setServerUrl', 'http://acb.example.org'), { success: false, error: SERVER_ADDRESS_NOT_HTTPS })
  assert.deepEqual(h.fake.messageBoxes, [])
  assert.equal(await h.invoke('config:getServerUrl'), SERVER_URL)
})

test('a company folder of another server is not synced: nothing is fetched or pushed, nothing received', async () => {
  const folder = h.companyDir('old-server-company')
  commitRepo(h.base, folder, { 'a.md': 'a' })
  git(h.base, folder, ['remote', 'add', 'origin', 'https://old.example.com/api/git-http/co-old.git'])
  await h.allowRoot(folder)
  const head = git(h.base, folder, ['rev-parse', 'HEAD'])
  assert.deepEqual(await h.invoke('git:sync', folder, 'co-old', 'msg'), { success: false, errorType: 'other_server', error: OTHER_SERVER_MESSAGE })
  // Not even tried (a try would have gone offline: old.example.com is not reachable here).
  assert.deepEqual(await h.invoke('git:autoSync', folder, 'co-old', 'receive', { unsavedEdits: false, needsMember: false, offline: false }),
    { status: 'received', result: { success: false, received: 0, heldBack: 0 } })
  assert.equal(git(h.base, folder, ['rev-parse', 'HEAD']), head)
})

test('a clone of the same company on the server the app used before is neither opened nor set up again here', async () => {
  await h.signInAs('u-open', ['co-moved'])
  h.server.on('GET', '/api/companies/co-moved', { json: { success: true, data: { id: 'co-moved', folderKind: 'git' } } })
  h.server.on('GET', '/api/git/repos/co-moved', { json: { success: true, data: { companyId: 'co-moved', httpsUrl: `${SERVER_URL}/api/git-http/co-moved.git` } } })
  const folder = h.companyDir('old-server-same-company')
  commitRepo(h.base, folder, { 'a.md': 'a' })
  // The same company path (/api/git-http/co-moved.git), on the server the app was pointed at before.
  git(h.base, folder, ['remote', 'add', 'origin', 'https://old.example.com/api/git-http/co-moved.git'])
  assert.deepEqual(await h.invoke('fs:openCompanyFolder', 'co-moved', folder), { success: false, error: OTHER_SERVER_MESSAGE })
  await h.allowRoot(path.dirname(folder))
  const inspected = await h.invoke<{ decision?: { action: string; message: string } }>('git:inspectCompanyFolder', folder, 'co-moved')
  assert.deepEqual([inspected.decision?.action, inspected.decision?.message], ['refuse', OTHER_SERVER_MESSAGE])
  const setup = await h.invoke<{ success: boolean; error?: string }>('git:setupCompanyRemote', folder, 'co-moved')
  assert.deepEqual([setup.success, setup.error], [false, OTHER_SERVER_MESSAGE])
  assert.equal(git(h.base, folder, ['remote', 'get-url', 'origin']).trim(), 'https://old.example.com/api/git-http/co-moved.git', 'never re-pointed')
})

test('a confirmed change signs out of the old server, forgets its session and shows the page afresh, then saves the new one', async () => {
  const user = { id: 'u1', email: 'me@example.com', name: 'Me' }
  h.server.on('POST', '/api/auth/sign-in/email', { json: { user }, headers: { 'Set-Cookie': 'better-auth.session_token=tok.sig; Path=/; HttpOnly' } })
  h.server.on('GET', '/api/me', req => (req.headers.get('Cookie')?.includes('tok.sig') ? { json: { success: true, data: user } } : { status: 401, json: {} }))
  h.server.on('POST', '/api/auth/sign-out', { json: { success: true } })
  assert.deepEqual(await h.invoke('auth:signIn', 'me@example.com', 'pw', SERVER_URL), { success: true })
  assert.deepEqual(await h.invoke('auth:getSession'), { success: true, user })
  const reloads = h.renderer().reloads

  h.fake.messageBoxResponses.push(1)
  assert.deepEqual(await h.invoke('config:setServerUrl', OTHER), { success: true })
  const signOut = h.server.to('/api/auth/sign-out').at(-1)!
  assert.equal(signOut.origin, SERVER_URL, 'the old server is told')
  assert.match(signOut.headers.get('Cookie') ?? '', /tok\.sig/)
  assert.equal(await h.invoke('config:getServerUrl'), OTHER)
  // The old session is gone: nothing carries its cookie to the new server.
  const meBefore = h.server.to('/api/me').length
  assert.deepEqual(await h.invoke('auth:getSession'), { success: false, user: null })
  assert.equal(h.server.to('/api/me').length, meBefore, 'no cookie, no request')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.renderer().reloads, reloads + 1)
})
