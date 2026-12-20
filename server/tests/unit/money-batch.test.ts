/**
 * Which money change may be approved together with others (shared/core/money-batch.ts; owner 2026-12-17・12-20).
 */
import { describe, expect, it } from 'vitest'
import { batchKey, batchOf, batchTitle, batchWindowStart, parseBatchKey, parseMoneyBatchSetting, underThreshold, type MoneyBatchSetting } from '../../../shared/core/money-batch'
import { parseCompanyDay } from '../../../shared/core/company-day'
import { moneyFieldsOf } from '../../src/services/plugins/plugin-money-batches'
import type { PluginPackage } from '../../../shared/core/plugins'

const setting = (thresholdYen: number, window: 'day' | 'week' = 'day') => parseMoneyBatchSetting({ thresholdYen, window }) as MoneyBatchSetting
const day = (d: string) => parseCompanyDay(d)!

describe('しきい値より小さい見込みの変更だけが、まとめて承認に入る', () => {
  it('変更の前も後も、円の整数でしきい値より小さいときだけ（前が空なら0円として）', () => {
    const s = setting(1_000_000)
    expect(underThreshold(800_000, 900_000, s)).toBe(true)
    expect(underThreshold(null, 900_000, s)).toBe(true)
    expect(underThreshold(-500_000, 0, s)).toBe(true)
    expect(underThreshold(800_000, 1_000_000, s)).toBe(false)
    expect(underThreshold(1_200_000, 900_000, s)).toBe(false)
    expect(underThreshold(-1_200_000, 0, s)).toBe(false)
    expect(underThreshold(800_000, '900000', s)).toBe(false)
    expect(underThreshold(800_000, 900_000.5, s)).toBe(false)
    expect(underThreshold('800000', 900_000, s)).toBe(false)
  })

  it('お願いの変更がすべて、設定のある金額の欄の小さい変更のときだけ（ほかの欄がひとつでもあれば1件ずつ）', () => {
    const s = setting(1_000_000)
    const of = (f: string) => (f === 'amount' ? s : null)
    expect(batchOf([{ field: 'amount', before: 1, after: 2 }], of)).toBe('day')
    expect(batchOf([{ field: 'amount', before: 1, after: 2 }, { field: 'stage', before: 'a', after: 'b' }], of)).toBe(null)
    expect(batchOf([], of)).toBe(null)
    expect(batchOf([{ field: 'amount', before: 1, after: 2 }], () => null)).toBe(null)
    const two = (f: string) => (f === 'amount' ? s : f === 'cost' ? setting(1_000_000, 'week') : null)
    expect(batchOf([{ field: 'amount', before: 1, after: 2 }, { field: 'cost', before: 1, after: 2 }], two)).toBe(null)
  })

  it('しきい値は1円から1兆円までの円の整数、まとめる単位は1日か1週間だけ', () => {
    for (const bad of [{ thresholdYen: 0, window: 'day' }, { thresholdYen: '1000', window: 'day' }, { thresholdYen: 10.5, window: 'day' },
      { thresholdYen: 1_000_000_000_001, window: 'day' }, { thresholdYen: 1000, window: 'month' }, null, [1000, 'day']]) {
      expect(parseMoneyBatchSetting(bad)).toBe(null)
    }
    expect(parseMoneyBatchSetting({ thresholdYen: 1, window: 'week' })).toEqual({ thresholdYen: 1, window: 'week' })
  })
})

describe('まとめる単位（カードの区切り）', () => {
  it('1週間は月曜から。日曜のお願いはその週の月曜のカードに入る', () => {
    expect(batchWindowStart(day('2026-12-20'), 'week')).toBe('2026-12-14')
    expect(batchWindowStart(day('2026-12-14'), 'week')).toBe('2026-12-14')
    expect(batchWindowStart(day('2027-01-01'), 'week')).toBe('2026-12-28')
    expect(batchWindowStart(day('2026-12-20'), 'day')).toBe('2026-12-20')
  })

  it('カードの鍵は単位と最初の日。区切りの最初でない日や知らない単位は鍵にならない', () => {
    expect(parseBatchKey(batchKey('week', day('2026-12-14')))).toEqual({ window: 'week', start: '2026-12-14' })
    expect(parseBatchKey('week:2026-12-20')).toBe(null)
    expect(parseBatchKey('month:2026-12-01')).toBe(null)
    expect(parseBatchKey('day:2026-02-30')).toBe(null)
    expect(parseBatchKey('day:2026-12-20:x')).toBe(null)
    expect(batchTitle('day', day('2026-12-20'))).toBe('12月20日の分')
    expect(batchTitle('week', day('2026-12-14'))).toBe('12月14日からの週の分')
  })
})

describe('設定できる金額の欄', () => {
  it('同じ名前の欄が2つの型にあるときは、どちらも設定できない（1つのしきい値が2つの欄にかからない）', () => {
    const type = (label: string, money: boolean) => ({ label, fields: { amount: { label: '金額', kind: 'number', source: 'server', ...(money ? { money: true } : {}) } } })
    const pkg = (types: Record<string, unknown>) => ({ manifest: {}, types }) as unknown as PluginPackage
    expect(moneyFieldsOf(pkg({ deal: type('案件', true) }))).toEqual([{ field: 'amount', label: '金額', typeLabel: '案件', typeName: 'deal' }])
    expect(moneyFieldsOf(pkg({ deal: type('案件', true), order: type('注文', false) }))).toEqual([])
    expect(moneyFieldsOf(pkg({ deal: type('案件', false) }))).toEqual([])
  })
})
