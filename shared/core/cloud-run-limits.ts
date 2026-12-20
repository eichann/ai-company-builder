/**
 * Cloud runs (クラウド実行 Level 1, owner decisions 2026-12-19/20): a scheduled job allowed to run in the cloud (schema 6,
 * placement `cloud`, `jobs.ts`) is run by its responsible person's own cloud runner — a stand-in for their PC, on their own
 * AI subscription. The server still runs no AI (11/20) and never collects or sees the runner's login.
 *
 * The limits every cloud run keeps, one copy for the server's dispatch and the screens' words:
 * - one runner per person, one run at a time (`CLOUD_RUNS_AT_ONCE_PER_MEMBER`), a few at a time per company;
 * - the night only (`CLOUD_NIGHT`, company time: the day's own use of the subscription is the member's), and per night at
 *   most `CLOUD_NIGHT_RUNS_PER_MEMBER` runs and `CLOUD_NIGHT_MINUTES_PER_MEMBER` approved minutes;
 * - when the subscription's quota runs out, the occurrence waits for the next window (never a paid road: the runner holds
 *   no company key, and nothing here names one).
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */
import { addDays } from './business-days'

/** The night a cloud run may use, in the company's time: from 22:00 to 07:00 the next morning. */
export const CLOUD_NIGHT = { from: '22:00', until: '07:00' } as const
/** Runs one member's runner starts per night at most. */
export const CLOUD_NIGHT_RUNS_PER_MEMBER = 10
/** Approved minutes one member's runs may take per night at most (each run counts its grant's minutes). */
export const CLOUD_NIGHT_MINUTES_PER_MEMBER = 120
/** One runner per person, one run at a time. */
export const CLOUD_RUNS_AT_ONCE_PER_MEMBER = 1
/** Runs of one company at a time (the cost's ceiling). */
export const CLOUD_RUNS_AT_ONCE_PER_COMPANY = 3
/** The failure code a runner's finish says the subscription's quota ran out with (taken as the quota wait, never a failure). */
export const CLOUD_QUOTA_WAIT_CODE = 'QUOTA_WAIT'
/** A provider's quota reset further than this is not taken as given (a week: a subscription's longest window). */
export const CLOUD_QUOTA_WAIT_MAX_MS = 7 * 24 * 60 * 60_000

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/**
 * The night a company-time moment (`YYYY-MM-DDTHH:MM`) is in, named by the date it began on (`2026-12-20` for 22:00 on the
 * 20th up to 07:00 on the 21st) — or null outside the night. What a night's caps count against.
 */
export function cloudNightOf(companyLocal: string): string | null {
  const day = companyLocal.slice(0, 10)
  const t = minutesOf(companyLocal.slice(11, 16))
  if (t >= minutesOf(CLOUD_NIGHT.from)) return day
  if (t < minutesOf(CLOUD_NIGHT.until)) return previousDay(day)
  return null
}

/** The calendar day before (`addDays`: a date's arithmetic, never an instant's UTC day). */
const previousDay = (day: string): string => addDays(day, -1)

/** The company-time start (`YYYY-MM-DDTHH:MM`) of the next night at or after this moment (the moment itself when in one). */
export function nextCloudNightStart(companyLocal: string): string {
  const night = cloudNightOf(companyLocal)
  if (night !== null) return companyLocal.slice(0, 16)
  return `${companyLocal.slice(0, 10)}T${CLOUD_NIGHT.from}`
}
