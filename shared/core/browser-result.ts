/**
 * How a piece of work on a site ended, in the one set of words that a step, a business plugin and a notice share: what came
 * of it (`result`), why it waits for a person (`wait`) and, for many rows, how many of each (`counts`). Two axes on purpose:
 * 「50件中32件入れて、ログインが要ります」 is `partial` and `sign_in`.
 *
 * It says how work ended, never what to do next inside a run: the app's finer reasons stay beside it, and whether something
 * may be sent again is still theirs to decide. It holds words and numbers alone, no value and no text of a site.
 *
 * The names are kept by business plugins and by lists on a PC: only add, never rename. Pure.
 */

/**
 * - `done`: everything promised was read back and is so (a read: every required value was read, of the very thing asked about);
 * - `already`: it is in, but not read back this time: never the same as `done`;
 * - `refused`: the site said no, and it was read that nothing changed;
 * - `unknown`: it may or may not be in. Never sent again before somebody looked;
 * - `person`: a person's turn (`wait` says why);
 * - `partial`: some of it, not all;
 * - `absent`: it was not found where it was looked for: no proof that it does not exist;
 * - `failed`: nothing was sent, and trying again is safe.
 */
export const BROWSER_RESULTS = ['done', 'already', 'refused', 'unknown', 'person', 'partial', 'absent', 'failed'] as const
export type BrowserResultWord = typeof BROWSER_RESULTS[number]

export const BROWSER_WAITS = ['sign_in', 'person_verification', 'missing_fact', 'permission', 'ambiguous_target', 'unknown_write'] as const
export type BrowserWait = typeof BROWSER_WAITS[number]

/** What one row of many can come to: `partial` is a word of the whole alone. */
export const BROWSER_ROW_RESULTS = ['done', 'already', 'refused', 'unknown', 'person', 'absent', 'failed'] as const satisfies readonly BrowserResultWord[]
export type BrowserRowResult = typeof BROWSER_ROW_RESULTS[number]
/** `left_out`: a person chose not to send it; `not_yet`: its turn has not come. Neither is a result. */
export type BrowserRowCounted = BrowserRowResult | 'left_out' | 'not_yet'
export type BrowserResultCounts = Readonly<Record<BrowserRowCounted | 'total', number>>

/** `person` always says why; the words that need nobody cannot. */
export type BrowserResult = (
  | { result: 'done' | 'already' | 'refused' | 'absent' | 'failed'; wait?: undefined }
  | { result: 'person'; wait: BrowserWait }
  | { result: 'unknown' | 'partial'; wait?: BrowserWait }
) & { counts?: BrowserResultCounts }

/** One of the functions that say an ended piece of work (a write, a read, a list) in these words; null: it has not ended. */
export type ToBrowserResult<Ended> = (ended: Ended) => BrowserResult | null

/** What people read. A step's document and a notice say it in these words, never by the names above. */
export const BROWSER_RESULT_LABELS: Readonly<Record<BrowserResultWord, string>> = {
  done: 'できた', already: 'もうある', refused: '断られた', unknown: '分からない', person: '人が要る', partial: '一部だけ', absent: '見つからない', failed: '動かなかった',
}
export const BROWSER_WAIT_LABELS: Readonly<Record<BrowserWait, string>> = {
  sign_in: 'ログインが要ります', person_verification: '本人確認が要ります', missing_fact: '足りない事があります',
  permission: '許しが要ります', ambiguous_target: 'どれの事か決められません', unknown_write: '入ったか確かめてください',
}

const COUNTED: readonly BrowserRowCounted[] = [...BROWSER_ROW_RESULTS, 'left_out', 'not_yet']

/** Every row counted once, so the parts always come to `total`. */
export function countBrowserRows(rows: readonly BrowserRowCounted[]): BrowserResultCounts {
  const counts = Object.fromEntries([...COUNTED, 'total'].map(k => [k, 0])) as Record<BrowserRowCounted | 'total', number>
  for (const row of rows) { counts[row]++; counts.total++ }
  return counts
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const only = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every(k => keys.includes(k))

function readCounts(v: unknown): BrowserResultCounts | null {
  if (!isObject(v) || !only(v, [...COUNTED, 'total'])) return null
  const n = (k: string) => (Object.prototype.hasOwnProperty.call(v, k) && Number.isSafeInteger(v[k]) && (v[k] as number) >= 0 ? v[k] as number : NaN)
  // A part that is missing or the parts not coming to the whole make either comparison false.
  return COUNTED.reduce((sum, k) => sum + n(k), 0) === n('total') ? v as BrowserResultCounts : null
}

/** A result that came from elsewhere (a stored list, another process), exactly in its form; else null, never a near one. */
export function readBrowserResult(v: unknown): BrowserResult | null {
  if (!isObject(v) || !only(v, ['result', 'wait', 'counts'])) return null
  const result = BROWSER_RESULTS.find(r => r === v.result)
  const wait = BROWSER_WAITS.find(w => w === v.wait)
  if (!result || (v.wait !== undefined && !wait)) return null
  const counts = v.counts === undefined ? undefined : readCounts(v.counts)
  if (counts === null) return null
  const more = counts ? { counts } : {}
  if (result === 'person') return wait ? { result, wait, ...more } : null
  // The two that may say why they wait, or not.
  const either = (['unknown', 'partial'] as const).find(r => r === result)
  if (either) return { result: either, ...(wait ? { wait } : {}), ...more }
  return wait ? null : { result, ...more }
}
