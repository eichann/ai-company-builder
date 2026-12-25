/**
 * What a look leaves behind (`.acb-kit/look.json`, not in git): which pictures were seen, by their hash, with the kinds
 * said of each, how often the screens were put right, and how often each kind was said in all. Never a word of a screen or
 * of an answer. Lost or unreadable, it is only looked at once more.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isKind, type Kind } from './standard'

/** `null`: told what the machine saw, not looked at by the AI yet. */
export interface Screens { fixes: number; seen: Record<string, Kind[] | null> }
export interface LookRecord { plugins: Record<string, Screens>; said: Partial<Record<Kind, number>> }

const obj = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {})
export function readRecord(file: string): LookRecord {
  let raw: Record<string, unknown> = {}
  try { raw = obj(JSON.parse(readFileSync(file, 'utf8'))) } catch { /* none yet */ }
  return {
    plugins: Object.fromEntries(Object.entries(obj(raw.plugins)).map(([name, p]) => {
      const { fixes, seen } = obj(p)
      return [name, { fixes: Number.isInteger(fixes) ? fixes as number : 0, seen: Object.fromEntries(Object.entries(obj(seen)).filter((e): e is [string, Kind[] | null] => e[1] === null || (Array.isArray(e[1]) && e[1].every(isKind)))) }]
    })),
    said: Object.fromEntries(Object.entries(obj(raw.said)).filter(([k, n]) => isKind(k) && Number.isInteger(n))),
  }
}
export function writeRecord(file: string, record: LookRecord): void {
  mkdirSync(dirname(file), { recursive: true })
  const next = `${file}.${process.pid}`
  writeFileSync(next, `${JSON.stringify(record, null, 1)}\n`)
  renameSync(next, file)
}
