// 「わたしの書き方に合わせる」 on 「仕事の道具をつなぐ」 (writingStyle.ts). What it protects:
// - a correction the main process would drop (a name with an honorific, an address, money, an instruction) is refused
//   with words before anything is sent, never saved as an empty field the member did not ask for; a phrase over 15
//   characters or with a task's content gets its own sentence;
// - the check names only the tools the server answered, and says plainly when nothing can be read yet.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { WritingStyle } from '../../../../shared/core/writing-style'
import type { WritingStyleStatus } from '../../../shared/writing-style'
import { WRITING_DROPPED_TEXT, WRITING_NOT_READABLE_TEXT, WRITING_PHRASE_CONTENT_TEXT, WRITING_PHRASE_TOO_LONG_TEXT, withWritingText, writingCheckHint, writingCheckOffered, writingHistoryOffers, writingStatusLine } from './writingStyle'

const STYLE: WritingStyle = { greeting: 'お疲れさまです。', closing: 'よろしくお願いします。', sentenceLength: 'short', politeness: 'polite', phrases: ['承知しました'], emoji: 'none', notes: '' }
const status = (over: Partial<WritingStyleStatus> = {}): WritingStyleStatus => ({
  available: true, enabled: true, building: false, sources: [{ connectorId: 'mailco', label: 'メールの道具', readable: true }], styles: [], note: null, ...over,
})

test('a correction the rule would drop is refused with words, never sent half-empty', () => {
  for (const [field, typed] of [['greeting', '山田さん、お疲れさまです'], ['closing', '振込先は口座 123 へ'], ['phrases', '承知しました／a@b.example'], ['notes', 'https://example.com を見て']] as const) {
    assert.deepEqual(withWritingText(STYLE, field, typed), { problem: WRITING_DROPPED_TEXT }, `${field}: ${typed}`)
  }
  assert.deepEqual(withWritingText(STYLE, 'phrases', '承知しました／助かります、了解です'), { style: { ...STYLE, phrases: ['承知しました', '助かります', '了解です'] } })
  assert.deepEqual(withWritingText(STYLE, 'greeting', '  '), { style: { ...STYLE, greeting: '' } })
  assert.deepEqual(withWritingText(STYLE, 'closing', 'では！'), { style: { ...STYLE, closing: 'では！' } })
})

test('a phrase too long or carrying a task\'s content is refused with its own words, nothing sent', () => {
  assert.deepEqual(withWritingText(STYLE, 'phrases', `承知しました／${'あ'.repeat(16)}`), { problem: WRITING_PHRASE_TOO_LONG_TEXT })
  assert.equal(WRITING_PHRASE_TOO_LONG_TEXT, '言い回しは1つ15文字までです。')
  for (const typed of ['3日までに', 'AD列を見て', '『反映する』']) {
    assert.deepEqual(withWritingText(STYLE, 'phrases', typed), { problem: WRITING_PHRASE_CONTENT_TEXT }, typed)
  }
  assert.deepEqual(withWritingText(STYLE, 'phrases', '確認してください'), { style: { ...STYLE, phrases: ['確認してください'] } })
})

test('the check names the tools the server answered, and says when nothing can be read yet', () => {
  assert.match(writingCheckHint(status()), /^メールの道具で送ったメッセージの直近20件/)
  assert.match(writingCheckHint(status()), /この PC だけに置き/)
  // Owner decision D6: the member is told the texts go to their own AI and ACB keeps none.
  assert.match(writingCheckHint(status()), /あなたが使っている AI に渡して/)
  assert.match(writingCheckHint(status()), /ファイルにもサーバーにも残さず/)
  assert.equal(writingCheckOffered(status({ sources: [] })), false)
  assert.equal(writingCheckOffered(null), false)
  assert.equal(writingStatusLine(status({ available: false })), WRITING_NOT_READABLE_TEXT)
  assert.equal(writingStatusLine(status({ enabled: false, available: false })), null)
  assert.match(writingStatusLine(status({ building: true })) ?? '', /まとめています/)
  assert.equal(writingStatusLine(status({ building: true, progress: { label: 'チャットの道具', read: 400, total: 1200 } })), 'チャットの道具 のメッセージを読んでいます（400 / 約 1,200 件）')
})

test('the permission to read 3 months is offered only while the check is on, only for a tool that could, in its own words', () => {
  const sources = [
    { connectorId: 'chatco', label: 'チャットの道具', readable: true, history: 'not-granted' as const },
    { connectorId: 'mailco', label: 'メールの道具', readable: true },
    { connectorId: 'otherco', label: 'ほか', readable: true, history: 'on' as const },
    { connectorId: 'offco', label: 'オフ', readable: false, history: 'not-granted' as const },
  ]
  const offers = writingHistoryOffers(status({ sources }))
  assert.deepEqual(offers.map(o => o.connectorId), ['chatco'])
  assert.equal(offers[0].line, 'チャットの道具 の過去3か月分から書き方を読むには、チャットの道具 の許可を1つ足します。')
  assert.equal(offers[0].button, 'チャットの道具 で許可を足す')
  assert.match(offers[0].promise, /「あなたが送ったメッセージを探す」ことだけ/)
  assert.match(offers[0].promise, /あなたが使っている AI に渡して/)
  assert.deepEqual(writingHistoryOffers(status({ sources, enabled: false })), [])
})
