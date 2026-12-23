/**
 * 「（要確認：〇〇）」: what the app's instructions tell the AI to leave where it cannot know something is exactly what the send
 * recognises (shared/core/unfilled-marks.ts). An instruction naming another form would let a placeholder go out unasked.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAIL_ACTION_TOOLS, REPLY_CONTEXT_TOOL } from '../electron/records/tools'
import { minutesFirstMessage } from '../shared/minutes-app'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fillMarks, marksLeft, unfilledMarks } from '../../shared/core/unfilled-marks'

test('every mark the instructions tell the AI to write is recognised', () => {
  const root = path.resolve(import.meta.dirname, '../..')
  const lines = execFileSync('git', ['grep', '-hF', '要確認', '--', 'client/electron', 'client/shared/ai-turn-steps', 'client/shared/minutes-app.ts', 'server/src/services/mail/reply-context.ts'], { cwd: root, encoding: 'utf8' }).split('\n')
  const told = lines.flatMap(l => l.match(/.要確認[:：]/g)?.map(() => l) ?? [])
  assert.ok(told.length >= 8, `${told.length} instructions found`)
  for (const line of told) assert.equal(unfilledMarks(line).length, line.match(/要確認[:：]/g)!.length, line)
})

test('every road to a draft names the mark: the thank-you after a meeting, and the tool that makes a draft', () => {
  const thanks = minutesFirstMessage({ id: 'meeting-00aa11', title: 'A社 定例', meetingAt: null }).split('\n').find(l => l.includes('お礼メール：'))!
  assert.equal(unfilledMarks(thanks).length, 1)
  for (const name of ['mail_draft_create', 'reply_context']) {
    const tool = [...MAIL_ACTION_TOOLS, REPLY_CONTEXT_TOOL].find(t => t.name === name)!
    assert.ok(unfilledMarks(tool.description).length > 0, name)
  }
})

test('a mark written another way has no box, but stops the send', () => {
  const near = ['（要確認\n：日程）', 'お時間は（要確認：30分', '【要確認：日時】', '［要確認］', '（日時：要確認）', '※要確認', '※日時は要確認', '（要確認 日時）', '（要確認：A（B（C）））', '要確認：金額', '（日程（要確認です））']
  for (const text of near) assert.equal(marksLeft(`次回は${text}\nよろしく`).length, 1, text)
  for (const text of ['内容は要確認です。', '（詳細）は要確認とのこと', '要確認事項：なし', '（要確認事項は下に）', '※別紙\n要確認でした']) assert.deepEqual(marksLeft(text), [], text)
  assert.deepEqual(marksLeft('（要確認：日時、要確認）と【要確認】'), [{ what: '日時、要確認', box: true }, { what: '', box: false }])
})

test('the mark in either width, bare, and with brackets inside; the plain word is no mark', () => {
  assert.deepEqual(unfilledMarks('A（要確認：お時間）B(要確認: 日程（来週）)C（要確認）').map(m => m.what), ['お時間', '日程（来週）', ''])
  assert.deepEqual(unfilledMarks('こちらは要確認です。（確認：済み）（要確認事項は下に）'), [])
})

test('a value takes its own mark\'s place; a blank one leaves it', () => {
  assert.equal(fillMarks('次回は（要確認：日時）に（要確認：お時間）ほど', ['', ' 30分 ']), '次回は（要確認：日時）に30分ほど')
  assert.equal(fillMarks('次回は（要確認：日時）に（要確認：お時間）ほど', ['9日', '30分']), '次回は9日に30分ほど')
})
