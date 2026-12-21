/**
 * Other people's calendars a member chose to read (owner request 2026-12-21: a group leader gathers mentors' working
 * time). The one rule: ACB reads only what the calendar service already lets this member see — the service decides
 * on every read, ACB adds no access. What ACB keeps is the member's own list of addresses (「見る予定」), within the
 * company's own domain; nothing read from a calendar is stored. Provider-neutral: nothing here names a service.
 */

/**
 * The name the plugin step gate is asked for before the AI reads colleagues' calendars: not a connector role a step
 * can declare (its bare part is not `calendar`), so a step that may read the member's own calendar does not read others'.
 */
export const CALENDAR_OTHERS_ROLE = 'calendar_others'

/** Calendars one member may keep on their list. */
export const CALENDAR_OTHERS_MAX = 30
/** The longest span read in one call, in days. */
export const CALENDAR_OTHERS_MAX_DAYS = 31
/** How far from now a span may reach, either side, in days (last month's working time, next month's plan). */
export const CALENDAR_OTHERS_REACH_DAYS = 93

const DAY_MS = 86_400_000
const ADDRESS_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * A calendar's address as kept (trimmed, lower case), or null: only a person's address of the company's own domain
 * (exactly that domain — not a subdomain, a group calendar or a room). No company domain set up → nothing is allowed.
 */
export function calendarAddressOf(raw: unknown, companyDomain: string | null): string | null {
  if (typeof raw !== 'string' || !companyDomain) return null
  const address = raw.trim().toLowerCase()
  if (address.length > 254 || !ADDRESS_RE.test(address)) return null
  return address.slice(address.indexOf('@') + 1) === companyDomain.trim().toLowerCase() ? address : null
}

/** A `YYYY-MM-DD` that is a real calendar date (never 2027-02-29, which a parser would quietly turn into March 1). */
export function isRealDate(ymd: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return false
  const t = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return t.getUTCFullYear() === Number(m[1]) && t.getUTCMonth() === Number(m[2]) - 1 && t.getUTCDate() === Number(m[3])
}

const instantOf = (raw: unknown): number =>
  typeof raw === 'string' && INSTANT_RE.test(raw) && isRealDate(raw.slice(0, 10)) && Number(raw.slice(11, 13)) < 24 && Number(raw.slice(14, 16)) < 60
    ? Date.parse(raw) : NaN

/**
 * The span asked (`from`, `to`: instants with their zone), or null: `to` after `from`, at most
 * `CALENDAR_OTHERS_MAX_DAYS` apart, both within `CALENDAR_OTHERS_REACH_DAYS` of now.
 */
export function othersSpanOf(rawFrom: unknown, rawTo: unknown, nowMs: number): { fromMs: number; toMs: number } | null {
  const fromMs = instantOf(rawFrom)
  const toMs = instantOf(rawTo)
  if (!(toMs > fromMs) || toMs - fromMs > CALENDAR_OTHERS_MAX_DAYS * DAY_MS) return null
  const reach = CALENDAR_OTHERS_REACH_DAYS * DAY_MS
  if (fromMs < nowMs - reach || toMs > nowMs + reach) return null
  return { fromMs, toMs }
}
