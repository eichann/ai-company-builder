/**
 * The look at a plugin's screens just before people see them (`acb-kit look`; `finish`, `export-demo` and `go-live` end
 * with it). It tells and never stops: whatever happens here, the command that asked goes on.
 *
 * First what a machine can measure (screen-look.ts), told before the AI is asked; then two AIs in turn (judge.ts) on each
 * picture not seen before. The one who makes the screen is asked to put it right twice at most; what is said after
 * that is handed on as what is left. When it could not look, it says so (「確かめていません」), and never that all is well.
 */
import { createHash } from 'node:crypto'
import { markOf, lookAt, type Finding, type Judge } from './judge'
import { KINDS, type Kind } from './standard'
import type { LookRecord } from './record'

/** One place the app shows the plugin, on the sample company. `notes`: what the machine measured on it. */
export interface Picture { title: string; png: Buffer; notes: string[] }
export interface Looked { lines: string[]; record: LookRecord }

export const MOST_FIXES = 2
/** At once: more would slow the PC down that the person is working on. */
const TOGETHER = 2
/** A plugin with more places than this is looked at in part, and says so (each picture costs). */
export const MOST_PICTURES = 12

const NOT_LOOKED = '・ 見た目は確かめていません'
export const notLooked = (why: string): string => `${NOT_LOOKED}（${why}）。人に見せる前に、写真を自分で見てください`

/** Screens told to put right: how many times that is still asked. */
const again = (fixes: number) => `直してから、もう一度同じ命令で確かめてください（直すのは、あと ${MOST_FIXES - fixes} 回まで）。直さない理由がある所は、そのままで構いません`

export async function look(name: string, pictures: readonly Picture[], judge: Judge, record: LookRecord): Promise<Looked> {
  const before = record.plugins[name] ?? { fixes: 0, seen: {} }
  const keyOf = (p: Picture) => createHash('sha256').update(markOf(judge)).update(p.png).digest('hex').slice(0, 16)
  const all = pictures.slice(0, MOST_PICTURES).map(p => ({ ...p, key: keyOf(p) }))
  const left = pictures.length - all.length
  const part = left > 0 ? [`・ 画面が多いので、${pictures.length}枚のうち ${left}枚は見ていません`] : []
  const keep = (fixes: number, seen: Record<string, Kind[] | null>, said = record.said): LookRecord => ({ plugins: { ...record.plugins, [name]: { fixes, seen } }, said })

  // The machine's first. Told once for the same picture: left as it is, the writer has a reason, and the AI looks.
  const told = all.filter(p => p.notes.length > 0 && !(p.key in before.seen))
  if (told.length > 0 && before.fixes < MOST_FIXES) {
    return {
      lines: [
        ...told.flatMap(p => p.notes.map(n => `! 見た目: ${p.title}: ${n}`)),
        notLooked('先に、機械で分かる上の所を直します'), `  ${again(before.fixes)}`, ...part,
      ],
      record: keep(before.fixes + 1, { ...before.seen, ...Object.fromEntries(told.map(p => [p.key, null])) }),
    }
  }

  const fresh = all.filter(p => !before.seen[p.key])
  const found = new Map<string, Finding[]>()
  const failed = new Set<string>()
  const jobs = [...new Map(fresh.map(p => [p.key, p])).values()]
  await Promise.all(Array.from({ length: TOGETHER }, async () => {
    for (let p = jobs.shift(); p; p = jobs.shift()) {
      try { found.set(p.key, await lookAt(judge, p.png)) } catch (err) { failed.add(err instanceof Error ? err.message : String(err)); jobs.length = 0 }
    }
  }))
  // Only the pictures as they are now are kept: the ones before a fix are of no use.
  const seen = Object.fromEntries(all.flatMap(p => (found.has(p.key) ? [[p.key, [...new Set(found.get(p.key)!.map(f => f.kind))]]] : p.key in before.seen ? [[p.key, before.seen[p.key]]] : [])))
  const said = { ...record.said }
  for (const f of [...found.values()].flat()) said[f.kind] = (said[f.kind] ?? 0) + 1

  const lines = all.flatMap(p => {
    const now = found.get(p.key)
    if (now) return now.map(f => `! 見た目: ${p.title}: ${KINDS[f.kind]}。${f.where} → ${f.fix}`)
    // Seen before: what was said then is not kept, its kinds are.
    return (before.seen[p.key] ?? []).map(k => `! 見た目: ${p.title}: ${KINDS[k]}（前に見た時と同じ画面です）`)
  })
  // Not looked at to the end: said as such, and no fix is counted.
  if (failed.size > 0) {
    const done = all.filter(p => p.key in seen && seen[p.key] !== null).length
    return { lines: [...lines, notLooked(`${done > 0 ? `${all.length}枚のうち ${all.length - done}枚。` : ''}${[...failed].join('。')}`), ...part], record: keep(before.fixes, seen, said) }
  }
  if (lines.length === 0) return { lines: [`○ 見た目: 別の AI（${judge.name}）が画面 ${all.length}枚の絵を見て、直す所は見つかりませんでした`, ...part], record: keep(0, seen, said) }
  if (found.size === 0) return { lines: [...lines, '  前に見た時から変わっていません。残っている所として、見せる人に伝えてください', ...part], record: keep(before.fixes, seen, said) }
  const last = before.fixes >= MOST_FIXES
  return {
    lines: [...lines, last ? `  ${MOST_FIXES}回直したので、ここまでです。上は「残っている所」として、見せる人に伝えてください` : `  ${again(before.fixes)}`, ...part],
    record: keep(last ? 0 : before.fixes + 1, seen, said),
  }
}
