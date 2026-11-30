/**
 * とまりの数 (the とまり entrance design 2026-11-30 §8-3, piece T16): what the admin may learn of how とまり is used —
 * **per-kind day totals only**. The app (T12, later) counts on the member's PC and, once a company day is over,
 * sends that day's totals in one report; the server adds them to the company's day figures, which hold no member.
 *
 * What holds, and what keeps it:
 * - **No text**: a report is a company day and a map of fixed metric codes to whole numbers
 *   (`parseTomariCountReport`, strict: any other key, a string value, a word that is not code-shaped → refused).
 *   The codes are this closed list; a code-shaped one this build does not know is dropped, never stored (a newer
 *   app may send more).
 * - **No per-person figure**: the stored figure has no member column (`server/src/db/schema/tomari.ts`); the
 *   admin's read answers a figure only when at least `TOMARI_COUNTS_MIN_MEMBERS` (5) different members count in it.
 * - **A shown figure never moves**: a day's report is taken only while the day is in
 *   `tomariReportDays` (yesterday back `TOMARI_REPORT_LATE_DAYS`), and the admin sees only days before that
 *   (`tomariShownDays`): the two windows never overlap, so a late report cannot be read as the difference
 *   between two reads.
 *
 * Pure: imports only sibling core modules (server/tests/unit/core-purity.test.ts).
 */
import { addDays, isCalendarDate } from './business-days'

/**
 * The metric codes (§8-3), each a count for one member's company day. Additive only: a code is stored data, so it is
 * never renamed or given another meaning; a new measure is a new code.
 */
export const TOMARI_COUNT_METRICS = [
  // 話しかけた回数, and how each ended.
  'spoke', 'settled_here', 'handed_to_consultation', 'cannot_here',
  // 最初の答えまでの時間 (とまりの速さ), one count per answer in its bucket.
  'first_answer_lt5s', 'first_answer_lt15s', 'first_answer_lt60s', 'first_answer_ge60s',
  // 頼んだことの行き先 (counted when the day ends, one per request open that day).
  'request_done', 'request_waiting', 'request_stopped', 'request_your_turn', 'request_unknown',
  // 「あなたの番」になってから本人が動くまで, and those answered with ［答える］.
  'your_turn_acted_lt10m', 'your_turn_acted_lt1h', 'your_turn_acted_lt1d', 'your_turn_acted_ge1d', 'your_turn_answered_button',
  // 「あれ」が通じた／聞き直した.
  'that_understood', 'that_asked_again',
  // まとめ直し: how often, 「あれ」 missed after one, the member's setting moved longer / shorter.
  'compacted', 'that_missed_after_compaction', 'compaction_setting_longer', 'compaction_setting_shorter',
  // メモ作りの失敗.
  'memo_failed',
  // 「（30分 動きがありません）」 shown, then opened / left.
  'stale_shown', 'stale_opened', 'stale_left',
  // レビューの終わりの選択.
  'review_end_ai_fix', 'review_end_later', 'review_end_ask_person',
  // 「昨日から」 pressed / closed.
  'since_yesterday_pressed', 'since_yesterday_closed',
  // ほかの相談とのやりとり.
  'relay_sent', 'relay_during_work', 'relay_after_work', 'relay_not_delivered', 'relay_suggested', 'relay_suggested_pressed', 'relay_corrected',
  // カードの［やめる］・［取り消す］, 「忘れて」.
  'card_cancelled', 'card_undone', 'forget_pressed',
  // 1日に使った AI の量, in thousands of tokens.
  'ai_tokens_k',
] as const
export type TomariCountMetric = typeof TOMARI_COUNT_METRICS[number]

/**
 * Members who sent a report that day: the server's own figure (no app sends it), so a ratio such as 話しかけた回数 per
 * member can be read. Shown, like every figure, only from 5 members.
 */
export const TOMARI_REPORTED = 'reported'

export function isTomariCountMetric(value: unknown): value is TomariCountMetric {
  return typeof value === 'string' && (TOMARI_COUNT_METRICS as readonly string[]).includes(value)
}

/** A figure is shown only when at least this many different members count in it (k = 5, as 気づきの数). */
export const TOMARI_COUNTS_MIN_MEMBERS = 5
/** Company days the admin's read covers. */
export const TOMARI_COUNTS_DAYS = 28
/** A day's report is taken from the next day until this many days after it (a PC closed over a weekend still sends Friday's). */
export const TOMARI_REPORT_LATE_DAYS = 3
/** One member's count for one metric and day, at most (`ai_tokens_k`: thousands of tokens). Over it the report is refused. */
export const TOMARI_COUNT_MAX = 10_000
export const TOMARI_TOKENS_K_MAX = 1_000_000
/** Keys in one report's `counts`, at most. */
export const TOMARI_REPORT_MAX_KEYS = 200
/**
 * Who already reported a day is kept this many days past the report window, so a server clock stepped back (NTP, a
 * restored snapshot) cannot open a day again for a second report of the same member.
 */
export const TOMARI_REPORTERS_KEPT_EXTRA_DAYS = 7

/**
 * Metrics that add up to, or are parts of, one whole (話しかけた回数 and how each ended and how fast it was answered; the
 * buckets of one time; where requests went…). A figure under the floor could be found by subtracting the shown parts
 * from the shown whole, so **a family is answered only when every one of its figures there is from 5 members** —
 * one hidden part hides the whole family. A metric in no family stands alone.
 */
export const TOMARI_COUNT_FAMILIES: ReadonlyArray<ReadonlyArray<TomariCountMetric>> = [
  ['spoke', 'settled_here', 'handed_to_consultation', 'cannot_here', 'first_answer_lt5s', 'first_answer_lt15s', 'first_answer_lt60s', 'first_answer_ge60s'],
  ['request_done', 'request_waiting', 'request_stopped', 'request_your_turn', 'request_unknown'],
  ['your_turn_acted_lt10m', 'your_turn_acted_lt1h', 'your_turn_acted_lt1d', 'your_turn_acted_ge1d', 'your_turn_answered_button'],
  ['that_understood', 'that_asked_again', 'compacted', 'that_missed_after_compaction', 'compaction_setting_longer', 'compaction_setting_shorter'],
  ['stale_shown', 'stale_opened', 'stale_left'],
  ['review_end_ai_fix', 'review_end_later', 'review_end_ask_person'],
  ['since_yesterday_pressed', 'since_yesterday_closed'],
  ['relay_sent', 'relay_during_work', 'relay_after_work', 'relay_not_delivered', 'relay_suggested', 'relay_suggested_pressed', 'relay_corrected'],
  ['card_cancelled', 'card_undone', 'forget_pressed'],
]

/**
 * What the admin may see of one day: from its stored figures (metric, count, how many members), only those from at
 * least `TOMARI_COUNTS_MIN_MEMBERS` members, and of a family only when none of its figures is under the floor.
 * Unknown metrics are left out. A metric with no figure at all counts as 0 and hides nothing (subtracting gives 0).
 */
export function shownTomariFigures(figures: ReadonlyArray<{ metric: string; count: number; members: number }>): {
  reported: number | null
  counts: Partial<Record<TomariCountMetric, number>>
} {
  const under = new Set(figures.filter(f => f.members < TOMARI_COUNTS_MIN_MEMBERS).map(f => f.metric))
  const hiddenFamily = new Set(TOMARI_COUNT_FAMILIES.filter(fam => fam.some(m => under.has(m))).flat())
  let reported: number | null = null
  const counts: Partial<Record<TomariCountMetric, number>> = {}
  for (const f of figures) {
    if (under.has(f.metric)) continue
    if (f.metric === TOMARI_REPORTED) reported = f.count
    else if (isTomariCountMetric(f.metric) && !hiddenFamily.has(f.metric)) counts[f.metric] = f.count
  }
  return { reported, counts }
}

/** What a stored code looks like (also the table's CHECK): lower-case ASCII, digits, `_`, at most 48. */
const CODE_RE = /^[a-z][a-z0-9_]{0,47}$/

export interface TomariCountReport {
  day: string
  /** Known metrics with a count above 0, in the list's order. */
  counts: Array<{ metric: TomariCountMetric; count: number }>
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * A report as the app sends it: `{ day: 'YYYY-MM-DD', counts: { <metric>: <whole number> } }` and nothing else.
 * Null when anything is off — another key, a string or fraction as a count, a key that is not code-shaped (so no
 * sentence can ride in a key), a count over its maximum. Code-shaped keys this build does not know are dropped.
 */
export function parseTomariCountReport(body: unknown): TomariCountReport | null {
  if (!isObject(body)) return null
  if (Object.keys(body).some(k => k !== 'day' && k !== 'counts')) return null
  if (!isCalendarDate(body.day) || !isObject(body.counts)) return null
  const entries = Object.entries(body.counts)
  if (entries.length > TOMARI_REPORT_MAX_KEYS) return null
  const known = new Map<TomariCountMetric, number>()
  for (const [key, value] of entries) {
    if (!CODE_RE.test(key)) return null
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null
    if (!isTomariCountMetric(key)) continue
    if (value > (key === 'ai_tokens_k' ? TOMARI_TOKENS_K_MAX : TOMARI_COUNT_MAX)) return null
    known.set(key, value)
  }
  return { day: body.day, counts: TOMARI_COUNT_METRICS.filter(m => (known.get(m) ?? 0) > 0).map(m => ({ metric: m, count: known.get(m)! })) }
}

/** The company days a report may be for, given the company's today: yesterday back `TOMARI_REPORT_LATE_DAYS` days, inclusive. */
export function tomariReportDays(today: string): { from: string; to: string } {
  return { from: addDays(today, -TOMARI_REPORT_LATE_DAYS), to: addDays(today, -1) }
}

/**
 * The company days the admin sees, given today: `TOMARI_COUNTS_DAYS` days ending the day before the report window
 * begins — days no report can change any more.
 */
export function tomariShownDays(today: string): { from: string; to: string } {
  const to = addDays(tomariReportDays(today).from, -1)
  return { from: addDays(to, -(TOMARI_COUNTS_DAYS - 1)), to }
}
