/**
 * The keys a 相手 is matched by (shared/core/identity.ts, identity.md).
 *
 * Guards:
 * - a free-mail domain (and its subdomains) is never a company's domain,
 *   however it is written;
 * - a proposal body never carries control characters or an unbounded reason.
 */
import { describe, expect, it } from 'vitest'
import { companyDomainOfAddress, identityKeysOf, IDENTITY_REASON_MAX, keysTie, readIdentityProposal, rejudgeDomainOnlyMerges, type RejudgeMember } from '../../../shared/core/identity'

describe('free-mail domains', () => {
  it('are never a company domain, however written', () => {
    for (const domain of ['gmail.com', 'GMAIL.COM', '@gmail.com', 'www.gmail.com', 'gmail.com.', 'docomo.ne.jp', 'mail.yahoo.co.jp', 'icloud.com']) {
      expect(identityKeysOf({ counterpart_kind: 'company', domain }).domain, domain).toBeNull()
    }
    expect(identityKeysOf({ counterpart_kind: 'company', email: 'shop@outlook.jp' }).domain).toBeNull()
    expect(companyDomainOfAddress('a@softbank.ne.jp')).toBeNull()
  })

  it('a company’s own domain is kept, normalized; a look-alike of a free-mail domain is not free mail', () => {
    expect(identityKeysOf({ counterpart_kind: 'company', domain: ' WWW.A-Corp.example ' }).domain).toBe('a-corp.example')
    expect(identityKeysOf({ counterpart_kind: 'company', domain: 'notgmail.com' }).domain).toBe('notgmail.com')
    expect(companyDomainOfAddress('x@a-corp.example')).toBe('a-corp.example')
  })
})

describe('keysTie (what automatic matching ties)', () => {
  const at = (o: Partial<Parameters<typeof keysTie>[0]>) => ({ recordId: 'r', kind: 'company' as const, email: null, domain: null, held: false, marked: true, ...o })
  it('ties the same address or company domain between marked members of one kind only', () => {
    expect(keysTie(at({ email: 'a@x.example' }), at({ email: 'a@x.example' }))).toBe(true)
    expect(keysTie(at({ domain: 'x.example' }), at({ domain: 'x.example' }))).toBe(true)
    // A company and a person with one address are not one.
    expect(keysTie(at({ email: 'a@x.example' }), at({ kind: 'person', email: 'a@x.example' }))).toBe(false)
    expect(keysTie(at({ domain: 'gmail.com' }), at({ domain: 'gmail.com' }))).toBe(false)
    expect(keysTie(at({ email: 'a@x.example', marked: false }), at({ email: 'a@x.example' }))).toBe(false)
    expect(keysTie(at({ email: 'a@x.example', held: true }), at({ email: 'a@x.example' }))).toBe(false)
  })
})

describe('proposal bodies', () => {
  it('strip control characters and refuse an overlong reason', () => {
    const r = readIdentityProposal({ a: 'customer-aaaaaaaa', b: 'customer-bbbbbbbb', reason: '同じ\n会社\u0007です' })
    expect(r).toMatchObject({ reason: '同じ 会社 です', confidence: null })
    expect(typeof readIdentityProposal({ a: 'customer-aaaaaaaa', b: 'customer-bbbbbbbb', reason: 'あ'.repeat(IDENTITY_REASON_MAX + 1) })).toBe('string')
    expect(typeof readIdentityProposal({ a: 'customer-aaaaaaaa', b: 'customer-aaaaaaaa', reason: 'x' })).toBe('string')
    expect(typeof readIdentityProposal({ a: '../etc', b: 'customer-aaaaaaaa', reason: 'x' })).toBe('string')
  })
})

describe('re-judging domain-only merges under the planned rule (made-up data)', () => {
  let t = 0
  const mem = (recordId: string, identityId: string, how: RejudgeMember['how'], keys: { email?: string; domain?: string; kind?: 'company' | 'person'; held?: boolean } = {}): RejudgeMember => ({
    recordId, identityId, how, kind: keys.kind ?? 'company', email: keys.email ?? null, domain: keys.domain ?? 'x-corp.example', held: keys.held ?? false,
    joinedAt: `2026-12-01T00:00:${String(t++).padStart(2, '0')}.000Z`,
  })

  it('a member joined by domain alone falls out as a candidate; old and new side by side', () => {
    t = 0
    const rows = [mem('r1', 'i1', 'new', { email: 'info@x-corp.example' }), mem('r2', 'i1', 'domain'), mem('r3', 'i1', 'email', { email: 'info@x-corp.example' })]
    expect(rejudgeDomainOnlyMerges(rows)).toEqual([{ identityId: 'i1', before: ['r1', 'r2', 'r3'], stays: ['r1', 'r3'], candidates: [{ recordIds: ['r2'], domain: 'x-corp.example' }] }])
  })

  it('what joined the domain-only member by address goes with it', () => {
    t = 0
    const rows = [mem('r1', 'i1', 'new'), mem('r2', 'i1', 'domain', { email: 'sales@x-corp.example' }), mem('r3', 'i1', 'email', { email: 'sales@x-corp.example' })]
    expect(rejudgeDomainOnlyMerges(rows)[0]).toMatchObject({ stays: ['r1'], candidates: [{ recordIds: ['r2', 'r3'] }] })
  })

  it('a person\'s decisions stay: approved and a second new member are with the oldest; an address of the same kind ties a domain member back', () => {
    t = 0
    const approved = [mem('r1', 'i1', 'new'), mem('r2', 'i1', 'domain'), mem('r3', 'i1', 'approved'), mem('r4', 'i1', 'new')]
    expect(rejudgeDomainOnlyMerges(approved)[0]).toMatchObject({ stays: ['r1', 'r3', 'r4'], candidates: [{ recordIds: ['r2'] }] })
    const tied = [mem('r5', 'i2', 'new', { email: 'a@y.example' }), mem('r6', 'i2', 'domain', { email: 'a@y.example' })]
    expect(rejudgeDomainOnlyMerges(tied)).toEqual([])
    const otherKind = [mem('r7', 'i3', 'new', { email: 'a@z.example', kind: 'person' }), mem('r8', 'i3', 'domain', { email: 'a@z.example' })]
    expect(rejudgeDomainOnlyMerges(otherKind)).toHaveLength(1)
  })

  it('judged by how each joined, not by when: an approval renews the named members\' time, leaving a domain-only member the oldest', () => {
    t = 0
    const d = mem('r1', 'i1', 'domain')
    const a = mem('r2', 'i1', 'approved')
    const b = mem('r3', 'i1', 'approved')
    expect(rejudgeDomainOnlyMerges([d, a, b])).toEqual([{ identityId: 'i1', before: ['r1', 'r2', 'r3'], stays: ['r2', 'r3'], candidates: [{ recordIds: ['r1'], domain: 'x-corp.example' }] }])
    // Its first member split off: what joined by address stays, the domain-only member is a candidate.
    const left = [mem('r4', 'i2', 'domain'), mem('r5', 'i2', 'email', { email: 'a@w.example' }), mem('r6', 'i2', 'email', { email: 'a@w.example' })]
    expect(rejudgeDomainOnlyMerges(left)[0]).toMatchObject({ stays: ['r5', 'r6'], candidates: [{ recordIds: ['r4'] }] })
  })

  it('with the first member split off, the group reached by address without a domain-only member stays', () => {
    t = 0
    // A(new, a@) → D(domain, d@) → E(email, d@: tied to D) → F(email, a@: tied to A); then A is split off.
    const a = mem('rA', 'i1', 'split', { email: 'a@x.example', held: true })
    const rows = [a, mem('rD', 'i1', 'domain', { email: 'd@x.example' }), mem('rE', 'i1', 'email', { email: 'd@x.example' }), mem('rF', 'i1', 'email', { email: 'a@x.example' })]
    expect(rejudgeDomainOnlyMerges(rows)[0]).toMatchObject({ stays: ['rF'], candidates: [{ recordIds: ['rD', 'rE'] }] })
  })

  it('identities without a domain-only member, and held members, are not reported', () => {
    t = 0
    const rows = [mem('r1', 'i1', 'new'), mem('r2', 'i1', 'email', { email: 'a@x.example' }), mem('r3', 'i2', 'split', { held: true }), mem('r4', 'i3', 'domain', { held: true })]
    expect(rejudgeDomainOnlyMerges(rows)).toEqual([])
  })
})
