// 「この相談は長くなっています」 (chat UI memo 2026-12-16 item 6): a consultation is told once it is long, by its count
// of messages or by its words alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { isLongConsultation, LONG_CONSULTATION_MESSAGES } from './consultationLength'

const msg = (id: string, role: 'user' | 'assistant', text: string): UIMessage =>
  ({ id, role, parts: [{ type: 'text', text }] }) as UIMessage

test('a consultation is long from 120 messages, or from its words alone', () => {
  assert.equal(isLongConsultation(Array.from({ length: LONG_CONSULTATION_MESSAGES - 1 }, (_, i) => msg(`m${i}`, 'user', 'はい'))), false)
  assert.equal(isLongConsultation(Array.from({ length: LONG_CONSULTATION_MESSAGES }, (_, i) => msg(`m${i}`, 'user', 'はい'))), true)
  assert.equal(isLongConsultation([msg('big', 'assistant', 'あ'.repeat(150_000))]), true)
})
