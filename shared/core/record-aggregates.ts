/**
 * Counts and sums over records a caller reads (design 「業務の操作の口をひとつに」 PR ④: `records.count` /
 * `records.sum`), one copy for the server's door and the plugin kit's fake bridge.
 *
 * - The rows given are already what the caller may see, built from the fields handed to them: nothing else is read.
 * - Groups are by the value of one field (`by`); records without a value are one group of `null`. Groups come in a
 *   fixed order — most first, then by value — so the order tells nothing beyond the groups themselves.
 * - A sum adds the numbers of one field; an empty field is not counted. A money field (`money: true`) adds whole yen
 *   (`Yen`, shared/core/money.ts): a stored value that is not one, or a total past the safe integers, makes no total.
 * - When the rows are not all of them (the server's read budget ran out), there is no count or total: a partial
 *   number is never shown as the whole (`{ tooMany: true }`).
 */
import { parseYen } from './money'

type Value = string | number | boolean | null
interface Row { fields: Readonly<Record<string, Value>> }

export interface CountGroup { value: Value; count: number }
export type CountAnswer = { total: number; groups?: CountGroup[] } | { tooMany: true }
export interface SumGroup { value: Value; total: number; count: number }
export type SumAnswer = { total: number; count: number; groups?: SumGroup[] } | { tooMany: true }

const valueOf = (r: Row, field: string): Value => (Object.prototype.hasOwnProperty.call(r.fields, field) ? r.fields[field] ?? null : null)
/** A stable order of group values: null last, then by type and value. */
const byValue = (a: Value, b: Value): number => {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  if (typeof a !== typeof b) return typeof a < typeof b ? -1 : 1
  return a < b ? -1 : 1
}

function grouped<T extends { value: Value }>(rows: readonly Row[], by: string, make: (rows: Row[]) => Omit<T, 'value'> | null): T[] | null {
  const groups = new Map<Value, Row[]>()
  for (const r of rows) {
    const v = valueOf(r, by)
    const g = groups.get(v)
    if (g) g.push(r)
    else groups.set(v, [r])
  }
  const out: T[] = []
  for (const [value, rs] of groups) {
    const made = make(rs)
    if (made === null) return null
    out.push({ value, ...made } as T)
  }
  return out
}

/** How many rows, grouped by `by` when given. */
export function countRows(rows: readonly Row[], complete: boolean, by?: string): CountAnswer {
  if (!complete) return { tooMany: true }
  if (by === undefined) return { total: rows.length }
  const groups = grouped<CountGroup>(rows, by, rs => ({ count: rs.length })) ?? []
  groups.sort((a, b) => b.count - a.count || byValue(a.value, b.value))
  return { total: rows.length, groups }
}

function sumOf(rows: readonly Row[], field: string, money: boolean): { total: number; count: number } | null {
  let total = 0
  let count = 0
  for (const r of rows) {
    const v = valueOf(r, field)
    if (v === null) continue
    if (money) {
      if (parseYen(v) === null) return null
    } else if (typeof v !== 'number' || !Number.isFinite(v)) continue
    total += v as number
    count++
    // Checked at every step: a total past the safe integers is not exact even if later values bring it back.
    if (money ? !Number.isSafeInteger(total) : !Number.isFinite(total)) return null
  }
  return { total, count }
}

/** The total of the number field `field`, grouped by `by` when given. */
export function sumRows(rows: readonly Row[], complete: boolean, field: string, money: boolean, by?: string): SumAnswer {
  if (!complete) return { tooMany: true }
  const all = sumOf(rows, field, money)
  if (all === null) return { tooMany: true }
  if (by === undefined) return all
  const groups = grouped<SumGroup>(rows, by, rs => sumOf(rs, field, money))
  if (groups === null) return { tooMany: true }
  groups.sort((a, b) => b.total - a.total || byValue(a.value, b.value))
  return { ...all, groups }
}
