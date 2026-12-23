/**
 * 「OK を省く」 (services/ok-waivers.ts): the waivers given (never rewritten; ended once), each write that went through
 * one, and who said 「今のままにする」. Bound to one company (the company handle).
 */
export interface OkWaiverRow {
  id: string
  type: string
  rule: string
  /** The rule and its fields as they were (`waiverRuleSource`, hashed): a different one lapses the waiver. */
  ruleHash: string
  /** The chosen range (JSON of `OkRange`). */
  bounds: string
  perDay: number
  /** What the card showed (JSON). */
  shown: string
  grantedBy: string
  grantedAt: string
  grantedHow: 'card' | 'list' | 'setup'
  replaces: string | null
  endedAt: string | null
  endedBy: string | null
  endReason: string | null
}

/** Why a waiver ended: a person, the rule changed, the plugin left, undone twice, all stopped by an admin. */
export const OK_WAIVER_END_REASONS = ['person', 'rule_changed', 'plugin_removed', 'undone_twice', 'all_stopped'] as const
export type OkWaiverEndReason = typeof OK_WAIVER_END_REASONS[number]

export interface OkWaiverUseRow {
  waiverId: string
  type: string
  rule: string
  grantedBy: string
  recordId: string
  recordVersion: number
  day: string
  at: string
  undoneAt: string | null
  undoneBy: string | null
}

export interface OkWaiverRepository {
  /** The waivers in force for a type's rule (one per giver at most). */
  live(type: string, rule: string): OkWaiverRow[]
  byId(id: string): OkWaiverRow | null
  /** Add one; false when the giver already has one in force for the rule (end it first, in the same transaction). */
  insert(row: Omit<OkWaiverRow, 'endedAt' | 'endedBy' | 'endReason'>): boolean
  /** End it (once); false when it was not in force. */
  end(id: string, by: string | null, reason: OkWaiverEndReason, at: string): boolean
  /** How many writes went through the giver's waivers of the rule on that company day (any of them, ended or not). */
  usedOn(type: string, rule: string, grantedBy: string, day: string): number
  /** One write that went through a waiver (in the write's transaction). */
  recordUse(row: Omit<OkWaiverUseRow, 'undoneAt' | 'undoneBy'>): void
  /** When and at what count this person said 「今のままにする」 for the rule, or null. */
  declined(type: string, rule: string, userId: string): { at: string; count: number } | null
  decline(type: string, rule: string, userId: string, at: string, count: number): void
  /** Every waiver in force in the company (the clock's look for lapsed ones; the admin's list). */
  liveAll(): OkWaiverRow[]
  /** The waivers that ended at or after `since`. */
  endedSince(since: string): OkWaiverRow[]
  /** The waivers a person gave, in force or ended since `since` (their list). */
  givenBy(userId: string, since: string): OkWaiverRow[]
  /** The writes that went through a waiver at this record version (one per rule), undone or not. */
  usesOf(recordId: string, version: number): OkWaiverUseRow[]
  /** The writes that went through a waiver since `since`, newest first, at most `limit` (the newest kept). */
  usesOfWaiver(waiverId: string, since: string, limit: number): OkWaiverUseRow[]
  /** The writes of a company day (the digest), at most `limit`. */
  usesOnDay(day: string, limit: number): OkWaiverUseRow[]
  /** Mark the uses of this record version undone (once); those marked now. */
  markUndone(recordId: string, version: number, by: string, at: string): OkWaiverUseRow[]
  /** How many of the waiver's uses were undone at or after `since`. */
  undoneSince(waiverId: string, since: string): number
}
