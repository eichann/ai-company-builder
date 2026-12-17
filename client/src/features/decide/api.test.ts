// A row's press of 「AI が済ませたもの」 (decide-list.md "What the AI dealt with by itself"): it is what the server listed for
// the row, at the version it listed — never an action of the app's choosing; a row without one sends nothing. 「返事が要る」
// sends only the message and that version; its ［取り消す］ is the 返事のお願い's 返事をしない at the version the press answered.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { putBackAiDone, undoNeedsReply, type AiDonePutBack } from './api'
import type { AiDoneItemView } from '../../../../shared/types/decide-list'

const item = (over: Partial<AiDoneItemView> = {}): AiDoneItemView => ({ key: 'record:interaction-aaa111', recordId: 'interaction-aaa111', title: 'お知らせ', why: 'set_aside', at: '2026-12-02T01:00:00.000Z', version: 4, putBack: 'take_up', ...over })

type ActAnswer = Awaited<ReturnType<AiDonePutBack['actOnTask']>>
type NeedsAnswer = Awaited<ReturnType<AiDonePutBack['markNeedsReply']>>

function port(answer: ActAnswer, needs: NeedsAnswer = { success: false, offline: false, code: 'X', error: 'x' }, autoRun: boolean | 'fails' = true) {
  const sent: unknown[] = []
  const writes = {
    actOnTask: async (...args: unknown[]) => { sent.push(['act', ...args]); return answer },
    markNeedsReply: async (...args: unknown[]) => { sent.push(['needs', ...args]); return needs },
    getAutoTurnSettings: async () => { if (autoRun === 'fails') throw new Error('offline'); return { enabled: autoRun, dailyLimit: 20, stopAfterFailures: 3 } },
  } as unknown as AiDonePutBack
  return { sent, writes }
}

test('sends the listed action at the listed version; a row without one sends nothing', async () => {
  const ok = port({ success: true, recordId: 'interaction-aaa111' })
  assert.deepEqual(await putBackAiDone('c1', item(), ok.writes), { ok: true, kind: 'take_up', aiRunsByItself: true })
  assert.deepEqual(ok.sent, [['act', 'c1', 'interaction-aaa111', { action: 'take_up', expectedVersion: 4 }]])
  const none = port({ success: true, recordId: 'interaction-aaa111' })
  assert.equal((await putBackAiDone('c1', item({ putBack: undefined, why: 'no_reply' }), none.writes)).ok, false)
  assert.deepEqual(none.sent, [])
})

test('返事が要る: the message at the listed version, nothing else; the 返事のお願い made is kept for its undo', async () => {
  const made = port({ success: true, recordId: 'x' }, { success: true, result: { interactionId: 'interaction-aaa111', replyRequestId: 'reply_request-bbb222', state: 'preparing', version: 1 } })
  const done = await putBackAiDone('c1', item({ why: 'no_reply', putBack: 'needs_reply', version: 7 }), made.writes)
  assert.deepEqual(done, { ok: true, kind: 'needs_reply', replyRequestId: 'reply_request-bbb222', version: 1, state: 'preparing' })
  assert.deepEqual(made.sent, [['needs', 'c1', 'interaction-aaa111', 7]])
  // ［取り消す］: 返事をしない with its fixed note, at the version the press answered.
  const undo = port({ success: true, recordId: 'reply_request-bbb222' })
  assert.equal(await undoNeedsReply('c1', { replyRequestId: 'reply_request-bbb222', version: 1 }, undo.writes), null)
  assert.deepEqual(undo.sent, [['act', 'c1', 'reply_request-bbb222', { action: 'drop', expectedVersion: 1, note: '返事が要るを取り消しました' }]])
})

test('返事が要る refused: already made says so (no undo), a stale list says to open it again, else the server\'s words', async () => {
  const row = item({ why: 'no_reply', putBack: 'needs_reply' })
  const already = port({ success: true, recordId: 'x' }, { success: false, offline: false, code: 'ALREADY_MADE', error: 'サーバーの言葉', replyRequestId: 'reply_request-bbb222' })
  assert.deepEqual(await putBackAiDone('c1', row, already.writes), { ok: false, words: 'もう返事のお願いになっています。' })
  const unread = port({ success: true, recordId: 'x' }, { success: false, offline: false, code: 'ALREADY_MADE', error: 'サーバーの言葉' })
  assert.deepEqual(await putBackAiDone('c1', row, unread.writes), { ok: false, words: 'サーバーの言葉' })
  const stale = port({ success: true, recordId: 'x' }, { success: false, offline: false, code: 'VERSION_CONFLICT', error: 'x' })
  assert.deepEqual(await putBackAiDone('c1', row, stale.writes), { ok: false, words: 'ほかで変わりました。もう一度開いてください。' })
  const other = port({ success: true, recordId: 'x' }, { success: false, offline: false, code: 'NOT_AI_NO_REPLY', error: 'AI が「返事は要らない」とした連絡ではありません' })
  assert.deepEqual(await putBackAiDone('c1', row, other.writes), { ok: false, words: 'AI が「返事は要らない」とした連絡ではありません' })
})

test('the server\'s refusal is said in its words, off line in the app\'s', async () => {
  const refused = port({ success: false, offline: false, code: 'VERSION_CONFLICT', error: 'ほかの人が先に変えました' })
  assert.deepEqual(await putBackAiDone('c1', item(), refused.writes), { ok: false, words: 'ほかの人が先に変えました' })
  const offline = port({ success: false, offline: true, code: null, error: 'x' })
  const r = await putBackAiDone('c1', item(), offline.writes)
  assert.ok(!r.ok && /つながっていません/.test(r.words))
  assert.match(await undoNeedsReply('c1', { replyRequestId: 'reply_request-bbb222', version: 1 }, offline.writes) ?? '', /つながっていません/)
})

// H08 (audit 12-17): 「AI がもう一度見ます」 only when the member's 「自動で進める」 is on; off, or not readable after the
// write, the press still succeeded and the AI is not promised.
test('やることに戻す says whether the AI looks again from 自動で進める, never promising it when off or unknown', async () => {
  for (const [autoRun, expected] of [[true, true], [false, false], ['fails', false]] as const) {
    const p = port({ success: true, recordId: 'interaction-aaa111' }, undefined, autoRun)
    assert.deepEqual(await putBackAiDone('c1', item(), p.writes), { ok: true, kind: 'take_up', aiRunsByItself: expected }, String(autoRun))
  }
})
