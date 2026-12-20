/**
 * What a read operation hands a screen (services/operations/handed.ts): a record built new from its own facts and its
 * handed fields only — never the record the core read with fields taken away, so nothing else on it is carried over.
 */
import { describe, expect, it } from 'vitest'
import { handedLink, handedRecord } from '../../src/services/operations/handed'
import type { RecordSummary } from '../../shared/types/records'

const record: RecordSummary = {
  id: 'deal-000001', type: 'deal', typeVersion: 2, title: '案件', summary: 'まとめ', path: null, state: 'open',
  fields: { stage: 'proposal', amount: 500, purpose: '見せない目的' }, version: 3, updatedAt: '2026-12-20T00:00:00.000Z', personal: true,
}

describe('画面に渡す記録は、渡す欄だけで新しく作る', () => {
  it('渡す欄だけを写し、記録そのものの事実（件名・状態・版・印）はそのまま', () => {
    const h = handedRecord(record, new Set(['stage']))
    expect(h).toEqual({ ...record, fields: { stage: 'proposal' } })
    expect(JSON.stringify(h)).not.toContain('見せない目的')
  })

  it('絞らない時は全部の欄。元の記録に後から足された物（一覧に無い鍵）は写さない', () => {
    const withExtra = { ...record, secretNote: '別の場所の話', fields: { ...record.fields } } as RecordSummary & { secretNote: string }
    const h = handedRecord(withExtra, null)
    expect(h.fields).toEqual(record.fields)
    expect(h).not.toHaveProperty('secretNote')
    expect(h).not.toBe(withExtra)
  })

  it('つながりも、つながる先の記録をその型の渡す欄だけで作る', () => {
    const l = handedLink({ name: 'customer', direction: 'out', record, fixed: true }, new Set(['amount']))
    expect(l).toEqual({ name: 'customer', direction: 'out', record: { ...record, fields: { amount: 500 } }, fixed: true })
  })
})
