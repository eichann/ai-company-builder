/**
 * The strict reading of a stored shape (jobs, their triggers): a plain object, an integer in a range, exactly these keys, a
 * list of distinct allowed words. Problems are codes (`<where>.UNKNOWN_KEY`, `<where>.<key>.MISSING`), never text.
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */
export type Obj = Record<string, unknown>
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
export const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

export function keysExactly(o: Obj, required: readonly string[], where: string, problems: string[]): boolean {
  const extra = Object.keys(o).filter(k => !required.includes(k))
  const missing = required.filter(k => !Object.prototype.hasOwnProperty.call(o, k))
  if (extra.length > 0) problems.push(`${where}.UNKNOWN_KEY`)
  for (const k of missing) problems.push(`${where}.${k}.MISSING`)
  return extra.length === 0 && missing.length === 0
}

export function uniqueStrings(v: unknown, allowed: (s: string) => boolean, max: number): string[] | null {
  if (!Array.isArray(v) || v.length > max) return null
  if (!v.every(s => typeof s === 'string' && allowed(s))) return null
  if (new Set(v).size !== v.length) return null
  return [...(v as string[])]
}
