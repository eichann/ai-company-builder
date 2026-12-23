import type { Role } from '../../shared/core/roles'

/** A `memberships` row (who belongs to a company, with which role). */
export type MembershipRow = {
  id: string
  user_id: string
  company_id: string
  role: Role
  created_at: string
}

export interface NewMembership {
  id: string
  userId: string
  companyId: string
  role: Role
  createdAt: string
}

export interface MembershipRepository {
  /** The user's role in the company, or null when they are not a member. */
  roleOf(companyId: string, userId: string): Role | null
  /** When the user's current membership began (created_at), or null when they are not a member. */
  joinedAt(companyId: string, userId: string): string | null
  /** Every member of the company, oldest membership first. */
  listByCompany(companyId: string): MembershipRow[]
  /** The companies the user belongs to (「気になる動き」's sign-in alerts go to each). */
  companyIdsOf(userId: string): string[]
  countOwners(companyId: string): number
  insert(membership: NewMembership): void
  updateRole(companyId: string, userId: string, role: Role, updatedAt: string): void
  delete(companyId: string, userId: string): void
}
