/**
 * What the card and the member's AI say about an outgoing message, by channel × state × whose it is
 * (`.claude/rules/outbound-mail.md` "Words by channel and state"; consistency audit 2026-12-17 H01–H03).
 *
 * Guards: every channel and state is walked, so a channel added later cannot silently say Gmail; a Slack reply never
 * tells anyone to look in Gmail; a discarded or never-sent message never says 「送ってから」; a colleague's sent mail is
 * never told to the AI as the member's own.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiMailSummary, readMailDraft } from '../shared/outbound-mail'
import { bodyGoneText, outboundWords, OUTBOUND_CHANNEL_WORDS, OUTBOUND_CHANNELS, OUTBOUND_STATES } from '../../shared/core/outbound-words'

const HASH = `sha256:${'b'.repeat(64)}`

/** What it answers: a mail and a Slack reply have one; without it a Slack message is a first one to a colleague. */
const REPLY = 'interaction-0123456789abcdef'
const view = (o: { channel: string; interactionId?: string | null; state: string; byMe?: boolean; body?: string | null }) => readMailDraft({
  id: 'outbound_message-0123456789abcdef', state: o.state, version: 2, hash: HASH, channel: o.channel, from: 'sato@div.example',
  to: [], cc: [], subject: '', body: o.body === undefined ? '本文' : o.body, linkCount: 0, meetingId: null, bundleId: null,
  sentAt: null, providerMessageId: null, lastChangedBy: 'human', updatedAt: 't', interactionId: o.interactionId === undefined ? REPLY : o.interactionId,
  ...(o.byMe === undefined ? {} : { byMe: o.byMe }),
})!

test('every channel × state has its own words; only mail ever names Gmail', () => {
  for (const [channel, interactionId] of [...OUTBOUND_CHANNELS.map(c => [c, REPLY] as const), ['slack', null] as const]) {
    const w = outboundWords({ channel, interactionId })
    for (const text of Object.values(w)) assert.ok(text.length > 0, `${channel}: a word left empty`)
    for (const state of OUTBOUND_STATES) {
      for (const byMe of [true, false]) {
        const d = view({ channel, interactionId, state, byMe, body: null })
        assert.equal(d.channel, channel)
        const said = [bodyGoneText(d, state), String(aiMailSummary(d, true).instruction), w.unknown, w.sent].join('\n')
        if (channel !== 'email') assert.doesNotMatch(said, /Gmail/, `${channel} × ${state}: names Gmail`)
        if (channel === 'slack' && interactionId === null) assert.doesNotMatch([said, w.what, w.confirm, w.bodyGoneAfterSent].join('\n'), /返事|スレッド|thread|reply/, `${state}: a first message is no reply`)
        if (state !== 'sent') assert.doesNotMatch(bodyGoneText(d, state), /送ってから/, `${channel} × ${state}: says it was sent`)
      }
    }
  }
})

test('a Slack reply whose result is unknown: the card and the AI both point at the thread', () => {
  const d = view({ channel: 'slack', state: 'unknown', byMe: true })
  assert.match(OUTBOUND_CHANNEL_WORDS.slack.unknown, /Slack のスレッド/)
  assert.match(String(aiMailSummary(d, true).instruction), /Slack thread/)
})

test('a mail body gone after a discard or a send says which, for its channel', () => {
  assert.match(bodyGoneText({ channel: 'email', interactionId: null }, 'sent'), /Gmail の送信済み/)
  assert.match(bodyGoneText({ channel: 'slack', interactionId: REPLY }, 'sent'), /Slack のスレッド/)
  assert.match(bodyGoneText({ channel: 'email', interactionId: null }, 'discarded'), /捨てて/)
})

test('a colleague\'s sent mail the member opens is not told to the AI as sent by the member', () => {
  for (const state of ['sent', 'unknown'] as const) {
    const theirs = String(aiMailSummary(view({ channel: 'email', state, byMe: false }), true).instruction)
    assert.match(theirs, /Another member/)
    assert.match(theirs, /sato@div\.example/)
    assert.doesNotMatch(theirs, /^.*The member sent/m)
    const mine = String(aiMailSummary(view({ channel: 'email', state, byMe: true }), true).instruction)
    assert.doesNotMatch(mine, /Another member/)
  }
  // Absent (a malformed answer): never claimed as the member's own.
  assert.match(String(aiMailSummary(view({ channel: 'email', state: 'sent' }), true).instruction), /Another member/)
})

test('a draft made, changed or reused is told to the AI by its real state too (a reused or colleague\'s sent mail is never "NOT sent")', () => {
  for (const state of ['sent', 'unknown', 'discarded'] as const) {
    for (const byMe of [true, false]) {
      const said = String(aiMailSummary(view({ channel: 'email', state, byMe }), false).instruction)
      assert.doesNotMatch(said, /NOT sent/, `${state}/${byMe}`)
      if (state !== 'discarded') assert.equal(/Another member/.test(said), !byMe, `${state}/${byMe}`)
    }
  }
  assert.match(String(aiMailSummary(view({ channel: 'email', state: 'draft', byMe: true }), false).instruction), /NOT sent.*mail_draft_update/)
})
