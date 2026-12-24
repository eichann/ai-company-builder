/**
 * A look at one page (「決めた1ページを読むだけ」): the page of one thing (a request's, an order's) is opened by its address and
 * a few asked items are read off it. The AI only **points**: for each item, the line of the page and the words on it. The app
 * reads the value from its own copy of that line, so nothing the AI (or a page talking to it) writes can become an answer;
 * what cannot be read for certain is 「分からない」 (`unsure`), never a guess.
 *
 * Any site and any caller (a press, a time of day): no site word, no business word and no schedule here. Pure.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE, browserPageAsksSignIn, dateFieldValue, sameDomainPath, type BrowserPageSnapshot } from './browser-browse'

export const BROWSER_LOOK_LIMITS = Object.freeze({ target: 100, items: 10, label: 40, choices: 30, words: 60, evidence: 200 })
const L = BROWSER_LOOK_LIMITS

/**
 * What a look may bring back, all of it: a number, a date, or one of the choices the caller gave. **The one place that
 * decides it** (`LookItem` asks, `readLookValue` reads, `LookValue` leaves): the page's free words are not among them, so
 * records and the consultation AI never receive any.
 */
export type LookItem = { label: string } & (
  | { kind: 'number' }
  | { kind: 'date' }
  /** `words`: how the page writes this choice; `value`: the caller's own id for it, the only thing that is answered. */
  | { kind: 'choice'; choices: ReadonlyArray<{ value: string; words: readonly string[] }> }
)
export type LookValue =
  | { kind: 'number'; value: number }
  /** YYYY-MM-DD */
  | { kind: 'date'; value: string }
  | { kind: 'choice'; value: string }
  | { kind: 'unsure' }

export interface LookQuestion {
  /** The page's address on the site (`/…`). */
  path: string
  /** What identifies the thing on that page (its number): a page without it is not the page asked for. */
  target: string
  items: readonly LookItem[]
}

/** Why nothing was read. `need-login` is told apart so the person can be asked to sign in. */
export const BROWSER_LOOK_WHYS = [
  'need-login',
  /** The page came whole, and what was asked for is not on it. */
  'not-found',
  /** The site showed another page than the one asked for (a sign-in with no password field yet, a home page…). */
  'moved',
  /** This way cannot see it: the page does not draw by reading alone, did not load, or is too long to find it on. */
  'cannot-see',
  'busy', 'not-allowed', 'interrupted', 'failed',
] as const
export type BrowserLookWhy = typeof BROWSER_LOOK_WHYS[number]

export type BrowserLookOutcome =
  /**
   * `answers`: one per item, in order. `memberOnly.lines`: the page's own line each answer was read from, for the member's
   * screen only — outside text, never for a record or the consultation AI.
   */
  | { kind: 'read'; answers: LookValue[]; memberOnly: { lines: Array<string | null> } }
  | { kind: 'not-read'; why: BrowserLookWhy }

// ── Words on a line ─────────────────────────────────────────────────────────────────────────────────────────────────

/** Compared in one form: full-width letters and digits as the narrow ones, brackets as outside text shows them. */
const said = (s: string): string => outsideValue(s.normalize('NFKC')).outside.replace(/\s+/g, ' ').trim()

/** The page's lines as the AI is shown them and as its answers are checked. */
export const lookLines = (text: string): string[] => text.split('\n').map(said).filter(l => l !== '')

interface Span { from: number; to: number }
function spansOf(line: string, words: string): Span[] {
  const found: Span[] = []
  for (let at = line.indexOf(words); words !== '' && at >= 0; at = line.indexOf(words, at + 1)) found.push({ from: at, to: at + words.length })
  return found
}
const inside = (a: Span, b: Span) => a.from >= b.from && a.to <= b.to
const LETTER = /\p{L}/u
const DIGIT = /\p{N}/u
/** Not a part of a longer word or number: 承認 in 未承認, 12 in 120. */
function whole(line: string, s: Span): boolean {
  const parts = (edge: string, next: string) => LETTER.test(next) || (DIGIT.test(edge) && DIGIT.test(next))
  return !parts(line[s.from], line[s.from - 1] ?? '') && !parts(line[s.to - 1], line[s.to] ?? '')
}

/** Whether the thing's number is on the page as itself (R-1042, never within R-10421 or XR-1042). */
export function lookTargetOn(lines: readonly string[], target: string): boolean {
  const t = said(target)
  const joins = /[\p{N}A-Za-z_-]/u
  return lines.some(line => spansOf(line, t).some(s => !joins.test(line[s.from - 1] ?? '') && !joins.test(line[s.to] ?? '')))
}

/** One answer the line gives, and where it stands on it. */
type Reading = Span & { value: LookValue }

const DATE_RE = /(?<!\p{N})\d{4} ?(?:[-/.]|年) ?\d{1,2} ?(?:[-/.]|月) ?\d{1,2}(?!\p{N})/gu
/** A number standing alone: not a part of a date, a time, a code (R-1042), a part of 1万2000 or a negative in brackets' style (▲). */
const NUMBER_RE = /(?<![\p{N}A-Za-z.,/:_▲△−年月-]|[兆億万千百] ?)-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?![\p{N}A-Za-z/:_-]|[.,]\p{N}| ?[兆億万千百年月])/gu

/** Everything on the line that could answer the item. */
function readings(item: LookItem, line: string): Reading[] {
  switch (item.kind) {
    case 'number':
      return [...line.matchAll(NUMBER_RE)].map(m => ({ from: m.index, to: m.index + m[0].length, value: { kind: 'number', value: Number(m[0].replace(/,/g, '')) } }))
    case 'date':
      return [...line.matchAll(DATE_RE)].flatMap(m => {
        const value = dateFieldValue('date', m[0])
        return value ? [{ from: m.index, to: m.index + m[0].length, value: { kind: 'date' as const, value } }] : []
      })
    case 'choice': {
      const all = item.choices.flatMap(c => c.words.flatMap(w => spansOf(line, said(w)).filter(s => whole(line, s)).map(s => ({ ...s, value: { kind: 'choice' as const, value: c.value } }))))
      // The longest words win: 「一部 承認」 is not also 「承認」.
      return all.filter(a => !all.some(b => inside(a, b) && b.to - b.from > a.to - a.from))
    }
  }
}

/** The item's value where the AI pointed: exactly one reading touching the words it named, else unsure. */
export function readLookValue(item: LookItem, line: string, words: string): LookValue {
  const named = spansOf(line, said(words))
  // Overlapping, not only within: words cut short (承認 of 未承認, 100 of 1,100) lead to what the line really says there.
  const found = readings(item, line).filter(r => named.some(n => n.from < r.to && r.from < n.to))
  const values = new Set(found.map(r => JSON.stringify(r.value)))
  return values.size === 1 ? found[0].value : { kind: 'unsure' }
}

// ── The AI's part ───────────────────────────────────────────────────────────────────────────────────────────────────

export const BROWSER_LOOK_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"answers":[{"item":<items の番号>,"line":<行の番号>,"words":"<その行にある、答えの文字をそのまま>"}]}',
  'target について、items の答えが書いてある所を page から探す。どの項目も1つずつ返し、書いていない・決めきれない項目は "line":null にする。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

/** All the AI is given: the thing, the items and the page's numbered lines. */
export function lookMaterial(q: LookQuestion, lines: readonly string[]): { target: OutsideValue; items: unknown[]; page: OutsideValue } {
  return {
    target: outsideValue(q.target),
    items: q.items.map((item, i) => ({ item: i + 1, label: item.label, ...(item.kind === 'choice' ? { oneOf: item.choices.flatMap(c => c.words) } : { kind: item.kind }) })),
    page: { outside: lines.map((line, i) => `${i + 1}: ${line}`).join('\n') },
  }
}

/** The AI's answer, each place checked against the page; null when it is not in its form at all. */
export function readLookAnswer(text: string, items: readonly LookItem[], lines: readonly string[]): Pick<Extract<BrowserLookOutcome, { kind: 'read' }>, 'answers' | 'memberOnly'> | null {
  let v: unknown
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  const given = (v as { answers?: unknown } | null)?.answers
  if (!Array.isArray(given)) return null
  const read = items.map((item, i): { value: LookValue; line: string | null } => {
    const own = given.filter(a => (a as { item?: unknown } | null)?.item === i + 1) as Array<{ line?: unknown; words?: unknown }>
    const [a] = own
    const line = own.length === 1 && Number.isSafeInteger(a.line) ? lines[(a.line as number) - 1] : undefined
    const value: LookValue = line !== undefined && typeof a.words === 'string' ? readLookValue(item, line, a.words) : { kind: 'unsure' }
    return { value, line: value.kind === 'unsure' ? null : line!.slice(0, L.evidence) }
  })
  return { answers: read.map(r => r.value), memberOnly: { lines: read.map(r => r.line) } }
}

// ── The question and the page ───────────────────────────────────────────────────────────────────────────────────────

/** A question that can be asked: bounded, and no words that mean two choices. */
export function lookQuestionOk(q: LookQuestion): boolean {
  const text = (s: string, max: number) => said(s) !== '' && s.length <= max
  return text(q.target, L.target) && q.items.length >= 1 && q.items.length <= L.items && q.items.every(item => {
    if (!text(item.label, L.label)) return false
    if (item.kind !== 'choice') return true
    const words = item.choices.flatMap(c => c.words.map(w => ({ value: c.value, w: said(w) })))
    return item.choices.length >= 1 && item.choices.length <= L.choices && item.choices.every(c => c.words.length >= 1 && c.words.every(w => text(w, L.words)))
      && words.every(a => words.every(b => a.w !== b.w || a.value === b.value))
  })
}

/** The page that came: ready to be read, or why not. `writesRefused`: the page asked the site for something by a write. */
export function lookPageProblem(q: LookQuestion, page: BrowserPageSnapshot, host: string, writesRefused: boolean): BrowserLookWhy | null {
  if (browserPageAsksSignIn(page)) return 'need-login'
  const asked = sameDomainPath(`https://${host}${q.path}`, host)
  if (asked === null || page.address.split('?')[0] !== asked.split('?')[0]) return 'moved'
  if (lookTargetOn(lookLines(page.text), q.target)) return null
  return writesRefused || page.truncated ? 'cannot-see' : 'not-found'
}
