/**
 * How a declaration compares a value with one it writes: `15`, `{ gt: 10, lte: 15 }`, `{ in: [a, b] }`. The one copy of
 * these words, for a compute's table (plugin-compute-declaration.ts) and a type's rules (type-rules.ts). No expressions:
 * the other side of a comparison is always written in the declaration.
 */
import { isYamlMap, type YamlValue } from './yaml-lite'

export const COMPARISON_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in'] as const
export type ComparisonOp = typeof COMPARISON_OPS[number]
export type Scalar = number | string | boolean | null
export interface Comparison { op: ComparisonOp; value: Scalar | Scalar[] }

/** Values in one `in`. */
export const IN_LIST_MAX = 100

export const isScalar = (v: unknown): v is Scalar => v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))

/** The comparisons written for `name`; several all hold (a range). What cannot be read is said to `err` and left out. */
export function parseComparisons(where: string, name: string, v: YamlValue, err: (m: string) => void): Comparison[] {
  if (!isYamlMap(v)) {
    if (isScalar(v)) return [{ op: 'eq', value: v }]
    err(`${where}の「${name}」は値か { gt: 15 } のような比べ方で書いてください`)
    return []
  }
  const ops = Object.keys(v)
  if (ops.length === 0 || !ops.every(o => (COMPARISON_OPS as readonly string[]).includes(o))) {
    err(`${where}の「${name}」の比べ方は ${COMPARISON_OPS.join(' / ')} です（範囲なら { gt: 10, lte: 15 } のように並べます）`)
    return []
  }
  const out: Comparison[] = []
  for (const op of ops as ComparisonOp[]) {
    const value = v[op]
    if (op === 'in') {
      if (!Array.isArray(value) || value.length === 0 || value.length > IN_LIST_MAX || !value.every(isScalar)) err(`${where}の「${name}」の in は値の並び（1〜${IN_LIST_MAX} 個）です`)
      else out.push({ op, value: value as Scalar[] })
    } else if (!isScalar(value)) err(`${where}の「${name}」の ${op} は1つの値です`)
    else out.push({ op, value })
  }
  return out
}

/** Whether `v` meets the comparison. An empty value meets none (not even `ne`). */
export function holds(cond: Comparison, v: Scalar): boolean {
  if (v === null) return false
  const w = cond.value
  switch (cond.op) {
    case 'eq': return v === w
    case 'ne': return v !== w
    case 'in': return Array.isArray(w) && w.includes(v)
    default: {
      if (Array.isArray(w) || w === null || typeof w !== typeof v || typeof v === 'boolean') return false
      const a = v as number | string
      const b = w as number | string
      return cond.op === 'gt' ? a > b : cond.op === 'gte' ? a >= b : cond.op === 'lt' ? a < b : a <= b
    }
  }
}
