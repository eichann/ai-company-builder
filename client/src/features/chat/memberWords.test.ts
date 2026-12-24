// What counts as the member's own words when a card marks the values they did not write (chatSessionMessages.ts
// memberWords): never a message the app sent for them, nor the AI's.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { memberWords } from './chatSessionMessages'

const message = (role: 'user' | 'assistant', text: string, metadata?: unknown) => ({ id: text, role, parts: [{ type: 'text', text }], ...(metadata ? { metadata } : {}) }) as UIMessage

void test('only what the member wrote: not the app\'s own message for them, nor the AI\'s reply', () => {
  assert.deepEqual(memberWords([
    message('user', '88,000円で申請して'),
    message('user', '議事録の本文：99,000円', { appSent: true }),
    message('assistant', '77,000円にします'),
  ]), ['88,000円で申請して'])
})
