/**
 * クラウド実行 Level 2–3, the pure rules (shared/core/cloud-continue.ts, shared/core/cloud-run-limits.ts): when the cloud may
 * continue a run, and the company's limits over today's defaults. Each guard was broken once and its test failed.
 */
import { describe, expect, it } from 'vitest'
import { CLOUD_CONTINUE_MIN_LEFT_MS, continueLine, continueWhyNot } from '../../../shared/core/cloud-continue'
import { continuationInputs } from '../../../runner/src/cli'
import { jobConsentCanonical, parseJobDefinition } from '../../../shared/core/jobs'
import { DEFAULT_CLOUD_LIMITS, cloudDayOf, cloudNightOf, cloudRoomFor, nextCloudNightStart, parseCloudLimits } from '../../../shared/core/cloud-run-limits'

const NOW = Date.parse('2026-12-20T03:00:00Z')
const MIN = 60_000
const base = {
  auto: true, occurrenceRunsIt: true, unsettled: false, deadlineMs: NOW + 20 * MIN, nowMs: NOW,
}
const running = (leaseLeftMs: number) => ({ state: 'running', claimExpiresAt: new Date(NOW + leaseLeftMs).toISOString() })
const open = { state: 'open', claimExpiresAt: null }

describe('クラウドで続けてよいか（1つの判定）', () => {
  it('実行権が切れる前は自動で続けない。切れたら続ける', () => {
    expect(continueWhyNot({ ...base, run: running(MIN), reason: 'lease_lost' })).toBe('HELD')
    expect(continueWhyNot({ ...base, run: running(0), reason: 'lease_lost' })).toBeNull()
  })

  it('失敗して待つ・人を待つ・本人が止めた実行は、切断扱いで拾わない', () => {
    for (const state of ['retry_later', 'waiting_person', 'waiting_setup', 'waiting_reconcile', 'done', 'open']) {
      expect(continueWhyNot({ ...base, run: { state, claimExpiresAt: null }, reason: 'lease_lost' }), state).toBe('NOT_LOST')
    }
  })

  it('手渡しで続けるのは、実行権が返された実行だけ', () => {
    expect(continueWhyNot({ ...base, run: open, reason: 'handover' })).toBeNull()
    expect(continueWhyNot({ ...base, run: running(-MIN), reason: 'handover' })).toBe('NOT_LOST')
  })

  it('外の操作の結果が分からない・時間が残り少ない・「自動」でない・回が別の実行なら続けない', () => {
    expect(continueWhyNot({ ...base, run: open, reason: 'handover', unsettled: true })).toBe('RESULT_UNKNOWN')
    expect(continueWhyNot({ ...base, run: open, reason: 'handover', deadlineMs: NOW + CLOUD_CONTINUE_MIN_LEFT_MS - 1 })).toBe('TOO_LATE')
    expect(continueWhyNot({ ...base, run: open, reason: 'handover', auto: false })).toBe('NOT_AUTO')
    expect(continueWhyNot({ ...base, run: null, reason: 'handover' })).toBe('NOT_RUNNING')
  })

  it('本人に見せる一言は、終わった件数と次に起きることを言う', () => {
    expect(continueLine('pc', 3, 8)).toBe('8件中3件のまとめが終わりました。PC を閉じても続けられます。')
    expect(continueLine('person', 0, 0)).toBe('外への操作の結果を確かめられませんでした。確かめるまで続けません。')
  })
})

describe('クラウドの上限は会社の設定、既定は今の値', () => {
  it('何も保存していなければ今の値。範囲の外・知らない名前は断り、その値は既定のまま', () => {
    expect(parseCloudLimits(null)).toEqual({ limits: DEFAULT_CLOUD_LIMITS, problems: [] })
    const bad = parseCloudLimits({ runsPerDayPerMember: 0, minutesPerDayPerMember: 99999, night: { from: '25:00', until: '07:00' }, other: 1 })
    expect(bad.problems.sort()).toEqual(['minutesPerDayPerMember.BAD', 'night.BAD', 'other.UNKNOWN', 'runsPerDayPerMember.BAD'])
    expect(bad.limits).toEqual(DEFAULT_CLOUD_LIMITS)
  })

  it('1日は夜の終わりから次の夜の終わりまで。夜はその1日の中に入る', () => {
    expect(cloudDayOf('2026-12-20T06:59')).toBe('2026-12-19')
    expect(cloudDayOf('2026-12-20T07:00')).toBe('2026-12-20')
    expect(cloudDayOf('2026-12-20T23:00')).toBe('2026-12-20')
    expect(cloudNightOf('2026-12-21T03:00')).toBe(cloudDayOf('2026-12-21T03:00'))
    // A night that does not cross midnight.
    expect(cloudNightOf('2026-12-20T02:00', { from: '01:00', until: '05:00' })).toBe('2026-12-20')
    expect(cloudNightOf('2026-12-20T06:00', { from: '01:00', until: '05:00' })).toBeNull()
    expect(nextCloudNightStart('2026-12-20T06:00', { from: '01:00', until: '05:00' })).toBe('2026-12-21T01:00')
  })

  it('同時の数・1日の回数・1日の分は、会社の値で数える', () => {
    const limits = { ...DEFAULT_CLOUD_LIMITS, runsAtOncePerMember: 2, runsPerDayPerMember: 2, minutesPerDayPerMember: 60 }
    expect(cloudRoomFor(limits, { open: 1, today: [] }, 30)).toBeNull()
    expect(cloudRoomFor(limits, { open: 2, today: [] }, 30)).toBe('AT_ONCE')
    expect(cloudRoomFor(limits, { open: 0, today: [{ minutes: 10 }, { minutes: 10 }] }, 10)).toBe('DAY_LIMIT')
    expect(cloudRoomFor(limits, { open: 0, today: [{ minutes: 40 }] }, 30)).toBe('DAY_LIMIT')
    expect(cloudRoomFor(limits, { open: 0, today: [{ minutes: 30 }] }, 30)).toBeNull()
  })
})

describe('「自動」にできる仕事は定義の検査で決まる（AI の見積もりでは決めない）', () => {
  const def = (over: Record<string, unknown>) => ({
    schema: 6, name: '商談の確認', actingUser: 'u-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
    check: { kind: 'new_meetings', titleWords: [] }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: 'shelf-1', skill: 'meeting-points', fingerprint: 'a'.repeat(64) } },
    placement: 'auto', subscription: 'member', missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
    grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 30, runsPerDay: 1 } },
    ...over,
  })
  it('版6の「自動」は、クラウドと同じ力だけ。PC のファイル・外への送信を持つものは「自動」にできない', () => {
    expect(parseJobDefinition(def({})).ok).toBe(true)
    const files = parseJobDefinition(def({ grant: { ...def({}).grant as object, outbound: 'draft_only' } }))
    expect(files.ok).toBe(false)
    expect(parseJobDefinition(def({ schema: 1, subscription: undefined })).ok).toBe(false)
  })
  it('「このPCのみ」から「自動」に変えると、本人の受け取り直しが要る', () => {
    const a = parseJobDefinition(def({}))
    const c = parseJobDefinition(def({ placement: 'cloud' }))
    if (!a.ok || !c.ok) throw new Error('not a definition')
    expect(jobConsentCanonical(a.definition)).not.toBe(jobConsentCanonical(c.definition))
  })
})

describe('実行係の続き：確定した会議は読み直さず、まとめを入力にする', () => {
  const inputs = [{ id: 'm1', title: 'A社', at: null, text: '本文1' }, { id: 'm2', title: 'B社', at: null, text: '本文2' }]
  it('確定した会議は本文の代わりにまとめで渡り、残りはそのまま。全部確定済みでも入力は空にならない', () => {
    const one = continuationInputs(inputs, [{ key: 'm1', note: '予算が未定' }])
    expect(one.map(i => i.id)).toEqual(['m2', 'm1'])
    expect(one[1].text).toContain('予算が未定')
    expect(one[1].text).not.toContain('本文1')
    expect(continuationInputs(inputs, [{ key: 'm1', note: 'a' }, { key: 'm2', note: 'b' }])).toHaveLength(2)
    expect(continuationInputs(inputs)).toEqual(inputs)
  })
})

describe('Codex の点検（実行係の本当の通り道）', () => {
  it('続きが一時的な失敗で待っていて、その時刻が来たら、クラウドがまた引き受けてよい（PC は閉じているかもしれない）', () => {
    const due = { state: 'retry_later', claimExpiresAt: null, retryAt: new Date(NOW - MIN).toISOString() }
    const later = { state: 'retry_later', claimExpiresAt: null, retryAt: new Date(NOW + MIN).toISOString() }
    expect(continueWhyNot({ ...base, run: due, reason: 'handover' })).toBeNull()
    expect(continueWhyNot({ ...base, run: later, reason: 'handover' })).toBe('NOT_LOST')
    expect(continueWhyNot({ ...base, run: due, reason: 'lease_lost' })).toBe('NOT_LOST')
  })

  it('承認された時間が3分未満のクラウドの仕事は作れない（実行係が始められない）', () => {
    const d = {
      schema: 6, name: '商談の確認', actingUser: 'u-alice', trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
      check: { kind: 'new_meetings', titleWords: [] }, run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: 'shelf-1', skill: 'meeting-points', fingerprint: 'a'.repeat(64) } },
      placement: 'cloud', subscription: 'member', missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
      grant: { tools: ['records'], creates: ['task'], routes: ['GET /minutes/:recordId/text'], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 2, runsPerDay: 1 } },
    }
    expect(parseJobDefinition(d)).toMatchObject({ ok: false, problems: ['grant.limits.CLOUD_TOO_SHORT'] })
    expect(parseJobDefinition({ ...d, grant: { ...d.grant, limits: { minutes: 3, runsPerDay: 1 } } }).ok).toBe(true)
  })
})
