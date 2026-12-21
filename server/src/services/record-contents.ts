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
 * outbound-mail.md), which already keeps only its hash once cleared. An approval may also hold a copy of a meeting's
 * words (`basis`): it is cleared with the meeting it names, or with the finding whose words it holds. One that cannot be
 * told to be a copy is never cleared by guess: its number is given back for the operator to look at (`toCheck`). Fixed content has no
 * smaller part to clear, so such a request reads as erased and, still waiting, has to be asked for again.
 */
import { comparableQuote, MINUTES_QUOTE_MIN, quotesOverlap } from '../../shared/core/minutes'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordContentEraser, RecordContentInfo } from '../ports/record-contents'
import type { Transactions } from '../ports/transactions'

export interface RecordContentErasureDeps {
  eraser: RecordContentEraser
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  companyIds: () => string[]
}

/** The reason stored with an erasure: a short word, never personal data (the erasure log outside holds the request). */
export const ERASE_REASON_RE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/

const approvalIds = (rows: ReadonlyArray<{ approvalId: string }>): string[] => [...new Set(rows.map(r => r.approvalId))]
/** The same words, cut shorter or longer; a word or two that any sentence may hold is not a copy. */
const isCopy = (a: string, b: string): boolean => Math.min(comparableQuote(a).length, comparableQuote(b).length) >= MINUTES_QUOTE_MIN && quotesOverlap(a, b)

export function createRecordContentErasure(deps: RecordContentErasureDeps) {
  return {
    list(companyId: string, recordId: string): RecordContentInfo[] {
      return deps.eraser.list(companyId, recordId)
    },

    /** Every content of one record, and its fixed content's text. */
    eraseRecord(companyId: string, recordId: string, reason: string): { erased: string[]; fixedPayloadsCleared: number; approvalsCleared: string[]; toCheck: string[] } {
      if (!ERASE_REASON_RE.test(reason)) throw new Error('reason: a short word (a-z, 0-9, _ . : -)')
      const at = deps.clock.now()
      const handle = deps.companyData.forCompany(companyId)
      return deps.transactions.run(() => {
        const copies = handle.fixedPayloads.approvalQuotes()
        const quotes = handle.meetingFindings.list(recordId).flatMap(f => f.quote ?? [])
        const approvalsCleared = approvalIds(copies.filter(a => a.meetingId === recordId))
        const toCheck = approvalIds(copies.filter(a => a.meetingId === null && quotes.some(q => isCopy(a.quote, q))))
        const erased = deps.eraser.eraseRecord(companyId, recordId, reason, at)
        let fixedPayloadsCleared = handle.fixedPayloads.clearBodies('approval', [recordId, ...approvalsCleared], at)
        const mail = handle.fixedPayloads.clearBodies('outbound_message', [recordId], at)
        if (mail > 0) handle.outbound.markBodyDeleted(recordId, at)
        fixedPayloadsCleared += mail
        return { erased, fixedPayloadsCleared, approvalsCleared, toCheck }
      })
    },

    /**
     * One finding of a meeting (「会議で分かったこと」): its statement, quote and speaker, and the approvals naming the meeting
     * that hold the same words. `toCheck`: approvals that may hold them — the same words without naming a meeting, or, once
     * the quote itself has expired, any quoting this meeting. null = no such finding in this company.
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
        const toCheck = approvalIds(copies.filter(a => (quote === null ? a.meetingId === recordId : a.meetingId === null && isCopy(a.quote, quote))))
        const erased = deps.eraser.eraseContents(companyId, finding.contentIds, reason, at)
        handle.fixedPayloads.clearBodies('approval', approvalsCleared, at)
        return { erased, approvalsCleared, toCheck }
      })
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
