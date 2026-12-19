/**
 * Matching people and companies (名寄せ, `.claude/rules/identity.md`):
 * services/identities.ts over the real SQLite handle.
 *
 * Guards:
 * - the same address is one 相手; the same company domain is one company —
 *   never a free-mail domain, never a person by domain, never across kinds;
 * - anything else only through a proposal a person approves (merging), a
 *   rejected pair is not proposed again, a pending one is not duplicated;
 * - split takes a record out for good: automatic matching never puts it back,
 *   while new records with the same address still join the original;
 * - history keeps every step;
 * - no leaks: a record the caller cannot read (private folder, someone's own
 *   record — owners and admins included) is missing from members, proposals,
 *   history and address lookups, and naming it gets the missing answer;
 * - another company's records and proposals are missing and stay unchanged;
 * - the mark 「自動でまとめる」 (design 2026-12-13 §9-5) is asked on both sides: a record of an unmarked
 *   type (`actor` without `auto_match`, or `auto_match: false`) is never joined to another nor joined by
 *   one, whichever comes first, stays a candidate for a proposal, and is never who an address is; changing
 *   the mark splits nothing and re-matches nothing already there;
 * - a 相手 across 案件 (query `actor`, design §4-2): what links to it or to its 名寄せ the caller reads, an unreadable record
 *   neither listed nor counted, an unreadable or other-company 相手 the missing answer, an unmarked type its record alone.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createIdentityService, type IdentityService } from '../../src/services/identities'
import { createRecordService } from '../../src/services/records'
import type { Member } from '../../src/services/access'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { concernedOver } from '../helpers/concerned'

const TS = '2026-11-02T00:00:00.000Z'
const actorType = (label: string, head: string) => `---\nlabel: ${label}\n${head}\nstorage: server\nfields:\n  counterpart_kind: { label: 会社か人か, kind: choice, options: [company, person], source: server }\n  domain: { label: ドメイン, kind: text, source: server }\n  email: { label: メール, kind: text, source: server }\nstates: [active]\n---\n`
const CUSTOMER_TYPE = actorType('顧客', 'version: 1\nimplements: [actor]')
/** The mark taken off: never matched automatically (a family may share an address). */
const STUDENT_TYPE = actorType('受講生', 'version: 1\nimplements: [actor]\nauto_match: false')
/** The old name with the mark taken off on purpose. */
const GUEST_TYPE = actorType('ゲスト', 'version: 1\nimplements: [actor]\nauto_match: false')

let conn: Database.Database
let source: CompanyDataSource
let svc: IdentityService
let n = 0

const ROLES: Record<string, string> = { 'u-owner': 'owner', 'u-admin': 'admin' }
const m = (userId: string, co = 'a'): Member => ({ companyId: co, userId, role: ROLES[userId] ?? 'member' })

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

function company(id: string) {
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${id}-root`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-root-r`, `${id}-root`, TS)
  // 秘書室: a folder u-mallory cannot read.
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '秘書室', 'folder', ?)").run(`${id}-sec`, id, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(`${id}-sec-e`, `${id}-sec`, TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'user', 'u-mallory', 0, 0, ?)").run(`${id}-sec-m`, `${id}-sec`, TS)
  const records = source.forCompany(id).records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  for (const [name, text] of [['customer', CUSTOMER_TYPE], ['student', STUDENT_TYPE], ['guest', GUEST_TYPE]]) defineType(id, name, text)
}

function defineType(co: string, name: string, text: string, at = TS) {
  const t = parseTypeFile(name, text)
  if (!t.ok) throw new Error(t.errors.join())
  source.forCompany(co).records.insertTypeVersion({ name, version: t.definition.version, definition: canonicalTypeJson(t.definition), source: 'file', commitSha: null, createdAt: at })
}

/** A 相手 record (server only), optionally in a folder or someone's own. */
function customer(title: string, fields: Record<string, string>, opts: { co?: string; folder?: string; owner?: string; type?: string; at?: string; typeVersion?: number } = {}): string {
  const type = opts.type ?? 'customer'
  const id = `${type}-${String(++n).padStart(8, '0')}`
  const records = source.forCompany(opts.co ?? 'a').records
  records.upsert({
    id, type, typeVersion: opts.typeVersion ?? 1, scopeId: null, path: null, folder: opts.folder ?? null, personalOwner: opts.owner ?? null,
    title, summary: '', createdAt: opts.at ?? TS, updatedAt: opts.at ?? TS, removedAt: null,
  })
  records.writeState({ recordId: id, state: 'active', fields: JSON.stringify(fields), version: 1, updatedAt: opts.at ?? TS }, 0)
  return id
}

/** The one answer of an address (`resolveAddress` without its candidates). */
const addr = (member: Member, address: string) => { const r = ok(svc.resolveAddress(member, address)); return { person: r.person, company: r.company } }
const identityOf = (id: string, who = 'u-alice', co = 'a') => ok(svc.ofRecord(m(who, co), id))
const memberIds = (id: string, who = 'u-alice') => identityOf(id, who).members.map(x => x.recordId).sort()
const company_ = (domain: string, email = '') => ({ counterpart_kind: 'company', domain, email })
const person = (email: string) => ({ counterpart_kind: 'person', email })

beforeEach(() => {
  n = 0
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  let tick = 0
  let id = 0
  svc = createIdentityService({
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => `2026-11-02T01:00:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 },
    ids: { newId: () => `id-${++id}`, newToken: () => 't' },
    concerned: concernedOver(source),
  })
  company('a')
  company('b')
})

describe('automatic matching', () => {
  it('the same address is one person; the same company domain is one company', () => {
    const p1 = customer('鈴木さん（HubSpot）', person('Suzuki@A-Corp.example'))
    const p2 = customer('鈴木 一郎（メール）', person('suzuki@a-corp.example'))
    const c1 = customer('株式会社エー', company_('a-corp.example'))
    const c2 = customer('株式会社エー（freee）', company_('', 'info@a-corp.example'))
    const c3 = customer('エー社', company_('www.A-CORP.example'))
    expect(memberIds(p1)).toEqual([p1, p2].sort())
    expect(memberIds(c1)).toEqual([c1, c2, c3].sort())
    // A person is never put into the company by its domain.
    expect(memberIds(c1)).not.toContain(p1)
    const hist = identityOf(c1).history
    expect(hist.filter(h => h.action === 'joined').map(h => h.how).sort()).toEqual(['domain', 'domain', 'new'])
    expect(hist.every(h => h.actor.kind === 'auto')).toBe(true)
  })

  it('a free-mail domain never makes two companies one, nor people one company', () => {
    const g1 = customer('個人事業 A', company_('gmail.com', 'a.shop@gmail.com'))
    const g2 = customer('個人事業 B', company_('', 'b.shop@gmail.com'))
    const y1 = customer('C 商店', company_('', 'c@mail.yahoo.co.jp'))
    const y2 = customer('D 商店', company_('', 'd@yahoo.co.jp'))
    expect(memberIds(g1)).toEqual([g1])
    expect(memberIds(g2)).toEqual([g2])
    expect(memberIds(y1)).toEqual([y1])
    expect(memberIds(y2)).toEqual([y2])
    // The same Gmail address is still the same 相手.
    const g3 = customer('個人事業 A（請求）', company_('', 'A.Shop@gmail.com'))
    expect(memberIds(g1)).toEqual([g1, g3].sort())
    // Address lookups: a Gmail sender finds its own 相手 but no company by domain.
    expect(addr(m('u-alice'), 'someone@gmail.com')).toEqual({ person: [], company: [] })
    expect(addr(m('u-alice'), 'a.shop@gmail.com').company.sort()).toEqual([g1, g3].sort())
  })

  it('a company and a person are not matched, even by the same address', () => {
    const c = customer('株式会社ビー', company_('b-corp.example', 'info@b-corp.example'))
    const p = customer('受付', person('info@b-corp.example'))
    expect(memberIds(c)).toEqual([c])
    expect(memberIds(p)).toEqual([p])
  })

  it('an address finds the person and, through the domain, the company', () => {
    const c = customer('株式会社エー', company_('a-corp.example'))
    const p = customer('山口さん', person('yamaguchi@a-corp.example'))
    expect(addr(m('u-alice'), 'YAMAGUCHI@a-corp.example')).toEqual({ person: [p], company: [c] })
    expect(addr(m('u-alice'), 'new@a-corp.example')).toEqual({ person: [], company: [c] })
  })
})

describe('proposals and approval', () => {
  it('two different-looking 相手 become one only when a person approves', () => {
    const hub = customer('株式会社サンプル', company_('sample.example'))
    const free = customer('株式会社エス（freee）', company_('s-sample.example'))
    const r = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: hub, b: free, reason: '請求先の住所と電話番号が同じ', confidence: 0.8 }))
    expect(r.created).toBe(true)
    expect(memberIds(hub)).toEqual([hub])
    expect(ok(svc.proposals(m('u-bob'))).proposals.map(p => p.id)).toEqual([r.proposal.id])
    // The same pair again is the same proposal, not a second one.
    expect(ok(svc.propose(m('u-bob'), { kind: 'ai' }, { a: free, b: hub, reason: '同じ', confidence: null }))).toMatchObject({ created: false, proposal: { id: r.proposal.id } })

    const d = ok(svc.decide(m('u-bob'), r.proposal.id, 'approve'))
    expect(d.proposal).toMatchObject({ status: 'approved', decidedBy: 'u-bob' })
    expect(memberIds(hub)).toEqual([hub, free].sort())
    // A new record with the other's domain now joins the merged identity.
    const later = customer('サンプル社', company_('s-sample.example'))
    expect(memberIds(hub)).toContain(later)
    const actions = identityOf(hub).history.map(h => `${h.recordId === hub ? 'hub' : h.recordId === free ? 'free' : 'later'}:${h.action}:${h.actor.kind}`)
    expect(actions).toEqual(expect.arrayContaining(['hub:joined:auto', 'hub:proposed:ai', 'free:proposed:ai', 'hub:approved:human', 'free:approved:human', 'later:joined:auto']))
    // Decided once.
    expect(svc.decide(m('u-alice'), r.proposal.id, 'reject')).toMatchObject({ ok: false, kind: 'conflict' })
  })

  it('a rejected pair stays apart and is not proposed again', () => {
    const x = customer('エックス商事', company_('x.example'))
    const y = customer('エックス産業', company_('x-sangyo.example'))
    const p = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: x, b: y, reason: '名前が似ている' })).proposal
    ok(svc.decide(m('u-bob'), p.id, 'reject'))
    expect(memberIds(x)).toEqual([x])
    expect(svc.propose(m('u-alice'), { kind: 'ai' }, { a: y, b: x, reason: 'やはり同じ' })).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'IDENTITY_REJECTED_BEFORE' } })
  })

  it('a company and a person cannot be proposed as the same', () => {
    const c = customer('株式会社エー', company_('a-corp.example'))
    const p = customer('山口さん', person('yamaguchi@other.example'))
    expect(svc.propose(m('u-alice'), { kind: 'ai' }, { a: c, b: p, reason: 'x' })).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'IDENTITY_KIND_MISMATCH' } })
  })
})

describe('who may approve (owner decision 2026-12-12, identity.md "Approving")', () => {
  // Group A: an open company and a note in 秘書室 (u-mallory cannot read it), one by domain.
  // Group B: another company and u-alice's own record of it (only she reads it), one by domain.
  function twoGroups() {
    const open = customer('株式会社エイチ', company_('h-corp.example'))
    const secret = customer('エイチ社（秘書室メモ）', company_('h-corp.example'), { folder: '秘書室' })
    const other = customer('エイチ商事', company_('h-shoji.example'))
    const mine = customer('エイチ商事（自分のメモ）', company_('h-shoji.example'), { owner: 'u-alice' })
    const p = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: open, b: other, reason: '同じ会社の別名' })).proposal
    return { open, secret, other, mine, p }
  }
  const PEOPLE = ['u-alice', 'u-bob', 'u-mallory', 'u-owner', 'u-admin']

  it('before: anyone who read the two named records; now: only who reads both groups whole', () => {
    const { open, other, p } = twoGroups()
    // The rule before this change, stated as it was: reading the two named records was enough.
    const before = PEOPLE.filter(who => svc.ofRecord(m(who), open).ok && svc.ofRecord(m(who), other).ok)
    expect(before).toEqual(['u-alice', 'u-bob', 'u-mallory', 'u-owner', 'u-admin'])
    // Now: everyone but u-alice is handed on, nothing changes.
    const refused = PEOPLE.filter(who => who !== 'u-alice').filter(who => {
      const r = svc.decide(m(who), p.id, 'approve')
      return !r.ok && r.kind === 'forbidden' && (r.body as { code: string }).code === 'IDENTITY_NEEDS_WIDER_APPROVER'
    })
    expect(refused).toEqual(['u-bob', 'u-mallory', 'u-owner', 'u-admin'])
    expect(memberIds(open)).not.toContain(other)
    expect(ok(svc.proposals(m('u-alice'))).proposals.map(x => x.id)).toEqual([p.id])
    // u-alice reads every record of both: she approves, and the whole of B moves.
    expect(ok(svc.decide(m('u-alice'), p.id, 'approve')).proposal.status).toBe('approved')
    expect(memberIds(open)).toHaveLength(4)
  })

  it('the answer is the same whichever side hides what, and says nothing of it', () => {
    const { secret, mine, p } = twoGroups()
    const bob = svc.decide(m('u-bob'), p.id, 'approve') // hidden: u-alice's own record, in B
    const mallory = svc.decide(m('u-mallory'), p.id, 'approve') // hidden: the 秘書室 note, in A
    expect(bob).toEqual(mallory)
    const text = JSON.stringify(bob)
    for (const hidden of [secret, mine, '秘書室', '自分のメモ', '1', '2']) expect(text).not.toContain(hidden)
  })

  it('a removed record the approver cannot read still keeps them out (it would move too)', () => {
    const open = customer('株式会社エル', company_('l-corp.example'))
    const secret = customer('エル社（秘書室メモ）', company_('l-corp.example'), { folder: '秘書室' })
    const other = customer('エル商事', company_('l-shoji.example'))
    expect(memberIds(open)).toContain(secret)
    conn.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(TS, 'a', secret)
    const p = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: open, b: other, reason: '同じ' })).proposal
    expect(svc.decide(m('u-mallory'), p.id, 'approve')).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'IDENTITY_NEEDS_WIDER_APPROVER' } })
    expect(source.forCompany('a').identities.member(secret)?.identityId).toBe(source.forCompany('a').identities.member(open)?.identityId)
    expect(source.forCompany('a').identities.member(other)?.identityId).not.toBe(source.forCompany('a').identities.member(open)?.identityId)
    ok(svc.decide(m('u-bob'), p.id, 'approve'))
  })

  it('rejecting stays with anyone who reads the two named records (it moves nothing)', () => {
    const { p } = twoGroups()
    expect(ok(svc.decide(m('u-mallory'), p.id, 'reject')).proposal.status).toBe('rejected')
  })

  it('groups changed after the proposal go back to review, then the next approval goes through', () => {
    const x = customer('アイ物産', company_('i-bussan.example'))
    const y = customer('アイ産業', company_('i-sangyo.example'))
    const p = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: x, b: y, reason: '同じ' })).proposal
    // A record joins y's group by domain after the proposal.
    const later = customer('アイ産業（支店）', company_('i-sangyo.example'))
    expect(memberIds(y)).toContain(later)
    expect(svc.decide(m('u-bob'), p.id, 'approve')).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'IDENTITY_PROPOSAL_STALE' } })
    expect(memberIds(x)).toEqual([x])
    expect(ok(svc.proposals(m('u-bob'))).proposals.map(q => q.status)).toEqual(['pending'])
    // Reviewed again (the proposal now holds the groups as they are): approved.
    ok(svc.decide(m('u-bob'), p.id, 'approve'))
    expect(memberIds(x)).toEqual([x, y, later].sort())
  })

  it('a member split off after the proposal sends it back too, and a proposal made before is reviewed once', () => {
    const x = customer('ジェイ社', company_('j-corp.example'))
    const x2 = customer('ジェイ社（請求）', company_('j-corp.example'))
    const y = customer('ジェイ商会', company_('j-shokai.example'))
    const p = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: x, b: y, reason: '同じ' })).proposal
    ok(svc.split(m('u-alice'), x2))
    expect(svc.decide(m('u-bob'), p.id, 'approve')).toMatchObject({ ok: false, body: { code: 'IDENTITY_PROPOSAL_STALE' } })
    // A proposal stored before members_seen existed.
    const z = customer('ケイ社', company_('k-corp.example'))
    const w = customer('ケイ商事', company_('k-shoji.example'))
    const q = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: z, b: w, reason: '同じ' })).proposal
    conn.prepare('UPDATE identity_proposals SET members_seen = NULL WHERE id = ?').run(q.id)
    expect(svc.decide(m('u-bob'), q.id, 'approve')).toMatchObject({ ok: false, body: { code: 'IDENTITY_PROPOSAL_STALE' } })
    ok(svc.decide(m('u-bob'), q.id, 'approve'))
    expect(memberIds(z)).toEqual([z, w].sort())
  })
})

describe('split', () => {
  it('takes a record out for good; new records with the address still join the original', () => {
    const p1 = customer('代表アドレス（営業）', person('info@c-corp.example'))
    const p2 = customer('代表アドレス（経理）', person('info@c-corp.example'))
    expect(memberIds(p1)).toEqual([p1, p2].sort())
    // Split the oldest: it is the first candidate automatic matching would pick.
    const v = ok(svc.split(m('u-alice'), p1))
    expect(v.members).toMatchObject([{ recordId: p1, held: true, how: 'split' }])
    expect(v.history.map(h => h.action)).toEqual(['joined', 'split'])
    const p3 = customer('代表アドレス（総務）', person('info@c-corp.example'))
    expect(memberIds(p2)).toEqual([p2, p3].sort())
    expect(memberIds(p1)).toEqual([p1])
    // Bringing it back is a person's approval.
    const pr = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: p2, b: p1, reason: '同じ窓口だった' })).proposal
    ok(svc.decide(m('u-bob'), pr.id, 'approve'))
    expect(memberIds(p1)).toEqual([p1, p2, p3].sort())
  })

  it('a record split off is never a target of automatic matching', () => {
    const p1 = customer('共有アドレス 1', person('shared@d-corp.example'))
    const p2 = customer('共有アドレス 2', person('shared@d-corp.example'))
    ok(svc.split(m('u-alice'), p1))
    ok(svc.split(m('u-alice'), p2))
    const p3 = customer('共有アドレス 3', person('shared@d-corp.example'))
    expect(memberIds(p1)).toEqual([p1])
    expect(memberIds(p2)).toEqual([p2])
    expect(memberIds(p3)).toEqual([p3])
  })
})

describe('looking up an address after a split (identity.md "Split")', () => {
  it('a record a person split off is not found again by its address', () => {
    const p1 = customer('代表アドレス（営業）', person('info@e-corp.example'))
    const p2 = customer('代表アドレス（経理）', person('info@e-corp.example'))
    expect(addr(m('u-alice'), 'info@e-corp.example').person.sort()).toEqual([p1, p2].sort())
    ok(svc.split(m('u-alice'), p1))
    // The address stands for the identity it was not split from.
    expect(addr(m('u-alice'), 'INFO@e-corp.example').person).toEqual([p2])
    // Both split: the address says nothing certain any more.
    ok(svc.split(m('u-alice'), p2))
    expect(addr(m('u-alice'), 'info@e-corp.example').person).toEqual([])
  })

  it('a company split off is not found again by its domain', () => {
    const c1 = customer('株式会社エフ', company_('f-corp.example'))
    const c2 = customer('エフ物産（別会社）', company_('f-corp.example'))
    ok(svc.split(m('u-alice'), c2))
    expect(addr(m('u-alice'), 'someone@f-corp.example').company).toEqual([c1])
    // Brought back by an approved proposal: found again.
    const pr = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: c1, b: c2, reason: '同じ会社だった' })).proposal
    ok(svc.decide(m('u-alice'), pr.id, 'approve'))
    expect(addr(m('u-alice'), 'someone@f-corp.example').company.sort()).toEqual([c1, c2].sort())
  })

  it('a 相手 of unstated kind is not the person of an address', () => {
    const unstated = customer('担当者不明', { email: 'who@g-corp.example' })
    const p = customer('田中さん', person('tanaka@g-corp.example'))
    expect(addr(m('u-alice'), 'who@g-corp.example')).toEqual({ person: [], company: [] })
    expect(addr(m('u-alice'), 'tanaka@g-corp.example').person).toEqual([p])
    expect(memberIds(unstated)).toEqual([unstated])
  })
})

describe('no leaks', () => {
  it('a record in a folder the caller cannot read is missing everywhere', () => {
    const open = customer('株式会社エー', company_('a-corp.example'))
    const secret = customer('株式会社エー（秘書室メモ）', company_('a-corp.example'), { folder: '秘書室' })
    const other = customer('株式会社ゼット', company_('z.example'))
    const p = ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: secret, b: other, reason: '同じ' })).proposal
    // Alice reads both.
    expect(memberIds(open)).toEqual([open, secret].sort())
    // Mallory: the secret is not a member, not in the history, its proposal does not exist.
    const view = identityOf(open, 'u-mallory')
    expect(view.members.map(x => x.recordId)).toEqual([open])
    expect(JSON.stringify(view)).not.toContain(secret)
    expect(JSON.stringify(view)).not.toContain('秘書室')
    expect(ok(svc.proposals(m('u-mallory'))).proposals).toEqual([])
    expect(addr(m('u-mallory'), 'x@a-corp.example').company).toEqual([open])
    const missingRecord = 'customer-99999999'
    const asMissing = (r: unknown, id: string) => JSON.parse(JSON.stringify(r).replaceAll(id, '<id>'))
    expect(asMissing(svc.ofRecord(m('u-mallory'), secret), secret)).toEqual(asMissing(svc.ofRecord(m('u-mallory'), missingRecord), missingRecord))
    expect(asMissing(svc.split(m('u-mallory'), secret), secret)).toEqual(asMissing(svc.split(m('u-mallory'), missingRecord), missingRecord))
    expect(asMissing(svc.propose(m('u-mallory'), { kind: 'ai' }, { a: secret, b: other, reason: 'x' }), secret))
      .toEqual(asMissing(svc.propose(m('u-mallory'), { kind: 'ai' }, { a: missingRecord, b: other, reason: 'x' }), missingRecord))
    for (const d of ['approve', 'reject'] as const) {
      expect(asMissing(svc.decide(m('u-mallory'), p.id, d), p.id)).toEqual(asMissing(svc.decide(m('u-mallory'), 'no-such-proposal', d), 'no-such-proposal'))
    }
    // Nothing was decided or moved by those attempts.
    expect(ok(svc.proposals(m('u-alice'))).proposals.map(x => x.status)).toEqual(['pending'])
    expect(memberIds(open)).toEqual([open, secret].sort())
  })

  it('someone’s own record is theirs alone — not the company owner’s or an admin’s', () => {
    const shared = customer('株式会社エー', company_('a-corp.example'))
    const mine = customer('エー社（自分のメモ）', company_('a-corp.example'), { owner: 'u-alice' })
    expect(memberIds(shared, 'u-alice')).toEqual([shared, mine].sort())
    for (const who of ['u-owner', 'u-admin', 'u-bob']) {
      expect(memberIds(shared, who)).toEqual([shared])
      expect(svc.ofRecord(m(who), mine)).toMatchObject({ ok: false, kind: 'not-found', body: { code: 'RECORD_NOT_FOUND' } })
    }
  })

  it('another company’s records and proposals are missing, and stay unchanged', () => {
    const theirs = customer('B 社の顧客', company_('a-corp.example'), { co: 'b' })
    const theirs2 = customer('B 社の顧客 2', company_('b2.example'), { co: 'b' })
    const p = ok(svc.propose(m('u-carol', 'b'), { kind: 'ai' }, { a: theirs, b: theirs2, reason: '同じ' })).proposal
    const ours = customer('株式会社エー', company_('a-corp.example'))
    // Same domain in another company is never matched.
    expect(memberIds(ours, 'u-owner')).toEqual([ours])
    const before = conn.prepare("SELECT * FROM identity_members WHERE company_id = 'b' ORDER BY record_id").all()
    expect(svc.ofRecord(m('u-owner'), theirs)).toMatchObject({ ok: false, kind: 'not-found' })
    expect(svc.split(m('u-owner'), theirs)).toMatchObject({ ok: false, kind: 'not-found' })
    expect(svc.decide(m('u-owner'), p.id, 'approve')).toMatchObject({ ok: false, kind: 'not-found', body: { code: 'IDENTITY_PROPOSAL_NOT_FOUND' } })
    expect(ok(svc.proposals(m('u-owner'))).proposals).toEqual([])
    expect(addr(m('u-owner'), 'x@b2.example').company).toEqual([])
    expect(conn.prepare("SELECT * FROM identity_members WHERE company_id = 'b' ORDER BY record_id").all()).toEqual(before)
    expect(ok(svc.proposals(m('u-carol', 'b'))).proposals.map(x => x.status)).toEqual(['pending'])
  })
})

describe('what a reader is told comes from what they read (identity.md "What a reader is told")', () => {
  it('a match by address with a 相手 the reader cannot read reads as the start of the group', () => {
    const hidden = customer('鈴木さん（秘書室）', person('suzuki@a-corp.example'), { folder: '秘書室' })
    const shown = customer('鈴木さん', person('suzuki@a-corp.example'))
    const mallory = identityOf(shown, 'u-mallory')
    expect(mallory.members).toEqual([expect.objectContaining({ recordId: shown, how: 'new' })])
    expect(mallory.history.map(h => h.how)).toEqual(['new'])
    // The reader of both is told how it joined.
    expect(identityOf(shown).members.find(x => x.recordId === shown)?.how).toBe('email')
    expect(memberIds(shown)).toEqual([hidden, shown].sort())
  })

  it('a match two readable 相手 share stays', () => {
    customer('鈴木さん（秘書室）', person('suzuki@a-corp.example'), { folder: '秘書室' })
    const one = customer('鈴木さん', person('suzuki@a-corp.example'))
    const two = customer('鈴木 一郎', person('suzuki@a-corp.example'))
    expect(identityOf(two, 'u-mallory').members.find(x => x.recordId === two)?.how).toBe('email')
    expect(identityOf(one, 'u-mallory').members.map(x => x.recordId).sort()).toEqual([one, two].sort())
  })

  it('a proposal with a 相手 the reader cannot read is not in their history', () => {
    const hidden = customer('エー社（秘書室）', company_('a-secret.example'), { folder: '秘書室' })
    const shown = customer('株式会社エー', company_('a-corp.example'))
    ok(svc.propose(m('u-alice'), { kind: 'ai' }, { a: shown, b: hidden, reason: '同じ住所' }))
    expect(identityOf(shown, 'u-mallory').history.map(h => h.action)).toEqual(['joined'])
    expect(identityOf(shown).history.map(h => h.action)).toEqual(['joined', 'proposed'])
  })

  it('an approval of a proposal with a 相手 the reader cannot read: not `approved`, not dated by it', () => {
    const hidden = customer('ビー社（秘書室）', company_('b-secret.example'), { folder: '秘書室' })
    const shown = customer('株式会社ビー', company_('b-corp.example'))
    const before = identityOf(shown, 'u-mallory').members.find(x => x.recordId === shown)!
    const p = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: shown, b: hidden, reason: '同じ会社' })).proposal
    ok(svc.decide(m('u-alice'), p.id, 'approve'))
    expect(identityOf(shown).members.find(x => x.recordId === shown)?.how).toBe('approved')
    const after = identityOf(shown, 'u-mallory')
    expect(after.members).toEqual([{ ...before }])
    expect(after.history.map(h => h.action)).toEqual(['joined'])
  })

  it('an address of a 相手 the reader cannot read does not lead to its group', () => {
    const hidden = customer('山口さん（秘書室）', person('yamaguchi@private.example'), { folder: '秘書室' })
    const shown = customer('山口さん', person('yamaguchi@a-corp.example'))
    const p = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: shown, b: hidden, reason: '同じ人' })).proposal
    ok(svc.decide(m('u-alice'), p.id, 'approve'))
    expect(addr(m('u-alice'), 'yamaguchi@private.example').person.sort()).toEqual([hidden, shown].sort())
    expect(addr(m('u-mallory'), 'yamaguchi@private.example')).toEqual({ person: [], company: [] })
    // Its own address still finds it.
    expect(addr(m('u-mallory'), 'yamaguchi@a-corp.example').person).toEqual([shown])
  })
})

describe('the mark 「自動でまとめる」 is asked on both sides (design 2026-12-13 §9-5)', () => {
  const student = (title: string, fields: Record<string, string>) => customer(title, fields, { type: 'student' })
  const look = () => ok(svc.proposals(m('u-alice')))

  it('an unmarked record is never joined, nor joins, whichever comes first — and stays a candidate', () => {
    // A marked 顧客 first, then an unmarked 受講生 with the same address (a family's).
    const c1 = customer('保護者（顧客）', person('family@example.jp'))
    look()
    const s1 = student('受講生 太郎', person('family@example.jp'))
    // …and the other way round: the 受講生 first.
    const s2 = student('受講生 花子', person('home@example.jp'))
    look()
    const c2 = customer('保護者 2（顧客）', person('home@example.jp'))
    for (const id of [c1, s1, s2, c2]) expect(memberIds(id)).toEqual([id])
    // Two unmarked ones with one address stay apart too; two marked ones are still one.
    const s3 = student('受講生 次郎', person('family@example.jp'))
    expect(memberIds(s3)).toEqual([s3])
    const c3 = customer('保護者（顧客・請求）', person('Family@example.jp'))
    expect(memberIds(c1)).toEqual([c1, c3].sort())
    // Each is its own group, so a person can still propose and approve.
    const p = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: c1, b: s1, reason: '同じ人' }))
    expect(p.created).toBe(true)
    ok(svc.decide(m('u-alice'), p.proposal.id, 'approve'))
    expect(memberIds(s1)).toEqual([c1, c3, s1].sort())
  })

  it('a type of the old name with auto_match: false is unmarked; a company is not joined by its domain either', () => {
    const g = customer('ゲスト', company_('b-corp.example'), { type: 'guest' })
    const c = customer('株式会社ビー', company_('b-corp.example'))
    const g2 = customer('ゲスト 2', company_('b-corp.example'), { type: 'guest' })
    for (const id of [g, c, g2]) expect(memberIds(id)).toEqual([id])
  })

  it('an address is only who a marked record is: an unmarked one with it is a candidate, not an answer', () => {
    const s = student('受講生', person('shared@example.jp'))
    expect(addr(m('u-alice'), 'shared@example.jp')).toEqual({ person: [], company: [] })
    const c = customer('保護者', person('shared@example.jp'))
    expect(addr(m('u-alice'), 'shared@example.jp')).toEqual({ person: [c], company: [] })
    const g = customer('ゲスト社', company_('c-corp.example'), { type: 'guest' })
    expect(addr(m('u-alice'), 'x@c-corp.example').company).toEqual([])
    expect(g).toBeTruthy()
    // What a person put together is reached through the marked one.
    const p = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: c, b: s, reason: '同じ人' }))
    ok(svc.decide(m('u-alice'), p.proposal.id, 'approve'))
    expect(addr(m('u-alice'), 'shared@example.jp').person.sort()).toEqual([c, s].sort())
  })

  it('taking the mark off splits nothing; new records no longer join', () => {
    const c1 = customer('鈴木さん', person('suzuki@a-corp.example'))
    const c2 = customer('鈴木さん（請求）', person('suzuki@a-corp.example'))
    expect(memberIds(c1)).toEqual([c1, c2].sort())
    defineType('a', 'customer', actorType('顧客', 'version: 2\nimplements: [actor]\nauto_match: false'))
    const c3 = customer('鈴木さん（3）', person('suzuki@a-corp.example'))
    expect(memberIds(c1)).toEqual([c1, c2].sort())
    expect(memberIds(c3)).toEqual([c3])
  })

  it('putting the mark on matches what is there already; a group a person made stays as it is (owner 2026-12-14)', () => {
    const s1 = student('受講生 A', person('kid@example.jp'))
    const s2 = student('受講生 A（2）', person('kid@example.jp'))
    const t1 = student('受講生 B', person('kid-b@example.jp'))
    const t2 = student('受講生 B（家）', person('kid-b-home@example.jp'))
    ok(svc.decide(m('u-alice'), ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: t1, b: t2, reason: '同じ人' })).proposal.id, 'approve'))
    const t3 = student('受講生 B（3）', person('kid-b@example.jp'))
    // A split record stays out.
    const held = student('受講生 A（別人）', person('kid@example.jp'))
    ok(svc.split(m('u-alice'), held))
    expect(memberIds(s1)).toEqual([s1])
    defineType('a', 'student', actorType('受講生', 'version: 2\nimplements: [actor]\nauto_match: true'))
    expect(memberIds(s1)).toEqual([s1, s2].sort())
    // Matched quietly: no history entry, how and when it joined unchanged (what a reader sees never depends on a hidden record).
    expect(identityOf(s1).members.map(x => x.how)).toEqual(['new', 'new'])
    expect(identityOf(s1).history.filter(h => h.recordId === s1).map(h => h.action)).toEqual(['joined'])
    // t3 was alone: it joins the group a person made; that group is not moved anywhere.
    expect(memberIds(t1)).toEqual([t1, t2, t3].sort())
    expect(memberIds(held)).toEqual([held])
    const s4 = student('受講生 A（4）', person('kid@example.jp'))
    expect(memberIds(s1)).toEqual([s1, s2, s4].sort())
  })

  it('a record is judged once, as its type is when it first joins — whatever was indexed first (agy 2026-12-14)', () => {
    // Indexed before its type file (no type yet): not a 相手 yet, so it waits; it joins marked when the type comes.
    const early = customer('木村さん', person('kimura@a-corp.example'), { type: 'client', typeVersion: 0, at: '2026-10-01T00:00:00.000Z' })
    look()
    defineType('a', 'client', actorType('取引先', 'version: 1\nimplements: [actor]'), '2026-11-05T00:00:00.000Z')
    const later = customer('木村さん（2）', person('kimura@a-corp.example'), { type: 'client' })
    expect(memberIds(early)).toEqual([early, later].sort())
    expect(addr(m('u-alice'), 'kimura@a-corp.example').person.sort()).toEqual([early, later].sort())
  })

  it('taking the mark off and putting it back strands nothing: today\'s groups keep their address (agy 2026-12-14)', () => {
    const c1 = customer('松本さん', person('matsumoto@a-corp.example'))
    const c2 = customer('松本さん（請求）', person('matsumoto@a-corp.example'))
    expect(memberIds(c1)).toEqual([c1, c2].sort())
    // Members from before the column (NULL) read as marked: every 相手 was matched automatically then.
    conn.prepare('UPDATE identity_members SET marked = NULL').run()
    defineType('a', 'customer', actorType('顧客', 'version: 2\nimplements: [actor]\nauto_match: false'), '2026-11-03T00:00:00.000Z')
    expect(addr(m('u-alice'), 'matsumoto@a-corp.example').person.sort()).toEqual([c1, c2].sort())
    const off = customer('松本さん（印なしの間）', person('matsumoto@a-corp.example'), { typeVersion: 2 })
    expect(memberIds(off)).toEqual([off])
    defineType('a', 'customer', actorType('顧客', 'version: 3\nimplements: [actor]\nauto_match: true'), '2026-11-04T00:00:00.000Z')
    expect(addr(m('u-alice'), 'matsumoto@a-corp.example').person.sort()).toEqual([c1, c2, off].sort())
    const c3 = customer('松本さん（3）', person('matsumoto@a-corp.example'), { typeVersion: 3 })
    // What joined while the mark was off is matched once it is back (owner 2026-12-14: the mark applies to history).
    expect(memberIds(off)).toEqual([c1, c2, c3, off].sort())
  })

  it('an address reaches an unmarked record a person put with a marked one (agy 2026-12-14)', () => {
    const c = customer('保護者', person('parent@a-corp.example'))
    const s = student('受講生（保護者の連絡先）', person('parent2@example.jp'))
    ok(svc.decide(m('u-alice'), ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: c, b: s, reason: '同じ人' })).proposal.id, 'approve'))
    expect(addr(m('u-alice'), 'parent2@example.jp').person.sort()).toEqual([c, s].sort())
  })

  it('never tells a reader two records they read are one when only a record they cannot read ties them (agy 2026-12-14)', () => {
    // 秘書室's record joins first (oldest id): its domain is a's, its address is b's.
    const hidden = customer('エー社（秘書室）', company_('a-corp.example', 'hisho@a-corp.example'), { folder: '秘書室' })
    const a = customer('株式会社エー', company_('a-corp.example'))
    const b = customer('エー社 秘書', company_('a-corp-hisho.example', 'hisho@a-corp.example'))
    expect(memberIds(a)).toEqual([hidden, a, b].sort())
    expect(memberIds(a, 'u-mallory')).toEqual([a])
    expect(memberIds(b, 'u-mallory')).toEqual([b])
    expect(identityOf(b, 'u-mallory').members[0].how).toBe('new')
    // For this reader the address reaches two groups (b by address, a by domain): candidates, not one answer.
    expect(ok(svc.resolveAddress(m('u-mallory'), 'hisho@a-corp.example'))).toEqual({ person: [], company: [], candidates: { person: [], company: [[b], [a]] } })
    expect(addr(m('u-mallory'), 'x@a-corp.example').company).toEqual([a])
    expect(addr(m('u-alice'), 'x@a-corp.example').company.sort()).toEqual([hidden, a, b].sort())
    expect(svc.sameActor(m('u-mallory'), [a]).sort()).toEqual([a])
    // Nor by the group's name, nor by refusing to propose them (Codex review 2026-12-14).
    expect(identityOf(a, 'u-mallory').identityId).not.toBe(identityOf(b, 'u-mallory').identityId)
    expect(ok(svc.propose(m('u-mallory'), { kind: 'human' }, { a, b, reason: '同じ会社' })).created).toBe(true)
    // An approval elsewhere that moved the whole group shows only to whom it is about.
    const c = customer('シー社', company_('c-corp.example'))
    ok(svc.decide(m('u-alice'), ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: c, b: a, reason: '同じ会社' })).proposal.id, 'approve'))
    expect(identityOf(b, 'u-mallory').history.map(h => h.action)).not.toContain('approved')
    expect(svc.sameActor(m('u-alice'), [a]).sort()).toEqual([hidden, a, b, c].sort())
  })

  it('putting the mark on joins those waiting to the group automatic matching made, never strands it (Codex 2026-12-14)', () => {
    const s1 = student('受講生 C', person('kid-c@example.jp'))
    const s2 = student('受講生 C（2）', person('kid-c@example.jp'))
    // The students are in their groups before the 顧客 joins (so they come first by joining time).
    look()
    const c = customer('保護者 C', person('kid-c@example.jp'))
    expect(memberIds(c)).toEqual([c])
    defineType('a', 'student', actorType('受講生', 'version: 2\nimplements: [actor]\nauto_match: true'))
    expect(memberIds(c)).toEqual([c, s1, s2].sort())
  })

  it('an approval the reader cannot see never reorders the members they see (Codex 2026-12-14)', () => {
    const x = customer('岡田さん', person('okada@a-corp.example'))
    const y = customer('岡田さん（2）', person('okada@a-corp.example'))
    const hidden = customer('岡田さん（秘書室）', person('okada-home@example.jp'), { folder: '秘書室' })
    ok(svc.decide(m('u-alice'), ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: hidden, b: x, reason: '同じ人' })).proposal.id, 'approve'))
    expect(identityOf(y, 'u-mallory').members.map(o => o.recordId)).toEqual([x, y])
  })

  it('an approval the reader cannot see never makes a later member look like the earlier one (agy 2026-12-14)', () => {
    const x = customer('近藤さん', person('kondo@a-corp.example'))
    const y = customer('近藤さん（2）', person('kondo@a-corp.example'))
    const hidden = customer('近藤さん（秘書室）', person('kondo-home@example.jp'), { folder: '秘書室' })
    // Approving x with the hidden record rewrites x's membership: x now looks newer than y.
    ok(svc.decide(m('u-alice'), ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: hidden, b: x, reason: '同じ人' })).proposal.id, 'approve'))
    const mallory = identityOf(x, 'u-mallory')
    expect(mallory.members.find(o => o.recordId === x)?.how).toBe('new')
    expect(mallory.members.find(o => o.recordId === y)?.how).toBe('email')
  })

  it('an address two groups share is none of them: both are offered as candidates (owner 2026-12-14)', () => {
    const c1 = customer('佐藤さん', person('sato@a-corp.example'))
    const c2 = customer('佐藤さん（請求）', person('sato@a-corp.example'))
    expect(memberIds(c1)).toEqual([c1, c2].sort())
    // A person takes c2 out, then puts it with someone else: two groups now hold a marked record of the address.
    ok(svc.split(m('u-alice'), c2))
    const other = customer('佐藤商店', person('shop@b-corp.example'))
    const p = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: other, b: c2, reason: '同じ人' }))
    ok(svc.decide(m('u-alice'), p.proposal.id, 'approve'))
    expect(memberIds(c2)).toEqual([c2, other].sort())
    expect(ok(svc.resolveAddress(m('u-alice'), 'sato@a-corp.example'))).toEqual({ person: [], company: [], candidates: { person: [[c1], [c2, other].sort()], company: [] } })
    // Put together by a person, the address is that one group again.
    const q = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: c1, b: c2, reason: '同じ人' }))
    ok(svc.decide(m('u-alice'), q.proposal.id, 'approve'))
    expect(addr(m('u-alice'), 'sato@a-corp.example').person.sort()).toEqual([c1, c2, other].sort())
  })

  it('a member that came later never explains how an earlier one joined', () => {
    customer('高橋さん（秘書室）', person('takahashi@a-corp.example'), { folder: '秘書室' })
    const a = customer('高橋さん', person('takahashi@a-corp.example'))
    look()
    const b = customer('高橋さん（2）', person('takahashi@a-corp.example'))
    const mallory = identityOf(a, 'u-mallory')
    expect(mallory.members.find(x => x.recordId === a)?.how).toBe('new')
    expect(mallory.members.find(x => x.recordId === b)?.how).toBe('email')
  })

  it('a member automatic matching never took does not explain a match, even one tied to the reader\'s view (mutation 2026-12-14)', () => {
    const o = student('エー社（受講の窓口）', company_('o.example', 'info@e1-corp.example'))
    look()
    customer('エー社（秘書室）', company_('hidden.example', 'info@e1-corp.example'), { folder: '秘書室' })
    look()
    const mm = customer('エー社', company_('e1-corp.example', 'info@e1-corp.example'))
    look()
    const r = customer('エー社（経理）', company_('e1-corp.example', 'keiri@e1-corp.example'))
    look()
    ok(svc.decide(m('u-alice'), ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: r, b: o, reason: '同じ会社' })).proposal.id, 'approve'))
    const mallory = identityOf(mm, 'u-mallory')
    expect(mallory.members.map(x => x.recordId).sort()).toEqual([o, mm, r].sort())
    // mm joined through the hidden record: o shares its address and came first, but automatic matching never took o.
    expect(mallory.members.find(x => x.recordId === mm)?.how).toBe('new')
  })

  it('an unmarked member a person approved in never explains a match the reader cannot see', () => {
    // The 受講生 is in a group before the 顧客 joins, so only its mark tells it was not what the 顧客 joined.
    const s = student('鈴木さん（受講生）', person('suzuki2@a-corp.example'))
    const t = student('鈴木さん（受講生・家）', person('suzuki-home@example.jp'))
    ok(svc.decide(m('u-alice'), ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: s, b: t, reason: '同じ人' })).proposal.id, 'approve'))
    const hidden = customer('鈴木さん（秘書室）', person('suzuki2@a-corp.example'), { folder: '秘書室' })
    const shown = customer('鈴木さん', person('suzuki2@a-corp.example'))
    expect(identityOf(shown).members.find(x => x.recordId === shown)?.how).toBe('email')
    // Named in the approval: t (not s), so s keeps when it joined.
    const p = ok(svc.propose(m('u-alice'), { kind: 'human' }, { a: hidden, b: t, reason: '同じ人' }))
    ok(svc.decide(m('u-alice'), p.proposal.id, 'approve'))
    const mallory = identityOf(shown, 'u-mallory')
    expect(mallory.members.find(x => x.recordId === shown)?.how).toBe('new')
    // …and s and t are with it only through the hidden record: not with it for this reader.
    expect(mallory.members.map(x => x.recordId)).toEqual([shown])
    expect(identityOf(shown).members.map(x => x.recordId).sort()).toEqual([hidden, shown, s, t].sort())
  })
})

describe('一つの相手を案件をまたいで一覧にする（POST /records/query { actor }、設計 2026-12-13 §4-2）', () => {
  const records = () => createRecordService({ companyData: source, concerned: concernedOver(source), clock: { now: () => TS, nowMs: () => 0 }, indexer: { schedule: async () => {} }, sameActor: (member, ids, leaveOut) => svc.sameActor(member, ids, leaveOut) })
  /** A task (any folder) linked to these 相手 under `counterpart`. */
  function task(title: string, to: string, folder: string | null = null, co = 'a'): string {
    const id = `task-${String(++n).padStart(8, '0')}`
    const repo = source.forCompany(co).records
    repo.upsert({ id, type: 'task', typeVersion: 1, scopeId: null, path: null, folder, personalOwner: null, title, summary: '', createdAt: TS, updatedAt: TS, removedAt: null })
    repo.writeState({ recordId: id, state: 'todo', fields: '{}', version: 1, updatedAt: TS }, 0)
    repo.replaceLinks(id, [{ sourceId: id, name: 'counterpart', position: 0, targetId: to, targetPath: null }])
    return id
  }
  const ids = (who: string, actor: string, co = 'a') => {
    const r = records().query(m(who, co), { actor })
    if (!r.ok) return r.body
    return { total: r.value.total, ids: r.value.records.map(x => x.id).sort() }
  }

  it('同じ相手（名寄せ）の記録につながったものを、読めるものだけ数えて返す。読めない記録は件数にも出ない', () => {
    const hub = customer('鈴木さん（HubSpot）', person('suzuki@a-corp.example'))
    const same = customer('鈴木さん（メール）', person('suzuki@a-corp.example'))
    const hidden = customer('鈴木さん（秘書室）', person('suzuki@a-corp.example'), { folder: '秘書室' })
    const other = customer('佐藤さん', person('sato@b-corp.example'))
    const t1 = task('見積を送る', hub)
    const t2 = task('請求の確認', same)
    const t3 = task('秘書室の件', hidden)
    const t4 = task('秘書室で鈴木さんの件', same, '秘書室')
    task('佐藤さんの件', other)
    // Alice reads everything: every case of the one person, across its records; the 相手 records themselves are not listed.
    expect(ids('u-alice', hub)).toEqual({ total: 4, ids: [t1, t2, t3, t4].sort() })
    // Mallory reads neither 秘書室's 相手 nor its task: they are not listed and not counted.
    expect(ids('u-mallory', hub)).toEqual({ total: 2, ids: [t1, t2].sort() })
    // A 相手 she cannot read is the missing record's answer, as one that does not exist.
    const missing = ids('u-mallory', 'customer-zzzzzzzz')
    expect(ids('u-mallory', hidden)).toEqual(missing)
    expect(missing).toMatchObject({ code: 'RECORD_NOT_FOUND' })
    // Not a 相手 (a task): the same answer.
    expect(ids('u-alice', t1)).toEqual(missing)
    // Another company's 相手 is missing too.
    expect(ids('u-alice', hub, 'b')).toEqual(missing)
  })

  it('前のつなぎ先から取り込んだ相手は、名寄せの仲間として広げない（includeOldConnection のときだけ）', () => {
    const hub = customer('高橋さん', person('takahashi@c-corp.example'))
    const old = customer('高橋さん（前のつなぎ先）', person('takahashi@c-corp.example'))
    const t1 = task('見積', hub)
    const t2 = task('前のつなぎ先の件', old)
    expect(ids('u-alice', hub)).toEqual({ total: 2, ids: [t1, t2].sort() })
    // `old` came in through a connection no install has now.
    conn.prepare("INSERT INTO plugin_external_links (company_id, plugin_id, connection_id, account_id, object, external_id, record_id, seen_at) VALUES ('a', 'sales', 'conn-gone', 'acct', 'company', '1', ?, ?)").run(old, TS)
    expect(ids('u-alice', hub)).toEqual({ total: 1, ids: [t1] })
    const all = records().query(m('u-alice'), { actor: hub, includeOldConnection: true })
    expect(all.ok && all.value.records.map(r => r.id).sort()).toEqual([t1, t2].sort())
    // Named itself: nothing, unless asked for.
    expect(ids('u-alice', old)).toEqual({ total: 0, ids: [] })
    const own = records().query(m('u-alice'), { actor: old, includeOldConnection: true })
    expect(own.ok && own.value.records.map(r => r.id).sort()).toEqual([t1, t2].sort())
  })

  it('印のない相手（自動でまとめない型）は、その記録だけを起点にする', () => {
    const s1 = customer('山田さん', person('yamada@family.example'), { type: 'student' })
    const s2 = customer('山田さん（妹）', person('yamada@family.example'), { type: 'student' })
    const t1 = task('面談', s1)
    task('面談（妹）', s2)
    expect(ids('u-alice', s1)).toEqual({ total: 1, ids: [t1] })
  })

  it('古い共通の型の名前で探すと、新しい名前を言って断る', () => {
    const r = records().query(m('u-alice'), { implements: 'counterpart' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(JSON.stringify(r.body)).toContain('「actor」に変わりました')
    expect(records().query(m('u-alice'), { implements: 'actor' }).ok).toBe(true)
  })
})
