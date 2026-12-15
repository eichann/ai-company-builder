/**
 * Was it answered? (`shared/core/reply-seen.ts`, owner request 2026-12-16): the one rule the inbox asks before it ends
 * a 返事のお願い on the member's own message seen in her mail or chat. The service's behaviour is in `inbox.test.ts`
 * 「her own reply seen…」; here each condition alone, including those the service's queries already narrow (so the rule
 * itself is guarded): unreadable times, ambiguity, a pointer of another channel or record owner.
 */
import { describe, expect, it } from 'vitest'
import { answersThread, inOwnThread, ownReplyEnds, plainlyNoAnswer, type OwnMessageSeen } from '../../../shared/core/reply-seen'

const hers: OwnMessageSeen = {
  replierId: 'u-alice', occurredAt: '2026-11-02T01:30:00.000Z', sentFromAcb: false, automated: false, matched: 1, reachesSender: true, threadAgrees: true,
}
const theirs = [{ occurredAt: '2026-11-02T01:00:00.000Z' }]
const owed = { state: 'open', assignee: 'u-alice', readable: true, backToHerAt: null }

describe('reply-seen', () => {
  it('answersThread: after everything that came in, one record, to the sender, the same conversation, not automatic', () => {
    expect(answersThread(hers, theirs)).toBe(true)
    expect(answersThread(hers, [])).toBe(false)
    expect(answersThread(hers, [{ occurredAt: 'yesterday' }])).toBe(false)
    expect(answersThread({ ...hers, occurredAt: 'now' }, theirs)).toBe(false)
    expect(answersThread(hers, [...theirs, { occurredAt: '2026-11-02T01:45:00.000Z' }])).toBe(false)
    expect(answersThread({ ...hers, automated: true }, theirs)).toBe(false)
    expect(answersThread({ ...hers, matched: 2 }, theirs)).toBe(false)
    expect(answersThread({ ...hers, matched: 0 }, theirs)).toBe(false)
    expect(answersThread({ ...hers, reachesSender: false }, theirs)).toBe(false)
    expect(answersThread({ ...hers, reachesSender: null, threadAgrees: null }, theirs)).toBe(true)
    expect(answersThread({ ...hers, threadAgrees: false }, theirs)).toBe(false)
  })

  it('ownReplyEnds: hers, sent outside ACB, owed (open or preparing), readable by her, after she last took it back', () => {
    expect(ownReplyEnds(hers, owed)).toBe(true)
    expect(ownReplyEnds(hers, { ...owed, state: 'preparing' })).toBe(true)
    for (const state of ['waiting_reply', 'checking', 'closed', null]) expect(ownReplyEnds(hers, { ...owed, state })).toBe(false)
    expect(ownReplyEnds({ ...hers, sentFromAcb: true }, owed)).toBe(false)
    expect(ownReplyEnds(hers, { ...owed, assignee: 'u-bob' })).toBe(false)
    expect(ownReplyEnds(hers, { ...owed, readable: false })).toBe(false)
    expect(ownReplyEnds(hers, { ...owed, backToHerAt: '2026-11-02T02:00:00.000Z' })).toBe(false)
    expect(ownReplyEnds(hers, { ...owed, backToHerAt: '2026-11-02T01:10:00.000Z' })).toBe(true)
    expect(ownReplyEnds(hers, { ...owed, backToHerAt: 'later' })).toBe(false)
  })

  it('plainlyNoAnswer: automatic, not to the one who wrote, another conversation, or sent before it was given back', () => {
    expect(plainlyNoAnswer(hers, null)).toBe(false)
    expect(plainlyNoAnswer({ ...hers, reachesSender: null, threadAgrees: null }, null)).toBe(false)
    expect(plainlyNoAnswer({ ...hers, automated: true }, null)).toBe(true)
    expect(plainlyNoAnswer({ ...hers, reachesSender: false }, null)).toBe(true)
    expect(plainlyNoAnswer({ ...hers, threadAgrees: false }, null)).toBe(true)
    expect(plainlyNoAnswer(hers, '2026-11-02T02:00:00.000Z')).toBe(true)
    // Not a matter of ambiguity: two records named is the company's rule to apply, not plainly no answer.
    expect(plainlyNoAnswer({ ...hers, matched: 2 }, null)).toBe(false)
  })

  it('inOwnThread: only her own record, read by her own connector, on the channel and pointer it came from', () => {
    const own = { personalOwner: 'u-alice', assignee: 'u-alice', channel: 'email', threadRef: 'x:1', firstReporterId: 'u-alice' }
    const reply = { replierId: 'u-alice', channel: 'email', threadRef: 'x:1' }
    expect(inOwnThread(reply, own)).toBe(true)
    expect(inOwnThread({ ...reply, channel: 'chat' }, own)).toBe(false)
    expect(inOwnThread({ ...reply, threadRef: null }, { ...own, threadRef: null })).toBe(false)
    expect(inOwnThread(reply, { ...own, personalOwner: null })).toBe(false)
    expect(inOwnThread(reply, { ...own, personalOwner: 'u-bob' })).toBe(false)
    expect(inOwnThread(reply, { ...own, assignee: 'u-bob' })).toBe(false)
    expect(inOwnThread(reply, { ...own, firstReporterId: 'u-bob' })).toBe(false)
  })
})
