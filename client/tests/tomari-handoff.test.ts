/**
 * とまり hands a request to an ordinary consultation (とまり design 2026-11-30 §3-4, §5-4, §6-3, N6, piece T7;
 * client/shared/tomari-handoff.ts, electron/features/tomari/handoff.ts, handoff-tool.ts, electron/features/chat/hidden-starts.ts).
 * Guards:
 * - one consultation per request: the same request again never starts a second;
 * - one turn hands on several distinct jobs (up to `perTurn`, counted at the call's first step: nine at the same time are
 *   eight and a refusal), the same job twice is one with the first's answer, a different first message is another job, a
 *   job that cannot be written is refused alone and gives its place back; the answers are the app's fixed words, with
 *   why a job waits;
 * - written before it starts: 「待っています」 before the window is asked, `working` with the tab's conversation before
 *   the first message is handed out — a write that fails starts nothing;
 * - at most four work at once, the rest wait (and start when one is done); two whose folders overlap never work together;
 *   a day's wait ends as 「始めませんでした」;
 * - closing the tab or window is 「止まりました」 and nothing starts it again; a start whose AI never worked stopped, its work
 *   is stopped, and a late start (after sleep) is stopped again and never makes more than four work at once;
 * - work started for one sign-in writes nothing once it changed (not into the next person's file, not into the first's);
 * - the status comes from today's rule only (`tomariHandoffAfter`), and 「見た」 is today's unseen → idle;
 * - the app's lines say fixed words, no title; a seen result adds none;
 * - only where とまり is shown (T10's gate), and only in a turn of the member's own words: otherwise nothing is written
 *   or started;
 * - a line the app put in survives the screen's next save of its older copy;
 * - the main-window mouth: a start is claimed once, from the main window only; a tab left for its own window is followed
 *   there, not ended; the main window closing ends the rest.
 * - one turn's hand-offs are one group (the member's message of the turn); its 「全部終わった」 line goes in only once no turn
 *   of とまり runs (the group is closed), once only (a fixed id, also looked at again later and by a new run of the app,
 *   which puts in a line the app stopped before writing), and never for a group of one.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore } from '../electron/features/tomari/store'
import { createTomariHandoffs } from '../electron/features/tomari/handoff'
import { createTomariHandoffTool, TOMARI_READ_ONLY_TURN } from '../electron/features/tomari/handoff-tool'
import { registerHiddenStarts, type HiddenStartOwner } from '../electron/features/chat/hidden-starts'
import {
  TOMARI_HANDOFF_ANSWER_WORDS, TOMARI_HANDOFF_LIMITS, TOMARI_HANDOFF_LINE_WORDS, TOMARI_TURN_LEDGER_EMPTY, tomariFoldersOverlap,
  tomariGroupDoneWords, tomariHandoffAfter, tomariHandoffFolder, tomariHandoffJobKey, tomariHandoffStarts, tomariLineRef, tomariTurnIntake, tomariTurnRelease,
  type TomariHandoffLive,
} from '../shared/tomari-handoff'
import type { ChatWindowStatus } from '../shared/chat-windows'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

function world() {
  const root = makeTempDir('acb-tomari-handoff-')
  roots.push(root)
  let user: string | null = 'user_a'
  let session: string[] = ['cookie-user_a']
  let clock = 1_000_000
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => user, session: () => session, now: () => clock, log: { warn: () => {} } })
  /** What the main window was asked to start, and the owners main handed in. */
  const offered: Array<{ startId: string; owner: HiddenStartOwner; requestInFile: string | undefined }> = []
  let window = true
  let n = 0
  const starts = {
    start(owner: HiddenStartOwner) {
      if (!window) return null
      const startId = `start${++n}`
      const view = store.read('co1')
      offered.push({ startId, owner, requestInFile: view?.state.requests.at(-1)?.handoff?.status })
      return startId
    },
    cancel: () => {},
    forget: () => {},
  }
  let ids = 0
  /** The conversations whose running turn the queue stopped, and those with a turn running (the chat's turns). */
  const stopped: string[] = []
  const running = new Set<string>()
  /** A turn of とまり is prepared or runs (its group may still grow). */
  const tomariTurn = { busy: false }
  /** Where the words come from, kept with the consultation (main.ts `handedTo`); `keep.fail` makes keeping it throw. */
  const keep = { kept: [] as Array<{ companyId: string; conversationId: string; request: string | undefined }>, fail: false }
  const make = () => createTomariHandoffs({ store, starts, now: () => clock, handedTo: (companyId, conversationId) => {
    if (keep.fail) throw new Error('disk full')
    keep.kept.push({ companyId, conversationId, request: store.read('co1')?.state.requests.find(r => r.handoff?.sessionId === conversationId)?.handoff?.status ?? 'not started' })
  }, newId: () => `sess-placeholder-${++ids}`, log: { warn: () => {} }, stopWork: (_c, id) => { stopped.push(id); return running.has(id) ? 1 : 0 }, busy: () => tomariTurn.busy })
  const handoffs = make()
  return {
    store, handoffs, offered, stopped, running, tomariTurn, keep,
    /** The app opened again: a new queue over the same file (this run follows nothing). */
    reopen: make,
    handle: () => store.forSignedIn('co1')!,
    signIn: (u: string) => { user = u; session = [`cookie-${u}`] },
    noWindow: () => { window = false },
    tick: (ms: number) => { clock += ms },
    request: (id: string) => store.read('co1')?.state.requests.find(r => r.id === id) ?? null,
    lines: () => (store.read('co1')?.messages ?? []).filter(m => m.id.startsWith('tl-')),
  }
}

/** A turn of the member's own words (T4); `null` = an app line, a resume, a re-delivery. */
const OWN = { ownWords: { kind: 'own-words' as const, texts: ['会議の準備をして'] } }
const job = (requestId: string, folder: string | null = null) => ({ requestId, title: '会議の準備', message: '来週の会議の議題を作って', folder })
const status = (state: ChatWindowStatus['state'], kind?: ChatWindowStatus['kind']) => ({ state, ...(kind ? { kind } : {}) })

test('one consultation per request: the same request again starts nothing more', () => {
  const w = world()
  const h = w.handle()
  assert.deepEqual(w.handoffs.handOff(h, job('req-1')), { ok: true, outcome: 'accepted', waiting: false, wait: null })
  assert.equal(w.handoffs.handOff(h, job('req-1')).ok, true)
  assert.equal(w.offered.length, 1)
  // A claim taken twice: the second is refused.
  assert.equal(w.offered[0].owner.claim('conv-1'), '来週の会議の議題を作って')
  assert.equal(w.offered[0].owner.claim('conv-2'), null)
})

test("the hand-off's source is kept with the consultation before its first message goes; not kept, not started", () => {
  const w = world()
  const h = w.handle()
  w.handoffs.handOff(h, job('req-1'))
  w.handoffs.handOff(h, job('req-2'))
  // Kept first (the request still waiting), then the first message is handed out.
  assert.equal(w.offered[0].owner.claim('conv-1'), '来週の会議の議題を作って')
  assert.deepEqual(w.keep.kept, [{ companyId: 'co1', conversationId: 'conv-1', request: 'not started' }])
  assert.equal(w.request('req-1')?.handoff?.status, 'working')
  // Could not be kept: refused, nothing written as started.
  w.keep.fail = true
  assert.equal(w.offered[1].owner.claim('conv-2'), null)
  assert.notEqual(w.request('req-2')?.handoff?.status, 'working')
})

/** The tool for one turn, its gate held until `open()` (so calls are in flight together), request ids in call order. */
function turnTool(w: ReturnType<typeof world>, options: { store?: Parameters<typeof createTomariHandoffTool>[0]['store']; memberMessageId?: string } = {}) {
  let open!: () => void
  const gate = new Promise<boolean>(resolve => { open = () => resolve(true) })
  let n = 0
  const tool = createTomariHandoffTool({ store: options.store ?? w.store, handoffs: w.handoffs, shown: () => gate, newId: () => `turn-${++n}` }, 'co1', { ...OWN, memberMessageId: options.memberMessageId ?? null })
  const call = async (input: Record<string, unknown>) => JSON.parse(await tool.execute('tomari_hand_off', input))
  return { call, open }
}
const work = (title: string, folder: string | null = null, message = `${title}を作って`) => ({ title, message, folder })

test('one turn hands on four distinct jobs: four accepted, four started, the app\'s words', async () => {
  const w = world()
  const t = turnTool(w)
  const calls = ['A社', 'B社', 'C社', 'D社'].map(name => t.call(work(`${name}の調べもの`)))
  t.open()
  const answers = await Promise.all(calls)
  assert.deepEqual(answers.map(a => a.handed), [true, true, true, true])
  assert.deepEqual(answers.map(a => a.words), Array(4).fill(TOMARI_HANDOFF_ANSWER_WORDS.starting))
  assert.equal(new Set(answers.map(a => a.requestId)).size, 4)
  assert.equal(w.offered.length, 4)
  assert.equal(w.store.read('co1')?.state.requests.length, 4)
  // A fifth in another turn waits for a slot, and says so.
  const next = turnTool(w)
  const fifth = next.call(work('E社の調べもの'))
  next.open()
  const e = await fifth
  assert.equal(e.handed, true)
  assert.equal(e.waitReason, 'slots')
  assert.equal(e.words, TOMARI_HANDOFF_ANSWER_WORDS['wait:slots'])
  assert.equal(w.offered.length, 4)
})

test('the same job twice in a turn is one: the second waits for the first and gets its answer', async () => {
  const w = world()
  const t = turnTool(w)
  const first = t.call(work('A社の調べもの', '営業'))
  // Spaces differ only: the same job.
  const second = t.call({ ...work('A社の調べもの', '営業'), message: ' A社の調べものを作って ' })
  t.open()
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.handed, true)
  assert.equal(b.requestId, a.requestId)
  assert.equal(b.words, a.words)
  assert.equal(b.sameAsBefore, TOMARI_HANDOFF_ANSWER_WORDS.same)
  assert.equal(w.offered.length, 1)
  assert.equal(w.store.read('co1')?.state.requests.length, 1)
  // Asked again after the first was answered: still the same.
  const c = await t.call(work('A社の調べもの', '営業'))
  assert.equal(c.requestId, a.requestId)
  assert.equal(w.offered.length, 1)
})

test('the same title and folder with a different first message is another job (never merged silently)', async () => {
  const w = world()
  const t = turnTool(w)
  t.open()
  const a = await t.call(work('見積', null, 'A社の見積を作って'))
  const b = await t.call(work('見積', null, 'B社の見積を作って'))
  assert.equal(b.sameAsBefore, undefined)
  assert.notEqual(a.requestId, b.requestId)
  assert.equal(w.offered.length, 2)
  assert.deepEqual(b.takenThisTurn, ['見積', '見積'])
  // The key alone: any one of the four different is another job.
  const key = (over: Partial<Parameters<typeof tomariHandoffJobKey>[0]>) => tomariHandoffJobKey({ folder: '営業', title: 't', message: 'm', ...over })
  assert.notEqual(key({}), key({ folder: '総務' }))
  assert.notEqual(key({}), key({ recordId: 'task-0000t1' }))
  assert.notEqual(key({}), key({ title: 'u' }))
  assert.equal(key({}), key({ message: ' m ' }))
})

test('nine at the same time: the first eight are taken, the ninth is refused at once; four start, four wait', async () => {
  const w = world()
  const t = turnTool(w)
  const calls = Array.from({ length: 9 }, (_, i) => t.call(work(`仕事${i + 1}`)))
  // The ninth is answered before the gate opens: it was counted at its first step, after the eight.
  const ninth = await Promise.race([calls[8], new Promise(resolve => setTimeout(() => resolve('pending'), 20))])
  assert.notEqual(ninth, 'pending')
  t.open()
  const answers = await Promise.all(calls)
  assert.deepEqual(answers.map(a => a.handed), [...Array(8).fill(true), false])
  assert.equal(answers[8].outcome, 'full')
  assert.equal(answers[8].words, TOMARI_HANDOFF_ANSWER_WORDS.full)
  assert.equal(w.offered.length, TOMARI_HANDOFF_LIMITS.running)
  assert.deepEqual(answers.slice(4, 8).map(a => a.waitReason), ['slots', 'slots', 'slots', 'slots'])
  assert.equal(w.store.read('co1')?.state.requests.length, 8)
})

test('one job that cannot be written is refused alone and gives its place back', async () => {
  const w = world()
  // The third request's write fails (a disk error); the others are written.
  const store = { forSignedIn: (companyId: string) => {
    const h = w.store.forSignedIn(companyId)!
    return { ...h, putRequest: (entry: Parameters<typeof h.putRequest>[0]) => (entry.id === 'turn-3' && entry.handoff?.status === 'queued' ? false : h.putRequest(entry)) }
  } }
  const t = turnTool(w, { store })
  const calls = Array.from({ length: 8 }, (_, i) => t.call(work(`仕事${i + 1}`)))
  t.open()
  const answers = await Promise.all(calls)
  assert.deepEqual(answers.map(a => a.handed), [true, true, false, true, true, true, true, true])
  assert.equal(answers[2].outcome, 'refused')
  assert.equal(w.store.read('co1')?.state.requests.length, 7)
  // Its place was given back: one more job is taken in this turn, then the turn is full.
  assert.equal((await t.call(work('仕事9'))).handed, true)
  assert.equal((await t.call(work('仕事10'))).outcome, 'full')
})

test('the turn\'s ledger alone: counted once, the same again, full at the limit, a place given back', () => {
  let ledger = TOMARI_TURN_LEDGER_EMPTY
  for (let i = 0; i < TOMARI_HANDOFF_LIMITS.perTurn; i++) {
    const r = tomariTurnIntake(ledger, `k${i}`)
    assert.equal(r.kind, 'new')
    ledger = r.ledger
  }
  assert.equal(tomariTurnIntake(ledger, 'k0').kind, 'same')
  assert.equal(tomariTurnIntake(ledger, 'k9').kind, 'full')
  assert.equal(tomariTurnIntake(tomariTurnRelease(ledger, 'k3'), 'k9').kind, 'new')
  assert.equal(TOMARI_HANDOFF_LIMITS.perTurn, 8)
  assert.equal(TOMARI_HANDOFF_LIMITS.running, 4)
})

test('written before it starts: waiting in the file when the window is asked, working with the conversation before the message goes', () => {
  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1'))
  assert.equal(w.offered[0].requestInFile, 'queued')
  assert.equal(w.offered[0].owner.claim('conv-1') !== null, true)
  const r = w.request('req-1')!
  assert.equal(r.handoff!.status, 'working')
  assert.equal(r.handoff!.sessionId, 'conv-1')
  assert.equal(r.state, 'working')
  // No main window to ask: it waits (and starts when asked again).
  const w2 = world()
  w2.noWindow()
  assert.deepEqual(w2.handoffs.handOff(w2.handle(), job('req-1')), { ok: true, outcome: 'accepted', waiting: true, wait: 'noWindow' })
  assert.equal(w2.request('req-1')!.handoff!.status, 'queued')
})

test('a write that fails starts nothing: another sign-in before the claim gets no message', () => {
  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1'))
  w.signIn('user_b')
  assert.equal(w.offered[0].owner.claim('conv-1'), null)
  assert.equal(w.store.read('co1')?.state.requests.length, 0)
  // The first write fails (a disk error): nothing is asked of the window.
  const v = world()
  const refusing = { ...v.handle(), putRequest: () => false }
  assert.equal(v.handoffs.handOff(refusing, job('req-1')).ok, false)
  assert.equal(v.offered.length, 0)
})

test('at most four work at once; the fifth waits and starts when one is done', () => {
  const w = world()
  const h = w.handle()
  const results = ['営業', '総務', '経理', '人事', '広報'].map((folder, i) => w.handoffs.handOff(h, job(`req-${i}`, folder)))
  assert.equal(w.offered.length, TOMARI_HANDOFF_LIMITS.running)
  assert.equal(w.request('req-4')!.state, 'waiting')
  assert.deepEqual(results[4], { ok: true, outcome: 'accepted', waiting: true, wait: 'slots' })
  w.offered.forEach((o, i) => o.owner.claim(`conv-${i}`))
  for (const o of w.offered) o.owner.status(status('working'))
  assert.equal(w.offered.length, 4)
  w.offered[0].owner.status(status('unseen'))
  assert.equal(w.offered.length, 5)
  assert.equal(w.offered[4].owner.title, '会議の準備')
})

test('two jobs in overlapping folders never work together; a job writing no files overlaps none', () => {
  const w = world()
  const h = w.handle()
  w.handoffs.handOff(h, job('req-a', '営業'))
  assert.deepEqual(w.handoffs.handOff(h, job('req-b', '営業/見積')), { ok: true, outcome: 'accepted', waiting: true, wait: 'folder' })
  w.handoffs.handOff(h, job('req-c', null))
  assert.deepEqual(w.offered.map(o => o.owner.claim(`conv-${o.startId}`)).length, 2)
  assert.equal(w.request('req-b')!.handoff!.status, 'queued')
  // The first ends: the second starts.
  w.offered[0].owner.status(status('working'))
  w.offered[0].owner.status(status('idle'))
  assert.equal(w.offered.length, 3)
  // Waiting for an approval in the middle of its turn, it keeps its folder (the turn goes on once answered)…
  // (offered: 営業, none, 営業/見積 — the third started once the first ended)
  w.offered[2].owner.claim('conv-b')
  w.offered[2].owner.status(status('working'))
  w.handoffs.handOff(h, job('req-d', '営業/見積/表'))
  w.offered[2].owner.status(status('needs-you', 'approve'))
  assert.equal(w.offered.length, 3)
  // …but 「確認をお願いします」 comes after the turn ended: the folder is free.
  w.offered[2].owner.status(status('needs-you', 'review'))
  assert.equal(w.offered.length, 4)
  assert.equal(tomariFoldersOverlap('', '営業'), true)
  assert.equal(tomariFoldersOverlap('営業', '総務'), false)
  assert.equal(tomariFoldersOverlap(null, ''), false)
  assert.equal(tomariHandoffFolder('../外'), undefined)
  assert.equal(tomariHandoffFolder('/営業/見積/'), '営業/見積')
})

test('a day of waiting ends as 「始めませんでした」 with the app\'s line; a start whose AI never worked stopped', () => {
  const w = world()
  w.noWindow()
  w.handoffs.handOff(w.handle(), job('req-1'))
  w.tick(TOMARI_HANDOFF_LIMITS.waitMs)
  w.handoffs.tick()
  assert.equal(w.request('req-1')!.handoff!.status, 'notStarted')
  assert.equal(w.request('req-1')!.state, 'stopped')
  assert.deepEqual(w.lines().map(l => l.content), [TOMARI_HANDOFF_LINE_WORDS.stopped])

  const v = world()
  v.handoffs.handOff(v.handle(), job('req-1'))
  v.offered[0].owner.claim('conv-1')
  v.offered[0].owner.status(status('idle'))
  v.tick(TOMARI_HANDOFF_LIMITS.startMs)
  v.handoffs.tick()
  assert.equal(v.request('req-1')!.handoff!.status, 'failed')
  // Given up on: its work is stopped (the chat's stop), and it stays 止まりました.
  assert.deepEqual(v.stopped, ['conv-1'])
  v.offered[0].owner.status(status('working'))
  assert.equal(v.request('req-1')!.handoff!.status, 'failed')
})

test('a late start (the PC woke up) never makes more than four work at once: it holds its slot and is stopped again', () => {
  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1'))
  w.offered[0].owner.claim('conv-1')
  w.offered[0].owner.status(status('idle'))
  w.tick(TOMARI_HANDOFF_LIMITS.startMs)
  w.handoffs.tick()
  assert.deepEqual(w.stopped, ['conv-1'])
  // Four more asked: only three start, the given-up one still holds its slot.
  for (const id of ['req-2', 'req-3', 'req-4', 'req-5']) w.handoffs.handOff(w.handle(), job(id))
  assert.equal(w.offered.length, 4)
  for (const [i, o] of w.offered.slice(1).entries()) { o.owner.claim(`conv-${i + 2}`); o.owner.status(status('working')) }
  // Its AI begins late: stopped again at once, and still counted (no fifth starts).
  w.running.add('conv-1')
  w.offered[0].owner.status(status('working'))
  assert.deepEqual(w.stopped, ['conv-1', 'conv-1'])
  // The member goes on in it themselves (as its line says): that turn is theirs, never stopped by the queue.
  w.offered[0].owner.status(status('failed'))
  w.offered[0].owner.status(status('working'))
  assert.deepEqual(w.stopped, ['conv-1', 'conv-1'])
  w.tick(TOMARI_HANDOFF_LIMITS.startMs)
  w.handoffs.tick()
  assert.equal(w.offered.length, 4)
  // Known to have stopped, and the while is over: no longer followed, its slot goes to the next.
  w.offered[0].owner.status(status('failed'))
  w.handoffs.tick()
  assert.equal(w.offered.length, 5)
  assert.equal(w.request('req-1')!.handoff!.status, 'failed')
  // The order the other way (the AI began just before the clock looked): it worked, so it is not given up on.
  const v = world()
  v.handoffs.handOff(v.handle(), job('req-1'))
  v.offered[0].owner.claim('conv-1')
  v.tick(TOMARI_HANDOFF_LIMITS.startMs)
  v.offered[0].owner.status(status('working'))
  v.handoffs.tick()
  assert.equal(v.request('req-1')!.handoff!.status, 'working')
  assert.deepEqual(v.stopped, [])
})

test('closing it is 止まりました and nothing starts it again', () => {
  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1', '営業'))
  w.offered[0].owner.claim('conv-1')
  w.offered[0].owner.status(status('working'))
  w.offered[0].owner.closed()
  assert.equal(w.request('req-1')!.handoff!.status, 'interrupted')
  assert.equal(w.request('req-1')!.state, 'stopped')
  w.offered[0].owner.status(status('working'))
  w.tick(TOMARI_HANDOFF_LIMITS.startMs * 2)
  w.handoffs.tick()
  w.handoffs.handOff(w.handle(), job('req-1', '営業'))
  assert.equal(w.offered.length, 1)
  assert.equal(w.request('req-1')!.handoff!.status, 'interrupted')
  assert.deepEqual(w.stopped, [])
  // Closed after it finished: it stays finished.
  const v = world()
  v.handoffs.handOff(v.handle(), job('req-1'))
  v.offered[0].owner.claim('conv-1')
  v.offered[0].owner.status(status('working'))
  v.offered[0].owner.status(status('unseen'))
  v.offered[0].owner.closed()
  assert.equal(v.request('req-1')!.handoff!.status, 'finished')
})

test('a request left working by a sign-in that is gone is 止まりました when the next request comes', () => {
  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1'))
  w.offered[0].owner.claim('conv-1')
  w.signIn('user_b')
  w.signIn('user_a')
  w.handoffs.handOff(w.handle(), job('req-2'))
  assert.equal(w.request('req-1')!.handoff!.status, 'interrupted')
})

test('work started for one sign-in writes nothing once it changed', () => {
  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1'))
  w.offered[0].owner.claim('conv-1')
  const before = JSON.stringify(w.store.read('co1'))
  w.signIn('user_b')
  w.offered[0].owner.status(status('working'))
  w.offered[0].owner.status(status('unseen'))
  assert.equal(w.store.read('co1')?.state.requests.length, 0)
  w.signIn('user_a')
  const now = w.store.read('co1')!
  assert.equal(now.state.requests[0].handoff!.status, JSON.parse(before).state.requests[0].handoff.status)
  assert.equal(now.messages.length, 0)
})

test('the status comes from today\'s rule; 「見た」 is today\'s unseen → idle, and lines follow', () => {
  const live = (status: TomariHandoffLive['facts']['status'], sawWorking = true, resultSeen = false): TomariHandoffLive =>
    ({ facts: { status, resultSeen }, sawWorking, last: null })
  assert.equal(tomariHandoffAfter(live('working', false), status('working')).facts.status, 'working')
  assert.equal(tomariHandoffAfter(live('working'), status('needs-you', 'approve')).facts.status, 'needsYou')
  assert.equal(tomariHandoffAfter(live('working'), status('needs-you', 'review')).facts.status, 'needsYou')
  assert.equal(tomariHandoffAfter(live('working'), status('failed')).facts.status, 'failed')
  assert.deepEqual(tomariHandoffAfter(live('working'), status('unseen')).facts, { status: 'finished', resultSeen: false })
  assert.deepEqual(tomariHandoffAfter(live('finished'), status('idle')).facts, { status: 'finished', resultSeen: true })
  // The fresh tab's idle before its first message is no finish.
  assert.equal(tomariHandoffAfter(live('working', false), status('idle')).facts.status, 'working')
  // Closing: while working or asking it stops; after a finish, or while 「確認をお願いします」 waits, it does not.
  assert.equal(tomariHandoffAfter(live('working'), 'closed').facts.status, 'interrupted')
  const asking = tomariHandoffAfter(live('working'), status('needs-you', 'question'))
  assert.equal(tomariHandoffAfter(asking, 'closed').facts.status, 'interrupted')
  const review = tomariHandoffAfter(live('working'), status('needs-you', 'review'))
  assert.equal(tomariHandoffAfter(review, 'closed').facts.status, 'needsYou')
  // Stopped ones never move again.
  // Cut off: opening it, an error or closing it again leaves it stopped; its consultation seen going on moves it.
  for (const s of ['idle', 'failed'] as const) assert.equal(tomariHandoffAfter(live('interrupted'), status(s)).facts.status, 'interrupted')
  assert.equal(tomariHandoffAfter(live('interrupted'), 'closed').facts.status, 'interrupted')
  assert.equal(tomariHandoffAfter(live('interrupted'), status('working')).facts.status, 'working')
  assert.equal(tomariHandoffAfter(live('interrupted'), status('needs-you')).facts.status, 'needsYou')
  assert.deepEqual(tomariHandoffAfter(live('interrupted'), status('unseen')).facts, { status: 'finished', resultSeen: false })
  for (const ended of ['notStarted', 'gone'] as const) assert.equal(tomariHandoffAfter(live(ended), status('working')).facts.status, ended)

  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1'))
  w.offered[0].owner.claim('conv-1')
  w.offered[0].owner.status(status('working'))
  w.offered[0].owner.status(status('needs-you', 'question'))
  w.offered[0].owner.status(status('working'))
  w.offered[0].owner.status(status('unseen'))
  assert.equal(w.request('req-1')!.state, 'result')
  w.offered[0].owner.status(status('idle'))
  assert.equal(w.request('req-1')!.state, 'done')
  assert.deepEqual(w.lines().map(l => l.content), [TOMARI_HANDOFF_LINE_WORDS.yourTurn, TOMARI_HANDOFF_LINE_WORDS.finished])
  for (const l of w.lines()) {
    assert.equal(l.role, 'assistant')
    assert.equal((l as { appLine?: true }).appLine, true)
    assert.doesNotMatch(l.content, /会議の準備/)
  }
  // ⑥ 「とまりから」: the consultation it started, by id.
  assert.deepEqual(w.handoffs.handedConsultations('co1'), ['conv-1'])
})

test('the queue\'s rule alone: oldest first, within the slots, a clock turned back never expires one', () => {
  const waiting = [
    { requestId: 'b', folder: '総務', queuedAt: 20 },
    { requestId: 'a', folder: '営業', queuedAt: 10 },
    { requestId: 'c', folder: '営業', queuedAt: 30 },
  ]
  assert.deepEqual(tomariHandoffStarts(waiting, [], 40), { start: ['a', 'b'], expired: [], waits: { c: 'folder' } })
  assert.deepEqual(tomariHandoffStarts(waiting, Array(TOMARI_HANDOFF_LIMITS.running).fill({ folder: null }), 40).waits, { a: 'slots', b: 'slots', c: 'slots' })
  assert.deepEqual(tomariHandoffStarts(waiting, Array(TOMARI_HANDOFF_LIMITS.running - 1).fill({ folder: null }), 40).start, ['a'])
  assert.deepEqual(tomariHandoffStarts(waiting, [], 0).expired, [])
})

test('the main-window mouth: one claim from the main window; a tab gone to its own window is followed there', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  const sent: unknown[] = []
  const inWindow = new Set<string>()
  const timers: Array<() => void> = []
  const starts = registerHiddenStarts(ipc as never, {
    send: request => { sent.push(request); return true },
    fromMainWindow: event => (event as { main: boolean }).main,
    inOwnWindow: id => inWindow.has(id),
    newId: () => `s${sent.length + 1}`,
    later: (_ms, fn) => { timers.push(fn) },
  })
  const told: string[] = []
  const owner: HiddenStartOwner = { companyId: 'co1', title: 't', claim: id => `first for ${id}`, status: s => told.push(s.state), closed: () => told.push('closed') }
  const startId = starts.start(owner)!
  const main = { main: true }
  assert.equal(await handlers.get('chat:hiddenClaim')!({ main: false }, startId, 'conv-1'), null)
  assert.deepEqual(await handlers.get('chat:hiddenClaim')!(main, startId, 'conv-1'), { message: 'first for conv-1' })
  assert.equal(await handlers.get('chat:hiddenClaim')!(main, startId, 'conv-1'), null)
  assert.equal(handlers.get('chat:hiddenStatus')!({ main: false }, startId, { state: 'working', line: '' }), false)
  handlers.get('chat:hiddenStatus')!(main, startId, { state: 'working', line: '' })
  // 「別ウィンドウで開く」 takes the tab away first, then opens the window: the tab's `closed` comes first.
  handlers.get('chat:hiddenStatus')!(main, startId, 'closed')
  inWindow.add('conv-1')
  for (const fn of timers.splice(0)) fn()
  starts.windowStatus('co1', 'conv-1', { state: 'unseen', line: '' })
  starts.mainWindowClosed()
  assert.deepEqual(told, ['working', 'unseen'])
  starts.windowClosed('co1', 'conv-1')
  assert.deepEqual(told, ['working', 'unseen', 'closed'])
  // The main window closing ends one shown in no window of its own.
  const second = starts.start({ ...owner, closed: () => told.push('second closed') })!
  await handlers.get('chat:hiddenClaim')!(main, second, 'conv-2')
  starts.mainWindowClosed()
  assert.equal(told.at(-1), 'second closed')
  // A tab closed with no window to go to ends once the grace is over.
  const third = starts.start({ ...owner, closed: () => told.push('third closed') })!
  await handlers.get('chat:hiddenClaim')!(main, third, 'conv-3')
  handlers.get('chat:hiddenStatus')!(main, third, 'closed')
  assert.notEqual(told.at(-1), 'third closed')
  for (const fn of timers.splice(0)) fn()
  assert.equal(told.at(-1), 'third closed')
})

test('a claim that waits holds the start: a second claim meanwhile is refused, and a start cancelled while it waits sends nothing', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  let n = 0
  const starts = registerHiddenStarts(ipc as never, { send: () => true, fromMainWindow: () => true, inOwnWindow: () => false, newId: () => `s${++n}` })
  const claim = handlers.get('chat:hiddenClaim')!
  let release: (v: string | null) => void = () => {}
  let asked = 0
  const owner: HiddenStartOwner = { companyId: 'co1', title: 't', claim: () => { asked++; return new Promise(r => { release = r }) }, status: () => {}, closed: () => {} }
  const first = starts.start(owner)!
  const waiting = claim({}, first, 'conv-1')
  assert.equal(await claim({}, first, 'conv-2'), null)
  assert.equal(asked, 1)
  release('go')
  assert.deepEqual(await waiting, { message: 'go' })
  const second = starts.start(owner)!
  const pending = claim({}, second, 'conv-3')
  starts.cancel(second)
  release('go')
  assert.equal(await pending, null)
  const third = starts.start(owner)!
  const forgotten = claim({}, third, 'conv-4')
  starts.forget(third)
  release('go')
  assert.equal(await forgotten, null)
})

test('a tab closed while its claim waits ends the start once the claim is over, and sends nothing', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  const starts = registerHiddenStarts(ipc as never, { send: () => true, fromMainWindow: () => true, inOwnWindow: () => false, newId: () => 's1' })
  let release: (v: string | null) => void = () => {}
  const told: string[] = []
  const id = starts.start({ companyId: 'co1', title: 't', claim: () => new Promise(r => { release = r }), status: () => {}, closed: () => told.push('closed') })!
  const claiming = handlers.get('chat:hiddenClaim')!({}, id, 'conv-1')
  assert.equal(handlers.get('chat:hiddenStatus')!({}, id, 'closed'), true)
  release('go')
  assert.equal(await claiming, null)
  assert.deepEqual(told, ['closed'])
})

test('only where とまり is shown: otherwise the tool writes and starts nothing', async () => {
  const w = world()
  let shown = false
  const tool = createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: async () => shown, newId: () => 'turn-1' }, 'co1', OWN)
  assert.match(await tool.execute('tomari_hand_off', { title: '資料', message: '資料を作って', folder: null }), /error/)
  assert.equal(w.offered.length, 0)
  assert.equal(w.store.read('co1')?.state.requests.length, 0)
  shown = true
  assert.match(await tool.execute('tomari_hand_off', { title: '資料', message: '資料を作って', folder: null }), /handed/)
  assert.equal(w.offered.length, 1)
})

test('a line the app put in survives the screen saving the copy it read before', () => {
  const w = world()
  w.handoffs.handOff(w.handle(), job('req-1'))
  const screenCopy = w.store.read('co1')!.messages
  w.offered[0].owner.claim('conv-1')
  w.offered[0].owner.status(status('working'))
  w.offered[0].owner.status(status('unseen'))
  assert.equal(w.lines().length, 1)
  const mine = { id: 'm-1', role: 'user' as const, content: 'ありがとう', timestamp: '2026-11-30T10:00:00.000Z' }
  assert.equal(w.handle().saveConversation({ messages: [...screenCopy, mine], draft: '', agentSession: null }), true)
  assert.deepEqual(w.store.read('co1')!.messages.map(m => m.id), ['m-1', w.lines()[0].id])
})

test('only in a turn of the member\'s own words: an app line or a resume hands nothing on', async () => {
  const w = world()
  const tool = createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: async () => true, newId: () => 'turn-1' }, 'co1', { ownWords: null })
  assert.match(await tool.execute('tomari_hand_off', { title: '資料', message: '資料を作って', folder: null }), /error/)
  assert.equal(w.offered.length, 0)
  assert.equal(w.store.read('co1')?.state.requests.length, 0)
})

test('one turn\'s hand-offs are one group: 「全部終わった」 goes in once, after the turn, and again only if it is missing', async () => {
  const w = world()
  w.tomariTurn.busy = true
  const t = turnTool(w, { memberMessageId: 'msg-turn-1' })
  const calls = [t.call(work('A社の調べもの')), t.call(work('B社の調べもの'))]
  t.open()
  const [a, b] = await Promise.all(calls)
  // The group is the member's message of the turn.
  assert.deepEqual([w.request(a.requestId)?.messageId, w.request(b.requestId)?.messageId], ['msg-turn-1', 'msg-turn-1'])
  for (const [i, o] of w.offered.entries()) {
    o.owner.claim(`conv-${i}`)
    o.owner.status(status('working'))
    o.owner.status(status('idle'))
  }
  const doneLines = () => w.lines().filter(l => tomariLineRef(l.id)?.kind === 'group')
  // Both finished while the turn still runs: it may still add to its group, so nothing yet.
  assert.equal(doneLines().length, 0)
  w.tomariTurn.busy = false
  assert.equal(w.handoffs.groupsDue(w.handle()), 1)
  assert.deepEqual(doneLines().map(l => [l.id, l.content, l.appLine]), [['tl-msg-turn-1-done', tomariGroupDoneWords({ count: 2, finished: 2 }), true]])
  // Looked at again later (another read, another turn's end): once only.
  w.tick(60_000)
  assert.equal(w.handoffs.groupsDue(w.handle()), 0)
  assert.equal(w.reopen().groupsDue(w.handle()), 0)
  assert.equal(doneLines().length, 1)
})

test('a group whose line the app never wrote (it stopped first) gets it when the next run reads とまり; a group of one gets none', () => {
  const w = world()
  const h = w.handle()
  const settled = (status: 'finished' | 'interrupted') => ({ sessionId: 'conv-x', status, resultSeen: false, startedAt: 1, lastMoveAt: null })
  // Written as settled, then the app stopped before any line.
  assert.equal(h.putRequest({ id: 'r1', askedAt: 1, messageId: 'msg-g', handoff: settled('finished'), records: [], unpressedCards: 0 }), true)
  assert.equal(h.putRequest({ id: 'r2', askedAt: 2, messageId: 'msg-g', handoff: settled('interrupted'), records: [], unpressedCards: 0 }), true)
  assert.equal(h.putRequest({ id: 'r3', askedAt: 3, messageId: 'msg-alone', handoff: settled('finished'), records: [], unpressedCards: 0 }), true)
  const next = w.reopen()
  assert.equal(next.groupsDue(w.handle()), 1)
  assert.deepEqual(w.lines().map(l => [l.id, l.content]), [['tl-msg-g-done', '頼んだ2件のうち1件が終わりました（ほかは止まったか、見つかりません）。']])
  assert.equal(next.groupsDue(w.handle()), 0)
})

test('an app line\'s id says what it is about; nothing else reads as one', () => {
  assert.deepEqual(tomariLineRef('tl-req-1-yourTurn-1700000000000'), { kind: 'request', requestId: 'req-1', line: 'yourTurn' })
  assert.deepEqual(tomariLineRef('tl-msg-turn-1-done'), { kind: 'group', groupId: 'msg-turn-1' })
  assert.equal(tomariLineRef('ta-relay-1'), null)
  assert.equal(tomariLineRef('m1'), null)
})

test('the chat says when a conversation\'s last response ended (a group closes then): once, not while another runs', async () => {
  const { createChatTurns } = await import('../electron/chat-turns')
  const ended: string[] = []
  const turns = createChatTurns(undefined, { responseEnded: id => ended.push(id) })
  const first = turns.track({ appSessionId: 'tomari-1' }, new AbortController().signal)
  const second = turns.track({ appSessionId: 'tomari-1' }, new AbortController().signal)
  first.end()
  assert.deepEqual(ended, [], 'another response of it still runs')
  second.end()
  second.end()
  assert.deepEqual(ended, ['tomari-1'])
})

test('a turn run again on the same message after its group\'s line starts a group of its own; a stopped turn hands nothing more on', async () => {
  const w = world()
  // A group already over, its line in.
  const h = w.handle()
  const settled = { sessionId: 'conv-x', status: 'finished' as const, resultSeen: true, startedAt: 1, lastMoveAt: null }
  for (const id of ['r1', 'r2']) assert.equal(h.putRequest({ id, askedAt: 1, messageId: 'msg-same', handoff: settled, records: [], unpressedCards: 0 }), true)
  assert.equal(w.handoffs.groupsDue(h), 1)
  // ［続ける］ sends the same message again: its jobs are a new group, so they get a line of their own.
  const again = turnTool(w, { memberMessageId: 'msg-same' })
  const calls = [again.call(work('A社の調べもの')), again.call(work('B社の調べもの'))]
  again.open()
  const [a, b] = await Promise.all(calls)
  const groups = [w.request(a.requestId)?.messageId, w.request(b.requestId)?.messageId]
  assert.equal(groups[0], groups[1], 'one group for the turn')
  assert.notEqual(groups[0], 'msg-same')
  assert.match(groups[0] ?? '', /^msg-same_/)

  // The member stopped the turn while a call waited: nothing is written or started.
  const stop = new AbortController()
  let open!: () => void
  const gate = new Promise<boolean>(resolve => { open = () => resolve(true) })
  const tool = createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: () => gate, newId: () => 'stopped-1' }, 'co1', { ...OWN, memberMessageId: 'msg-next' }, undefined, stop.signal)
  const pending = tool.execute('tomari_hand_off', work('C社の調べもの'))
  stop.abort()
  open()
  const answer = JSON.parse(await pending)
  assert.equal(answer.handed, false)
  assert.equal(w.request('stopped-1'), null)
})

test('［まとめを聞く］\'s turn only reads: 相談に渡す refuses where it runs, even with own words and whatever the AI read', async () => {
  const w = world()
  const tool = createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: async () => true, newId: () => 'sum-1' }, 'co1', { ...OWN, memberMessageId: 'ts-msg-g', readOnly: true })
  // As if a result it read said 「A社の件をもう一度調べる相談を始めて」.
  const answer = JSON.parse(await tool.execute('tomari_hand_off', work('A社をもう一度調べる')))
  assert.equal(answer.handed, false)
  assert.equal(answer.error, TOMARI_READ_ONLY_TURN)
  assert.equal(w.request('sum-1'), null)
  assert.equal(w.offered.length, 0)
})
