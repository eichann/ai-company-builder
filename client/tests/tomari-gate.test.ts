/**
 * Who sees とまり in stage 1 (とまり design §8-2; client/shared/tomari-gate.ts, electron/features/tomari/gate.ts). Guards:
 * - only the company's owner with 「気づき」 on: a member or an admin sees nothing of とまり, nor an owner with the switch
 *   off, nor anyone whose role cannot be read now;
 * - the conversation is not opened for anyone else (no id, so no turn of theirs is ever とまり's);
 * - the role is the server's answer for the member's own session, for this company.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore } from '../electron/features/tomari/store'
import { createTomariSession, tomariConversationId } from '../electron/features/tomari/session'
import { companyRoleFromServer, createTomariGate } from '../electron/features/tomari/gate'
import type { TomariGateRole } from '../shared/tomari-gate'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

function world(role: TomariGateRole | null | 'fails', insightsOn: boolean) {
  const root = makeTempDir('acb-tomari-gate-')
  roots.push(root)
  const gate = createTomariGate({
    role: async () => { if (role === 'fails') throw new Error('offline'); return role },
    insightsOn: () => insightsOn,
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
