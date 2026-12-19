// これを外すと起きる事故：朝0時〜9時（日本）に、今日の物が「昨日」の日付や「期限切れ」で出る（#766）
/**
 * The company's day (会社の日付): a calendar day in the company's time zone, made only here.
 *
 * An instant (`2026-12-19T23:30:00.000Z`) is one moment everywhere, but its day depends on where you stand: in Japan it is
 * already 12月20日 08:30. Cutting the first ten characters of the instant (`at.slice(0, 10)`,
 * `toISOString().slice(0, 10)`) gives the day in UTC, so from midnight to 9 a.m. in Japan a thing done today is shown or
 * filed under yesterday. A `CompanyDay` is made only from an instant and the company's time zone (`companyToday`,
 * `companyDayOf`), or from a day the company itself wrote (`parseCompanyDay`: a due date, a holiday).
 *
 * A checked type (shared/guardrails/gates/company-day.mjs): elsewhere `x as CompanyDay` is a lint error. At run time it
 * is the plain `YYYY-MM-DD` string, so JSON, IPC and the database carry it unchanged. Shown only by `companyDayText`
 * (「2026年12月20日」) or, from an instant, `companyDateText`.
 */
import { companyNow } from './calendar'

declare const companyDay: unique symbol
/** A day in the company's time zone, `YYYY-MM-DD`. */
export type CompanyDay = string & { readonly [companyDay]: true }

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
/** An instant written with its zone (`Z` or `+09:00`): a time without one would be read in the host's own zone. */
const INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

/** A day that exists on the calendar (never 2026-02-30), as the company wrote it (a due date, a holiday), or null. */
export function parseCompanyDay(v: unknown): CompanyDay | null {
  if (typeof v !== 'string') return null
  const m = DAY_RE.exec(v)
  if (!m) return null
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return t.getUTCFullYear() === Number(m[1]) && t.getUTCMonth() + 1 === Number(m[2]) && t.getUTCDate() === Number(m[3]) ? (v as CompanyDay) : null
}

/** A time written in the company's own clock, without a zone (`2026-12-20T08:30`, as `companyNow` and record files write it). */
const LOCAL_TIME_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)?$/

/**
 * The company's day of a moment, or null when it cannot be read:
 * - ms, or an ISO time with its zone (`Z`, `+09:00`): the day in `timeZone`;
 * - a time without a zone (`2026-12-20T08:30`): already the company's own clock (record files, `companyNow`), so its day
 *   as written — never read in the host's zone (a UTC server and a PC in Japan would differ).
 * A day that does not exist (02-30) is refused, not rolled over.
 */
export function companyDayOf(instant: number | string, timeZone: string): CompanyDay | null {
  if (typeof instant === 'string') {
    if (LOCAL_TIME_RE.test(instant)) return parseCompanyDay(instant.slice(0, 10))
    if (!INSTANT_RE.test(instant) || parseCompanyDay(instant.slice(0, 10)) === null) return null
  }
  const ms = typeof instant === 'number' ? instant : Date.parse(instant)
  if (!Number.isFinite(ms)) return null
  try {
    return parseCompanyDay(companyNow(ms, timeZone).slice(0, 10))
  } catch {
    return null
  }
}

/** 「会社の今日」: the company's day now. Throws only for a time zone the runtime does not know (a configuration error). */
export function companyToday(nowMs: number, timeZone: string): CompanyDay {
  const day = parseCompanyDay(companyNow(nowMs, timeZone).slice(0, 10))
  if (day === null) throw new Error('companyToday: the clock or the time zone gave no day')
  return day
}

/** The one way a company day is shown: 「2026年12月20日」. */
export function companyDayText(day: CompanyDay): string {
  return `${day.slice(0, 4)}年${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`
}

/** An instant's day as people read it, in the company's time zone (「2026年12月20日」); '' when it cannot be read. */
export function companyDateText(instant: number | string, timeZone: string): string {
  const day = companyDayOf(instant, timeZone)
  return day === null ? '' : companyDayText(day)
}
