/**
 * Who may act in a company: membership and role, decided in one place with
 * shared/core's role rules. Routes pick the check an endpoint has always made
 * and pass the endpoint's own error text (part of the API).
 *
 * - `member`: not a member → 404 `Company not found or access denied` (a
 *   non-member learns nothing about the company).
 * - `fullAccessMember`: not a member OR not owner/admin → 403 with the
 *   endpoint's text (endpoints that never distinguished the two).
 * - `requireFullAccess` / `requireOwner`: a member already known, wrong role → 403.
 */
import { FULL_ACCESS_ROLES } from '../../shared/core/permissions'
import type { Role } from '../../shared/core/roles'
import type { MembershipRepository } from '../ports/memberships'
import { ok, refuse, type Outcome } from './outcome'

/** A signed-in user acting in a company they belong to. */
export interface Member {
  companyId: string
  userId: string
  role: Role
  /** Set for an AI's run kept near its record: of what the member reads, only these (record-access.ts `recordReader`). Absent: all of it. */
  recordsWithin?: ReadonlySet<string>
}

export const NOT_MEMBER_ERROR = 'Company not found or access denied'

/** Owners and admins read, write and manage everything. */
export function hasFullAccess(role: string): boolean {
  return FULL_ACCESS_ROLES.has(role)
}

export function isOwner(role: string): boolean {
  return role === 'owner'
}

/**
 * Whether `now` is a lower role than `before` (owner > admin > any other): a role taken down while a request was
 * answered (routes/guards.ts, the answer gate). A raised or equal role is not lowered.
 */
export function roleLowered(before: string, now: string): boolean {
  const rank = (role: string) => (isOwner(role) ? 2 : hasFullAccess(role) ? 1 : 0)
  return rank(now) < rank(before)
}

export function requireFullAccess(member: Member, error: string): Outcome<Member> {
  return hasFullAccess(member.role) ? ok(member) : refuse('forbidden', error)
}

export function requireOwner(member: Member, error: string): Outcome<Member> {
  return isOwner(member.role) ? ok(member) : refuse('forbidden', error)
}

export interface AccessPolicy {
  /** The membership, or null; `recordsWithin`: kept to these records (`Member.recordsWithin`). */
  memberOf(companyId: string, userId: string, recordsWithin?: ReadonlySet<string>): Member | null
  member(companyId: string, userId: string): Outcome<Member>
  fullAccessMember(companyId: string, userId: string, error: string): Outcome<Member>
  /**
   * Whether the user is an owner or admin of at least one company on this server (the
   * administrator guide, server.md "The administrator guide"). Read from the memberships each
   * time: a role taken away or a membership removed counts at once.
   */
  hasFullAccessSomewhere(userId: string): boolean
}

/**
 * Someone acting in a company as their membership says now — the one way a Member is made (with `createAccessPolicy`).
 * Also for someone who is not the caller: a job's responsible person it runs for (「仕事の代理」), a reader asked about.
 * `roleOf` reads the membership (memberships.roleOf, or a service's own `roleOf` dep, which is that); null: not a member.
 * A Member put together by hand elsewhere is counted (shared/guardrails/unguarded-calls.mjs `member-by-hand`, #1218).
 */
export function memberNow(roleOf: (companyId: string, userId: string) => Role | null, companyId: string, userId: string): Member | null {
  const role = roleOf(companyId, userId)
  return role === null ? null : { companyId, userId, role }
}

export function createAccessPolicy(memberships: MembershipRepository): AccessPolicy {
  const memberOf = (companyId: string, userId: string, recordsWithin?: ReadonlySet<string>): Member | null => {
    const member = memberNow((c, u) => memberships.roleOf(c, u), companyId, userId)
    return member && recordsWithin ? { ...member, recordsWithin } : member
  }
  return {
    memberOf,
    member(companyId, userId) {
      const m = memberOf(companyId, userId)
      return m ? ok(m) : refuse('not-found', NOT_MEMBER_ERROR)
    },
    fullAccessMember(companyId, userId, error) {
      const m = memberOf(companyId, userId)
      return m && hasFullAccess(m.role) ? ok(m) : refuse('forbidden', error)
    },
    hasFullAccessSomewhere(userId) {
      return memberships.companyIdsOf(userId).some(companyId => {
        const role = memberships.roleOf(companyId, userId)
        return role !== null && hasFullAccess(role)
      })
    },
  }
}
