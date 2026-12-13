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
import type { MembershipRepository } from '../ports/memberships'
import { ok, refuse, type Outcome } from './outcome'

/** A signed-in user acting in a company they belong to. */
export interface Member {
  companyId: string
  userId: string
  role: string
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
  /** The membership, or null. */
  memberOf(companyId: string, userId: string): Member | null
  member(companyId: string, userId: string): Outcome<Member>
  fullAccessMember(companyId: string, userId: string, error: string): Outcome<Member>
  /**
   * Whether the user is an owner or admin of at least one company on this server (the
   * administrator guide, server.md "The administrator guide"). Read from the memberships each
   * time: a role taken away or a membership removed counts at once.
   */
  hasFullAccessSomewhere(userId: string): boolean
}

export function createAccessPolicy(memberships: MembershipRepository): AccessPolicy {
  function memberOf(companyId: string, userId: string): Member | null {
    const role = memberships.roleOf(companyId, userId)
    return role === null ? null : { companyId, userId, role }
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
