// これを外すと起きる事故：OK を省く範囲が型の宣言の外まで広がり、上の人が見ていない値引きや金額が OK なしで決まる
/**
 * 「OK を省く」 (design 「承認から自動へ」 12/23): a person who gives a type rule's OK (`ok_by`) may let the writes inside a
 * range of its `skippable` go through without it, reported afterwards and undone in one press. Pure: the one copy of
 *
 * - the range a person chooses (`OkRange`), and whether it lies inside the rule's `skippable.up_to` (`rangeWithin`) —
 *   asked when it is saved and again at every write, so a plugin that narrows its declaration narrows every waiver;
 * - whether a record's values are inside a range (`inRange`);
 * - what a waiver is bound to (`waiverRuleSource`): the rule and the definitions of the fields it reads, so a change of
 *   either lets the waiver lapse;
 * - when to ask (`waiverCandidate`): a deterministic count over past OKs of the rule. It is a signal to ask the person,
 *   never evidence that skipping is safe: the card shows the facts and the person chooses.
 *
 * Who may give a waiver, and where it applies, is the server's (services/ok-waivers.ts): only within the authority of the
 * one who gave it, judged again at every write.
 */
import { holds, isScalar, type Scalar } from './comparisons'
import { canonicalJson } from './fixed-content'
import type { FieldDef } from './record-types'
import type { RuleWhen, TypeRule } from './type-rules'

/** A chosen range: one bound per field of the rule's `up_to` (`lte` / `lt` on numbers and dates, `in` on a choice). */
export type OkRange = RuleWhen[]

/** When to ask (owner decision 2026-12-23): at least this many OKs, over at least this many days, each watched this long. */
export const WAIVER_ASK = { minOks: 8, minSpanDays: 14, watchDays: 7 } as const
/** A waiver stops by itself when this many of its writes were taken back within this many days (owner decision 2026-12-23). */
export const WAIVER_STOP = { undos: 2, days: 7 } as const
/** After 「今のままにする」, not asked again for this long (or until the count has doubled). */
export const WAIVER_DECLINE_DAYS = 30

const DAY_MS = 86_400_000
const own = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const valueOf = (values: Readonly<Record<string, unknown>>, field: string): Scalar => {
  const v = own(values, field)
  return !isScalar(v) || (typeof v === 'string' && v.trim() === '') ? null : v
}

/** Whether `inner` lets through nothing `outer` does not: an upper bound no higher, a list no longer. */
function boundWithin(inner: RuleWhen, outer: RuleWhen): boolean {
  if (inner.field !== outer.field) return false
  if (outer.op === 'in') return inner.op === 'in' && Array.isArray(inner.value) && Array.isArray(outer.value) && inner.value.every(v => (outer.value as Scalar[]).includes(v))
  if ((inner.op !== 'lte' && inner.op !== 'lt') || Array.isArray(inner.value) || Array.isArray(outer.value) || typeof inner.value !== typeof outer.value || inner.value === null || outer.value === null) return false
  const [a, b] = [inner.value as number | string, outer.value as number | string]
  // lt b admits everything below b; lte b admits b too.
  return a < b || (a === b && (inner.op === 'lt' || outer.op === 'lte'))
}

/**
 * Whether a chosen range lies inside the rule's `skippable.up_to`: every field of `up_to` is bounded, each bound inside
 * the declared one, and nothing else. A rule without `skippable` admits no range.
 */
export function rangeWithin(range: OkRange, rule: Pick<TypeRule, 'skippable'>): boolean {
  const upTo = rule.skippable?.upTo
  if (!upTo || range.length === 0) return false
  if (!range.every(r => upTo.some(u => u.field === r.field))) return false
  return upTo.every(u => range.some(r => boundWithin(r, u)))
}

/** Whether these values are inside the range: every bound holds (an empty value holds none). */
export const inRange = (range: OkRange, values: Readonly<Record<string, unknown>>): boolean =>
  range.length > 0 && range.every(r => holds(r, valueOf(values, r.field)))

/**
 * What a waiver is bound to, as one canonical text (the server hashes it): the rule as written — `skippable` left out,
 * so a waiver survives a change of its numbers alone (`rangeWithin` and `per_day` read them fresh at every write) — and
 * the definition of every field the rule reads (its kind, choices and whether it is money).
 */
export function waiverRuleSource(rule: TypeRule, fields: Readonly<Record<string, FieldDef>>): string {
  const { skippable, ...asWritten } = rule
  const names = [...new Set([...rule.when, ...rule.need, ...(skippable?.upTo ?? [])].map(c => c.field))].sort()
  const defs = Object.fromEntries(names.map(n => {
    const f = own(fields, n)
    return [n, f ? { kind: f.kind, options: f.options ?? null, money: f.money === true } : null]
  }))
  return canonicalJson({ rule: asWritten, fields: defs })
}

/** One past OK request of the rule, as the server read it (services/ok-waivers.ts). */
export interface WaiverSample {
  recordId: string
  requestedBy: string
  /** When it was decided (ISO). */
  decidedAt: string
  /** `approved`: OK given; `sent_back`: refused. */
  outcome: 'approved' | 'sent_back'
  /** The values the approved write left, for the range's fields. */
  values: Readonly<Record<string, Scalar>>
  /** A person changed a field of the rule or moved the state back within `watchDays` after, or the write was undone. */
  correctedAfter: boolean
  /** The company day it was decided on (for the most in a day). */
  day: string
}

/** What the card says and proposes. */
export interface WaiverCandidate {
  count: number
  firstAt: string
  lastAt: string
  /** How many people asked. */
  requesters: number
  /** The proposed range: the highest value OK'd for each field (never rounded up), inside `up_to`. */
  range: OkRange
  /** The most OKs on one company day (never doubled), inside `per_day`. */
  perDay: number
}

/**
 * Whether to ask, and with what: the OKs since the last refusal or correction, one per record (its latest), each decided
 * at least `watchDays` before `now`; at least `minOks` of them over at least `minSpanDays`. Null: do not ask.
 */
export function waiverCandidate(samples: readonly WaiverSample[], now: string, rule: Pick<TypeRule, 'skippable'>): WaiverCandidate | null {
  const upTo = rule.skippable?.upTo
  if (!upTo || !rule.skippable) return null
  const nowMs = Date.parse(now)
  const sorted = [...samples].sort((a, b) => a.decidedAt.localeCompare(b.decidedAt))
  // Since the last refusal or correction, whenever it was (watched or not).
  const lastBad = sorted.map(s => s.outcome !== 'approved' || s.correctedAfter).lastIndexOf(true)
  // Each record's latest OK first, then only those watched long enough: an older OK never stands in for a newer one still watched.
  const latest = new Map<string, WaiverSample>()
  for (const s of sorted.slice(lastBad + 1)) latest.set(s.recordId, s)
  const oks = [...latest.values()].filter(s => nowMs - Date.parse(s.decidedAt) >= WAIVER_ASK.watchDays * DAY_MS)
    .sort((a, b) => a.decidedAt.localeCompare(b.decidedAt))
  if (oks.length < WAIVER_ASK.minOks) return null
  const firstAt = oks[0].decidedAt
  const lastAt = oks[oks.length - 1].decidedAt
  if (Date.parse(lastAt) - Date.parse(firstAt) < WAIVER_ASK.minSpanDays * DAY_MS) return null
  const range: OkRange = []
  for (const u of upTo) {
    const seen = oks.map(s => s.values[u.field] ?? null).filter((v): v is Scalar => v !== null)
    if (u.op === 'in') {
      const list = [...new Set(seen)].filter(v => (u.value as Scalar[]).includes(v))
      if (list.length === 0) return null
      range.push({ field: u.field, op: 'in', value: list })
      continue
    }
    const top = seen.filter(v => typeof v === typeof u.value).sort((a, b) => ((a as number | string) < (b as number | string) ? 1 : -1))[0]
    if (top === undefined) return null
    const bound: RuleWhen = { field: u.field, op: 'lte', value: top }
    range.push(boundWithin(bound, u) ? bound : u)
  }
  const perDayCount = new Map<string, number>()
  for (const s of oks) perDayCount.set(s.day, (perDayCount.get(s.day) ?? 0) + 1)
  const perDay = Math.min(Math.max(...perDayCount.values()), rule.skippable.perDay)
  return { count: oks.length, firstAt, lastAt, requesters: new Set(oks.map(s => s.requestedBy)).size, range, perDay }
}

/** A field a range bounds, as the words need it (shared/types/ok-waivers.ts `OkRangeField`). */
export interface RangeFieldWords { field: string; label: string; money: boolean; options?: ReadonlyArray<{ value: string; label: string }> }

/** One bound in people's words: 「割引 18 まで」「合計 2,400,000円まで」「種類 会社・個人」. */
export function boundWords(b: RuleWhen, f: RangeFieldWords | undefined): string {
  const label = f?.label ?? b.field
  if (b.op === 'in' && Array.isArray(b.value)) return `${label} ${b.value.map(v => f?.options?.find(o => o.value === v)?.label ?? String(v)).join('・')}`
  const v = Array.isArray(b.value) ? '' : typeof b.value === 'number' ? (f?.money ? `${b.value.toLocaleString('ja-JP')}円` : String(b.value)) : String(b.value ?? '')
  return `${label} ${v}${b.op === 'lt' ? '未満' : 'まで'}`
}

/** A range in people's words, bounds joined with 「・」. */
export const rangeWords = (range: OkRange, fields: readonly RangeFieldWords[]): string =>
  range.map(b => boundWords(b, fields.find(f => f.field === b.field))).join('・')
