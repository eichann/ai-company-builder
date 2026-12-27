/**
 * The one rule of who reads a record is not optional for the types it decides (records.md "Records read by the people
 * they concern", outbound-mail.md "Who reads a sent mail"): an approval, an outbound mail, any 「やりとり」 (it may be a
 * sent mail's receipt, whose title is the mail's subject) and any 返事のお願い (made from a 「やりとり」, it copies that
 * subject into its title) are unreadable on a road that hands in no rule. So a new road
 * that forgets `deps.concerned` shows too little, never a sent mail to someone the company's setting keeps it from —
 * the inventory of "every reader of a sent mail goes through the rule" is this default, not a list of call sites.
 */
import { describe, expect, it } from 'vitest'
import { BY_PLACE, readByEveryone, recordReader, recordReaders, type ConcernedReading } from '../../src/services/record-access'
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

describe('the rows all of several people read', () => {
  const people = ['u-a', 'u-b', 'u-c'].map(userId => ({ userId, role: 'member' as const }))
  const mail = (id: string): RecordAccessRow => ({ ...at('outbound_message'), id })
  const [all, notB, onlyA] = [mail('all'), mail('not-b'), mail('only-a')]
  const reads: Record<string, string[]> = { 'u-a': ['all', 'not-b', 'only-a'], 'u-b': ['all'], 'u-c': ['all', 'not-b'] }
  /** As the mail's own rule: what was read for one person is kept in their reader; asked of a row it was not handed, it reads it alone. */
  const counted = () => {
    const made: string[] = []
    let alone = 0
    const concerned: ConcernedReading = m => {
      made.push(m.userId)
      const facts = new Map<string, boolean>()
      const learn = (r: RecordAccessRow) => facts.set(r.id, reads[m.userId].includes(r.id))
      return { reads: r => { if (!facts.has(r.id)) { alone++; learn(r) } return facts.get(r.id) === true }, prime: rows => rows.forEach(learn) }
    }
    return { concerned, made, alone: () => alone }
  }

  it('the same answer as asking each person of each row, whoever is asked first', () => {
    const rows = [all, notB, onlyA, at('task'), { ...at('task'), id: 'mine', personalOwner: 'u-a' }]
    for (const order of [people, [...people].reverse()]) {
      const { concerned } = counted()
      const each = rows.filter(r => recordReaders('co', r, order, open, concerned).length === order.length)
      expect(readByEveryone('co', rows, order, open, concerned)).toEqual(each)
      expect(each.map(r => r.id)).toEqual(['all', 'task-0001aa'])
    }
  })
  it('one reader a person, its facts read for all the rows at once; nobody more once no row is left', () => {
    const c = counted()
    readByEveryone('co', [all, notB, onlyA], people, open, c.concerned)
    expect([c.made, c.alone()]).toEqual([['u-a', 'u-b', 'u-c'], 0])
    const none = counted()
    expect(readByEveryone('co', [onlyA], people, open, none.concerned)).toEqual([])
    expect(none.made).toEqual(['u-a', 'u-b'])
  })
})
