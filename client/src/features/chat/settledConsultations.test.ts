// A consultation the app started about a record moves to 「終わったもの」 once that record is settled, however it was
// settled (owner FB 2026-12-01 #54) — and never one the member wrote in, keeps anything unsent in, is reading, or a run
// still holds; a record not settled, unreadable or not answered closes nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import type { ConsultationTopic } from '../../../shared/consultation-topics'
import type { ConsultationHold } from './aiTurns'
import { closesWhenRecordSettled, settledCandidates } from './settledConsultations'

const summary = (id: string, extra: Partial<ChatSessionSummary> = {}): ChatSessionSummary => ({ id, companyId: 'c', title: id, messageCount: 2, preview: '', createdAt: '2026-12-01', updatedAt: '2026-12-01', ...extra })

test('candidates: open tabs of consultations the app started about a record and the member never wrote in', () => {
  const sessions = [
    summary('judged', { aiOnly: true, automaticRecordId: 'interaction-aaaaaaaa' }),
    summary('job', { aiOnly: true }),
    summary('mine', { automaticRecordId: 'interaction-bbbbbbbb' }),
    summary('pinned', { aiOnly: true, automaticRecordId: 'interaction-cccccccc', pinned: true }),
    summary('closed', { aiOnly: true, automaticRecordId: 'interaction-dddddddd' }),
  ]
  const tabs = ['judged', 'job', 'mine', 'pinned'].map(id => ({ id: `tab-${id}`, sessionId: id })).concat({ id: 'tab-blank', sessionId: null as never })
  assert.deepEqual(settledCandidates(tabs, sessions), [{ tabId: 'tab-judged', sessionId: 'judged', recordId: 'interaction-aaaaaaaa' }])
})

const hold = (extra: Partial<ConsultationHold> = {}): ConsultationHold => ({ ready: true, conversationId: 's1', draft: '', unsent: 0, busy: false, userMessageIds: ['u1'], shown: false, onlyAutomatic: true, ...extra })
const look = (final: boolean | undefined): ConsultationTopic => ({ own: { id: 'interaction-aaaaaaaa', title: '見積', thing: 'contact' as never, typeLabel: null, kindName: '連絡', ...(final === undefined ? {} : { final }) }, bundle: null })

test('it closes once its record is in a final state and the tab holds nothing of the member\'s', () => {
  assert.equal(closesWhenRecordSettled(hold(), 's1', look(true), false), true)
})

test('a record not settled, unreadable, not answered or from an older main closes nothing', () => {
  for (const topic of [look(false), look(undefined), null, undefined]) assert.equal(closesWhenRecordSettled(hold(), 's1', topic, false), false)
})

test('never one the member wrote in, keeps a draft or anything unsent in, is reading, that runs, or a run still holds', () => {
  const settled = look(true)
  assert.equal(closesWhenRecordSettled(hold({ onlyAutomatic: false }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ onlyAutomatic: undefined }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ draft: '返事は' }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ unsent: 1 }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ shown: true }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ busy: true }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ ready: false }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ conversationId: 's2' }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold({ userMessageIds: [] }), 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(undefined, 's1', settled, false), false)
  assert.equal(closesWhenRecordSettled(hold(), 's1', settled, true), false)
})
