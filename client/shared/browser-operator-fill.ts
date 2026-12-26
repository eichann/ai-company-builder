/**
 * Many fields in one answer (`fill`: the `bulk` tool set of 「ブラウザ操作」 alone; every other set refuses the word as unknown). The
 * app does it as that many of today's `type` and `select`, one after the other through the window's one `act`, so each field
 * gets the checks a single one gets; nothing here is a new way into the page. Each field is read by the task's own parser
 * (`readOne`), so what may be typed or chosen is decided in one place. One slip refuses the whole answer: nothing goes in.
 *
 * To take it away: this file, the `bulk` set, `fill` in page-operation.ts, and the trail's `fill`.
 */
import { OPERATOR_MEMO_KEYS, type BrowserBrowseAction } from './browser-browse'
import type { BrowserOperatorToolset } from './browser-operator-toolset-choice'

export const BROWSER_FILL_MAX = 40
export type BrowserFillField = Extract<BrowserBrowseAction, { do: 'type' | 'select'; ref: number }>

/** The bulk set's own action line. */
export const OPERATOR_FILL_LINE = `{"do":"fill","fields":[{"ref":<ref>,"text":"<200字まで>"},{"ref":<ref>,"option":"<options のどれか>"}]} で、欄をいくつも上から順に入れる（${BROWSER_FILL_MAX}個まで）。途中で止まると、入ったのは filled 個だけで、ref の欄で止まっている。`

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

type ReadOne<A> = (text: string) => { answer: A; notes?: string; reason?: string; unlisted?: string } | { problem: string }
export type BrowserFillRead = { fields: BrowserFillField[]; notes?: string; reason?: string; unlisted?: string } | { problem: string }

/** The answer as a `fill`; null when it is not one (or the set has none): the answer is then read as any other. */
export function readFillAnswer<A extends { do: string }>(toolset: BrowserOperatorToolset, text: string, readOne: ReadOne<A>): BrowserFillRead | null {
  if (toolset !== 'bulk') return null
  let v: unknown
  try { v = JSON.parse(text.trim()) } catch { return null }
  if (!isMap(v) || v.do !== 'fill') return null
  const memo = Object.fromEntries(Object.entries(v).filter(([k]) => OPERATOR_MEMO_KEYS.includes(k)))
  if (Object.keys(v).some(k => k !== 'do' && k !== 'fields' && !OPERATOR_MEMO_KEYS.includes(k))) return { problem: 'keys' }
  if (!Array.isArray(v.fields) || v.fields.length === 0 || v.fields.length > BROWSER_FILL_MAX) return { problem: 'fill' }
  const fields: BrowserFillField[] = []
  let words: Omit<Extract<ReturnType<ReadOne<A>>, { answer: A }>, 'answer'> = {}
  for (const f of v.fields) {
    const kind = isMap(f) && Object.keys(f).length === 2 && 'ref' in f ? ('text' in f ? 'type' : 'option' in f ? 'select' : null) : null
    if (!kind) return { problem: 'fill' }
    // The memo goes with the first field, so its rules are the parser's too.
    const one = readOne(JSON.stringify({ ...f, do: kind, ...(fields.length === 0 ? memo : {}) }))
    if ('problem' in one) return one
    const { answer, ...said } = one
    if (fields.length === 0) words = said
    const field = answer as unknown as BrowserFillField
    if (fields.some(x => x.ref === field.ref)) return { problem: 'fill' }
    fields.push(field)
  }
  return { fields, ...words }
}
