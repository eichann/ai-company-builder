/**
 * How long a record of a type may stay in one state before someone is told (YAML `waits`, design 2026-12-25): an
 * application nobody answered, a lent item nobody brought back.
 *
 * ```yaml
 * waits:
 *   no_answer: { state: applying, after: { working_hours: 4 }, notify: [requested_by], say: 承認する人の返事を待っています }
 * ```
 *
 * - The wait begins when the record enters `state` (the ledger entry the server wrote) and is over once it leaves.
 *   Nothing is stored for a wait: it is worked out from the ledger, so a type that drops one leaves nothing behind.
 * - `after` counts working time only (`business-days.ts`), and a wait is looked at only in working hours: nobody is
 *   told at night or on a day off, and a server that was down tells it once when it is back.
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
import { addBusinessDays, businessDaysAfter, inWorkingHours, isBusinessDay, workingMinutesBetween, WORKING_HOURS } from './business-days'
import type { TypeDefinition } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'

/** Exactly one of the two. */
export type WaitAfter = { workingHours: number } | { businessDays: number }
export interface TypeWait { state: string; after: WaitAfter; notify: string[]; say: string }

export const WAITS_MAX = 10
export const WAIT_SAY_MAX = 100
export const WAIT_HOURS_MAX = 90
export const WAIT_DAYS_MAX = 20
/**
 * A state entered longer ago than this is not told of any more: a wait added to a type with years of records does not
 * tell them all at once. It stays under the days a notice is kept (`NOTIFICATION_KEEP_DAYS`): the notice is the record
 * of having told, so a wait is never told again after its notice was forgotten.
 */
export const WAIT_LOOK_BACK_DAYS = 60

const NAME_RE = /^[a-z][a-z0-9_]{0,39}$/
// eslint-disable-next-line no-control-regex
const NOT_ONE_LINE_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/

const whole = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max

function parseAfter(raw: YamlValue | undefined): WaitAfter | null {
  if (!isYamlMap(raw) || Object.keys(raw).length !== 1) return null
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
    if (!isYamlMap(v) || Object.keys(v).some(k => !['state', 'after', 'notify', 'say'].includes(k))) { err(`${where}は { state, after, notify, say } の形で書いてください`); continue }
    const { state, notify, say } = v
    if (typeof state !== 'string' || !type.states.includes(state) || type.final.includes(state) || type.proposalStates?.includes(state)) {
      err(`${where}: state は states のうち、終わり（final）でも案（proposal_states）でもない状態です`); continue
    }
    if (!type.stateLabels || !Object.prototype.hasOwnProperty.call(type.stateLabels, state)) { err(`${where}: 状態「${state}」の名前を state_labels に書いてください（知らせの文に出ます）`); continue }
    const after = parseAfter(v.after)
    if (!after) { err(`${where}: after は { working_hours: 1〜${WAIT_HOURS_MAX} } か { business_days: 1〜${WAIT_DAYS_MAX} } のどちらかです（働く時間・営業日で数えます）`); continue }
    const people = Array.isArray(notify) ? notify : []
    const known = (n: unknown): n is string => typeof n === 'string' && Object.prototype.hasOwnProperty.call(type.fields, n) && type.fields[n].kind === 'person' && type.fields[n].source === 'server'
    if (people.length === 0 || !people.every(known)) { err(`${where}: notify は、この型の人の欄（kind: person, source: server）の名前の並びです`); continue }
    if (typeof say !== 'string' || say.trim() === '' || say.length > WAIT_SAY_MAX || NOT_ONE_LINE_RE.test(say)) { err(`${where}: say に、何を待っているかを ${WAIT_SAY_MAX} 文字までの1行で書いてください`); continue }
    out[name] = { state, after, notify: [...new Set(people)], say: say.trim() }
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

/** Whether a wait that began at `since` has passed at `now` (both company time). Telling anyone waits for working hours besides. */
export function waitPassed(after: WaitAfter, since: string, now: string, companyHolidays: Iterable<string> = []): boolean {
  if (now < since) return false
  return 'workingHours' in after
    ? workingMinutesBetween(since, now, companyHolidays) >= after.workingHours * 60
    : businessDaysAfter(workingFrom(since, companyHolidays), after.businessDays, companyHolidays) <= now
}

/**
 * One round of a wait: this record, this entry into the state, this wait of the type. Told once per person by it (the
 * notices' unique key); whatever else is one day done when a wait passes is done once per the same round.
 */
export interface WaitRound { recordId: string; enteredVersion: number; wait: string }

const KEY = 'state_waiting'
export const waitRoundKey = (r: WaitRound): string => `${KEY}:${r.recordId}:${r.enteredVersion}:${r.wait}`
/** The wait's name in a round's key, or null. */
export const waitOfRoundKey = (key: string | null): string | null => { const p = key?.split(':') ?? []; return p.length === 4 && p[0] === KEY ? p[3] : null }

const BEFORE = 'state_waiting_before'
/**
 * The one notice, per person, of the records whose wait had passed already when the type began to have it (`version`):
 * never one notice each. Waits a type gained in one version share it.
 */
export const waitsBeforeKey = (type: string, version: number): string => `${BEFORE}:${type}:${version}`
export const isWaitsBeforeKey = (key: string | null): boolean => key?.split(':')[0] === BEFORE

export const waitStateLabel = (def: Pick<TypeDefinition, 'stateLabels'> | undefined, state: string | null): string | null =>
  (state !== null && def?.stateLabels && Object.prototype.hasOwnProperty.call(def.stateLabels, state) ? def.stateLabels[state] : null)

/**
 * What a passed wait says. `since`: when it entered the state, as shown (left out where only the title may go).
 * `standing`: still in that state. A wait the type no longer has says its state only.
 */
export function waitText(
  title: string, def: Pick<TypeDefinition, 'stateLabels' | 'waits'> | undefined, wait: string | null, now: { state: string | null; since?: string; standing: boolean },
): string {
  const label = waitStateLabel(def, now.state)
  const t = `「${title}」は、`
  if (!now.standing) return `${t}しばらく${label ? `「${label}」` : '同じところ'}で止まっていましたが、そのあと動きました`
  const say = wait !== null && def?.waits && Object.prototype.hasOwnProperty.call(def.waits, wait) ? def.waits[wait].say : null
  return `${t}${now.since ? `${now.since} から` : ''}${label ? `「${label}」の` : '同じところで止まった'}ままです${say ? `。${say}` : ''}`
}

/** What `waitsBeforeKey`'s notice says of its `count` (two or more) records, one of them by its title. */
export const waitsBeforeText = (title: string, typeLabel: string | undefined, count: number): string =>
  `「${title}」など、知らせを始めた時点でもう時間が過ぎていた${typeLabel ? `「${typeLabel}」` : '記録'}が${count}件あります`
