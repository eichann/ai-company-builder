/**
 * What a site's page shows of one thing (its state), for the record that thing belongs to (`seen_on_site`,
 * shared/core/seen-on-site.ts). An AI points at the place; the app decides, from its own copy of the page, whether it is the
 * thing's own state and which of the declared choices it says:
 *
 * - in a list, the row with the thing's number answers with the cell under the state's heading, and with no other cell;
 * - else the page must be the thing's own (its number stands under the number's heading, or no other number like it is
 *   there), and the state is what stands beside the state's heading. Every such heading must say the same declared choice:
 *   one that says something unknown makes the whole unsure, whatever else the page says.
 *
 * What one text says by itself (状態：承認済み) may be anyone's comment: it can speak against an answer, and is one only where
 * the page writes the number's own heading the same way. So can the state of a table's only row, whose number is not said.
 *
 * So a step of an approval route (課長 | 承認済み), a badge without a heading and another thing's state are never taken.
 * Anything else is `unsure`, never a guess, and nothing is recorded. `line` is the page's own text: for the person's screen
 * alone, never for a record or an AI. Who opens the page and when is the caller's, and so is a page whose words are not all
 * here (`BrowserPageWords.frames`): it must be told as unsure too.
 *
 * The headings and the site's words are the declaration's; none is written here. Pure.
 */
import type { FieldDef } from '../../shared/core/record-types'
import type { SeenOnSite } from '../../shared/core/seen-on-site'
import { CELLS, choiceSaid, evidence, headingSaid, pointedPlaces, said, saysWhen, spansOf, type PointItem, type PointLine, type PointPage } from './browser-point'

/** Why nothing is recorded: the number is not on the page; nothing (or two places) pointed at; the page was too long to see whole; the place is not this thing's own state; its words are none of the declared ones; the page says two things. */
export type SeenUnsure = 'not-there' | 'not-pointed' | 'cut-short' | 'not-its-own' | 'other-words' | 'several'
/** How it was read, the same for every thing on pages made alike: no number, no name, no value. */
export interface SeenRead {
  /** A row of a list, or the thing's own page. */
  where: 'list' | 'page'
  /** The declared headings it stood under. `number` null: no heading said which number the page is of, only that no other one like it is there. */
  headings: { state: string; number: string | null }
  /** The page's own words of how it is made (a list's columns): to compare, never to show or keep as it is. */
  layout: string[]
}
export type Seen =
  /** `at`: the line's place in the page's words (`BrowserPageWords.lines`), to show it. `number`: the thing's number as it stands on the page (the page's own, found there letter for letter). */
  | { kind: 'seen'; value: string; number: string; line: string; at: number; read: SeenRead }
  | { kind: 'unsure'; why: SeenUnsure; line: string | null }

type Declared = Pick<SeenOnSite, 'words' | 'stateHeading' | 'keyHeading'>
const choicesOf = (seen: Pick<Declared, 'words'>) => Object.entries(seen.words).map(([value, words]) => ({ value, words }))

/** What the AI is asked to point at: what stands under the state's headings, with the site's words for each choice. */
export const seenItem = (field: Pick<FieldDef, 'label'>, seen: Declared): Extract<PointItem, { kind: 'choice' }> =>
  ({ label: `${field.label}（見出し「${seen.stateHeading.join('」「')}」の値。途中の1人・1段の状態は答えにしない）`, kind: 'choice', choices: choicesOf(seen) })

/** Without the marks of a link and the letters nobody sees (R-1042, a zero-width space, 7 is R-10427). */
export const bare = (s: string) => s.replace(/[‹›]|\p{Cf}/gu, '').trim()
const unlinked = (s: string) => s.replace(/‹[^›]*›/g, ' ')
/** Right beside a number these make it a part of a longer one: R-10421, XR-1042, R-1042/2, R-1042.1. */
const LONGER_BEFORE = /(?:[\p{N}\p{M}\p{Script=Latin}_-]|[\p{N}\p{Script=Latin}][/.])$/u
const LONGER_AFTER = /^(?:[\p{N}\p{M}\p{Script=Latin}_-]|\/[\p{N}\p{Script=Latin}]|\.\p{N})/u
const alone = (l: string, from: number, to: number) => !LONGER_BEFORE.test(l.slice(Math.max(0, from - 2), from)) && !LONGER_AFTER.test(l.slice(to, to + 2))
/** Whether the number is on the line as itself. */
export const names = (line: string, key: string) => { const l = bare(line); return spansOf(l, key).some(s => alone(l, s.from, s.to)) }

/** Every number on `text` written the way `key` is (R-1050 beside R-1042); one of digits alone also needs as many of them. */
export function likeKey(text: string, key: string): string[] {
  const letters = /\p{L}/u.test(key)
  const form = key.replace(/\d+|[A-Za-z]+|[^\dA-Za-z]/g, r => (/\d/.test(r) ? (letters ? String.raw`\d+` : String.raw`\d{${r.length}}`) : /[A-Za-z]/.test(r) ? `[A-Za-z]{${r.length}}` : `\\u{${r.codePointAt(0)!.toString(16)}}`))
  const l = bare(text)
  return [...l.matchAll(new RegExp(form, 'gu'))].filter(m => alone(l, m.index, m.index + m[0].length)).map(m => m[0])
}

export const cellsOf = (line: PointLine) => line.cells ?? line.text.split(CELLS)

/** A heading and its value within one text (状態: 承認済み), or null. */
function inText(text: string): [heading: string, value: string] | null {
  const [, h, v] = /^([^:]{1,40}?) ?: ?(.+)$/.exec(text) ?? []
  return h === undefined ? null : [headingSaid(h), v]
}

/** The headings used as one text, null for none. */
const together = (headings: string[]) => [...new Set(headings)].sort().join('・') || null

interface Pair { heading: string; value: string; inText: boolean }
/**
 * The headings and values a line holds side by side (状態 | 承認済み | 申請日 | 12/20, 状態: 承認済み), or null when they do not
 * come out even: something stands there that is neither, and may take back what is beside it (承認済み | 取り消し). A link, a
 * date and the thing's number in a heading's place are passed over; an empty value is kept as one.
 */
export function pairsOf(line: PointLine, key: string): Pair[] | null {
  const cells = cellsOf(line)
  const pairs: Pair[] = []
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i]
    if (unlinked(c).trim() === '' || saysWhen(c) || bare(c) === key) continue
    const own = inText(c)
    if (own) pairs.push({ heading: own[0], value: own[1], inText: true })
    else if (i + 1 < cells.length) pairs.push({ heading: headingSaid(c), value: cells[++i], inText: false })
    else return null
  }
  return pairs
}

/**
 * How the thing's own page is made around its state: the headings of the table it stands in, down to the state's row (two
 * forms of one site differ there). Not the rows after it: one is often added when the state changes (承認日), and the same form would look new.
 */
function layoutOf(page: PointPage, line: PointLine, k: string): string[] {
  if (!line.cells) return ['text']
  const at = page.lines.indexOf(line)
  let top = at
  while (top > 0 && page.lines[top - 1].cells) top--
  return ['table', ...page.lines.slice(top, at + 1).flatMap(l => (pairsOf(l, k) ?? []).map(p => p.heading))]
}

/** What the page says of the thing numbered `key`, where the AI's `answer` (the point prompt's form) points; null when the answer is not in its form at all. */
export function readSeen(answer: string, seen: Declared, page: PointPage, key: string): Seen | null {
  const places = pointedPlaces(answer, 1, page)
  const choices = choicesOf(seen)
  return places && readOwn(places[0], { heading: seen.stateHeading, keyHeading: seen.keyHeading ?? null, value: s => choiceSaid(choices, s), state: true, rowSpeaks: true }, page, key)
}

/** What is read of the thing: under which heading, and what a text there comes to (null: nothing that can be taken). */
export interface OwnAsk {
  heading: readonly string[]
  keyHeading: readonly string[] | null
  value: (text: string) => string | null
  /** It is in one state at a time: another one said beside it, under no heading, speaks against it. (A date beside a date does not.) */
  state: boolean
  /** A word nobody declared on the thing's own row of a list is the answer, pointed at or not. */
  rowSpeaks?: true
}

/** The value of the thing numbered `key` at the pointed place, by the rules above; never of another thing. */
export function readOwn(at: { line: PointLine; words: string } | null, ask: OwnAsk, page: PointPage, key: string): Seen {
  const k = bare(said(key))
  const line = at ? evidence(at.line.text, at.words) : null
  const unsure = (why: SeenUnsure): Seen => ({ kind: 'unsure', why, line })
  if (k === '' || !page.lines.some(l => names(l.text, k))) return unsure(page.truncated ? 'cut-short' : 'not-there')
  const choice = ask.value
  const stateHeads = new Set(ask.heading.map(headingSaid))
  const keyHeads = ask.keyHeading ? new Set(ask.keyHeading.map(headingSaid)) : null
  const isState = (s: string) => stateHeads.has(headingSaid(s))
  // A table's headings: a row with the state's heading and no state or date on it.
  const heading = (l: PointLine) => l.cells !== null && l.cells.some(isState) && !l.cells.some(c => choice(c) !== null || (c !== '' && saysWhen(c)))
  /** The rows under each such row, down to one of another width or one that begins another table's headings. */
  const under = new Map<PointLine, string[]>()
  const headings = new Set<PointLine>()
  let head: PointLine | null = null
  for (const l of page.lines) {
    if (heading(l)) { head = l; continue }
    const cells = head?.cells
    if (!cells || l.cells?.length !== cells.length || l.cells.some((c, i) => headingSaid(c) !== '' && !isState(cells[i]) && headingSaid(c) === headingSaid(cells[i]))) { head = null; continue }
    under.set(l, cells)
    // Only a state in that column tells the headings of a table from a line of headings and values.
    if (l.cells.some((c, i) => isState(cells[i]) && choice(c) !== null)) headings.add(head!)
  }
  const listed = [...under].filter(([l, heads]) => l.cells!.some((c, i) => bare(c) === k && !isState(heads[i]) && (!keyHeads || keyHeads.has(headingSaid(heads[i])))))
  // Asked before the pointing: an AI may point at none of the words for one it was not given, and another page of the thing would then be believed. An empty cell says no word.
  const ofThing = ([row]: [PointLine, string[]]) => !!keyHeads || likeKey(row.text, k).every(n => n === k)
  if (ask.rowSpeaks && listed.filter(ofThing).some(([row, heads]) => row.cells!.some((c, i) => isState(heads[i]) && bare(c) !== '' && choice(c) === null))) return unsure('other-words')
  if (!at || said(at.words) === '' || spansOf(at.line.text, said(at.words)).length === 0) return unsure('not-pointed')
  // What would make the place doubtful may be in what is missing.
  if (page.truncated) return unsure('cut-short')

  const answered = (values: ReadonlyArray<string | null>, read: SeenRead): Seen => {
    const [value] = values
    if (value === undefined) return unsure('not-its-own')
    if (values.includes(null)) return unsure('other-words')
    return new Set(values).size === 1 ? { kind: 'seen', value: value!, number: k, line: line!, at: at.line.at, read } : unsure('several')
  }

  if (listed.length > 0) {
    if (listed.length > 1) return unsure('several')
    const [[row, heads]] = listed
    // Which of its numbers the row is of, nobody said.
    if (at.line !== row || (!keyHeads && likeKey(row.text, k).some(n => n !== k))) return unsure('not-its-own')
    const states = row.cells!.filter((_, i) => isState(heads[i])).map(choice)
    // Any word of this row that is none of the declared ones was answered above: what is left unread here is an empty cell.
    if (ask.rowSpeaks && states.includes(null)) return unsure('not-pointed')
    return answered(states, {
      where: 'list',
      headings: { state: together(heads.filter(isState).map(headingSaid))!, number: keyHeads ? together(heads.filter((h, i) => bare(row.cells![i]) === k && keyHeads.has(headingSaid(h))).map(headingSaid)) : null },
      layout: heads.map(headingSaid),
    })
  }

  const read = page.lines.filter(l => !headings.has(l)).map(l => ({ line: l, pairs: pairsOf(l, k) }))
  let numberInText = false
  let numbered: string[] = []
  if (keyHeads) {
    const numbers = read.flatMap(r => (r.pairs ?? []).filter(p => keyHeads.has(p.heading) && (/\p{N}/u.test(p.value) || !/\p{N}/u.test(k))))
    numberInText = numbers.every(p => p.inText)
    numbered = numbers.map(p => p.heading)
    if (numbers.length === 0 || numbers.some(p => bare(p.value) !== k)) return unsure('not-its-own')
  } else {
    // A link leads to other things; where the number itself is only a link, every one counts.
    const own = page.lines.some(l => names(unlinked(l.text), k))
    if (!/\d/.test(k) || page.lines.some(l => likeKey(own ? unlinked(l.text) : l.text, k).some(n => n !== k))) return unsure('not-its-own')
  }
  const states = read.flatMap(r => (r.pairs ?? []).filter(p => stateHeads.has(p.heading) && (!p.inText || numberInText)).map(p => ({ line: r.line, heading: p.heading, value: choice(p.value) })))
  const texts = page.lines.flatMap(l => cellsOf(l).map(inText)).filter(p => p !== null && stateHeads.has(p[0])).map(p => choice(p![1]))
  // A heading of the state on a line that does not come out even says something nobody can read.
  const torn = read.some(r => r.pairs === null && cellsOf(r.line).some(isState))
  if (torn || !states.some(s => s.line === at.line)) return unsure([...states.map(s => s.value), ...texts].includes(null) ? 'other-words' : 'not-its-own')
  // The same line, or one that names the thing, may say another state without a heading (a row of all the steps, a badge).
  const beside = page.lines.filter(l => names(l.text, k) || states.some(s => s.line === l)).flatMap(l => cellsOf(l).map(choice)).filter(v => v !== null)
  // A table's only row (not one of another number) may be this thing's own.
  const rows = [...under].filter(([l, heads]) => [...under.values()].filter(h => h === heads).length === 1 && !likeKey(l.text, k).some(n => n !== k))
  const only = rows.flatMap(([l, heads]) => l.cells!.filter((_, i) => isState(heads[i])).map(choice))
  const seenAt = answered([...states.map(s => s.value), ...texts], {
    where: 'page', headings: { state: together(states.map(s => s.heading))!, number: together(numbered) }, layout: layoutOf(page, at.line, k),
  })
  return seenAt.kind === 'seen' && [...(ask.state ? beside : []), ...only].some(v => v !== seenAt.value) ? unsure('several') : seenAt
}
