/**
 * What a site's page shows of one thing (its state), for the record that thing belongs to (`seen_on_site`,
 * shared/core/seen-on-site.ts). An AI points at the place; the app decides, from its own copy of the page, which of the
 * declared choices it says and that it is said of **this** thing:
 *
 * - the thing's number is on the page as itself;
 * - a table row that holds the number answers from that row alone (the only one, saying one choice);
 * - else the page is the thing's own: the place is a line of its own, a heading and its value, or a line that names the
 *   number, and no other such place on the page says another choice. A line with more on it (a step of an approval route with
 *   who and when, another row of a list) is no such place.
 *
 * Anything else is `unsure`, never a guess, and nothing is recorded. `line` is the page's own text: for the person's screen
 * alone, never for a record or an AI. Who opens the page and when is the caller's.
 *
 * No site word and no business word. Pure.
 */
import type { FieldDef } from '../../shared/core/record-types'
import type { SeenOnSite } from '../../shared/core/seen-on-site'
import { CELLS, choiceSaid, evidence, pointedPlaces, readRowValue, rowNamed, said, spansOf, type PointItem, type PointLine, type PointPage } from './browser-point'

/** Why nothing is recorded: the number is not on the page; nothing (or two places) pointed at; the page was too long to see whole; the place is not this thing's own; its words are none of the declared ones; the page says two things. */
export type SeenUnsure = 'not-there' | 'not-pointed' | 'cut-short' | 'not-its-own' | 'other-words' | 'several'
export type Seen =
  | { kind: 'seen'; value: string; line: string }
  | { kind: 'unsure'; why: SeenUnsure; line: string | null }

type Choices = Extract<PointItem, { kind: 'choice' }>['choices']

/**
 * What the AI is asked to point at: the field, with the site's words for each choice. That a heading beside a state is of
 * the thing and not of one step (課長 | 承認済み) only the AI can tell: it is asked for the whole's, and the person is shown the line.
 */
export const seenItem = (field: Pick<FieldDef, 'label'>, seen: Pick<SeenOnSite, 'words'>): Extract<PointItem, { kind: 'choice' }> =>
  ({ label: `${field.label}（全体の状態。途中の1人・1段の状態は答えにしない）`, kind: 'choice', choices: Object.entries(seen.words).map(([value, words]) => ({ value, words })) })

const bare = (s: string) => s.replace(/[‹›]/g, '')
const PART = /[\p{N}A-Za-z_-]/u
/** Whether the number is on the line as itself (R-1042, never within R-10421 or XR-1042). */
function names(line: string, key: string): boolean {
  const l = bare(line)
  return spansOf(l, key).some(s => !PART.test(l[s.from - 1] ?? '') && !PART.test(l[s.to] ?? ''))
}

/** Words that can head a value: some letters, no digit (another thing's number, a date), and not a choice themselves. */
const heads = (choices: Choices, s: string) => /\p{L}.*\p{L}/u.test(s) && !/\p{N}/u.test(s) && choiceSaid(choices, s) === null

/** The choice a line says of the page's one thing, or null: it says none, or of something else. */
function ownState(choices: Choices, line: PointLine, key: string): string | null {
  const whole = choiceSaid(choices, line.text)
  if (whole !== null) return whole
  const [first, ...rest] = line.text.split(CELLS)
  if (rest.length > 0 && heads(choices, first)) {
    const value = choiceSaid(choices, rest.join(CELLS))
    if (value !== null) return value
  }
  const [, heading, value] = /^([^:]{2,40}): ?(.+)$/.exec(line.text) ?? []
  if (heading !== undefined && heads(choices, heading)) return choiceSaid(choices, value)
  if (line.cells || !names(line.text, key)) return null
  const found = new Set([first, ...rest].map(p => choiceSaid(choices, p)).filter(v => v !== null))
  return found.size === 1 ? [...found][0] : null
}

/** The thing's own page may hold its number in a table of headings and values (番号 | R-1042). More cells may be a list's row, so they count as one. */
const pairOf = (cells: readonly string[], key: string) => cells.length === 2 && bare(cells[1]) === key

/** What the page says of the thing numbered `key`, where the AI's `answer` (the point prompt's form) points; null when the answer is not in its form at all. */
export function readSeen(answer: string, item: Extract<PointItem, { kind: 'choice' }>, page: PointPage, key: string): Seen | null {
  const places = pointedPlaces(answer, 1, page)
  if (!places) return null
  const [at] = places
  const k = said(key)
  const line = at ? evidence(at.line.text, at.words) : null
  const unsure = (why: SeenUnsure): Seen => ({ kind: 'unsure', why, line })
  if (k === '' || !page.lines.some(l => names(l.text, k))) return unsure(page.truncated ? 'cut-short' : 'not-there')
  if (!at || said(at.words) === '' || spansOf(at.line.text, said(at.words)).length === 0) return unsure('not-pointed')
  // What would make the place doubtful may be in what is missing.
  if (page.truncated) return unsure('cut-short')
  const rows = page.lines.filter(l => l.cells?.some(c => bare(c) === k))
  if (rows.includes(at.line)) {
    if (rowNamed(page, key) !== at.line) return unsure('several')
    const value = readRowValue(item, at.line.cells!, at.words)
    return value.kind === 'choice' ? { kind: 'seen', value: value.value, line: line! } : unsure('other-words')
  }
  // Its row in a list is there, and the AI pointed elsewhere.
  if (rows.some(r => !pairOf(r.cells!, k))) return unsure('not-its-own')
  const value = ownState(item.choices, at.line, k)
  if (value === null) return unsure(at.line.text.split(CELLS).some(p => choiceSaid(item.choices, p) !== null) ? 'not-its-own' : 'other-words')
  return page.lines.every(l => (ownState(item.choices, l, k) ?? value) === value) ? { kind: 'seen', value, line: line! } : unsure('several')
}
