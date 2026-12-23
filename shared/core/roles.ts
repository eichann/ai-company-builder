// これを外すと起きる事故：打ち間違えた役割や、確かめていない役割のまま、だれかとして動いてしまう（#1218）
/**
 * A member's role in a company (役割): owner, admin or member — a closed set, made from stored or sent text only here.
 *
 * Before, a role was any string: a misspelled role passed every check (`hasFullAccess('Admin')` was false, so it only
 * ever narrowed, but `role === 'owener'` compiled), and a background job could hand-build a member with whatever role it
 * liked. Now:
 * - `Role` is the three words; a comparison with any other word does not compile, and a switch over a role names every
 *   case (the lint rule `exhaustive-switch-on-guarded-type`).
 * - Text from the database or a request becomes a role only through `parseRole`; elsewhere `x as Role` is a lint error
 *   (shared/guardrails/gates/roles.mjs).
 * - The database refuses any other word in `memberships.role` and `invitations.role` (triggers, db/schema/company.ts).
 *
 * Business roles of a plugin (`role:sales_manager`, plugin-roles) are another thing and are not these.
 */

export const ROLES = ['owner', 'admin', 'member'] as const
export type Role = typeof ROLES[number]

/** A role from text (a database row, a request), or null for any other word. */
export function parseRole(v: unknown): Role | null {
  return typeof v === 'string' && (ROLES as readonly string[]).includes(v) ? (v as Role) : null
}
