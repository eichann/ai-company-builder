// これを外すと起きる事故：文字で書かれた金額が空の欄に見えたまま反映され、2027年12月が「12月」と出て年を取り違える（#1268）
/**
 * Money and the month it is counted in: 円 (`Yen`) and 年月 (`YearMonth`), made only here.
 *
 * Before (#1268, audit H10 / H11 of 2026-12-17): an amount was any `number` and a month any `string`. An AI wrote a 金額
 * as the text 「"100000"」, the card's number field showed it empty, and it was still applied; the one month display
 * printed 「12月」, so 2026年12月 and 2027年12月 read the same on the confirmation and the undo screens.
 *
 * - `Yen`: whole yen, a safe integer (negative allowed: a discount). A value written as text is never one
 *   (`parseYen`); digits typed or written as text become one only through `yenFromDigits`, which reads plain digits
 *   and nothing else (never 万, a decimal or a guess).
 * - `YearMonth`: `YYYY-MM` with a real month, always with its year. Shown only by `yearMonthText` (「2027年12月」).
 *
 * Both are checked types (shared/guardrails/gates/money.mjs): elsewhere `x as Yen` / `x as YearMonth` is a lint error,
 * so a value reaches a place that takes one only through these functions. They stay a plain number / string at run
 * time, so JSON, IPC and the database carry them unchanged.
 */

declare const yen: unique symbol
declare const yearMonth: unique symbol

/** Whole yen (checked by `parseYen` / `yenFromDigits`). */
export type Yen = number & { readonly [yen]: true }
/** A month with its year, `YYYY-MM` (checked by `parseYearMonth`). */
export type YearMonth = string & { readonly [yearMonth]: true }

/** An amount of whole yen, or null. Only a number: text — even 「100000」 — is not money here (`yenFromDigits` reads typed digits). */
export function parseYen(v: unknown): Yen | null {
  return typeof v === 'number' && Number.isSafeInteger(v) ? (v as Yen) : null
}

const WIDE: Record<string, string> = { '０': '0', '１': '1', '２': '2', '３': '3', '４': '4', '５': '5', '６': '6', '７': '7', '８': '8', '９': '9', '，': ',', '－': '-' }
const DIGITS_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)$/

/**
 * Whole yen written as digits — ASCII or full-width, commas between thousands, 円 at the end (「100,000」「１００，０００円」) —
 * or a number that already is whole yen. Anything else (「30万円」, 「1000.5」, other digit-like characters) is null: the
 * caller says what is wrong and applies nothing.
 */
export function yenFromDigits(v: unknown): Yen | null {
  if (typeof v !== 'string') return parseYen(v)
  const t = v.trim().replace(/[０-９，－]/g, c => WIDE[c]).replace(/円$/, '')
  return DIGITS_RE.test(t) ? parseYen(Number(t.replace(/,/g, ''))) : null
}

/** 「1,200,000円」. */
export function yenText(y: Yen): string {
  return `${y.toLocaleString('ja-JP')}円`
}

const YEAR_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/

/** A month with its year (`2027-12`), or null. */
export function parseYearMonth(v: unknown): YearMonth | null {
  return typeof v === 'string' && YEAR_MONTH_RE.test(v) ? (v as YearMonth) : null
}

/** The month of a calendar's year and month (1–12), or null. */
export function yearMonthOf(year: number, month: number): YearMonth | null {
  if (!Number.isInteger(year) || year < 1 || year > 9999 || !Number.isInteger(month)) return null
  return parseYearMonth(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`)
}

/** The one way a month is shown: always with its year (「2027年12月」). */
export function yearMonthText(m: YearMonth): string {
  return `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月`
}
