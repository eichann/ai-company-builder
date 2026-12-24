/**
 * 円 and 年月 (shared/core/money.ts): the only way to make a `Yen` or a `YearMonth`, and the one way a month is shown.
 * #1268 (audit H10 / H11, 2026-12-17): a 金額 written as text showed an empty field and was still applied, and the
 * month display dropped the year. The decisions are the test names; each was broken once in the PR.
 */
import { describe, expect, it } from 'vitest'
import { parseYearMonth, parseYen, yearMonthOf, yearMonthText, yenFromDigits, yenText, type YearMonth } from '../../shared/core/money'
import { shownValue } from '../../src/services/approvals'

const month = (v: string): YearMonth => {
  const m = parseYearMonth(v)
  if (m === null) throw new Error(`not a month: ${v}`)
  return m
}

describe('円', () => {
  it('文字の金額は円にならない', () => {
    for (const v of ['100000', '１００，０００', '100000円', ' 100000 ']) expect(parseYen(v), v).toBeNull()
  })

  it('端数・数でない数・大きすぎる数は円にならない', () => {
    for (const v of [1000.5, 0.0001, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, null, undefined, true, [100]]) expect(parseYen(v), String(v)).toBeNull()
  })

  it('整数の数は円になる（0 と、値引きの負の金額も）', () => {
    for (const v of [0, 300000, -20000]) expect(parseYen(v)).toBe(v)
  })

  it('人が数字だけで書いた金額は円として読む（全角・3桁ごとのカンマ・末尾の「円」まで）', () => {
    expect(yenFromDigits('100,000')).toBe(100000)
    expect(yenFromDigits('１００，０００円')).toBe(100000)
    expect(yenFromDigits('-5000')).toBe(-5000)
    expect(yenFromDigits(300000)).toBe(300000)
  })

  it('「30万円」・小数・数字に似た別の文字は推して読まない', () => {
    for (const v of ['30万円', '1000.5', '①200円', '10⁵円', '1,00,000', '', '円']) expect(yenFromDigits(v), v).toBeNull()
  })

  it('円の表示は3桁ごとに区切って「円」を付ける', () => {
    const y = parseYen(1500000)
    expect(y && yenText(y)).toBe('1,500,000円')
  })
})

describe('年月', () => {
  it('2026年12月と2027年12月は同じ画面で区別できる', () => {
    expect(yearMonthText(month('2026-12'))).toBe('2026年12月')
    expect(yearMonthText(month('2027-12'))).toBe('2027年12月')
    expect(yearMonthText(month('2028-01'))).toBe('2028年1月')
  })

  it('年の無い月・ありえない月は年月にならない', () => {
    for (const v of ['12', '12月', '2026-13', '2026-00', '2026-1', '2026/12', '2026-12-01', 202612, null]) expect(parseYearMonth(v), String(v)).toBeNull()
  })

  it('暦の年と月から作る年月も、ありえない月は作らない', () => {
    expect(yearMonthOf(2026, 12)).toBe('2026-12')
    expect(yearMonthOf(2027, 1)).toBe('2027-01')
    expect(yearMonthOf(2026, 13)).toBeNull()
    expect(yearMonthOf(2026, 0)).toBeNull()
  })
})

describe('承認のお願いの表示', () => {
  const amount = { label: '金額', kind: 'number' as const, source: 'server' as const, money: true as const }

  it('お金の欄の値は円で出る（前と後のどちらも）', () => {
    expect(shownValue(1200000, amount)).toBe('1,200,000円')
    expect(shownValue(1500000, amount)).toBe('1,500,000円')
  })

  it('お金でない数の欄は、これまでどおり数だけで出る', () => {
    expect(shownValue(1200000, { label: '件数', kind: 'number', source: 'server' })).toBe('1,200,000')
  })
})

describe('a person on an approval card', () => {
  const assignee = { label: '担当', kind: 'person' as const, source: 'server' as const }
  it('is the member\'s name; one not a member now (or no name to tell) is 「メンバー」 — never the id', () => {
    expect(shownValue('u-1', assignee, id => (id === 'u-1' ? '見本 太郎' : null))).toBe('見本 太郎')
    expect(shownValue('u-left', assignee, () => null)).toBe('メンバー')
    expect(shownValue('u-1', assignee)).toBe('メンバー')
    expect(shownValue('', assignee, () => '見本 太郎')).toBe('（空）')
  })
})

