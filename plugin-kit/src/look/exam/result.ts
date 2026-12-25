/**
 * What each judge answered in its last exam, committed (result.json: kinds only). A judge asks for its result by its own
 * mark: another prompt, standard, model or set of pictures has no result yet, and a judge without one is not used.
 * The kit's colours and parts the pictures are drawn with are not in the mark: they are changed for other reasons, by people
 * who then could not merge without an AI at hand; the faults put in stay the same faults.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { markOf, type Judge } from '../judge'
import { KIT } from '../standard'
import { SCREENS } from './screens'
import { TIMES, score, type Seen } from './score'

export const RESULT = join(KIT, 'src', 'look', 'exam', 'result.json')
export interface Taken { mark: string; day: string; seen: Seen }
export const takenAll = (file = RESULT): Record<string, Taken> => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, Taken> : {})
export const examMark = (judge: Judge): string => createHash('sha256').update(JSON.stringify([markOf(judge), TIMES, SCREENS])).digest('hex').slice(0, 16)

/** Why this judge may not be used, or null. */
export function notFit(judge: Judge, all = takenAll()): string | null {
  const taken = all[judge.id]
  if (!taken || taken.mark !== examMark(judge)) return `${judge.name} は、見る目の試験をまだ受けていません`
  return score(taken.seen).fit ? null : `${judge.name} は、見る目の試験の線に届いていません`
}
export function keep(judge: Judge, day: string, seen: Seen): void {
  writeFileSync(RESULT, `${JSON.stringify({ ...takenAll(), [judge.id]: { mark: examMark(judge), day, seen } }, null, 1).replace(/\[\s+((?:"\w+",?\s*)+)\]/g, (_, k: string) => `[${k.replace(/\s+/g, ' ').trim()}]`).replace(/\[\n\s+(\[[^\n]*)\n\s+(\[[^\n]*)\n\s+(\[[^\n]*)\n\s+\]/g, '[$1 $2 $3]')}\n`)
}
