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
type Change = { field: string; before: unknown; after: unknown }
function repo(types: Record<string, Record<string, ReturnType<typeof field>>>, ledger: Change[][] = [], linked = 'meeting-1', visitPath: string | null = null): RecordRepository {
  const rows: Record<string, { id: string; type: string; scopeId: string | null; removedAt: string | null; personalOwner: null }> = {
    'meeting-1': { id: 'meeting-1', type: 'meeting', scopeId: null, removedAt: null, personalOwner: null },
    'cand-1': { id: 'cand-1', type: 'visit', scopeId: null, removedAt: null, personalOwner: null },
    'meeting-2': { id: 'meeting-2', type: 'meeting', scopeId: null, removedAt: null, personalOwner: null },
    'visit-1': { id: 'visit-1', type: 'visit', scopeId: null, removedAt: null, personalOwner: null, path: visitPath } as never,
  }
  return {
    typeVersions: () => Object.entries(types).map(([name, fields]) => ({ name, version: 1, source: 'company', definition: JSON.stringify({ name, fields, actions: {}, final: [] }) })),
    byIds: (ids: string[]) => ids.flatMap(id => (rows[id] ? [rows[id]] : [])),
    linksFrom: () => [{ sourceId: 'visit-1', name: 'meeting', targetId: linked }],
    ledger: () => ledger.map(changes => ({ changes })),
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

describe('the quote is bound to the meeting it came from (authorization review follow-up)', () => {
  const types = { visit: { basis: field('server') } }

  it('a meeting link changed later: the quote by the first meeting\'s readers, not the new one\'s', () => {
    // Made with meeting-1 (restricted), relinked to meeting-2 (which the reader reads).
    const records = repo(types, [[{ field: 'state', before: null, after: 'open' }], [{ field: 'links.meeting', before: 'meeting-1', after: 'meeting-2' }]], 'meeting-2')
    expect(sourceFieldsView(records, reads(['meeting-2'])).project(visit, { basis: '議事録の文' })).toEqual({})
    expect(sourceFieldsView(records, reads(['meeting-1'])).project(visit, { basis: '議事録の文' })).toEqual({ basis: '議事録の文' })
  })

  it('made with no meeting or with several: never shown', () => {
    const none = repo(types, [[{ field: 'links.meeting', before: null, after: 'meeting-2' }]], 'meeting-2')
    expect(sourceFieldsView(none, reads(['meeting-1', 'meeting-2'])).shows(visit, 'basis', '文')).toBe(false)
    const two = repo(types, [[{ field: 'links.meeting', before: 'meeting-1,meeting-2', after: 'meeting-2' }]], 'meeting-2')
    expect(sourceFieldsView(two, reads(['meeting-1', 'meeting-2'])).shows(visit, 'basis', '文')).toBe(false)
  })

  it('a file record (its links are its text, replaced with no entry): never shown', () => {
    const file = repo(types, [], 'meeting-1', 'docs/visit.md')
    expect(sourceFieldsView(file, reads(['meeting-1'])).shows(visit, 'basis', '文')).toBe(false)
  })
})
