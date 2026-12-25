/**
 * The waits of a type that have passed (`waits`, shared/core/type-waits.ts), read for the server clock's sweep. Only
 * says which rounds passed; who is told, and that each is told once, is notifications.ts `sweep`. Nothing is stored:
 * when the record entered its state is the ledger's, so a clock that did not run for a while finds the same rounds.
 */
import type { LedgerValue } from '../../shared/core/record-ledger'
import { companyNow } from '../../shared/core/calendar'
import { inWorkingHours } from '../../shared/core/business-days'
import type { TypeDefinition } from '../../shared/core/record-types'
import { WAIT_LOOK_BACK_DAYS, waitPassed, type TypeWait, type WaitRound } from '../../shared/core/type-waits'
import type { CompanyData } from '../ports/company-data'
import type { RecordAccessRow } from '../ports/records'

export interface PassedWait { round: WaitRound; wait: TypeWait; record: RecordAccessRow; fields: Record<string, LedgerValue> }

/** The types that declare waits, without those of a business plugin the company has turned off. */
function waitingTypes(handle: CompanyData, current: ReadonlyMap<string, { definition: TypeDefinition }>): Map<string, TypeDefinition> {
  const on = new Set(handle.plugins.installs().filter(i => i.enabled).map(i => i.pluginId))
  const newest = new Map<string, { version: number; pluginId?: string | null }>()
  for (const v of handle.records.typeVersions()) if (v.version >= (newest.get(v.name)?.version ?? 0)) newest.set(v.name, v)
  return new Map([...current].flatMap(([name, t]) => {
    const pluginId = newest.get(name)?.pluginId
    return t.definition.waits && (!pluginId || on.has(pluginId)) ? [[name, t.definition] as const] : []
  }))
}

/**
 * Every wait that has passed and still stands, a page of `pageSize` records at a time (the caller stops when it has
 * enough), among the types in force (`current`): all pages are reached, so records told already never keep a later one from being looked at.
 */
export function* passedWaits(
  handle: CompanyData, current: ReadonlyMap<string, { definition: TypeDefinition }>, at: { nowMs: number; timeZone: string; holidays: string[] }, pageSize: number,
): Generator<PassedWait[]> {
  const now = companyNow(at.nowMs, at.timeZone)
  if (!inWorkingHours(now, at.holidays)) return
  const types = waitingTypes(handle, current)
  if (types.size === 0) return
  const finals = [...types].flatMap(([type, def]) => [...new Set(Object.values(def.waits ?? {}).map(w => w.state))].map(state => ({ type, state })))
  const since = new Date(at.nowMs - WAIT_LOOK_BACK_DAYS * 86_400_000).toISOString()
  let after: string | null = null
  for (;;) {
    const page: RecordAccessRow[] = handle.records.candidatePage({ finishedSince: { since, finals } }, after, pageSize)
    if (page.length === 0) return
    after = page[page.length - 1].id
    const ids = page.map(r => r.id)
    const states = new Map(handle.records.states(ids).map(s => [s.recordId, s]))
    const entered = new Map(handle.records.arrivals(ids).map(a => [a.recordId, a]))
    yield page.flatMap(record => {
      const state = states.get(record.id)
      const entry = entered.get(record.id)
      if (!state || !entry) return []
      let fields: Record<string, LedgerValue>
      try { fields = JSON.parse(state.fields) as Record<string, LedgerValue> } catch { return [] }
      const from = companyNow(Date.parse(entry.at), at.timeZone)
      return Object.entries(types.get(record.type)?.waits ?? {})
        .filter(([, wait]) => wait.state === state.state && waitPassed(wait.after, from, now, at.holidays))
        .map(([name, wait]) => ({ round: { recordId: record.id, enteredVersion: entry.version, wait: name }, wait, record, fields }))
    })
    if (page.length < pageSize) return
  }
}
