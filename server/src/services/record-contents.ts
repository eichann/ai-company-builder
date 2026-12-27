/**
 * Erasing content (中身の箱, `.claude/rules/records.md` "The content store"):
 * the operator's procedure and the retention run. Owner decision 2026-11-01:
 * no delete in the product — no route, screen or AI reaches this; the
 * operator runs src/cli/erase-content.ts and keeps its output (the erased
 * ids) in the erasure log outside the product. The retention run is the
 * server clock's (services/server-clock.ts, per company through the eraser);
 * `eraseExpired` here is the operator's (`erase-content.ts expired`).
 *
 * Erasing a record's content also clears the text of its fixed content
 * (an approval's payload, a mail's body: `fixed_payloads`, approvals.md /
 * outbound-mail.md), which already keeps only its hash once cleared; so with the versions of a 「仕事の説明」. An approval may also hold a copy of a meeting's
 * words (`basis`): it is cleared with the meeting it names, or with the finding whose words it holds. One that cannot be
 * told to be a copy is never cleared by guess: its number is given back for the operator to look at (`toCheck`). Fixed content has no
 * smaller part to clear: a request still waiting goes stale, leaves everyone's queue and has to be asked for again.
 */
import { approvalNext, parseApprovalState } from '../../shared/core/approval-machine'
import { comparableQuote, MINUTES_QUOTE_MIN, quotesOverlap } from '../../shared/core/minutes'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordContentEraser, RecordContentInfo } from '../ports/record-contents'
import type { Transactions } from '../ports/transactions'
import type { ServiceRecordWriter } from './record-engine'

export interface RecordContentErasureDeps {
  eraser: RecordContentEraser
  companyData: CompanyDataSource
  transactions: Transactions
  writer: Pick<ServiceRecordWriter, 'transition'>
  clock: Clock
  companyIds: () => string[]
}

/** The reason stored with an erasure: a short word, never personal data (the erasure log outside holds the request). */
export const ERASE_REASON_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/

const APPROVAL_TYPE = 'approval'
const CLOSED_NOTE = '中身を消したため、このお願いは承認できなくなりました。必要なら、もう一度お願いしてください'
const approvalIds = (rows: ReadonlyArray<{ approvalId: string }>): string[] => [...new Set(rows.map(r => r.approvalId))]
/** The same words, cut shorter or longer; a word or two that any sentence may hold is not a copy. */
const isCopy = (a: string, b: string): boolean => Math.min(comparableQuote(a).length, comparableQuote(b).length) >= MINUTES_QUOTE_MIN && quotesOverlap(a, b)

export function createRecordContentErasure(deps: RecordContentErasureDeps) {
  /** Clear what these approvals fixed; one not yet decided can no longer be, so it is closed as the operator's doing. */
  function clearApprovals(companyId: string, ids: string[], at: string): number {
    const handle = deps.companyData.forCompany(companyId)
    const cleared = handle.fixedPayloads.clearBodies('approval', ids, at)
    for (const s of handle.records.states(ids)) {
      const state = handle.records.find(s.recordId)?.type === APPROVAL_TYPE ? parseApprovalState(s.state) : null
      if (state === null) continue
      const stale = approvalNext(state, 'mark_stale')
      const next = stale.ok ? stale : approvalNext(state, 'withdraw')
      if (!next.ok) continue
      // Refused (the records are off): no queue shows it then, and the erasure itself must not wait for that.
      deps.writer.transition(companyId, {
        recordId: s.recordId, action: stale.ok ? 'mark_stale' : 'withdraw', expectedVersion: s.version, to: next.to, fields: { next_actor: null },
        actor: { id: 'operator', kind: 'external', source: 'operator' }, note: CLOSED_NOTE, quiet: true,
      })
    }
    return cleared
  }

  return {
    list(companyId: string, recordId: string): RecordContentInfo[] {
      return deps.eraser.list(companyId, recordId)
    },

    /** Every content of one record, and its fixed content's text. */
    eraseRecord(companyId: string, recordId: string, reason: string): { erased: string[]; fixedPayloadsCleared: number; approvalsCleared: string[]; toCheck: string[]; storyTextsCleared: number } {
      if (!ERASE_REASON_RE.test(reason)) throw new Error('reason: a short word (a-z, 0-9, _ . : -)')
      const at = deps.clock.now()
      const handle = deps.companyData.forCompany(companyId)
      return deps.transactions.run(() => {
        const copies = handle.fixedPayloads.approvalQuotes()
        const quotes = handle.meetingFindings.list(recordId).flatMap(f => f.quote ?? [])
        const approvalsCleared = approvalIds(copies.filter(a => a.meetingId === recordId))
        const toCheck = approvalIds(copies.filter(a => a.meetingId === null && quotes.some(q => isCopy(a.quote, q))))
        const erased = deps.eraser.eraseRecord(companyId, recordId, reason, at)
        // What an AI at work on it, or on a work linked with it, asked a colleague, and the answer (run-questions.ts).
        handle.runQuestions.eraseWordsAbout(recordId)
        let fixedPayloadsCleared = clearApprovals(companyId, [recordId, ...approvalsCleared], at)
        const mail = handle.fixedPayloads.clearBodies('outbound_message', [recordId], at)
        if (mail > 0) handle.outbound.markBodyDeleted(recordId, at)
        fixedPayloadsCleared += mail
        // A 「仕事の説明」: the text of every version, and what each writer still had.
        const storyTextsCleared = handle.workStories.erase(recordId)
        return { erased, fixedPayloadsCleared, approvalsCleared, toCheck, storyTextsCleared }
      })
    },

    /**
     * One finding of a meeting (「会議で分かったこと」): its statement, quote and speaker, and the approvals naming the meeting
     * that hold the same words. `toCheck`: approvals that may hold them, for the operator to look at — every other one
     * quoting this meeting, and the same words without a meeting named. null = no such finding in this company.
     */
    eraseFinding(companyId: string, findingId: string, reason: string): { erased: string[]; approvalsCleared: string[]; toCheck: string[] } | null {
      if (!ERASE_REASON_RE.test(reason)) throw new Error('reason: a short word (a-z, 0-9, _ . : -)')
      const at = deps.clock.now()
      const handle = deps.companyData.forCompany(companyId)
      return deps.transactions.run(() => {
        const finding = handle.meetingFindings.find(findingId)
        if (!finding) return null
        // The words themselves are needed to find their copies: read before they are erased.
        const { quote, recordId } = finding
        const copies = handle.fixedPayloads.approvalQuotes()
        const approvalsCleared = approvalIds(copies.filter(a => quote !== null && a.meetingId === recordId && isCopy(a.quote, quote)))
        const toCheck = approvalIds(copies.filter(a => (a.meetingId === recordId || (a.meetingId === null && quote !== null && isCopy(a.quote, quote)))))
          .filter(id => !approvalsCleared.includes(id))
        const erased = deps.eraser.eraseContents(companyId, finding.contentIds, reason, at)
        clearApprovals(companyId, approvalsCleared, at)
        // Its words may be in the questions of the works linked with the meeting: which is not known, so all of them.
        handle.runQuestions.eraseWordsAbout(recordId)
        return { erased, approvalsCleared, toCheck }
      })
    },

    /** What one approval fixed, and nothing else of it: a `check approval` that does hold the words, or a `cleared approval` after a restore. */
    eraseApproval(companyId: string, approvalId: string): number {
      return deps.transactions.run(() => clearApprovals(companyId, [approvalId], deps.clock.now()))
    },

    /** The versions' texts and the drafts of a 「仕事の説明」, and nothing else of it: a `cleared story` after a restore. */
    eraseStory(companyId: string, storyId: string): number {
      return deps.transactions.run(() => deps.companyData.forCompany(companyId).workStories.erase(storyId))
    },

    /** The numbers of a meeting's findings, for the operator to choose one; never their words. */
    findings(companyId: string, recordId: string): Array<{ id: string; position: number; erased: boolean }> {
      return deps.companyData.forCompany(companyId).meetingFindings.list(recordId)
        .map((f, i) => ({ id: f.id, position: i + 1, erased: f.text === null && f.quote === null }))
    },

    /** These contents only (e.g. re-applying an erasure log after a restore). */
    eraseContents(companyId: string, ids: string[], reason: string): { erased: string[] } {
      if (!ERASE_REASON_RE.test(reason)) throw new Error('reason: a short word (a-z, 0-9, _ . : -)')
      return { erased: deps.eraser.eraseContents(companyId, ids, reason, deps.clock.now()) }
    },

    /** Contents whose retention ended (incoming summaries after 3 years), every company. */
    eraseExpired(): { erased: Array<{ companyId: string; id: string }> } {
      const now = deps.clock.now()
      const erased: Array<{ companyId: string; id: string }> = []
      for (const companyId of deps.companyIds()) {
        for (const id of deps.eraser.eraseExpired(companyId, now)) erased.push({ companyId, id })
      }
      return { erased }
    },
  }
}

export type RecordContentErasure = ReturnType<typeof createRecordContentErasure>
