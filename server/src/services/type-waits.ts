/**
 * The waits of a type that have passed (`waits`, shared/core/type-waits.ts), read for the server clock's sweep. Only
 * says which rounds passed; who is told, and that each is told once, is notifications.ts `sweep`. Nothing is stored:
 * when the record entered its state is the ledger's, so a clock that did not run for a while finds the same rounds.
 */
import { companyNow } from '../../shared/core/calendar'
import { inWorkingHours } from '../../shared/core/business-days'
import { storedTypeDefinition, type TypeDefinition } from '../../shared/core/record-types'
import { WAIT_LOOK_BACK_DAYS, waitDateField, waitOldestDay, waitPassed, waitStands, type PassedRound, type TypeWait } from '../../shared/core/type-waits'
import type { CompanyData } from '../ports/company-data'
import type { RecordAccessRow, RecordCandidateFilter } from '../ports/records'

export interface PassedWait extends PassedRound {
  record: RecordAccessRow
  /** Whom the wait names, as the record holds them now. */
  people: string[]
}

interface Waiting { waits: Record<string, TypeWait>; began: Record<string, { version: number; at: string }> }

/** What decides when a wait passes and who is told: changed, it is a wait the type begins to have. Its words are not. */
const sameWait = (a: TypeWait, b: TypeWait | undefined): boolean =>
  b !== undefined && JSON.stringify([a.state, a.after, a.notify, a.every]) === JSON.stringify([b.state, b.after, b.notify, b.every])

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

/** Newest entries of a record looked at for a change of its date; past them it counts as not changed. */
const ENTRIES_LOOKED_AT = 50

/** Which records to read for which waits: those counted from the entry by when it was, those from a date by that date. */
interface Look { filter: RecordCandidateFilter; waits: (type: string) => Array<[string, TypeWait]> }
function looksOf(types: ReadonlyMap<string, Waiting>, since: string, today: string): Look[] {
  const all = [...types].flatMap(([type, t]) => Object.entries(t.waits).map(([name, wait]) => ({ type, name, wait, field: waitDateField(wait) })))
  const entered = all.filter(w => w.field === null)
  const dated = new Map<string, typeof all>()
  for (const w of all) if (w.field !== null) dated.set(`${w.type}\n${w.field}`, [...(dated.get(`${w.type}\n${w.field}`) ?? []), w])
  const of = (waits: typeof all) => (type: string) => waits.filter(w => w.type === type).map((w): [string, TypeWait] => [w.name, w.wait])
  return [
    ...(entered.length === 0 ? [] : [{
      filter: { types: [...new Set(entered.map(w => w.type))], finishedSince: { since, finals: entered.map(w => ({ type: w.type, state: w.wait.state })) } }, waits: of(entered),
    }]),
    // A day has to be over before anything counted from it can have passed.
    ...[...dated.values()].map(waits => ({
      filter: { types: [waits[0].type], states: [...new Set(waits.map(w => w.wait.state))], ranges: [{ name: waits[0].field as string, gte: waitOldestDay(today), lt: today }] }, waits: of(waits),
    })),
  ]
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
  const names = [...new Set([...types.values()].flatMap(t => Object.values(t.waits).flatMap(w => [...w.notify, waitDateField(w) ?? []].flat())))]
  const local = (iso: string) => companyNow(Date.parse(iso), at.timeZone)
  /** The record holds the day it held at `since`: a day put in later was not waited for by then. */
  const sameDay = (id: string, field: string | null, since: string) =>
    field === null || !handle.records.turnEntries([id], ENTRIES_LOOKED_AT, [field]).some(e => e.at > since && e.changes.length > 0)
  for (const look of looksOf(types, new Date(at.nowMs - WAIT_LOOK_BACK_DAYS * 86_400_000).toISOString(), now.slice(0, 10))) {
    let after: string | null = null
    for (;;) {
      const page: RecordAccessRow[] = handle.records.candidatePage(look.filter, after, pageSize)
      if (page.length === 0) break
      after = page[page.length - 1].id
      const ids = page.map(r => r.id)
      // The named person and date fields only: no content of a record is read here.
      const states = new Map(handle.records.stateFields(ids, names).map(s => [s.recordId, s]))
      const entered = new Map(handle.records.arrivals(ids).map(a => [a.recordId, a]))
      yield page.flatMap(record => {
        const state = states.get(record.id)
        const entry = entered.get(record.id)
        const type = types.get(record.type)
        if (!state || !entry || !type) return []
        const on = { state: state.state, entered: local(entry.at), values: state.values }
        return look.waits(record.type).flatMap(([name, wait]): PassedWait[] => {
          const from = waitStands(wait, on, now, at.holidays)
          if (!from) return []
          const began = type.began[name]
          const before = !wait.every && waitPassed(wait.after, from, local(began.at), at.holidays) && sameDay(record.id, waitDateField(wait), began.at)
          return [{
            round: { recordId: record.id, enteredVersion: entry.version, wait: name, due: from.due }, type: record.type, every: wait.every !== undefined, record,
            people: [...new Set(wait.notify.map(f => state.values[f]).filter((u): u is string => typeof u === 'string' && u !== ''))],
            before: before ? began.version : null,
          }]
        })
      })
      if (page.length < pageSize) break
    }
  }
}
