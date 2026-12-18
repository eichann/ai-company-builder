// The top of a 連絡's card (small-fix memo 51). Protects: the message shown is the other side's newest one — after the
// member replied in the thread, their own reply never stands in for the message that came.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { incomingMessageOf, type ThreadMessageView } from '../shared/threads'
import { replyDefaults } from '../shared/outbound-mail'

const m = (id: string, mine: boolean): ThreadMessageView =>
  ({ id, fromName: mine ? null : '鈴木', fromAddress: null, to: [], cc: [], at: null, subject: null, text: id, truncated: false, mine })

test('the newest message the other side wrote, never the member\'s own reply after it', () => {
  assert.equal(incomingMessageOf([m('a', false), m('b', false), m('c', true)])?.id, 'b')
  assert.equal(incomingMessageOf([m('a', false)])?.id, 'a')
  // Only the member's own (a thread the member started): the newest of all; none: nothing.
  assert.equal(incomingMessageOf([m('a', true), m('b', true)])?.id, 'b')
  assert.equal(incomingMessageOf([]), null)
})

// The reply written on the card when no draft exists (owner 2026-12-02). Protects: a reply, not a reply to all — only the
// sender of the other side's newest message is ticked (never the member's own address, never the rest of the thread),
// only people the server offers from the thread are choices, and the subject is the thread's own with one 「Re: 」.
test('the empty reply box ticks only the sender of the newest message the other side wrote', () => {
  const person = (email: string, ref: string, source: 'thread' | 'member' = 'thread') => ({ ref: `r${ref.repeat(24)}`, email, name: null, source, firstTime: false })
  const suzuki = person('suzuki@a-corp.example', 'a')
  const boss = person('boss@a-corp.example', 'b')
  const colleague = person('tanaka@div.example', 'c', 'member')
  const msg = (from: string, mine: boolean, subject: string | null): ThreadMessageView =>
    ({ id: from, fromName: null, fromAddress: from, to: [], cc: [], at: null, subject, text: '', truncated: false, mine })
  const thread = (messages: ThreadMessageView[]) => ({ recordId: 'interaction-aaa111', interactionId: 'interaction-aaa111', channel: 'email' as const, messages, more: false, unavailable: null, replies: [] })
  const offered = { recipients: [suzuki, boss, colleague], unreadable: [] }
  // The boss wrote first, Suzuki last, then the member replied: Suzuki only; a colleague offered for CC is no choice here.
  const d = replyDefaults(thread([msg('boss@a-corp.example', false, '見積'), msg('SUZUKI@a-corp.example', false, 'Re: 見積'), msg('me@div.example', true, 'Re: 見積')]), offered)
  assert.deepEqual(d.to, [suzuki.ref])
  assert.deepEqual(d.choices.map(r => r.email), ['suzuki@a-corp.example', 'boss@a-corp.example'])
  assert.equal(d.subject, 'Re: 見積')
  // Only the member's own messages (a thread they started), or a sender the server does not offer: nothing is ticked.
  assert.deepEqual(replyDefaults(thread([msg('me@div.example', true, '見積')]), offered).to, [])
  assert.deepEqual(replyDefaults(thread([msg('someone@else.example', false, '見積')]), offered).to, [])
  // The people not read: nothing to choose from.
  assert.deepEqual(replyDefaults(thread([msg('suzuki@a-corp.example', false, null)]), null), { subject: 'Re:', choices: [], to: [] })
})
