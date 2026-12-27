/**
 * How long a record of a type may stay in one state before someone is told (YAML `waits`, design 2026-12-25): an
 * application nobody answered, a lent item nobody brought back.
 *
 * ```yaml
 * waits:
 *   no_answer: { state: applying, after: { working_hours: 4 }, notify: [requested_by], say: 承認する人の返事を待っています }
 *   late: { state: asked, after: { past: reply_by, business_days: 1 }, every: business_day, notify: [assignee], say: … }
 * ```
 *
 * - The wait begins when the record enters `state` (the ledger entry the server wrote) and is over once it leaves.
 *   Nothing is stored for a wait: it is worked out from the ledger, so a type that drops one leaves nothing behind.
 * - `after` counts working time only (`business-days.ts`), and a wait is looked at only in working hours: nobody is
 *   told at night or on a day off, and a server that was down tells it once when it is back.
 * - `after.past`: counted from the day a date field of the record holds, not from the entry: `business_days: 1` is the
 *   morning of the first business day after that day. Another day in the field is another round, told by that day.
 * - `every: business_day`: told again each business day while it stands: one notice a person a day over all their records,
 *   of what had passed as that day's work began. Without it, once a round.
 * - `notify`: person fields of the type, as an action's `notify`. Whoever reads the record now, nobody else.
 * - A wait's name is what it is: dropped and written again under the same name, it is the same wait (nobody told of a
 *   round is told of it twice).
 * - `say`: what it waits for, in the business's words. The state's own label is required, so no state's id is shown.
 *
 * A wait only says that the time came. What is done then is the reader's: today the server tells `notify`
 * (server/src/services/notifications.ts); a wait never moves the record and never writes to anyone it waits for.
 *
 * Pure.
 */
import { addBusinessDays, addDays, businessDaysAfter, inWorkingHours, isBusinessDay, isCalendarDate, workingMinutesBetween, WORKING_HOURS } from './business-days'
import type { TypeDefinition } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'

/** Exactly one of the three. */
export type WaitAfter = { workingHours: number } | { businessDays: number; past?: undefined } | { past: string; businessDays: number }
export interface TypeWait { state: string; after: WaitAfter; notify: string[]; say: string; every?: 'business_day' }

/** The date field a wait is counted from, or null (from the entry into its state). */
export const waitDateField = (w: Pick<TypeWait, 'after'>): string | null => ('past' in w.after && w.after.past !== undefined ? w.after.past : null)

export const WAITS_MAX = 10
export const WAIT_SAY_MAX = 100
export const WAIT_HOURS_MAX = 90
export const WAIT_DAYS_MAX = 20
/**
 * A state entered longer ago than this is not told of any more: a wait added to a type with years of records does not
 * tell them all at once. It stays under the days a notice is kept (`NOTIFICATION_KEEP_DAYS`): the notice is the record
 * of having told, so a wait is never told again after its notice was forgotten. A wait counted from a date looks back
 * from that date, however long ago the state was entered.
 */
export const WAIT_LOOK_BACK_DAYS = 60

const NAME_RE = /^[a-z][a-z0-9_]{0,39}$/
// eslint-disable-next-line no-control-regex
const NOT_ONE_LINE_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

const whole = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max

function parseAfter(raw: YamlValue | undefined): WaitAfter | null {
  if (!isYamlMap(raw)) return null
  if (raw.past !== undefined) {
    return Object.keys(raw).length === 2 && typeof raw.past === 'string' && whole(raw.business_days, WAIT_DAYS_MAX) ? { past: raw.past, businessDays: raw.business_days } : null
  }
  if (Object.keys(raw).length !== 1) return null
  if (whole(raw.working_hours, WAIT_HOURS_MAX)) return { workingHours: raw.working_hours }
  if (whole(raw.business_days, WAIT_DAYS_MAX)) return { businessDays: raw.business_days }
  return null
}

export function parseTypeWaits(
  raw: YamlValue | undefined, type: Pick<TypeDefinition, 'fields' | 'states' | 'final' | 'stateLabels' | 'proposalStates'>, err: (m: string) => void,
): Record<string, TypeWait> | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isYamlMap(raw) || Object.keys(raw).length === 0) { err('waits は「名前: { state, after, notify, say }」の形で、1つは書いてください（無いなら waits ごと書きません）'); return undefined }
  if (Object.keys(raw).length > WAITS_MAX) err(`waits は ${WAITS_MAX} 個までです`)
  const out: Record<string, TypeWait> = {}
  for (const [name, v] of Object.entries(raw)) {
    const where = `waits の「${name}」`
    if (!NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(v) || Object.keys(v).some(k => !['state', 'after', 'notify', 'say', 'every'].includes(k))) { err(`${where}は { state, after, notify, say } の形で書いてください（くり返すなら every も）`); continue }
    const { state, notify, say } = v
    if (typeof state !== 'string' || !type.states.includes(state) || type.final.includes(state) || type.proposalStates?.includes(state)) {
      err(`${where}: state は states のうち、終わり（final）でも案（proposal_states）でもない状態です`); continue
    }
    if (!type.stateLabels || !Object.prototype.hasOwnProperty.call(type.stateLabels, state)) { err(`${where}: 状態「${state}」の名前を state_labels に書いてください（知らせの文に出ます）`); continue }
    const after = parseAfter(v.after)
    if (!after) { err(`${where}: after は { working_hours: 1〜${WAIT_HOURS_MAX} } か { business_days: 1〜${WAIT_DAYS_MAX} } です（働く時間・営業日で数えます）。日付の欄を過ぎてからなら { past: 日付の欄, business_days: 1〜${WAIT_DAYS_MAX} }`); continue }
    const from = waitDateField({ after })
    const dated = from === null ? null : Object.prototype.hasOwnProperty.call(type.fields, from) ? type.fields[from] : undefined
    if (from !== null && (dated?.kind !== 'date' || dated.source !== 'server')) { err(`${where}: after の past は、この型の日付の欄（kind: date, source: server）の名前です`); continue }
    if (v.every !== undefined && v.every !== 'business_day') { err(`${where}: every は business_day だけです（営業日ごとに1回）。1度だけなら書きません`); continue }
    const people = Array.isArray(notify) ? notify : []
    const known = (n: unknown): n is string => typeof n === 'string' && Object.prototype.hasOwnProperty.call(type.fields, n) && type.fields[n].kind === 'person' && type.fields[n].source === 'server'
    if (people.length === 0 || !people.every(known)) { err(`${where}: notify は、この型の人の欄（kind: person, source: server）の名前の並びです`); continue }
    if (typeof say !== 'string' || say.trim() === '' || say.length > WAIT_SAY_MAX || NOT_ONE_LINE_RE.test(say)) { err(`${where}: say に、何を待っているかを ${WAIT_SAY_MAX} 文字までの1行で書いてください`); continue }
    out[name] = { state, after, notify: [...new Set(people)], say: say.trim(), ...(v.every ? { every: 'business_day' as const } : {}) }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** `local` itself in working hours, else when they next begin (so what came in later never passes earlier). */
function workingFrom(local: string, companyHolidays: Iterable<string>): string {
  const day = local.slice(0, 10)
  if (inWorkingHours(local, companyHolidays)) return local
  const today = isBusinessDay(day, companyHolidays) && local.slice(11, 16) < WORKING_HOURS.from
  return `${today ? day : addBusinessDays(day, 1, companyHolidays)}T${WORKING_HOURS.from}`
}

/** When a record entered the state it is in (company time), and the day its wait's date field holds (null: none, or not a day). */
export interface WaitFrom { entered: string; due: string | null }

/** Whether a wait that began so has passed at `now` (company time). Telling anyone waits for working hours besides. */
export function waitPassed(after: WaitAfter, from: WaitFrom, now: string, companyHolidays: Iterable<string> = []): boolean {
  if (now < from.entered) return false
  if ('workingHours' in after) return workingMinutesBetween(from.entered, now, companyHolidays) >= after.workingHours * 60
  if (after.past === undefined) return businessDaysAfter(workingFrom(from.entered, companyHolidays), after.businessDays, companyHolidays) <= now
  return from.due !== null && `${addBusinessDays(from.due, after.businessDays, companyHolidays)}T${WORKING_HOURS.from}` <= now
}

/** The day a date field's value holds, or null. */
export const waitDay = (value: unknown): string | null => { const d = typeof value === 'string' ? value.slice(0, 10) : ''; return isCalendarDate(d) ? d : null }
/** The oldest day (of the entry, or of the date it is counted from) still told of on `today`. */
export const waitOldestDay = (today: string): string => addDays(today, -WAIT_LOOK_BACK_DAYS)

/**
 * A wait of a record in `state` that is to be told of at `now` (company time), or null: the state left, not passed yet, too
 * long ago, or out of working hours. `values`: the record's fields. What the server's clock and the practice company both ask.
 */
export function waitStands(
  wait: TypeWait, on: { state: string | null; entered: string; values: Readonly<Record<string, unknown>> }, now: string, companyHolidays: Iterable<string> = [],
): WaitFrom | null {
  if (on.state !== wait.state || !inWorkingHours(now, companyHolidays)) return null
  const field = waitDateField(wait)
  const from = { entered: on.entered, due: field === null ? null : waitDay(on.values[field]) }
  const counted = field === null ? on.entered.slice(0, 10) : from.due
  if (counted === null || counted < waitOldestDay(now.slice(0, 10))) return null
  return waitPassed(wait.after, from, wait.every ? `${now.slice(0, 10)}T${WORKING_HOURS.from}` : now, companyHolidays) ? from : null
}

/**
 * One round of a wait: this record, this entry into the state, this wait of the type — and, counted from a date, that day.
 * Told once per person by it (the notices' unique key); whatever else is one day done when a wait passes is done once per
 * the same round.
 */
export interface WaitRound { recordId: string; enteredVersion: number; wait: string; due?: string | null }

const KEY = 'state_waiting'
export const waitRoundKey = (r: WaitRound): string => `${KEY}:${r.recordId}:${r.enteredVersion}:${r.wait}${r.due ? `:${r.due}` : ''}`
/** The wait's name in a round's key, with the day it was counted from; null: not a round's. */
export function waitOfRoundKey(key: string | null): { wait: string; due: string | null } | null {
  const p = key?.split(':') ?? []
  return (p.length === 4 || p.length === 5) && p[0] === KEY ? { wait: p[3], due: p[4] ?? null } : null
}

const DAILY = 'state_waiting_day'
/** The one notice of a business day, per person, of all that stands passed under `every`. */
export const waitsOfDayKey = (day: string): string => `${DAILY}:${day}`
/** That day, or null. */
export const dayOfWaitsKey = (key: string | null): string | null => { const p = key?.split(':') ?? []; return p.length === 2 && p[0] === DAILY ? p[1] : null }

/**
 * What a notice of one record was counted from: `moved`, the record holds another day now. A day's notice (`waitsOfDayKey`)
 * holds no wait's name: it is the one that repeats in `state`, by the day the record holds.
 */
export function waitOfNotice(
  key: string | null, def: Pick<TypeDefinition, 'waits'> | undefined, state: string | null, values: Readonly<Record<string, unknown>>,
): { wait: string; due: string | null; moved: boolean } | null {
  const round = waitOfRoundKey(key)
  const day = dayOfWaitsKey(key)
  const waits = Object.entries(def?.waits ?? {})
  const [name, wait] = (round ? waits.find(([n]) => n === round.wait) : day !== null ? waits.find(([, w]) => w.every && w.state === state) : undefined) ?? []
  const field = wait ? waitDateField(wait) : null
  const now = field === null ? null : waitDay(values[field])
  if (round) return { ...round, moved: round.due !== null && field !== null && now !== round.due }
  if (day === null || name === undefined) return null
  const over = now !== null && now < day
  return { wait: name, due: over ? now : null, moved: field !== null && !over }
}

const BEFORE = 'state_waiting_before'
/**
 * The one notice, per person, of the records whose wait had passed already when the type began to have it (`version`):
 * never one notice each. Waits a type gained in one version share it.
 */
export const waitsBeforeKey = (type: string, version: number): string => `${BEFORE}:${type}:${version}`
export const isWaitsBeforeKey = (key: string | null): boolean => key?.split(':')[0] === BEFORE

/** What a notice is written of: `count` records, `recordId` the first of them. */
export interface WaitTelling { userId: string; recordId: string; enteredVersion: number; key: string; count: number }
export interface PassedRound {
  round: WaitRound
  type: string
  every: boolean
  /** The type's version that brought this wait, when it had passed already by then (null: it passed while the type had it). */
  before: number | null
}

/**
 * Who is told what, of the rounds that stand passed on `day`. `told` answers a round's own notices; what is told as one
 * (a day's, or what had passed before the wait began) is answered by `together`, once every round was given.
 * `people`: only those who may be told of that very record.
 */
export function waitTellings(day: string) {
  const groups = new Map<string, WaitTelling & { ids: Set<string> }>()
  return {
    told(p: PassedRound, people: readonly string[]): WaitTelling[] {
      const { recordId, enteredVersion } = p.round
      if (!p.every && p.before === null) return people.map(userId => ({ userId, recordId, enteredVersion, key: waitRoundKey(p.round), count: 1 }))
      // A wait that repeats needs no notice of its own for what had passed before it: the day's says how many.
      const key = p.every ? waitsOfDayKey(day) : waitsBeforeKey(p.type, p.before as number)
      for (const userId of people) {
        const of = groups.get(`${userId}\n${key}`) ?? { userId, recordId, enteredVersion, key, count: 0, ids: new Set<string>() }
        groups.set(`${userId}\n${key}`, of)
        of.count = of.ids.add(recordId).size
      }
      return []
    },
    together: (): WaitTelling[] => [...groups.values()].map(({ ids: _, ...telling }) => telling),
  }
}

export const waitStateLabel = (def: Pick<TypeDefinition, 'stateLabels'> | undefined, state: string | null): string | null =>
  (state !== null && def?.stateLabels && Object.prototype.hasOwnProperty.call(def.stateLabels, state) ? def.stateLabels[state] : null)

/** `2026-12-24` → 12月24日. */
const dayText = (day: string) => `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`

/**
 * What a passed wait says. `since`: when it entered the state, as shown (left out where only the title may go).
 * `standing`: still in that state. `due`: the day it was counted from; `moved`: the record holds another day now. A wait
 * the type no longer has says its state only.
 */
export function waitText(
  title: string, def: Pick<TypeDefinition, 'stateLabels' | 'waits' | 'fields'> | undefined, wait: string | null,
  now: { state: string | null; since?: string; standing: boolean; due?: string | null; moved?: boolean },
): string {
  const label = waitStateLabel(def, now.state)
  const t = `「${title}」は、`
  if (!now.standing) return `${t}しばらく${label ? `「${label}」` : '同じところ'}で止まっていましたが、そのあと動きました`
  const own = wait !== null && def?.waits && Object.prototype.hasOwnProperty.call(def.waits, wait) ? def.waits[wait] : null
  const say = own?.say
  const field = own ? waitDateField(own) : null
  const date = `${(field !== null && def?.fields[field]?.label) || '日付'}${now.due ? `（${dayText(now.due)}）` : ''}`
  if (now.moved) return `${t}${date}を過ぎていましたが、そのあと日付が変わりました`
  if (now.due) {
    return `${t}${date}を過ぎましたが、${label ? `「${label}」の` : '同じところで止まった'}ままです${say ? `。${say}` : ''}`
  }
  return `${t}${now.since ? `${now.since} から` : ''}${label ? `「${label}」の` : '同じところで止まった'}ままです${say ? `。${say}` : ''}`
}

/** What `waitsBeforeKey`'s notice says of its `count` (two or more) records, one of them by its title. */
export const waitsBeforeText = (title: string, typeLabel: string | undefined, count: number): string =>
  `「${title}」など、知らせを始めた時点でもう時間が過ぎていた${typeLabel ? `「${typeLabel}」` : '記録'}が${count}件あります`

/** What a day's one notice (`waitsOfDayKey`) says of its `count` (two or more) records, one of them by its title. */
export const waitsOfDayText = (title: string, count: number): string => `「${title}」など、待ったまま止まっている記録が${count}件あります（朝の時点）`
