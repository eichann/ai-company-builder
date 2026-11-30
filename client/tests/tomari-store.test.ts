/**
 * とまり's own file on this PC (とまり design 2026-11-30 §4-1, T2; electron/features/tomari/store.ts,
 * client/shared/tomari-file.ts). Guards:
 * - another account on this PC, another company, or nobody signed in never reads or writes this member's とまり;
 * - records are kept by id only: a title put into a request, a relay or a memo line never reaches the disk, also one
 *   written into the file by hand is gone after the next save;
 * - a file cut short (a crash, a bad edit) is kept aside and never saved over; its backup is used, or とまり starts
 *   empty and says so;
 * - a file that cannot be read for another reason is left untouched and nothing is written;
 * - a newer app's file is never written; unknown top-level keys of this version's file survive a save;
 * - nothing is written outside <dir>/<userId>/<companyId>/ (not the consultations' chat-history: older apps never see it);
 * - what was under way when the app stopped does not go on by itself after a restart (saved at once);
 * - two windows: changes through main never lose each other's; a change from an older view is refused; a file changed
 *   underneath is read again, not saved over with the stale copy;
 * - a request's `since` stays while its state stays (② あなたの番 waiting time) and restarts when it changes.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore, type TomariRequestPut } from '../electron/features/tomari/store'
import type { TomariMessage } from '../shared/tomari-file'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

function world(opts: { user?: string | null; now?: () => number } = {}) {
  const root = makeTempDir('acb-tomari-store-')
  roots.push(root)
  const dir = path.join(root, 'tomari')
  let user: string | null = opts.user === undefined ? 'user_a' : opts.user
  let clock = 1_000
  const make = () => createTomariStore({ dir: () => dir, userId: () => user, now: opts.now ?? (() => clock), log: { warn: () => {} } })
  return {
    root, dir, make,
    store: make(),
    signIn: (u: string | null) => { user = u },
    tick: (ms: number) => { clock += ms },
    stateFile: (u = 'user_a', c = 'co1') => path.join(dir, u, c, 'state.json'),
    conversationFile: (u = 'user_a', c = 'co1') => path.join(dir, u, c, 'conversation.json'),
  }
}

const request = (over: Partial<TomariRequestPut> = {}): TomariRequestPut => ({
  id: 'req1', askedAt: 1, messageId: 'm1', handoff: null, recordIds: ['task-abc123'], state: 'working', ...over,
})
const message = (id: string, content = 'こんにちは'): TomariMessage => ({ id, role: 'user', content, timestamp: '2026-11-30T10:00:00.000Z' })

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(d => d.isFile()).map(d => path.relative(dir, path.join(d.parentPath, d.name))).sort()
}

test('another account, another company or nobody signed in never reads or writes this member\'s とまり', () => {
  const w = world()
  assert.equal(w.store.appendMessage('co1', message('m1')), true)
  assert.equal(w.store.putRequest('co1', request()), true)
  w.signIn('user_b')
  assert.deepEqual(w.store.read('co1')?.messages, [])
  assert.deepEqual(w.store.read('co1')?.state.requests, [])
  w.signIn('user_a')
  assert.deepEqual(w.store.read('co2')?.messages, [])
  assert.equal(w.store.read('co1')?.messages.length, 1)
  w.signIn(null)
  assert.equal(w.store.read('co1'), null)
  assert.equal(w.store.appendMessage('co1', message('m2')), false)
  // An id that would leave the folder is refused, not resolved.
  w.signIn('user_a')
  assert.equal(w.store.read('../co1'), null)
  assert.equal(w.store.appendMessage('..', message('m3')), false)
  assert.deepEqual(filesUnder(w.dir), ['user_a/co1/conversation.json', 'user_a/co1/state.json'])
})

test('records are kept by id only: no title reaches the disk', () => {
  const w = world()
  assert.equal(w.store.putRequest('co1', { ...request(), title: '新TMの見積もり', handoff: { sessionId: 's1', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: null, title: '見積もりの相談' } } as never), true)
  assert.equal(w.store.putRelay('co1', { id: 'rel1', requestId: 'req1', targetSessionId: 's1', delivery: 'pending', text: '金額は税込で' } as never), true)
  const v = w.store.read('co1')!
  assert.equal(w.store.setMemo('co1', [{ id: 'l1', text: '見積もりは税込で出す', recordIds: ['task-abc123'], title: '新TM' } as never], 'm1', v.revision), true)
  const disk = fs.readFileSync(w.stateFile(), 'utf8')
  for (const name of ['新TMの見積もり', '見積もりの相談', '金額は税込で', '新TM"', 'title', 'text":"金額']) assert.equal(disk.includes(name), false, name)
  // A title written into the file by hand does not survive the next save.
  const raw = JSON.parse(disk)
  raw.requests[0].title = '手で書いた件名'
  fs.writeFileSync(w.stateFile(), JSON.stringify(raw))
  assert.equal(w.store.putRequest('co1', request({ state: 'result' })), true)
  assert.equal(fs.readFileSync(w.stateFile(), 'utf8').includes('手で書いた件名'), false)
  // A request naming something that is not a record id is refused.
  assert.equal(w.store.putRequest('co1', request({ id: 'req2', recordIds: ['新TMの見積もり'] })), false)
})

test('a file cut short is kept aside, never saved over; its backup is used', () => {
  const w = world()
  w.store.putRequest('co1', request({ id: 'req1' }))
  w.store.putRequest('co1', request({ id: 'req2' }))
  const cut = fs.readFileSync(w.stateFile(), 'utf8').slice(0, 40)
  fs.writeFileSync(w.stateFile(), cut)
  const v = w.make().read('co1')!
  assert.equal(v.health, 'restored')
  assert.deepEqual(v.state.requests.map(r => r.id), ['req1'])
  const broken = fs.readdirSync(path.dirname(w.stateFile())).filter(n => n.startsWith('state.json.broken-'))
  assert.equal(broken.length, 1)
  assert.equal(fs.readFileSync(path.join(path.dirname(w.stateFile()), broken[0]), 'utf8'), cut)
  // The restored copy is in place on disk.
  assert.deepEqual(JSON.parse(fs.readFileSync(w.stateFile(), 'utf8')).requests.map((r: { id: string }) => r.id), ['req1'])
})

test('with no good backup とまり starts empty and says so; the broken file stays', () => {
  const w = world()
  fs.mkdirSync(path.dirname(w.conversationFile()), { recursive: true })
  fs.writeFileSync(w.conversationFile(), '{"version":1,"messages":[{"id":"m1","role":"user","content":"途中')
  const s = w.make()
  const v = s.read('co1')!
  assert.equal(v.health, 'unreadable')
  assert.deepEqual(v.messages, [])
  assert.equal(s.appendMessage('co1', message('m2')), true)
  const names = fs.readdirSync(path.dirname(w.conversationFile()))
  assert.equal(names.filter(n => n.startsWith('conversation.json.broken-')).length, 1)
})

test('a file that cannot be read for another reason is left alone and nothing is written', () => {
  const w = world()
  // A folder where the file should be: reading fails with EISDIR, not "not JSON".
  fs.mkdirSync(w.stateFile(), { recursive: true })
  const s = w.make()
  assert.equal(s.read('co1'), null)
  assert.equal(s.putRequest('co1', request()), false)
  assert.equal(fs.statSync(w.stateFile()).isDirectory(), true)
  assert.deepEqual(fs.readdirSync(path.dirname(w.stateFile())).filter(n => n.includes('broken')), [])
})

test('a newer app\'s file is read but never written; unknown keys of this version survive', () => {
  const w = world()
  w.store.putRequest('co1', request())
  const raw = JSON.parse(fs.readFileSync(w.stateFile(), 'utf8'))
  fs.writeFileSync(w.stateFile(), JSON.stringify({ ...raw, laterKey: { keep: true } }))
  assert.equal(w.store.putRequest('co1', request({ id: 'req2' })), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(w.stateFile(), 'utf8')).laterKey, { keep: true })

  const newer = JSON.stringify({ ...raw, version: 2, requests: [...raw.requests, { id: 'req9', shapeOfLater: 1 }] })
  fs.writeFileSync(w.stateFile(), newer)
  const s = w.make()
  const v = s.read('co1')!
  assert.equal(v.readOnly, true)
  assert.deepEqual(v.state.requests.map(r => r.id), ['req1'])
  assert.equal(s.putRequest('co1', request({ id: 'req3' })), false)
  assert.equal(s.setLastClosed('co1'), false)
  assert.equal(fs.readFileSync(w.stateFile(), 'utf8'), newer)
})

test('after a restart nothing under way goes on by itself, and that is saved at once', () => {
  const w = world()
  w.store.putRequest('co1', request({ handoff: { sessionId: 's1', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: 5 } }))
  w.store.putRelay('co1', { id: 'rel1', requestId: 'req1', targetSessionId: 's2', delivery: 'sending' })
  w.store.putRelay('co1', { id: 'rel2', requestId: 'req1', targetSessionId: 's2', delivery: 'pending' })
  // In the same run, what main put stays as put.
  assert.equal(w.store.read('co1')?.state.requests[0].handoff?.status, 'working')
  const next = w.make().read('co1')!
  assert.equal(next.state.requests[0].handoff?.status, 'interrupted')
  assert.deepEqual(next.state.relays.map(r => r.delivery), ['unsure', 'failed'])
  const disk = JSON.parse(fs.readFileSync(w.stateFile(), 'utf8'))
  assert.equal(disk.requests[0].handoff.status, 'interrupted')
  assert.deepEqual(disk.relays.map((r: { delivery: string }) => r.delivery), ['unsure', 'failed'])
})

test('two windows: no change is lost, an older view is refused, a file changed underneath is read again', () => {
  const w = world()
  const seen = w.store.read('co1')!
  // Window 1 and window 2 each change something through main.
  assert.equal(w.store.putRequest('co1', request({ id: 'req1' })), true)
  assert.equal(w.store.putRelay('co1', { id: 'rel1', requestId: null, targetSessionId: 's1', delivery: 'pending' }), true)
  assert.equal(w.store.appendMessage('co1', message('m1')), true)
  const v = w.store.read('co1')!
  assert.deepEqual([v.state.requests.length, v.state.relays.length, v.messages.length], [1, 1, 1])
  // A memo made from the view before those changes is refused (it would undo what it did not see).
  assert.equal(w.store.setMemo('co1', [], null, seen.revision), false)
  assert.equal(w.store.removeMessages('co1', ['m1'], seen.revision), false)
  assert.equal(w.store.removeMessages('co1', ['m1'], v.revision), true)
  // The same message twice is refused.
  assert.equal(w.store.appendMessage('co1', message('m2')), true)
  assert.equal(w.store.appendMessage('co1', message('m2')), false)

  // Changed underneath (another copy of the app over the same folder): read again before the next change.
  const other = w.make()
  w.tick(10)
  assert.equal(other.putRequest('co1', request({ id: 'req-other' })), true)
  assert.equal(w.store.putRequest('co1', request({ id: 'req2' })), true)
  assert.deepEqual(w.store.read('co1')!.state.requests.map(r => r.id), ['req1', 'req-other', 'req2'])
})

test('a request\'s since stays while its state stays and restarts when it changes', () => {
  const w = world()
  w.store.putRequest('co1', request({ state: 'yourTurn' }))
  w.tick(60_000)
  w.store.putRequest('co1', request({ state: 'yourTurn', recordIds: [] }))
  assert.equal(w.store.read('co1')!.state.requests[0].since, 1_000)
  w.tick(60_000)
  w.store.putRequest('co1', request({ state: 'working' }))
  assert.equal(w.store.read('co1')!.state.requests[0].since, 121_000)
})

test('⑥ 「とまりから」 comes from とまり\'s file; 全部忘れる clears it but keeps when the app was closed', () => {
  const w = world()
  w.store.putRequest('co1', request({ handoff: { sessionId: 's1', status: 'finished', resultSeen: false, startedAt: 1, lastMoveAt: null } }))
  w.store.setLastClosed('co1')
  w.store.appendMessage('co1', message('m1'))
  assert.equal(w.store.startedByTomari('co1', 's1'), true)
  assert.equal(w.store.startedByTomari('co1', 's2'), false)
  assert.equal(w.store.forgetAll('co1', w.store.read('co1')!.revision), true)
  const v = w.store.read('co1')!
  assert.deepEqual([v.state.requests, v.messages, v.state.lastClosedAt], [[], [], 1_000])
  assert.equal(w.store.startedByTomari('co1', 's1'), false)
})

test('a newer app\'s file this version cannot decode is left exactly as it is', () => {
  const w = world()
  w.store.putRequest('co1', request())
  const newer = JSON.stringify({ version: 3, requests: { byId: {} }, memo: 'a newer shape' })
  fs.writeFileSync(w.stateFile(), newer)
  const s = w.make()
  const v = s.read('co1')!
  assert.equal(v.readOnly, true)
  assert.deepEqual(v.state.requests, [])
  assert.equal(s.putRequest('co1', request({ id: 'req2' })), false)
  assert.equal(fs.readFileSync(w.stateFile(), 'utf8'), newer)
  assert.deepEqual(fs.readdirSync(path.dirname(w.stateFile())).filter(n => n.includes('broken')), [])
})

test('全部忘れる leaves nothing to recover, and changes nothing when either file is a newer app\'s', () => {
  const w = world()
  w.store.putRequest('co1', request())
  w.store.appendMessage('co1', message('m1', '忘れてほしいこと'))
  w.store.appendMessage('co1', message('m2'))
  fs.writeFileSync(`${w.stateFile()}.broken-5`, '{"requests":[{"id":"req1"')
  assert.equal(w.store.forgetAll('co1', w.store.read('co1')!.revision), true)
  const folder = path.dirname(w.stateFile())
  assert.deepEqual(fs.readdirSync(folder).sort(), ['conversation.json', 'state.json'])
  // Even if the cleared file breaks later, nothing forgotten comes back.
  fs.writeFileSync(w.conversationFile(), '{')
  assert.deepEqual(w.make().read('co1')!.messages, [])

  const x = world()
  x.store.putRequest('co1', request())
  const newerConversation = JSON.stringify({ version: 2, messages: [] })
  fs.writeFileSync(x.conversationFile(), newerConversation)
  const s = x.make()
  const before = fs.readFileSync(x.stateFile(), 'utf8')
  assert.equal(s.forgetAll('co1', s.read('co1')!.revision), false)
  assert.equal(fs.readFileSync(x.stateFile(), 'utf8'), before)
  assert.equal(s.read('co1')!.state.requests.length, 1)
})
