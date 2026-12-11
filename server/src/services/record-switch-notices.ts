/**
 * Which notices a member's own 「使う記録」 leaves out (`.claude/rules/tasks.md` "Each member's record switches"): the one
 * place that knows which kind of record a notice is about. Asked for each recipient of each notice before it is written
 * (notifications.ts `hiddenFrom`); another member's notice about the same record is never touched.
 *
 * Told whatever the switch says: what someone else asked of the member (a task they did not make), what they chose to
 * wait for themselves, a department's message, and 承認のお願い / 送るもの (no switch).
 */
import { madeBySelf, ORIGIN_ACTIONS } from '../../shared/core/record-origin'
import type { RecordSwitch } from '../../shared/core/record-switches'
import type { CompanyDataSource } from '../ports/company-data'

export interface RecordSwitchNoticesDeps {
  companyData: CompanyDataSource
  /** The kinds each member does not have shown, each read once (record-switches.ts `hiddenKinds`). */
  hiddenKinds: (companyId: string) => (userId: string) => ReadonlySet<RecordSwitch>
}

/** Notices of a wait the member began: their answer came, or the time for it passed. */
const OWN_WAIT_KINDS: readonly string[] = ['reply_arrived', 'wait_over']

/** Is this notice, about this record, left out for this member? */
export type HiddenFrom = (userId: string, kind: string, recordId: string) => boolean

export function createRecordSwitchNotices(deps: RecordSwitchNoticesDeps) {
  /** For one piece of work (one set of notices): its answers are kept only while it runs. */
  return function hiddenFrom(companyId: string): HiddenFrom {
    const hidden = deps.hiddenKinds(companyId)
    return (userId, kind, recordId) => {
      const kinds = hidden(userId)
      // Everything on (almost everyone): no record is read.
      return kinds.size > 0 && about(companyId, userId, kind, recordId, kinds)
    }
  }

  function about(companyId: string, userId: string, kind: string, recordId: string, kinds: ReadonlySet<RecordSwitch>): boolean {
    const { records } = deps.companyData.forCompany(companyId)
    const row = records.byIds([recordId])[0]
    if (!row) return false
    const off = (which: RecordSwitch) => kinds.has(which)
    switch (row.type) {
      case 'meeting': return off('meetings')
      case 'decision': return off('decisions')
      // Only what came to the member themselves: a department's message may wait for them alone.
      case 'interaction': return row.personalOwner === userId && off('messages')
      // Only those the AI picked out: one the member made (返事を待つ, 返事が要る) goes on.
      case 'reply_request':
        return !OWN_WAIT_KINDS.includes(kind) && off('replyRequests') && records.ledger(recordId)[0]?.actorKind === 'ai'
      case 'task': {
        if (!off('tasks')) return false
        let fields: Record<string, unknown> = {}
        try { fields = JSON.parse(records.states([recordId])[0]?.fields ?? '{}') as Record<string, unknown> } catch { return false }
        // Their own only: a task they made for someone else, or that came from someone else, is told.
        return fields.assignee === userId
          && madeBySelf(records.newestEntries([recordId], ORIGIN_ACTIONS)[0] ?? null, typeof fields.requested_by === 'string' ? fields.requested_by : undefined, [userId])
      }
      default: return false
    }
  }
}
