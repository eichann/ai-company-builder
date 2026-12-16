/**
 * 「〇〇の相談に伝えて」 into a running turn (owner decision 2026-12-17 A; chat-and-agents.md "Passing words to another
 * consultation" → "Into a running turn"). Guards:
 * - only the person's own words, when they explicitly asked to tell the consultation they named (`relayMaySteer`):
 *   never とまり's wording, a quote, a press of とまり's proposal, a negated, conditional or "later" request;
 * - written down as being sent before the push; read → delivered and never offered as a next turn; not taken (no turn,
 *   no steering) → back to waiting and offered as before; read too late → offered with the unread part to take away;
 *   a push that broke → unsure, never sent twice;
 * - only a running turn of that company's consultation takes it, under the relay's own id (never the person's typing);
 * - "never twice" finds a relay pushed into a reply.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  historyHasRelay, readRelayOffer, relayMaySteer, relayMessageId, relayMessageText, relaySteerPartId, steeredRelayMark, type RelayAuthority, type RelayDelivery,
} from '../shared/relay'
import { STEER_PART_TYPE, STEER_LABEL, STEERED_RELAY_LABEL, steerAsText } from '../shared/steer'
import type { OwnWords } from '../shared/own-words'
import { createRelayMouth, type RelayOffer, type RelayRecorder, type RelaySteerPort } from '../electron/features/relay/mouth'
import { createChatTurns } from '../electron/chat-turns'

const own = (...texts: string[]): OwnWords => ({ kind: 'own-words', texts })
const asked = (text: string, naming = '見積もり'): RelayAuthority => ({ kind: 'own-words', ownWords: own(text), naming })
const WORDS = '金額は税込で'

test('only words the person explicitly asked to tell the consultation they named may go into its running turn', () => {
  assert.equal(relayMaySteer(WORDS, asked('さっきの見積もりの相談に、金額は税込でと伝えて')), true)
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談に伝えて：金額は税込で')), true)
  assert.equal(relayMaySteer(WORDS, asked('見積もりのほうに、金額は税込でって言っといて')), true)
  // The words passed on may say no themselves: only the request to tell is judged.
  assert.equal(relayMaySteer('金額は税込にしないで', asked('見積もりの相談に、金額は税込にしないでと伝えて')), true)
  // No request to tell, a negated or conditional one, one asked for later: the next turn, as before.
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談は、金額は税込でいい')), false)
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談には、金額は税込でと伝えないで')), false)
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談に、金額は税込でと伝えてもいいか')), false)
  assert.equal(relayMaySteer(WORDS, asked('もし見積もりの相談が終わってなければ、金額は税込でと伝えて')), false)
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談が終わってから、金額は税込でと伝えて')), false)
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談に、あとで金額は税込でと伝えて')), false)
  // The name in another sentence than the request.
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談のこと。金額は税込でと伝えて')), false)
  // Every place the name occurs must agree.
  assert.equal(relayMaySteer(WORDS, asked('見積もりの相談に、金額は税込でと伝えて。見積もりのほうは待って')), false)
  // Never とまり's wording, a quote, a press (of とまり's proposal, ①, ③) or a naming that is not the person's.
  const ok = asked('見積もりの相談に、金額は税込でと伝えて')
  assert.equal(relayMaySteer(WORDS, ok, { quote: 'A社の回答' }), false)
  assert.equal(relayMaySteer(WORDS, ok, { wording: { basis: '税込で' } }), false)
  assert.equal(relayMaySteer(WORDS, { kind: 'pressed', ownWords: own(WORDS) }), false)
  assert.equal(relayMaySteer(WORDS, { kind: 'basis', ownWords: own('見積もりの相談に、金額は税込でと伝えて'), basis: '税込で', startedBySource: ['est'] }), false)
  assert.equal(relayMaySteer(WORDS, { ...ok, naming: '請求書' } as RelayAuthority), false)
  assert.equal(relayMaySteer(WORDS, null), false)
})

function memoryRecorder() {
  const rows = new Map<string, { delivery: RelayDelivery; targetSessionId: string }>()
  const log: RelayDelivery[] = []
  const recorder: RelayRecorder = {
    recorded: id => rows.get(id) ?? null,
    put: entry => { rows.set(entry.id, { delivery: entry.delivery, targetSessionId: entry.targetSessionId }); log.push(entry.delivery); return true },
  }
  return { recorder, log, state: (id: string) => rows.get(id)?.delivery }
}

function world(answer: Awaited<ReturnType<RelaySteerPort['steer']>> | 'throw') {
  const rec = memoryRecorder()
  const offers: RelayOffer[] = []
  const pushes: Array<{ companyId: string; sessionId: string; text: string; state: RelayDelivery | undefined }> = []
  const mouth = createRelayMouth({
    targets: { consultations: () => [{ id: 'est', title: '新TMの見積もり' }, { id: 'tomari', title: 'とまり' }], automatic: () => false, hasMessage: () => false },
    port: { offer: o => { offers.push(o); return true }, withdraw: () => {} },
    steer: {
      steer: async (companyId, sessionId, text) => {
        pushes.push({ companyId, sessionId, text, state: rec.state('r1') })
        if (answer === 'throw') throw new Error('broken')
        return answer
      },
    },
    newId: () => 'r1',
    log: { warn: () => {} },
  })
  const pass = (authority: RelayAuthority) => mouth.pass({ companyId: 'co', sourceSessionId: 'tomari', targetSessionId: 'est', words: WORDS, from: 'tomari', authority, recorder: rec.recorder })
  return { mouth, rec, offers, pushes, pass }
}
const settle = () => new Promise<void>(resolve => setImmediate(resolve))
const ASKED = asked('見積もりの相談に、金額は税込でと伝えて')

test('read in the running turn: written as being sent first, delivered, never offered as a next turn', async () => {
  const w = world('delivered')
  assert.deepEqual(w.pass(ASKED), { status: 'waiting', relayId: 'r1', steering: true })
  await settle()
  assert.deepEqual(w.pushes, [{ companyId: 'co', sessionId: 'est', text: relayMessageText('tomari', WORDS), state: 'sending' }])
  assert.deepEqual(w.rec.log, ['pending', 'sending', 'delivered'])
  assert.deepEqual(w.offers, [])
  assert.equal(w.mouth.waitsFor('co', 'est'), false)
})

test('no turn can take it: back to waiting, then offered as the next turn as before; nothing to take away', async () => {
  const w = world('unavailable')
  w.pass(ASKED)
  await settle()
  assert.deepEqual(w.rec.log, ['pending', 'sending', 'pending'])
  assert.equal(w.offers.length, 1)
  assert.equal(w.offers[0].unreadSteerPartId, undefined)
  // The tab then sends it as usual.
  assert.equal(w.mouth.begin('r1', 'co', 'est'), true)
})

test('read too late: offered as the next turn with the unread part to take away', async () => {
  const w = world('not-delivered')
  w.pass(ASKED)
  await settle()
  assert.equal(w.rec.state('r1'), 'pending')
  assert.equal(w.offers[0].unreadSteerPartId, relaySteerPartId({ id: 'r1', from: 'tomari' }))
})

test('a push that broke may have arrived: 「届いたか分からない」, never offered again by itself', async () => {
  const w = world('throw')
  w.pass(ASKED)
  await settle()
  assert.equal(w.rec.state('r1'), 'unsure')
  assert.deepEqual(w.offers, [])
})

test('anything the person did not explicitly ask to tell goes as the next turn, never pushed', async () => {
  const w = world('delivered')
  assert.deepEqual(w.pass(asked('見積もりの相談は、金額は税込で')), { status: 'waiting', relayId: 'r1' })
  await settle()
  assert.deepEqual(w.pushes, [])
  assert.equal(w.offers.length, 1)
})

test('only a running turn of that company\'s consultation takes it, under the relay\'s own id', async () => {
  const turns = createChatTurns(10)
  const mark = { id: 'r1', from: 'tomari' as const }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- chunks as the test reads them
  const pushed: any[] = []
  const open = turns.open('est', { push: chunk => pushed.push(chunk) }, { suggestions: false })
  open.steering.attach({ send: async (_text, accepted) => { accepted(); return 'delivered' } })
  // Opened but no response runs (or another company's runs): nothing goes in.
  assert.equal((await turns.steerRelay('est', 'co', 'x', mark)).status, 'unavailable')
  const other = turns.track({ appSessionId: 'est', companyId: 'other' }, new AbortController().signal)
  assert.equal((await turns.steerRelay('est', 'co', 'x', mark)).status, 'unavailable')
  other.end()
  const running = turns.track({ appSessionId: 'est', companyId: 'co' }, new AbortController().signal)
  assert.deepEqual(await turns.steerRelay('est', 'co', relayMessageText('tomari', WORDS), mark), { status: 'delivered', id: relayMessageId(mark) })
  assert.equal(pushed.length, 1)
  assert.equal(pushed[0].type, STEER_PART_TYPE)
  assert.equal(pushed[0].id, relaySteerPartId(mark))
  assert.deepEqual(steeredRelayMark(pushed[0].data), mark)
  running.end()
  // The person's own steering never carries a relay's id.
  const mine = await turns.steer('est', '表にして')
  assert.equal(steeredRelayMark({ id: mine.id }), null)
})

test('a pushed relay reads as とまり\'s, never the person\'s typing, and "never twice" finds it', () => {
  const record = { id: relayMessageId({ id: 'r1', from: 'tomari' }), text: relayMessageText('tomari', WORDS) }
  assert.match(steerAsText(record), new RegExp(STEERED_RELAY_LABEL.replace(/[()（）]/g, '.')))
  assert.doesNotMatch(steerAsText(record), new RegExp(STEER_LABEL))
  assert.match(steerAsText({ id: 'abc', text: 'x' }), new RegExp(STEER_LABEL))
  const messages = [{ id: 'u1' }, { id: 'a1', steerInstructions: [record] }]
  assert.equal(historyHasRelay(messages, record.id), true)
  assert.equal(historyHasRelay(messages, relayMessageId({ id: 'r2', from: 'tomari' })), false)
})

test('an offer names only its own unread part', () => {
  const mark = { id: 'r1', from: 'tomari' as const }
  const base = { relayId: 'r1', companyId: 'co', sessionId: 'est', mark, messageId: relayMessageId(mark), text: 'x', reopen: false }
  assert.equal(readRelayOffer({ ...base, unreadSteerPartId: relaySteerPartId(mark) })?.unreadSteerPartId, relaySteerPartId(mark))
  assert.equal(readRelayOffer({ ...base, unreadSteerPartId: 'steer-someone-else' })?.unreadSteerPartId, undefined)
})
