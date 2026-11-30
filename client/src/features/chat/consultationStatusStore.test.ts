// A consultation's status found by its conversation (とまり's 「頼んだこと」 reads it: ① quotes only what the tab holding
// that conversation now says). Guards: the tab's conversation, not another tab's; a tab that moved on to another
// conversation, or closed, answers nothing for the old one; and the existing lookups by tab are unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearConsultationStatus, consultationStatusOf, consultationStatusOfConversation, publishConsultationStatus } from './consultationStatusStore'

const asks = { state: 'needs-you' as const, kind: 'review' as const, line: '確認をお願いします：骨子' }
const works = { state: 'working' as const, line: '考えています' }

test('a status is found by the conversation its tab holds now, and only while it holds it', () => {
  publishConsultationStatus('tab-1', asks, 's-prop')
  publishConsultationStatus('tab-2', works, 's-other')
  assert.deepEqual(consultationStatusOfConversation('s-prop'), asks)
  assert.deepEqual(consultationStatusOfConversation('s-other'), works)
  // The same status, another conversation in the tab (a new one started there): the old id answers nothing.
  publishConsultationStatus('tab-1', asks, 's-new')
  assert.equal(consultationStatusOfConversation('s-prop'), undefined)
  assert.deepEqual(consultationStatusOfConversation('s-new'), asks)
  // A tab that has not saved its conversation yet is no one's.
  publishConsultationStatus('tab-3', asks)
  assert.deepEqual(consultationStatusOf('tab-3'), asks)
  clearConsultationStatus('tab-1')
  assert.equal(consultationStatusOfConversation('s-new'), undefined)
  assert.equal(consultationStatusOf('tab-1'), undefined)
})
