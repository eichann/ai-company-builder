/**
 * The table of a thing's steps on a site's page, with the people of each. `readSeenRoute`: before an application is sent (its
 * confirmation), read whole or `unread`: a step or a person that cannot be read is never left out in silence. `stepsIn` is the
 * same reading of the rows for whose turn it is (browser-seen-turn.ts), so a step is one and the same on both pages.
 * Rows, columns and merged cells are the page's own marks (`PageMarks`).
 *
 * Which rows are one step is the page's to say, never guessed from a name that comes again: a cell over them, the step's
 * number, or, where the site writes the name in each row, the declaration (`sameName`). Every other row is a step of its own.
 * `number` is the step's place from the first, 1 on, a step without people counted too; where the site numbers them, its
 * numbers must say the same. The headings and the site's words are the declaration's. Pure.
 */
import type { MarkedRow } from './browser-browse'
import { columnOf, isEmpty, namesIn, piecesOf, plain, textOf, under } from './browser-marked'
import { headingSaid, type PointPage } from './browser-point'

export interface RouteOnSite {
  step: readonly string[]
  who: readonly string[]
  /** The heading of the step's number, where the site has one. */
  number?: readonly string[]
  /** What the site writes where nobody is chosen yet. */
  none?: readonly string[]
  /** How the step is decided: under `heading`, or beside the step's name in its cell; as a picture, by the words the page keeps for it. */
  how?: { heading?: readonly string[]; words: Partial<Record<'all' | 'any' | 'look', readonly string[]>> }
  /** Rows of one name, one right after another, are one step. */
  sameName?: 'one_step'
}
/** `together`, `acts` null: the page does not say it in words (a picture without any, or nothing). */
export interface SeenRouteStep { number: number; step: string; people: string[]; together: 'all' | 'any' | null; acts: 'approve' | 'look' | null }
/**
 * `none`: the page was read whole and neither heading of the table is anywhere on it. `unread`: anything else — a page not
 * read whole, a table that cannot be laid out, one of the headings without the other. A site that gave both headings other
 * words cannot be told from `none`.
 */
export type SeenRoute = { is: 'read'; steps: SeenRouteStep[] } | { is: 'none' } | { is: 'unread' }

type How = 'all' | 'any' | 'look'
/** `people` null: somebody is there who cannot be read, or not all of them; none: nobody is, or nobody is chosen yet. */
export interface RowOfStep { row: MarkedRow; people: string[] | null }
export interface StepInTable { number: number; step: string; how: How | null; rows: RowOfStep[] }

const STEPS = 30

/** The page's tables with all of these headings, one that cannot be laid out too (`rows` null): which of two counts is not said. */
export const stepTables = (headings: ReadonlyArray<readonly string[]>, page: PointPage): Array<{ at: number[]; rows: MarkedRow[] | null }> => {
  const are = headings.map(under)
  return (page.marks?.tables ?? []).filter(({ at, rows }) => (rows
    ? rows.some(row => are.every(is => row.cells.some((_, i) => is(textOf(row, i)))))
    : at.some(i => (page.lines[i].cells ?? [page.lines[i].text]).some(c => are.some(is => is(c))))))
}

/** Every step of the table whose headings are its first row, or null when one of them, or which rows are one, is not certain. */
export function stepsIn(route: RouteOnSite, [head, ...rows]: readonly MarkedRow[]): StepInTable[] | null {
  const heads = head.cells.map((_, i) => textOf(head, i))
  const [step, who, number, how] = [route.step, route.who, route.number, route.how?.heading].map(h => columnOf(heads, under(h)))
  if (step === null || who === null || number === null || how === null || step < 0 || who < 0) return null
  if ((route.number && number < 0) || (route.how?.heading && how < 0)) return null

  const none = new Set((route.none ?? []).map(plain))
  const words = new Map(Object.entries(route.how?.words ?? {}).flatMap(([is, said]) => said.map(w => [plain(w), is as How] as const)))
  /** 部長 全員, 部長(全員): the name, and how it is decided, written on one line. 経理 確認 may be all name: only in brackets. */
  const apart = (piece: string) => {
    const tail = [...words].flatMap(([w, is]) => (is === 'look' ? [`(${w})`] : [` ${w}`, `(${w})`])).find(t => piece.endsWith(t) && piece.length > t.length)
    return tail ? [piece.slice(0, -tail.length).trim(), tail.replace(/^[ (]|\)$/g, '')] : [piece]
  }
  const steps: StepInTable[] = []
  for (const row of rows) {
    if (row.from[step] === 'left' || row.from[who] === 'left') return null
    if (row.from[step] === 'own') {
      const pieces = row.cells[step].map(plain).filter(p => p !== '').flatMap(apart)
      const names = pieces.filter(p => !words.has(p))
      const said = [...pieces, ...row.pictures[step].map(plain), ...(how < 0 ? [] : [...row.cells[how], ...row.pictures[how]].map(plain))].flatMap(p => words.get(p) ?? [])
      if (names.length !== 1 || new Set(said).size > 1) return null
      const [is = null] = said
      const at = number < 0 ? null : row.from[number] === 'own' ? Number(/^\D*(\d+)\D*$/.exec(plain(textOf(row, number)))?.[1]) : NaN
      const last = steps.at(-1)
      const again = last?.step === names[0] && (at === null ? route.sameName === 'one_step' : at === last.number)
      if (again) {
        if (is !== null && last.how !== null && is !== last.how) return null
        last.how ??= is
      } else {
        if ((at !== null && at !== steps.length + 1) || steps.length === STEPS) return null
        steps.push({ number: steps.length + 1, step: names[0], how: is, rows: [] })
      }
    }
    const last = steps.at(-1)
    if (!last) return null
    const pieces = piecesOf(row.cells[who], row.more[who])
    const nobody = isEmpty(row, who) || (pieces.length === 1 && none.has(plain(pieces[0])))
    last.rows.push({ row, people: nobody ? [] : pieces === 'torn' ? null : namesIn(pieces, none) })
  }
  return steps.length > 0 ? steps : null
}

/** Both headings in one line, run together: a table drawn without cells. One of them in a sentence is no table's. */
const runTogether = (route: RouteOnSite) => {
  const pairs = route.step.flatMap(s => route.who.map(w => [headingSaid(s), headingSaid(w)]))
  return (line: string) => {
    const l = ` ${headingSaid(line)} `
    return pairs.some(([s, w]) => (l.includes(` ${s} `) && l.includes(` ${w} `)) || l.includes(s + w))
  }
}

/** Whether the page, read whole, has neither heading: beside its field, in a cell or on a line of its own, nor both in one line. */
const hasNoHeading = (route: RouteOnSite, page: PointPage): boolean => {
  if (page.truncated || !page.marks || page.lines.length === 0) return false
  const is = under([...route.step, ...route.who]), both = runTogether(route)
  return !page.lines.some(l => both(l.text) || [l.text, ...(l.cells ?? [])].some(is)) && !page.marks.tables.some(t => !t.rows || t.rows.some(row => row.cells.some((_, i) => is(textOf(row, i)))))
}

export function readSeenRoute(route: RouteOnSite, page: PointPage): SeenRoute {
  const tables = page.truncated ? [] : stepTables([route.step, route.who], page)
  const steps = tables.length === 1 && tables[0].rows ? stepsIn(route, tables[0].rows) : null
  if (!steps || steps.some(s => s.rows.some(r => r.people === null))) return { is: hasNoHeading(route, page) ? 'none' : 'unread' }
  return {
    is: 'read',
    steps: steps.map(({ number, step, how, rows }) => ({
      // A cell over several rows of the step is there once.
      number, step, people: [...new Set(rows.flatMap(r => r.people!))],
      together: how === 'all' || how === 'any' ? how : null, acts: how === null ? null : how === 'look' ? 'look' : 'approve',
    })),
  }
}
