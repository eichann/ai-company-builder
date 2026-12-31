/**
 * 「会議で分かったこと」: what the first reading of a meeting's minutes keeps for later work — a short statement, the
 * minutes' own words it rests on, and who said it as the AI read it. The minutes themselves are never kept: only these
 * short quotes, each found in the minutes by the server, within the limits below.
 *
 * Pure: the limits, and what is wrong with a set of findings against the minutes' documents.
 */
import { comparableQuote, MINUTES_QUOTE_MAX, MINUTES_QUOTE_MIN } from './minutes'
import { CUT_END_LINE, SKIP_MARK_TAIL } from './outside-text'

export const FINDINGS_MAX = 20
export const FINDING_TEXT_MAX = 120
export const FINDING_SPEAKER_MAX = 60
/** All quotes of one meeting together: at most this, and at most this share of the minutes (a short one is never kept whole). */
export const FINDING_QUOTES_TOTAL_MAX = 3000
export const FINDING_QUOTES_SHARE_MAX = 0.2
/** A statement sharing this many characters in a row with its quote is that quote again. */
const COPIED_RUN = 40

/** `saidBy` is the AI's reading: nothing here or on the server can check it. */
export interface MeetingFindingInput { text: string; quote: string; saidBy: string | null }

export type FindingProblem =
  | 'text-length' | 'quote-length' | 'speaker-length'
  /** The words are not in the minutes as they are. */
  | 'quote-not-found'
  /** The statement is the quote again: it would outlive the quote, which is erased after three years. */
  | 'quote-in-text'
  /** The quote runs over two speakers of the transcript and carries a name: who said it is shown to fewer people. */
  | 'speaker-in-quote'
  /** What is already kept of these minutes, with the findings before it, fills what may be. */
  | 'over-limit'

/** One document of the minutes as its provider gave it, without anything ACB added. */
export interface MinutesDocument { kind: 'notes' | 'transcript'; text: string }

const inside = (n: number, min: number, max: number) => n >= min && n <= max

/** A line ACB puts into a document it cut: never the minutes' words, nor is what lies on both sides of it one sentence. */
const CUT_MARK_RE = new RegExp(`^(?:${CUT_END_LINE}|（……ここで .*${SKIP_MARK_TAIL})\\s*$`, 'm')

/** A document's words, comparable; `labels`: where a transcript's 「佐藤 健: 」 are in them. */
interface Piece { words: string; labels: Array<{ from: number; to: number }> }

function piecesOf(documents: readonly MinutesDocument[]): Piece[] {
  return documents.flatMap(d => d.text.split(CUT_MARK_RE).map((part): Piece => {
    const labels: Piece['labels'] = []
    let words = ''
    for (const raw of part.split('\n')) {
      const line = comparableQuote(raw)
      if (line === '') continue
      if (words !== '') words += ' '
      const label = d.kind === 'transcript' ? /^([^:：]{1,60})[:：] ?/.exec(line) : null
      // Times and numbers are not names.
      if (label && !/^[\d\s.\-/]+$/.test(label[1])) labels.push({ from: words.length, to: words.length + label[0].length })
      words += line
    }
    return { words, labels }
  }))
}

/**
 * Where the quote is in the minutes, and what of it is kept: itself where it runs over no speaker's name; without the name
 * it begins in (the words themselves are what is kept); 'speaker' when it runs from one speaker into the next everywhere it
 * is; null when it is nowhere.
 */
function wordsKept(quote: string, pieces: readonly Piece[]): string | 'speaker' | null {
  const q = comparableQuote(quote)
  let found: string | 'speaker' | null = null
  for (const { words, labels } of pieces) {
    for (let at = words.indexOf(q); at >= 0; at = words.indexOf(q, at + 1)) {
      const over = labels.filter(l => l.from < at + q.length && l.to > at)
      if (over.length === 0) return quote
      if (over.length === 1 && over[0].from <= at && over[0].to < at + q.length) found = quote.slice(over[0].to - at)
      else found ??= 'speaker'
    }
  }
  return found
}

function isQuoteAgain(text: string, quote: string): boolean {
  if (text === quote) return true
  for (let i = 0; i + COPIED_RUN <= text.length; i++) if (quote.includes(text.slice(i, i + COPIED_RUN))) return true
  return false
}

/**
 * The findings that may be kept, as they are kept, and what is wrong with each other one (its first problem, by its place
 * in the list). A refusal costs the member the finding, so only what must hold refuses: the words are really in the
 * minutes, the sizes, and what would show or keep more than was agreed. `earlier`: what this meeting already keeps from a
 * reading since taken back — the limits are the meeting's, not one reading's.
 */
export function checkFindings(
  items: readonly MeetingFindingInput[], documents: readonly MinutesDocument[], earlier: { count: number; quoteLength: number } = { count: 0, quoteLength: 0 },
): { keep: MeetingFindingInput[]; problems: Array<{ index: number; problem: FindingProblem }> } {
  const pieces = piecesOf(documents)
  const room = Math.min(FINDING_QUOTES_TOTAL_MAX, Math.floor(pieces.reduce((n, p) => n + p.words.length, 0) * FINDING_QUOTES_SHARE_MAX))
  let used = earlier.quoteLength
  const keep: MeetingFindingInput[] = []
  const problems: Array<{ index: number; problem: FindingProblem }> = []
  items.forEach((item, index) => {
    const sized = inside(comparableQuote(item.quote).length, MINUTES_QUOTE_MIN, MINUTES_QUOTE_MAX)
    const words = sized ? wordsKept(item.quote, pieces) : null
    const quote = comparableQuote(words ?? '')
    const problem: FindingProblem | null =
      !inside(item.text.length, 1, FINDING_TEXT_MAX) ? 'text-length'
      : !sized ? 'quote-length'
      : item.saidBy !== null && !inside(item.saidBy.length, 1, FINDING_SPEAKER_MAX) ? 'speaker-length'
      : words === null ? 'quote-not-found'
      : words === 'speaker' ? 'speaker-in-quote'
      : quote.length < MINUTES_QUOTE_MIN ? 'quote-length'
      : isQuoteAgain(comparableQuote(item.text), quote) ? 'quote-in-text'
      : earlier.count + keep.length >= FINDINGS_MAX || used + quote.length > room ? 'over-limit'
      : null
    if (problem) { problems.push({ index, problem }); return }
    used += quote.length
    keep.push({ ...item, quote: words as string })
  })
  return { keep, problems }
}
