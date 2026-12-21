/**
 * 「会議で分かったこと」: what the first reading of a meeting's minutes keeps for later work — a short statement, the
 * minutes' own words it rests on, and who said it as the AI read it. The minutes themselves are never kept: only these
 * short quotes, each found in the minutes by the server, within the limits below.
 *
 * Pure: the limits, and what is wrong with a set of findings against the minutes' documents.
 */
import { comparableQuote, MINUTES_QUOTE_MAX, MINUTES_QUOTE_MIN } from './minutes'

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

/**
 * The documents' own words, comparable, and the names a transcript's lines start with (「佐藤 健: …」). A line of its own in
 * 【】 is ACB's (a tab's name, 「長いため…省きました」): never the minutes' words, nor is what lies on both sides of it one.
 */
function wordsOf(documents: readonly MinutesDocument[]): { pieces: string[]; length: number; speakers: string[] } {
  const parts = documents.flatMap(d => d.text.split(/^【.*】\s*$/m))
  const names = documents.filter(d => d.kind === 'transcript')
    .flatMap(d => [...d.text.matchAll(/^([^:：\n]{1,60})[:：]/gm)].map(m => comparableQuote(m[1])))
    // Times and numbers are not names.
    .filter(n => n !== '' && !/^[\d\s.\-/]+$/.test(n))
  return { pieces: parts.map(comparableQuote), length: parts.reduce((n, t) => n + t.length, 0), speakers: [...new Set(names)] }
}

/** The quote without the transcript's 「名前:」 it begins with, whole or cut (「健: …」): the words themselves are what is kept. */
function withoutSpeaker(quote: string, speakers: readonly string[]): string {
  const m = /^([^:：]{1,60})[:：]\s*/.exec(quote)
  const head = m ? comparableQuote(m[1]) : ''
  return m && head !== '' && speakers.some(s => s.endsWith(head)) ? quote.slice(m[0].length) : quote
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
  const { pieces, length, speakers } = wordsOf(documents)
  const room = Math.min(FINDING_QUOTES_TOTAL_MAX, Math.floor(length * FINDING_QUOTES_SHARE_MAX))
  let used = earlier.quoteLength
  const keep: MeetingFindingInput[] = []
  const problems: Array<{ index: number; problem: FindingProblem }> = []
  items.forEach((item, index) => {
    const kept = { ...item, quote: withoutSpeaker(item.quote, speakers) }
    const quote = comparableQuote(kept.quote)
    const problem: FindingProblem | null =
      !inside(item.text.length, 1, FINDING_TEXT_MAX) ? 'text-length'
      : !inside(quote.length, MINUTES_QUOTE_MIN, MINUTES_QUOTE_MAX) ? 'quote-length'
      : item.saidBy !== null && !inside(item.saidBy.length, 1, FINDING_SPEAKER_MAX) ? 'speaker-length'
      : !pieces.some(p => p.includes(quote)) ? 'quote-not-found'
      : isQuoteAgain(comparableQuote(item.text), quote) ? 'quote-in-text'
      : speakers.some(s => [`${s}:`, `${s}：`, `${s} :`, `${s} ：`].some(label => quote.includes(label))) ? 'speaker-in-quote'
      : earlier.count + keep.length >= FINDINGS_MAX || used + quote.length > room ? 'over-limit'
      : null
    if (problem) { problems.push({ index, problem }); return }
    used += quote.length
    keep.push(kept)
  })
  return { keep, problems }
}
