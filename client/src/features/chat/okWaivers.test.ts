import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askHeading, rangeFits, rangeText, spanWords, withBound } from './okWaivers'

const DAY = 86_400_000
const now = Date.parse('2026-12-23T00:00:00Z')
const upTo = [{ field: 'discount', op: 'lte' as const, value: 25 }]
const fields = [{ field: 'discount', label: '割引', kind: 'number' as const, money: false }, { field: 'total', label: '合計', kind: 'number' as const, money: true }]

void test('the card says how long back the OKs go, in weeks from two weeks on (never a count it did not see)', () => {
  assert.equal(spanWords(new Date(now - 21 * DAY).toISOString(), now), '3週間')
  assert.equal(spanWords(new Date(now - 10 * DAY).toISOString(), now), '10日')
  assert.equal(askHeading({ firstAt: new Date(now - 21 * DAY).toISOString(), count: 9 }, now), 'この3週間、この決まりの OK は 9 件、全部そのまま OK でした')
})

void test('a range is said in the field\'s words; money with yen', () => {
  assert.equal(rangeText([{ field: 'discount', op: 'lte', value: 18 }, { field: 'total', op: 'lte', value: 2400000 }], fields), '割引 18まで・合計 2,400,000円まで')
})

void test('a number changed on the spot may be saved only inside the declaration (narrower is free, wider is not)', () => {
  const r = [{ field: 'discount', op: 'lte' as const, value: 18 }]
  assert.equal(rangeFits(withBound(r, 'discount', 12), upTo, 2, 3), true)
  assert.equal(rangeFits(withBound(r, 'discount', 30), upTo, 2, 3), false)
  assert.equal(rangeFits(r, upTo, 4, 3), false)
  assert.equal(rangeFits(r, upTo, 0, 3), false)
})
