/**
 * 「頼んだこと」's states (とまり design 2026-11-30 §3-3, T1; client/shared/tomari-requests.ts). Guards:
 * - an unpressed card keeps a request 「あなたの番です」 even when everything else looks finished — 「済みました」
 *   comes from records and cards only (invariant 5; the facts carry no text at all, checked by the typecheck);
 * - 「結果が届いています」 is not 「済みました」 until the member saw the result and the linked records are closed;
 * - anything that cannot be confirmed (the consultation gone, a record no longer readable, words that may not have
 *   arrived) is 「分かりません」, never guessed as 「済みました」;
 * - the top state wins (止まりました over あなたの番です over 進めています …);
 * - after the app was closed nothing goes on by itself, and words that may have arrived are never sent again by the app;
 * - ② within あなたの番です the longest waiting comes first, the states keep their order, ⌘K picks the longest;
 * - ⑤ the note on 進めています appears only from 30 minutes on, only for 進めています, never from a clock turned back;
 * - 済みました leaves the list after a day.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  TOMARI_REQUEST_STATES, TOMARI_REQUEST_STATE_WORDS, TOMARI_STILL_AFTER_MS, TOMARI_DONE_SHOWN_MS,
  tomariAfterRestart, tomariNextYourTurn, tomariRelayMaySendItself, tomariRequestListed, tomariRequestOrder,
  tomariRequestState, tomariStateSince, tomariStillFor, tomariStillWords, tomariWaitedWords,
  type TomariRequestFacts,
} from '../shared/tomari-requests'

const facts = (over: Partial<TomariRequestFacts> = {}): TomariRequestFacts => ({
  handoff: null, records: [], relays: [], unpressedCards: 0, aiStopped: false, ...over,
})
const MIN = 60_000

test('an unpressed card keeps it the member\'s turn, whatever else is finished', () => {
  assert.equal(tomariRequestState(facts({ unpressedCards: 1, records: ['closed'], handoff: { status: 'finished', resultSeen: true } })), 'yourTurn')
  assert.equal(tomariRequestState(facts({ unpressedCards: 0, records: ['closed'], handoff: { status: 'finished', resultSeen: true } })), 'done')
})

test('a finished handoff is 結果が届いています until seen, then waits on its open records, then is done', () => {
  assert.equal(tomariRequestState(facts({ handoff: { status: 'finished', resultSeen: false } })), 'result')
  assert.equal(tomariRequestState(facts({ handoff: { status: 'finished', resultSeen: true }, records: ['othersTurn', 'closed'] })), 'waiting')
  assert.equal(tomariRequestState(facts({ handoff: { status: 'finished', resultSeen: true }, records: ['closed'] })), 'done')
  // No linked record: seeing the result is enough.
  assert.equal(tomariRequestState(facts({ handoff: { status: 'finished', resultSeen: true } })), 'done')
})

test('what cannot be confirmed is 分かりません, never 済みました', () => {
  assert.equal(tomariRequestState(facts({ handoff: { status: 'gone', resultSeen: false } })), 'unknown')
  assert.equal(tomariRequestState(facts({ records: ['closed', 'unreadable'] })), 'unknown')
  assert.equal(tomariRequestState(facts({ relays: ['delivered', 'unsure'] })), 'unknown')
  // The member saw the result before the consultation went away: that part is settled.
  assert.equal(tomariRequestState(facts({ handoff: { status: 'gone', resultSeen: true }, records: ['closed'] })), 'done')
})

test('the top state wins', () => {
  const all = facts({
    handoff: { status: 'failed', resultSeen: false }, unpressedCards: 1, records: ['othersTurn', 'yourTurn'], relays: ['pending'],
  })
  assert.equal(tomariRequestState(all), 'stopped')
  assert.equal(tomariRequestState({ ...all, handoff: { status: 'working', resultSeen: false } }), 'yourTurn')
  assert.equal(tomariRequestState({ ...all, handoff: { status: 'working', resultSeen: false }, unpressedCards: 0, records: ['othersTurn'] }), 'working')
  assert.equal(tomariRequestState(facts({ handoff: { status: 'finished', resultSeen: false }, records: ['othersTurn'] })), 'waiting')
  assert.equal(tomariRequestState(facts({ handoff: { status: 'finished', resultSeen: false }, relays: ['unsure'] })), 'result')
  assert.deepEqual([...TOMARI_REQUEST_STATES], ['stopped', 'yourTurn', 'working', 'waiting', 'result', 'done', 'unknown'])
  assert.deepEqual(TOMARI_REQUEST_STATES.map(s => TOMARI_REQUEST_STATE_WORDS[s]),
    ['止まりました', 'あなたの番です', '進めています', '待っています', '結果が届いています', '済みました', '分かりません'])
})

test('止まりました: a failed or cut-off handoff, words not passed on, or the AI stopped while it would work', () => {
  for (const status of ['failed', 'interrupted', 'notStarted'] as const) {
    assert.equal(tomariRequestState(facts({ handoff: { status, resultSeen: false } })), 'stopped', status)
  }
  assert.equal(tomariRequestState(facts({ relays: ['failed'] })), 'stopped')
  assert.equal(tomariRequestState(facts({ handoff: { status: 'working', resultSeen: false }, aiStopped: true })), 'stopped')
  assert.equal(tomariRequestState(facts({ handoff: { status: 'queued', resultSeen: false }, aiStopped: true })), 'stopped')
  // The AI being stopped does not turn a finished one into 止まりました.
  assert.equal(tomariRequestState(facts({ handoff: { status: 'finished', resultSeen: false }, aiStopped: true })), 'result')
})

test('after the app was closed nothing goes on by itself', () => {
  assert.equal(tomariAfterRestart('working'), 'interrupted')
  assert.equal(tomariAfterRestart('queued'), 'notStarted')
  assert.equal(tomariAfterRestart('pending'), 'failed')
  assert.equal(tomariAfterRestart('sending'), 'unsure')
  for (const kept of ['finished', 'needsYou', 'failed', 'gone', 'delivered', 'cancelled', 'unsure'] as const) {
    assert.equal(tomariAfterRestart(kept as never), kept)
  }
  // So a request whose handoff was working is 止まりました after a restart, not 進めています.
  assert.equal(tomariRequestState(facts({ handoff: { status: tomariAfterRestart('working'), resultSeen: false } })), 'stopped')
})

test('words that failed or may have arrived are never sent again by the app itself', () => {
  assert.equal(tomariRelayMaySendItself('pending'), true)
  for (const d of ['sending', 'delivered', 'failed', 'unsure', 'cancelled'] as const) assert.equal(tomariRelayMaySendItself(d), false, d)
})

test('② the longest waiting あなたの番 first; the states keep their order; ⌘K picks the longest', () => {
  const items = [
    { id: 'w', state: 'working' as const, since: 1 },
    { id: 'y-new', state: 'yourTurn' as const, since: 500 },
    { id: 's', state: 'stopped' as const, since: 900 },
    { id: 'y-old', state: 'yourTurn' as const, since: 100 },
    { id: 'r1', state: 'result' as const, since: 50 },
    { id: 'r2', state: 'result' as const, since: 10 },
  ]
  assert.deepEqual(tomariRequestOrder(items).map(i => i.id), ['s', 'y-old', 'y-new', 'w', 'r1', 'r2'])
  assert.equal(tomariNextYourTurn(items)?.id, 'y-old')
  assert.equal(tomariNextYourTurn(items.filter(i => i.state !== 'yourTurn')), null)
})

test('the time a state began is kept while it stays and restarts when it changes', () => {
  assert.equal(tomariStateSince(null, 'yourTurn', 10), 10)
  assert.equal(tomariStateSince({ state: 'yourTurn', since: 10 }, 'yourTurn', 99), 10)
  assert.equal(tomariStateSince({ state: 'yourTurn', since: 10 }, 'working', 99), 99)
})

test('済みました leaves the list after a day; other states stay', () => {
  assert.equal(tomariRequestListed({ state: 'done', since: 0 }, TOMARI_DONE_SHOWN_MS - 1), true)
  assert.equal(tomariRequestListed({ state: 'done', since: 0 }, TOMARI_DONE_SHOWN_MS), false)
  assert.equal(tomariRequestListed({ state: 'unknown', since: 0 }, 10 * TOMARI_DONE_SHOWN_MS), true)
})

test('⑤ the still note: only 進めています, only from 30 minutes, never from a clock turned back', () => {
  const now = 1_000 * MIN
  assert.equal(tomariStillFor('working', now - TOMARI_STILL_AFTER_MS + 1, now), null)
  assert.equal(tomariStillFor('working', now - TOMARI_STILL_AFTER_MS, now), TOMARI_STILL_AFTER_MS)
  assert.equal(tomariStillFor('waiting', now - 120 * MIN, now), null)
  assert.equal(tomariStillFor('working', null, now), null)
  assert.equal(tomariStillFor('working', now + 120 * MIN, now), null)
  assert.equal(tomariStillWords(30 * MIN), '30分 動きがありません')
  assert.equal(tomariStillWords(135 * MIN), '2時間 動きがありません')
  assert.equal(tomariWaitedWords(130 * MIN), '2時間待ち')
  assert.equal(tomariWaitedWords(3 * 24 * 60 * MIN), '3日待ち')
  assert.equal(tomariWaitedWords(-5 * MIN), '0分待ち')
})
