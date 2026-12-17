/**
 * 「伝える」 — words passed to another consultation (とまり T6; chat-and-agents.md "Passing words to another
 * consultation"; shared/relay.ts, electron/features/relay/mouth.ts, electron/features/tomari/relay.ts). Guards:
 * - words go without a press only when verbatim the person's own this turn, to the one consultation their words name;
 *   anything else is a proposal: nothing recorded, nothing sent; a press approves exactly the words it showed;
 * - never to the source itself, a consultation not in this company's history, or an automatic one; 3 per turn, 1 per target;
 * - written down before acting (pending before the offer, sending before the send); no record, no send;
 * - one id, one delivery: begin once; a relay found in the target is settled, never sent again; 「伝えられなかった」 /
 *   「届いたか分からない」 go again only with a press; cancel only while it waits;
 * - work for one sign-in never writes into the next person's とまり file, and the file keeps no words;
 * - the target's mark: agrees with the message id or marks nothing; survives an older app's re-save (the id); a relayed
 *   message is never the person's own words (no `memberTurn`), and never enters a running turn (409).
 */
import { test, after } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { UIMessage } from 'ai'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import {
  createRelayTurnBudget, isRelayedMessage, namedConsultation, readRelayOffer, relayRequestRefusal, relayTurnOutcome, relayAuthorized, relayMarkOf, relayMessageId, relayMessageText, relayTabStep,
  relayWordsOf, RELAY_PER_TURN, type RelayDelivery,
} from '../shared/relay'
import type { OwnWords } from '../shared/own-words'
import { createRelayMouth, type RelayOffer, type RelayRecorder } from '../electron/features/relay/mouth'
import { registerRelayIpc } from '../electron/features/relay/ipc'
import { createTomariRelay } from '../electron/features/tomari/relay'
import { createTomariStore } from '../electron/features/tomari/store'
import { ChatHistoryStore } from '../electron/chat-history-store'
import { sessionMessageToUIMessage, uiMessageToSessionMessage } from '../src/features/chat/chatSessionMessages'
import { latestMemberText } from '../shared/agents/second-opinion'
import { createOwnWordsMarks } from '../electron/features/chat/own-words'
import type { ChatSession } from '../shared/chat-history'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

const own = (...texts: string[]): OwnWords => ({ kind: 'own-words', texts })
const ASKED = own('さっきの見積もりの相談に、金額は税込でと伝えて')
const CONSULTATIONS = [{ id: 'est', title: '新TMの見積もり' }, { id: 'mtg', title: '来週の会議の準備' }, { id: 'tomari', title: 'とまり' }]

test('words go by themselves only when verbatim the person\'s, to the one consultation their words name', () => {
  const ok = { kind: 'own-words' as const, ownWords: ASKED, naming: '見積もり' }
  assert.equal(relayAuthorized('金額は税込で', 'est', ok, CONSULTATIONS), true)
  // とまり's rewording or an addition: a proposal.
  assert.equal(relayAuthorized('金額は税込で（10%）', 'est', ok, CONSULTATIONS), false)
  assert.equal(relayAuthorized('税込にしてください', 'est', ok, CONSULTATIONS), false)
  // Another target than the one named, or a naming that is not the person's, or names two consultations.
  assert.equal(relayAuthorized('金額は税込で', 'mtg', ok, CONSULTATIONS), false)
  assert.equal(relayAuthorized('金額は税込で', 'est', { ...ok, naming: '新TM' }, CONSULTATIONS), false)
  assert.equal(namedConsultation('見積もり', ASKED, [...CONSULTATIONS, { id: 'est2', title: '見積もりの続き' }]), null)
  // No own words this turn (an app line, a resume, a step), or none given: never.
  assert.equal(relayAuthorized('金額は税込で', 'est', null, CONSULTATIONS), false)
  assert.equal(relayAuthorized('金額は税込で', 'est', { ...ok, ownWords: own() }, CONSULTATIONS), false)
  // A press approves exactly the words it showed.
  assert.equal(relayAuthorized('税込にしてください', 'mtg', { kind: 'pressed', ownWords: own('税込にしてください') }, CONSULTATIONS), true)
  assert.equal(relayAuthorized('税込にしてください。急ぎで', 'mtg', { kind: 'pressed', ownWords: own('税込にしてください') }, CONSULTATIONS), false)
  assert.equal(relayAuthorized('a', 'mtg', { kind: 'pressed', ownWords: own('a', 'b') }, CONSULTATIONS), false)
})

test('the AI cannot steer the words elsewhere by picking another piece of the person\'s words as the name', () => {
  const titles = [...CONSULTATIONS, { id: 'amount', title: '金額の確認' }]
  // 「金額」 is the person's, and one title has it — but it is part of the words passed on.
  assert.equal(relayAuthorized('金額は税込で', 'amount', { kind: 'own-words', ownWords: ASKED, naming: '金額' }, titles), false)
  assert.equal(relayAuthorized('金額は税込で', 'est', { kind: 'own-words', ownWords: ASKED, naming: '見積もり' }, titles), true)
  // Kana alone names nothing (「の相談」 is in many titles' neighbourhood).
  assert.equal(namedConsultation('さっきの', ASKED, [{ id: 'x', title: 'さっきの件' }]), null)
})

test('one AI turn passes at most three, one per target', () => {
  const budget = createRelayTurnBudget()
  assert.equal(budget.take('a'), null)
  assert.equal(budget.take('a'), 'target-limit')
  assert.equal(budget.take('b'), null)
  assert.equal(budget.take('c'), null)
  assert.equal(RELAY_PER_TURN, 3)
  assert.equal(budget.take('d'), 'turn-limit')
})

test('the target\'s tab sends it as its next turn only: never while its AI works or asks, never twice', () => {
  const mark = { id: 'r1', from: 'tomari' as const }
  const idle = { messageIds: ['m1'], running: false, asksPerson: false, personWaiting: false }
  assert.equal(relayTabStep(idle, mark), 'deliver')
  assert.equal(relayTabStep({ ...idle, running: true }, mark), 'wait')
  assert.equal(relayTabStep({ ...idle, asksPerson: true }, mark), 'wait')
  assert.equal(relayTabStep({ ...idle, personWaiting: true }, mark), 'wait')
  assert.equal(relayTabStep({ ...idle, running: true, messageIds: [relayMessageId(mark)] }, mark), 'already')
})

test('a relay mark agrees with its message id or marks nothing; the id alone carries it after an older app', () => {
  const id = relayMessageId({ id: 'r1', from: 'tomari' })
  assert.deepEqual(relayMarkOf({ id, role: 'user', relay: { id: 'r1', from: 'tomari' } }), { id: 'r1', from: 'tomari' })
  assert.deepEqual(relayMarkOf({ id, role: 'user' }), { id: 'r1', from: 'tomari' })
  // The id decides: a field on a plain id marks nothing, one that disagrees changes nothing.
  assert.equal(relayMarkOf({ id: 'm-plain', role: 'user', relay: { id: 'r1', from: 'tomari' } }), null)
  assert.deepEqual(relayMarkOf({ id, role: 'user', relay: { id: 'r2', from: 'tomari' } }), { id: 'r1', from: 'tomari' })
  assert.equal(relayMarkOf({ id, role: 'assistant' }), null)
  assert.equal(relayMarkOf({ id: 'relay-someone-r1', role: 'user' }), null)
  assert.equal(relayWordsOf('tomari', relayMessageText('tomari', '金額は税込で')), '金額は税込で')
})

function relayUiMessage(text = relayMessageText('tomari', '金額は税込で')): UIMessage {
  const mark = { id: 'r1', from: 'tomari' as const }
  return { id: relayMessageId(mark), role: 'user', metadata: { appSent: true, relay: mark }, parts: [{ type: 'text', text }] }
}

test('a relayed message is never the person\'s own words, whatever an older app kept of it', () => {
  const live = relayUiMessage()
  assert.equal(latestMemberText([live]), '')
  // A field that disagrees with the id, or sits on a plain id, takes power away and never gives it back.
  const text = (id: string, relay: unknown): UIMessage => ({ id, role: 'user', metadata: { relay }, parts: [{ type: 'text', text: 'X' }] } as UIMessage)
  assert.equal(latestMemberText([text(relayMessageId({ id: 'r1', from: 'tomari' }), { id: 'r2', from: 'tomari' })]), '')
  assert.equal(latestMemberText([text('plain', { id: 'r2', from: 'tomari' })]), '')
  assert.equal(latestMemberText([text('plain', 'anything')]), '')
  assert.equal(isRelayedMessage({ id: 'plain', role: 'user' }), false)
  // An older app re-saved it: only the id, the words and (maybe not even) appSent are left.
  const stored = uiMessageToSessionMessage(live, new Date('2026-11-30T03:40:00Z'))
  const { relay: _r, appSent: _a, ...olderApp } = stored
  void _r; void _a
  const restored = sessionMessageToUIMessage(olderApp)
  assert.equal(latestMemberText([restored]), '')
  assert.equal(latestMemberText([{ ...restored, metadata: undefined }]), '')
  assert.deepEqual((restored.metadata as { relay?: unknown }).relay, { id: 'r1', from: 'tomari' })
  assert.equal((restored.metadata as { appSent?: unknown }).appSent, true)
})

test('the history keeps the mark through a save, an older app\'s re-save, and drops one the id contradicts', async () => {
  const root = makeTempDir('acb-relay-history-')
  roots.push(root)
  const store = new ChatHistoryStore(root, { writeDelayMs: 0 })
  const message = uiMessageToSessionMessage(relayUiMessage(), new Date('2026-11-30T03:40:00Z'))
  assert.deepEqual(message.relay, { id: 'r1', from: 'tomari' })
  const forged = { id: 'plain', role: 'user' as const, content: 'x', timestamp: '2026-11-30T03:41:00.000Z', relay: { id: 'r9', from: 'tomari' as const } }
  const session: ChatSession = { id: 's1', companyId: 'co', title: 't', messages: [message, forged], createdAt: '2026-11-30T03:40:00.000Z', updatedAt: '2026-11-30T03:40:00.000Z' }
  const saved = store.save('co', session)
  assert.equal(saved.status, 'saved')
  const kept = store.get('co', 's1')!
  assert.deepEqual(kept.messages[0].relay, { id: 'r1', from: 'tomari' })
  assert.equal('relay' in kept.messages[1], false)
  // An older app's renderer rebuilds the message without the field and its main saves what it was given.
  const { relay: _dropped, ...older } = kept.messages[0]
  void _dropped
  assert.equal(store.save('co', { ...kept, messages: [older, kept.messages[1]] }).status, 'saved')
  const after = store.get('co', 's1')!
  assert.deepEqual(relayMarkOf(after.messages[0]), { id: 'r1', from: 'tomari' })
  assert.equal(after.messages[0].content, relayMessageText('tomari', '金額は税込で'))
  // The new app's next save puts the field back from the id.
  assert.deepEqual(uiMessageToSessionMessage(sessionMessageToUIMessage(after.messages[0]), new Date()).relay, { id: 'r1', from: 'tomari' })
})

function memoryRecorder(fail: (delivery: RelayDelivery) => boolean = () => false) {
  const rows = new Map<string, { delivery: RelayDelivery; targetSessionId: string }>()
  const log: Array<[string, RelayDelivery]> = []
  const recorder: RelayRecorder = {
    recorded: id => rows.get(id) ?? null,
    put: entry => {
      if (fail(entry.delivery)) return false
      rows.set(entry.id, { delivery: entry.delivery, targetSessionId: entry.targetSessionId })
      log.push([entry.id, entry.delivery])
      return true
    },
  }
  return { recorder, rows, log, state: (id: string) => rows.get(id)?.delivery }
}

function mouthWorld(opts: { offer?: boolean; messages?: string[]; automatic?: string[] } = {}) {
  const offers: RelayOffer[] = []
  const withdrawn: string[] = []
  const messages = new Set(opts.messages ?? [])
  const seenAtOffer: Array<RelayDelivery | null> = []
  const rec = memoryRecorder()
  let n = 0
  const mouth = createRelayMouth({
    targets: {
      consultations: () => CONSULTATIONS,
      automatic: (_c, s) => (opts.automatic ?? []).includes(s),
      hasMessage: (_c, _s, m) => messages.has(m),
    },
    port: {
      offer: o => { seenAtOffer.push(rec.recorder.recorded(o.relayId)?.delivery ?? null); offers.push(o); return opts.offer ?? true },
      withdraw: id => { withdrawn.push(id) },
    },
    newId: () => `r${++n}`,
    log: { warn: () => {} },
  })
  const own = { kind: 'own-words' as const, ownWords: ASKED, naming: '見積もり' }
  const pass = (over: Partial<Parameters<typeof mouth.pass>[0]> = {}) => mouth.pass({
    companyId: 'co', sourceSessionId: 'tomari', targetSessionId: 'est', words: '金額は税込で', from: 'tomari', authority: own, recorder: rec.recorder, ...over,
  })
  return { mouth, pass, offers, withdrawn, messages, seenAtOffer, rec }
}

test('the mouth refuses the source itself, an unknown and an automatic consultation, and sends nothing for a proposal', () => {
  const w = mouthWorld({ automatic: ['mtg'] })
  assert.deepEqual(w.pass({ targetSessionId: 'tomari' }), { status: 'refused', reason: 'self' })
  assert.deepEqual(w.pass({ targetSessionId: 'other-company-or-pc' }), { status: 'refused', reason: 'not-found' })
  assert.deepEqual(w.pass({ targetSessionId: 'mtg', authority: { kind: 'pressed', ownWords: own('金額は税込で') } }), { status: 'refused', reason: 'automatic' })
  assert.equal(w.pass({ words: '金額は税込（10%）で' }).status, 'proposal')
  assert.equal(w.pass({ authority: null }).status, 'proposal')
  assert.deepEqual(w.offers, [])
  assert.deepEqual(w.rec.log, [])
})

test('the mouth writes pending before the offer and sending before the send; without a record nothing goes', () => {
  const w = mouthWorld()
  const first = w.pass()
  assert.deepEqual(first, { status: 'waiting', relayId: 'r1' })
  assert.deepEqual(w.seenAtOffer, ['pending'])
  assert.equal(w.offers[0].messageId, relayMessageId({ id: 'r1', from: 'tomari' }))
  assert.equal(w.offers[0].text, relayMessageText('tomari', '金額は税込で'))
  // Only the target's tab, once.
  assert.equal(w.mouth.begin('r1', 'co', 'mtg'), false)
  assert.equal(w.mouth.begin('r1', 'co', 'est'), true)
  assert.equal(w.rec.state('r1'), 'sending')
  assert.equal(w.mouth.begin('r1', 'co', 'est'), false)
  assert.equal(w.mouth.cancel('r1'), false, 'too late once it is being sent')
  assert.equal(w.mouth.settle('r1', 'co', 'est', 'delivered'), true)
  assert.equal(w.rec.state('r1'), 'delivered')
  assert.equal(w.mouth.begin('r1', 'co', 'est'), false)

  const none = mouthWorld()
  const failing = memoryRecorder(() => true)
  assert.deepEqual(none.pass({ recorder: failing.recorder }), { status: 'refused', reason: 'not-recorded' })
  assert.deepEqual(none.offers, [])
})

test('one id is delivered once: found in the target it is settled, and failed or unsure go again only by a press', () => {
  const w = mouthWorld({ offer: false })
  assert.deepEqual(w.pass(), { status: 'failed', relayId: 'r1' })
  assert.equal(w.rec.state('r1'), 'failed')
  // The AI (own words) cannot send it again; the person's press can.
  assert.deepEqual(w.pass({ relayId: 'r1' }), { status: 'refused', reason: 'not-pressed' })
  w.rec.rows.set('r1', { delivery: 'unsure', targetSessionId: 'est' })
  assert.deepEqual(w.pass({ relayId: 'r1' }), { status: 'refused', reason: 'not-pressed' })
  // 「届いたか分からない」 that did arrive: settled, not offered again.
  w.messages.add(relayMessageId({ id: 'r1', from: 'tomari' }))
  const offered = w.offers.length
  assert.deepEqual(w.pass({ relayId: 'r1', authority: { kind: 'pressed', ownWords: own('金額は税込で') } }), { status: 'delivered', relayId: 'r1' })
  assert.equal(w.offers.length, offered)
  assert.equal(w.rec.state('r1'), 'delivered')
  assert.deepEqual(w.pass({ relayId: 'r1', authority: { kind: 'pressed', ownWords: own('金額は税込で') } }), { status: 'refused', reason: 'settled' })
})

test('a send refused as busy goes back to waiting, written down first; a record that cannot be written sends nothing', () => {
  const w = mouthWorld()
  w.pass()
  assert.equal(w.mouth.requeue('r1', 'co', 'est'), false, 'not being sent')
  assert.equal(w.mouth.begin('r1', 'co', 'est'), true)
  assert.equal(w.mouth.requeue('r1', 'co', 'mtg'), false, 'another tab')
  assert.equal(w.mouth.requeue('r1', 'co', 'est'), true)
  assert.equal(w.rec.state('r1'), 'pending')
  assert.equal(w.mouth.begin('r1', 'co', 'est'), true, 'its next turn')

  // `pending` written, `sending` not: no send, and it still waits (the tab may ask again, the person may take it back).
  let refuseSending = true
  const flaky = memoryRecorder(delivery => delivery === 'sending' && refuseSending)
  const v = mouthWorld()
  v.pass({ recorder: flaky.recorder })
  assert.equal(v.mouth.begin('r1', 'co', 'est'), false)
  assert.equal(flaky.state('r1'), 'pending')
  refuseSending = false
  assert.equal(v.mouth.begin('r1', 'co', 'est'), true)
})

test('a relay sent again goes only to the consultation it was for', () => {
  const w = mouthWorld({ offer: false })
  w.pass()
  assert.deepEqual(w.pass({ relayId: 'r1', targetSessionId: 'mtg', authority: { kind: 'pressed', ownWords: own('金額は税込で') } }), { status: 'refused', reason: 'other-target' })
  assert.equal(w.offers.filter(o => o.sessionId === 'mtg').length, 0)
})

test('a tab may say it was there already only when the history has it; cancel works only while it waits', () => {
  const w = mouthWorld()
  w.pass()
  assert.equal(w.mouth.settle('r1', 'co', 'est', 'delivered'), false, 'not sent and not in the history')
  assert.equal(w.mouth.settle('r1', 'co', 'mtg', 'failed'), false, 'another tab')
  w.messages.add(relayMessageId({ id: 'r1', from: 'tomari' }))
  assert.equal(w.mouth.settle('r1', 'co', 'est', 'delivered'), true)
  w.pass({ targetSessionId: 'est', relayId: undefined })
  assert.equal(w.mouth.cancel('r2'), true)
  assert.deepEqual(w.withdrawn, ['r2'])
  assert.equal(w.rec.state('r2'), 'cancelled')
  assert.equal(w.mouth.begin('r2', 'co', 'est'), false)
})

test('とまり\'s relays write for the person the turn started for, by id only, and keep a turn\'s budget', () => {
  const root = makeTempDir('acb-relay-tomari-')
  roots.push(root)
  let user = 'user_a'
  let session: string[] = ['cookie-a']
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => user, session: () => session, log: { warn: () => {} } })
  const w = mouthWorld()
  const relay = createTomariRelay({ mouth: w.mouth, store })
  const turn = relay.forTurn({ companyId: 'co1', tomariSessionId: 'tomari', ownWords: own('見積もりの相談と会議の相談に、金額は税込でと伝えて') })
  assert.equal(turn.tell({ targetSessionId: 'est', words: '金額は税込で', naming: '見積もり' }).status, 'waiting')
  assert.deepEqual(turn.tell({ targetSessionId: 'est', words: '金額は税込で', naming: '見積もり' }), { status: 'refused', reason: 'target-limit' })
  const file = fs.readFileSync(path.join(root, 'tomari', 'user_a', 'co1', 'state.json'), 'utf8')
  assert.equal(file.includes('税込'), false, 'the words never reach とまり\'s file')
  assert.deepEqual(store.read('co1')!.state.relays.map(r => [r.targetSessionId, r.delivery]), [['est', 'pending']])
  // Another person signs in while it waits: nothing is written into their file, and the turn writes nothing more.
  user = 'user_b'
  session = ['cookie-b']
  assert.equal(w.mouth.begin('r1', 'co1', 'est'), false)
  assert.deepEqual(store.read('co1')!.state.relays, [], 'the next person\'s とまり knows nothing of it')
  assert.deepEqual(turn.tell({ targetSessionId: 'mtg', words: '金額は税込で', naming: '会議' }), { status: 'refused', reason: 'not-recorded' })
  assert.equal(fs.existsSync(path.join(root, 'tomari', 'user_b')), false)
  // A turn without the person's own words (resume, app line): proposals only.
  user = 'user_a'
  session = ['cookie-a2']
  const quiet = relay.forTurn({ companyId: 'co1', tomariSessionId: 'tomari', ownWords: null })
  assert.equal(quiet.tell({ targetSessionId: 'est', words: '金額は税込で', naming: '見積もり' }).status, 'proposal')
})

const ENTER = { type: 'keyDown', key: 'Enter', meta: true }

async function chatServer(cliPath: string, marks?: ReturnType<typeof createOwnWordsMarks>) {
  const { startChatServer } = await import('../electron/chat-server')
  const asked: Array<boolean | undefined> = []
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => cliPath, listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    createRecordTools: async request => { asked.push(request.memberTurn); return null },
    ...(marks ? { redeemOwnWords: (ids: unknown, target: { companyId: string; conversationId: string; text: string }) => marks.redeem(ids, target) } : {}),
  })
  const post = (body: Record<string, unknown>, signal?: AbortSignal) => fetch(`http://127.0.0.1:${server.port}/api/chat`, {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyId: 'co', companyRootPath: os.tmpdir(), appSessionId: 'conv-1', ...body }),
  })
  return { server, asked, post }
}

test('a relayed message never gives its turn the person\'s power, even with a mark presented', async () => {
  const marks = createOwnWordsMarks({ now: () => 1_000 })
  const text = relayMessageText('tomari', '金額は税込で')
  marks.noteInput(1, ENTER)
  const mark = marks.issue(1, { companyId: 'co', conversationId: 'conv-1', text })!
  const { server, asked, post } = await chatServer('/test/claude', marks)
  const abort = new AbortController()
  // Without `appSent` (an older app kept only the id): the id alone keeps the person's power away.
  const { metadata: _m, ...bare } = relayUiMessage(text)
  void _m
  try {
    const res = await post({ messages: [bare], ownWordsMarks: [mark] }, abort.signal)
    await res.text().catch(() => '')
  } catch { /* the turn itself is not what is tested */ } finally {
    abort.abort()
    server.server.close()
  }
  assert.deepEqual(asked, [false])
})

test('a consultation is busy for relayed words from a request\'s arrival until its response ends, and only that one', async () => {
  const { createChatTurns } = await import('../electron/chat-turns')
  const turns = createChatTurns()
  assert.equal(turns.isBusy('conv-1'), false)
  const release = turns.preparing('conv-1')
  assert.equal(turns.isBusy('conv-1'), true)
  assert.equal(turns.isBusy('conv-2'), false)
  const response = turns.track({ appSessionId: 'conv-1', companyId: 'co' }, new AbortController().signal)
  release()
  release()
  assert.equal(turns.isBusy('conv-1'), true, 'its response runs')
  response.end()
  assert.equal(turns.isBusy('conv-1'), false)
  // A stopped response no longer holds it.
  const stopped = new AbortController()
  turns.track({ appSessionId: 'conv-1', companyId: 'co' }, stopped.signal)
  stopped.abort()
  assert.equal(turns.isBusy('conv-1'), false)
})

test('words relayed while another request of the consultation is still being prepared wait too (no interleaving)', async () => {
  const { startChatServer } = await import('../electron/chat-server')
  let release!: () => void
  const held = new Promise<null>(resolve => { release = () => resolve(null) })
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    // The ordinary request pauses in its preparation, before its response runs.
    createRecordTools: () => held,
  })
  const post = (body: Record<string, unknown>, signal?: AbortSignal) => fetch(`http://127.0.0.1:${server.port}/api/chat`, {
    method: 'POST', signal,
    headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ companyId: 'co', companyRootPath: os.tmpdir(), appSessionId: 'conv-1', ...body }),
  })
  const first = new AbortController()
  try {
    const ordinary = post({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: '資料を作って' }] }] }, first.signal).catch(() => null)
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal(server.turns.isRunning('conv-1'), false, 'still preparing')
    // Without the hold it would join the paused preparation instead (no answer in time = not refused).
    const res = await post({ messages: [relayUiMessage()] }, AbortSignal.timeout(3_000)).catch(() => null)
    assert.equal(res?.status, 409)
    await res?.text().catch(() => '')
    release()
    first.abort()
    await ordinary
  } finally {
    release()
    first.abort()
    server.server.close()
  }
})

test('an offer the window gets is read strictly: its id, mark and message id agree, or it is no offer', () => {
  const good = { relayId: 'r1', companyId: 'co', sessionId: 'est', mark: { id: 'r1', from: 'tomari' }, messageId: 'relay-tomari-r1', text: 'x', reopen: false }
  assert.deepEqual(readRelayOffer(good), good)
  assert.equal(readRelayOffer({ ...good, messageId: 'plain' }), null)
  assert.equal(readRelayOffer({ ...good, relayId: 'r2' }), null)
  assert.equal(readRelayOffer({ ...good, mark: { id: 'r1', from: 'someone' } }), null)
  assert.equal(readRelayOffer({ ...good, reopen: 'yes' }), null)
})

test('a relayed turn: delivered once read, busy goes back, refused before the turn = failed, broken after = unsure', () => {
  assert.equal(relayTurnOutcome({ status: 'ready', replied: true, refusal: null }), 'delivered')
  // Stopped after the request was taken: the AI may have read it.
  assert.equal(relayTurnOutcome({ status: 'ready', replied: false, refusal: null }), 'delivered')
  assert.equal(relayTurnOutcome({ status: 'error', replied: true, refusal: null }), 'delivered')
  assert.equal(relayTurnOutcome({ status: 'error', replied: false, refusal: 'busy' }), 'requeue')
  assert.equal(relayTurnOutcome({ status: 'error', replied: false, refusal: 'refused' }), 'failed')
  // A stream that broke, a disconnect: it may have reached the AI — never called 「伝えられなかった」.
  assert.equal(relayTurnOutcome({ status: 'error', replied: false, refusal: null }), 'unsure')
  // Only the chat server's JSON refusal counts as refused before the turn.
  assert.equal(relayRequestRefusal(new Error(JSON.stringify({ error: '作業中', code: 'RELAY_TARGET_BUSY' }))), 'busy')
  assert.equal(relayRequestRefusal(new Error(JSON.stringify({ error: '止めています', code: 'AI_STOPPED' }))), 'refused')
  assert.equal(relayRequestRefusal(new Error('Claude Code process exited with code 1')), null)
  assert.equal(relayRequestRefusal(new TypeError('Failed to fetch')), null)
  assert.equal(relayRequestRefusal(new Error('RELAY_TARGET_BUSY somewhere in a reply')), null)
})

test('only a window that shows the target consultation may begin, requeue or settle its relay', async () => {
  const w = mouthWorld()
  w.pass()
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  registerRelayIpc(ipc as never, { mouth: w.mouth, showsConsultation: (event: { shows: string }, _c: string, sessionId: string) => event.shows === sessionId })
  const call = (channel: string, shows: string, ...args: unknown[]) => handlers.get(channel)!({ shows }, ...args)
  // Another consultation's window, or one naming the target while showing another: nothing changes.
  assert.deepEqual(await call('relay:begin', 'mtg', 'r1', 'co', 'est'), { ok: false })
  assert.deepEqual(await call('relay:begin', 'mtg', 'r1', 'co', 'mtg'), { ok: false })
  assert.deepEqual(await call('relay:settle', 'mtg', 'r1', 'co', 'est', 'failed'), { ok: false })
  assert.equal(w.rec.state('r1'), 'pending')
  assert.deepEqual(await call('relay:begin', 'est', 'r1', 'co', 'est'), { ok: true })
  assert.deepEqual(await call('relay:requeue', 'mtg', 'r1', 'co', 'est'), { ok: false })
  assert.deepEqual(await call('relay:requeue', 'est', 'r1', 'co', 'est'), { ok: true })
  assert.deepEqual(await call('relay:begin', 'est', 'r1', 'co', 'est'), { ok: true })
  assert.deepEqual(await call('relay:settle', 'est', 'r1', 'co', 'est', 'delivered'), { ok: true })
  assert.equal(w.rec.state('r1'), 'delivered')
})

test('a begin refused only because 「送るところ」 could not be written keeps the relay the tab\'s; unsure only once sending', async () => {
  let refuseSending = true
  const flaky = memoryRecorder(delivery => delivery === 'sending' && refuseSending)
  const w = mouthWorld()
  w.pass({ recorder: flaky.recorder })
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  registerRelayIpc(ipc as never, { mouth: w.mouth, showsConsultation: () => true })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)
  assert.deepEqual(await call('relay:begin', 'r1', 'co', 'est'), { ok: false, wait: true })
  assert.deepEqual(await call('relay:begin', 'r9', 'co', 'est'), { ok: false })
  // 「届いたか分からない」 is no answer for one that was never being sent.
  assert.equal(w.mouth.settle('r1', 'co', 'est', 'unsure'), false)
  refuseSending = false
  assert.deepEqual(await call('relay:begin', 'r1', 'co', 'est'), { ok: true })
  assert.equal(w.mouth.settle('r1', 'co', 'est', 'unsure'), true)
  assert.equal(flaky.state('r1'), 'unsure')
})

test('only the person\'s press reopens a consultation no tab shows (the offer says so)', () => {
  const w = mouthWorld()
  w.pass()
  w.pass({ targetSessionId: 'mtg', words: '税込で', authority: { kind: 'pressed', ownWords: own('税込で') } })
  assert.deepEqual(w.offers.map(o => [o.sessionId, o.reopen]), [['est', false], ['mtg', true]])
})
