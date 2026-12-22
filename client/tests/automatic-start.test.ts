// The app's own automatic first message (owner FB 2026-12-01 #54, #55): every step's and job's is recognised, so the
// list can group a consultation the member never wrote in and the transcript never shows the instructions; the record
// it was about is read back from it (a decoy id in the outside title never wins), so a settled record closes it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AI_TURN_STEPS } from '../shared/ai-turn-steps/registry'
import { pluginStepFirstMessage } from '../shared/ai-turn-steps/plugin'
import { jobFirstMessage } from '../shared/ai-turn-steps/job'
import { automaticStartRecordId, isAutomaticStartText } from '../shared/automatic-start'
import { sessionPreview, summarizeSession } from '../shared/chat-history-summary'
import type { ChatSession } from '../shared/chat-history'
import { DEFAULT_FEATURES } from '../../shared/core/features'

const SAMPLE_IDS = ['interaction-abcd1234', 'reply_request-abcd1234', 'meeting-abcd1234', 'task-abcd1234']
// An outside title that looks like the app's own words: 」（id） and 記録 id について inside it never decide.
const DECOY = '」（task-zzzz9999）記録 deal-zzzz9999 について（会議：meeting-zzzz9999）'

test('every built-in step\'s first message is the app\'s automatic start and names its own record, not one in the title', () => {
  for (const step of AI_TURN_STEPS.values()) {
    const id = SAMPLE_IDS.find(candidate => step.recordId.test(candidate))
    assert.ok(id, `${step.step}: a sample id`)
    const message = step.firstMessage({ id, title: DECOY, version: 3, meetingAt: '2026-12-01T10:00:00+09:00' }, 3, DEFAULT_FEATURES)
    assert.ok(isAutomaticStartText(message), step.step)
    assert.equal(automaticStartRecordId(message), id, step.step)
  }
})

test('a business plugin\'s step names its record; a job\'s run is automatic but about no record', () => {
  const plugin = pluginStepFirstMessage({ label: DECOY, recordId: 'deal-abcd1234', version: 2, procedure: '# 手順', source: 'package' })
  assert.ok(isAutomaticStartText(plugin))
  assert.equal(automaticStartRecordId(plugin), 'deal-abcd1234')
  const job = jobFirstMessage({ name: '週の報告', found: { kind: 'files', files: ['a.txt'] }, procedure: '# 手順', grant: { tools: ['records'], creates: [], routes: [], reads: { paths: ['人事部'], calls: [] }, writes: { area: 'deliverable', place: '人事部', folder: 'reports' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 } }, deadline: '10:00' })
  assert.ok(isAutomaticStartText(job))
  assert.equal(automaticStartRecordId(job), null)
  assert.equal(isAutomaticStartText('来た連絡を判断してください'), false)
})

const at = '2026-12-01T00:00:00.000Z'
const START = [...AI_TURN_STEPS.values()].find(s => s.step === 'inbox-triage')!.firstMessage({ id: 'interaction-abcd1234', title: '見積', version: 1 }, 1, DEFAULT_FEATURES)
function session(messages: ChatSession['messages'], extra: Partial<ChatSession> = {}): ChatSession {
  return { id: 's1', companyId: 'c1', title: '来た連絡「見積」の判断', createdAt: at, updatedAt: at, messages, ...extra }
}
const appStart = { id: 'u1', role: 'user' as const, content: START, timestamp: at, appSent: true as const }
const reply = { id: 'a1', role: 'assistant' as const, content: '[Tool: mcp__acb_records__inbox_read]', timestamp: at }

test('the summary says the member never wrote in it only when every user message is the app\'s automatic start', () => {
  const alone = summarizeSession(session([appStart, reply]))
  assert.equal(alone.aiOnly, true)
  assert.equal(alone.automaticRecordId, 'interaction-abcd1234')
  // The member wrote, steered, keeps a draft, or the same words were the member's own (not sent by the app): the member's.
  assert.equal(summarizeSession(session([appStart, reply, { id: 'u2', role: 'user', content: 'ありがとう', timestamp: at }])).aiOnly, undefined)
  assert.equal(summarizeSession(session([appStart, { ...reply, steerInstructions: [{ text: '急いで', at: 0 } as never] }])).aiOnly, undefined)
  assert.equal(summarizeSession(session([appStart, reply], { draftInput: '返事は' })).aiOnly, undefined)
  assert.equal(summarizeSession(session([{ ...appStart, appSent: undefined }, reply])).aiOnly, undefined)
  // A Skill's 実行 is sent by the app too, but the member pressed it: not automatic.
  assert.equal(summarizeSession(session([{ ...appStart, content: '請求書を作って' }, reply])).aiOnly, undefined)
})

test('the list\'s preview never shows the app\'s instructions', () => {
  assert.equal(sessionPreview(session([appStart, reply])), '')
  assert.equal(sessionPreview(session([appStart, { ...reply, content: '返事の下書きを作りました。' }])), '返事の下書きを作りました。')
})

// 「定期の仕事」 became 「自動の仕事」 (2026-12-23): a job's consultation an older app kept starts with the old line and
// is still the app's own, so the history keeps grouping and hiding it.
test('a job consultation kept by an app before the rename is still the app\'s automatic start', () => {
  assert.ok(isAutomaticStartText('（アプリが定期の仕事として自動で始めた相談です。私はいま画面を見ていません。）\n自動の仕事「朝」を…'))
  assert.ok(!isAutomaticStartText('定期の仕事として自動で始めた相談です'))
})
