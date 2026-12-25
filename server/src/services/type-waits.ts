/**
 * The waits of a type that have passed (`waits`, shared/core/type-waits.ts), read for the server clock's sweep. Only
 * says which rounds passed; who is told, and that each is told once, is notifications.ts `sweep`. Nothing is stored:
 * when the record entered its state is the ledger's, so a clock that did not run for a while finds the same rounds.
 */
import { companyNow } from '../../shared/core/calendar'
import { inWorkingHours } from '../../shared/core/business-days'
import { storedTypeDefinition, type TypeDefinition } from '../../shared/core/record-types'
import { WAIT_LOOK_BACK_DAYS, waitPassed, type TypeWait, type WaitRound } from '../../shared/core/type-waits'
import type { CompanyData } from '../ports/company-data'
import type { RecordAccessRow } from '../ports/records'

export interface PassedWait {
  round: WaitRound
  record: RecordAccessRow
  /** Whom the wait names, as the record holds them now. */
  people: string[]
  /** The type's version that brought this wait, when it had passed already by then (null: it passed while the type had it). */
  before: number | null
}

interface Waiting { waits: Record<string, TypeWait>; began: Record<string, { version: number; at: string }> }

/** What decides when a wait passes and who is told: changed, it is a wait the type begins to have. Its words are not. */
const sameWait = (a: TypeWait, b: TypeWait | undefined): boolean =>
  b !== undefined && JSON.stringify([a.state, a.after, a.notify]) === JSON.stringify([b.state, b.after, b.notify])

/** The types that declare waits, without those of a business plugin the company has turned off, and since when each wait. */
function waitingTypes(handle: CompanyData, current: ReadonlyMap<string, { definition: TypeDefinition }>): Map<string, Waiting> {
  const declaring = [...current].flatMap(([name, t]) => (t.definition.waits ? [[name, t.definition.waits] as const] : []))
  if (declaring.length === 0) return new Map()
  const on = new Set(handle.plugins.installs().filter(i => i.enabled).map(i => i.pluginId))
  const versions = handle.records.typeVersions()
  return new Map(declaring.flatMap(([name, waits]) => {
    const own = versions.filter(v => v.name === name).sort((a, b) => b.version - a.version)
    if (own.length === 0 || (own[0].pluginId && !on.has(own[0].pluginId))) return []
    const read = own.map(v => ({ version: v.version, at: v.createdAt, waits: storedTypeDefinition(v.definition).waits ?? {} }))
    // Back from the newest for as long as the wait is the same: an update that leaves it alone begins nothing.
    const began = Object.fromEntries(Object.entries(waits).map(([wait, w]) => {
      let first = read[0]
      for (const v of read) { if (!sameWait(w, v.waits[wait])) break; first = v }
      return [wait, { version: first.version, at: first.at }]
    }))
    return [[name, { waits, began }] as const]
  }))
}

/**
 * Every wait that has passed and still stands, a page of `pageSize` records at a time, among the types in force
 * (`current`): all pages are read, so records told already never keep a later one from being looked at.
 */
export function* passedWaits(
  handle: CompanyData, current: ReadonlyMap<string, { definition: TypeDefinition }>, at: { nowMs: number; timeZone: string; holidays: string[] }, pageSize: number,
): Generator<PassedWait[]> {
  const now = companyNow(at.nowMs, at.timeZone)
  if (!inWorkingHours(now, at.holidays)) return
  const types = waitingTypes(handle, current)
  if (types.size === 0) return
  const finals = [...types].flatMap(([type, t]) => [...new Set(Object.values(t.waits).map(w => w.state))].map(state => ({ type, state })))
  const names = [...new Set([...types.values()].flatMap(t => Object.values(t.waits).flatMap(w => w.notify)))]
  const since = new Date(at.nowMs - WAIT_LOOK_BACK_DAYS * 86_400_000).toISOString()
  const local = (iso: string) => companyNow(Date.parse(iso), at.timeZone)
  let after: string | null = null
  for (;;) {
    const page: RecordAccessRow[] = handle.records.candidatePage({ types: [...types.keys()], finishedSince: { since, finals } }, after, pageSize)
    if (page.length === 0) return
    after = page[page.length - 1].id
    const ids = page.map(r => r.id)
    // The named person fields only: no content of a record is read here.
    const states = new Map(handle.records.stateFields(ids, names).map(s => [s.recordId, s]))
    const entered = new Map(handle.records.arrivals(ids).map(a => [a.recordId, a]))
    yield page.flatMap(record => {
      const state = states.get(record.id)
      const entry = entered.get(record.id)
      const type = types.get(record.type)
      if (!state || !entry || !type) return []
      const from = local(entry.at)
      return Object.entries(type.waits)
        .filter(([, wait]) => wait.state === state.state && waitPassed(wait.after, from, now, at.holidays))
        .map(([name, wait]) => ({
          round: { recordId: record.id, enteredVersion: entry.version, wait: name }, record,
          people: [...new Set(wait.notify.map(f => state.values[f]).filter((u): u is string => typeof u === 'string' && u !== ''))],
          before: waitPassed(wait.after, from, local(type.began[name].at), at.holidays) ? type.began[name].version : null,
        }))
    })
    if (page.length < pageSize) return
  }
}
