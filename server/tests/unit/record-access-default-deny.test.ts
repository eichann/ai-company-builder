/**
 * The one rule of who reads a record is not optional for the types it decides (records.md "Records read by the people
 * they concern", outbound-mail.md "Who reads a sent mail"): an approval, an outbound mail, any 「やりとり」 (it may be a
 * sent mail's receipt, whose title is the mail's subject) and any 返事のお願い (made from a 「やりとり」, it copies that
 * subject into its title) are unreadable on a road that hands in no rule. So a new road
 * that forgets `deps.concerned` shows too little, never a sent mail to someone the company's setting keeps it from —
 * the inventory of "every reader of a sent mail goes through the rule" is this default, not a list of call sites.
 */
import { describe, expect, it } from 'vitest'
import { BY_PLACE, recordReader, recordReaders, type ConcernedReading } from '../../src/services/record-access'
import type { RecordAccessRow } from '../../src/ports/records'
import type { ScopeWithRules } from '../../shared/core/permissions'

const member = { companyId: 'co', userId: 'u-bob', role: 'member' as const }
/** A record placed in the company's open root: everyone reads its place. */
const at = (type: string): RecordAccessRow => ({ id: `${type}-0001aa`, type, scopeId: null, path: null, folder: '', personalOwner: null, members: null, audience: null })
/** The company root, read by everyone. */
const open: ScopeWithRules[] = [{ id: 's-root', path: '', kind: 'company', departmentId: null, repoId: null, rules: [{ id: 'r', subjectType: 'everyone', subjectId: null, canRead: true, canWrite: true }] }]
const rule = (full: boolean): ConcernedReading => () => ({ reads: () => full, stub: () => false, prime: () => {} })

describe('a record the rule decides, on a road without the rule', () => {
  for (const type of ['approval', 'outbound_message', 'interaction', 'reply_request']) {
    it(`${type}: unreadable without the rule, for one member and for "who should hear"`, () => {
      expect(recordReader(member, open).record(at(type))).toBe(false)
      expect(recordReaders('co', at(type), [{ userId: 'u-bob', role: 'member' }], open)).toEqual([])
    })
    it(`${type}: the rule decides when handed in; BY_PLACE asks the place alone`, () => {
      expect(recordReader(member, open, rule(true)).record(at(type))).toBe(true)
      expect(recordReader(member, open, rule(false)).record(at(type))).toBe(false)
      expect(recordReader(member, open, BY_PLACE).record(at(type))).toBe(true)
    })
  }
  it('any other type reads by its place, with or without the rule', () => {
    expect(recordReader(member, open).record(at('task'))).toBe(true)
    expect(recordReader(member, open, rule(false)).record(at('task'))).toBe(true)
  })
})
