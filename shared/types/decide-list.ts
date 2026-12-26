/**
 * Wire shapes of 「決めること」, the new inbox's list (design 「新しい受け箱 A と B の設計（案）第2版」 2026-12-02 §A-3;
 * `.claude/rules/decide-list.md`). Session only, the member's own.
 *
 *   GET /api/companies/:id/me/decide → DecideListAnswer (writes nothing)
 *   GET /api/companies/:id/me/decide?include=handed → the same, with 頼まれごと: the member's other tasks they did not
 *       make themselves, as `kind: 'asked', detail: 'handed'` (`handed` in the answer says the server knows the question)
 *
 * The rules are `shared/core/decide-list.ts`. Additive from here on: released apps will read these. `kind`, `back`
 * and `detail` are closed lists that only grow; an app shows nothing for a value it does not know.
 * (「見た。あとでやる」 — `POST …/me/decide-seen` / `decide-seen-undo` with `{ subjectId, returnKey }` — comes in a
 * later slice; `returnKey` is already in the answer for it.)
 */
import type { AiDoneWhy, ComeBack, DecideCoverage, DecideDetail, DecideKind } from '../core/decide-list'
import type { MemberQuestions } from './run-questions'

export type { AiDoneWhy, ComeBack, DecideCoverage, DecideDetail, DecideKind }

/**
 * 「AI が済ませたもの」: the member's own incoming messages the AI closed without asking them, the last `AI_DONE_DAYS`
 * days, newest first (`decide-list.md` "What the AI dealt with by itself").
 *
 *   GET /api/companies/:id/me/decide/ai-done → AiDoneAnswer (writes nothing; an older server: 404 NOT_FOUND)
 */
export interface AiDoneAnswer {
  /** False → the company keeps no records, or the inbox is off for it; everything else is empty. */
  available: boolean
  /** Newest first, at most `AI_DONE_MAX` (100). Only messages the member reads. */
  items: AiDoneItemView[]
  /** How many in all (only messages the member reads). */
  total: number
  /** The window, in days. */
  days: number
  /** The server's time of the read (ISO instant). */
  checkedAt: string
}

export interface AiDoneItemView {
  /** `record:<id>`. */
  key: string
  recordId: string
  /** The message's title (its subject, or the AI's name for it). */
  title: string
  why: AiDoneWhy
  /** When the AI (or intake) closed it (ISO instant). */
  at: string
  /** The record's version now (the action below is sent at it). */
  version: number
  /**
   * The type's own person action that puts it back, when one exists: `take_up` 「やることにする」 from やることにしなかった
   * (back to 届いた, judged again; the AI may not set it aside again: inbox.md `PERSON_DECIDED`), or `needs_reply`
   * 「返事が要る」 for a message the AI judged 「返事は要らない」 (`POST …/inbox/items/:id/needs-reply`: a 返事のお願い for it; the
   * message is not moved). Added only: an app that does not know a value drops it and shows the row without a button.
   */
  putBack?: 'take_up' | 'needs_reply'
}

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
  /**
   * Only for `?include=handed` (an older server leaves it out: it answered without 頼まれごと). `total`: how many in all,
   * shown or not; the rest is cut first, so more than the `handed` items here = open the rest in the やること list.
   */
  handed?: { total: number }
  /** Only for `?questions=rows` (an older server leaves it out): beside the list, in neither `items` nor `total`. */
  questions?: MemberQuestions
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
  /**
   * `minutes_proposals` only: the review's meeting while it asks the member 「どの〇〇の会議ですか？」 (as
   * `GET /me/minutes/bundle-questions` lists it: read by the member, theirs, not linked, not declined). The row asks it.
   */
  askMeetingId?: string
  /** The absent member whose turn it is, when the member stands in for them as their delegate. */
  actingFor?: string
  /**
   * One job, one row (16段 4回目): the item is ready to press in a set the member's own AI run prepared, pressed at once
   * with 「確かめて送る」 on the record it was prepared on. The app draws the items of one `key` as one row that opens that
   * record; an older app ignores it and draws each item as before. Only when the member reads that record (its title is
   * theirs to see); `count`: the set's items ready to press (all read by the member), in this list or not.
   */
  set?: DecideSetRef
}

/**
 * The app's marks. `corrections=rows`: it draws the row of a set being corrected in its own words; without it those items
 * come as rows of their own, as before (an older app would call the set ready to press). `sets=rows`: it draws a set's row: only then does a set none of whose items is a row (a mail draft
 * only) come as a row of its own, on its record. An app without the mark would read that row as the record shown in
 * 決めること and leave the record's notices out of お知らせ.
 */
export const DECIDE_SET_ROWS_QUERY = 'sets=rows&corrections=rows'

/** The app draws questions (「人に聞いて続ける」): the answer holds `questions`. */
export const DECIDE_QUESTIONS_QUERY = 'questions=rows'

export interface DecideSetRef {
  /** `set:<run id>`. */
  key: string
  recordId: string
  title: string
  count: number
  /**
   * The set is not to press yet: an AI is at work correcting it, or its correction stopped halfway (the record's card is
   * where it is gone on with, or given up). Only for an app that says it draws it (`corrections=rows`).
   */
  correcting?: 'working' | 'stopped'
  /** As `NotificationItem.tellNow`. */
  tellNow?: boolean
}
