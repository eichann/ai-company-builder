/**
 * Counts and sums a screen gets (shared/core/record-aggregates.ts, `records.count` / `records.sum`): a partial read or
 * a money total that cannot be held exactly is never shown as a whole; groups come in a fixed order.
 */
import { describe, expect, it } from 'vitest'
import { countRows, sumRows } from '../../shared/core/record-aggregates'

const rows = [
  { fields: { who: 'a', yen: 100, hours: 1.5 } },
  { fields: { who: 'b', yen: 300, hours: null } },
  { fields: { who: 'a', yen: null, hours: 2 } },
  { fields: { yen: 50 } },
]

describe('件数と合計は、全部を読めた時だけ、全部として返す', () => {
  it('読み切れなかった時は、件数も合計も返さない（途中までの数を全体に見せない）', () => {
    expect(countRows(rows, false)).toEqual({ tooMany: true })
    expect(sumRows(rows, false, 'yen', true)).toEqual({ tooMany: true })
  })

  it('分ける欄の値ごとに、多い順・同じなら値の順（空は最後）', () => {
    expect(countRows(rows, true, 'who')).toEqual({ total: 4, groups: [{ value: 'a', count: 2 }, { value: 'b', count: 1 }, { value: null, count: 1 }] })
  })

  it('空の欄は合計に数えない。お金は円の整数だけで、超えたら合計しない', () => {
    expect(sumRows(rows, true, 'yen', true)).toEqual({ total: 450, count: 3 })
    expect(sumRows(rows, true, 'hours', false)).toEqual({ total: 3.5, count: 2 })
    expect(sumRows(rows, true, 'yen', true, 'who')).toEqual({ total: 450, count: 3, groups: [{ value: 'b', total: 300, count: 1 }, { value: 'a', total: 100, count: 1 }, { value: null, total: 50, count: 1 }] })
    expect(sumRows([{ fields: { yen: 1.5 } }], true, 'yen', true)).toEqual({ tooMany: true })
    expect(sumRows([{ fields: { yen: Number.MAX_SAFE_INTEGER } }, { fields: { yen: 1 } }], true, 'yen', true)).toEqual({ tooMany: true })
    // Past the safe integers and back: not exact on the way, so no total.
    expect(sumRows([{ fields: { yen: Number.MAX_SAFE_INTEGER } }, { fields: { yen: 2 } }, { fields: { yen: -2 } }], true, 'yen', true)).toEqual({ tooMany: true })
    expect(sumRows([{ fields: { n: Number.MAX_VALUE } }, { fields: { n: Number.MAX_VALUE } }], true, 'n', false)).toEqual({ tooMany: true })
  })
})
