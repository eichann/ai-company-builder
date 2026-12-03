/**
 * The handover of an outside work (outside-works.md "The handover"; design memo 2026-12-04 「外から届いた仕事を優先順で
 * 引き継ぐ」): a kind's events go to an ordered list of up to `OUTSIDE_WORK_CANDIDATES_MAX` members; a work no one has
 * taken may be taken by the next one after a wait. The list is not watched (no "is the PC on" check): time alone
 * widens it, and a member absent today (「代わりの人」) or no longer allowed is skipped at once. Pure.
 */

/** The longest list: the responsible member and up to two backups. */
export const OUTSIDE_WORK_CANDIDATES_MAX = 3
/** The wait before the next member may take a work too (minutes): the default and the bounds (owner 2026-12-04). */
export const OUTSIDE_WORK_HANDOVER_DEFAULT_MINUTES = 5
export const OUTSIDE_WORK_HANDOVER_MIN_MINUTES = 1
/** At most 10, so the third one may still take a work well before its 30-minute wait for a draft is over. */
export const OUTSIDE_WORK_HANDOVER_MAX_MINUTES = 10

export interface HandoverAsk {
  /** The work's candidates as copied when it was made: the responsible member first, then the backups. */
  candidates: readonly string[]
  /** When the work was made (ms) and its copied wait (minutes). */
  createdAtMs: number
  handoverMinutes: number
  /** Whether a candidate counts now: not absent today, still allowed the kind's read as a person and as their AI. */
  eligible: (userId: string) => boolean
  me: string
  nowMs: number
}

/**
 * Whether `me` may take the work now, and at which rank of the original list (1-based; what is kept as taken_rank):
 * among the eligible candidates in order, the k-th may take it from `(k - 1) × wait` after it was made.
 */
export function mayTakeOutsideWork(a: HandoverAsk): { may: boolean; rank: number | null } {
  const rank = a.candidates.indexOf(a.me) + 1
  if (rank === 0 || !a.eligible(a.me)) return { may: false, rank: null }
  const position = a.candidates.slice(0, rank - 1).filter(c => a.eligible(c)).length
  return { may: a.nowMs - a.createdAtMs >= position * a.handoverMinutes * 60_000, rank }
}

/** A route's backups as stored or sent: distinct member ids, none the responsible member, at most two. Null: not valid. */
export function readBackups(v: unknown, responsible: string): string[] | null {
  if (!Array.isArray(v) || v.length > OUTSIDE_WORK_CANDIDATES_MAX - 1) return null
  if (!v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 100)) return null
  const ids = v as string[]
  return new Set(ids).size === ids.length && !ids.includes(responsible) ? [...ids] : null
}
