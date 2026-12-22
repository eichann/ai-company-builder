/**
 * 「OK を省く」's pure rules (shared/core/ok-waivers.ts, `skippable` in shared/core/type-rules.ts): how a rule says it may
 * be skipped, that a chosen range never reaches past it, that a range's field is watched like `when`, and when the count
 * asks — watched OKs only, one per record, since the last refusal or correction, never proposing more than was OK'd.
 */
import { describe, expect, it } from 'vitest'
import { parseTypeFile, type TypeDefinition } from '../../shared/core/record-types'
import { loosenedRules, okNeededBy } from '../../shared/core/type-rules'
import { inRange, rangeWithin, waiverCandidate, waiverRuleSource, type WaiverSample } from '../../shared/core/ok-waivers'

const file = (rule: string) => `---
label: 見積
version: 1
storage: server
fields:
  discount: { label: 割引, kind: number, source: server }
  total:    { label: 合計, kind: number, source: server, money: true }
  plan:     { label: 形, kind: choice, options: [one, many, other], source: server }
  memo:     { label: メモ, kind: text, source: server }
states: [open]
rules:
  discount_ok:
    when: { discount: { gt: 15 } }
    ok_by: role:sales_manager
    say: 15% を超える割引には OK が要ります
${rule}
---
`
const read = (rule: string) => parseTypeFile('quote', file(rule), { rules: true })
const typeOf = (rule: string): TypeDefinition => {
  const r = read(rule)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.definition
}
const SKIP = `    skippable:
      up_to: { discount: { lte: 20 }, total: { lte: 5000000 } }
      per_day: 10`
const quote = typeOf(SKIP)
const rule = quote.rules!.discount_ok

describe('how `skippable` is written', () => {
  it('is read as the range bounds and the day\'s most', () => {
    expect(rule.skippable).toEqual({ upTo: [{ field: 'discount', op: 'lte', value: 20 }, { field: 'total', op: 'lte', value: 5000000 }], perDay: 10 })
  })

  it.each([
    ['without ok_by', '  plain:\n    when: { discount: { gt: 5 } }\n    need: { memo: { filled: true } }\n    say: x\n    skippable: { up_to: { discount: { lte: 9 } }, per_day: 1 }', 'ok_by と一緒に'],
    ['a lower bound', '    skippable: { up_to: { discount: { gte: 20 } }, per_day: 1 }', 'lte / lt'],
    ['a text field', '    skippable: { up_to: { memo: { in: [a] } }, per_day: 1 }', '範囲にできない欄'],
    ['a choice by size', '    skippable: { up_to: { plan: { lte: one } }, per_day: 1 }', ''],
    ['no per_day', '    skippable: { up_to: { discount: { lte: 20 } } }', 'per_day'],
    ['per_day 0', '    skippable: { up_to: { discount: { lte: 20 } }, per_day: 0 }', 'per_day'],
    ['an unknown key', '    skippable: { up_to: { discount: { lte: 20 } }, per_day: 1, auto: true }', '知らない項目'],
  ])('is refused: %s', (_, rule, says) => {
    const r = read(rule)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join('\n')).toContain(says)
  })
})

describe('a chosen range never reaches past the declaration', () => {
  it.each([
    [[{ field: 'discount', op: 'lte', value: 18 }, { field: 'total', op: 'lte', value: 2400000 }], true],
    [[{ field: 'discount', op: 'lt', value: 20 }, { field: 'total', op: 'lte', value: 5000000 }], true],
    [[{ field: 'discount', op: 'lte', value: 21 }, { field: 'total', op: 'lte', value: 2400000 }], false],
    // Every field of up_to bounded: leaving the total out would let any total through.
    [[{ field: 'discount', op: 'lte', value: 18 }], false],
    // A field not in up_to.
    [[{ field: 'discount', op: 'lte', value: 18 }, { field: 'total', op: 'lte', value: 1 }, { field: 'plan', op: 'in', value: ['one'] }], false],
    [[], false],
  ] as const)('%j → %s', (range, within) => {
    expect(rangeWithin(range as never, rule)).toBe(within)
  })

  it('lt of the bound itself is inside lte; lte of it is not inside lt', () => {
    const lt = typeOf('    skippable: { up_to: { discount: { lt: 20 } }, per_day: 1 }').rules!.discount_ok
    expect(rangeWithin([{ field: 'discount', op: 'lte', value: 20 }], lt)).toBe(false)
    expect(rangeWithin([{ field: 'discount', op: 'lt', value: 20 }], lt)).toBe(true)
  })

  it('values are inside only when every bound holds; an empty value holds none', () => {
    const range = [{ field: 'discount', op: 'lte', value: 18 }, { field: 'total', op: 'lte', value: 2400000 }] as never
    expect(inRange(range, { discount: 18, total: 2400000 })).toBe(true)
    expect(inRange(range, { discount: 18, total: 2400001 })).toBe(false)
    expect(inRange(range, { discount: 18 })).toBe(false)
  })
})

describe('a range\'s field is watched like when', () => {
  it('with skippable, moving the total while the discount stays over 15 needs the OK again; without, it does not', () => {
    const before = { discount: 18, total: 1000000 }
    const after = { discount: 18, total: 9000000 }
    expect(okNeededBy(quote, before, after)).toEqual([{ rule: 'discount_ok', by: 'role:sales_manager' }])
    expect(okNeededBy(typeOf(''), before, after)).toEqual([])
    // Under 15 the rule does not speak at all.
    expect(okNeededBy(quote, { discount: 10, total: 1 }, { discount: 10, total: 9000000 })).toEqual([])
  })

  it('dropping a range field from skippable is a loosening (a change of it no longer asks)', () => {
    const narrower = typeOf('    skippable: { up_to: { discount: { lte: 20 } }, per_day: 10 }')
    expect(loosenedRules(quote, narrower)).toEqual([{ rule: 'discount_ok', gone: false }])
    expect(loosenedRules(narrower, quote)).toEqual([])
  })

  it('a waiver is bound to the rule and its fields, not to the numbers of skippable', () => {
    const other = typeOf('    skippable: { up_to: { discount: { lte: 19 }, total: { lte: 1 } }, per_day: 2 }')
    expect(waiverRuleSource(other.rules!.discount_ok, other.fields)).toBe(waiverRuleSource(rule, quote.fields))
    const moneyChanged = { ...quote.fields, discount: { ...quote.fields.discount, money: true } }
    expect(waiverRuleSource(rule, moneyChanged)).not.toBe(waiverRuleSource(rule, quote.fields))
  })
})

describe('when the count asks', () => {
  const NOW = '2026-12-23T00:00:00.000Z'
  const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString()
  const ok = (i: number, ago: number, discount = 16, extra: Partial<WaiverSample> = {}): WaiverSample => ({
    recordId: `r${i}`, requestedBy: i % 2 ? 'a' : 'b', decidedAt: daysAgo(ago), outcome: 'approved', values: { discount, total: 1000000 * (1 + (i % 3)) },
    correctedAfter: false, day: daysAgo(ago).slice(0, 10), ...extra,
  })
  const eight = Array.from({ length: 8 }, (_, i) => ok(i, 30 - i * 2, 16 + (i % 3)))

  it('8 OKs watched a week over two weeks: asks, proposing the highest given (not rounded) and the most in a day', () => {
    expect(waiverCandidate(eight, NOW, rule)).toEqual({
      count: 8, firstAt: daysAgo(30), lastAt: daysAgo(16), requesters: 2,
      range: [{ field: 'discount', op: 'lte', value: 18 }, { field: 'total', op: 'lte', value: 3000000 }], perDay: 1,
    })
  })

  it('7 do not; one not watched for a week yet does not count', () => {
    expect(waiverCandidate(eight.slice(1), NOW, rule)).toBeNull()
    expect(waiverCandidate([...eight.slice(1), ok(99, 3)], NOW, rule)).toBeNull()
  })

  it('a span under two weeks does not', () => {
    expect(waiverCandidate(Array.from({ length: 8 }, (_, i) => ok(i, 20 - i)), NOW, rule)).toBeNull()
  })

  it('one record counts once (asked again and again)', () => {
    expect(waiverCandidate([...eight.slice(1), { ...eight[1], decidedAt: daysAgo(9), day: daysAgo(9).slice(0, 10) }], NOW, rule)).toBeNull()
  })

  it('a record counts by its latest OK: an older one does not stand in while the latest is still watched', () => {
    expect(waiverCandidate([...eight, { ...eight[7], decidedAt: daysAgo(2), day: daysAgo(2).slice(0, 10) }], NOW, rule)).toBeNull()
  })

  it('a refusal or a correction starts the count again from after it', () => {
    expect(waiverCandidate([...eight, ok(50, 15, 17, { outcome: 'sent_back' })], NOW, rule)).toBeNull()
    expect(waiverCandidate([...eight.slice(0, 7), ok(7, 16, 18, { correctedAfter: true })], NOW, rule)).toBeNull()
  })

  it('never proposes past the declaration', () => {
    const high = eight.map((s, i) => (i === 0 ? { ...s, values: { discount: 30, total: 9_000_000 } } : s))
    expect(waiverCandidate(high, NOW, rule)?.range).toEqual([{ field: 'discount', op: 'lte', value: 20 }, { field: 'total', op: 'lte', value: 5000000 }])
  })

  it('a rule that cannot be skipped never asks', () => {
    expect(waiverCandidate(eight, NOW, typeOf('').rules!.discount_ok)).toBeNull()
  })
})
