// 「Claude にログインする」 (services/claude-sign-in.ts, shared/claude-sign-in.ts):
// the app starts the official CLI's own sign-in and asks its status, never
// blocks a member it cannot judge, and always ends a sign-in in a clear state.
import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CLAUDE_LOGIN_REJECTED_WORDS, claudeAccountNotice, claudeSignInSupported, claudeSignedInAs, isClaudeLoginRejected, isClaudeLoginRejectedText, readClaudeAuthStatus, signInPageUrl } from '../shared/claude-sign-in'
import { createClaudeSignIn, withSignIn, type ClaudeSignInDeps, type SignInChild } from '../electron/services/claude-sign-in'
import { claudeCodeReady } from '../src/features/chat/claudeSetup'
import type { ClaudeCodeStatus } from '../shared/ipc-contract'

const SIGNED_IN_TEAM = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'someone@example.com', orgName: 'Example', subscriptionType: 'team' })
const SIGNED_OUT = JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' })
const PAGE = 'https://claude.com/cai/oauth/authorize?code=true&state=abc'
const ROOT = '/Users/me/Company'

class FakeChild extends EventEmitter implements SignInChild {
  stdout = new EventEmitter() as SignInChild['stdout'] & EventEmitter
  stderr = new EventEmitter() as SignInChild['stderr'] & EventEmitter
  stdin = { end: () => undefined }
  killed: NodeJS.Signals | undefined
  /** A CLI stuck somewhere that does not end on SIGTERM. */
  stubborn = false
  /** A CLI that does not end even on SIGKILL (Windows' taskkill still running). */
  deaf = false
  constructor(readonly args: string[], readonly cwd: string) { super() }
  kill(signal: NodeJS.Signals = 'SIGTERM') {
    this.killed = signal
    if (this.deaf) return true
    if (!this.stubborn || signal === 'SIGKILL') setImmediate(() => this.emit('close', null))
    return true
  }
  answer(stdout: string, code: number) {
    setImmediate(() => { (this.stdout as EventEmitter).emit('data', Buffer.from(stdout)); this.emit('close', code) })
  }
}

/** A fake CLI: `auth status` answers from `statuses` in turn; `auth login` is driven by the test. */
function world(options: { statuses?: string[]; version?: string; cli?: string | null; loginTimeoutMs?: number; stubborn?: boolean; slowStatus?: boolean; logoutTimeoutMs?: number; deafLogout?: boolean } = {}) {
  const statuses = [...(options.statuses ?? [SIGNED_OUT])]
  const spawned: FakeChild[] = []
  const opened: string[] = []
  const deps: ClaudeSignInDeps = {
    cliPath: () => (options.cli === undefined ? '/Users/me/.local/bin/claude' : options.cli),
    env: () => ({ PATH: '/usr/bin' }),
    readVersion: async () => options.version ?? '2.1.328 (Claude Code)',
    spawn: (_cli, args, _env, cwd) => {
      const child = new FakeChild(args, cwd)
      child.stubborn = !!options.stubborn
      child.deaf = !!options.deafLogout && args[1] === 'logout'
      spawned.push(child)
      if (args[1] === 'status' && !options.slowStatus) {
        const out = statuses.length > 1 ? statuses.shift()! : statuses[0]
        child.answer(out, out.includes('"loggedIn":false') ? 1 : 0)
      }
      return child
    },
    openExternal: async url => { opened.push(url) },
    loginTimeoutMs: options.loginTimeoutMs,
    logoutTimeoutMs: options.logoutTimeoutMs,
    statusTimeoutMs: 20,
    killGraceMs: 20,
  }
  const service = createClaudeSignIn(deps)
  const logins = () => spawned.filter(c => c.args[1] === 'login')
  const nextLogin = async () => {
    for (let i = 0; i < 50 && logins().length === 0; i++) await new Promise(r => setImmediate(r))
    const login = logins().at(-1)
    assert.ok(login, 'the app started claude auth login')
    return login
  }
  return { service, spawned, opened, logins, nextLogin }
}

describe('reading claude auth status', () => {
  it('signed out only when the CLI says loggedIn: false itself', () => {
    assert.equal(readClaudeAuthStatus(SIGNED_OUT).state, 'signed-out')
    // Today's members keep working whenever the answer cannot be read.
    for (const unreadable of ['', 'Not logged in. Run claude auth login to authenticate.', '{"loggedIn":"no"}', '{broken', 'error: unknown command \'auth\'']) {
      assert.equal(readClaudeAuthStatus(unreadable).state, 'unknown', unreadable)
    }
    // Bedrock / Vertex sign in elsewhere: never treated as signed out.
    assert.equal(readClaudeAuthStatus(JSON.stringify({ loggedIn: false, apiProvider: 'bedrock' })).state, 'unknown')
  })

  it('keeps the account kind and, for the member\'s own screen, the address and organisation (control characters out)', () => {
    assert.deepEqual(readClaudeAuthStatus(SIGNED_IN_TEAM), { state: 'signed-in', account: 'team', email: 'someone@example.com', orgName: 'Example' })
    const odd = readClaudeAuthStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'a@b.example\u001b[31m', orgName: '' }))
    assert.deepEqual(odd, { state: 'signed-in', account: 'other', email: 'a@b.example[31m' })
    assert.equal(claudeSignedInAs(readClaudeAuthStatus(SIGNED_IN_TEAM)), 'いまログインしているアカウント: someone@example.com（Example）')
    assert.equal(claudeSignedInAs({ state: 'signed-in' }), undefined)
  })

  it('tells a personal account apart, as a notice only', () => {
    const personal = readClaudeAuthStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' }))
    assert.equal(personal.account, 'personal')
    assert.match(claudeAccountNotice(personal) ?? '', /個人/)
    assert.equal(claudeAccountNotice(readClaudeAuthStatus(SIGNED_IN_TEAM)), undefined)
  })
})

// What the CLI and ai-sdk-provider-claude-code hand the chat server when Anthropic refuses the login (CLI 2.1.3xx,
// provider 3.6.1): the assistant error kind, the provider's LoadAPIKeyError, a 401 exit, and the CLI's own words.
describe('a turn failed because Anthropic does not accept the login', () => {
  const loadApiKeyError = (message: string) => Object.assign(new Error(message), { name: 'AI_LoadAPIKeyError' })
  const apiCallError = (message: string, data: Record<string, unknown> = {}) => Object.assign(new Error(message), { name: 'AI_APICallError', data })
  it('is read from structured signals first', () => {
    assert.equal(isClaudeLoginRejected(Object.assign(new Error('Claude Code CLI returned an error'), { exitCode: 1, errorKind: 'oauth_org_not_allowed' })), true)
    assert.equal(isClaudeLoginRejected(Object.assign(new Error('x'), { errorKind: 'authentication_failed' })), true)
    assert.equal(isClaudeLoginRejected(loadApiKeyError('Authentication failed. Please ensure Claude Code SDK is properly authenticated.')), true)
    assert.equal(isClaudeLoginRejected(apiCallError('Claude Code process exited', { exitCode: 401 })), true)
    // A kind that says the login is not the problem wins over loose words.
    assert.equal(isClaudeLoginRejected(Object.assign(new Error('API Error: 429 rate_limit_error · Please run /login'), { errorKind: 'rate_limit' })), false)
    // The provider makes a LoadAPIKeyError of any 「/login」 hint and drops the kind: its name alone proves nothing.
    assert.equal(isClaudeLoginRejected(loadApiKeyError('API Error: 429 rate_limit_error · Please run /login')), false)
    assert.equal(isClaudeLoginRejected(loadApiKeyError('API Error: 403 Your organization does not have access to this model')), false)
    // The message and the stderr tail are read as one failure.
    assert.equal(isClaudeLoginRejected(apiCallError('API Error: 429 rate_limit_error', { stderr: 'hint: Please run /login' })), false)
    assert.equal(isClaudeLoginRejected(new Error('API Error: 403 Your organization does not have access to this model · Please run /login')), false)
  })
  it('then from the CLI\'s words, in the message or the stderr tail', () => {
    for (const text of [
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has been revoked. Please obtain a new token or refresh your existing token."},"request_id":"req_011CW"} · Please run /login',
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}',
      'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"OAuth authentication is currently not allowed for this organization."}}',
      'Invalid API key · Please run /login',
      'Not logged in · Please run /login',
      'Your organization has been disabled.',
    ]) assert.equal(isClaudeLoginRejected(new Error(text)), true, text)
    assert.equal(isClaudeLoginRejected(apiCallError('Claude Code process exited with code 1', { stderr: 'Error: OAuth token revoked · Please run /login' })), true)
  })
  it('is not a usage limit, an overload, a policy refusal, a missing session or a plain crash', () => {
    for (const text of [
      'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}',
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup). Please run /login if this persists",
      'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"Your credit balance is too low"}}',
      'No conversation found with session ID: 0f3c',
      'Claude Code process exited with code 1',
      'Credit balance is too low',
    ]) assert.equal(isClaudeLoginRejected(new Error(text)), false, text)
    for (const value of [undefined, null, 'Please run /login', 401]) assert.equal(isClaudeLoginRejected(value), false)
  })
  it('the chat knows its own words for it', () => {
    assert.equal(isClaudeLoginRejectedText(CLAUDE_LOGIN_REJECTED_WORDS), true)
    assert.equal(isClaudeLoginRejectedText('Claude Code process exited with code 1'), false)
    assert.equal(isClaudeLoginRejectedText(undefined), false)
  })
})

describe('the sign-in page address', () => {
  it('is taken only from Anthropic\'s own hosts', () => {
    assert.equal(signInPageUrl(`If the browser didn't open, visit: ${PAGE}\n`), PAGE)
    // A terminal hyperlink (OSC 8) around the address.
    assert.equal(signInPageUrl(`visit: \x1b]8;;${PAGE}\x07${PAGE}\x1b]8;;\x07\n`), PAGE)
    // Sentence punctuation after the address stays out of it (it would corrupt the sign-in state).
    assert.equal(signInPageUrl(`Open ${PAGE}.\n`), PAGE)
    assert.equal(signInPageUrl(`(see ${PAGE})\n`), PAGE)
    for (const other of ['https://claude.ai.evil.example/x', 'http://claude.ai/x', 'https://user:pw@claude.ai/x', 'https://claude.ai:8443/x', 'https://example.com/claude.ai']) {
      assert.equal(signInPageUrl(`visit: ${other}`), undefined, other)
    }
  })
})

describe('checking the sign-in', () => {
  it('the floor is the CLI whose auth status no longer signs the member out (2.1.317)', () => {
    assert.equal(claudeSignInSupported('2.1.316 (Claude Code)'), false)
    assert.equal(claudeSignInSupported('2.1.317 (Claude Code)'), true)
    assert.equal(claudeSignInSupported('3.0.0 (Claude Code)'), true)
    assert.equal(claudeSignInSupported(''), false)
  })

  it('runs no auth command on a CLI older than the floor (keeps today\'s behaviour)', async () => {
    const { service, spawned } = world({ version: '2.1.316 (Claude Code)' })
    assert.deepEqual(await service.check(ROOT), { signIn: { state: 'unknown' }, signInSupported: false })
    assert.equal(spawned.length, 0)
  })

  it('asks in the chat\'s company folder, and without one never blocks (project settings may sign in another way)', async () => {
    const { service, spawned } = world()
    assert.equal((await service.check(ROOT)).signIn.state, 'signed-out')
    assert.deepEqual(spawned.map(c => c.cwd), [ROOT])
    assert.deepEqual(await service.check(undefined), { signIn: { state: 'unknown' }, signInSupported: false })
    assert.equal(spawned.length, 1)
  })

  it('a slow auth status is unknown and is left to finish (stopping it could cut a token refresh)', async () => {
    const { service, spawned } = world({ slowStatus: true })
    assert.equal((await service.check(ROOT)).signIn.state, 'unknown')
    assert.equal(spawned[0].killed, undefined)
    // At quit, best effort: a check still running is stopped too.
    service.stop()
    assert.equal(spawned[0].killed, 'SIGTERM')
  })

  it('several windows asking at once share one auth status', async () => {
    const { service, spawned } = world({ statuses: [SIGNED_IN_TEAM] })
    const answers = await Promise.all([service.check(ROOT), service.check(ROOT), service.check(ROOT)])
    assert.equal(spawned.length, 1)
    assert.ok(answers.every(a => a.signIn.state === 'signed-in'))
  })
})

describe('signing in', () => {
  it('already signed in (terminal or desktop app): changes nothing, starts no login', async () => {
    const { service, logins } = world({ statuses: [SIGNED_IN_TEAM] })
    const result = await service.start(ROOT)
    assert.equal(result.outcome, 'signed-in')
    assert.equal(logins().length, 0)
  })

  it('a finished login counts only once the CLI reports it signed in', async () => {
    const ok = world({ statuses: [SIGNED_OUT, SIGNED_IN_TEAM] })
    const pending = ok.service.start(ROOT)
    ;(await ok.nextLogin()).answer('Login successful.\n', 0)
    assert.equal((await pending).outcome, 'signed-in')

    const notReally = world({ statuses: [SIGNED_OUT, SIGNED_OUT] })
    const second = notReally.service.start(ROOT)
    ;(await notReally.nextLogin()).answer('', 0)
    assert.equal((await second).outcome, 'still-signed-out')

    // Exit 0 but the CLI's answer afterwards cannot be read: not reported as signed in.
    const unread = world({ statuses: [SIGNED_OUT, 'not json'] })
    const third = unread.service.start(ROOT)
    ;(await unread.nextLogin()).answer('', 0)
    assert.equal((await third).outcome, 'unverified')
  })

  it('two windows or two companies pressing at once share one login', async () => {
    const { service, nextLogin, logins } = world()
    const a = service.start(ROOT)
    const b = service.start(ROOT)
    await nextLogin()
    await new Promise(r => setTimeout(r, 10))
    assert.equal(logins().length, 1)
    service.cancel()
    assert.deepEqual(await a, await b)
  })

  it('やめる stops the CLI and ends cancelled; the next press starts again', async () => {
    const { service, nextLogin, logins } = world()
    const pending = service.start(ROOT)
    const login = await nextLogin()
    assert.equal(service.cancel(), true)
    assert.equal(login.killed, 'SIGTERM')
    assert.equal((await pending).outcome, 'cancelled')
    assert.equal(service.cancel(), false)
    const again = service.start(ROOT)
    // The second login starts after an auth status check; wait for it (bounded) instead of a fixed 5 ms.
    for (let i = 0; i < 200 && logins().length < 2; i++) await new Promise(r => setTimeout(r, 5))
    assert.equal(logins().length, 2)
    service.cancel()
    await again
  })

  it('a browser that never comes back is stopped after the time limit', async () => {
    const { service, nextLogin } = world({ loginTimeoutMs: 20 })
    const pending = service.start(ROOT)
    const login = await nextLogin()
    const result = await pending
    assert.equal(login.killed, 'SIGTERM')
    assert.equal(result.outcome, 'timed-out')
    assert.match(result.message, /インターネット/)
  })

  it('a CLI that ignores やめる is killed, and the sign-in still ends', async () => {
    const { service, nextLogin } = world({ stubborn: true })
    const pending = service.start(ROOT)
    const login = await nextLogin()
    service.cancel()
    assert.equal((await pending).outcome, 'cancelled')
    assert.equal(login.killed, 'SIGKILL')
  })

  it('a CLI removed after it was found (the shell answers 127) says it is not installed', async () => {
    const { service, nextLogin } = world()
    const pending = service.start(ROOT)
    ;(await nextLogin()).answer('', 127)
    assert.equal((await pending).outcome, 'not-installed')
  })

  it('the sign-in runs in the chat\'s folder; without one nothing is started', async () => {
    const { service, nextLogin, spawned } = world()
    const pending = service.start(ROOT)
    assert.equal((await nextLogin()).cwd, ROOT)
    service.cancel()
    await pending
    const none = world()
    assert.equal((await none.service.start(undefined)).outcome, 'failed')
    assert.equal(none.spawned.length, 0)
    assert.ok(spawned.length > 0)
  })

  it('a failed login (offline, refused) ends failed with a plain message', async () => {
    const { service, nextLogin } = world()
    const pending = service.start(ROOT)
    ;(await nextLogin()).answer('', 1)
    const result = await pending
    assert.equal(result.outcome, 'failed')
    assert.doesNotMatch(result.message, /claude auth|terminal|ターミナル/)
  })

  it('quitting the app stops a sign-in left running', async () => {
    const { service, nextLogin } = world()
    const pending = service.start(ROOT)
    const login = await nextLogin()
    service.stop()
    assert.equal(login.killed, 'SIGTERM')
    assert.equal((await pending).outcome, 'cancelled')
  })

  it('not installed or too old: no login is started', async () => {
    const missing = world({ cli: null })
    assert.equal((await missing.service.start(ROOT)).outcome, 'not-installed')
    const old = world({ version: '2.1.200 (Claude Code)' })
    assert.equal((await old.service.start(ROOT)).outcome, 'outdated')
    assert.equal(missing.spawned.length + old.spawned.length, 0)
  })

  it('opens again only the Anthropic page the CLI printed', async () => {
    const { service, nextLogin, opened } = world()
    assert.equal(await service.openPage(), false)
    const pending = service.start(ROOT)
    const login = await nextLogin()
    // The address arrives in two chunks: the first half is never taken for the page.
    const cut = PAGE.indexOf('?')
    ;(login.stdout as EventEmitter).emit('data', Buffer.from(`Opening browser to sign in…\nIf the browser didn't open, visit: ${PAGE.slice(0, cut)}`))
    assert.equal(await service.openPage(), false)
    ;(login.stdout as EventEmitter).emit('data', Buffer.from(`${PAGE.slice(cut)}\n`))
    assert.equal(await service.openPage(), true)
    assert.deepEqual(opened, [PAGE])
    service.cancel()
    await pending
  })

  it('finds the page address printed on stderr too', async () => {
    const { service, nextLogin, opened } = world()
    const pending = service.start(ROOT)
    const login = await nextLogin()
    ;(login.stderr as EventEmitter).emit('data', Buffer.from(`visit: ${PAGE}\n`))
    assert.equal(await service.openPage(), true)
    assert.deepEqual(opened, [PAGE])
    service.cancel()
    await pending
  })
})

describe('a login Anthropic stopped accepting (removed from the organisation, expired)', () => {
  const OTHER_ACCOUNT = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'new@example.com', orgName: 'Example', subscriptionType: 'team' })
  const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await new Promise(r => setTimeout(r, 2)) }
  const kinds = (spawned: Array<{ args: string[] }>) => spawned.map(c => c.args.slice(0, 2).join(' '))

  it('the CLI still says signed in; after a turn said otherwise, the check answers rejected for the account signed in where it ran', async () => {
    const { service, spawned } = world({ statuses: [SIGNED_IN_TEAM] })
    assert.equal((await service.check(ROOT)).signIn.state, 'signed-in')
    const failedAt = Date.now() - 1
    service.loginRejected(ROOT)
    assert.deepEqual((await service.check(ROOT)).signIn, { state: 'rejected', account: 'team', email: 'someone@example.com', orgName: 'Example' })
    assert.ok(spawned.every(c => c.cwd === ROOT))
    // A turn that began before the rejection and ended well afterwards says nothing about it.
    service.loginAccepted(failedAt)
    assert.equal((await service.check(ROOT)).signIn.state, 'rejected')
    // A turn begun later that went through: the login works.
    service.loginAccepted(Date.now() + 1)
    assert.equal((await service.check(ROOT)).signIn.state, 'signed-in')
  })

  it('another account signed in meanwhile (the terminal) is never the rejected one, and is never signed out', async () => {
    const { service, spawned } = world({ statuses: [SIGNED_IN_TEAM, SIGNED_IN_TEAM, OTHER_ACCOUNT] })
    service.loginRejected(ROOT)
    assert.equal((await service.check(ROOT)).signIn.state, 'rejected')
    assert.equal((await service.check(ROOT)).signIn.state, 'signed-in')
    assert.equal((await service.start(ROOT)).outcome, 'signed-in')
    assert.equal(spawned.some(c => c.args[1] === 'logout' || c.args[1] === 'login'), false)
  })

  it('ログインし直す signs the CLI out first, waits for it, then runs its login, and the rejection ends with the new login', async () => {
    const { service, spawned, nextLogin } = world({ statuses: [SIGNED_IN_TEAM, SIGNED_IN_TEAM, SIGNED_IN_TEAM, OTHER_ACCOUNT, OTHER_ACCOUNT] })
    service.loginRejected(ROOT)
    assert.equal((await service.check(ROOT)).signIn.state, 'rejected')
    const pending = service.start(ROOT)
    await until(() => spawned.some(c => c.args[1] === 'logout'))
    const logout = spawned.find(c => c.args[1] === 'logout')
    assert.ok(logout, 'the app ran claude auth logout')
    assert.equal(logout.cwd, ROOT)
    // The login waits for the sign-out to end.
    await new Promise(r => setTimeout(r, 10))
    assert.equal(spawned.some(c => c.args[1] === 'login'), false)
    logout.answer('Successfully logged out.\n', 0)
    ;(await nextLogin()).answer('Login successful.\n', 0)
    assert.equal((await pending).outcome, 'signed-in')
    assert.deepEqual(kinds(spawned), ['auth status', 'auth status', 'auth status', 'auth logout', 'auth login', 'auth status'])
    assert.equal((await service.check(ROOT)).signIn.state, 'signed-in')
  })

  it('a finished login ends the rejection even when the check after it cannot tell (no second sign-out)', async () => {
    const { service, spawned, nextLogin } = world({ statuses: [SIGNED_IN_TEAM, SIGNED_IN_TEAM, 'not json', SIGNED_IN_TEAM] })
    service.loginRejected(ROOT)
    const pending = service.start(ROOT)
    await until(() => spawned.some(c => c.args[1] === 'logout'))
    spawned.find(c => c.args[1] === 'logout')!.answer('', 0)
    ;(await nextLogin()).answer('', 0)
    assert.equal((await pending).outcome, 'unverified')
    assert.equal((await service.check(ROOT)).signIn.state, 'signed-in')
  })

  it('an account the CLI does not name is never taken for the rejected one (no sign-out)', async () => {
    const unnamed = JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'team' })
    const { service, spawned } = world({ statuses: [unnamed] })
    service.loginRejected(ROOT)
    assert.equal((await service.check(ROOT)).signIn.state, 'signed-in')
    assert.equal((await service.start(ROOT)).outcome, 'signed-in')
    assert.equal(spawned.some(c => c.args[1] === 'logout'), false)
  })

  it('without a rejection, a signed-in member\'s press changes nothing (no sign-out)', async () => {
    const { service, spawned } = world({ statuses: [SIGNED_IN_TEAM] })
    assert.equal((await service.start(ROOT)).outcome, 'signed-in')
    assert.equal(spawned.some(c => c.args[1] === 'logout' || c.args[1] === 'login'), false)
  })

  it('a sign-out that does not end even after SIGKILL starts no login beside it', async () => {
    const { service, spawned } = world({ statuses: [SIGNED_IN_TEAM], logoutTimeoutMs: 10, deafLogout: true })
    service.loginRejected(ROOT)
    assert.equal((await service.start(ROOT)).outcome, 'timed-out')
    assert.equal(spawned.find(c => c.args[1] === 'logout')!.killed, 'SIGKILL')
    assert.equal(spawned.some(c => c.args[1] === 'login'), false)
  })

  it('やめる during the sign-out stops it and ends cancelled with no login started', async () => {
    const { service, spawned } = world({ statuses: [SIGNED_IN_TEAM] })
    service.loginRejected(ROOT)
    const pending = service.start(ROOT)
    await until(() => spawned.some(c => c.args[1] === 'logout'))
    assert.equal(service.cancel(), true)
    assert.equal(spawned.find(c => c.args[1] === 'logout')!.killed, 'SIGTERM')
    assert.equal((await pending).outcome, 'cancelled')
    assert.equal(spawned.some(c => c.args[1] === 'login'), false)
  })
})

describe('the chat\'s gate', () => {
  const installed: ClaudeCodeStatus = { available: true, authenticated: true, cliPath: '/x/claude', version: 'installed', error: null, checkedAt: 0 }
  it('stops the chat only for the CLI\'s plain signed-out; unknown and unsupported open it as before', () => {
    const ready = (signIn: { state: 'signed-in' | 'signed-out' | 'unknown' | 'rejected' }, signInSupported: boolean) => claudeCodeReady(withSignIn(installed, { signIn, signInSupported }))
    assert.equal(ready({ state: 'signed-in' }, true), true)
    assert.equal(ready({ state: 'unknown' }, true), true)
    assert.equal(ready({ state: 'unknown' }, false), true)
    assert.equal(ready({ state: 'signed-out' }, true), false)
    // A login Anthropic refuses: the gate asks to sign in again instead of opening a chat that fails every turn.
    assert.equal(ready({ state: 'rejected' }, true), false)
    assert.equal(claudeCodeReady(withSignIn({ ...installed, available: false }, { signIn: { state: 'signed-in' }, signInSupported: true })), false)
  })
})
