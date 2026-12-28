/**
 * The operator's answer as it wrote it → the text the one parser of the window tools reads (`parseBrowseAnswer` /
 * `parseWorkAnswer`, `readFillAnswer`). Pure; knows no site.
 */
import { OPERATOR_MEMO_KEYS, type BrowserBrowseAction, type BrowserBrowseHistoryEntry, type BrowserPageSnapshot } from './browser-browse'
import type { PlanTimes } from './browser-frame-writes'
import { parseStrictJson } from './browser-json'
import { BROWSER_FILL_MAX } from './browser-operator-trail'

/** What the operator was shown: the page and the run's own history. */
export interface OperatorShown { page: BrowserPageSnapshot | null; history: readonly BrowserBrowseHistoryEntry[] }

/** Every string the operator was shown of the page and its history (page words: `outside`), nested values included. */
function shownStrings(v: unknown): string[] {
  if (typeof v === 'string') return [v]
  return v && typeof v === 'object' ? Object.values(v).flatMap(shownStrings) : []
}

/**
 * The answer inside an answer that opens with words (「Next: select 種類.」, then the JSON; seen in the measured run of
 * 2026-12-24): the text from its first `{` to its end, only when that is one whole JSON object — so there is exactly one.
 * Two objects, a cut one, words after it or a brace in the words before it: null, and the operator is asked again as for
 * any answer out of form. So is an object the page itself shows (compared without white space): a quote of the page is
 * never taken for the operator's own answer. What is taken is judged by the one parser like every answer.
 */
function answerAfterWords(text: string, ctx: OperatorShown): string | null {
  const from = text.indexOf('{')
  if (from <= 0 || text.slice(0, from).includes('}')) return null
  const json = text.slice(from).trim()
  if (!parseStrictJson(json)) return null
  const bare = (s: string) => s.replace(/\s+/g, '')
  return shownStrings([ctx.page, ctx.history]).some(s => bare(s).includes(bare(json))) ? null : json
}

/** The answer's text: words before the one object left out (`answerAfterWords`), anything else unchanged (the parser says what is wrong). */
export const operatorAnswerText = (said: string, ctx: OperatorShown): string => answerAfterWords(said.trim(), ctx) ?? said

export type BrowserFillField = Extract<BrowserBrowseAction, { do: 'type' | 'select'; ref: number }>

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export type ReadOne<A> = (text: string) => { answer: A; notes?: string; reason?: string; unlisted?: string; sends?: PlanTimes[] } | { problem: string }
export type BrowserFillRead = { fields: BrowserFillField[]; notes?: string; reason?: string; unlisted?: string; sends?: PlanTimes[] } | { problem: string }

/**
 * Many fields in one answer (`fill`): the app does it as that many of today's `type` and `select`, one after the other
 * through the window's one `act`, so each field gets the checks a single one gets; nothing here is a new way into the page.
 * Each field is read by the task's own parser (`readOne`), so what may be typed or chosen is decided in one place. One slip
 * refuses the whole answer: nothing goes in. To take it away: this, `OPERATOR_FILL_LINE`, `fill` in page-operation.ts, and
 * the trail's `fill`.
 *
 * The answer as a `fill`; null when it is not one: the answer is then read as any other. Refused in a write run's preview, which was not told of it.
 */
/** `sends`: how many writes a work is about, said beside its first answer; only a task that asked for it takes it. */
const FILL_MEMO_KEYS: readonly string[] = [...OPERATOR_MEMO_KEYS, 'sends']
export function readFillAnswer<A extends { do: string }>(text: string, readOne: ReadOne<A>, preview: boolean): BrowserFillRead | null {
  let v: unknown
  try { v = JSON.parse(text.trim()) } catch { return null }
  if (!isMap(v) || v.do !== 'fill') return null
  if (preview) return { problem: 'fill-preview' }
  const memo = Object.fromEntries(Object.entries(v).filter(([k]) => FILL_MEMO_KEYS.includes(k)))
  if (Object.keys(v).some(k => k !== 'do' && k !== 'fields' && !FILL_MEMO_KEYS.includes(k))) return { problem: 'keys' }
  if (!Array.isArray(v.fields) || v.fields.length === 0 || v.fields.length > BROWSER_FILL_MAX) return { problem: 'fill' }
  const fields: BrowserFillField[] = []
  let words: Omit<Extract<ReturnType<ReadOne<A>>, { answer: A }>, 'answer'> = {}
  for (const f of v.fields) {
    const kind = isMap(f) && Object.keys(f).length === 2 && 'ref' in f ? ('text' in f ? 'type' : 'option' in f ? 'select' : null) : null
    if (!kind) return { problem: 'fill' }
    // The memo goes with every field: nothing of the answer is fixed before every field is read, and one without it
    // would otherwise fail a count that belongs to the answer as a whole. Its words are taken once, from the first.
    const one = readOne(JSON.stringify({ ...f, do: kind, ...memo }))
    if ('problem' in one) return one
    const { answer, ...said } = one
    if (fields.length === 0) words = said
    const field = answer as unknown as BrowserFillField
    if (fields.some(x => x.ref === field.ref)) return { problem: 'fill' }
    fields.push(field)
  }
  return { fields, ...words }
}
