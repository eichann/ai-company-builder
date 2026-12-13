/**
 * What a run's outside operation made (its `ref`: a record, an approval request, a draft, a plugin operation, a Drive put),
 * shown to a member only while they may read it now (records.md "Execution runs"; second authorization review #4).
 *
 * One projection for every path that hands a stored ref back — the run's view, a keyed operation's replay, and what earlier
 * runs made in a retried job's turn — so a path cannot hand out an id its reader lost. The decision itself is the record
 * reader's (`recordReader`): this module only says which record a ref stands for.
 */
import type { CompanyData } from '../ports/company-data'
import { hasFullAccess, type Member } from './access'
import { recordReader, type ConcernedReading } from './record-access'

/** Operation targets that are records (an approval request, a draft, a record). */
const RECORD_REF_KINDS: ReadonlySet<string> = new Set(['approval', 'outbound', 'record'])

export interface RunRef { kind: string; id: string }

export interface RunRefReader {
  /** The member reads this record now (missing, removed or unreadable: no). */
  readsRecord(recordId: string): boolean
  /** The member may be handed this ref now. Unknown kinds fail closed. */
  shows(ref: RunRef): boolean
}

export function runRefReader(member: Member, handle: CompanyData, concerned?: ConcernedReading): RunRefReader {
  const reader = recordReader(member, handle.scopes.listWithRules(), concerned)
  const readsRecord = (id: string) => {
    // Records switched off: no record is handed back (the record routes refuse too; Codex round 2).
    if (!handle.records.settings().enabled) return false
    const row = handle.records.byIds([id])[0]
    return !!row && row.removedAt === null && reader.record(row)
  }
  return {
    readsRecord,
    shows(ref) {
      if (RECORD_REF_KINDS.has(ref.kind)) return readsRecord(ref.id)
      if (ref.kind === 'plugin-operation') {
        const op = handle.plugins.operation(ref.id)
        if (!op) return false
        // An operation names the record it wrote or is attached to. One with none (a create not yet linked) is shown
        // only to whoever it was made for, or to an owner or admin — as the operations list shows it.
        return op.recordId === null ? op.actorId === member.userId || hasFullAccess(member.role) : readsRecord(op.recordId)
      }
      // The member's own Drive receipt only (google-drive.md: never anyone else's).
      if (ref.kind === 'drive-put') return handle.googleDrive.put(member.userId, ref.id) !== null
      return false
    },
  }
}
