/**
 * The steps a site's page says a thing will go through, with the people of each: off the table that stands on the page before
 * an application is sent (its confirmation) or on the thing's own page. Read whole or `unread`: a step or a person that cannot
 * be read is never left out in silence. Rows, columns and merged cells are the page's own marks (`PageMarks`).
 *
 * Which steps are one is the page's to say: a step's cell over several rows is one step, every other row is a step of its own.
 * `number` is the step's place from the first, 1 on, a step without people counted too; where the site numbers them, its
 * numbers must say the same. The headings and the site's words are the declaration's. Pure.
 */
import { headingSaid, type PointPage } from './browser-point'
import { isBlank, namesIn, piecesOf, plain, textOf, under } from './browser-seen-turn'

export interface RouteOnSite {
  step: readonly string[]
  who: readonly string[]
  /** The heading of the step's number, where the site has one. */
  number?: readonly string[]
  /** What the site writes where nobody is chosen yet. */
  none?: readonly string[]
  /** How the step is decided: under `heading`, or beside the step's name in its cell. */
  how?: { heading?: readonly string[]; words: Partial<Record<'all' | 'any' | 'look', readonly string[]>> }
}
/** `together`, `acts` null: the page does not say it in words (a picture, or nothing). */
export interface SeenRouteStep { number: number; step: string; people: string[]; together: 'all' | 'any' | null; acts: 'approve' | 'look' | null }
export type SeenRoute = { is: 'read'; steps: SeenRouteStep[] } | { is: 'unread' }

const UNREAD: SeenRoute = { is: 'unread' }
const STEPS = 30

export function readSeenRoute(route: RouteOnSite, page: PointPage): SeenRoute {
  if (page.truncated || !page.marks) return UNREAD
  const [isStep, isWho, isNumber, isHow] = [under(route.step), under(route.who), under(route.number), under(route.how?.heading)]
  // Any table with these headings, one that cannot be laid out too: which of two counts is not said.
  const tables = page.marks.tables.filter(({ at, rows }) => (rows
    ? rows.some(row => row.cells.some((_, i) => isStep(textOf(row, i))) && row.cells.some((_, i) => isWho(textOf(row, i))))
    : at.some(i => (page.lines[i].cells ?? [page.lines[i].text]).some(c => isWho(c) || isStep(c)))))
  const rows = tables.length === 1 ? tables[0].rows : null
  if (!rows) return UNREAD
  const heads = rows[0].cells.map((_, i) => headingSaid(textOf(rows[0], i)))
  /** The one column under the headings; -1: none, null: more than one. */
  const column = (is: (cell: string) => boolean) => (heads.filter(is).length > 1 ? null : heads.findIndex(is))
  const [step, who, number, how] = [column(isStep), column(isWho), column(isNumber), column(isHow)]
  if (step === null || who === null || number === null || how === null || step < 0 || who < 0) return UNREAD
  if ((route.number && number < 0) || (route.how?.heading && how < 0)) return UNREAD

  const none = new Set((route.none ?? []).map(plain))
  const words = new Map(Object.entries(route.how?.words ?? {}).flatMap(([is, said]) => said.map(w => [plain(w), is as 'all' | 'any' | 'look'] as const)))
  const steps: SeenRouteStep[] = []
  for (const row of rows.slice(1)) {
    if (row.from[step] === 'left' || row.from[who] === 'left') return UNREAD
    if (row.from[step] === 'own') {
      const pieces = row.cells[step].map(plain).filter(p => p !== '')
      const names = pieces.filter(p => !words.has(p))
      const said = [...pieces, ...(how < 0 ? [] : row.cells[how].map(plain))].flatMap(p => words.get(p) ?? [])
      if (names.length !== 1 || new Set(said).size > 1 || steps.length === STEPS) return UNREAD
      if (number >= 0 && (row.from[number] !== 'own' || Number(/^\D*(\d+)\D*$/.exec(plain(textOf(row, number)))?.[1]) !== steps.length + 1)) return UNREAD
      const [is] = said
      steps.push({ number: steps.length + 1, step: names[0], people: [], together: is === 'all' || is === 'any' ? is : null, acts: is === undefined ? null : is === 'look' ? 'look' : 'approve' })
    }
    const last = steps.at(-1)
    if (!last) return UNREAD
    if (isBlank(row, who)) continue
    const pieces = piecesOf(row.cells[who], row.more[who])
    if (pieces === 'torn') return UNREAD
    if (pieces.length === 1 && none.has(plain(pieces[0]))) continue
    const people = namesIn(pieces, none)
    if (!people) return UNREAD
    // A cell over several rows of the step is there once.
    last.people.push(...people.filter(p => !last.people.includes(p)))
  }
  return steps.length > 0 ? { is: 'read', steps } : UNREAD
}
