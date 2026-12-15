/**
 * 気づき's marks and reviews (orchestrator design 2026-11-28 §3-5), behind the company handle
 * (`insights`): every method is limited to the handle's company and names the member (`userId`), so a
 * call for one member never reaches another's rows. Nothing here holds a title, a name or any text.
 */
import type { InsightKind, InsightMarkState } from '../../shared/core/insights'

export interface InsightMarkRow {
  key: string
  kind: string
  state: InsightMarkState
  surfacedCount: number
  firstSurfacedAt: string | null
  lastSurfacedAt: string | null
  snoozeUntil: string | null
  actedAt: string | null
  actionCode: string | null
  dismissReason: string | null
  updatedAt: string
}

export interface InsightSurfaceRow {
  lastReviewAt: string | null
  /** The company day `reviewsToday` and `desktopToday` count for. */
  day: string | null
  reviewsToday: number
  desktopToday: number
}

/** What the member pressed: 後回し, 要らない, 確認した, or a card's action (counted only). */
export type InsightMarkChange =
  | { state: 'snoozed'; snoozeUntil: string }
  | { state: 'dismissed'; reason: string | null }
  | { state: 'acted'; action: string }
  /** 確認した: put away as `dismissed` with the reason `INSIGHT_CHECKED_REASON`, counted as `checked`. */
  | { state: 'checked' }

export type InsightCountEvent = 'surfaced' | 'acted' | 'snoozed' | 'dismissed' | 'checked'

/** One company day's figure of one kind and event (`insight_daily_counts`): no member in it, only how many count in it. */
export interface InsightDailyCountRow {
  day: string
  kind: string
  event: InsightCountEvent
  count: number
  /** Different members in this figure (the admin's read shows it only from 5 up). */
  members: number
}

export interface InsightRepository {
  /** The member's marks (also their mute rows, `mute:<kind>`). */
  marks(userId: string): InsightMarkRow[]
  /** Forget the member's marks of one insight not changed since `before` (mute rows are kept). */
  prune(userId: string, before: string): void
  surfaces(userId: string): InsightSurfaceRow | null
  /**
   * A review (見直し): only when `last_review_at` is still `seenLastReviewAt` (compare-and-set; null = no
   * row or none yet), set it to `at` with the day's counters, and put `fresh` at the head (each key's
   * count + 1, its first time kept, its state `surfaced`) — in one transaction. False = someone else made
   * this review first; nothing written. A review made also counts `fresh` in the day's figures per kind
   * (`insight_daily_counts.surfaced`, the member counted once per day and kind), in the same transaction.
   */
  review(
    userId: string, seenLastReviewAt: string | null, at: string,
    day: { day: string; reviewsToday: number; desktopToday: number }, fresh: ReadonlyArray<{ key: string; kind: InsightKind }>,
  ): boolean
  /**
   * Upsert one mark (the same press again writes the same values). `acted` is counted only: it keeps its first time
   * and action, and leaves a 後回し or 要らない as it is (only a `surfaced` mark becomes `acted`).
   * In the same transaction the company `day`'s figures count the press once — only as an answer to an insight
   * put at the head (snoozed / dismissed: the mark is `surfaced` or `acted` now — once per time at the head; acted:
   * put at the head and never pressed before) — so a retry, the same press again, toggling 後回し / 要らない or a key never shown counts nothing.
   */
  mark(userId: string, key: string, kind: InsightKind, change: InsightMarkChange, at: string, day: string): InsightMarkRow
  /** The company's figures of the days `from` … `to` (company days, inclusive), by day then kind. No member named. */
  dailyCounts(from: string, to: string): InsightDailyCountRow[]
  /** 「この種類は出さない」 on (a `mute:<kind>` row) or off (the row removed). */
  setMute(userId: string, kind: InsightKind, on: boolean, at: string): void
  /**
   * A member leaving the company: their marks and reviews go. The day figures stay (no member in them); their
   * short-lived `insight_daily_members` rows go by themselves within two days, so a member who leaves and comes
   * back the same day is not counted as a second member.
   */
  forgetMember(userId: string): void
}
