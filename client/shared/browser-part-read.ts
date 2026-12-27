/**
 * What a company's browser Skill gives back of one thing (`operation.yaml`, shared/core/browser-skill-operation.ts), read off
 * the page its operator ended on. An AI points; the app takes a value only from its own copy of the page, under the declared
 * heading, on the row or the page of the very thing that was asked about (browser-seen-state.ts `readOwn`: the same judgement
 * for a state, a number, a date and an identifier). Anything else is unread with its reason, never a guess.
 *
 * A heading left out of the declaration is the item's own label. No site word and no business word here. Pure.
 */
import type { BrowserSkillOperation, OperationGives } from '../../shared/core/browser-skill-operation'
import { aroundOf, choiceSaid, pointedPlaces, said, saysScale, wholeDay, wholeNumber, type Pointed, type PointedPlace, type PointItem, type PointPage, type PointValue } from './browser-point'
import { readOwn, seenItem, type SeenUnsure } from './browser-seen-state'

/** `why`: null where a value was read. `altered`: the AI saw words that change how the number is read (千円). */
export type PartRead = Pointed & { why: SeenUnsure | 'altered' | null }

const headingOf = (g: OperationGives) => (g.heading.length > 0 ? g.heading : [g.label])

export function partItem(g: OperationGives): PointItem {
  const { kind } = g
  if (kind === 'choice') return seenItem(g, { words: Object.fromEntries(Object.entries(g.options!).map(([id, w]) => [id, [...w]])), stateHeading: [...headingOf(g)] })
  const label = `${g.label}（見出し「${headingOf(g).join('」「')}」の値）`
  return { label, kind: kind === 'code' ? 'any' : kind }
}

/** What one cell comes to as the declared kind (never a choice), as its JSON (`readOwn` compares texts), or null. */
function cellValue(g: OperationGives, text: string): string | null {
  if (g.kind === 'number') { const value = wholeNumber(text); return value === null ? null : JSON.stringify({ kind: 'number', value }) }
  if (g.kind === 'date') { const value = wholeDay(text); return value === null ? null : JSON.stringify({ kind: 'date', value }) }
  const code = g.kind === 'code' ? /^[‹『「〔]?((?=[A-Za-z_-]*\d)[A-Za-z0-9][A-Za-z0-9_-]{0,31})[›』」〕]?$/.exec(said(text))?.[1] : undefined
  return code === undefined ? null : JSON.stringify({ kind: 'code', value: code })
}

/** A mark of less than nothing in a place of its own right before the number's (▲ | 1,200). A lone - is not one: it says an empty place as often, and is the AI's to tell. */
const signBefore = ({ line, words }: PointedPlace) => (line.cells ?? []).some((c, i, cells) => i > 0 && c.includes(said(words)) && /^[▲△▼▽]$/u.test(cells[i - 1]))

/**
 * One declared value of the thing numbered `key`, where the AI pointed: under its heading, on the thing's own row or page,
 * whole and of its declared kind; else unread and why. The one door for it: a page and a file's rows (as `PointPage`) alike.
 */
export function readGive(at: PointedPlace | null, g: OperationGives, keyHeading: readonly string[], page: PointPage, key: string): PartRead {
  const heading = headingOf(g)
  const no = (why: PartRead['why']): PartRead => ({ value: { kind: 'unsure' }, line: null, why })
  const choices = Object.entries(g.options ?? {}).map(([value, words]) => ({ value, words: [...words] }))
  const choice = g.kind === 'choice'
  const seen = readOwn(at, { heading, keyHeading, state: choice, value: s => (choice ? choiceSaid(choices, s) : cellValue(g, s)) }, page, key)
  if (seen.kind !== 'seen') return no(seen.why)
  // The AI's own word that it is not what it says as it stands; and of a number, a scale over its column or beside it and a
  // sign in the place before it: they can only say no. (A choice is taken by the company's word for it, not as it stands.)
  if (!choice && !at!.plain) return no('altered')
  if (g.kind === 'number' && (saysScale(at!.line.text) || signBefore(at!) || saysScale(seen.read.headings.state))) return no('altered')
  return { value: choice ? { kind: 'choice', value: seen.value } : JSON.parse(seen.value) as PointValue, line: seen.line, around: aroundOf(page, at!.line, at!.words), why: null }
}

/** The values of `asked` (names of `gives`) of the thing numbered `key`, in their order; null when the AI's answer is not in its form. */
export function readPart(answer: string, op: BrowserSkillOperation, asked: readonly string[], page: PointPage, key: string): PartRead[] | null {
  const keyHeading = Object.values(op.takes).find(t => t.key)!.heading
  return pointedPlaces(answer, asked.length, page)?.map((at, i) => readGive(at, op.gives[asked[i]], keyHeading, page, key)) ?? null
}
