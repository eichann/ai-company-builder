// ⌘F within a consultation (chat UI memo 2026-12-16 item 5): a hit in an old message is found (not only the drawn
// window), the app's instructions to the AI are never searched, and the marked words are the ones found.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { pluginStepFirstMessage } from '../../../shared/ai-turn-steps/plugin'
import { conversationHits, matchRanges } from './conversationSearch'

const NO_MENTIONS = () => '記録'

const msg = (id: string, role: 'user' | 'assistant', text: string, metadata?: unknown): UIMessage =>
  ({ id, role, parts: [{ type: 'text', text }], ...(metadata ? { metadata } : {}) }) as UIMessage

test('every message is searched, newest first, full-width and case folded', () => {
  const messages = [msg('m1', 'user', '単価は１２，８００円で'), ...Array.from({ length: 200 }, (_, i) => msg(`x${i}`, 'assistant', 'ほかの話')), msg('m2', 'assistant', '単価 12,800 円で合意')]
  assert.deepEqual(conversationHits(messages, '12,800', NO_MENTIONS), ['m2', 'm1'])
  assert.deepEqual(conversationHits(messages, '   ', NO_MENTIONS), [])
})

test('the app\'s instruction to the AI is not something the member reads, so it is never a hit', () => {
  const messages = [msg('i', 'user', '内部の指示 12,800', { appInstruction: { kind: 'task', recordId: 'task-0000aa', title: 't' } })]
  assert.deepEqual(conversationHits(messages, '12,800', NO_MENTIONS), [])
})

test('an automatic start is drawn as one line, so its instructions are never a hit', () => {
  const start = pluginStepFirstMessage({ label: '見積の確認', recordId: 'deal-abcd1234', version: 2, procedure: '# 手順\nrecords_get を使う', source: 'plugin' })
  assert.deepEqual(conversationHits([msg('a', 'user', start, { appSent: true })], 'records_get', NO_MENTIONS), [])
})

test('the marked words are the ones found: full width found by half width, a folded letter never cut inside', () => {
  const text = '単価は１２３円'
  const [[start, end]] = matchRanges(text, '123')
  assert.equal(text.slice(start, end), '１２３')
  assert.deepEqual(matchRanges('İX', 'x').map(([s, e]) => 'İX'.slice(s, e)), ['X'], 'İ folds to two letters: the range still lands on X')
  assert.deepEqual(matchRanges('abc', ' '), [])
  assert.deepEqual(matchRanges('ｶﾞｽ代', 'ガス').map(([s, e]) => 'ｶﾞｽ代'.slice(s, e)), ['ｶﾞｽ'], 'half-width kana with its mark, as the search finds it')
})

// H13 (audit 12-17): the search reads what the screen draws. A record the AI named is drawn as its title now (the AI's
// bracket words and the address never), and an instruction added while the AI worked is drawn by its own part.
test('a record named in a reply is found by the title drawn, never by the AI\'s bracket words or its address', () => {
  const reply = msg('r', 'assistant', '次は [古い件名](acb-record:task-0123ab) を進めます')
  const titles = (id: string | null) => (id === 'task-0123ab' ? '見積書を直す' : '見られない記録')
  assert.deepEqual(conversationHits([reply], '見積書', titles), ['r'])
  assert.deepEqual(conversationHits([reply], '古い件名', titles), [])
  assert.deepEqual(conversationHits([reply], 'acb-record', titles), [])
  // An ordinary link keeps its words as they are.
  assert.deepEqual(conversationHits([msg('l', 'assistant', '[手順](https://example.com)')], '手順', titles), ['l'])
})

test('an instruction added while the AI worked is found as drawn', () => {
  const reply = { id: 's', role: 'assistant', parts: [{ type: 'text', text: '作業します' }, { type: 'data-steer', id: 'steer-1', data: { id: '1', text: '表は横向きで' } }] } as unknown as UIMessage
  assert.deepEqual(conversationHits([reply], '横向き', NO_MENTIONS), ['s'])
})
