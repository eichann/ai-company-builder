// The consultation list's second line is accurate (owner 2026-11-23): an invitation to start is
// shown only for a consultation the member has not written in yet, never for one already had.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conversationLine } from './conversationRows'
import { plainPreviewText, sessionPreview } from '../../../shared/chat-history-summary'
import type { ChatSessionSummary } from '../../../shared/chat-history'

const session = (id: string, extra: Partial<ChatSessionSummary> = {}): ChatSessionSummary =>
  ({ id, companyId: 'company', title: id, messageCount: 0, preview: '', createdAt: '2026-01-01', updatedAt: '2026-01-01', ...extra })

test('nothing sent yet: 「（まだ何も書いていません）」; a draft is shown as the draft', () => {
  assert.equal(conversationLine(undefined), '（まだ何も書いていません）')
  assert.equal(conversationLine(session('blank', { sent: false })), '（まだ何も書いていません）')
  assert.equal(conversationLine(session('draft', { sent: false, draftInput: ' 見積の\n件 ' })), '下書き：見積の 件')
})

test('a consultation already had shows its last words, or no line at all when it has none to show', () => {
  assert.equal(conversationLine(session('had', { sent: true, messageCount: 3, preview: 'A社の見積を作りました。[Tool: Write]' })), 'A社の見積を作りました。')
  // Started by the app (a task's consultation), or only tool work so far.
  assert.equal(conversationLine(session('started', { sent: true, messageCount: 2, preview: '' })), undefined)
  assert.equal(conversationLine(session('older', { messageCount: 2, preview: '' })), undefined, 'a summary without `sent` counts as sent')
})

test('the preview skips a reply that was only tool work and takes the words before it', () => {
  const at = '2026-11-23T00:00:00.000Z'
  const messages = [
    { id: 'u1', role: 'user' as const, content: '先月の売上をまとめて', timestamp: at },
    { id: 'a1', role: 'assistant' as const, content: '\n[Tool: Read]\n[Tool: Grep]', timestamp: at },
  ]
  assert.equal(sessionPreview({ messages }), '先月の売上をまとめて')
})

// Staging 2026-11-29: a reply's first text was the AI's English note to itself between tool calls (「Retry tasks without
// minutes link.」), and the row showed it instead of the Japanese summary the reply ended with.
test('the preview is what a reply said last, after its work, not a note it wrote between tool calls', () => {
  const at = '2026-11-29T00:00:00.000Z'
  const messages = [
    { id: 'u1', role: 'user' as const, content: '議事録を片づけて', timestamp: at },
    { id: 'a1', role: 'assistant' as const, content: '\n[Tool: mcp__acb_records__minutes_read]Retry tasks without minutes link.\n[Tool: mcp__acb_records__records_create]\n議事録を読んで、タスクを2件作りました。', timestamp: at },
  ]
  assert.equal(sessionPreview({ messages }), '議事録を読んで、タスクを2件作りました。')
  // The answer is what came after the last tool call (reply-answer.ts, とまり orchestrator design 2026-12-04 I9): words
  // followed by more tool work were notes on the way, so a reply ending in a call has none and the words before it show.
  // Never a note — and never an English one.
  const endsInACall = { ...messages[1], content: `${messages[1].content}\n[Tool: mcp__acb_records__records_create]` }
  assert.equal(sessionPreview({ messages: [messages[0], endsInACall] }), '議事録を片づけて')
  const english = { ...messages[1], content: '\n[Tool: mcp__acb_records__minutes_read]\nDone, 2 tasks created.' }
  assert.equal(sessionPreview({ messages: [messages[0], english] }), '議事録を片づけて')
})

// Staging 2026-11-29 (v0.2.1): rows of 「AIへの相談」 showed the reply's Markdown and markup — `**`, a whole
// ```acb-slide <div style=…> block, inline-code backticks. The line is plain words; the stored conversation is untouched.
test('the list line is plain words: no emphasis marks, no fenced blocks, no backticks, no HTML tags', () => {
  const plain = plainPreviewText
  assert.equal(plain('**状態**：やること（`todo`）です'), '状態：やること（todo）です')
  assert.equal(plain('まとめました。\n```acb-slide\n<div style="padding:8px">スライド</div>\n```\n詳しくは上をご覧ください。'), 'まとめました。 詳しくは上をご覧ください。')
  // A stored preview is cut at 120 characters with its newlines made spaces: the fence and the tag never close.
  assert.equal(plain('提案書の案です。 ```acb-slide <div style="display:flex;gap:12px'), '提案書の案です。')
  assert.equal(plain('<b>重要</b> な点は <span style="color:red">3つ</span>'), '重要 な点は 3つ')
  assert.equal(plain('## 結果\n- *一つ目*\n- ~~古い案~~\n> 引用\n1. [資料](https://example.com/a)'), '結果 一つ目 古い案 引用 資料')
  // Words that only look like markup stay.
  assert.equal(plain('a < b、snake_case_name、2 * 3 = 6'), 'a < b、snake_case_name、2 * 3 = 6')
  // Codex review: inline code and an autolink are words, never a tag that swallows the rest.
  assert.equal(plain('条件は `a<b` です。次に進んでください。'), '条件は a<b です。次に進んでください。')
  assert.equal(plain('確認先は <https://example.com> です'), '確認先は https://example.com です')
  // Backticks inside a fenced block never close it: only a fence on a line of its own does.
  assert.equal(plain('完了しました。\n```html\n<div title="```">内部</div>\n```\nご確認ください。'), '完了しました。 ご確認ください。')
})

test('a summary stored with Markdown shows plain on the row; a reply ending in a slide previews its words', () => {
  assert.equal(conversationLine(session('md', { sent: true, messageCount: 2, preview: 'やること「**テスト**」を確かめました ```acb-slide <div style=' })), 'やること「テスト」を確かめました')
  const at = '2026-11-29T00:00:00.000Z'
  const slide = '```acb-slide\n' + '<div style="padding:4px">x</div>\n'.repeat(200) + '```'
  const messages = [
    { id: 'u1', role: 'user' as const, content: '提案書を作って', timestamp: at },
    { id: 'a1', role: 'assistant' as const, content: `**提案書**を作りました。\n${slide}`, timestamp: at },
  ]
  assert.equal(sessionPreview({ messages }), '提案書を作りました。')
  // Only a fenced block, no words: the words before it (the member's request) are the preview.
  assert.equal(sessionPreview({ messages: [messages[0], { ...messages[1], content: slide }] }), '提案書を作って')
})
