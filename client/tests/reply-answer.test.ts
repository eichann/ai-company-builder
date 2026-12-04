// An AI reply's answer and its work notes (とまり orchestrator design 2026-12-04 §4 I9, D-O4b): an English note written
// between tool calls (「New request id — sequential works.」) reached the member as とまり's answer. Only the words after
// the last tool call of a reply that ended normally are the answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { replyAnswerText, splitReply, type ReplyPart } from '../shared/reply-answer'

const text = (words: string): ReplyPart => ({ type: 'text', text: words })
const tool = (name = 'mcp__acb_tomari__tomari_hand_off'): ReplyPart => ({ type: `tool-${name}` })
const card: ReplyPart = { type: 'data-relay-card' }

const reply: ReplyPart[] = [
  { type: 'step-start' },
  text('New request id — sequential works.'),
  tool(),
  { type: 'dynamic-tool' },
  text('Checking the second one.'),
  { type: 'data-tool-call' },
  card,
  text('4件を受け付けました。'),
  text(''),
  text('順番に始めています。'),
]

test('while the reply is written, every text is a work note: what comes after it is not known yet', () => {
  assert.deepEqual(splitReply(reply, 'streaming'), { kind: 'working', notes: [1, 4, 7, 9] })
  // Even words that will turn out to be the answer: a tool call may still follow them.
  assert.deepEqual(splitReply([text('調べます。')], 'streaming'), { kind: 'working', notes: [0] })
})

test('ended normally: the texts after the last tool call (live or restored) are the answer, the earlier ones notes; cards are neither', () => {
  const split = splitReply(reply, 'ended')
  assert.deepEqual(split, { kind: 'answered', answer: [7, 9], notes: [1, 4] })
  assert.equal(replyAnswerText(reply, split), '4件を受け付けました。\n順番に始めています。')
})

test('a stopped reply raises nothing to an answer: what it wrote stays a work note', () => {
  assert.deepEqual(splitReply(reply, 'stopped'), { kind: 'stopped', notes: [1, 4, 7, 9] })
  assert.equal(replyAnswerText(reply, splitReply(reply, 'stopped')), '')
})

test('a reply without tool calls is all answer once it ends', () => {
  const plain = [text('見積もりは'), { type: 'reasoning', text: 'thinking' }, text('12/2 に届きます。')]
  const split = splitReply(plain, 'ended')
  assert.deepEqual(split, { kind: 'answered', answer: [0, 2], notes: [] })
  assert.equal(replyAnswerText(plain, split), '見積もりは\n12/2 に届きます。')
})

test('ended with nothing after the last tool call: no answer (the notes stay notes, never promoted)', () => {
  const split = splitReply([text('Handing it off.'), tool(), card], 'ended')
  assert.deepEqual(split, { kind: 'noAnswer', reason: 'noWords', notes: [0] })
  assert.equal(replyAnswerText([], split), '')
})

test('D-O4b: an answer without a single Japanese character is no answer — folded with the notes', () => {
  const english = [text('メモを読みます。'), tool(), text('Done. All 4 handed off.')]
  assert.deepEqual(splitReply(english, 'ended'), { kind: 'noAnswer', reason: 'notJapanese', notes: [0, 2] })
  assert.equal(replyAnswerText(english, splitReply(english, 'ended')), '')
  // One Japanese character anywhere in the answer is enough: katakana, kanji and hiragana each count.
  for (const words of ['OK です', 'ID は abc', 'Status: 完了', 'Next: レビュー']) {
    assert.equal(splitReply([tool(), text(words)], 'ended').kind, 'answered', words)
  }
})
