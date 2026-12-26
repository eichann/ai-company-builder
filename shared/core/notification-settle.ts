/**
 * Which unread notices are settled (片付いた, owner decision D4 of 4b-4 「自動で読む・知らせ・受け箱の数」 第1.1版):
 * what the notice asked for is clearly no longer needed, judged from the **current state** of what it tells of —
 * never the ledger, never stored. A settled notice leaves the inbox's あなた待ち (and the title bar's number) and shows
 * under できた・未確認; it is not marked read, and nothing changes on the server (`notifications.md` "Settled notices").
 *
 * One table, only the clear kinds (a due of something finished joined them on 2026-12-02, memo 59). Any other kind — one asking the requester for something, a kind this build does not
 * know — never settles (the safe side), and a state that could not be read never settles either.
 */
/** What the server read now about the thing a notice tells of. Absent or null = not known. */
export interface NoticeSubjectNow {
  /** `minutes_arrived`: the meeting record's state now. */
  meetingState?: string | null
  /** `job_failed` / `job_expired`: the occurrence's state now. */
  occurrenceState?: string | null
  /** `job_paused`: the job's state now. */
  jobState?: string | null
  /**
   * `due_tomorrow` / `overdue`: whether the record is in a final state of its type now (done, cancelled, a 連絡 closed…).
   * null = its state could not be read.
   */
  recordFinal?: boolean | null
  /** `ai_started`: the AI's turn it told of is over (a later entry left that state). */
  aiTurnEnded?: boolean | null
  /** `state_waiting`: the record left the state it waited in (a later entry moved it, also when it came back). */
  waitOver?: boolean | null
  /** `after_meeting_not_started`: whether what follows the meeting still has not begun (and nobody went on by hand). */
  stillNotStarted?: boolean | null
}

/** A meeting someone already took up (minutes.md): every state but `arrived` and `failed`. */
const MEETING_SETTLED_STATES: ReadonlySet<string> = new Set(['received', 'reading', 'read', 'skipped'])

/** An occurrence that ran to its end after the notice (only 「もう一度」 brings a failed or expired one there). */
const ranAfterwards = (state: string | null | undefined) => state === 'done' || state === 'nothing'

/** Notice kind → when it is settled. */
export const NOTICE_SETTLE_RULES = {
  // 「議事録が届きました」: someone asked the AI to read it, it is being read or read, or set aside (［読まない］). Not
  // `arrived`, nor `failed` (a reading that failed waits for a person again), nor a state this build does not know.
  minutes_arrived: (now: NoticeSubjectNow) => MEETING_SETTLED_STATES.has(now.meetingState ?? ''),
  // 「止まりました」 / 「期限切れ」: that very occurrence ran afterwards (pressed 「もう一度」 and done, or found nothing).
  job_failed: (now: NoticeSubjectNow) => ranAfterwards(now.occurrenceState),
  job_expired: (now: NoticeSubjectNow) => ranAfterwards(now.occurrenceState),
  // 「止めました」: the job runs again. A job retired, or paused again for another reason, stays (the safe side).
  job_paused: (now: NoticeSubjectNow) => now.jobState === 'active',
  // 「明日が期限」 / 「期限を過ぎています」 (owner decision 2026-12-02, memo 59): the thing reached a final state of its type
  // (done, cancelled, a 返事のお願い closed…) — a due of something finished asks nothing. Not finished, or not read: stays.
  due_tomorrow: (now: NoticeSubjectNow) => now.recordFinal === true,
  overdue: (now: NoticeSubjectNow) => now.recordFinal === true,
  // 「AI が…を始めました」: the AI's turn is over (what it changed, if anything, is told on its own).
  ai_started: (now: NoticeSubjectNow) => now.aiTurnEnded === true,
  // 「申請中のままです」: it moved on; a new entry into the state is a wait of its own, told on its own.
  state_waiting: (now: NoticeSubjectNow) => now.waitOver === true,
  // 「…のあとの準備が、まだ始まっていません」: it began, or the work went on by hand.
  after_meeting_not_started: (now: NoticeSubjectNow) => now.stillNotStarted === false,
} as const

export type SettlingNoticeKind = keyof typeof NOTICE_SETTLE_RULES

export const isSettlingNoticeKind = (kind: string): kind is SettlingNoticeKind =>
  Object.prototype.hasOwnProperty.call(NOTICE_SETTLE_RULES, kind)

/** Is a notice of this kind settled by what is true now? Unknown kinds: never. */
export function noticeSettled(kind: string, now: NoticeSubjectNow): boolean {
  return isSettlingNoticeKind(kind) ? NOTICE_SETTLE_RULES[kind](now) : false
}
