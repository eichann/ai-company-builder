// IPC characterization: settings, session and server proxies, chat history
// wiring, skills and private-folder arguments — handlers whose logic lives in
// electron/main.ts itself (tests/ipc-harness loads the real registrations).
//
// Elsewhere: the history store (chat-history-store.test.ts), the skills cache
// (skills-refresh.test.ts), the private-folders API client
// (private-folder-ui.test.ts), the fetch identity headers
// (client-identity.test.ts). Here: config.json persistence and validation,
// the session cookie the proxies carry, history broadcasts to the window, the
// skills scan, argument checks before anything reaches the server.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { commitRepo, git, loadMain, writeFiles, SERVER_URL, type MainHarness } from './ipc-harness/main-harness.ts'
import { app } from './ipc-harness/fake-electron.ts'
import type { ChatSession } from '../shared/chat-history'
import { screenPath } from '../shared/pc-path.ts'
import { AUTH_SERVER_CHANGED } from '../electron/features/auth/ipc.ts'
import { SIGN_IN_WORDS } from '../shared/sign-in-words.ts'

let h: MainHarness
const LINK_ESCAPE = 'このファイル（またはフォルダ）は会社フォルダの外を指すリンク（シンボリックリンク）のため、アプリでは開いたり変更したりできません。'

before(async () => {
  h = await loadMain()
  await h.startApp()
})
after(() => h.shutdown())

const FAKE_KEY = 'sk-ant-FAKE-test-key-WXYZ'

// Staging 2026-11-29: each feature's quit hook was its own `app` listener, and Node warned at 11 `before-quit`
// listeners. Main's hooks run behind one listener per event (voice input, started in app.whenReady, keeps its own).
test('quitting: the features\' quit hooks share one app listener per event, far under Node\'s warning', () => {
  assert.ok(app.listenerCount('before-quit') <= 2, `before-quit: ${app.listenerCount('before-quit')} listeners`)
  assert.ok(app.listenerCount('will-quit') <= 1, `will-quit: ${app.listenerCount('will-quit')} listeners`)
})

test('the browser engine begins every download in the app\'s own folder, once the app is ready', () => {
  assert.equal(app.getPath('downloads'), path.join(h.userData, 'browser-received', 'first'))
})

test('settings: defaults, validation, persisted in userData/config.json', async () => {
  const configFile = path.join(h.userData, 'config.json')
  assert.equal(await h.invoke('config:getAuthMode'), 'claude-code')
  assert.equal(await h.invoke('config:getPermissionMode'), 'auto')
  assert.deepEqual(await h.invoke('config:getApiKeyStatus'), { set: false, encryptionAvailable: true })
  assert.equal(await h.invoke('config:hasApiKey'), false)
  assert.equal(await h.invoke('config:getServerUrl'), SERVER_URL)

  await assert.rejects(h.invoke('config:setAuthMode', 'gpt'), /不明なAI接続方式です。/)
  assert.equal(await h.invoke('config:setPermissionMode', 'yolo'), false)
  assert.equal(await h.invoke('config:setAuthMode', 'codex'), true)
  assert.equal(await h.invoke('config:setPermissionMode', 'bypassPermissions'), true)
  assert.deepEqual(await h.invoke('config:setApiKey', FAKE_KEY), { success: true })
  assert.equal(await h.invoke('config:getAuthMode'), 'codex')
  assert.equal(await h.invoke('config:getPermissionMode'), 'bypassPermissions')
  // The renderer gets the last four characters, never the key.
  assert.deepEqual(await h.invoke('config:getApiKeyStatus'), { set: true, last4: 'WXYZ', encryptionAvailable: true })
  assert.equal(await h.invoke('config:hasApiKey'), true)
  const raw = fs.readFileSync(configFile, 'utf-8')
  assert.ok(!raw.includes(FAKE_KEY), 'config.json holds no plain key')
  const saved = JSON.parse(raw)
  assert.equal(typeof saved.anthropicApiKeyEncrypted, 'string')
  delete saved.anthropicApiKeyEncrypted
  assert.deepEqual(saved, { serverUrl: SERVER_URL, authMode: 'codex', permissionMode: 'bypassPermissions' })
  await h.invoke('config:setAuthMode', 'claude-code')
  await h.invoke('config:setPermissionMode', 'auto')
})

test('settings: a PC that never chose 「係の道具」 fills many fields at once; one that chose a field at a time keeps it', async () => {
  const configFile = path.join(h.userData, 'config.json')
  const stored = () => JSON.parse(fs.readFileSync(configFile, 'utf-8')).browserOperatorToolset
  assert.deepEqual([stored(), await h.invoke('config:getBrowserOperatorToolset')], [undefined, 'bulk'])
  assert.equal(await h.invoke('config:setBrowserOperatorToolset', 'current'), true)
  assert.deepEqual([stored(), await h.invoke('config:getBrowserOperatorToolset')], ['current', 'current'])
  fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, 'utf-8')), browserOperatorToolset: undefined }))
})

test('settings: only a known operator tool set of 「ブラウザ操作」 is stored', async () => {
  const configFile = path.join(h.userData, 'config.json')
  for (const bad of ['mcp', 'COMPACT', '', 1, null]) assert.equal(await h.invoke('config:setBrowserOperatorToolset', bad as never), false)
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf-8')).browserOperatorToolset, undefined)
  assert.equal(await h.invoke('config:setBrowserOperatorToolset', 'compact'), true)
  assert.equal(await h.invoke('config:getBrowserOperatorToolset'), 'compact')
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf-8')).browserOperatorToolset, 'compact')
  for (const set of ['playwright', 'openai', 'anthropic'] as const) {
    assert.equal(await h.invoke('config:setBrowserOperatorToolset', set), true)
    assert.equal(await h.invoke('config:getBrowserOperatorToolset'), set)
  }
  assert.equal(await h.invoke('config:setBrowserOperatorToolset', 'current'), true)
})

test('settings: no OS encryption → a new API key is refused, never stored in plain text', async () => {
  const configFile = path.join(h.userData, 'config.json')
  h.fake.encryptionAvailable = false
  try {
    const result = await h.invoke('config:setApiKey', 'sk-ant-FAKE-other-key-0000')
    assert.equal(result.success, false)
    assert.match(result.error ?? '', /安全に保存する仕組み/)
    assert.ok(!fs.readFileSync(configFile, 'utf-8').includes('sk-ant-FAKE-other-key-0000'))
    assert.deepEqual(await h.invoke('config:getApiKeyStatus'), { set: true, last4: 'WXYZ', encryptionAvailable: false })
  } finally {
    h.fake.encryptionAvailable = true
  }
  assert.deepEqual(await h.invoke('config:setApiKey', ''), { success: true })
  assert.deepEqual(await h.invoke('config:getApiKeyStatus'), { set: false, encryptionAvailable: true })
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf-8')).anthropicApiKeyEncrypted, undefined)
})

test('settings: extra environment names for AI processes — empty by default, secrets and patterns refused', async () => {
  const configFile = path.join(h.userData, 'config.json')
  assert.deepEqual(await h.invoke('config:getAgentEnvPassthrough'), [])
  assert.deepEqual(await h.invoke('config:setAgentEnvPassthrough', [' JAVA_HOME ', 'java_home', 'GITHUB_TOKEN', 'AWS_PROFILE', 'MY_*', 'PYTHONPATH']), {
    names: ['JAVA_HOME', 'PYTHONPATH'], invalid: ['MY_*'], denied: ['GITHUB_TOKEN', 'AWS_PROFILE'],
  })
  assert.deepEqual(await h.invoke('config:getAgentEnvPassthrough'), ['JAVA_HOME', 'PYTHONPATH'])
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, 'utf-8')).agentEnvPassthrough, ['JAVA_HOME', 'PYTHONPATH'])
  await h.invoke('config:setAgentEnvPassthrough', [])
  assert.deepEqual(await h.invoke('config:getAgentEnvPassthrough'), [])
})

// config:validateServerUrl / setServerUrl: tests/ipc-server-address.test.ts (and server-address.test.ts).

test('session: sign-in keeps the cookie for every proxied call; sign-out drops it', async () => {
  const user = { id: 'u1', email: 'me@example.com', name: 'Me' }
  h.server.on('POST', '/api/auth/sign-in/email', req => (JSON.parse(req.body!).password === 'right'
    ? { json: { user }, headers: { 'Set-Cookie': 'better-auth.session_token=tok.sig; Path=/; HttpOnly' } }
    : { status: 401, json: { message: 'Invalid email or password' } }))
  h.server.on('GET', '/api/me', req => (req.headers.get('Cookie')?.includes('tok.sig') ? { json: { success: true, data: user } } : { status: 401, json: {} }))
  h.server.on('GET', '/api/companies', { json: { success: true, data: [{ id: 'co-1' }] } })
  h.server.on('GET', '/api/companies/co-1/departments', { status: 403, json: { success: false, error: 'Forbidden' } })
  h.server.on('POST', '/api/auth/sign-out', { json: { success: true } })

  assert.deepEqual(await h.invoke('auth:getSession'), { success: false, user: null }) // no cookie: no request
  assert.equal(h.server.to('/api/me').length, 0)
  assert.deepEqual(await h.invoke('auth:signIn', 'me@example.com', 'wrong', SERVER_URL), { success: false, error: SIGN_IN_WORDS.wrong })
  assert.deepEqual(await h.invoke('auth:signIn', 'me@example.com', 'right', SERVER_URL), { success: true })
  const signIn = h.server.to('/api/auth/sign-in/email').at(-1)!
  assert.equal(signIn.headers.get('Origin'), 'app://')
  assert.ok(signIn.headers.get('X-ACB-Client-Version'), 'server requests carry the client identity')

  assert.deepEqual(await h.invoke('auth:getSession'), { success: true, user })
  assert.deepEqual(await h.invoke('api:getCompanies'), { success: true, data: [{ id: 'co-1' }] })
  assert.deepEqual(await h.invoke('api:getDepartments', 'co-1'), { success: false, error: 'Forbidden' })
  for (const p of ['/api/me', '/api/companies', '/api/companies/co-1/departments']) {
    assert.match(h.server.to(p).at(-1)!.headers.get('Cookie') ?? '', /better-auth\.session_token=tok\.sig/, p)
  }

  h.server.on('POST', '/api/auth/sign-up/email', { status: 502, text: '<html>Bad gateway</html>' })
  const signUp = await h.invoke<{ success: boolean; error: string }>('auth:signUp', 'new@example.com', 'pw')
  assert.equal(signUp.success, false)
  assert.equal(signUp.error, `API returned non-JSON response (status 502) from ${SERVER_URL}. Preview: <html>Bad gateway</html>`)
  assert.deepEqual(JSON.parse(h.server.to('/api/auth/sign-up/email')[0].body!), { email: 'new@example.com', password: 'pw', name: 'new' })

  // A company id is one path segment of the URL, never more.
  await h.invoke('api:getDepartments', '../me?x=1')
  assert.equal(h.server.requests.at(-1)!.path, '/api/companies/..%2Fme%3Fx%3D1/departments')

  assert.deepEqual(await h.invoke('auth:signOut'), { success: true })
  assert.match(h.server.to('/api/auth/sign-out')[0].headers.get('Cookie') ?? '', /tok\.sig/)
  const asked = h.server.to('/api/me').length
  assert.deepEqual(await h.invoke('auth:getSession'), { success: false, user: null })
  assert.equal(h.server.to('/api/me').length, asked)

  // Signing out offline still forgets the session on this computer.
  await h.invoke('auth:signIn', 'me@example.com', 'right', SERVER_URL)
  h.server.offline = true
  assert.deepEqual(await h.invoke('auth:signOut'), { success: false, error: 'fetch failed' })
  h.server.offline = false
  assert.deepEqual(await h.invoke('auth:getSession'), { success: false, user: null })
  assert.equal(h.server.to('/api/me').length, asked)
})

test('a sign-in that does not go through is told in the app\'s own words, never the server\'s', async () => {
  const told = async () => (await h.invoke<{ error?: string }>('auth:signIn', 'me@example.com', 'pw', SERVER_URL)).error
  for (const [answer, words] of [
    [{ status: 400, json: { code: 'INVALID_EMAIL', message: 'Invalid email' } }, SIGN_IN_WORDS.badEmail],
    [{ status: 429, json: { message: 'Too many requests. Please try again later.' } }, SIGN_IN_WORDS.busy],
    [{ status: 502, text: '<html>Bad gateway</html>' }, SIGN_IN_WORDS.serverTrouble],
    [{ status: 500, json: { message: 'Failed to create session' } }, SIGN_IN_WORDS.serverTrouble],
    [{ status: 418, json: { message: 'Something nobody planned for' } }, SIGN_IN_WORDS.other],
  ] as const) {
    h.server.on('POST', '/api/auth/sign-in/email', answer)
    assert.equal(await told(), words)
  }
  h.server.offline = true
  try { assert.equal(await told(), SIGN_IN_WORDS.offline) } finally { h.server.offline = false }
})

test('auth:signIn with the address the screen showed: sent only while it is this computer\'s server, else nothing leaves', async () => {
  // The sign-in screens name the server they showed (ipc-and-main-process.md "The invitation's
  // 「アプリを開く」"): a server saved meanwhile by another step (a typed address whose check finished
  // late) must not receive the password the member typed for the address on screen.
  const user = { id: 'u1', email: 'me@example.com', name: 'Me' }
  h.server.on('POST', '/api/auth/sign-in/email', { json: { user }, headers: { 'Set-Cookie': 'better-auth.session_token=tok.shown; Path=/; HttpOnly' } })
  h.server.on('GET', '/api/me', { json: { success: true, data: user } })
  h.server.on('POST', '/api/auth/sign-out', { json: { success: true } })
  const sent = () => h.server.to('/api/auth/sign-in/email').length
  const before = sent()

  // No address named (a caller that does not say where it shows) is refused too.
  assert.deepEqual(await h.invoke('auth:signIn', 'me@example.com', 'secret-pw'), { success: false, error: AUTH_SERVER_CHANGED })
  for (const shown of [undefined, 'https://invited.example.com', `${SERVER_URL}.evil.test`, `${SERVER_URL}/api`, '', 42, null]) {
    assert.deepEqual(await h.invoke('auth:signIn', 'me@example.com', 'secret-pw', shown), { success: false, error: AUTH_SERVER_CHANGED }, String(shown))
  }
  assert.equal(sent(), before, 'no password left for a server other than the one on screen')
  assert.deepEqual(await h.invoke('auth:getSession'), { success: false, user: null })

  // The address on screen is this computer's server (a trailing slash is the same address): signed in.
  assert.deepEqual(await h.invoke('auth:signIn', 'me@example.com', 'secret-pw', `${SERVER_URL}/`), { success: true })
  assert.equal(sent(), before + 1)
  assert.deepEqual(JSON.parse(h.server.to('/api/auth/sign-in/email').at(-1)!.body!), { email: 'me@example.com', password: 'secret-pw' })
  await h.invoke('auth:signOut')
})

test('auth:signIn / auth:signUp never hand the session token (or anything of the answer) to the renderer', async () => {
  // better-auth's sign-in/sign-up body carries the session token next to the user.
  const FAKE_TOKEN = 'fake-session-token-Q7m2Xv9LpR4t'
  const body = { redirect: false, token: FAKE_TOKEN, user: { id: 'u1', email: 'me@example.com', name: 'Me' } }
  const cookie = { 'Set-Cookie': `better-auth.session_token=${FAKE_TOKEN}.sig; Path=/; HttpOnly` }
  h.server.on('POST', '/api/auth/sign-in/email', { json: body, headers: cookie })
  h.server.on('POST', '/api/auth/sign-up/email', { json: body, headers: cookie })
  h.server.on('POST', '/api/auth/sign-out', { json: { success: true } })

  const answers = [
    await h.invoke('auth:signIn', 'me@example.com', 'right', SERVER_URL),
    await h.invoke('auth:signUp', 'new@example.com', 'pw', 'New'),
  ]
  for (const answer of answers) {
    const wire = JSON.stringify(answer)
    // Neither the token nor any 5-character piece of it is in the answer.
    for (let i = 0; i + 5 <= FAKE_TOKEN.length; i++) assert.ok(!wire.includes(FAKE_TOKEN.slice(i, i + 5)), 'the session token reached the renderer')
    assert.deepEqual(answer, { success: true })
  }
  // Main still holds the session: the next server call carries the cookie.
  await h.invoke('auth:signOut')
  assert.ok((h.server.to('/api/auth/sign-out').at(-1)!.headers.get('Cookie') ?? '').includes(FAKE_TOKEN))
})

test('brokerKeys:save sends one\'s own API key to the server once and never hands it back to the renderer', async () => {
  const OWN = 'fake-own-key-NOT-REAL-7Hq2Lm9Pz'
  const view = { enabled: true, memberKeysAllowed: true, services: [{ service: 'openai', label: 'OpenAI', key: { last4: OWN.slice(-4) } }] }
  h.server.on('PUT', '/api/companies/co-1/me/broker-keys/openai', { json: { success: true, data: view } })
  const saved = await h.invoke('brokerKeys:save', 'co-1', 'openai', ` ${OWN} `)
  assert.deepEqual(saved, { success: true, data: view })
  const sent = h.server.to('/api/companies/co-1/me/broker-keys/openai').at(-1)!
  assert.equal(JSON.parse(sent.body!).secret, OWN)

  // A refusal is told from status codes alone — even a server that quotes the request gets no echo.
  h.server.on('PUT', '/api/companies/co-1/me/broker-keys/gemini', { status: 403, json: { error: `refused ${OWN}`, code: 'OWN_KEY_NOT_ALLOWED', reason: 'company-only' } })
  h.server.on('PUT', '/api/companies/co-1/me/broker-keys/anthropic', { status: 400, json: { error: `bad key ${OWN}` } })
  const refused = [
    await h.invoke<{ success: boolean; error: string }>('brokerKeys:save', 'co-1', 'gemini', OWN),
    await h.invoke<{ success: boolean; error: string }>('brokerKeys:save', 'co-1', 'anthropic', OWN),
  ]
  assert.match(refused[0].error, /会社の鍵だけを使う設定です/)
  h.server.offline = true
  refused.push(await h.invoke('brokerKeys:save', 'co-1', 'openai', OWN))
  h.server.offline = false
  for (const answer of refused) {
    assert.equal(answer.success, false)
    assert.ok(!JSON.stringify(answer).includes(OWN.slice(8)), 'the key reached the renderer')
  }
  assert.ok(!h.logs.join('\n').includes(OWN.slice(8)), 'the key was logged')
  // A service name that is not one never reaches the server.
  const before = h.server.requests.length
  assert.equal((await h.invoke<{ success: boolean }>('brokerKeys:save', 'co-1', '../x', OWN)).success, false)
  assert.equal(h.server.requests.length, before)
})

test('brokerKeys:moveFromEnv takes the key out of the .env only after the server kept it, and never hands it to the renderer', async () => {
  const OWN = 'fake-env-key-NOT-REAL-4Rt8Wq1Xv'
  const company = h.companyDir('move-env-co')
  await h.allowRoot(company)
  const envFile = path.join(company, '.env')
  const original = `# keys\nOPENAI_API_KEY=${OWN}\nOTHER=keep-me\n`
  fs.writeFileSync(envFile, original)
  const view = { enabled: true, memberKeysAllowed: true, services: [{ service: 'openai', label: 'OpenAI', key: { last4: OWN.slice(-4) } }] }
  const route = '/api/companies/co-move/me/broker-keys/openai'
  const answers: unknown[] = []

  // Refused (the service said the key does not work), offline: the .env is untouched.
  h.server.on('PUT', route, { status: 400, json: { error: `refused ${OWN}`, code: 'KEY_REJECTED' } })
  const refused = await h.invoke<{ success: boolean; error: string }>('brokerKeys:moveFromEnv', 'co-move', company, 'OPENAI_API_KEY')
  answers.push(refused)
  assert.equal(refused.success, false)
  assert.match(refused.error, /この鍵は使えませんでした/)
  assert.equal(fs.readFileSync(envFile, 'utf-8'), original)
  h.server.offline = true
  answers.push(await h.invoke('brokerKeys:moveFromEnv', 'co-move', company, 'OPENAI_API_KEY'))
  h.server.offline = false
  assert.equal(fs.readFileSync(envFile, 'utf-8'), original)

  // Kept: the value went to the server once; only that name leaves the .env.
  h.server.on('PUT', route, { json: { success: true, data: view } })
  const moved = await h.invoke('brokerKeys:moveFromEnv', 'co-move', company, 'OPENAI_API_KEY')
  answers.push(moved)
  assert.deepEqual(moved, { success: true, data: view, removed: true })
  assert.equal(JSON.parse(h.server.to(route).at(-1)!.body!).secret, OWN)
  assert.equal(fs.readFileSync(envFile, 'utf-8'), '# keys\nOTHER=keep-me\n')

  // Nothing to move, or a name that is not a built-in service's key: nothing sent.
  const before = h.server.requests.length
  answers.push(await h.invoke('brokerKeys:moveFromEnv', 'co-move', company, 'OPENAI_API_KEY'))
  answers.push(await h.invoke('brokerKeys:moveFromEnv', 'co-move', company, 'OTHER'))
  assert.equal(h.server.requests.length, before)
  for (const answer of answers) assert.ok(!JSON.stringify(answer).includes(OWN.slice(8)), 'the key reached the renderer')
  assert.ok(!h.logs.join('\n').includes(OWN.slice(8)), 'the key was logged')
})

const signInAs = (id: string, companies: string[] = ['co-1']) => h.signInAs(id, companies)

test('chat history: saves answer with a receipt and broadcast to the window; the unload flush is synchronous', async () => {
  await signInAs('u-hist')
  const window = h.renderer()
  window.clearSent()
  const session: ChatSession = {
    id: 'chat-1', companyId: 'co-1', title: '相談', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    messages: [{ id: 'm1', role: 'user', content: '見積もりの相談', timestamp: '2026-01-01T00:00:00Z' }],
  }
  const receipt = await h.invoke<{ status: string; revision: number }>('chatHistory:saveSession', 'co-1', session)
  assert.equal(receipt.status, 'saved')
  assert.deepEqual(Object.keys(receipt).sort(), ['revision', 'status'])
  const summaries = await h.invoke<Array<Record<string, unknown>>>('chatHistory:getSummaries', 'co-1')
  assert.deepEqual(summaries.map(s => [s.id, s.messageCount, 'messages' in s]), [['chat-1', 1, false]])
  assert.deepEqual(await h.invoke('chatHistory:search', 'co-1', '見積'), ['chat-1']) // ids only
  assert.equal((await h.invoke<ChatSession>('chatHistory:getSession', 'co-1', 'chat-1')).messages[0].content, '見積もりの相談')
  assert.ok(await h.invoke('chatHistory:patchSession', 'co-1', 'chat-1', { pinned: true }))

  const current = await h.invoke<ChatSession>('chatHistory:getSession', 'co-1', 'chat-1')
  const flushed = h.sendSync<{ result: { status: string; revision: number } }>('chatHistory:flushSession', 'co-1', { ...current, title: '相談2' })
  assert.deepEqual(Object.keys(flushed), ['result'])
  assert.equal(flushed.result.status, 'saved')
  assert.ok(flushed.result.revision > receipt.revision)
  const invalid = h.sendSync<{ error?: string }>('chatHistory:flushSession', '../escape', session)
  assert.equal(typeof invalid.error, 'string')

  assert.equal(await h.invoke('chatHistory:deleteSession', 'co-1', 'chat-1'), true)
  assert.deepEqual(window.sentOn('chatHistory:changed'), [
    [{ companyId: 'co-1', sessionId: 'chat-1', kind: 'save' }],
    [{ companyId: 'co-1', sessionId: 'chat-1', kind: 'patch' }],
    [{ companyId: 'co-1', sessionId: 'chat-1', kind: 'save' }],
    [{ companyId: 'co-1', sessionId: 'chat-1', kind: 'delete', deletedSessionId: 'chat-1' }],
  ])
  assert.deepEqual(await h.invoke('chatHistory:getSummaries', 'co-1'), [])
})

// Security review 2026-12-13 item 4: the history was kept per company only, so after A signed out and B signed in on
// the same computer, B's list — and B's AI, through the consultation references — had A's consultations.
test('chat history is the account\'s own: B, signing in after A on this computer, finds none of A\'s', async () => {
  await signInAs('u-a')
  const session: ChatSession = {
    id: 'chat-a', companyId: 'co-1', title: 'Aの人事相談', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    messages: [{ id: 'm1', role: 'user', content: '評価の相談', timestamp: '2026-01-01T00:00:00Z' }],
  }
  assert.equal((await h.invoke<{ status: string }>('chatHistory:saveSession', 'co-1', session)).status, 'saved')
  await signInAs('u-b')
  assert.deepEqual(await h.invoke('chatHistory:getSummaries', 'co-1'), [])
  assert.deepEqual(await h.invoke('chatHistory:search', 'co-1', '評価'), [])
  assert.equal(await h.invoke('chatHistory:getSession', 'co-1', 'chat-a'), null)
  // A company that is not B's: refused, whatever id the screen sends.
  await assert.rejects(h.invoke('chatHistory:getSummaries', 'co-other'), /この会社の相談は開けません/)
  await signInAs('u-a')
  assert.equal((await h.invoke<ChatSession>('chatHistory:getSession', 'co-1', 'chat-a'))?.title, 'Aの人事相談', 'A finds its own again')
})

/** What an older app wrote: history by company only, and the company folder whose identity is `email`'s. */
function olderAppsHistory(companyId: string, email: string, title: string): string {
  const session: ChatSession = {
    id: `old-${companyId}`, companyId, title, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    messages: [{ id: 'm1', role: 'user', content: '前からの相談', timestamp: '2026-01-01T00:00:00Z' }],
  }
  writeFiles(path.join(h.userData, 'chat-history'), { [`${companyId}.json`]: JSON.stringify({ sessions: [session], deletedSessionIds: [] }) })
  writeFiles(path.join(h.userData, 'chat-handoffs', companyId), { [`${session.id}.json`]: '{}' })
  const folder = h.companyDir(`older-${companyId}`)
  git(h.base, folder, ['init', '-q'])
  git(h.base, folder, ['remote', 'add', 'origin', `${SERVER_URL}/api/git-http/${companyId}.git`])
  git(h.base, folder, ['config', 'user.email', email])
  h.server.on('GET', `/api/companies/${companyId}`, { json: { success: true, data: { id: companyId, folderKind: 'git' } } })
  return folder
}

// Owner's call (2026-12-13): almost every computer has one person, so an update must not empty their list. History an
// older app kept without an owner goes to the account signed in when the app can tell it is the one that used it.
test('history from before the update: the same account (the folder\'s identity is its own) keeps it; another account never gets it', async () => {
  const folder = olderAppsHistory('co-kept', 'u-same@example.com', 'いつもの相談')
  await signInAs('u-same', ['co-kept'])
  assert.deepEqual(await h.invoke('fs:openCompanyFolder', 'co-kept', folder), { success: true })
  assert.deepEqual((await h.invoke<Array<{ title: string }>>('chatHistory:getSummaries', 'co-kept')).map(s => s.title), ['いつもの相談'])
  assert.equal(fs.existsSync(path.join(h.userData, 'chat-history', 'co-kept.json')), false, 'moved into the account\'s own folder')
  await signInAs('u-someone', ['co-kept'])
  assert.deepEqual(await h.invoke('chatHistory:getSummaries', 'co-kept'), [])

  const theirs = olderAppsHistory('co-theirs', 'u-before@example.com', '前の人の相談')
  await signInAs('u-after', ['co-theirs'])
  assert.deepEqual(await h.invoke('fs:openCompanyFolder', 'co-theirs', theirs), { success: true })
  assert.deepEqual(await h.invoke('chatHistory:getSummaries', 'co-theirs'), [])
  const aside = fs.readdirSync(path.join(h.userData, 'chat-history-unowned'))
    .map(stamp => path.join(h.userData, 'chat-history-unowned', stamp))
    .find(dir => fs.existsSync(path.join(dir, 'chat-history', 'co-theirs.json')))
  assert.ok(aside, 'set aside, not deleted')
  assert.ok(fs.existsSync(path.join(aside, 'chat-handoffs', 'co-theirs', 'old-co-theirs.json')))
  // The one who used it signs in later: it was set aside, it stays aside.
  await signInAs('u-before', ['co-theirs'])
  assert.deepEqual(await h.invoke('chatHistory:getSummaries', 'co-theirs'), [])
})

// Security review 2026-12-13 item 4 (follow-up): a turn of A's still running when B signed in saved its last answer
// into B's history; and the unload save asked no account at all.
test('a write for A\'s consultation after B signed in is dropped; the unload save asks the account like the rest', async () => {
  await signInAs('u-turn-a', ['co-1'])
  const session: ChatSession = {
    id: 'chat-turn', companyId: 'co-1', title: 'Aの相談', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    messages: [{ id: 'm1', role: 'user', content: '評価の相談', timestamp: '2026-01-01T00:00:00Z' }],
  }
  assert.equal((await h.invoke<{ status: string }>('chatHistory:saveSession', 'co-1', session)).status, 'saved')
  await signInAs('u-turn-b', ['co-1'])
  const late = { ...session, messages: [...session.messages, { id: 'm2', role: 'assistant' as const, content: 'Aへの答え', timestamp: '2026-01-01T00:01:00Z' }] }
  await assert.rejects(h.invoke('chatHistory:saveSession', 'co-1', late), /前にログインしていた人/)
  assert.match(h.sendSync<{ error?: string }>('chatHistory:flushSession', 'co-1', late).error ?? '', /前にログインしていた人/)
  await assert.rejects(h.invoke('chatHistory:patchSession', 'co-1', 'chat-turn', { pinned: true }), /前にログインしていた人/)
  assert.deepEqual(await h.invoke('chatHistory:getSummaries', 'co-1'), [])
  // B's own new consultation is saved as always; a company not B's is refused by the unload save too.
  assert.equal((await h.invoke<{ status: string }>('chatHistory:saveSession', 'co-1', { ...session, id: 'chat-b', title: 'Bの相談' })).status, 'saved')
  assert.match(h.sendSync<{ error?: string }>('chatHistory:flushSession', 'co-other', { ...session, id: 'chat-x', companyId: 'co-other' }).error ?? '', /この会社の相談は開けません/)
  await signInAs('u-turn-a', ['co-1'])
  const own = await h.invoke<ChatSession>('chatHistory:getSession', 'co-1', 'chat-turn')
  assert.equal(own.messages.length, 1, 'A\'s own is as A left it')
  assert.equal((await h.invoke<{ status: string }>('chatHistory:saveSession', 'co-1', { ...own, title: 'Aの相談2' })).status, 'saved')
})

test('skills: the scan (company-wide vs department, nested groups, private, nurturing; a tools/ folder not listed) and its edits', async () => {
  const root = h.companyDir('skills-co')
  await h.allowRoot(root)
  const skill = (name: string, extra = '') => `---\nname: ${name}\ndescription: ${name} の説明\n${extra}---\n\n# ${name}\n`
  writeFiles(root, {
    '.gitignore': 'node_modules/\n\n# Private skills\n営業/.claude/skills/beta/\n',
    '.claude/skills/alpha/SKILL.md': skill('アルファ'),
    '.claude/skills/no-skill-md/readme.md': '',
    '営業/.claude/skills/beta/SKILL.md': skill('ベータ', 'status: nurturing\n'),
    '営業/.claude/skills/beta/rules/r.md': '', '営業/.claude/skills/beta/rules/r.txt': '',
    '営業/.claude/skills/beta/references/ref.pdf': '', '営業/.claude/skills/beta/scripts/run.sh': '',
    '営業/.claude/skills/beta/tools/app/package.json': JSON.stringify({ name: 'beta-app', scripts: { start: 'x' } }),
    '営業/.claude/skills/beta/tools/plain/index.html': '',
    '営業/チームA/.claude/skills/gamma/SKILL.md': 'no frontmatter',
  })
  type Skill = Record<string, unknown> & { files: Record<string, unknown> }
  const list = async (dept: string, deptName?: string, force?: boolean) =>
    (await h.invoke<{ success: boolean; skills: Skill[] }>('skills:list', root, dept, 'dept-id', deptName, force ? { force } : undefined)).skills
  const rel = (p: unknown) => path.relative(root, String(p)).split(path.sep).join('/')

  assert.deepEqual((await list('')).map(s => [s.id, s.name, s.group, s.isPrivate, s.isNurturing]), [['dept-id-全社-alpha', 'アルファ', '全社', false, false]])
  const dept = await list('営業', '営業部')
  assert.deepEqual(dept.map(s => [s.id, s.name, s.description, s.group, s.isPrivate, s.isNurturing]), [
    ['dept-id-営業部-beta', 'ベータ', 'ベータ の説明', '営業部', true, true],
    ['dept-id-営業部-チームa-gamma', 'gamma', '', '営業部 / チームA', false, false],
  ])
  const beta = dept[0]
  assert.deepEqual({
    skillPath: rel(beta.skillPath), skillMd: rel(beta.files.skillMd), rules: (beta.files.rules as string[]).map(rel),
    references: (beta.files.references as string[]).map(rel), scripts: (beta.files.scripts as string[]).map(rel),
  }, {
    skillPath: '営業/.claude/skills/beta', skillMd: '営業/.claude/skills/beta/SKILL.md', rules: ['営業/.claude/skills/beta/rules/r.md'],
    references: ['営業/.claude/skills/beta/references/ref.pdf'], scripts: ['営業/.claude/skills/beta/scripts/run.sh'],
  })
  // A skill's tools/ is not listed (the app no longer runs it, 2026-12-13); its files stay as they are.
  assert.deepEqual(Object.keys(beta.files).sort(), ['references', 'rules', 'scripts', 'skillMd'])
  assert.equal(fs.existsSync(path.join(root, '営業/.claude/skills/beta/tools/app/package.json')), true)
  assert.deepEqual(Object.keys(dept[1].files), ['skillMd'])

  // Reused until forced (watcher events and the member's own edits force it).
  writeFiles(root, { '営業/.claude/skills/delta/SKILL.md': skill('デルタ') })
  assert.equal((await list('営業', '営業部')).length, 2)
  assert.equal((await list('営業', '営業部', true)).length, 3)

  // A new skill is kept private on this computer (.git/info/exclude), never in the
  // shared .gitignore; a line an older app wrote there (beta) still counts and
  // goes when the skill is published.
  const gitignore = () => fs.readFileSync(path.join(root, '.gitignore'), 'utf-8')
  const exclude = () => fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf-8')
  assert.deepEqual(await h.invoke('skills:makePrivate', root, '営業/.claude/skills/delta/'), { success: false, error: 'Not a company folder' }, 'no repository, nowhere to keep it')
  git(h.base, root, ['init', '-q', '-b', 'main'])
  assert.deepEqual(await h.invoke('skills:makePrivate', root, '営業/.claude/skills/delta/'), { success: true })
  assert.equal(gitignore(), 'node_modules/\n\n# Private skills\n営業/.claude/skills/beta/\n', 'the shared file is untouched')
  assert.match(exclude(), /# >>> ACB private skills \(managed by the app, local only\) >>>\n営業\/\.claude\/skills\/delta\/\n# <<< ACB private skills <<<\n$/)
  assert.deepEqual((await list('営業', '営業部')).map(s => [s.name, s.isPrivate]), [['ベータ', true], ['デルタ', true], ['gamma', false]])
  assert.deepEqual(await h.invoke('skills:publish', root, '営業/.claude/skills/beta/'), { success: true })
  assert.deepEqual(await h.invoke('skills:publish', root, '営業/.claude/skills/delta/'), { success: true })
  assert.equal(gitignore(), 'node_modules/\n') // the header goes with its last entry
  assert.doesNotMatch(exclude(), /delta|ACB private skills/)
  assert.deepEqual((await list('営業', '営業部')).map(s => s.isPrivate), [false, false, false]) // edits invalidate the cache

  const md = path.join(root, '営業', '.claude', 'skills', 'delta', 'SKILL.md')
  assert.deepEqual(await h.invoke('skills:toggleNurturing', md, true), { success: true })
  assert.equal(fs.readFileSync(md, 'utf-8'), skill('デルタ', 'status: nurturing\n'))
  assert.deepEqual(await h.invoke('skills:toggleNurturing', md, false), { success: true })
  assert.equal(fs.readFileSync(md, 'utf-8'), skill('デルタ'))
  assert.deepEqual(await h.invoke('skills:toggleNurturing', path.join(root, '営業/チームA/.claude/skills/gamma/SKILL.md'), true), { success: false, error: 'No frontmatter found' })
  assert.deepEqual(await h.invoke('skills:toggleNurturing', path.join(root, 'missing', 'SKILL.md'), true), { success: false, error: 'SKILL.md not found' })

  // A SKILL.md in another character code: read as text and written back, its words would be broken ones.
  const sjis = Buffer.concat([Buffer.from('---\nname: '), Buffer.from([0x92, 0xf1, 0x88, 0xc4]), Buffer.from('\n---\n')])
  fs.writeFileSync(md, sjis)
  const notText = await h.invoke<{ success: boolean; code?: string }>('skills:toggleNurturing', md, true)
  assert.deepEqual([notText.success, notText.code], [false, 'refused'])
  assert.deepEqual(fs.readFileSync(md), sjis)

  // Only SKILL.md files inside a company; a .gitignore entry is one line;
  // a .gitignore that is a link out of the company is never written.
  const outside = h.companyDir('skills-outside')
  writeFiles(outside, { 'SKILL.md': skill('外'), 'x.md': '---\nname: x\n---\n' })
  const denied = { success: false, error: 'Access denied: path is outside allowed directories' }
  assert.deepEqual(await h.invoke('skills:toggleNurturing', path.join(outside, 'SKILL.md'), true), denied)
  assert.deepEqual(await h.invoke('skills:toggleNurturing', path.join(root, '.gitignore'), true), { success: false, error: 'Not a SKILL.md' })
  assert.deepEqual(await h.invoke('skills:list', outside, '', 'd'), { ...denied, skills: [] })
  // The department folder stays under this company: no absolute path, no
  // `..` (not even into another registered company), no link out.
  writeFiles(outside, { '.claude/skills/leak/SKILL.md': skill('漏れ') })
  const sibling = h.companyDir('skills-sibling')
  writeFiles(sibling, { 'd/.claude/skills/other/SKILL.md': skill('他社') })
  await h.allowRoot(sibling)
  const invalidFolder = { success: false, error: 'Invalid department folder', skills: [] }
  for (const folder of [outside, '../skills-outside', '..', '営業/../../skills-outside', '..\\skills-outside', '../skills-sibling/d', '営業\0']) {
    assert.deepEqual(await h.invoke('skills:list', root, folder, 'd'), invalidFolder, JSON.stringify(folder))
  }
  fs.symlinkSync(outside, path.join(root, 'linked-dept'))
  assert.deepEqual(await h.invoke('skills:list', root, 'linked-dept', 'd'), { success: false, error: LINK_ESCAPE, skills: [] })
  fs.unlinkSync(path.join(root, 'linked-dept'))
  // A department folder that does not exist (yet) lists nothing, as before.
  assert.deepEqual(await h.invoke('skills:list', root, '未作成', 'd'), { success: true, skills: [] })
  for (const channel of ['skills:publish', 'skills:makePrivate']) {
    assert.deepEqual(await h.invoke(channel, outside, 'a/.claude/skills/x/'), denied, channel)
    assert.deepEqual(await h.invoke(channel, root, '営業/.claude/skills/x/\n!.backups/'), { success: false, error: 'Invalid skill path' }, channel)
  }
  fs.renameSync(path.join(root, '.gitignore'), path.join(outside, '.gitignore'))
  fs.symlinkSync(path.join(outside, '.gitignore'), path.join(root, '.gitignore'))
  const linkedPublish = await h.invoke<{ success: boolean; error: string }>('skills:publish', root, '営業/.claude/skills/x/')
  assert.deepEqual(linkedPublish, { success: false, error: LINK_ESCAPE })
  assert.equal(fs.readFileSync(path.join(outside, '.gitignore'), 'utf-8'), 'node_modules/\n')
  // An exclude file that links out of the company is never written either.
  fs.writeFileSync(path.join(outside, 'exclude'), 'x\n')
  fs.rmSync(path.join(root, '.git', 'info', 'exclude'), { force: true })
  fs.mkdirSync(path.join(root, '.git', 'info'), { recursive: true })
  fs.symlinkSync(path.join(outside, 'exclude'), path.join(root, '.git', 'info', 'exclude'))
  const linked = await h.invoke<{ success: boolean; error: string }>('skills:makePrivate', root, '営業/.claude/skills/x/')
  assert.deepEqual(linked, { success: false, error: LINK_ESCAPE })
  assert.equal(fs.readFileSync(path.join(outside, 'exclude'), 'utf-8'), 'x\n')
  assert.equal(fs.readFileSync(path.join(outside, 'SKILL.md'), 'utf-8'), skill('外'))
})

// Owner decision 2026-12-13: a Skill's `tools/<tool>` web app is no longer started from the app (it ran
// `npm install` + `npm run` with the shell's variables and a key broker token, unasked — 12/5 audit High #7).
// The files stay where they are; no handler may run them.
test('a skill\'s tool cannot be started or stopped: tools:start / tools:stop are not registered', async () => {
  const root = h.companyDir('tools-co')
  await h.allowRoot(root)
  const pkg = JSON.stringify({ name: 't', scripts: { dev: 'x' } })
  writeFiles(root, { '営業/.claude/skills/s/tools/app/package.json': pkg })
  const tool = path.join(root, '営業', '.claude', 'skills', 's', 'tools', 'app')
  for (const channel of ['tools:start', 'tools:stop']) {
    assert.equal(h.fake.handlers.has(channel), false, channel)
    await assert.rejects(h.invoke(channel, tool, 'dev'), /No handler registered/)
  }
  assert.equal(fs.existsSync(path.join(tool, 'node_modules')), false)
  assert.equal(fs.existsSync(path.join(tool, '.tool-output.log')), false)
})

test('shell:openExternal opens web pages and mail links only', async () => {
  const refused = { success: false, error: 'このリンクは開けません（開けるのは Web ページ・メール・つなぎ先のアプリのリンクだけです）。' }
  for (const url of ['http://localhost:3100', 'https://example.com/a?b=1', 'mailto:someone@example.com']) {
    assert.deepEqual(await h.invoke('shell:openExternal', url), { success: true }, url)
  }
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'vscode://file/etc/passwd', 'smb://host/share', '/Applications/Calculator.app', '', 42, null]) {
    assert.deepEqual(await h.invoke('shell:openExternal', url), refused, String(url))
  }
  assert.deepEqual(h.fake.openedExternal, ['http://localhost:3100', 'https://example.com/a?b=1', 'mailto:someone@example.com'])
})

// Owner FB 2026-12-02: a 来た連絡 opens in its service's desktop app. Only a declared connector's app link, in exactly
// its shape, reaches the OS — no other app scheme, no other shape of the declared one; and only when an app takes it.
test('shell:openExternal opens a connector\'s app link in its exact shape only, and only when an app takes it', async () => {
  const refused = { success: false, error: 'このリンクは開けません（開けるのは Web ページ・メール・つなぎ先のアプリのリンクだけです）。' }
  const link = 'slack://channel?team=T0DIV123&id=C0123ABCD'
  const dm = 'slack://user?team=T0DIV123&id=U0SENDER1'
  h.fake.openedExternal.length = 0
  h.fake.appSchemes.splice(0, Infinity, 'slack:', 'zoommtg:', 'vscode:')
  try {
    assert.deepEqual(await h.invoke('shell:openExternal', link), { success: true })
    assert.deepEqual(await h.invoke('shell:openExternal', dm), { success: true })
    for (const url of [
      'slack://open', 'slack://open?team=T0DIV123', 'slack://file?team=T0DIV123&id=F0123ABCD',
      'slack://channel?team=T0DIV123&id=C0123ABCD&message=1730800000.123456', 'slack://channel?id=C0123ABCD&team=T0DIV123',
      'slack://channel?team=t0div123&id=C0123ABCD', 'slack://channel?team=T0DIV123&id=C01/../x', 'slack://channel?team=T0DIV123&id=C0123ABCD#x',
      'slack://user@channel?team=T0DIV123&id=C0123ABCD', 'SLACK://channel?team=T0DIV123&id=C0123ABCD', ` ${link}`, `${link}\n`, `${link}\r`,
      'slack://user?team=T0DIV123&id=C0123ABCD', 'slack://user?team=T0DIV123&id=U0SENDER1&x=1',
      'zoommtg://zoom.us/join?confno=1', 'vscode://file/etc/passwd',
    ]) assert.deepEqual(await h.invoke('shell:openExternal', url), refused, url)
    assert.deepEqual(h.fake.openedExternal, [link, dm])
    // No app on this computer takes it: refused, so the screen opens the web page instead (nothing handed to the OS).
    h.fake.appSchemes.length = 0
    const none = await h.invoke('shell:openExternal', link) as { success: boolean }
    assert.equal(none.success, false)
    assert.deepEqual(h.fake.openedExternal, [link, dm])
  } finally {
    h.fake.appSchemes.length = 0
  }
})

test('private folders and write access: malformed arguments never reach the server; create forwards only known fields', async () => {
  const before = h.server.requests.length
  const invalid = { success: false, offline: false, error: 'Invalid arguments' }
  const table: Array<[string, unknown[], unknown]> = [
    ['privateFolders:mine', [''], { success: false, offline: false, error: 'companyId is required' }],
    ['privateFolders:mine', [42], { success: false, offline: false, error: 'companyId is required' }],
    ['privateFolders:createContext', ['', '人事'], invalid],
    ['privateFolders:createContext', ['co-1', 5], invalid],
    ['privateFolders:create', ['co-1', null], invalid],
    ['privateFolders:create', ['co-1', { name: 1, parentPath: '' }], invalid],
    ['privateFolders:create', ['', { name: 'a', parentPath: '' }], invalid],
    ['writeAccess:get', [''], null],
    ['writeAccess:get', [{}], null],
  ]
  for (const [channel, args, expected] of table) assert.deepEqual(await h.invoke(channel, ...args), expected, `${channel} ${JSON.stringify(args)}`)
  assert.equal(h.server.requests.length, before)

  h.server.on('POST', '/api/companies/co-1/private-folders', { status: 201, json: { success: true, data: { scopeId: 's1', path: '人事/評価', viewerCount: 2 } } })
  assert.deepEqual(await h.invoke('privateFolders:create', 'co-1', { parentPath: '人事', name: '評価', viewers: ['u1', 3], editors: 'u2', force: 'yes', extra: true }),
    { success: true, scopeId: 's1', path: '人事/評価', viewerCount: 2 })
  assert.deepEqual(JSON.parse(h.server.to('/api/companies/co-1/private-folders')[0].body!), { parentPath: '人事', name: '評価', viewers: ['u1'] })
  await h.invoke('privateFolders:create', 'co-1', { parentPath: '', name: 'x', editors: ['u2'], force: true })
  assert.deepEqual(JSON.parse(h.server.to('/api/companies/co-1/private-folders')[1].body!), { parentPath: '', name: 'x', editors: ['u2'], force: true })
})

test('chat server: its port and token reach the renderer on request and after each load', async () => {
  const info = await h.invoke<{ port: number; authToken: string }>('chat-server:getInfo')
  assert.equal(typeof info.port, 'number')
  assert.match(info.authToken, /^[0-9a-f-]{36}$/)
  const window = h.renderer()
  window.clearSent()
  window.emit('did-finish-load')
  assert.deepEqual(window.sentOn('chat-server:info'), [[info]])
})

test('skills:makePrivate never marks a skill the company already has: shared here, or on the server not yet pulled', async () => {
  // A .gitignore line does not keep tracked files out of a sync: the app
  // would show 「非公開」 while every teammate gets the skill.
  const root = h.companyDir('skills-shared-co')
  await h.allowRoot(root)
  commitRepo(h.base, root, { '.gitignore': 'node_modules/\n', '営業/.claude/skills/shared/SKILL.md': '---\nname: s\n---\n' })
  // A teammate's skill on origin/main that this computer has not checked out.
  git(h.base, root, ['update-ref', 'refs/remotes/origin/main', git(h.base, root, ['rev-parse', 'HEAD']).trim()])
  commitRepo(h.base, root, { '営業/.claude/skills/theirs/SKILL.md': 'x' }, 'theirs')
  git(h.base, root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  git(h.base, root, ['reset', '-q', '--hard', 'HEAD~1'])
  const exclude = () => { try { return fs.readFileSync(path.join(root, '.git', 'info', 'exclude'), 'utf-8') } catch { return '' } }
  const before = exclude()
  const refused = { success: false, error: 'この Skill はすでに会社で共有されているため、非公開にはできません。', code: 'already_shared' }
  assert.deepEqual(await h.invoke('skills:makePrivate', root, '営業/.claude/skills/shared/'), refused)
  assert.deepEqual(await h.invoke('skills:makePrivate', root, '営業/.claude/skills/theirs/'), refused)
  assert.equal(exclude(), before)
  // A new skill nobody has is still made private.
  assert.deepEqual(await h.invoke('skills:makePrivate', root, '営業/.claude/skills/mine/'), { success: true })
  assert.match(exclude(), /\n営業\/\.claude\/skills\/mine\/\n# <<< ACB private skills <<<\n$/)
  assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf-8'), 'node_modules/\n')
})

test('an invitation link (open-url) never points an app that has a server at another one', async () => {
  const { app } = await import('./ipc-harness/fake-electron.ts')
  let prevented = false
  app.emit('open-url', { preventDefault: () => { prevented = true } }, 'ai-company-builder://open?server=https%3A%2F%2Fother.example.com')
  assert.equal(prevented, true)
  assert.equal(await h.invoke('appLink:serverOffer'), null)
  assert.equal((await h.invoke<{ success: boolean }>('appLink:acceptServer', 'https://other.example.com')).success, false)
  assert.equal(await h.invoke('config:getServerUrl'), SERVER_URL)
})

test('first setup without choices: 所属 is the signed-in member\'s own, and anything unreadable means "ask"', async () => {
  // Signed out: nothing is asked, nothing is chosen for anyone.
  assert.deepEqual(await h.invoke('companySetup:myDepartments', 'co-m'), { success: false })

  const user = { id: 'u-me', email: 'me@example.com', name: 'Me' }
  h.server.on('POST', '/api/auth/sign-in/email', { json: { user }, headers: { 'Set-Cookie': 'better-auth.session_token=tok.me; Path=/; HttpOnly' } })
  h.server.on('GET', '/api/me', { json: { success: true, data: user } })
  await h.invoke('auth:signIn', 'me@example.com', 'pw', SERVER_URL)
  await h.invoke('auth:getSession')

  const members = (ids: string[]) => ({ json: { success: true, data: { canEdit: false, members: ids.map(userId => ({ userId, name: null, email: null })) } } })
  h.server.on('GET', '/api/companies/co-m/departments', { json: { success: true, data: [{ id: 'd-sales' }, { id: 'd-dev' }, { id: 'd-support' }] } })
  h.server.on('GET', '/api/companies/co-m/departments/d-sales/members', members(['u-other', 'u-me']))
  h.server.on('GET', '/api/companies/co-m/departments/d-dev/members', members(['u-other']))
  h.server.on('GET', '/api/companies/co-m/departments/d-support/members', members(['u-me']))
  assert.deepEqual(await h.invoke('companySetup:myDepartments', 'co-m'), { success: true, departmentIds: ['d-sales', 'd-support'] })

  // One department unreadable: not a partial answer (which would leave a department out silently).
  h.server.on('GET', '/api/companies/co-m/departments/d-dev/members', { status: 500, json: {} })
  assert.deepEqual(await h.invoke('companySetup:myDepartments', 'co-m'), { success: false })
  h.server.offline = true
  assert.deepEqual(await h.invoke('companySetup:myDepartments', 'co-m'), { success: false })
  h.server.offline = false
  await h.invoke('auth:signOut')
})

test('the default company folder goes under the home folder\'s 「AI Company Builder」 and becomes reachable', async () => {
  const home = path.join(h.base, 'home')
  fs.mkdirSync(home, { recursive: true })
  h.fake.paths.home = home
  const parent = path.join(home, 'AI Company Builder')
  assert.deepEqual(await h.invoke('companySetup:defaultParentFolder'), { success: true, folder: screenPath(parent) })
  assert.ok(fs.statSync(parent).isDirectory())
  // reachable like a folder picked in the dialog: a company folder inside it can be inspected
  const inspected = await h.invoke<{ success: boolean; error?: string }>('git:inspectCompanyFolder', path.join(parent, 'サンプル商事'), 'co-x')
  assert.doesNotMatch(inspected.error ?? '', /outside allowed directories/)
  // Codex review 2026-12-13 round 2 #1: the parent itself is never reachable — another account's company folder beside
  // this one stays out of reach.
  fs.mkdirSync(path.join(parent, 'ほかの人の会社'), { recursive: true })
  fs.writeFileSync(path.join(parent, 'ほかの人の会社', 'secret.md'), 'theirs')
  assert.deepEqual(await h.invoke('fs:readDirectory', parent), [])
  assert.equal(await h.invoke('fs:readFile', path.join(parent, 'ほかの人の会社', 'secret.md')), null)
  assert.equal(await h.invoke('fs:readFile', path.join(parent, 'ほかの人の会社', '..', 'ほかの人の会社', 'secret.md')), null)
  // Not deeper than a company folder directly in it, and never through a link there.
  const deeper = await h.invoke<{ success: boolean; error?: string }>('git:inspectCompanyFolder', path.join(parent, 'ほかの人の会社', '中'), 'co-x')
  assert.match(deeper.error ?? '', /outside allowed directories/)
  fs.symlinkSync(path.join(parent, 'ほかの人の会社'), path.join(parent, 'リンク'))
  const linked = await h.invoke<{ success: boolean; error?: string }>('git:inspectCompanyFolder', path.join(parent, 'リンク'), 'co-x')
  assert.match(linked.error ?? '', /outside allowed directories/)
})
