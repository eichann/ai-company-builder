// これを外すと起きる事故：しきい値を超える金額の変更がまとめて承認され、大きな金額が1件ずつ見られないまま外へ出る（#1343）
/**
 * 「見込みの金額はまとめて承認」 (owner decisions 2026-12-17 and 2026-12-20): a money field is always approved by a
 * person, but a company may let the small changes of one money field of a business plugin be approved together, in one
 * card per approver and window (a day, a week). This file is the one place that says which change is small enough.
 *
 * - `MoneyBatchSetting` (a checked type, shared/guardrails/gates/money-batch.mjs): the company's threshold in whole yen
 *   (`Yen`, at least 1円) and the window. Made only by `parseMoneyBatchSetting`; elsewhere a cast into one is a lint error.
 * - `underThreshold(before, after, setting)`: both the value before and the value after are whole yen (`parseYen`: text
 *   never) and strictly under the threshold in size (a discount counts by its size). A value before that is empty counts
 *   as nothing. Anything else — text, a fraction, a value at or over the threshold on either side — is not small: it is
 *   approved one by one, as before.
 * - `batchOf(changes, settingOf)`: a request is in a batch only when EVERY change it carries is a money field with a
 *   setting and is small; one other field (the stage, a second money field without a setting) and it is approved alone.
 * - `batchWindow(day, window)`: the window a request made on that company day falls in (a week starts on Monday), and its
 *   key (`day:2026-12-20`, `week:2026-12-14`): one card per key for each approver.
 */
import { parseCompanyDay, type CompanyDay } from './company-day'
import { parseYen, type Yen } from './money'

/** How long one card collects: one company day, or one week from Monday. */
export const MONEY_BATCH_WINDOWS = ['day', 'week'] as const
export type MoneyBatchWindow = typeof MONEY_BATCH_WINDOWS[number]

/** The window as the admin screen and the card say it. */
export const MONEY_BATCH_WINDOW_LABELS: Record<MoneyBatchWindow, string> = { day: '1日ごと', week: '1週間ごと（月曜から）' }

declare const moneyBatch: unique symbol
/** A company's batch setting of one money field (checked by `parseMoneyBatchSetting`). */
export type MoneyBatchSetting = Readonly<{ thresholdYen: Yen; window: MoneyBatchWindow }> & { readonly [moneyBatch]: true }

/** The largest threshold a company may set (1兆円): a bigger one would put every amount in a batch. */
export const MONEY_BATCH_MAX_YEN = 1_000_000_000_000

/** A setting from what the admin sent or the database kept, or null: a whole-yen threshold of 1円 to 1兆円 and a known window. */
export function parseMoneyBatchSetting(v: unknown): MoneyBatchSetting | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const threshold = parseYen(o.thresholdYen)
  if (threshold === null || threshold < 1 || threshold > MONEY_BATCH_MAX_YEN) return null
  if (typeof o.window !== 'string' || !(MONEY_BATCH_WINDOWS as readonly string[]).includes(o.window)) return null
  return Object.freeze({ thresholdYen: threshold, window: o.window as MoneyBatchWindow }) as MoneyBatchSetting
}

/** Whether a change of a money field is small enough for its batch: both sides whole yen (before may be empty) and under the threshold. */
export function underThreshold(before: unknown, after: unknown, setting: MoneyBatchSetting): boolean {
  const small = (y: Yen | null) => y !== null && Math.abs(y) < setting.thresholdYen
  const was = before === null || before === undefined || before === '' ? 0 : before
  return small(parseYen(was)) && small(parseYen(after))
}

/** One change a request carries (its field and its values in ACB's words). */
export interface BatchChange { field: string; before: unknown; after: unknown }

/**
 * The window a request is batched in, or null when it is approved one by one: every change is a money field with a
 * setting (`settingOf`) and under its threshold, and they all use the same window. No change → null.
 */
export function batchOf(changes: readonly BatchChange[], settingOf: (field: string) => MoneyBatchSetting | null): MoneyBatchWindow | null {
  if (changes.length === 0) return null
  let window: MoneyBatchWindow | null = null
  for (const c of changes) {
    const s = settingOf(c.field)
    if (!s || !underThreshold(c.before, c.after, s)) return null
    if (window !== null && window !== s.window) return null
    window = s.window
  }
  return window
}

/** The first day of the window holding `day` (itself for a day; the Monday on or before it for a week). */
export function batchWindowStart(day: CompanyDay, window: MoneyBatchWindow): CompanyDay {
  if (window === 'day') return day
  // Calendar arithmetic on the day itself (no moment, no time zone): its weekday, then the Monday on or before it.
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  date.setUTCDate(d - (date.getUTCDay() + 6) % 7)
  const start = parseCompanyDay(`${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`)
  if (start === null) throw new Error('batchWindowStart: not a day')
  return start
}

/** The card's key: the window and its first day (`day:2026-12-20`). */
export function batchKey(window: MoneyBatchWindow, start: CompanyDay): string {
  return `${window}:${start}`
}

/** A key back to its window and first day, or null. */
export function parseBatchKey(v: unknown): { window: MoneyBatchWindow; start: CompanyDay } | null {
  if (typeof v !== 'string') return null
  const [window, day, ...rest] = v.split(':')
  const start = parseCompanyDay(day)
  if (rest.length > 0 || !(MONEY_BATCH_WINDOWS as readonly string[]).includes(window) || start === null) return null
  const w = window as MoneyBatchWindow
  return batchWindowStart(start, w) === start ? { window: w, start } : null
}

/** The card's heading: 「12月20日の分」 / 「12月14日からの週の分」. */
export function batchTitle(window: MoneyBatchWindow, start: CompanyDay): string {
  const md = `${Number(start.slice(5, 7))}月${Number(start.slice(8, 10))}日`
  return window === 'day' ? `${md}の分` : `${md}からの週の分`
}
