/**
 * SQLite storage of matching people and companies (名寄せ, ports/identities.ts),
 * limited to one company: every statement binds `company_id = ?`.
 */
import type Database from 'better-sqlite3'
import type { IdentityHow, IdentityHistoryAction, IdentityKind } from '../../../shared/core/identity'
import type { IdentityHistoryRow, IdentityMemberRow, IdentityProposalRow, IdentityRepository } from '../../ports/identities'

type MemberRow = {
  record_id: string; identity_id: string; kind: string | null; email: string | null; domain: string | null
  held: number; how: string; joined_at: string; joined_by: string | null; marked: number | null
}
type ProposalRow = {
  id: string; a_record: string; b_record: string; reason: string; confidence: number | null
  proposed_by_kind: string; proposed_by: string; status: string; created_at: string; decided_by: string | null; decided_at: string | null
  members_seen: string | null
}
type HistoryRow = {
  identity_id: string; record_id: string; action: string; how: string | null; proposal_id: string | null
  actor_kind: string; actor_id: string | null; at: string
}

const MEMBER_COLS_NOW = 'record_id, identity_id, kind, email, domain, held, how, joined_at, joined_by, marked'
const MEMBER_ORDER = 'ORDER BY joined_at, record_id'
const PROPOSAL_COLS = 'id, a_record, b_record, reason, confidence, proposed_by_kind, proposed_by, status, created_at, decided_by, decided_at, members_seen'

const member = (r: MemberRow): IdentityMemberRow => ({
  recordId: r.record_id, identityId: r.identity_id, kind: r.kind as IdentityKind | null, email: r.email, domain: r.domain,
  held: r.held === 1, how: r.how as IdentityHow, joinedAt: r.joined_at, joinedBy: r.joined_by,
  // NULL: a member from before the mark existed, when every 相手 was matched automatically.
  marked: r.marked !== 0,
})
const proposal = (r: ProposalRow): IdentityProposalRow => ({
  id: r.id, a: r.a_record, b: r.b_record, reason: r.reason, confidence: r.confidence,
  proposedByKind: r.proposed_by_kind as 'human' | 'ai', proposedBy: r.proposed_by,
  status: r.status as IdentityProposalRow['status'], createdAt: r.created_at, decidedBy: r.decided_by, decidedAt: r.decided_at,
  membersSeen: r.members_seen,
})
const history = (r: HistoryRow): IdentityHistoryRow => ({
  identityId: r.identity_id, recordId: r.record_id, action: r.action as IdentityHistoryAction, how: r.how as IdentityHow | null,
  proposalId: r.proposal_id, actorKind: r.actor_kind as IdentityHistoryRow['actorKind'], actorId: r.actor_id, at: r.at,
})

export function sqliteIdentityRepository(conn: Database.Database, companyId: string): IdentityRepository {
  // A database from before `identity_members.marked` (the read-only rejudge CLI runs no migration): every member reads as
  // taken, as NULL does (Codex review 2026-12-14).
  const hasMarked = (conn.prepare('PRAGMA table_info(identity_members)').all() as Array<{ name: string }>).some(c => c.name === 'marked')
  const MEMBER_COLS = hasMarked ? MEMBER_COLS_NOW : MEMBER_COLS_NOW.replace(', marked', ', NULL AS marked')
  return {
    memberRecordIds() {
      return (conn.prepare('SELECT record_id FROM identity_members WHERE company_id = ?').all(companyId) as Array<{ record_id: string }>).map(r => r.record_id)
    },
    unjoined(types, limit) {
      if (types.length === 0) return []
      return (conn.prepare(`SELECT r.id FROM records r
          WHERE r.company_id = ? AND r.removed_at IS NULL AND r.type IN (SELECT value FROM json_each(?))
            AND NOT EXISTS (SELECT 1 FROM identity_members m WHERE m.company_id = ? AND m.record_id = r.id)
          ORDER BY r.id LIMIT ?`).all(companyId, JSON.stringify(types), companyId, limit) as Array<{ id: string }>).map(r => r.id)
    },
    unmatched(types, limit) {
      if (types.length === 0) return []
      return (conn.prepare(`SELECT m.record_id FROM identity_members m JOIN records r ON r.company_id = m.company_id AND r.id = m.record_id
          WHERE m.company_id = ? AND m.marked = 0 AND m.held = 0 AND r.removed_at IS NULL AND r.type IN (SELECT value FROM json_each(?))
          ORDER BY m.record_id LIMIT ?`).all(companyId, JSON.stringify(types), limit) as Array<{ record_id: string }>).map(r => r.record_id)
    },
    approvedPairs(recordIds) {
      if (recordIds.length === 0) return []
      return (conn.prepare(`SELECT a_record, b_record FROM identity_proposals
          WHERE company_id = ? AND status = 'approved'
            AND (a_record IN (SELECT value FROM json_each(?)) OR b_record IN (SELECT value FROM json_each(?)))`)
        .all(companyId, JSON.stringify(recordIds), JSON.stringify(recordIds)) as Array<{ a_record: string; b_record: string }>)
        .map(r => [r.a_record, r.b_record] as [string, string])
    },
    member(recordId) {
      const r = conn.prepare(`SELECT ${MEMBER_COLS} FROM identity_members WHERE company_id = ? AND record_id = ?`).get(companyId, recordId) as MemberRow | undefined
      return r ? member(r) : null
    },
    members(identityId) {
      return (conn.prepare(`SELECT ${MEMBER_COLS} FROM identity_members WHERE company_id = ? AND identity_id = ? ${MEMBER_ORDER}`)
        .all(companyId, identityId) as MemberRow[]).map(member)
    },
    withKeys(email, domain) {
      if (email === null && domain === null) return []
      return (conn.prepare(`SELECT ${MEMBER_COLS} FROM identity_members
          WHERE company_id = ? AND ((? IS NOT NULL AND email = ?) OR (? IS NOT NULL AND domain = ?)) ${MEMBER_ORDER}`)
        .all(companyId, email, email, domain, domain) as MemberRow[]).map(member)
    },
    identityKind(identityId) {
      const r = conn.prepare('SELECT kind FROM identities WHERE company_id = ? AND id = ?').get(companyId, identityId) as { kind: string | null } | undefined
      return (r?.kind ?? null) as IdentityKind | null
    },
    createIdentity(identityId, kind, at) {
      conn.prepare('INSERT INTO identities (company_id, id, kind, created_at) VALUES (?, ?, ?, ?)').run(companyId, identityId, kind, at)
    },
    putMember(row) {
      conn.prepare(`INSERT INTO identity_members (company_id, ${MEMBER_COLS_NOW}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (company_id, record_id) DO UPDATE SET identity_id = excluded.identity_id, kind = excluded.kind,
            email = excluded.email, domain = excluded.domain, held = excluded.held, how = excluded.how,
            joined_at = excluded.joined_at, joined_by = excluded.joined_by, marked = excluded.marked`)
        .run(companyId, row.recordId, row.identityId, row.kind, row.email, row.domain, row.held ? 1 : 0, row.how, row.joinedAt, row.joinedBy, row.marked ? 1 : 0)
    },
    moveAll(from, to) {
      conn.prepare('UPDATE identity_members SET identity_id = ? WHERE company_id = ? AND identity_id = ?').run(to, companyId, from)
    },

    proposal(id) {
      const r = conn.prepare(`SELECT ${PROPOSAL_COLS} FROM identity_proposals WHERE company_id = ? AND id = ?`).get(companyId, id) as ProposalRow | undefined
      return r ? proposal(r) : null
    },
    pairProposals(a, b) {
      return (conn.prepare(`SELECT ${PROPOSAL_COLS} FROM identity_proposals
          WHERE company_id = ? AND ((a_record = ? AND b_record = ?) OR (a_record = ? AND b_record = ?)) ORDER BY created_at DESC, id`)
        .all(companyId, a, b, b, a) as ProposalRow[]).map(proposal)
    },
    pendingProposals() {
      return (conn.prepare(`SELECT ${PROPOSAL_COLS} FROM identity_proposals WHERE company_id = ? AND status = 'pending' ORDER BY created_at, id`)
        .all(companyId) as ProposalRow[]).map(proposal)
    },
    insertProposal(row) {
      conn.prepare(`INSERT INTO identity_proposals (company_id, ${PROPOSAL_COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.id, row.a, row.b, row.reason, row.confidence, row.proposedByKind, row.proposedBy, row.status, row.createdAt, row.decidedBy, row.decidedAt, row.membersSeen)
    },
    restageProposal(id, membersSeen) {
      return conn.prepare(`UPDATE identity_proposals SET members_seen = ? WHERE company_id = ? AND id = ? AND status = 'pending'`)
        .run(membersSeen, companyId, id).changes === 1
    },
    decideProposal(id, status, by, at) {
      return conn.prepare(`UPDATE identity_proposals SET status = ?, decided_by = ?, decided_at = ?
          WHERE company_id = ? AND id = ? AND status = 'pending'`).run(status, by, at, companyId, id).changes === 1
    },

    appendHistory(row) {
      conn.prepare(`INSERT INTO identity_history (company_id, identity_id, record_id, action, how, proposal_id, actor_kind, actor_id, at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(companyId, row.identityId, row.recordId, row.action, row.how, row.proposalId, row.actorKind, row.actorId, row.at)
    },
    historyOf(recordIds) {
      if (recordIds.length === 0) return []
      const out: IdentityHistoryRow[] = []
      for (let i = 0; i < recordIds.length; i += 500) {
        const part = recordIds.slice(i, i + 500)
        out.push(...(conn.prepare(`SELECT identity_id, record_id, action, how, proposal_id, actor_kind, actor_id, at, seq FROM identity_history
            WHERE company_id = ? AND record_id IN (${part.map(() => '?').join(', ')}) ORDER BY seq`)
          .all(companyId, ...part) as Array<HistoryRow & { seq: number }>).map(r => ({ ...history(r), seq: r.seq })))
      }
      return (out as Array<IdentityHistoryRow & { seq: number }>).sort((x, y) => x.seq - y.seq).map(({ seq: _seq, ...r }) => { void _seq; return r })
    },
  }
}
