/**
 * `sourceFieldsView` (services/source-fields.ts): the rule follows the field, not the core type's name (Codex round 1).
 * Protects: a company's or a plugin's type that declares `basis` / `similar_to` / `source_key` filled by the server gets
 * the same rule as the core task and decision — the quote only while its meeting is read, the candidate only while it is
 * read, the key never; the same names filled by people stay ordinary fields.
 */
import { describe, expect, it } from 'vitest'
import type { RecordRepository } from '../../src/ports/records'
import type { RecordReader } from '../../src/services/record-access'
import { isDraftReason } from '../../../shared/core/approvals'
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
const reads = (ids: string[]): RecordReader => ({ member: { companyId: 'co', userId: 'reader', role: 'member' }, record: (r: { id: string }) => ids.includes(r.id) } as unknown as RecordReader)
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

describe('an approval request\'s draft reason: by the record its fixed content names', () => {
  const DRAFT = '相談で決まったため'
  const request = { id: 'ask-1', type: 'approval', scopeId: null }
  const world = (target: string | null | undefined): RecordRepository => ({
    ...repo({ approval: { reason: field('server') }, close: { reason: field('server') } }),
    states: () => [{ recordId: 'ask-1', fields: JSON.stringify({ reason: DRAFT }) }],
    requestSources: () => new Map(target === undefined ? [] : [['ask-1', { record: target, meeting: null, quoted: false }]]),
  }) as unknown as RecordRepository
  const decided = (reason: string) => ({ note: reason, decision: { reason, materials: [], precedents: [], supersedes: null } as never, changes: [{ field: 'state', before: 'pending', after: 'sent_back' }] })

  it('shown to who reads that record, to everyone when it is about none, and to nobody when its content is gone', () => {
    const shows = (target: string | null | undefined, ids: string[]) => sourceFieldsView(world(target), reads(ids)).shows(request, 'reason', DRAFT)
    expect(shows('meeting-1', ['meeting-1'])).toBe(true)
    expect(shows('meeting-1', ['meeting-2'])).toBe(false)
    expect(shows(null, [])).toBe(true)
    expect(shows(undefined, ['meeting-1'])).toBe(false)
  })

  it('a decider\'s reason that is the draft left as it was follows it (spacing aside); their own words always stay', () => {
    const blind = sourceFieldsView(world('meeting-1'), reads([]))
    expect(blind.entry(request, decided(` ${DRAFT}\n`))).toMatchObject({ note: '', decision: { reason: '' }, changes: [{ field: 'state' }] })
    const own = decided(`${DRAFT}。金額も妥当`)
    expect(blind.entry(request, own)).toBe(own)
    const same = decided(DRAFT)
    expect(sourceFieldsView(world('meeting-1'), reads(['meeting-1'])).entry(request, same)).toBe(same)
    expect(isDraftReason('', '')).toBe(false)
  })

  it('another type\'s field of the same name is an ordinary one', () => {
    expect(sourceFieldsView(world('meeting-1'), reads([])).shows({ id: 'c-1', type: 'close', scopeId: null }, 'reason', '自分で書いた')).toBe(true)
  })
})

describe('the words of an approval request that names a meeting: the one judgement of every road', () => {
  const world = (from: { record: string | null; meeting: string | null; quoted: boolean } | undefined, kind: 'ai' | 'human', by = 'asker'): RecordRepository => ({
    ...repo({ approval: { reason: field('server') } }),
    states: () => [{ recordId: 'ask-1', fields: JSON.stringify({ reason: 'AI の下書き', requested_by: by }) }],
    ledger: () => [{ version: 1, actorKind: kind, changes: [] }],
    requestSources: () => new Map(from ? [['ask-1', from]] : []),
    requestOfOperation: (id: string) => (id === 'op-1' ? 'ask-1' : null),
  }) as unknown as RecordRepository
  const of = (w: RecordRepository, ids: string[]) => sourceFieldsView(w, reads(ids)).request('ask-1')
  const FROM = { record: 'visit-1', meeting: 'meeting-1', quoted: true }

  it('an AI\'s reason and the quote by who reads the meeting now; a person\'s own reason stays', () => {
    expect(of(world(FROM, 'ai'), ['visit-1'])).toEqual({ words: true, meeting: false, quote: false, reason: false })
    expect(of(world(FROM, 'human'), ['visit-1'])).toEqual({ words: true, meeting: false, quote: false, reason: true })
    expect(of(world(FROM, 'ai'), ['visit-1', 'meeting-1'])).toEqual({ words: true, meeting: true, quote: true, reason: true })
    expect(of(world({ record: null, meeting: 'meeting-1', quoted: false }, 'ai'), [])).toEqual({ words: true, meeting: false, quote: false, reason: false })
  })

  it('a quote with no meeting named: from where cannot be told, so only who asked; a person\'s own reason stays', () => {
    const LOOSE = { record: 'visit-1', meeting: null, quoted: true }
    expect(of(world(LOOSE, 'ai'), ['visit-1', 'meeting-1'])).toEqual({ words: true, meeting: false, quote: false, reason: false })
    expect(of(world(LOOSE, 'human'), ['visit-1'])).toEqual({ words: true, meeting: false, quote: false, reason: true })
    expect(of(world(LOOSE, 'ai', 'reader'), ['visit-1'])).toEqual({ words: true, meeting: false, quote: true, reason: true })
    expect(of(world({ ...LOOSE, quoted: false }, 'ai'), ['visit-1'])).toEqual({ words: true, meeting: false, quote: true, reason: true })
  })

  it('who asked keeps both, and still not the way to a meeting they no longer read', () => {
    expect(of(world(FROM, 'ai', 'reader'), ['visit-1'])).toEqual({ words: true, meeting: false, quote: true, reason: true })
  })

  it('the record\'s rule comes first, for everyone; content that is gone tells nothing', () => {
    for (const w of [world(FROM, 'human', 'reader'), world(undefined, 'human', 'reader')]) {
      expect(of(w, ['meeting-1'])).toMatchObject({ words: false, quote: false, reason: false })
    }
    expect(sourceFieldsView(world(FROM, 'human'), null).request('ask-1')).toEqual({ words: false, meeting: false, quote: false, reason: false })
  })

  it('the approved write\'s entry on the record it changed: the draft it carried follows the same judgement, the approver\'s own words stay', () => {
    const deal = { id: 'visit-1', type: 'visit', scopeId: null }
    const entry = { note: 'AI の下書き', decision: { reason: '妥当', materials: [], precedents: [], supersedes: null } as never, changes: [], receipt: { operationId: 'op-1', approvedBy: 'boss' } as never }
    expect(sourceFieldsView(world(FROM, 'ai'), reads(['visit-1'])).entry(deal, entry)).toMatchObject({ note: '', decision: { reason: '妥当' } })
    expect(sourceFieldsView(world(FROM, 'ai'), reads(['visit-1', 'meeting-1'])).entry(deal, entry)).toBe(entry)
    const other = { ...entry, receipt: { operationId: 'op-2', approvedBy: 'boss' } as never }
    expect(sourceFieldsView(world(FROM, 'ai'), reads(['visit-1'])).entry(deal, other)).toBe(other)
  })
})
