/**
 * Matching people and companies (名寄せ, `.claude/rules/identity.md`, stage 3
 * B1): the core's cross-service layer. An identity (背番号) gathers the 相手
 * records (types implementing `counterpart`) that are one company or person.
 *
 * - Automatic (shared/core/identity.ts `autoMatch`): the same address → the
 *   same 相手; the same company domain → the same company, never a free-mail
 *   domain. New 相手 are caught up on every call (`catchUp`). Only between
 *   records whose types both carry the mark 「自動でまとめる」 (`autoMatchAllowed`,
 *   design 2026-12-13 §9-5); a record of an unmarked type gets a group of its own
 *   and is a candidate for a proposal.
 * - Anything else: the AI (or a person) proposes, a person approves; approving
 *   merges the two identities.
 * - Split: a person takes a record out into an identity of its own; it is
 *   held, so automatic matching never puts it back.
 * - History is append-only.
 *
 * No leaks (records.md "No leaks"): a record the caller cannot read is a
 * record that does not exist here too — left out of members, proposals and
 * history, and naming one gets exactly the answer of a missing record.
 * Answers carry record ids, types and titles of readable records only, never
 * a folder.
 */
import {
  autoMatch, companyDomainOfAddress, identityKeysOf, readableGroup, readIdentityProposal,
  type IdentityHistoryView, type IdentityHow, type IdentityKeys, type IdentityMemberView, type IdentityProposalView, type IdentityView,
} from '../../shared/core/identity'
import { normalizeEmail } from '../../shared/core/mail'
import { RECORD_ID_RE } from '../../shared/core/records'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { IdentityMemberRow, IdentityProposalRow } from '../ports/identities'
import type { RecordRow } from '../ports/records'
import type { Transactions } from '../ports/transactions'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { recordReader, type ConcernedReading, type RecordReader } from './record-access'
import { currentTypes } from './record-index'
import { RECORD_NOT_FOUND, RECORDS_DISABLED } from './records'
import { autoMatchesIdentity, implementsInterface } from '../../shared/core/record-types'

export const IDENTITY_PROPOSAL_NOT_FOUND = { error: '提案が見つかりません', code: 'IDENTITY_PROPOSAL_NOT_FOUND' }
/**
 * Approving would move records the caller may not read (identity.md "Approving"): handed to someone
 * who reads both groups whole. The same words whatever is hidden, on which side and how much.
 */
export const IDENTITY_NEEDS_WIDER_APPROVER = {
  error: 'この提案は、あなたでは承認できません。まとめる二つの相手を、どちらも全部見られる人に承認を頼んでください',
  code: 'IDENTITY_NEEDS_WIDER_APPROVER',
}
/** The groups changed since the proposal: reviewed again (the proposal now holds them as they are). */
export const IDENTITY_PROPOSAL_STALE = {
  error: '提案のあとで、まとめる相手の中身が変わりました。いまの中身を確かめてから、もう一度承認してください',
  code: 'IDENTITY_PROPOSAL_STALE',
}

/** How many 相手 one catch-up looks at (a company's whole list of customers, in practice). */
const CATCH_UP_LIMIT = 20_000

export interface IdentityDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  /** The one rule of who reads a record (records.md "Records read by the people they concern"): a sent mail's 「やりとり」 too. */
  concerned: ConcernedReading
}

export type IdentityActor = { kind: 'human' } | { kind: 'ai' }

/** The 相手 types, and those of them that carry the mark 「自動でまとめる」 now (design 2026-12-13 §9-5). */
interface ActorTypes {
  counterparts: Set<string>
  marked: Set<string>
}

interface Ctx extends ActorTypes {
  handle: CompanyData
  reader: RecordReader
}

export function createIdentityService(deps: IdentityDeps) {
  function fieldsOf(handle: CompanyData, id: string): Record<string, unknown> {
    const s = handle.records.states([id])[0]
    try { return s ? JSON.parse(s.fields) as Record<string, unknown> : {} } catch { return {} }
  }

  function actorTypes(handle: CompanyData): ActorTypes {
    const counterparts = new Set<string>()
    const marked = new Set<string>()
    for (const [name, t] of currentTypes(handle.records)) {
      if (!implementsInterface(t.definition, 'actor')) continue
      counterparts.add(name)
      if (autoMatchesIdentity(t.definition)) marked.add(name)
    }
    return { counterparts, marked }
  }

  /**
   * Whether a member's type carries the mark now (one side of `autoMatchAllowed`), kept for one catch-up (`cache`) so a
   * batch sharing a key reads each record once.
   */
  function markedNow(handle: CompanyData, types: ActorTypes, recordId: string, cache: Map<string, boolean>): boolean {
    let v = cache.get(recordId)
    if (v === undefined) {
      // `find` keeps removed rows (`byIds` would drop them, as `readsWhole` notes): a removed member is still judged by its type.
      const r = handle.records.find(recordId)
      v = r !== null && types.marked.has(r.type)
      cache.set(recordId, v)
    }
    return v
  }

  /**
   * Join `recordId` (keys `keys`) to the identity automatic matching finds, or a new one of its own. A record whose type
   * carries no mark starts its own group (a candidate for a person's proposal) and looks nothing up; no record joins an
   * unmarked one — both sides are asked (`autoMatchAllowed`, through `autoMatch`). The member keeps whether it was
   * matched (`marked`): one that joined unmarked is matched again once its type carries the mark (`rematch`).
   * `current` is its group when it is a member already (it stays there when nothing matches).
   */
  function join(handle: CompanyData, recordId: string, keys: IdentityKeys, types: ActorTypes, at: string, cache: Map<string, boolean>, current: string | null = null): void {
    const marked = markedNow(handle, types, recordId, cache)
    const rows = marked ? handle.identities.withKeys(keys.email, keys.domain).filter(r => r.recordId !== recordId) : []
    // A target: automatic matching took it (one waiting to be re-matched is not one yet) and its type carries the mark now.
    const found = autoMatch({ ...keys, marked }, rows.map(r => ({ ...r, marked: r.marked && markedNow(handle, types, r.recordId, cache) })))
    if (current !== null) {
      // Matched again after the mark came (catchUp): it moves (or stays) without a history entry and keeps how and when it
      // joined — what a reader is told never changes with a record they cannot read (Codex review 2026-12-14).
      const m = handle.identities.member(recordId)!
      handle.identities.putMember({ ...m, identityId: found?.identityId ?? current, marked })
      return
    }
    const identityId = found?.identityId ?? deps.ids.newId()
    if (!found) handle.identities.createIdentity(identityId, keys.kind, at)
    const how = found?.how ?? 'new'
    handle.identities.putMember({ recordId, identityId, ...keys, held: false, how, joinedAt: at, joinedBy: null, marked })
    handle.identities.appendHistory({ identityId, recordId, action: 'joined', how, proposalId: null, actorKind: 'auto', actorId: null, at })
  }

  /**
   * Every live 相手 not yet in an identity joins one (oldest record id first,
   * so the result does not depend on the order they changed in). A record's
   * keys are those it had when it joined (identity.md "Not yet").
   *
   * Then the mark put on matches history (owner decision 2026-12-14): a member that joined while its type carried no
   * mark, alone in its group and not split off, is matched now that its type does (its keys as it joined), quietly (no
   * history entry; its how and joinedAt stay). One a person put with others stays with them (it is only marked as
   * matched). Taking the mark off splits nothing.
   */
  function catchUp(handle: CompanyData, types: ActorTypes): void {
    if (types.counterparts.size === 0) return
    const fresh = handle.identities.unjoined([...types.counterparts], CATCH_UP_LIMIT)
    const waiting = types.marked.size > 0 ? handle.identities.unmatched([...types.marked], CATCH_UP_LIMIT) : []
    if (fresh.length === 0 && waiting.length === 0) return
    const at = deps.clock.now()
    const cache = new Map<string, boolean>()
    deps.transactions.run(() => {
      for (const id of fresh) {
        if (handle.identities.member(id)) continue
        join(handle, id, identityKeysOf(fieldsOf(handle, id)), types, at, cache)
      }
      for (const id of waiting) {
        const m = handle.identities.member(id)
        if (!m || m.marked) continue
        if (handle.identities.members(m.identityId).length > 1) handle.identities.putMember({ ...m, marked: true })
        else join(handle, id, { kind: m.kind, email: m.email, domain: m.domain }, types, at, cache, m.identityId)
      }
    })
  }

  function context(member: Member): Outcome<Ctx> {
    const handle = deps.companyData.forCompany(member.companyId)
    if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
    const types = actorTypes(handle)
    catchUp(handle, types)
    return ok({ handle, reader: recordReader(member, handle.scopes.listWithRules(), deps.concerned), ...types })
  }

  const notFound = () => refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })

  /** Live, readable rows of these records, by id. */
  function readable(ctx: Ctx, ids: string[]): Map<string, RecordRow> {
    const unique = [...new Set(ids)]
    return new Map(ctx.handle.records.byIds(unique).filter(r => r.removedAt === null && ctx.reader.record(r)).map(r => [r.id, r]))
  }

  /** A readable 相手 that is in an identity, or null (the same for missing, unreadable, another company's, not a 相手). */
  function readableMember(ctx: Ctx, recordId: unknown): { row: RecordRow; member: IdentityMemberRow } | null {
    if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return null
    const row = readable(ctx, [recordId]).get(recordId)
    if (!row || !ctx.counterparts.has(row.type)) return null
    const member = ctx.handle.identities.member(recordId)
    return member ? { row, member } : null
  }

  /**
   * The two groups a proposal would put together, as they are now — every member, readable or not
   * (server only, never answered). Kept on the proposal; an approval compares it.
   */
  function membersSeen(handle: CompanyData, a: string, b: string): string {
    const group = (identityId: string) => [identityId, ...handle.identities.members(identityId).map(m => m.recordId).sort()]
    return JSON.stringify([group(a), group(b)])
  }

  /** Can the caller read every record of these identities (hidden ones included)? */
  function readsWhole(ctx: Ctx, identityIds: string[]): boolean {
    const ids = [...new Set(identityIds.flatMap(i => ctx.handle.identities.members(i).map(m => m.recordId)))]
    // Removed records still move with their group, so they count too — judged by their place as
    // when live (`find` keeps removed rows; `byIds` would drop them: Codex review 2026-12-12).
    // A membership whose record row is gone names nothing anyone could read; it does not block.
    return ids.every(id => { const r = ctx.handle.records.find(id); return r === null || ctx.reader.record(r) })
  }

  function proposalView(p: IdentityProposalRow): IdentityProposalView {
    return {
      id: p.id, a: p.a, b: p.b, reason: p.reason, confidence: p.confidence,
      proposedBy: { kind: p.proposedByKind, userId: p.proposedBy },
      status: p.status, createdAt: p.createdAt, decidedBy: p.decidedBy, decidedAt: p.decidedAt,
    }
  }

  /** Pending proposals both of whose records the caller can read. */
  function visibleProposals(ctx: Ctx, about?: Set<string>): IdentityProposalView[] {
    const pending = ctx.handle.identities.pendingProposals().filter(p => !about || about.has(p.a) || about.has(p.b))
    const rows = readable(ctx, pending.flatMap(p => [p.a, p.b]))
    return pending.filter(p => rows.has(p.a) && rows.has(p.b)).map(proposalView)
  }

  /**
   * The members of `start`'s identity the caller is told are one 相手 with it (`readableGroup`, identity.md "What a reader
   * is told"): live, readable, and tied to it through readable members only. `start` must be a member the caller reads.
   */
  function groupOf(ctx: Ctx, start: IdentityMemberRow, leaveOut: ReadonlySet<string> = new Set()): { members: IdentityMemberRow[]; rows: Map<string, RecordRow> } {
    const all = ctx.handle.identities.members(start.identityId)
    const rows = readable(ctx, all.map(m => m.recordId))
    // `leaveOut` (an old connection's records, for 探す): not a step either, so nothing is tied through them.
    const readableMembers = all.filter(m => rows.has(m.recordId) && !leaveOut.has(m.recordId))
    const pairs = ctx.handle.identities.approvedPairs(readableMembers.map(m => m.recordId))
    // Tied by keys as automatic matching tied them: members it matched (`marked`), whatever their type says now — taking
    // the mark off never splits a group, for any reader.
    const reached = readableGroup(readableMembers, pairs, start.recordId)
    return { members: readableMembers.filter(m => reached.has(m.recordId)), rows }
  }

  /**
   * How a member joined, as the caller may be told (identity.md "What a reader is told"): an automatic match by address
   * or domain only when a member of the caller's view of the group that joined **before it** (in the order of the
   * history, never `joinedAt`, which an approval rewrites) carrying the mark has that address or domain — else the match
   * was with someone they cannot read, and it reads as the start of the group (`new`).
   */
  function shownHow(visible: IdentityMemberRow[], order: Map<string, number>, m: IdentityMemberRow, how: IdentityHow): IdentityHow {
    if (how !== 'email' && how !== 'domain') return how
    const key = how === 'email' ? m.email : m.domain
    const at = order.get(m.recordId) ?? -1
    const shared = key !== null && visible.some(o => o.recordId !== m.recordId && o.marked && (how === 'email' ? o.email : o.domain) === key
      && (order.get(o.recordId) ?? Infinity) < at)
    return shared ? how : 'new'
  }

  function view(ctx: Ctx, start: IdentityMemberRow): IdentityView {
    const { members: visible, rows } = groupOf(ctx, start)
    const visibleIds = new Set(visible.map(m => m.recordId))
    const byRecord = new Map(visible.map(m => [m.recordId, m]))
    const entries = ctx.handle.identities.historyOf([...visibleIds])
    // When each joined last by itself (a re-match after the mark came counts), in the history's own order (append-only):
    // what `shownHow` compares.
    const order = new Map<string, number>()
    entries.forEach((h, i) => { if (h.action === 'joined') order.set(h.recordId, i) })
    // A proposal one of whose records the caller cannot read is a proposal that does not exist: its
    // entries (proposed, rejected, approved) are left out too.
    const proposalIds = [...new Set(entries.flatMap(h => (h.proposalId ? [h.proposalId] : [])))]
    const proposals = proposalIds.map(id => ctx.handle.identities.proposal(id)).filter((p): p is IdentityProposalRow => p !== null)
    const sides = readable(ctx, proposals.flatMap(p => [p.a, p.b]))
    const seenProposals = new Set(proposals.filter(p => sides.has(p.a) && sides.has(p.b)).map(p => p.id))
    // …and an approval only when both its records are in the caller's group: one that moved a group the caller sees
    // apart from it is not theirs to see (Codex review 2026-12-14).
    const inGroup = new Set(proposals.filter(p => visibleIds.has(p.a) && visibleIds.has(p.b)).map(p => p.id))
    const shownEntries = entries.filter(h => h.proposalId === null
      || (seenProposals.has(h.proposalId) && (h.action !== 'approved' || inGroup.has(h.proposalId))))
    // How and when a member joined come from the entries the caller is shown (identity.md "What a reader is told"): an
    // approval of a proposal they cannot see never shows as `approved` nor dates the member by it — the last join they
    // can see does (none: the start of the group, as first stored).
    const lastJoin = new Map<string, { how: IdentityHow; at: string }>()
    for (const h of shownEntries) if (h.how !== null) lastJoin.set(h.recordId, { how: h.how, at: h.at })
    // In the order of the history (never the stored joinedAt, which an approval the caller cannot see rewrites).
    const inOrder = [...visible].sort((x, y) => (order.get(x.recordId) ?? 0) - (order.get(y.recordId) ?? 0) || (x.recordId < y.recordId ? -1 : 1))
    const members: IdentityMemberView[] = inOrder.map(m => {
      const r = rows.get(m.recordId)!
      const seen = lastJoin.get(m.recordId)
      const how: IdentityHow = seen ? seen.how : (m.how === 'approved' ? 'new' : m.how)
      const joinedAt = seen ? seen.at : (shownEntries.find(h => h.recordId === m.recordId)?.at ?? m.joinedAt)
      return { recordId: m.recordId, type: r.type, title: r.title, how: shownHow(visible, order, m, how), held: m.held, joinedAt }
    })
    const history: IdentityHistoryView[] = shownEntries.map(h => {
      const m = byRecord.get(h.recordId)
      return {
        at: h.at, action: h.action, recordId: h.recordId, how: h.how !== null && m ? shownHow(visible, order, m, h.how) : h.how, proposalId: h.proposalId,
        actor: { kind: h.actorKind, userId: h.actorId },
      }
    })
    return { identityId: [...visibleIds].sort()[0], kind: ctx.handle.identities.identityKind(start.identityId), members, proposals: visibleProposals(ctx, visibleIds), history }
  }

  return {
    /**
     * The 相手 records the caller is told are one with any of `recordIds` (探す's 相手 summary, similar records): each
     * one's group as the caller sees it (`groupOf`: live, readable, tied through readable members only), itself included.
     * A record that is not a readable 相手 adds nothing. New 相手 are caught up first. Nothing when records are off.
     */
    sameActor(member: Member, recordIds: string[], leaveOut: ReadonlySet<string> = new Set()): string[] {
      const c = context(member)
      if (!c.ok) return []
      const out = new Set<string>()
      for (const id of recordIds) {
        const found = readableMember(c.value, id)
        if (!found || leaveOut.has(id)) continue
        const { members, rows } = groupOf(c.value, found.member, leaveOut)
        for (const m of members) if (c.value.counterparts.has(rows.get(m.recordId)!.type)) out.add(m.recordId)
      }
      return [...out]
    },

    /** GET …/identities/records/:recordId — the 相手's identity, as far as the caller can read. */
    ofRecord(member: Member, recordId: string): Outcome<IdentityView> {
      const c = context(member)
      if (!c.ok) return c
      const found = readableMember(c.value, recordId)
      if (!found) return notFound()
      return ok(view(c.value, found.member))
    },

    /** GET …/identities/proposals — pending proposals the caller can read both sides of. */
    proposals(member: Member): Outcome<{ proposals: IdentityProposalView[] }> {
      const c = context(member)
      if (!c.ok) return c
      return ok({ proposals: visibleProposals(c.value) })
    },

    /**
     * Propose that two 相手 are the same (the AI through its record token, or a
     * person). Both must be readable 相手 of the same kind, not already one
     * identity, not rejected before. The same pending pair again returns it.
     */
    propose(member: Member, actor: IdentityActor, body: unknown): Outcome<{ proposal: IdentityProposalView; created: boolean }> {
      const input = readIdentityProposal(body)
      if (typeof input === 'string') return refuse('bad-request', input, { code: 'INVALID_PROPOSAL' })
      const c = context(member)
      if (!c.ok) return c
      const ctx = c.value
      const a = readableMember(ctx, input.a)
      const b = readableMember(ctx, input.b)
      if (!a || !b) return notFound()
      if (a.member.kind !== b.member.kind) {
        return refuse('bad-request', '会社と人は同じとみなせません', { code: 'IDENTITY_KIND_MISMATCH' })
      }
      // Already the same only as the caller sees it (`groupOf`): two records tied only through one they cannot read are
      // two 相手 for them, and may be proposed (Codex review 2026-12-14).
      if (groupOf(ctx, a.member).members.some(x => x.recordId === b.member.recordId)) return refuse('conflict', 'すでに同じ相手としてまとまっています', { code: 'IDENTITY_ALREADY_SAME' })
      const before = ctx.handle.identities.pairProposals(input.a, input.b)
      const pending = before.find(p => p.status === 'pending')
      if (pending) return ok({ proposal: proposalView(pending), created: false })
      if (before.some(p => p.status === 'rejected')) {
        return refuse('conflict', 'この組み合わせは前に「違う」と判断されています', { code: 'IDENTITY_REJECTED_BEFORE' })
      }
      const at = deps.clock.now()
      const row: IdentityProposalRow = {
        id: deps.ids.newId(), a: input.a, b: input.b, reason: input.reason, confidence: input.confidence,
        proposedByKind: actor.kind, proposedBy: member.userId, status: 'pending', createdAt: at, decidedBy: null, decidedAt: null,
        membersSeen: membersSeen(ctx.handle, a.member.identityId, b.member.identityId),
      }
      deps.transactions.run(() => {
        ctx.handle.identities.insertProposal(row)
        for (const m of [a.member, b.member]) {
          ctx.handle.identities.appendHistory({ identityId: m.identityId, recordId: m.recordId, action: 'proposed', how: null, proposalId: row.id, actorKind: actor.kind, actorId: member.userId, at })
        }
      })
      return ok({ proposal: proposalView(row), created: true })
    },

    /**
     * POST …/identities/proposals/:id/approve|reject — a person decides. A
     * proposal one of whose records the caller cannot read is a proposal that
     * does not exist. Approving merges b's identity into a's, and only someone
     * who reads both groups whole may approve; groups changed since the
     * proposal send it back to review (identity.md "Approving").
     */
    decide(member: Member, proposalId: string, decision: 'approve' | 'reject'): Outcome<{ proposal: IdentityProposalView; identity: IdentityView | null }> {
      const c = context(member)
      if (!c.ok) return c
      const ctx = c.value
      const missing = () => refuse('not-found', IDENTITY_PROPOSAL_NOT_FOUND.error, { code: IDENTITY_PROPOSAL_NOT_FOUND.code })
      const p = typeof proposalId === 'string' && proposalId.length <= 64 ? ctx.handle.identities.proposal(proposalId) : null
      if (!p) return missing()
      const a = readableMember(ctx, p.a)
      const b = readableMember(ctx, p.b)
      if (!a || !b) return missing()
      if (p.status !== 'pending') return refuse('conflict', 'この提案はもう判断されています', { code: 'IDENTITY_PROPOSAL_DECIDED' })
      if (decision === 'approve') {
        // Approving moves b's whole group into a's: only someone who reads both groups whole may
        // (owner decision 2026-12-12). Else hand it on — never which records, how many, or where.
        if (!readsWhole(ctx, [a.member.identityId, b.member.identityId])) {
          return refuse('forbidden', IDENTITY_NEEDS_WIDER_APPROVER.error, { code: IDENTITY_NEEDS_WIDER_APPROVER.code })
        }
        // What the groups were when proposed is what was proposed: changed since → reviewed again.
        const now = membersSeen(ctx.handle, a.member.identityId, b.member.identityId)
        if (p.membersSeen !== now) {
          if (!ctx.handle.identities.restageProposal(p.id, now)) return refuse('conflict', 'この提案はもう判断されています', { code: 'IDENTITY_PROPOSAL_DECIDED' })
          return refuse('conflict', IDENTITY_PROPOSAL_STALE.error, { code: IDENTITY_PROPOSAL_STALE.code })
        }
      }
      const at = deps.clock.now()
      const done = deps.transactions.run(() => {
        if (!ctx.handle.identities.decideProposal(p.id, decision === 'approve' ? 'approved' : 'rejected', member.userId, at)) return false
        if (decision === 'reject') {
          for (const m of [a.member, b.member]) {
            ctx.handle.identities.appendHistory({ identityId: m.identityId, recordId: m.recordId, action: 'rejected', how: null, proposalId: p.id, actorKind: 'human', actorId: member.userId, at })
          }
          return true
        }
        const into = a.member.identityId
        const moved = a.member.identityId === b.member.identityId ? [] : ctx.handle.identities.members(b.member.identityId)
        if (moved.length > 0) ctx.handle.identities.moveAll(b.member.identityId, into)
        // The two named records are now a person's decision: not held, `approved`.
        for (const m of [a.member, b.member]) {
          ctx.handle.identities.putMember({ ...m, identityId: into, held: false, how: 'approved', joinedAt: at, joinedBy: member.userId })
        }
        const touched = new Set([a.member.recordId, b.member.recordId, ...moved.map(m => m.recordId)])
        for (const recordId of touched) {
          ctx.handle.identities.appendHistory({ identityId: into, recordId, action: 'approved', how: 'approved', proposalId: p.id, actorKind: 'human', actorId: member.userId, at })
        }
        return true
      })
      if (!done) return refuse('conflict', 'この提案はもう判断されています', { code: 'IDENTITY_PROPOSAL_DECIDED' })
      const decided = ctx.handle.identities.proposal(p.id)!
      return ok({ proposal: proposalView(decided), identity: decision === 'approve' ? view(ctx, ctx.handle.identities.member(a.member.recordId)!) : null })
    },

    /**
     * POST …/identities/records/:recordId/split — take the record out into an
     * identity of its own (undoing a wrong match). Always a new identity, even
     * when it seemed alone (the caller may not see every member). Held: automatic
     * matching never puts it back; only an approved proposal does.
     */
    split(member: Member, recordId: string): Outcome<IdentityView> {
      const c = context(member)
      if (!c.ok) return c
      const ctx = c.value
      const found = readableMember(ctx, recordId)
      if (!found) return notFound()
      const at = deps.clock.now()
      const identityId = deps.ids.newId()
      deps.transactions.run(() => {
        ctx.handle.identities.createIdentity(identityId, found.member.kind, at)
        ctx.handle.identities.putMember({ ...found.member, identityId, held: true, how: 'split', joinedAt: at, joinedBy: member.userId })
        ctx.handle.identities.appendHistory({ identityId, recordId: found.row.id, action: 'split', how: 'split', proposalId: null, actorKind: 'human', actorId: member.userId, at })
      })
      return ok(view(ctx, ctx.handle.identities.member(found.row.id)!))
    },

    /**
     * Who a mail address is (for the inbox, B2): the 相手 records of the same
     * person (by address) and of the same company (by the address's domain,
     * never a free-mail one), each with its whole identity — readable ones only.
     * A record a person split off is never found by its keys, and a 相手 of
     * unstated kind is neither a person nor a company here.
     */
    resolveAddress(member: Member, address: string): Outcome<AddressAnswer> {
      const c = context(member)
      if (!c.ok) return c
      const ctx = c.value
      const email = normalizeEmail(address)
      if (!email) return ok({ person: [], company: [], candidates: { person: [], company: [] } })
      const domain = companyDomainOfAddress(email)
      const ids = ctx.handle.identities
      // Where it starts: a record with this address (or this company domain) that the caller reads, as a 相手, not held —
      // a record a person split off is not what its address stands for (identity.md "Split"); one they cannot read must
      // not lead them to its group ("What a reader is told").
      const seeds = (rows: IdentityMemberRow[]) => {
        const live = readable(ctx, rows.map(m => m.recordId))
        return rows.filter(m => !m.held && live.has(m.recordId) && ctx.counterparts.has(live.get(m.recordId)!.type))
      }
      // Who it is: the caller's view of each such record's group (`groupOf`), and only a group holding a record automatic
      // matching took (`marked`: its type carried the mark when it joined, or since; design §9-5): an address shared only by unmarked records (a family's) is a candidate, not
      // who it is — also once one of them was put with a marked record by a person, its group is. **One group, else
      // candidates**: two groups nobody put together (approved apart, or tied only through a record the caller cannot
      // read) are both offered as candidates (owner decision 2026-12-14) — never the answer, so nothing is linked or
      // sent to either until a person chooses.
      const groupsOf = (rows: IdentityMemberRow[]): string[][] => {
        const out = new Map<string, string[]>()
        const reached = new Set<string>()
        for (const seed of seeds(rows)) {
          // A seed already in a group found here starts nothing new (one traversal per group: Codex review 2026-12-14).
          if (reached.has(seed.recordId)) continue
          const g = groupOf(ctx, seed)
          for (const x of g.members) reached.add(x.recordId)
          if (!g.members.some(x => x.marked)) continue
          const ids = g.members.filter(x => ctx.counterparts.has(g.rows.get(x.recordId)!.type)).map(x => x.recordId).sort()
          out.set(ids.join(','), ids)
        }
        return [...out.values()]
      }
      const byEmail = ids.withKeys(email, null).filter(m => m.email === email)
      const byDomain = domain ? ids.withKeys(null, domain).filter(m => m.kind === 'company' && m.domain === domain) : []
      // Only the stated kinds: a 相手 of unstated kind (no counterpart_kind) is neither the person nor the
      // company of the address — the inbox would link it as "the one person" (identity.md "Kinds").
      const person = groupsOf(byEmail.filter(m => m.kind === 'person'))
      const company = groupsOf([...byEmail.filter(m => m.kind === 'company'), ...byDomain])
      const one = (groups: string[][]) => (groups.length === 1 ? groups[0] : [])
      const many = (groups: string[][]) => (groups.length > 1 ? groups : [])
      return ok({ person: one(person), company: one(company), candidates: { person: many(person), company: many(company) } })
    },
  }
}

export type IdentityService = ReturnType<typeof createIdentityService>

/**
 * Who a mail address is (`resolveAddress`): `person` / `company` — the one group the address stands for (empty when
 * none or more than one); `candidates` — when it reaches two or more groups, each of them, for a person to choose
 * (owner decision 2026-12-14: offered, never linked or sent to automatically).
 */
export interface AddressAnswer {
  person: string[]
  company: string[]
  candidates: { person: string[][]; company: string[][] }
}
