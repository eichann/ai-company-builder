/**
 * Whether a judge may be used, from what it answered to the pictures (screens.ts). An AI answers differently each time, so
 * every picture is shown `TIMES` times and counted. The lines were written down before the first try (2026-12-25).
 */
import type { Kind } from '../standard'
import { SCREENS, type Screen } from './screens'

export const TIMES = 3
export const LINES = {
  /** Of the pictures with a fault, how often it is said (any of its kinds). */
  caught: 0.8,
  /** Of the pictures as they should be, how often anything at all is said. */
  flagged: 0.2,
  /** How likely the difference between a faulty screen and the same without it is by luck alone (sign test over pairs). */
  luck: 0.05,
} as const
/** The case that was really sent back: said at least twice of three on the picture before, at most once on the one after. */
export const SENT_BACK = 'card-1225-before'

/** Per picture, the kinds left each time it was shown. No words of any answer. */
export type Seen = Record<string, Kind[][]>
export interface Score { caught: [number, number]; flagged: [number, number]; luck: number; missed: string[]; over: string[]; sentBack: [number, number]; fit: boolean }

const says = (times: Kind[][] | undefined, kinds: readonly Kind[]) => (times ?? []).filter(t => t.some(k => kinds.includes(k))).length
const choose = (n: number, k: number): number => (k === 0 ? 1 : choose(n, k - 1) * (n - k + 1) / k)

export function score(seen: Seen, screens: readonly Screen[] = SCREENS): Score {
  const faulty = screens.flatMap(s => (s.fault ? [{ id: s.id, ...s.fault }] : []))
  const fine = screens.filter(s => !s.fault)
  // A picture not shown as often as asked is not a result.
  const whole = screens.every(s => seen[s.id]?.length === TIMES)
  const pairs = faulty.map(f => ({ id: f.id, bad: says(seen[f.id], f.kinds), good: says(seen[f.without], f.kinds) }))
  const most = (n: number) => n * 2 > TIMES
  const right = pairs.filter(p => most(p.bad) && !most(p.good)).length
  const wrong = pairs.filter(p => !most(p.bad) && most(p.good)).length
  let luck = 0
  for (let k = right; k <= right + wrong; k++) luck += choose(right + wrong, k) / 2 ** (right + wrong)
  const caught: [number, number] = [pairs.reduce((n, p) => n + p.bad, 0), faulty.length * TIMES]
  const flagged: [number, number] = [fine.reduce((n, s) => n + (seen[s.id] ?? []).filter(t => t.length > 0).length, 0), fine.length * TIMES]
  const back = pairs.find(p => p.id === SENT_BACK)
  const sentBack: [number, number] = [back?.bad ?? 0, back?.good ?? TIMES]
  return {
    caught, flagged, luck, sentBack,
    missed: pairs.filter(p => !most(p.bad)).map(p => p.id),
    over: fine.filter(s => most((seen[s.id] ?? []).filter(t => t.length > 0).length)).map(s => s.id),
    fit: whole && caught[0] >= LINES.caught * caught[1] && flagged[0] <= LINES.flagged * flagged[1] && luck < LINES.luck && sentBack[0] >= 2 && sentBack[1] <= 1,
  }
}

/**
 * The faults said more or less often than in another try of the same pictures, and how far luck alone would move that
 * (95%): the 2×TIMES answers of a picture split in two in every way, over all pictures.
 */
export function differs(now: Seen, before: Seen, screens: readonly Screen[] = SCREENS): { by: number; chance: number } {
  let spread = new Map([[0, 1]])
  let by = 0
  for (const s of screens) {
    if (!s.fault || now[s.id]?.length !== TIMES || before[s.id]?.length !== TIMES) continue
    const [a, b] = [says(now[s.id], s.fault.kinds), says(before[s.id], s.fault.kinds)]
    by += a - b
    const next = new Map<number, number>()
    for (const [d, p] of spread) for (let x = Math.max(0, a + b - TIMES); x <= Math.min(TIMES, a + b); x++) {
      const at = d + 2 * x - (a + b)
      next.set(at, (next.get(at) ?? 0) + p * choose(a + b, x) * choose(2 * TIMES - a - b, TIMES - x) / choose(2 * TIMES, TIMES))
    }
    spread = next
  }
  let chance = 0
  while ([...spread].reduce((n, [d, p]) => n + (Math.abs(d) > chance ? p : 0), 0) > 0.05) chance++
  return { by, chance }
}
