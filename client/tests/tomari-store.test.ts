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
 * - a request's `since` stays while its state stays (② あなたの番 waiting time) and restarts when it changes;
 * - a request's state is decided from its facts only (T1's `tomariRefreshed`), on a put, a relay, a refresh and the
 *   start after a close: a state a caller slips in is never saved, a cut-off handoff is 止まりました from the restart;
 * - work started for one person × company (`forSignedIn`) never reads or writes once the sign-in changed: not the
 *   next person's file, not after the same person signed in again.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore, type TomariRequestPut } from '../electron/features/tomari/store'
import type { TomariMessage } from '../shared/tomari-file'
import { slashed } from '../../shared/testing/paths'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

function world(opts: { user?: string | null; now?: () => number } = {}) {
  const root = makeTempDir('acb-tomari-store-')
  roots.push(root)
  const dir = path.join(root, 'tomari')
  let user: string | null = opts.user === undefined ? 'user_a' : opts.user
  // As services/session.ts: a new cookie array on every sign-in.
  let session: string[] = [`cookie-${user}`]
  let clock = 1_000
  let stopped = false
  const make = () => createTomariStore({
    dir: () => dir, userId: () => user, session: () => session, aiStopped: () => stopped,
    now: opts.now ?? (() => clock), log: { warn: () => {} },
  })
  return {
    root, dir, make,
    store: make(),
    signIn: (u: string | null) => { user = u; session = [`cookie-${u}`] },
    stopAi: (on: boolean) => { stopped = on },
    tick: (ms: number) => { clock += ms },
    stateFile: (u = 'user_a', c = 'co1') => path.join(dir, u, c, 'state.json'),
    conversationFile: (u = 'user_a', c = 'co1') => path.join(dir, u, c, 'conversation.json'),
  }
}

const request = (over: Partial<TomariRequestPut> = {}): TomariRequestPut => ({
  id: 'req1', askedAt: 1, messageId: 'm1', handoff: null, records: [{ id: 'task-abc123', status: 'othersTurn' }], unpressedCards: 0, ...over,
})
const working = { sessionId: 's1', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: 5 } as const
const message = (id: string, content = 'こんにちは'): TomariMessage => ({ id, role: 'user', content, timestamp: '2026-11-30T10:00:00.000Z' })

const pick = (r: { state: string; since: number }) => ({ state: r.state, since: r.since })

function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter(d => d.isFile()).map(d => slashed(path.relative(dir, path.join(d.parentPath, d.name)))).sort()
}

test('another account, another company or nobody signed in never reads or writes this member\'s とまり', () => {
  const w = world()
  assert.equal(w.store.forSignedIn('co1')!.appendMessage(message('m1')), true)
  assert.equal(w.store.forSignedIn('co1')!.putRequest(request()), true)
  w.signIn('user_b')
  assert.deepEqual(w.store.read('co1')?.messages, [])
  assert.deepEqual(w.store.read('co1')?.state.requests, [])
  w.signIn('user_a')
  assert.deepEqual(w.store.read('co2')?.messages, [])
  assert.equal(w.store.read('co1')?.messages.length, 1)
  w.signIn(null)
  assert.equal(w.store.read('co1'), null)
  assert.equal(w.store.forSignedIn('co1'), null)
  // An id that would leave the folder is refused, not resolved.
  w.signIn('user_a')
  assert.equal(w.store.read('../co1'), null)
  assert.equal(w.store.forSignedIn('..'), null)
  assert.deepEqual(filesUnder(w.dir), ['user_a/co1/conversation.json', 'user_a/co1/state.json'])
})

test('records are kept by id only: no title reaches the disk', () => {
  const w = world()
  assert.equal(w.store.forSignedIn('co1')!.putRequest({ ...request(), title: '新TMの見積もり', handoff: { sessionId: 's1', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: null, title: '見積もりの相談' } } as never), true)
  assert.equal(w.store.forSignedIn('co1')!.putRelay({ id: 'rel1', requestId: 'req1', targetSessionId: 's1', delivery: 'pending', text: '金額は税込で' } as never), true)
  const v = w.store.read('co1')!
  assert.equal(w.store.forSignedIn('co1')!.setMemo([{ id: 'l1', text: '見積もりは税込で出す', recordIds: ['task-abc123'], title: '新TM' } as never], 'm1', v.revision), true)
  const disk = fs.readFileSync(w.stateFile(), 'utf8')
  for (const name of ['新TMの見積もり', '見積もりの相談', '金額は税込で', '新TM"', 'title', 'text":"金額']) assert.equal(disk.includes(name), false, name)
  // A title written into the file by hand does not survive the next save.
  const raw = JSON.parse(disk)
  raw.requests[0].title = '手で書いた件名'
  fs.writeFileSync(w.stateFile(), JSON.stringify(raw))
  assert.equal(w.store.forSignedIn('co1')!.putRequest(request({ unpressedCards: 1 })), true)
  assert.equal(fs.readFileSync(w.stateFile(), 'utf8').includes('手で書いた件名'), false)
  // A request naming something that is not a record id is refused.
  assert.equal(w.store.forSignedIn('co1')!.putRequest(request({ id: 'req2', records: [{ id: '新TMの見積もり', status: 'closed' }] })), false)
})

test('a file cut short is kept aside, never saved over; its backup is used', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request({ id: 'req1' }))
  w.store.forSignedIn('co1')!.putRequest(request({ id: 'req2' }))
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
  assert.equal(s.forSignedIn('co1')!.appendMessage(message('m2')), true)
  const names = fs.readdirSync(path.dirname(w.conversationFile()))
  assert.equal(names.filter(n => n.startsWith('conversation.json.broken-')).length, 1)
})

test('a file that cannot be read for another reason is left alone and nothing is written', () => {
  const w = world()
  // A folder where the file should be: reading fails with EISDIR, not "not JSON".
  fs.mkdirSync(w.stateFile(), { recursive: true })
  const s = w.make()
  assert.equal(s.read('co1'), null)
  assert.equal(s.forSignedIn('co1')!.putRequest(request()), false)
  assert.equal(fs.statSync(w.stateFile()).isDirectory(), true)
  assert.deepEqual(fs.readdirSync(path.dirname(w.stateFile())).filter(n => n.includes('broken')), [])
})

test('a newer app\'s file is read but never written; unknown keys of this version survive', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request())
  const raw = JSON.parse(fs.readFileSync(w.stateFile(), 'utf8'))
  fs.writeFileSync(w.stateFile(), JSON.stringify({ ...raw, laterKey: { keep: true } }))
  assert.equal(w.store.forSignedIn('co1')!.putRequest(request({ id: 'req2' })), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(w.stateFile(), 'utf8')).laterKey, { keep: true })

  const newer = JSON.stringify({ ...raw, version: 2, requests: [...raw.requests, { id: 'req9', shapeOfLater: 1 }] })
  fs.writeFileSync(w.stateFile(), newer)
  const s = w.make()
  const v = s.read('co1')!
  assert.equal(v.readOnly, true)
  assert.deepEqual(v.state.requests.map(r => r.id), ['req1'])
  assert.equal(s.forSignedIn('co1')!.putRequest(request({ id: 'req3' })), false)
  assert.equal(s.forSignedIn('co1')!.setLastClosed(), false)
  assert.equal(fs.readFileSync(w.stateFile(), 'utf8'), newer)
})

test('after a restart nothing under way goes on by itself, and that is saved at once', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request({ handoff: working }))
  w.store.forSignedIn('co1')!.putRelay({ id: 'rel1', requestId: 'req1', targetSessionId: 's2', delivery: 'sending' })
  w.store.forSignedIn('co1')!.putRelay({ id: 'rel2', requestId: 'req1', targetSessionId: 's2', delivery: 'pending' })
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
  assert.equal(w.store.forSignedIn('co1')!.putRequest(request({ id: 'req1' })), true)
  assert.equal(w.store.forSignedIn('co1')!.putRelay({ id: 'rel1', requestId: null, targetSessionId: 's1', delivery: 'pending' }), true)
  assert.equal(w.store.forSignedIn('co1')!.appendMessage(message('m1')), true)
  const v = w.store.read('co1')!
  assert.deepEqual([v.state.requests.length, v.state.relays.length, v.messages.length], [1, 1, 1])
  // A memo made from the view before those changes is refused (it would undo what it did not see).
  assert.equal(w.store.forSignedIn('co1')!.setMemo([], null, seen.revision), false)
  assert.equal(w.store.forSignedIn('co1')!.removeMessages(['m1'], seen.revision), false)
  assert.equal(w.store.forSignedIn('co1')!.removeMessages(['m1'], v.revision), true)
  // The same message twice is refused.
  assert.equal(w.store.forSignedIn('co1')!.appendMessage(message('m2')), true)
  assert.equal(w.store.forSignedIn('co1')!.appendMessage(message('m2')), false)

  // Changed underneath (another copy of the app over the same folder): read again before the next change.
  const other = w.make()
  w.tick(10)
  assert.equal(other.forSignedIn('co1')!.putRequest(request({ id: 'req-other' })), true)
  assert.equal(w.store.forSignedIn('co1')!.putRequest(request({ id: 'req2' })), true)
  assert.deepEqual(w.store.read('co1')!.state.requests.map(r => r.id), ['req1', 'req-other', 'req2'])
})

test('a request\'s since stays while its state stays and restarts when it changes', () => {
  const w = world()
  const t = w.store.forSignedIn('co1')!
  t.putRequest(request({ unpressedCards: 1 }))
  w.tick(60_000)
  t.putRequest(request({ records: [{ id: 'task-abc123', status: 'yourTurn' }] }))
  assert.equal(w.store.read('co1')!.state.requests[0].state, 'yourTurn')
  assert.equal(w.store.read('co1')!.state.requests[0].since, 1_000)
  w.tick(60_000)
  t.putRequest(request({ handoff: working }))
  assert.equal(w.store.read('co1')!.state.requests[0].since, 121_000)
})

test('a request\'s state comes from its facts only: a state a caller slips in is never saved', () => {
  const w = world()
  const t = w.store.forSignedIn('co1')!
  // 済みました offered with a card still unpressed: the member's turn, whatever the caller said.
  assert.equal(t.putRequest({ ...request({ unpressedCards: 1 }), state: 'done', since: 0 } as never), true)
  assert.deepEqual(pick(w.store.read('co1')!.state.requests[0]), { state: 'yourTurn', since: 1_000 })
  assert.equal(JSON.parse(fs.readFileSync(w.stateFile(), 'utf8')).requests[0].state, 'yourTurn')
  // Every record closed and nothing else open: 済みました, decided by the store.
  t.putRequest({ ...request({ records: [{ id: 'task-abc123', status: 'closed' }] }), state: 'working' } as never)
  assert.equal(w.store.read('co1')!.state.requests[0].state, 'done')
  // Words passed on for it are facts of its state too: the request follows a relay.
  t.putRelay({ id: 'rel1', requestId: 'req1', targetSessionId: 's2', delivery: 'pending' })
  assert.equal(w.store.read('co1')!.state.requests[0].state, 'waiting')
  t.putRelay({ id: 'rel1', requestId: 'req1', targetSessionId: 's2', delivery: 'failed' })
  assert.equal(w.store.read('co1')!.state.requests[0].state, 'stopped')
  // The AI stopped by an admin is the app's answer, applied when asked to decide again.
  t.putRequest(request({ id: 'req2', handoff: working }))
  assert.equal(w.store.read('co1')!.state.requests[1].state, 'working')
  w.stopAi(true)
  assert.equal(t.refresh(), true)
  assert.equal(w.store.read('co1')!.state.requests[1].state, 'stopped')
  // A repeated record id is refused (each record has one state).
  assert.equal(t.putRequest(request({ id: 'req3', records: [{ id: 'task-abc123', status: 'closed' }, { id: 'task-abc123', status: 'yourTurn' }] })), false)
})

test('after a restart a request whose handoff was cut off is 止まりました, from the restart', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request({ handoff: working }))
  w.store.forSignedIn('co1')!.putRequest(request({ id: 'req2', handoff: { ...working, sessionId: 's2', status: 'queued' } }))
  assert.deepEqual(w.store.read('co1')!.state.requests.map(pick), [{ state: 'working', since: 1_000 }, { state: 'waiting', since: 1_000 }])
  w.tick(3_600_000)
  const next = w.make().read('co1')!
  assert.deepEqual(next.state.requests.map(pick), [{ state: 'stopped', since: 3_601_000 }, { state: 'stopped', since: 3_601_000 }])
  assert.deepEqual(JSON.parse(fs.readFileSync(w.stateFile(), 'utf8')).requests.map(pick), next.state.requests.map(pick))
})

test('a state written into the file by hand is decided again from its facts at the next start', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request())
  const raw = JSON.parse(fs.readFileSync(w.stateFile(), 'utf8'))
  raw.requests[0].state = 'done'
  fs.writeFileSync(w.stateFile(), JSON.stringify(raw))
  assert.equal(w.make().read('co1')!.state.requests[0].state, 'waiting')
})

test('a newer app\'s file is shown as that app decided: never decided again from what this version reads', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request({ records: [{ id: 'task-abc123', status: 'closed' }], handoff: working }))
  const raw = JSON.parse(fs.readFileSync(w.stateFile(), 'utf8'))
  // A newer app stopped it for a reason this version cannot read; by the facts this version knows it would be done.
  raw.version = 2
  raw.requests[0].state = 'stopped'
  raw.requests[0].handoff.status = 'finished'
  raw.requests[0].handoff.resultSeen = true
  fs.writeFileSync(w.stateFile(), JSON.stringify(raw))
  const v = w.make().read('co1')!
  assert.equal(v.readOnly, true)
  assert.equal(v.state.requests[0].state, 'stopped')
})

test('a file changed underneath in the same run is shown as its facts give', () => {
  const w = world()
  const t = w.store.forSignedIn('co1')!
  t.putRequest(request())
  const raw = JSON.parse(fs.readFileSync(w.stateFile(), 'utf8'))
  raw.requests[0].state = 'done'
  raw.requests[0].since = 7
  fs.writeFileSync(w.stateFile(), JSON.stringify(raw))
  w.tick(10)
  assert.equal(w.store.read('co1')!.state.requests[0].state, 'waiting')
})

test('a view from before a failed save stays older: its change is refused afterwards', () => {
  const w = world()
  const t = w.store.forSignedIn('co1')!
  const early = t.read()!
  assert.equal(t.appendMessage(message('m1')), true)
  // The next save fails (its backup's place is taken by a folder): the cached copy is dropped.
  fs.mkdirSync(path.join(`${w.conversationFile()}.bak`, 'x'), { recursive: true })
  assert.equal(t.appendMessage(message('m2')), false)
  fs.rmSync(`${w.conversationFile()}.bak`, { recursive: true })
  assert.equal(t.removeMessages(['m1'], early.revision), false)
  assert.deepEqual(t.read()!.messages.map(m => m.id), ['m1'])
})

test('work started for one person never writes into the next person\'s file, nor after a new sign-in', () => {
  const w = world()
  const forA = w.store.forSignedIn('co1')!
  assert.equal(forA.putRequest(request()), true)
  const seenByA = forA.read()!.revision
  // B signs in on this PC while A's work is still going; it finishes and tries to write.
  w.signIn('user_b')
  w.store.forSignedIn('co1')!.appendMessage(message('b1'))
  const bFiles = () => filesUnder(path.join(w.dir, 'user_b')).map(f => [f, fs.readFileSync(path.join(w.dir, 'user_b', f), 'utf8')])
  const bBefore = bFiles()
  assert.equal(forA.putRequest(request({ handoff: { ...working, status: 'finished' } })), false)
  assert.equal(forA.putRelay({ id: 'rel1', requestId: 'req1', targetSessionId: 's1', delivery: 'pending' }), false)
  assert.equal(forA.appendMessage(message('a2')), false)
  assert.equal(forA.setLastClosed(), false)
  assert.equal(forA.refresh(), false)
  assert.equal(forA.read(), null)
  assert.equal(forA.forgetAll(seenByA), false)
  assert.deepEqual(bFiles(), bBefore)
  // B's とまり has none of A's requests.
  assert.equal(w.store.forSignedIn('co1')!.read()!.state.requests.length, 0)
  // A signs out and in again: a new sign-in, so the old handle still refuses; a new one writes.
  w.signIn('user_a')
  assert.equal(forA.putRequest(request({ id: 'req2' })), false)
  assert.equal(w.store.forSignedIn('co1')!.putRequest(request({ id: 'req2' })), true)
  // A's own file kept what A had (全部忘れる from the old handle did nothing).
  assert.deepEqual(w.store.read('co1')!.state.requests.map(r => r.id), ['req1', 'req2'])
})

test('⑥ 「とまりから」 comes from とまり\'s file; 全部忘れる clears it but keeps when the app was closed', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request({ handoff: { sessionId: 's1', status: 'finished', resultSeen: false, startedAt: 1, lastMoveAt: null } }))
  w.store.forSignedIn('co1')!.setLastClosed()
  w.store.forSignedIn('co1')!.appendMessage(message('m1'))
  assert.equal(w.store.startedByTomari('co1', 's1'), true)
  assert.equal(w.store.startedByTomari('co1', 's2'), false)
  assert.equal(w.store.forSignedIn('co1')!.forgetAll(w.store.read('co1')!.revision), true)
  const v = w.store.read('co1')!
  assert.deepEqual([v.state.requests, v.messages, v.state.lastClosedAt], [[], [], 1_000])
  assert.equal(w.store.startedByTomari('co1', 's1'), false)
})

test('a newer app\'s file this version cannot decode is left exactly as it is', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request())
  const newer = JSON.stringify({ version: 3, requests: { byId: {} }, memo: 'a newer shape' })
  fs.writeFileSync(w.stateFile(), newer)
  const s = w.make()
  const v = s.read('co1')!
  assert.equal(v.readOnly, true)
  assert.deepEqual(v.state.requests, [])
  assert.equal(s.forSignedIn('co1')!.putRequest(request({ id: 'req2' })), false)
  assert.equal(fs.readFileSync(w.stateFile(), 'utf8'), newer)
  assert.deepEqual(fs.readdirSync(path.dirname(w.stateFile())).filter(n => n.includes('broken')), [])
})

test('全部忘れる leaves nothing to recover, and changes nothing when either file is a newer app\'s', () => {
  const w = world()
  w.store.forSignedIn('co1')!.putRequest(request())
  w.store.forSignedIn('co1')!.appendMessage(message('m1', '忘れてほしいこと'))
  w.store.forSignedIn('co1')!.appendMessage(message('m2'))
  fs.writeFileSync(`${w.stateFile()}.broken-5`, '{"requests":[{"id":"req1"')
  assert.equal(w.store.forSignedIn('co1')!.forgetAll(w.store.read('co1')!.revision), true)
  const folder = path.dirname(w.stateFile())
  assert.deepEqual(fs.readdirSync(folder).sort(), ['conversation.json', 'state.json'])
  // Even if the cleared file breaks later, nothing forgotten comes back.
  fs.writeFileSync(w.conversationFile(), '{')
  assert.deepEqual(w.make().read('co1')!.messages, [])

  const x = world()
  x.store.forSignedIn('co1')!.putRequest(request())
  const newerConversation = JSON.stringify({ version: 2, messages: [] })
  fs.writeFileSync(x.conversationFile(), newerConversation)
  const s = x.make()
  const before = fs.readFileSync(x.stateFile(), 'utf8')
  assert.equal(s.forSignedIn('co1')!.forgetAll(s.read('co1')!.revision), false)
  assert.equal(fs.readFileSync(x.stateFile(), 'utf8'), before)
  assert.equal(s.read('co1')!.state.requests.length, 1)
})

test('a line the app puts in tells the screen (it reads it into the open conversation); the screen\'s own words do not', () => {
  const root = makeTempDir('acb-tomari-store-told-')
  roots.push(root)
  const told: string[] = []
  const store = createTomariStore({
    dir: () => path.join(root, 'tomari'), userId: () => 'user_a', session: () => 'cookie', now: () => 1_000, log: { warn: () => {} },
    stateChanged: companyId => { told.push(companyId) },
  })
  const h = store.forSignedIn('co1')!
  assert.equal(h.appendMessage({ id: 'm1', role: 'user', content: 'こんにちは', timestamp: new Date(1_000).toISOString() }), true)
  assert.deepEqual(told, [])
  assert.equal(h.appendMessage({ id: 'tl-1', role: 'assistant', content: '渡した相談が終わりました。', timestamp: new Date(1_000).toISOString(), appLine: true }), true)
  assert.deepEqual(told, ['co1'])
  // The same line again is refused: nothing to tell.
  assert.equal(h.appendMessage({ id: 'tl-1', role: 'assistant', content: '渡した相談が終わりました。', timestamp: new Date(1_000).toISOString(), appLine: true }), false)
  assert.deepEqual(told, ['co1'])
})
