/**
 * What happened to something sent outside (shared/core/send-outcome.ts): 送れた / 送れていない / 分からない, and who
 * said so. #1279: one copy of this judgement read 「分からない」 as 「送れていない」 and Slack got the same reply twice.
 * The decisions, in the owner's words, are the test names; each guard was broken once in the PR.
 */
import { describe, expect, it } from 'vitest'
import { mayHaveLeft, memberSaid, provenNotSent, sendOutcomeOf, type SendFailureKind } from '../../shared/core/send-outcome'

const failed = (kind: SendFailureKind) => sendOutcomeOf({ ok: false, kind })

describe('送った結果は3つ（送れた／送れていない／分からない）と、誰が確かめたか', () => {
  it('相手が受け取ったと答えたら「送れた」、確かめたのは相手のサービス', () => {
    const o = sendOutcomeOf({ ok: true })
    expect(o).toMatchObject({ state: 'sent', confirmedBy: 'outside' })
    expect(mayHaveLeft(o)).toBe(true)
    expect(provenNotSent(o)).toBe(false)
  })

  it('ACB から何も出ていなければ「送れていない」、確かめたのは ACB 自身', () => {
    const o = failed('not-sent')
    expect(o).toMatchObject({ state: 'not-sent', confirmedBy: 'acb' })
    expect(provenNotSent(o)).toBe(true)
  })

  it('相手が断った（4xx）・混んでいると答えた（429）なら「送れていない」、確かめたのは相手のサービス', () => {
    for (const kind of ['refused', 'rate-limited'] as const) {
      const o = failed(kind)
      expect(o, kind).toMatchObject({ state: 'not-sent', confirmedBy: 'outside' })
      expect(provenNotSent(o), kind).toBe(true)
      expect(mayHaveLeft(o), kind).toBe(false)
    }
  })

  it('答えが届かなかった・相手の側で失敗した（5xx）なら「分からない」：出たかもしれないので、二度と送らない', () => {
    for (const kind of ['unknown', 'server-error'] as const) {
      const o = failed(kind)
      expect(o, kind).toMatchObject({ state: 'unknown' })
      expect(mayHaveLeft(o), kind).toBe(true)
      expect(provenNotSent(o), kind).toBe(false)
    }
  })

  it('分からなかった後に本人が「送られていた」と確かめたら「送れた」、確かめたのは本人（メールの本人確認はこのまま正しい）', () => {
    const o = memberSaid(true)
    expect(o).toMatchObject({ state: 'sent', confirmedBy: 'member' })
    expect(mayHaveLeft(o)).toBe(true)
  })

  it('本人が「送られていなかった」と確かめたら「送れていない」：そのときだけ、もう一度送ってよい', () => {
    const o = memberSaid(false)
    expect(o).toMatchObject({ state: 'not-sent', confirmedBy: 'member' })
    expect(provenNotSent(o)).toBe(true)
  })

  it('知らない失敗の言葉が来たら「分からない」に倒す（送っていないとは言わない）', () => {
    const o = sendOutcomeOf({ ok: false, kind: 'something-new' as SendFailureKind })
    expect(o.state).toBe('unknown')
    expect(mayHaveLeft(o)).toBe(true)
  })
})
