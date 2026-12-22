// A finished reply folds into one line (chat UI memo 2026-12-16, item 1): the line must count the work per kind in the
// AI's order, count a subagent's inner calls instead of the subagent, say a failure, and never name a tool.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { turnSummaryOf, workSentence } from './turnSummary'
import { toolRowOf } from './toolRows'

type Part = UIMessage['parts'][number]
const call = (id: string, toolName: string, extra: Record<string, unknown> = {}): Part =>
  ({ type: 'dynamic-tool', toolCallId: id, toolName, state: 'output-available', input: {}, output: 'ok', ...extra }) as Part
const inside = (parent: string) => ({ callProviderMetadata: { 'claude-code': { parentToolCallId: parent } } })

test('kinds of work are counted and joined in one sentence, in the order the AI did them', () => {
  const parts = [
    call('a', 'mcp__acb_records__records_get'), call('b', 'mcp__acb_records__records_get'),
    call('c', 'mcp__acb_records__mail_draft_create'), call('d', 'mcp__acb_records__records_get'),
  ]
  assert.equal(turnSummaryOf(parts, 0)?.line, '記録を 3 件読み、メールの下書きを 1 件作りました')
})

test('a subagent is counted by what it did; past three kinds the rest is 「ほか N 件の作業」', () => {
  const parts = [
    call('agent', 'Agent', { input: { description: '過去の見積書を調べる' } }),
    call('r1', 'Read', inside('agent')), call('r2', 'Read', inside('agent')),
    call('g', 'Glob', inside('agent')), call('w', 'WebSearch'), call('s', 'TodoWrite'), call('t', 'TodoWrite'),
  ]
  const summary = turnSummaryOf(parts, 0)!
  assert.equal(summary.tools, 6)
  assert.equal(summary.line, 'ファイルを 2 件読み、ファイルを 1 回探し、Webで 1 回検索し、ほか 2 件の作業をしました')
  assert.doesNotMatch(summary.line, /Agent|Read|Glob|mcp__/)
})

test('a failed call is said in the line, not folded away silently', () => {
  const failed = call('x', 'Read', { state: 'output-error', errorText: 'boom' })
  const summary = turnSummaryOf([call('a', 'Read'), failed], 0)!
  assert.equal(summary.failed, 1)
  assert.match(summary.line, /うまくいかなかった作業が 1 件あります/)
  assert.match(summary.line, /^ファイルを 1 件読みました/, 'only the work that was done is named as done')
})

test('a failed subagent is said even though its row gives way to its inner calls; failures alone are not called work done', () => {
  const agent = call('agent', 'Agent', { state: 'output-error', errorText: 'stopped' })
  const summary = turnSummaryOf([agent, call('r1', 'Read', inside('agent'))], 0)!
  assert.equal(summary.failed, 1)
  assert.equal(summary.line, 'ファイルを 1 件読みました（うまくいかなかった作業が 1 件あります）')
  assert.equal(turnSummaryOf([call('x', 'Read', { state: 'output-error', errorText: 'boom' })], 0)?.line, 'うまくいかなかった作業が 1 件あります')
})

test('a call that never finished is not called done', () => {
  const summary = turnSummaryOf([call('a', 'Read'), call('w', 'Write', { state: 'input-available', output: undefined })], 0)!
  assert.equal(summary.line, 'ファイルを 1 件読みました（終わらなかった作業が 1 件あります）')
})

test('thinking and work notes alone still fold; an answer alone has nothing to fold', () => {
  assert.equal(turnSummaryOf([{ type: 'reasoning', text: '単価を比べる' } as Part, { type: 'text', text: '答え' } as Part], 2)?.line, '考えたことと作業メモ（2）')
  assert.equal(turnSummaryOf([{ type: 'text', text: '答えです' } as Part], 0), null)
})

test('a phrase that cannot be joined lists the phrases instead of breaking the sentence', () => {
  const rows = [call('j', 'mcp__acb_records__job_proposal_create'), call('r', 'Read')].map(p => toolRowOf(p)!)
  assert.equal(workSentence(rows), '自動の仕事の案を 1 件作りました（まだ出していません）／ファイルを 1 件読みました')
})
