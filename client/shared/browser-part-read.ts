/**
 * What a company's browser Skill gives back of one thing (`operation.yaml`, shared/core/browser-skill-operation.ts), read off
 * the page its operator ended on. An AI points, however the site is laid out and whatever it calls things: the headings and
 * words a company wrote are where to look, not what it must find. The app takes the value from its own copy of the page:
 *
 * - under the declared heading, on the thing's own row or page (browser-seen-state.ts `readOwn`): the app's own reading;
 * - else the AI's, told as such wherever it goes (`byAi`), unless a machine can tell that it is wrong: the thing's number is
 *   not on the page or has two rows, the row is another one's, the page says two things or was not seen whole, the words are
 *   not there whole or not of the declared kind, a scale or sign changes them, or the company gave them another meaning.
 *
 * Anything else is unread with its reason, never a guess. No site word and no business word here. Pure.
 */
import type { BrowserSkillOperation, OperationGives } from '../../shared/core/browser-skill-operation'
import { aroundOf, choiceSaid, evidence, headingSaid, LINK_MARKS, pointedPlaces, pointedValue, runAround, said, saysScale, spansOf, wholeCode, wholeDay, wholeNumber, type Pointed, type PointedPlace, type PointItem, type PointPage, type PointValue } from './browser-point'
import { saysMinus, scaleAfter } from './browser-table-cells'
import { bare, cellsOf, likeKey, names, readOwn, type SeenUnsure } from './browser-seen-state'

/** `why`: null where a value was read. `altered`: something there changes how the words are read (千円). */
export type PartRead = Pointed & {
  why: SeenUnsure | 'altered' | null
  /** The app found the thing's number with the value: on its own row, or right before it. Absent: not made sure of, whoever read the value. */
  numberSure?: true
}

const headingOf = (g: OperationGives) => (g.heading.length > 0 ? g.heading : [g.label])
const choicesOf = (g: OperationGives) => Object.entries(g.options ?? {}).map(([value, words]) => ({ value, words: [...words] }))

export function partItem(g: OperationGives, key: string, today: string): PointItem {
  const where = `${g.label}（番号「${key}」の物の値だけ。${g.heading.length > 0 ? `サイトでの見出しの例「${g.heading.join('」「')}」。` : ''}見出しや並びが違っても、意味が同じならそれでよい。番号が同じ物が2つ以上あってどれか決められない時は、null）`
  if (g.kind === 'date') return { label: `${where}。年が書いていないか、西暦でない時は、答えに "means":"<YYYY-MM-DD>" も足す（今日は ${today}。前後の文や近い日付から年を決める。決められない時は足さない）`, kind: 'date' }
  if (g.kind !== 'choice') return { label: where, kind: g.kind === 'number' ? 'number' : 'any' }
  const choices = choicesOf(g)
  return { label: `${where}。words は画面の文字のまま。答えに "means":"<${choices.map(c => c.value).join(' | ')} のうち、その文字の意味に当たる物。当たる物が無い・途中の段の話なら null>" も足す`, kind: 'choice', choices }
}

/** What one cell is the whole of as the declared kind (never a choice), as its JSON (`readOwn` compares texts), or null: with any word beside it (取消 1,200円) it is unread. */
function cellValue(g: OperationGives, text: string): string | null {
  if (g.kind === 'text') return said(text).replace(LINK_MARKS, '').trim() || null
  if (g.kind === 'number') { const value = wholeNumber(text); return value === null ? null : JSON.stringify({ kind: 'number', value }) }
  if (g.kind === 'date') { const value = wholeDay(text); return value === null ? null : JSON.stringify({ kind: 'date', value }) }
  const value = wholeCode(text)
  return value === null || g.kind !== 'code' ? null : JSON.stringify({ kind: 'code', value })
}

/** A mark of less than nothing in a place of its own right before the number's (▲ | 1,200). A lone - is not one: it says an empty place as often, and is the AI's to tell. */
const signBefore = ({ line, words }: PointedPlace) => (line.cells ?? []).some((c, i, cells) => i > 0 && c.includes(said(words)) && /^[▲△▼▽]$/u.test(cells[i - 1]))
/** A scale or a minus right beside the number, where it is not the number that was pointed at (3万円, 88%, マイナス3). */
const changed = ({ line, words }: PointedPlace) => spansOf(line.text, said(words)).some(s => scaleAfter(line.text.slice(s.to)) || saysMinus(`${line.text.slice(0, s.from)}N${line.text.slice(s.to)}`))

/** The number beside its own heading on the line (受講番号 | T-2, 受講番号：T-2, or on the line below), or null. */
function numberBeside(page: PointPage, at: number, heads: readonly string[], k: string): string | null {
  const cells = cellsOf(page.lines[at])
  // A number has a digit where this one has: what stands beside a heading of a table is another heading.
  const like = (s: string | undefined): s is string => s !== undefined && (/\p{N}/u.test(k) ? /\p{N}/u.test(s) : names(s, k))
  for (const [i, c] of cells.entries()) {
    const own = headingSaid(c), head = heads.find(h => own.startsWith(h))
    if (head === undefined) continue
    const rest = own.slice(head.length)
    if (/^ ?[ :]/.test(rest) && like(rest)) return rest
    const next = cells[i + 1] ?? (cells.length === 1 && page.lines[at + 1] ? cellsOf(page.lines[at + 1])[0] : undefined)
    if (rest === '' && like(next)) return next
  }
  return null
}

/** The number in the column of its heading, of the table the line is a row of; an empty place there is the row's above it. */
function numberInColumn(page: PointPage, at: number, heads: readonly string[], k: string): string | null {
  const wide = (l: number) => page.lines[l].cells?.length === page.lines[at].cells?.length ? page.lines[l].cells : null
  if (!wide(at)) return null
  for (let top = at - 1; top >= 0; top--) {
    const column = wide(top)?.findIndex(c => heads.includes(headingSaid(c))) ?? -1
    if (column < 0 || numberBeside(page, top, heads, k) !== null) continue
    for (let l = at; l > top; l--) { const value = bare(wide(l)?.[column] ?? ''); if (value !== '') return value }
    return null
  }
  return null
}

/** The number's headings as the Skill writes them, where the page has one of them at all; none: the page calls it otherwise. */
const headsOn = (page: PointPage, keyHeading: readonly string[]) => {
  const heads = keyHeading.map(headingSaid).filter(h => h !== '')
  return page.lines.some(l => cellsOf(l).some(c => heads.some(h => headingSaid(c).startsWith(h)))) ? heads : []
}

/** Another number stands under the number's heading at the pointed place: on its own line, else on the nearest one before it that says one (a card of its own). */
function ofAnother(page: PointPage, line: PointedPlace['line'], heads: readonly string[], k: string): boolean {
  if (heads.length === 0) return false
  for (let at = page.lines.indexOf(line); at >= 0; at--) {
    const number = numberBeside(page, at, heads, k) ?? numberInColumn(page, at, heads, k)
    if (number !== null) return !names(number, k)
  }
  return false
}

/** The rows of the number: in the column of its heading, and those whose own cell in one and the same column is it and nothing else (a list may head it otherwise than a search field above it does). Two of them are two things. */
function rowsNamed(page: PointPage, k: string, heads: readonly string[]): PointPage['lines'] {
  const own = page.lines.flatMap((l, at) => {
    const beside = numberBeside(page, at, heads, k)
    const headed = l.cells && names(beside ?? numberInColumn(page, at, heads, k) ?? '', k) ? [{ l, at: beside === null ? 'row' : 'beside' }] : []
    return [...headed, ...(l.cells ?? []).flatMap((c, i) => (bare(c) === k ? [{ l, at: `${l.cells!.length}/${i}` }] : []))]
  })
  return [...new Set(own.filter(o => own.some(x => x.l !== o.l && x.at === o.at)).map(o => o.l))]
}

/** What may be the number of another thing: written like this one, or as long and nothing else (no day, amount or telephone number). */
const maybeAnother = (text: string, k: string) => [...likeKey(text, k), ...(/^\d+$/.test(k) ? bare(text).match(/(?<![\d,./-]|\d:)\d+(?![\d,./:年月日時分-])/g) ?? [] : [])].some(n => n !== k && (n.length >= k.length || !/^\d+$/.test(k)))

/**
 * The number asked for stands with the value: on its own row, or on the nearest line before it that says a number under its
 * heading, with nothing between that may be another thing's. What does not come out so for certain is not said to.
 */
function withItsNumber(page: PointPage, { line, words }: PointedPlace, heads: readonly string[], k: string): boolean {
  const at = page.lines.indexOf(line), own = numberBeside(page, at, heads, k) ?? numberInColumn(page, at, heads, k)
  if (own !== null) return names(own, k)
  if (maybeAnother(line.text.replace(words, ''), k)) return false
  if (cellsOf(line).some(c => bare(c) === k)) return true
  if ((line.cells?.length ?? 0) > 2) return false
  for (let l = at - 1; l >= 0; l--) {
    const number = numberBeside(page, l, heads, k)
    if (number !== null) return names(number, k)
    if ((page.lines[l].cells?.length ?? 0) > 2 || maybeAnother(page.lines[l].text, k)) return false
  }
  return false
}

/** The nearest lines before and after the pointed one that say a number, where its own says none: by them the person sees whose the value is. */
function numbersAround(page: PointPage, { line }: PointedPlace, heads: readonly string[], k: string): Pointed['numbers'] {
  const at = page.lines.indexOf(line)
  const said = (l: number): string | null => {
    const { text } = page.lines[l], number = numberBeside(page, l, heads, k)
    if (number !== null) return text.includes(number) ? text : `${text} ${number}`
    return likeKey(text, k).length > 0 ? text : null
  }
  if (said(at) !== null || numberInColumn(page, at, heads, k) !== null) return undefined
  const near = (from: number, step: 1 | -1) => { for (let l = from; l >= 0 && l < page.lines.length; l += step) { const t = said(l); if (t !== null) return t.replace(LINK_MARKS, '').slice(0, 60) } return null }
  const [before, after] = [near(at - 1, -1), near(at + 1, 1)]
  return before === null && after === null ? undefined : { before, after }
}

/**
 * The line is a list's row of another thing: in the column where the thing's number stands, another one. A first column
 * holds the numbers themselves, so anything else there is another thing; any other column may hold a page's values beside
 * their headings, so there it must be written like the number (one of letters alone has no such form). Of
 * two columns, what is pointed at in the second is such a page's: 証書 No. | C-0001 below 受講番号 | T-1.
 */
const rowOfAnother = ({ line: { cells }, words }: PointedPlace, page: PointPage, k: string) => cells !== null && page.lines.some(l =>
  l.cells?.length === cells.length && l.cells.some((c, i) => (i === 0 || cells.length > 2 || cells[0].includes(said(words))) && names(c, k) && !names(cells[i], k) && (i === 0 || !/\p{N}/u.test(k) ? bare(cells[i]) !== '' : likeKey(cells[i], k).length > 0)))

/** The day the AI takes the words for, held to them: its month and day are written there, and so is its year where one is (in them or right before). */
function dayMeant({ means, line, words }: PointedPlace): PointValue | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(means ?? '')
  const day = m && new Date(`${means}T00:00:00Z`)
  if (!m || !day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== means) return null
  const own = said(words), left = (own.match(/\d+/g) ?? []).map(Number)
  const years = [...left.filter(n => n >= 1000), ...spansOf(line.text, own).map(s => Number(/(\d{4}) ?年 ?$/.exec(line.text.slice(0, s.from))?.[1] ?? m[1]))]
  const [, month, date] = /(\d{1,2}) ?月 ?(\d{1,2})/.exec(own) ?? []
  if (month !== undefined && (+month !== +m[2] || +date !== +m[3])) return null
  const has = (n: number) => { const i = left.indexOf(n); if (i >= 0) left.splice(i, 1); return i >= 0 }
  return has(+m[2]) && has(+m[3]) && years.every(y => y === +m[1]) ? { kind: 'date', value: means! } : null
}

/** The words as they are written there, whatever they read as: for a text field alone, and never told to the consultation AI. */
function textAt(line: PointedPlace['line'], words: string): PointValue {
  const value = pointedValue(line, words)
  return value.kind === 'number' || value.kind === 'date' ? { kind: 'text', value: said(words).replace(LINK_MARKS, '').trim() } : value
}

/** What the AI's words come to as the declared kind; null: nothing of it. */
function readByAi(at: PointedPlace, g: OperationGives): { value: PointValue; words: string } | null {
  const took = (value: PointValue | null, words = at.words) => value && { value, words }
  // A day pointed at without its time (2026-12-24T10:12) is in the middle of what is written there: the place as a whole says it.
  const place = g.kind === 'date' ? cellsOf(at.line).filter(c => c.includes(said(at.words))).map(wholeDay) : []
  if (place.length === 1 && place[0] !== null) return took({ kind: 'date', value: place[0] })
  // So is an identifier pointed at without the word it is written with (the 1042 of No.1042).
  const run = g.kind === 'code' && pointedValue(at.line, at.words).kind === 'unsure' ? runAround(at.line, at.words) : null
  const words = run ?? at.words
  const value = pointedValue(at.line, words)
  if (value.kind === 'unsure') return null
  if (g.kind === 'text') return took(textAt(at.line, at.words))
  if (g.kind === 'choice') {
    // The company's own words for another choice, there as a whole, are not the AI's to read otherwise.
    const declared = [at.words, ...cellsOf(at.line).filter(c => c.includes(said(at.words)))].map(t => choiceSaid(choicesOf(g), said(t)))
    return at.means !== undefined && Object.keys(g.options ?? {}).includes(at.means) && declared.every(d => d === null || d === at.means) ? took({ kind: 'choice', value: at.means }) : null
  }
  if (value.kind === g.kind) return took(value, words)
  const whole = cellValue(g, words)
  if (whole !== null) return took(JSON.parse(whole) as PointValue, words)
  // An identifier written with a word of its own (No.1042, 第1042号) stays as it is written there.
  return took(g.kind === 'date' ? dayMeant(at) : g.kind === 'code' && value.kind === 'text' && /\p{N}/u.test(value.value) ? value : null, words)
}

/** Something else stands with the words in their place (取消 1,200円, 1,200円（税込）): they are not all that is said there. */
const besides = ({ line, words }: PointedPlace, g: OperationGives, value: PointValue) => {
  const own = said(words).replace(LINK_MARKS, '').trim()
  return !cellsOf(line).some(c => c.includes(own) && (c.replace(LINK_MARKS, '').trim() === own || cellValue(g, c) === JSON.stringify(value)))
}

/** Why the page was not one the AI's own reading may be taken from. */
const AGAINST: ReadonlySet<SeenUnsure> = new Set(['not-there', 'not-pointed', 'cut-short', 'several'])

/** One declared value of the thing numbered `key`, where the AI pointed. The one door for it: a page and a file's rows (as `PointPage`) alike. */
export function readGive(at: PointedPlace | null, g: OperationGives, keyHeading: readonly string[], page: PointPage, key: string): PartRead {
  const k = bare(said(key)), choice = g.kind === 'choice'
  const no = (why: PartRead['why'], twice = false): PartRead => ({ value: { kind: 'unsure' }, line: null, why, ...(twice ? { twice: true as const } : {}) })
  const seen = readOwn(at, { heading: headingOf(g), keyHeading: keyHeading.length > 0 ? keyHeading : null, state: choice, value: s => (choice ? choiceSaid(choicesOf(g), s) : cellValue(g, s)) }, page, key)
  const heads = headsOn(page, keyHeading)
  const two = seen.kind === 'seen' ? [] : rowsNamed(page, k, heads)
  if (two.length > 0 && (!at || seen.kind === 'unsure' && seen.why === 'several' || two.includes(at.line))) return no('several', true)
  if (!at || (seen.kind === 'unsure' && AGAINST.has(seen.why))) return no(seen.kind === 'unsure' ? seen.why : 'not-pointed')
  const around = aroundOf(page, at.line, at.words)
  const sure = seen.kind === 'seen' && seen.read.where === 'list' || withItsNumber(page, at, heads, k) ? { numberSure: true as const } : {}
  // The AI's own word that it is not what it says as it stands; and of a number, a scale over its column or beside it and a
  // sign in the place before it: they can only say no. (A choice is taken by what is said, not as it stands.)
  if (!choice && !at.plain) return no('altered')
  if (g.kind === 'number' && ([at.line.text, ...around.over, ...(seen.kind === 'seen' ? [seen.read.headings.state] : [])].some(saysScale) || signBefore(at) || (seen.kind !== 'seen' && changed(at)))) return no('altered')
  if (seen.kind === 'seen') {
    const value: PointValue = choice ? { kind: 'choice', value: seen.value } : g.kind === 'text' ? textAt(at.line, seen.value) : JSON.parse(seen.value) as PointValue
    if (value.kind !== 'unsure') return { value, line: seen.line, around, why: null, ...sure }
  }
  if (ofAnother(page, at.line, heads, k) || rowOfAnother(at, page, k)) return no('not-its-own')
  const read = readByAi(at, g)
  if (!read) return no(seen.kind === 'unsure' ? seen.why : 'other-words')
  const numbers = numbersAround(page, at, heads, k)
  return { value: read.value, line: evidence(at.line.text, at.words), around, why: null, byAi: besides({ ...at, words: read.words }, g, read.value) ? 'part' : 'whole', ...(numbers ? { numbers } : {}), ...sure }
}

/** The values of `asked` (names of `gives`) of the thing numbered `key`, in their order; null when the AI's answer is not in its form. */
export function readPart(answer: string, op: BrowserSkillOperation, asked: readonly string[], page: PointPage, key: string): PartRead[] | null {
  const keyHeading = Object.values(op.takes).find(t => t.key)!.heading
  return pointedPlaces(answer, asked.length, page)?.map((at, i) => readGive(at, op.gives[asked[i]], keyHeading, page, key)) ?? null
}
