/**
 * 「返事の下書きは調べてから書く」 (owner decision 2026-12-18): every automatic 「AI の番」 that drafts a mail or a reply to
 * someone outside — the inbox's 返事のお願い, its 催促 after the wait, a やること's 催促, Gmail and Slack replies, scheduling
 * replies, the after-meeting thank-you — looks up the company's records first, on its own record, and keeps what it used.
 * The list of paths is the registry itself: a step added later that drafts without the look-up fails here.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AI_TURN_STEPS } from '../shared/ai-turn-steps/registry'
import { aiTurnRouteAllowed, matchAiRoute } from '../../shared/core/ai-turn-routes'
import { DEFAULT_FEATURES } from '../../shared/core/features'
import { REPLY_CONTEXT_TOOL, MAIL_ACTION_TOOLS } from '../electron/records/tools'

const DRAFTS = ['mail_draft_create', 'mail_draft_update']
const idFor = (step: { recordId: RegExp }) => ['interaction', 'reply_request', 'task', 'meeting'].map(t => `${t}-abcdef12`).find(id => step.recordId.test(id))!

test('下書きを作る自動の番は、どれも先に下調べする（足し忘れると落ちる） — every step that drafts looks up first', () => {
  const drafting = [...AI_TURN_STEPS.values()].filter(s => s.tools.recordTools.some(t => DRAFTS.includes(t)))
  // Today's paths: the inbox's judgement, 返事のお願い (draft / nudge / a reply still owed), a task's nudge, the meeting's thank-you.
  assert.deepEqual(drafting.map(s => s.step).sort(), ['follow-up', 'inbox-triage', 'minutes-reading', 'task-wait-over'])
  for (const step of drafting) {
    assert.ok((step.tools.recordTools as readonly string[]).includes('reply_context'), `${step.step}: has no reply_context`)
    const own = idFor(step)
    const text = step.firstMessage({ id: own, title: '件名', version: 1, meetingAt: '2026-12-18T01:00:00Z' }, 1, DEFAULT_FEATURES)
    const lookUp = text.indexOf(`reply_context { recordId: ${own} }`)
    assert.ok(lookUp >= 0, `${step.step}: the first message does not look up its own record`)
    assert.ok(lookUp < text.indexOf('mail_draft_create'), `${step.step}: drafts before it looks up`)
    assert.match(text, /basis/, `${step.step}: keeps no basis`)
    // The server lets the run look up its own record, and no other.
    const m = matchAiRoute('GET', `/inbox/reply-context/${own}`)!
    assert.equal(aiTurnRouteAllowed(step.step, m.route, m.params, own), true, step.step)
    assert.equal(aiTurnRouteAllowed(step.step, m.route, { recordId: 'interaction-other001' }, own), false, step.step)
  }
})

test('下調べの道具は、その記録の下調べを読むだけ — the tool reads the look-up of the record named, nothing else', () => {
  assert.equal(REPLY_CONTEXT_TOOL.readOnly, true)
  assert.deepEqual(REPLY_CONTEXT_TOOL.request({ recordId: 'interaction-abcdef12' }), { method: 'GET', path: '/inbox/reply-context/interaction-abcdef12' })
  assert.equal(REPLY_CONTEXT_TOOL.schema.safeParse({ recordId: 'interaction-abcdef12', query: 'B社' }).success, false)
  assert.equal(REPLY_CONTEXT_TOOL.schema.safeParse({ recordId: '../query' }).success, false)
})

test('調べたことは下書きと一緒にサーバーへ渡る（本文とは別の欄） — the basis goes with the draft, apart from the body', () => {
  for (const tool of MAIL_ACTION_TOOLS) {
    const base = tool.name === 'mail_draft_create' ? { interactionId: 'interaction-abcdef12', body: 'はい。' } : { id: 'outbound_message-abcdef12', expectedVersion: 1, body: 'はい。' }
    const basis = { sources: ['task-abcdef12'], unconfirmed: ['送る日'], leftOut: ['値引きの上限（社内の決まり）'] }
    const parsed = tool.schema.safeParse({ ...base, basis })
    assert.ok(parsed.success, tool.name)
    const req = tool.request(parsed.data as Record<string, unknown>)
    assert.deepEqual((req.body as Record<string, unknown>).basis, basis, tool.name)
    assert.equal((req.body as Record<string, unknown>).body, 'はい。', tool.name)
    assert.equal(tool.schema.safeParse({ ...base, basis: { sources: ['x'] } }).success, false, tool.name)
  }
})
