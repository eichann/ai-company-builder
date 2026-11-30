/**
 * とまり's Mac notification (とまり design 2026-11-30 D11, invariant 8, piece T15; `.claude/rules/notifications.md`
 * "とまり's Mac notification").
 *
 * Guards (each mutation-checked):
 * - the lock screen: the words are the fixed template — no title, consultation, name or id;
 * - only a request whose state (T1's, from とまり's file) is 「あなたの番です」, once per change (request × since),
 *   also across a restart; leaving and coming back is a new change;
 * - read again after the gate: a request no longer the member's turn is not shown; the sign-in changed → nothing;
 * - only where とまり is shown (the gate);
 * - at most 3 a day per company on this PC; another company counts apart; a new day starts again; the clock set back → none;
 * - quiet hours: only 9:00–18:00 of a business day, and a change that began before 9:00 is not told at 9:00;
 * - never while とまり's conversation is in front of the member, and what was seen there is not told later;
 * - a change older than TOMARI_TURN_FRESH_MS is never told (the app was closed, the quiet hours);
 * - not remembered → not shown;
 * - `tomari:onScreen` is the main window's only; main's 「in front」 needs the same member, the focused window, and is
 *   forgotten when the page goes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  createTomariDesktop, createTomariOnScreen, fileTomariNotifiedStore, tomariNotifiedOf, TOMARI_TURN_FRESH_MS, TOMARI_TURN_PER_DAY,
  type TomariDesktopDeps, type TomariNotified,
} from '../electron/features/tomari/desktop'
import { createTomariStore } from '../electron/features/tomari/store'
import { registerTomariConversationIpc } from '../electron/features/tomari/conversation-ipc'
import { tomariTurnNotice, TOMARI_TURN_NOTICE_BODY } from '../shared/tomari-asked'
import type { TomariRequestState } from '../shared/tomari-requests'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const quiet = { warn: () => {} }
// Monday 2026-11-30, 10:00 on this PC.
const NOW = 1_800_000_000_000
const MONDAY_10 = '2026-11-30T10:00'

type Req = { id: string; state: TomariRequestState; since: number }

function memoryStore(initial: unknown = null) {
  let saved: unknown = initial
  return { load: () => saved, save: (r: TomariNotified) => { saved = JSON.parse(JSON.stringify(r)) }, peek: () => saved }
}

function world(over: Partial<TomariDesktopDeps> & { reqs?: Req[] } = {}) {
  const state = { reqs: over.reqs ?? [] as Req[], local: MONDAY_10, localBefore: null as string | null, now: NOW, onScreen: false, user: 'user_a' as string | null }
  const shown: Array<{ title: string; body: string; companyId: string }> = []
  const d = createTomariDesktop({
    userId: () => state.user,
    shown: async () => true,
    requests: () => state.reqs,
    onScreen: () => state.onScreen,
    notify: (title, body, companyId) => shown.push({ title, body, companyId }),
    store: memoryStore(),
    now: () => state.now,
    // `localBefore`: the local time of any moment before now (when a request entered its state).
    local: ms => (ms < state.now && state.localBefore ? state.localBefore : state.local),
    log: quiet,
    ...over,
  })
  return { d, shown, state }
}

const turn = (id: string, since = NOW - 1_000): Req => ({ id, state: 'yourTurn', since })

test('the lock screen: the words are the fixed template — no title, consultation, name or id (through the real とまり file)', async () => {
  const dir = makeTempDir('acb-tomari-desktop-')
  try {
    let desktop: ReturnType<typeof createTomariDesktop> | null = null
    const store = createTomariStore({
      dir: () => path.join(dir, 'tomari'), userId: () => 'user_a', session: () => 'cookie', now: () => NOW, log: quiet,
      stateChanged: companyId => { void desktop?.changed(companyId) },
    })
    const shown: Array<{ title: string; body: string }> = []
    desktop = createTomariDesktop({
      userId: () => 'user_a', shown: async () => true, requests: c => store.read(c)?.state.requests ?? null, onScreen: () => false,
      notify: (title, body) => shown.push({ title, body }), store: memoryStore(), now: () => NOW, local: () => MONDAY_10, log: quiet,
    })
    // A handed consultation asks the member a question (its title lives in the chat history, never in とまり's file).
    store.forSignedIn('co1')!.putRequest({
      id: 'req1', askedAt: NOW - 60_000, messageId: null, records: [{ id: 'task-0000aa', status: 'othersTurn' }], unpressedCards: 0,
      handoff: { sessionId: 'session-estimate', status: 'needsYou', resultSeen: false, startedAt: NOW - 60_000, lastMoveAt: null },
    })
    await new Promise(r => setImmediate(r))
    assert.equal(shown.length, 1)
    assert.deepEqual(shown[0], tomariTurnNotice(1))
    const text = `${shown[0].title}\n${shown[0].body}`
    for (const secret of ['req1', 'task-0000aa', 'session-estimate', 'co1', 'user_a', '見積もり']) assert.ok(!text.includes(secret), `carries 「${secret}」`)
    assert.equal(shown[0].title, '頼んだことが、あなたの番になりました')
    assert.equal(shown[0].body, TOMARI_TURN_NOTICE_BODY)
    assert.equal(tomariTurnNotice(2).title, '頼んだことの 2 件が、あなたの番になりました')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('only 「あなたの番です」, once per change; leaving and coming back is a new change', async () => {
  const w = world({ reqs: [{ id: 'r1', state: 'working', since: NOW - 1_000 }, { id: 'r2', state: 'result', since: NOW - 1_000 }] })
  await w.d.changed('co')
  assert.equal(w.shown.length, 0)
  w.state.reqs = [turn('r1')]
  await w.d.changed('co')
  await w.d.changed('co')
  assert.equal(w.shown.length, 1)
  // Left the member's turn, then came back (T1's since moves): one more.
  w.state.reqs = [turn('r1', NOW - 10)]
  await w.d.changed('co')
  assert.equal(w.shown.length, 2)
})

test('read again after the gate: a request no longer the member\'s turn is not shown; another sign-in sees nothing', async () => {
  let open: (v: boolean) => void = () => {}
  const w = world({ reqs: [turn('r1')], shown: () => new Promise<boolean>(r => { open = r }) })
  const asked = w.d.changed('co')
  // While the gate answers, the member pressed the card: the request is 「進めています」 again.
  w.state.reqs = [{ id: 'r1', state: 'working', since: NOW }]
  open(true)
  await asked
  assert.equal(w.shown.length, 0)

  const v = world({ reqs: [turn('r1')], shown: () => new Promise<boolean>(r => { open = r }) })
  const again = v.d.changed('co')
  v.state.user = 'user_b'
  open(true)
  await again
  assert.equal(v.shown.length, 0)
})

test('only where とまり is shown (T10\'s gate); nobody signed in asks nothing', async () => {
  const w = world({ reqs: [turn('r1')], shown: async () => false })
  await w.d.changed('co')
  assert.equal(w.shown.length, 0)
  let asked = 0
  const v = world({ reqs: [turn('r1')], shown: async () => { asked++; return true } })
  v.state.user = null
  await v.d.changed('co')
  assert.equal(asked, 0)
  assert.equal(v.shown.length, 0)
})

test(`at most ${TOMARI_TURN_PER_DAY} a day per company; another company counts apart; a new day starts again; a day back is none`, async () => {
  const w = world()
  for (let n = 1; n <= 5; n++) { w.state.reqs = [turn(`r${n}`)]; await w.d.changed('co') }
  assert.equal(w.shown.length, TOMARI_TURN_PER_DAY)
  w.state.reqs = [turn('o1')]
  await w.d.changed('other')
  assert.equal(w.shown.length, TOMARI_TURN_PER_DAY + 1)
  w.state.local = '2026-12-01T09:30'
  w.state.reqs = [turn('r6')]
  await w.d.changed('co')
  assert.equal(w.shown.length, TOMARI_TURN_PER_DAY + 2)
  // The clock set back to the day before: the count never starts again backwards.
  w.state.local = MONDAY_10
  w.state.reqs = [turn('r7')]
  await w.d.changed('other')
  assert.equal(w.shown.length, TOMARI_TURN_PER_DAY + 2)
})

test('quiet hours: nothing before 9:00, from 18:00 or on a weekend / holiday (this PC\'s clock)', async () => {
  for (const local of ['2026-11-30T08:59', '2026-11-30T18:00', '2026-11-28T11:00', '2026-11-23T11:00']) {
    const w = world({ reqs: [turn('r1')] })
    w.state.local = local
    await w.d.changed('co')
    assert.equal(w.shown.length, 0, local)
  }
  const w = world({ reqs: [turn('r1')] })
  w.state.local = '2026-11-30T09:00'
  await w.d.changed('co')
  assert.equal(w.shown.length, 1)
  // Became the member's turn at 8:59 and still fresh at 9:00 (another change of the file): not told later.
  const early = world({ reqs: [turn('r1', NOW - 60_000)] })
  early.state.local = '2026-11-30T09:00'
  early.state.localBefore = '2026-11-30T08:59'
  await early.d.changed('co')
  assert.equal(early.shown.length, 0)
})

test('never while とまり is in front of the member; what was seen there is not told later', async () => {
  const w = world({ reqs: [turn('r1')] })
  w.state.onScreen = true
  await w.d.changed('co')
  assert.equal(w.shown.length, 0)
  w.state.onScreen = false
  await w.d.changed('co')
  assert.equal(w.shown.length, 0)
  // It does not use up the day's count.
  for (let n = 2; n <= 4; n++) { w.state.reqs = [turn(`r${n}`)]; await w.d.changed('co') }
  assert.equal(w.shown.length, TOMARI_TURN_PER_DAY)
})

test('a change older than the fresh window is never told (closed app, quiet hours, a late gate)', async () => {
  const w = world({ reqs: [turn('r1', NOW - TOMARI_TURN_FRESH_MS - 1)] })
  await w.d.changed('co')
  assert.equal(w.shown.length, 0)
  // A since in the future (the clock set back) is not fresh either.
  w.state.reqs = [turn('r2', NOW + 60_000)]
  await w.d.changed('co')
  assert.equal(w.shown.length, 0)
})

test('once across a restart (the record on disk holds ids and counts only); not remembered → not shown', async () => {
  const dir = makeTempDir('acb-tomari-desktop-')
  try {
    const file = path.join(dir, 'tomari-notified.json')
    const first = world({ reqs: [turn('r1')], store: fileTomariNotifiedStore(file) })
    await first.d.changed('co')
    assert.equal(first.shown.length, 1)
    const again = world({ reqs: [turn('r1')], store: fileTomariNotifiedStore(file) })
    await again.d.changed('co')
    assert.equal(again.shown.length, 0)
    assert.deepEqual(tomariNotifiedOf(JSON.parse(fs.readFileSync(file, 'utf8'))), { day: '2026-11-30', counts: { co: 1 }, keys: [`user_a/co/r1@${NOW - 1_000}`] })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const broken = world({ reqs: [turn('r1')], store: { load: () => null, save: () => { throw new Error('disk full') } } })
  await broken.d.changed('co')
  assert.equal(broken.shown.length, 0)
})

test('tomari:onScreen is the main window\'s only; anything but a company id is 「not shown」', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  const told: Array<string | null> = []
  registerTomariConversationIpc(ipc as never, {
    session: {} as never, gate: {} as never, isMainWindow: id => id === 1, onScreen: c => { told.push(c) },
  })
  const onScreen = handlers.get('tomari:onScreen')!
  onScreen({ sender: { id: 2 } }, 'co')
  assert.deepEqual(told, [])
  onScreen({ sender: { id: 1 } }, 'co')
  onScreen({ sender: { id: 1 } }, 42)
  onScreen({ sender: { id: 1 } }, null)
  assert.deepEqual(told, ['co', null, null])
})

test('main\'s 「とまり is in front」: the member who said so, in the focused window; a page that went forgets it', () => {
  let user: string | null = 'user_a'
  let focused = true
  const onScreen = createTomariOnScreen({ userId: () => user, focused: () => focused })
  assert.equal(onScreen.is('co'), false)
  onScreen.set('co')
  assert.equal(onScreen.is('co'), true)
  assert.equal(onScreen.is('other'), false)
  focused = false
  assert.equal(onScreen.is('co'), false)
  focused = true
  user = 'user_b'
  assert.equal(onScreen.is('co'), false)
  user = 'user_a'
  onScreen.clear()
  assert.equal(onScreen.is('co'), false)
  onScreen.set('co')
  onScreen.set(null)
  assert.equal(onScreen.is('co'), false)
})
