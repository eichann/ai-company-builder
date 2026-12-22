// What an approval card puts on top (shared/core/approval-glance.ts): what the rules asking the OK speak of, money, the
// state and the links, in that order and otherwise the request's own; the rules' words each once; a field a rule speaks
// of that the request does not change, so a rule is never shown by half; nothing on top the request does not change.
import { describe, expect, it } from 'vitest'
import { approvalGlance } from '../../../shared/core/approval-glance'

const money = (f: string) => f === 'amount'

describe('approvalGlance', () => {
  it('marks and orders: rule, money, state, link, then the rest in the request\'s order', () => {
    const g = approvalGlance({
      changed: ['note', 'links.customer', 'state', 'amount', 'discount', 'title_word'],
      rules: [{ say: '割引が 15% を超えると OK が要ります', fields: ['discount', 'segment'] }],
      money,
    })
    expect(g.order).toEqual(['discount', 'amount', 'state', 'links.customer', 'note', 'title_word'])
    expect([...g.marks]).toEqual([['links.customer', 'link'], ['state', 'state'], ['amount', 'money'], ['discount', 'rule']])
    // `segment` is part of the rule but not changed: shown with its value, never on top as a change.
    expect(g.steady).toEqual(['segment'])
    expect(g.marks.has('segment')).toBe(false)
  })

  it('a money field a rule speaks of is marked for the rule; each rule\'s words once, blank ones left out', () => {
    const g = approvalGlance({
      changed: ['amount'],
      rules: [{ say: ' 金額が大きい ', fields: ['amount'] }, { say: '金額が大きい', fields: ['amount'] }, { say: ' ', fields: [] }],
      money,
    })
    expect(g.marks.get('amount')).toBe('rule')
    expect(g.reasons).toEqual(['金額が大きい'])
  })

  it('no rule, no money: nothing on top, the order kept, and a field named like a built-in is no mark', () => {
    const g = approvalGlance({ changed: ['constructor', 'next_step'], rules: [], money: () => false })
    expect(g.marks.size).toBe(0)
    expect(g.order).toEqual(['constructor', 'next_step'])
    expect(g.steady).toEqual([])
  })
})

describe('moneyDiffShown', () => {
  const moneyDef = { label: '金額', kind: 'number', source: 'server', money: true } as const
  it('the difference of two amounts as money with its sign; none when not money, not both amounts, or the same', async () => {
    const { moneyDiffShown } = await import('../../src/services/approvals')
    expect(moneyDiffShown(1500000, 1350000, moneyDef)).toBe('−150,000円')
    expect(moneyDiffShown(1000, 1200, moneyDef)).toBe('+200円')
    expect(moneyDiffShown(null, 1200, moneyDef)).toBeNull()
    expect(moneyDiffShown(1200, 1200, moneyDef)).toBeNull()
    expect(moneyDiffShown(1000, 1200, { ...moneyDef, money: undefined })).toBeNull()
  })
})
