/**
 * 「確かめて1回押す」 (shared/core/prepared-press.ts, services/prepared-press.ts; design memo C 12/23): what an AI run
 * prepared is sent by its person's one press — the person's own requests first, the mail only after they were taken.
 *
 * The approvals and the mail are stand-ins here: what is under test is the press's own decisions (what it calls, in
 * which order, and what it answers), not approve's or send's (their own tests).
 */
import { describe, expect, it } from 'vitest'
import { mailMayGo, pressOutcome, PRESSED_REASON } from '../../../shared/core/prepared-press'
import { createPreparedPress, setOfOperations, PREPARED_UNREADABLE, type PressApprovals, type PressMail } from '../../src/services/prepared-press'
import type { AiRunOperationRow } from '../../src/ports/ai-runs'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { Member } from '../../src/services/access'
import type { ApprovalView } from '../../../shared/types/approvals'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import type { AiRunView } from '../../../shared/types/ai-runs'
import { ok, refuse } from '../../src/services/outcome'

describe('メールは、押した人の承認のお願いが全部 HubSpot に受け取られてからだけ', () => {
  it('分からないは送れていないと読まず、メールを止める（作り直しも出さない）', () => {
    expect(mailMayGo([{ mine: true, send: 'sent' }, { mine: true, send: 'unknown' }])).toBe('stop-unknown')
    expect(pressOutcome([{ mine: true, send: 'sent' }, { mine: true, send: 'unknown' }], [{ held: true }])).toBe('outside-unknown')
  })

  it('はっきり書けなかったものがあればメールを止める。一部だけ書けたときはそう言う', () => {
    expect(mailMayGo([{ mine: true, send: 'not-sent' }])).toBe('stop-not-written')
    expect(pressOutcome([{ mine: true, send: 'not-sent' }], [{ held: true }])).toBe('outside-not-written')
    expect(pressOutcome([{ mine: true, send: 'sent' }, { mine: true, send: 'not-sent' }], [{ held: true }])).toBe('partly-written')
  })

  it('上長へ回るお願い（ほかの人が承認するもの）はメールを止めない（D2）', () => {
    expect(mailMayGo([{ mine: true, send: 'sent' }, { mine: false }])).toBe('go')
    expect(pressOutcome([{ mine: true, send: 'sent' }, { mine: false }], [{ send: 'sent' }])).toBe('done')
  })

  it('HubSpot は書けた後のメールの結果：送れていない・分からないを分けて言う', () => {
    expect(pressOutcome([{ mine: true, send: 'sent' }], [{ send: 'not-sent' }])).toBe('mail-not-sent')
    expect(pressOutcome([{ mine: true, send: 'sent' }], [{ send: 'unknown' }])).toBe('mail-unknown')
    expect(pressOutcome([{ mine: true, send: 'sent' }], [{ discarded: true }])).toBe('done')
  })
})

const op = (o: Partial<AiRunOperationRow> & Pick<AiRunOperationRow, 'key' | 'kind'>): AiRunOperationRow => ({
  runId: 'run-1', fingerprint: 'f', state: 'done', generation: 1, refKind: null, refId: null, status: 200, reconciledBy: null,
  createdAt: '2026-12-23T00:00:00Z', updatedAt: '2026-12-23T00:00:00Z', ...o,
} as AiRunOperationRow)

describe('準備したものは、回の中の書き込みがそのとき残した答えそのもの', () => {
  it('使い回したお願いも入り、同じものは1回だけ。お願いが先、メールが後', () => {
    const set = setOfOperations([
      op({ key: 'a', kind: 'mail-draft', refKind: 'outbound', refId: 'mail-1' }),
      op({ key: 'b', kind: 'plugin-operation', refKind: 'approval', refId: 'apr-1' }),
      op({ key: 'c', kind: 'plugin-operation', refKind: 'approval', refId: 'apr-1' }),
      op({ key: 'd', kind: 'mail-draft-version', refKind: 'outbound', refId: 'mail-1' }),
      op({ key: 'e', kind: 'decision', refKind: 'record', refId: 'rec-1' }),
    ])
    expect(set).toEqual({ items: [{ kind: 'approval', id: 'apr-1' }, { kind: 'mail', id: 'mail-1' }], incomplete: false })
  })

  it('人が「済んだ」と答えた書き込みで、何を作ったか分からないものがあれば押せない', () => {
    expect(setOfOperations([op({ key: 'a', kind: 'plugin-operation', reconciledBy: 'u1' })]).incomplete).toBe(true)
    expect(setOfOperations([op({ key: 'a', kind: 'plugin-operation', state: 'unknown' })]).incomplete).toBe(true)
    // An answer that named nothing (nothing to change) is not a hole.
    expect(setOfOperations([op({ key: 'a', kind: 'plugin-operation' })]).incomplete).toBe(false)
  })
})

const member = { companyId: 'c1', userId: 'u1', role: 'member' } as Member
const decidedByMe = { at: 'x', by: 'u1', onBehalfOf: null, note: null, resultOperationId: 'op' }
const approval = (id: string, over: Partial<ApprovalView> = {}): ApprovalView =>
  ({ id, state: 'pending', hash: `sha256:${id}`, viewerMayApprove: true, outcome: null, ...over }) as ApprovalView
const draft = (id: string, over: Partial<OutboundMailView> = {}): OutboundMailView => ({ id, state: 'draft', hash: `sha256:${id}`, ...over }) as OutboundMailView

function world(o: {
  runState?: string; approvals: ApprovalView[]; drafts: OutboundMailView[]; unreadable?: string[]
  approve?: (id: string) => ReturnType<PressApprovals['approve']>
  /** What a request reads as after the press's own approve was refused. */
  after?: (id: string) => ApprovalView
}) {
  const calls: string[] = []
  const approvals = new Map(o.approvals.map(a => [a.id, a]))
  const drafts = new Map(o.drafts.map(d => [d.id, d]))
  const ops = [
    ...o.approvals.map((a, i) => op({ key: `a${i}`, kind: 'plugin-operation', refKind: 'approval', refId: a.id })),
    ...o.drafts.map((d, i) => op({ key: `m${i}`, kind: 'mail-draft', refKind: 'outbound', refId: d.id })),
  ]
  const companyData = { forCompany: () => ({ aiRuns: { operations: () => ops } }) } as unknown as CompanyDataSource
  const refused = new Set<string>()
  const press: PressApprovals = {
    async get(_m, id) {
      const a = refused.has(id) && o.after ? o.after(id) : approvals.get(id)
      return a && !o.unreadable?.includes(id) ? ok({ approval: a }) : refuse('not-found', 'ありません')
    },
    async approve(_m, id, body) {
      calls.push(`approve:${id}:${(body as { reason: string }).reason}`)
      if (o.approve) {
        const r = await o.approve(id)
        if (!r.ok) refused.add(id)
        return r
      }
      const a = { ...approvals.get(id)!, state: 'approved' as const, outcome: decidedByMe }
      approvals.set(id, a)
      return ok({ approval: a })
    },
  }
  const mail: PressMail = {
    get: (_m, id) => {
      const d = drafts.get(id as string)
      return d && !o.unreadable?.includes(id as string) ? ok({ draft: d }) : refuse('not-found', 'ありません')
    },
    async send(_m, id) {
      calls.push(`send:${id as string}`)
      const d = { ...drafts.get(id as string)!, state: 'sent' as const }
      drafts.set(id as string, d)
      return ok({ outcome: 'sent' as const, draft: d })
    },
  }
  const service = createPreparedPress({
    companyData, approvals: press, mail,
    runs: { get: (_m, runId) => runId === 'run-1' ? ok({ run: { id: 'run-1', state: o.runState ?? 'done' } as AiRunView }) : refuse('not-found', '実行の記録が見つかりません', { code: 'RUN_NOT_FOUND' }) },
  })
  const items = () => [...o.approvals.map(a => ({ id: a.id, hash: a.hash })), ...o.drafts.map(d => ({ id: d.id, hash: d.hash }))]
  return { service, calls, items }
}

describe('1回押す：今の承認と今の送信を、決まった順に呼ぶだけ', () => {
  it('お願いを決まった理由で承認し、全部受け取られてからメールを送る', async () => {
    const w = world({ approvals: [approval('apr-1'), approval('apr-2')], drafts: [draft('mail-1')] })
    const r = await w.service.press(member, 'run-1', { items: w.items() })
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls).toEqual([`approve:apr-1:${PRESSED_REASON}`, `approve:apr-2:${PRESSED_REASON}`, 'send:mail-1'])
  })

  it('HubSpot に書けたか分からないお願いがあれば、メールは送らない', async () => {
    const w = world({
      approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      approve: async () => refuse('unavailable', '分かりません', { code: 'SENT_UNKNOWN', operation: { state: 'sent-unknown' } }),
    })
    const r = await w.service.press(member, 'run-1', { items: w.items() })
    expect(r.ok && r.value.press.outcome).toBe('outside-unknown')
    expect(w.calls.some(c => c.startsWith('send:'))).toBe(false)
  })

  it('上長へ回るお願いは押さず、待たずにメールを送る', async () => {
    const w = world({ approvals: [approval('apr-1'), approval('apr-boss', { viewerMayApprove: false })], drafts: [draft('mail-1')] })
    const r = await w.service.press(member, 'run-1', { items: w.items() })
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls).toEqual([`approve:apr-1:${PRESSED_REASON}`, 'send:mail-1'])
  })

  it('カードの後に中身が変わっていたら（ハッシュが違う・項目が違う）、何も始めない', async () => {
    const w = world({ approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
    const stale = await w.service.press(member, 'run-1', { items: [{ id: 'apr-1', hash: 'sha256:old' }, { id: 'mail-1', hash: 'sha256:mail-1' }] })
    expect(stale.ok && stale.value.press.outcome).toBe('changed')
    const fewer = await w.service.press(member, 'run-1', { items: [{ id: 'apr-1', hash: 'sha256:apr-1' }] })
    expect(fewer.ok && fewer.value.press.outcome).toBe('changed')
    expect(w.calls).toEqual([])
  })

  it('見られないものが1つでもあれば押せず、それが何かは言わない', async () => {
    const w = world({ approvals: [approval('apr-hidden')], drafts: [draft('mail-1')], unreadable: ['apr-hidden'] })
    const r = await w.service.press(member, 'run-1', { items: w.items() })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.body.code).toBe(PREPARED_UNREADABLE.code)
      expect(JSON.stringify(r.body)).not.toContain('apr-hidden')
    }
    expect(w.calls).toEqual([])
  })

  it('回が終わる前・止まったときは押せない', async () => {
    for (const [runState, code] of [['running', 'PREPARE_NOT_DONE'], ['waiting_person', 'PREPARE_STOPPED']] as const) {
      const w = world({ runState, approvals: [approval('apr-1')], drafts: [draft('mail-1')] })
      const r = await w.service.press(member, 'run-1', { items: w.items() })
      expect(!r.ok && r.body.code).toBe(code)
      expect(w.calls).toEqual([])
    }
  })

  it('2回目の押し：書けなかったお願い（準備の後に変わっていた）はメールを止めたまま', async () => {
    const w = world({ approvals: [approval('apr-1', { state: 'stale' })], drafts: [draft('mail-1')] })
    const r = await w.service.press(member, 'run-1', { items: w.items() })
    expect(r.ok && r.value.press.outcome).toBe('outside-not-written')
    expect(w.calls).toEqual([])
  })

  it('2回目の押し：1回目で失敗した自分のお願い（書けたか分からない）は、メールを止める', async () => {
    const w = world({ approvals: [approval('apr-1', { state: 'failed', outcome: decidedByMe })], drafts: [draft('mail-1')] })
    const r = await w.service.press(member, 'run-1', { items: w.items() })
    expect(r.ok && r.value.press.outcome).toBe('outside-unknown')
    expect(w.calls).toEqual([])
  })

  it('ほかの押しが先に承認していた（もう決まっています）ときは、今の状態から読み、メールへ進む', async () => {
    const w = world({
      approvals: [approval('apr-1')], drafts: [draft('mail-1')],
      approve: async () => refuse('conflict', 'このお願いはもう決まっています', { code: 'NOT_PENDING' }),
      after: id => approval(id, { state: 'approved', outcome: decidedByMe }),
    })
    const r = await w.service.press(member, 'run-1', { items: w.items() })
    expect(r.ok && r.value.press.outcome).toBe('done')
    expect(w.calls).toEqual([`approve:apr-1:${PRESSED_REASON}`, 'send:mail-1'])
  })

  it('同じ回を同時に2回押しても、1つずつ順に動く', async () => {
    let inside = 0
    let most = 0
    const w = world({
      approvals: [approval('apr-1')], drafts: [],
      approve: async id => {
        inside++
        most = Math.max(most, inside)
        await new Promise(r => setTimeout(r, 5))
        inside--
        return ok({ approval: approval(id, { state: 'approved', outcome: decidedByMe }) })
      },
    })
    await Promise.all([w.service.press(member, 'run-1', { items: w.items() }), w.service.press(member, 'run-1', { items: w.items() })])
    expect(most).toBe(1)
  })
})
