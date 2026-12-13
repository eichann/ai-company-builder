/**
 * `sourceFieldsView` (services/source-fields.ts): the rule follows the field, not the core type's name (Codex round 1).
 * Protects: a company's or a plugin's type that declares `basis` / `similar_to` / `source_key` filled by the server gets
 * the same rule as the core task and decision — the quote only while its meeting is read, the candidate only while it is
 * read, the key never; the same names filled by people stay ordinary fields.
 */
import { describe, expect, it } from 'vitest'
import type { RecordRepository } from '../../src/ports/records'
import type { RecordReader } from '../../src/services/record-access'
import { sourceFieldsView } from '../../src/services/source-fields'

const field = (source: 'server' | 'person') => ({ label: 'x', kind: 'text', source })
function repo(types: Record<string, Record<string, ReturnType<typeof field>>>): RecordRepository {
  const rows: Record<string, { id: string; type: string; scopeId: string | null; removedAt: string | null; personalOwner: null }> = {
    'meeting-1': { id: 'meeting-1', type: 'meeting', scopeId: null, removedAt: null, personalOwner: null },
    'cand-1': { id: 'cand-1', type: 'visit', scopeId: null, removedAt: null, personalOwner: null },
  }
  return {
    typeVersions: () => Object.entries(types).map(([name, fields]) => ({ name, version: 1, source: 'company', definition: JSON.stringify({ name, fields, actions: {}, final: [] }) })),
    byIds: (ids: string[]) => ids.flatMap(id => (rows[id] ? [rows[id]] : [])),
    linksFrom: () => [{ sourceId: 'visit-1', name: 'meeting', targetId: 'meeting-1' }],
  } as unknown as RecordRepository
}
const reads = (ids: string[]): RecordReader => ({ record: (r: { id: string }) => ids.includes(r.id) } as unknown as RecordReader)
const visit = { id: 'visit-1', type: 'visit', scopeId: null }

describe('a company type\'s server-filled source fields', () => {
  const records = repo({ visit: { basis: field('server'), similar_to: field('server'), source_key: field('server') }, memo: { basis: field('person') } })

  it('the quote, the candidate and the key: by the source\'s readers now', () => {
    const none = sourceFieldsView(records, reads([]))
    expect(none.project(visit, { basis: '議事録の文', similar_to: 'cand-1', source_key: 'k', title: 't' })).toEqual({ title: 't' })
    const all = sourceFieldsView(records, reads(['meeting-1', 'cand-1']))
    expect(all.project(visit, { basis: '議事録の文', similar_to: 'cand-1', source_key: 'k' })).toEqual({ basis: '議事録の文', similar_to: 'cand-1' })
  })

  it('an entry an action or undo answers: the source field\'s line left out for one who does not read the source (Codex round 2)', () => {
    const e = { changes: [{ field: 'basis', before: '前の引用', after: '新しい引用' }, { field: 'title', before: 'a', after: 'b' }] }
    expect(sourceFieldsView(records, reads([])).entry(visit, e).changes).toEqual([{ field: 'title', before: 'a', after: 'b' }])
    expect(sourceFieldsView(records, reads(['meeting-1'])).entry(visit, e)).toBe(e)
  })

  it('a field of that name people fill is an ordinary field', () => {
    expect(sourceFieldsView(records, reads([])).shows({ id: 'memo-1', type: 'memo', scopeId: null }, 'basis', '自分で書いた')).toBe(true)
  })
})
