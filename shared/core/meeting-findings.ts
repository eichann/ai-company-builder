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
/** A statement holding its quote's words is a copy of them only when the quote is at least this long (「150万円」 is not). */
const COPIED_QUOTE_MIN = 20

/** `saidBy` is the AI's reading: nothing here or on the server can check it. */
export interface MeetingFindingInput { text: string; quote: string; saidBy: string | null }

export type FindingProblem =
  | 'text-length' | 'quote-length' | 'speaker-length'
  /** The words are not in the minutes as they are. */
  | 'quote-not-found'
  /** The statement repeats the quote: it would outlive the quote, which is erased after three years. */
  | 'quote-in-text'
  /** The quote carries a transcript's 「名前:」: who said it goes in `saidBy`, which fewer people see. */
  | 'speaker-in-quote'
  /** The quotes before it already fill what may be kept of these minutes. */
  | 'quotes-total'

/** One document of the minutes as its provider gave it, without anything ACB added. */
export interface MinutesDocument { kind: 'notes' | 'transcript'; text: string }

const inside = (n: number, min: number, max: number) => n >= min && n <= max

/** The names a transcript's lines start with (「佐藤 健: …」); times and numbers are not names. */
function speakerLabels(documents: readonly MinutesDocument[]): Set<string> {
  const out = new Set<string>()
  for (const d of documents) {
    if (d.kind !== 'transcript') continue
    for (const line of d.text.split('\n')) {
      const label = comparableQuote(/^([^:：]{1,60})[:：]/.exec(line)?.[1] ?? '')
      if (label !== '' && !/^[\d\s.\-/]+$/.test(label)) out.add(label)
    }
  }
  return out
}

function carriesSpeaker(quote: string, labels: ReadonlySet<string>, saidBy: string | null): boolean {
  const q = comparableQuote(quote).replace(/\s*[:：]/g, ':')
  const names = saidBy ? [...labels, comparableQuote(saidBy)] : [...labels]
  // A quote may begin in the middle of a name (「健: …」).
  const head = /^([^:]+):/.exec(q)?.[1]
  return names.some(n => n !== '' && (q.includes(`${n}:`) || (head !== undefined && n.endsWith(head))))
}

/** What is wrong with each finding (its first problem), by its place in the list; empty = all may be kept. */
export function findingProblems(items: readonly MeetingFindingInput[], documents: readonly MinutesDocument[]): Array<{ index: number; problem: FindingProblem }> {
  const labels = speakerLabels(documents)
  // Once per document: a long transcript is not folded again for every quote.
  const texts = documents.map(d => comparableQuote(d.text))
  const room = Math.min(FINDING_QUOTES_TOTAL_MAX, Math.floor(documents.reduce((n, d) => n + d.text.length, 0) * FINDING_QUOTES_SHARE_MAX))
  let used = 0
  const out: Array<{ index: number; problem: FindingProblem }> = []
  items.forEach((item, index) => {
    const quote = comparableQuote(item.quote)
    const problem: FindingProblem | null =
      !inside(item.text.length, 1, FINDING_TEXT_MAX) ? 'text-length'
      : !inside(quote.length, MINUTES_QUOTE_MIN, MINUTES_QUOTE_MAX) || item.quote.length > MINUTES_QUOTE_MAX ? 'quote-length'
      : item.saidBy !== null && !inside(item.saidBy.length, 1, FINDING_SPEAKER_MAX) ? 'speaker-length'
      : !texts.some(t => t.includes(quote)) ? 'quote-not-found'
      : quote.length >= COPIED_QUOTE_MIN && comparableQuote(item.text).includes(quote) ? 'quote-in-text'
      : carriesSpeaker(item.quote, labels, item.saidBy) ? 'speaker-in-quote'
      : used + item.quote.length > room ? 'quotes-total'
      : null
    if (problem) out.push({ index, problem })
    else used += item.quote.length
  })
  return out
}
