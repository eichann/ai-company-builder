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

/**
 * A day, or a time of it: `2026-12-20`, `2026-12-20T08:30[:00[.000]]`, with its zone (`Z`, `+09:00`) or without.
 * Group 1 the day, group 2 the time, group 3 the zone. One pattern for every form (the app loads this at start).
 */
const TIME_RE = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)?(Z|[+-]\d{2}:\d{2})?$/

/** A day that exists on the calendar (never 2026-02-30), as the company wrote it (a due date, a holiday), or null. */
export function parseCompanyDay(v: unknown): CompanyDay | null {
  // A real day, written as a day, prints back as itself (02-30 rolls over to 03-02; an unreadable text reads as 1970-01-01).
  return typeof v === 'string' && new Date(Date.parse(`${v}T00:00Z`) || 0).toISOString().slice(0, 10) === v ? (v as CompanyDay) : null
}

/**
 * The company's day of a moment, or null when it cannot be read:
 * - ms, or an ISO time with its zone (`Z`, `+09:00`): the day in `timeZone`;
 * - a time without a zone (`2026-12-20T08:30`): already the company's own clock (record files, `companyNow`), so its day
 *   as written — never read in the host's zone (a UTC server and a PC in Japan would differ).
 * A day that does not exist (02-30) is refused, not rolled over.
 */
export function companyDayOf(instant: number | string, timeZone: string): CompanyDay | null {
  if (typeof instant === 'string') {
    const m = TIME_RE.exec(instant)
    // A zone without a time is no moment; without a zone, the day as written. A day that does not exist is none (02-30).
    if (!m || (m[3] && !m[2])) return null
    const day = parseCompanyDay(m[1])
    if (!day || !m[3]) return day
  }
  try {
    return parseCompanyDay(companyNow(typeof instant === 'number' ? instant : Date.parse(instant), timeZone).slice(0, 10))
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

/**
 * A value that is one real day written `YYYY-MM-DD`, as a card shows it to be checked (「2027年1月22日（金）」); null for
 * anything else, which the card then shows as it is. Nothing is guessed (「1/22」, 2027-02-30, a day with a time): a card
 * never shows another day than the one that is sent.
 */
export function readableDay(value: string): string | null {
  const day = parseCompanyDay(value)
  return day === null ? null : `${companyDayText(day)}（${'日月火水木金土'[new Date(`${day}T00:00Z`).getUTCDay()]}）`
}
