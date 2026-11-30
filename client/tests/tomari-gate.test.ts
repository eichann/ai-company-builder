/**
 * Who sees とまり in stage 1 (とまり design §8-2; client/shared/tomari-gate.ts, electron/features/tomari/gate.ts). Guards:
 * - only the company's owner with 「気づき」 on: a member or an admin sees nothing of とまり, nor an owner with the switch
 *   off, nor anyone whose role cannot be read now;
 * - the conversation is not opened for anyone else (no id, so no turn of theirs is ever とまり's);
 * - the role is the server's answer for the member's own session, for this company;
 * - one 「とまりが変わった」 costs no request to read the role again while it is kept (a minute): the screen's reads after
 *   it (「頼んだこと」, the handed consultations) ask the gate, and a handed consultation writes とまり's file every minute;
 * - what is kept is never another session's: sign-in and sign-out forget it, an answer landing after that is dropped,
 *   nobody signed in is not shown, an unknown role is never kept (asked again, still not shown meanwhile), and a
 *   demotion shows within the minute.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore } from '../electron/features/tomari/store'
import { createTomariSession, tomariConversationId } from '../electron/features/tomari/session'
import { companyRoleFromServer, createTomariGate, ROLE_KEPT_MS } from '../electron/features/tomari/gate'
import { createTomariAsked } from '../electron/features/tomari/asked'
import { createTomariHandoffs } from '../electron/features/tomari/handoff'
import { registerTomariHandoffIpc } from '../electron/features/tomari/handoff-ipc'
import type { TomariGateRole } from '../shared/tomari-gate'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

function world(role: TomariGateRole | null | 'fails', insightsOn: boolean) {
  const root = makeTempDir('acb-tomari-gate-')
  roots.push(root)
  const gate = createTomariGate({
    role: async () => { if (role === 'fails') throw new Error('offline'); return role },
    insightsOn: () => insightsOn,
    userId: () => 'user_a',
  })
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => 'user_a', session: () => 'c', log: { warn: () => {} } })
  const session = createTomariSession({ store, userId: () => 'user_a', shown: c => gate.shown(c) })
  return { gate, session }
}

test('a member or an admin sees nothing of とまり, nor an owner with 「気づき」 off, nor an unknown role', async () => {
  for (const [role, on] of [['member', true], ['admin', true], ['owner', false], [null, true], ['fails', true]] as const) {
    const w = world(role, on)
    assert.equal(await w.gate.shown('co1'), false, `${role} / 気づき ${on}`)
    const opened = await w.session.open('co1')
    assert.equal(opened.offered, false, `${role} / 気づき ${on}: not opened`)
    assert.equal(w.session.isTomari(tomariConversationId('user_a', 'co1')), false, 'no id was issued')
  }
})

test('the company\'s owner with 「気づき」 on sees とまり', async () => {
  const w = world('owner', true)
  assert.equal(await w.gate.shown('co1'), true)
  const opened = await w.session.open('co1')
  assert.ok(opened.offered)
  assert.equal(w.session.isTomari(opened.conversationId), true)
})

test('the role is the server\'s answer for this company, with the member\'s session; signed out or refused is no role', async () => {
  const answer = { data: [{ id: 'co1', role: 'member' }, { id: 'co2', role: 'owner' }] }
  const asked: string[] = []
  const fetchImpl = (async (_url: string, init: { headers: Record<string, string> }) => {
    asked.push(init.headers.Cookie)
    return { ok: true, json: async () => answer }
  }) as unknown as typeof fetch
  assert.equal(await companyRoleFromServer('https://acb.example', ['s=1'], 'co1', fetchImpl), 'member')
  assert.equal(await companyRoleFromServer('https://acb.example', ['s=1'], 'co2', fetchImpl), 'owner')
  assert.equal(await companyRoleFromServer('https://acb.example', ['s=1'], 'co3', fetchImpl), null)
  assert.deepEqual(asked, ['s=1', 's=1', 's=1'])
  assert.equal(await companyRoleFromServer('https://acb.example', [], 'co2', fetchImpl), null, 'signed out: nothing asked')
  const refused = (async () => ({ ok: false, json: async () => answer })) as unknown as typeof fetch
  assert.equal(await companyRoleFromServer('https://acb.example', ['s=1'], 'co2', refused), null)
})

/** The gate as main.ts builds it, with a server that counts `GET /api/companies` and answers each user's roles. */
function counted(roles: Record<string, Record<string, string>>) {
  const root = makeTempDir('acb-tomari-gate-')
  roots.push(root)
  let clock = 1_000
  let signedIn: string | null = 'user_a'
  const requests: string[] = []
  const fetchImpl = (async (_url: string, init: { headers: Record<string, string> }) => {
    const user = init.headers.Cookie.slice('s='.length)
    requests.push(user)
    return { ok: true, json: async () => ({ data: Object.entries(roles[user] ?? {}).map(([id, role]) => ({ id, role })) }) }
  }) as unknown as typeof fetch
  const gate = createTomariGate({
    role: companyId => companyRoleFromServer('https://acb.example', signedIn ? [`s=${signedIn}`] : [], companyId, fetchImpl),
    insightsOn: () => true,
    userId: () => signedIn,
    now: () => clock,
  })
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => signedIn, session: () => 'c', log: { warn: () => {} } })
  const asked = createTomariAsked({ store, shown: c => gate.shown(c), conversationIdOf: () => null, consultationTitle: () => null })
  const handoffs = createTomariHandoffs({ store, starts: { start: () => 's1', cancel: () => {}, forget: () => {} }, log: { warn: () => {} } })
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  registerTomariHandoffIpc({ handle: (ch: string, fn: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(ch, fn) }, on: () => {} } as never, {
    handoffs, store, shown: c => gate.shown(c), fromMainWindow: () => true,
  })
  /** What the screen asks main after one 「とまりが変わった」 (useTomariAsked: 「頼んだこと」 and the handed consultations). */
  const changed = (companyId = 'co1') => Promise.all([asked.view(companyId), handlers.get('tomari:handedConsultations')!({}, companyId)])
  return {
    gate, requests, changed,
    tick: (ms: number) => { clock += ms },
    signIn: (user: string | null) => { signedIn = user; gate.forget() },
  }
}

test('a 「とまりが変わった」 reads the role from the server at most once a minute, not at each of the screen\'s reads', async () => {
  // Before (2026-11-30): two `GET /api/companies` for every change (one per read the screen makes after it).
  const w = counted({ user_a: { co1: 'owner' } })
  await w.changed()
  assert.equal(w.requests.length, 1, 'the first change: one read, shared by both questions')
  for (let i = 0; i < 13; i++) { w.tick(5_000); await w.changed() }
  assert.equal(w.requests.length, 2, 'thirteen more changes over 65 s: the kept role, read again once at the minute')
  assert.equal(await w.gate.shown('co1'), true)
  await w.changed('co2')
  assert.equal(w.requests.length, 3, 'another company is its own question')
})

test('sign-in and sign-out forget the role: another account is asked with its own session and sees nothing of the first\'s', async () => {
  const w = counted({ user_a: { co1: 'owner' }, user_b: { co1: 'member' } })
  assert.equal(await w.gate.shown('co1'), true)
  w.signIn(null)
  assert.equal(await w.gate.shown('co1'), false, 'nobody signed in: not shown')
  w.signIn('user_b')
  assert.equal(await w.gate.shown('co1'), false, 'user_b is a member')
  assert.deepEqual(w.requests, ['user_a', 'user_b'], 'nothing asked while signed out; user_b with their own session')
  w.signIn('user_a')
  assert.equal(await w.gate.shown('co1'), true)
  assert.deepEqual(w.requests, ['user_a', 'user_b', 'user_a'], 'signing in again reads again')
})

test('an answer that lands after a sign-in or sign-out is dropped, and is not kept', async () => {
  const releases: Array<(role: TomariGateRole | null) => void> = []
  let user: string | null = 'user_a'
  const gate = createTomariGate({
    role: () => new Promise(resolve => { releases.push(resolve) }),
    insightsOn: () => true,
    userId: () => user,
  })
  const pending = gate.shown('co1')
  user = 'user_b'
  gate.forget()
  const next = gate.shown('co1')
  assert.equal(releases.length, 2, 'user_b is asked on their own')
  releases[0]('owner')
  assert.equal(await pending, false, 'read for user_a, answered after user_b signed in')
  releases[1]('member')
  assert.equal(await next, false)
  const again = gate.shown('co1')
  assert.equal(releases.length, 2, 'user_b\'s own answer is kept')
  assert.equal(await again, false, 'and user_a\'s late owner answer was not')
})

test('the same account signing in again never takes the role read with the session before', async () => {
  const releases: Array<(role: TomariGateRole | null) => void> = []
  let user: string | null = 'user_a'
  const gate = createTomariGate({
    role: () => new Promise(resolve => { releases.push(resolve) }),
    insightsOn: () => true,
    userId: () => user,
  })
  const before = gate.shown('co1')
  // Signed in again as user_a (session.update clears the user, then auth:getSession sets it and forgets).
  user = null
  assert.equal(await Promise.race([before.then(() => 'settled'), Promise.resolve('waiting')]), 'waiting')
  releases[0]('owner')
  assert.equal(await before, false, 'answered while nobody was signed in: not shown')
  user = 'user_a'
  const pendingOld = gate.shown('co1')
  gate.forget()
  const fresh = gate.shown('co1')
  releases[1]('owner')
  assert.equal(await pendingOld, false, 'read with the session before the sign-in')
  releases[2]('member')
  assert.equal(await fresh, false, 'the new session\'s answer')
  assert.equal(await gate.shown('co1'), false, 'the late owner answer was never kept')
  assert.equal(releases.length, 3)
})

test('an unknown role is never kept: not shown while unknown, shown once the server answers', async () => {
  let role: TomariGateRole | null | 'fails' = 'fails'
  let asked = 0
  const gate = createTomariGate({
    role: async () => { asked++; if (role === 'fails') throw new Error('offline'); return role },
    insightsOn: () => true,
    userId: () => 'user_a',
    now: () => 0,
  })
  assert.equal(await gate.shown('co1'), false)
  role = null
  assert.equal(await gate.shown('co1'), false)
  role = 'owner'
  assert.equal(await gate.shown('co1'), true)
  assert.equal(asked, 3, 'each unknown answer was asked again')
})

test('a server that never answers holds the shared read only until its timeout: then not shown, and asked again', async () => {
  let asked = 0
  const hanging = ((_url: string, init: { signal?: AbortSignal }) => {
    asked++
    return new Promise((_resolve, reject) => { init.signal?.addEventListener('abort', () => reject(init.signal!.reason)) })
  }) as unknown as typeof fetch
  const gate = createTomariGate({
    role: companyId => companyRoleFromServer('https://acb.example', ['s=1'], companyId, hanging, 20),
    insightsOn: () => true,
    userId: () => 'user_a',
  })
  // AbortSignal.timeout's timer does not hold the event loop open (the app's does stay open).
  const alive = setTimeout(() => {}, 5_000)
  try {
    assert.deepEqual(await Promise.all([gate.shown('co1'), gate.shown('co1')]), [false, false])
    assert.equal(await gate.shown('co1'), false)
  } finally { clearTimeout(alive) }
  assert.equal(asked, 2, 'the two questions shared one read; after the timeout the next one reads again')
})

test('a demotion shows within the minute', async () => {
  const roles = { user_a: { co1: 'owner' } }
  const w = counted(roles)
  assert.equal(await w.gate.shown('co1'), true)
  roles.user_a.co1 = 'admin'
  w.tick(ROLE_KEPT_MS - 1)
  assert.equal(await w.gate.shown('co1'), true, 'still the kept answer')
  w.tick(1)
  assert.equal(await w.gate.shown('co1'), false, 'read again after a minute: an admin sees nothing of とまり')
})
