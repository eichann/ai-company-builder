// ⌘F within a consultation (chat UI memo 2026-12-16 item 5): a hit in an old message is found (not only the drawn
// window), the app's instructions to the AI are never searched, and the marked words are the ones found.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { pluginStepFirstMessage } from '../../../shared/ai-turn-steps/plugin'
import { conversationHits, matchRanges } from './conversationSearch'

const NO_MENTIONS = { markdown: true, mention: () => '記録' }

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

// The search reads what the screen draws: a record the AI named is drawn as its title now (the AI's bracket words and
// the address never), and an instruction added while the AI worked is drawn by its own part.
test('a record named in a reply is found by the title drawn, never by the AI\'s bracket words or its address', () => {
  const reply = msg('r', 'assistant', '次は [古い件名](acb-record:task-0123ab) を進めます')
  const titles = { markdown: true, mention: (id: string | null) => (id === 'task-0123ab' ? '見積書を直す' : '見られない記録') }
  assert.deepEqual(conversationHits([reply], '見積書', titles), ['r'])
  assert.deepEqual(conversationHits([reply], '古い件名', titles), [])
  assert.deepEqual(conversationHits([reply], 'acb-record', titles), [])
  // An ordinary link keeps its words as they are.
  assert.deepEqual(conversationHits([msg('l', 'assistant', '[手順](https://example.com)')], '手順', titles), ['l'])
})

test('a record address the search cannot read as drawn leaves that part out; a fenced block reads 「記録」; the member\'s words stay as typed', () => {
  const unseen = { markdown: true, mention: () => '見られない記録' }
  for (const text of ['[社外秘](acb-record:task-0123ab "t")', '[社外秘](<acb-record:task-0123ab>)', '[[顧客]社外秘](acb-record:task-0123ab)', '[社外秘][r]\n\n[r]: acb-record:task-0123ab']) {
    assert.deepEqual(conversationHits([msg('x', 'assistant', text)], '社外秘', unseen), [], text)
  }
  // Encoded, the drawing still reads a record address.
  for (const text of ['[社外秘](acb-record&#58;task-0123ab)', '[社外秘](acb&#x2d;record:task-0123ab)', '[社外秘](acb\\-record:task-0123ab)']) {
    assert.deepEqual(conversationHits([msg('e', 'assistant', text)], '社外秘', unseen), [], text)
  }
  // A fenced block is drawn as written; a rich reply draws every record as 「記録」, whatever title is known.
  const coded = msg('c', 'assistant', '```\n[メモ](acb-record:task-0123ab)\n```')
  assert.deepEqual(conversationHits([coded], 'メモ', unseen), ['c'])
  const rich = msg('f', 'assistant', '次の [古い件名](acb-record:task-0123ab) です\n\n```acb-html\n<p>表</p>\n```')
  const titled = { markdown: true, mention: () => '見積書を直す' }
  assert.deepEqual(conversationHits([rich], '見積書', titled), [])
  assert.deepEqual(conversationHits([rich], '次の 記録 です', titled), ['f'])
  // The member's bubble and a reply drawn as typed show the words as written.
  assert.deepEqual(conversationHits([msg('u', 'user', '[メモ](acb-record:task-0123ab)')], 'メモ', unseen), ['u'])
  assert.deepEqual(conversationHits([msg('p', 'assistant', '[メモ](acb-record:task-0123ab)')], 'メモ', { ...unseen, markdown: false }), ['p'])
})

test('an instruction added while the AI worked is found as drawn; a relay\'s frame for the AI is not', async () => {
  const { relayMessageId, relayMessageText } = await import('../../../shared/relay')
  const reply = { id: 's', role: 'assistant', parts: [{ type: 'text', text: '作業します' }, { type: 'data-steer', id: 'steer-1', data: { id: '1', text: '表は横向きで' } }] } as unknown as UIMessage
  assert.deepEqual(conversationHits([reply], '横向き', NO_MENTIONS), ['s'])
  const relay = { id: 'r', role: 'assistant', parts: [{ type: 'data-steer', id: 'steer-2', data: { id: 'relay-tomari-r1', text: relayMessageText('tomari', '頼みます') } }] } as unknown as UIMessage
  assert.deepEqual(conversationHits([relay], '頼みます', NO_MENTIONS), ['r'])
  assert.deepEqual(conversationHits([relay], '伝言', NO_MENTIONS), [])
  // A relayed message (its own bubble) the same: its words, never the frame.
  const relayed = { id: relayMessageId({ from: 'tomari', id: 'r2' }), role: 'user', parts: [{ type: 'text', text: relayMessageText('tomari', '税込で') }] } as unknown as UIMessage
  assert.deepEqual(conversationHits([relayed], '税込', NO_MENTIONS), [relayed.id])
  assert.deepEqual(conversationHits([relayed], '伝言', NO_MENTIONS), [])
})
