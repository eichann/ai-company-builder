/**
 * 「（要確認：〇〇）」: what the app's instructions tell the AI to leave where it cannot know something is exactly what the send
 * recognises (shared/core/unfilled-marks.ts). An instruction naming another form would let a placeholder go out unasked.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fillMarks, unfilledMarks } from '../../shared/core/unfilled-marks'

test('every mark the instructions tell the AI to write is recognised', () => {
  const root = path.resolve(import.meta.dirname, '../..')
  const lines = execFileSync('git', ['grep', '-hF', '要確認', '--', 'client/electron', 'client/shared/ai-turn-steps', 'server/src/services/mail/reply-context.ts'], { cwd: root, encoding: 'utf8' }).split('\n')
  const told = lines.flatMap(l => l.match(/.要確認[:：]/g)?.map(() => l) ?? [])
  assert.ok(told.length >= 8, `${told.length} instructions found`)
  for (const line of told) assert.equal(unfilledMarks(line).length, line.match(/要確認[:：]/g)!.length, line)
})

test('the mark in either width, bare, and with brackets inside; the plain word is no mark', () => {
  assert.deepEqual(unfilledMarks('A（要確認：お時間）B(要確認: 日程（来週）)C（要確認）').map(m => m.what), ['お時間', '日程（来週）', ''])
  assert.deepEqual(unfilledMarks('こちらは要確認です。（確認：済み）（要確認事項は下に）'), [])
})

test('a value takes its own mark\'s place; a blank one leaves it', () => {
  assert.equal(fillMarks('次回は（要確認：日時）に（要確認：お時間）ほど', ['', ' 30分 ']), '次回は（要確認：日時）に30分ほど')
  assert.equal(fillMarks('次回は（要確認：日時）に（要確認：お時間）ほど', ['9日', '30分']), '次回は9日に30分ほど')
})
