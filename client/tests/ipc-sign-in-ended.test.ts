// 「ログインが切れました」: main says a sign-in ended only when the server itself refused it, never because it could not be
// reached; and only the person the screen belongs to can go on with it (electron/features/auth/sign-in-ended.ts, ipc.ts).
import { test, after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { loadMain, SERVER_URL, type MainHarness } from './ipc-harness/main-harness.ts'
import { ASK_AGAIN_MS, createSignInEnded } from '../electron/features/auth/sign-in-ended.ts'
import { registerAuthIpc } from '../electron/features/auth/ipc.ts'
import type { IpcRegistrar } from '../electron/ipc/registrar.ts'
import { createSession } from '../electron/services/session.ts'
import { SIGN_IN_WORDS } from '../shared/sign-in-words.ts'

let h: MainHarness
before(async () => { h = await loadMain(); await h.startApp() })
after(() => h.shutdown())

const people: Record<string, { id: string; email: string; name: string }> = {
  'me@example.com': { id: 'u1', email: 'me@example.com', name: 'Me' },
  'other@example.com': { id: 'u2', email: 'other@example.com', name: 'Other' },
}
/** The cookies the server still knows. */
let live: Set<string>
let made = 0
const settle = () => new Promise(resolve => setTimeout(resolve, 20))
const told = () => h.renderer().sentOn('auth:ended').map(([ended]) => ended)
const signIn = (channel: string, email: string, password = 'right') => h.invoke<{ success: boolean; error?: string }>(channel, email, password, SERVER_URL)
const lastCookie = (path: string) => h.server.to(path).at(-1)?.headers.get('Cookie')

beforeEach(async () => {
  h.server.offline = false
  h.server.on('POST', '/api/auth/sign-out', { json: { success: true } })
  await h.invoke('auth:signOut')
  live = new Set()
  h.server.on('POST', '/api/auth/sign-in/email', req => {
    const { email, password } = JSON.parse(req.body!)
    if (password !== 'right') return { status: 401, json: { code: 'INVALID_EMAIL_OR_PASSWORD' } }
    const token = `${people[email].id}-${++made}.sig`
    live.add(token)
    return { json: { user: people[email] }, headers: { 'Set-Cookie': `better-auth.session_token=${token}; Path=/` } }
  })
  const known = (cookie: string | null) => [...live].find(t => cookie?.includes(t))
  h.server.on('GET', '/api/me', req => {
    const token = known(req.headers.get('Cookie'))
    return token ? { json: { success: true, data: Object.values(people).find(p => token.startsWith(p.id)) } } : { status: 401, json: {} }
  })
  h.server.on('GET', '/api/companies', req => (known(req.headers.get('Cookie')) ? { json: { success: true, data: [] } } : { status: 401, json: { error: 'x' } }))
  await signIn('auth:signIn', 'me@example.com')
  await h.invoke('auth:getSession')
  h.renderer().clearSent()
})

test('the server refuses the sign-in: said once, until the same person signs in again', async () => {
  live.clear()
  await h.invoke('api:getCompanies'); await settle()
  await h.invoke('api:getCompanies'); await settle()
  assert.deepEqual(told(), [true])
  assert.equal(await h.invoke('auth:isEnded'), true)

  assert.deepEqual(await signIn('auth:signInAgain', 'me@example.com', 'wrong'), { success: false, error: SIGN_IN_WORDS.wrong })
  assert.equal(await h.invoke('auth:isEnded'), true)
  assert.deepEqual(await signIn('auth:signInAgain', 'me@example.com'), { success: true })
  assert.deepEqual([told(), await h.invoke('auth:isEnded')], [[true, false], false])
  await h.invoke('api:getCompanies')
  assert.match(lastCookie('/api/companies')!, /u1-/)
})

test('another person cannot go on with the screen: their sign-in is not kept', async () => {
  live.clear()
  await h.invoke('api:getCompanies'); await settle()
  assert.deepEqual(await signIn('auth:signInAgain', 'other@example.com'), { success: false, error: SIGN_IN_WORDS.otherPerson })
  assert.equal(await h.invoke('auth:isEnded'), true)
  await h.invoke('api:getCompanies')
  assert.doesNotMatch(lastCookie('/api/companies')!, /u2-/)
  // Signed out: there is no screen to go on with, for anyone.
  await h.invoke('auth:signOut')
  assert.equal((await signIn('auth:signInAgain', 'me@example.com')).success, false)
})

test('not reached, or a failing server: nothing is said, and nobody is signed out', async () => {
  h.server.offline = true
  await h.invoke('api:getCompanies'); await settle()
  h.server.offline = false
  h.server.on('GET', '/api/companies', { status: 503, json: {} })
  await h.invoke('api:getCompanies'); await settle()
  assert.deepEqual([told(), await h.invoke('auth:isEnded')], [[], false])
  assert.equal((await h.invoke<{ success: boolean }>('auth:getSession')).success, true)
})

test('a refused call is asked about once: a sign-in the server still knows, or cannot be asked about, has not ended', async () => {
  const session = createSession()
  session.update(['a=1']); session.setUserId('u1')
  let clock = 1_000_000
  let answer: () => Response = () => new Response('{}')
  let asks = 0
  const said: boolean[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async () => { asks++; return answer() }) as typeof fetch
  try {
    const watch = createSignInEnded({ session, serverUrl: () => 'https://acb.example.com', tell: e => said.push(e), now: () => clock })
    // One pass of its own ran out: the sign-in is fine, and further refusals do not ask at once.
    await watch.refused('a=1'); await watch.refused('a=1')
    assert.deepEqual([asks, said], [1, []])
    clock += ASK_AGAIN_MS
    answer = () => { throw new TypeError('fetch failed') }
    await watch.refused('a=1')
    answer = () => new Response('{}', { status: 502 })
    await watch.refused('a=1')
    assert.deepEqual([asks, said, watch.ended()], [3, [], false])
    // Another call's cookies (an earlier sign-in's) say nothing of this one.
    clock += ASK_AGAIN_MS
    answer = () => new Response('{}', { status: 401 })
    await watch.refused('old=1')
    assert.equal(asks, 3)
    // Signed in anew while it was asked: the answer is about the one before.
    answer = () => { session.update(['b=2']); session.setUserId('u1'); return new Response('{}', { status: 401 }) }
    await watch.refused('a=1')
    assert.deepEqual([said, watch.ended()], [[], false])
    answer = () => new Response('{}', { status: 401 })
    await watch.refused('b=2')
    assert.deepEqual([said, watch.ended()], [[true], true])
  } finally { globalThis.fetch = real }
})

test('signing in without a sign-out first: what is kept for the person before is cleared for anyone else, not for them', async () => {
  const session = createSession()
  const handlers = new Map<string, (...args: unknown[]) => Promise<{ success: boolean }>>()
  let cleared = 0
  registerAuthIpc({ handle: (c: string, f: never) => handlers.set(c, f), on: () => {} } as unknown as IpcRegistrar, {
    session, serverUrl: () => SERVER_URL, onSignedOut: () => { cleared++ },
  })
  const go = async (channel: string, email: string) => {
    session.update(['old=1']); session.setUserId('u1'); cleared = 0
    const { success } = await handlers.get(channel)!({}, email, 'right', SERVER_URL)
    return { success, cleared }
  }
  h.server.on('POST', '/api/auth/sign-up/email', { json: { user: people['other@example.com'] }, headers: { 'Set-Cookie': 'better-auth.session_token=new.sig; Path=/' } })
  assert.deepEqual(await go('auth:signIn', 'me@example.com'), { success: true, cleared: 0 })
  assert.deepEqual(await go('auth:signInAgain', 'me@example.com'), { success: true, cleared: 0 })
  assert.deepEqual(await go('auth:signIn', 'other@example.com'), { success: true, cleared: 1 })
  assert.deepEqual(await go('auth:signUp', 'other@example.com'), { success: true, cleared: 1 })
  assert.deepEqual(await go('auth:signInAgain', 'other@example.com'), { success: false, cleared: 0 })
})
