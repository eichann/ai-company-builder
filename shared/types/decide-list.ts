/**
 * Wire shapes of 「決めること」, the new inbox's list (design 「新しい受け箱 A と B の設計（案）第2版」 2026-12-02 §A-3;
 * `.claude/rules/decide-list.md`). Session only, the member's own.
 *
 *   GET /api/companies/:id/me/decide → DecideListAnswer (writes nothing)
 *
 * The rules are `shared/core/decide-list.ts`. Additive from here on: released apps will read these. `kind`, `back`
 * and `detail` are closed lists that only grow; an app shows nothing for a value it does not know.
 * (「見た。あとでやる」 — `POST …/me/decide-seen` / `decide-seen-undo` with `{ subjectId, returnKey }` — comes in a
 * later slice; `returnKey` is already in the answer for it.)
 */
import type { ComeBack, DecideCoverage, DecideDetail, DecideKind } from '../core/decide-list'

export type { ComeBack, DecideCoverage, DecideDetail, DecideKind }

export interface DecideListAnswer {
  /** The list is read for this member now (the company keeps records). False → everything else is empty. */
  available: boolean
  /** In order, at most `DECIDE_MAX` (200). Only records the member reads. */
  items: DecideItemView[]
  /** How many the member has in all (only records they read). */
  total: number
  /** `items_cap` only when `total` is more than `DECIDE_MAX`. */
  coverage: DecideCoverage[]
  /** The server's time of the read (ISO instant). */
  checkedAt: string
}

export interface DecideItemView {
  /**
   * `record:<id>`, one per record (Codex review 2 #9: no aggregation into one contact row in phase 1, so `total`
   * counts records and two reply requests of one contact are two rows).
   */
  key: string
  kind: DecideKind
  /** ⑦ only. */
  back?: ComeBack
  detail?: DecideDetail
  recordId: string
  recordType: string
  /** The record's title (a record the member reads). */
  title: string
  /** When it came to the member (ISO instant). */
  at: string
  due: string | null
  /** ⑦ only: what 「見た」 will name (`v:<version>` or `run:<run id>:<generation>`). */
  returnKey?: string
  /**
   * ① only: the contact (来た連絡) the reply request came from — set only when it is not removed, the link is allowed
   * (`linkAllowed`) and the member reads it; the app opens the contact's card with it. Absent otherwise: the
   * contact's id never appears for a contact the member does not read.
   */
  contactId?: string
  /** The absent member whose turn it is, when the member stands in for them as their delegate. */
  actingFor?: string
}
