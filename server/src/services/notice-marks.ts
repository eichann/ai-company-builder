/**
 * Whether what waits for a person may wait for the day's next gathering of Mac notifications (`tellNow`; owner decision
 * 2026-12-26). A question, an approval request and a set ready to press have no due of their own: what they hold up does.
 * The due is looked at here, with the app's own rule (shared/core/notice-timing.ts), and only the answer leaves.
 *
 * - The mark goes to whoever the thing waits for, also when they cannot read the work it holds up (owner decision 2026-12-26):
 *   so nothing but the mark does — no due, no name, no reason, and no id.
 * - `true` says that some work's due is near, never which work or when: it changes only as a gathering passes or a due is moved.
 *   `false` is one answer for a far due, none, a work that is over or gone, and nothing held up at all.
 * - Worked out at every read; nothing is stored.
 */
import { companyNow } from '../../shared/core/calendar'
import { cannotWait } from '../../shared/core/notice-timing'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { DecideListAnswer } from '../../shared/types/decide-list'
import type { RecordQueryResult } from '../../shared/types/records'
import type { Clock } from '../ports/clock'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'

const APPROVAL_TYPE = 'approval'

export interface NoticeMarkDeps {
  companyData: CompanyDataSource
  clock: Clock
  timeZoneOf: (companyId: string) => string
  holidaysOf: (companyId: string) => string[]
  /** The company's types of work, by name: only of these is `due` a due. */
  workTypes: (handle: CompanyData) => Map<string, TypeDefinition>
}

export function createNoticeMarks(deps: NoticeMarkDeps) {
  /** Which of these records are open work whose due cannot wait. */
  function pressing(companyId: string, ids: readonly string[]): ReadonlySet<string> {
    const handle = deps.companyData.forCompany(companyId)
    const wanted = [...new Set(ids)]
    if (wanted.length === 0) return new Set()
    const types = deps.workTypes(handle)
    const live = new Map(handle.records.byIds(wanted).filter(r => r.removedAt === null).map(r => [r.id, types.get(r.type)]))
    const now = companyNow(deps.clock.nowMs(), deps.timeZoneOf(companyId))
    const holidays = deps.holidaysOf(companyId)
    return new Set(handle.records.stateFields([...live.keys()], ['due']).filter(s => {
      const def = live.get(s.recordId)
      const due = s.values.due
      return !!def && !(s.state !== null && def.final.includes(s.state)) && typeof due === 'string' && cannotWait(due, now, holidays)
    }).map(s => s.recordId))
  }

  /** What each request holds up: the record it is about, and the one its AI was at work on when it asked. */
  function heldUpBy(companyId: string, approvalIds: string[]): Map<string, string[]> {
    const handle = deps.companyData.forCompany(companyId)
    const about = new Map(handle.fixedPayloads.latestOf('approval', approvalIds).map(p => [p.ownerId, recordOf(p.canonical)]))
    return new Map(approvalIds.map(id => {
      const runId = handle.records.ledger(id)[0]?.runId
      const subject = runId ? handle.aiRuns.byId(runId)?.subject : undefined
      return [id, [about.get(id) ?? null, subject?.kind === 'record' ? subject.id : null].filter((r): r is string => r !== null)]
    }))
  }

  return {
    /** 「あなたの番」: its approval requests marked. Every other record there says its own due. */
    markTurn(companyId: string, turn: RecordQueryResult): RecordQueryResult {
      const held = heldUpBy(companyId, turn.records.filter(r => r.type === APPROVAL_TYPE).map(r => r.id))
      if (held.size === 0) return turn
      const now = pressing(companyId, [...held.values()].flat())
      return { ...turn, records: turn.records.map(r => { const works = held.get(r.id); return works ? { ...r, tellNow: works.some(w => now.has(w)) } : r }) }
    },

    /** 「決めること」: its sets marked, by the record each was prepared on. */
    markSets(companyId: string, list: DecideListAnswer): DecideListAnswer {
      const now = pressing(companyId, list.items.flatMap(i => (i.set ? [i.set.recordId] : [])))
      return { ...list, items: list.items.map(i => (i.set ? { ...i, set: { ...i.set, tellNow: now.has(i.set.recordId) } } : i)) }
    },

    /** An AI's question, by the work that waits for its answer. */
    ofQuestion(companyId: string, questionId: string): boolean {
      const handle = deps.companyData.forCompany(companyId)
      const work = handle.runWaits.byId(handle.runQuestions.byId(questionId)?.waitId ?? '')?.recordId
      return work !== undefined && pressing(companyId, [work]).size > 0
    },
  }
}

/** The record a request's content names; null: none, or the content is gone. */
function recordOf(canonical: string | null): string | null {
  try {
    const id = (JSON.parse(canonical ?? 'null') as { record?: { id?: unknown } | null } | null)?.record?.id
    return typeof id === 'string' ? id : null
  } catch { return null }
}
