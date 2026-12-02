// 「決めることに戻す」 (decide-list.md "What the AI dealt with by itself"): it is the type's own action the server named for the
// row, at the version the server listed — never an action of the app's choosing; a row without one sends nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { putBackAiDone, type AiDonePutBack } from './api'
import type { AiDoneItemView } from '../../../../shared/types/decide-list'

const item = (over: Partial<AiDoneItemView> = {}): AiDoneItemView => ({ key: 'record:interaction-aaa111', recordId: 'interaction-aaa111', title: 'お知らせ', why: 'set_aside', at: '2026-12-02T01:00:00.000Z', version: 4, putBack: 'take_up', ...over })

function port(answer: Awaited<ReturnType<AiDonePutBack['actOnTask']>>) {
  const sent: unknown[] = []
  const writes = {
    actOnTask: async (...args: unknown[]) => { sent.push(args); return answer },
  } as unknown as AiDonePutBack
  return { sent, writes }
}

test('sends the listed action at the listed version; a row without one sends nothing', async () => {
  const ok = port({ success: true, recordId: 'interaction-aaa111' })
  assert.equal(await putBackAiDone('c1', item(), ok.writes), null)
  assert.deepEqual(ok.sent, [['c1', 'interaction-aaa111', { action: 'take_up', expectedVersion: 4 }]])
  const reopen = port({ success: true, recordId: 'interaction-aaa111' })
  assert.equal(await putBackAiDone('c1', item({ why: 'no_reply', putBack: 'reopen_for_reply', version: 7 }), reopen.writes), null)
  assert.deepEqual(reopen.sent, [['c1', 'interaction-aaa111', { action: 'reopen_for_reply', expectedVersion: 7 }]])
  const none = port({ success: true, recordId: 'interaction-aaa111' })
  assert.equal(typeof await putBackAiDone('c1', item({ putBack: undefined, why: 'no_reply' }), none.writes), 'string')
  assert.deepEqual(none.sent, [])
})

test('the server\'s refusal is said in its words, off line in the app\'s', async () => {
  const refused = port({ success: false, offline: false, code: 'VERSION_CONFLICT', error: 'ほかの人が先に変えました' })
  assert.equal(await putBackAiDone('c1', item(), refused.writes), 'ほかの人が先に変えました')
  const offline = port({ success: false, offline: true, code: null, error: 'x' })
  assert.match((await putBackAiDone('c1', item(), offline.writes)) ?? '', /つながっていません/)
})
