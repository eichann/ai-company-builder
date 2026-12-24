/**
 * 「議事録を確認する」 (minutes.md "The review task", owner decision 2026-11-02, plan F): when a
 * meeting is read — internal or external — its assignee gets one task to check the reading (the
 * summary, the decisions, the AI's proposals 案 to add or put away). One per meeting: its id is
 * derived from the meeting (`meetingOutputId`, key `MINUTES_REVIEW_KEY`) and an existing one is
 * never made again (a second reading, 「もう一度読む」). It links the meeting as its origin
 * (出どころ), lives in the meeting's folder (the same readers), and is the assignee's own
 * (requested_by = assignee): they complete it themselves — nothing completes it when the last
 * proposal was added or put away. One exception (owner decision 2026-12-24, 押しを4回に ⑤): their own thank-you of the
 * meeting sent, with no proposal left, completes it (outbound-mail.ts `finishWorkSent`; 「やり直す」 brings it back). The ledger's actor is the minutes intake (`MINUTES_ACTOR`,
 * cause system), never a person.
 */
import { MINUTES_ACTOR, MINUTES_REVIEW_KEY, MINUTES_REVIEW_KIND } from '../../shared/core/core-types'
import type { CompanyDataSource } from '../ports/company-data'
import type { TokenDigest } from '../ports/key-broker'
import { logError, logId, logCode } from '../lib/error-log'
import type { RecordChange, ServiceRecordWriter } from './record-engine'
import { meetingOutputId } from './meeting-outputs'

export interface MinutesReviewDeps {
  companyData: CompanyDataSource
  writer: Pick<ServiceRecordWriter, 'create'>
  tokenDigest: TokenDigest
  /**
   * Whether the member's 会議 runs by itself (「使う記録」, tasks.md): 「裏で読む」 does — without anyone to check the reading
   * the company's business could not use it. Absent → yes. Since F20 also their やること: the review is a やること made for
   * them by itself, so it stops with that switch too (composition.ts).
   */
  runsFor?: (companyId: string, userId: string) => boolean
}

/** The state of a meeting that has been read (core `meeting`). */
const READ = 'read'
const TITLE_MAX = 200

/**
 * The id of a meeting's 「議事録を確認する」 — the one copy: `ensure` makes it under this id, and a scheduled job's set watch tells
 * such a やること by it (jobs.md "The set watch (schema 5)").
 */
export function minutesReviewIdOf(tokenDigest: TokenDigest, meetingId: string): string {
  return meetingOutputId(tokenDigest, 'task', meetingId, MINUTES_REVIEW_KEY)
}

export function createMinutesReview(deps: MinutesReviewDeps) {
  /** Make the meeting's review task unless it exists. Returns its id, or null when none was made. */
  function ensure(companyId: string, meetingId: string): string | null {
    const records = deps.companyData.forCompany(companyId).records
    const meeting = records.byIds([meetingId]).find(r => r.type === 'meeting' && r.removedAt === null)
    if (!meeting) return null
    const id = minutesReviewIdOf(deps.tokenDigest, meetingId)
    if (records.find(id)) return null
    let fields: Record<string, unknown> = {}
    try { fields = JSON.parse(records.states([meetingId])[0]?.fields ?? '{}') as Record<string, unknown> } catch { /* no assignee */ }
    const assignee = typeof fields.assignee === 'string' && fields.assignee !== '' ? fields.assignee : null
    if (!assignee || !(deps.runsFor?.(companyId, assignee) ?? true)) return null
    const r = deps.writer.create(companyId, {
      type: 'task', id, title: `議事録を確認する：${meeting.title}`.slice(0, TITLE_MAX), folder: meeting.folder,
      fields: { assignee, requested_by: assignee, task_kind: MINUTES_REVIEW_KIND },
      links: { meeting: [meetingId] }, actor: MINUTES_ACTOR,
    })
    if (!r.ok) {
      // `exists`: made meanwhile (two readings at once) — the one there is the answer.
      if (r.reason !== 'exists') logError('minutes', 'review task not made', undefined, { companyId: logId(companyId), reason: logCode(r.reason) })
      return null
    }
    return id
  }

  return {
    ensure,
    /** The engine's after-act: a meeting that has just become read gets its review task. Never throws. */
    afterAct(companyId: string, change: RecordChange): void {
      try {
        if (change.type !== 'meeting' || change.entry.toState !== READ || change.entry.fromState === READ) return
        ensure(companyId, change.entry.recordId)
      } catch (e) {
        logError('minutes', 'review task failed', e, { companyId: logId(companyId) })
      }
    },
  }
}

export type MinutesReview = ReturnType<typeof createMinutesReview>
