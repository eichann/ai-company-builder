/**
 * An AI's turn of a business type that has not moved (`ai_turn_stuck`), where nobody else asked for the record: whom to
 * tell, found by the server clock (notifications.ts `writeStuckTurns`). Once a business morning a person, all of theirs
 * together, and each entry into the AI's turn in one morning only: a turn is told the first business morning after it had
 * lasted `stuckMs`, so nothing is remembered and what was stuck long before is not told all at once.
 *
 * The core's own types are left out: theirs is work the app takes up quietly (a mail, a meeting its member may leave
 * unread), or a request, told to who asked (`dueRowsOf`).
 */
import { companyTimeMs, OVERDUE_NOTICE_HOUR } from '../../shared/core/calendar'
import { aiTurnStates, type TypeDefinition } from '../../shared/core/record-types'
import type { CompanyData } from '../ports/company-data'
import type { RecordAccessRow } from '../ports/records'

const PAGE = 500
const PERSON_FIELDS = ['requested_by', 'assignee', 'next_actor']

export interface StuckTurn { record: RecordAccessRow; enteredVersion: number; requestedBy: string | null; assignee: string | null; holder: string }

export function stuckTurns(
  handle: CompanyData, current: ReadonlyMap<string, { definition: TypeDefinition; core?: TypeDefinition }>,
  /** Two business mornings (`YYYY-MM-DD`): told on `morning` is what had lasted `stuckMs` by then and not by `before`. */
  at: { before: string; morning: string; timeZone: string; stuckMs: number },
): StuckTurn[] {
  const on = new Set(handle.plugins.installs().filter(i => i.enabled).map(i => i.pluginId))
  const newest = new Map<string, { version: number; pluginId: string | null }>()
  for (const v of handle.records.typeVersions()) if (v.version > (newest.get(v.name)?.version ?? 0)) newest.set(v.name, { version: v.version, pluginId: v.pluginId ?? null })
  const finals = [...current].flatMap(([type, t]) => {
    const pluginId = newest.get(type)?.pluginId
    return t.core || (pluginId && !on.has(pluginId)) ? [] : [...aiTurnStates(t.definition)].map(state => ({ type, state }))
  })
  if (finals.length === 0) return []
  const entered = (morning: string) => companyTimeMs(`${morning}T${String(OVERDUE_NOTICE_HOUR).padStart(2, '0')}:00`, at.timeZone) - at.stuckMs
  const [after, until] = [entered(at.before), entered(at.morning)]
  const old = new Set(handle.plugins.oldConnectionRecordIds())
  const out: StuckTurn[] = []
  for (let last: string | null = null; ;) {
    const page: RecordAccessRow[] = handle.records.candidatePage({ types: [...new Set(finals.map(f => f.type))], finishedSince: { since: new Date(after).toISOString(), finals } }, last, PAGE)
    const ids = page.map(r => r.id)
    const people = new Map(handle.records.stateFields(ids, PERSON_FIELDS).map(s => [s.recordId, s.values]))
    const arrived = new Map(handle.records.arrivals(ids).map(a => [a.recordId, a]))
    for (const record of page) {
      const entry = arrived.get(record.id)
      const who = (name: string) => { const v = people.get(record.id)?.[name]; return typeof v === 'string' && v !== '' ? v : null }
      const holder = who('next_actor') ?? who('assignee')
      const t = entry ? Date.parse(entry.at) : NaN
      if (!entry || holder === null || old.has(record.id) || !(t > after && t <= until)) continue
      out.push({ record, enteredVersion: entry.version, requestedBy: who('requested_by'), assignee: who('assignee'), holder })
    }
    if (page.length < PAGE) return out
    last = page[page.length - 1].id
  }
}
