/**
 * Cloud runs (クラウド実行 Level 1–3, owner decisions 2026-12-19/20): a job allowed to run in the cloud (schema 6, `jobs.ts`)
 * is run by its responsible person's own cloud runner — a stand-in for their PC, on their own AI subscription. The server
 * still runs no AI (11/20) and never collects or sees the runner's login.
 *
 * **The limits are a company setting** (owner decision 12/20: one settings place, today's values as defaults, loosened later
 * without a code change): `CloudLimits`, stored per company (server: `cloud-limits` route; absent = `DEFAULT_CLOUD_LIMITS`),
 * read by every judgement through `cloudLimitsOf`. What they are:
 * - the night (`night`, company time) and whether a scheduled cloud job runs only then (`scheduledNightOnly`). A
 *   continuation — a run the member handed to the cloud (Level 2) or one whose PC vanished (Level 3) — runs at any time of day;
 * - how many runs at once per member and per company (the cost's ceiling);
 * - per day (`cloudDayOf`: from the night's end to the next, so a night is inside one day) at most so many runs and approved
 *   minutes per member — counted over scheduled runs and continuations together;
 * - when the subscription's quota runs out, the occurrence waits (never a paid road: the runner holds no company key).
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */
import { addDays } from './business-days'

export interface CloudLimits {
  /** Scheduled cloud jobs (placement `cloud`) start only inside `night` (default: yes). */
  scheduledNightOnly: boolean
  /** A 任せた仕事 handed to the cloud starts only inside `night` (default: no — any time of day, owner 12/20). */
  worksNightOnly: boolean
  /** A continuation (a PC's hand-over, a vanished PC's run) starts only inside `night` (default: no — any time of day). */
  continuationsNightOnly: boolean
  /** The night, in company time (`HH:MM`). `from` after `until` crosses midnight (the default). */
  night: { from: string; until: string }
  runsAtOncePerMember: number
  runsAtOncePerCompany: number
  /** Per day (`cloudDayOf`), per member: runs started (scheduled and continuations together). */
  runsPerDayPerMember: number
  /** Per day, per member: approved minutes of the runs started (each run counts its grant's minutes). */
  minutesPerDayPerMember: number
}

/** Today's values (owner decisions 12/19–20): what a company that changed nothing gets. */
export const DEFAULT_CLOUD_LIMITS: Readonly<CloudLimits> = Object.freeze({
  scheduledNightOnly: true,
  worksNightOnly: false,
  continuationsNightOnly: false,
  night: Object.freeze({ from: '22:00', until: '07:00' }),
  runsAtOncePerMember: 1,
  runsAtOncePerCompany: 3,
  runsPerDayPerMember: 10,
  minutesPerDayPerMember: 120,
})

/** The widest each number may be set (a typo never opens an unbounded bill). */
export const CLOUD_LIMIT_BOUNDS = {
  runsAtOncePerMember: { min: 1, max: 5 },
  runsAtOncePerCompany: { min: 1, max: 100 },
  runsPerDayPerMember: { min: 1, max: 200 },
  minutesPerDayPerMember: { min: 1, max: 24 * 60 },
} as const

/** The night a cloud run may use by default (kept for the words that name it; the company's own is `CloudLimits.night`). */
export const CLOUD_NIGHT = DEFAULT_CLOUD_LIMITS.night
/** Defaults, by their old names (the screens' words; a company's own values come from `CloudLimits`). */
export const CLOUD_NIGHT_RUNS_PER_MEMBER = DEFAULT_CLOUD_LIMITS.runsPerDayPerMember
export const CLOUD_NIGHT_MINUTES_PER_MEMBER = DEFAULT_CLOUD_LIMITS.minutesPerDayPerMember
export const CLOUD_RUNS_AT_ONCE_PER_MEMBER = DEFAULT_CLOUD_LIMITS.runsAtOncePerMember
export const CLOUD_RUNS_AT_ONCE_PER_COMPANY = DEFAULT_CLOUD_LIMITS.runsAtOncePerCompany
/**
 * The window a kind of cloud run keeps by the company's limits: true = only inside `night`. `scheduled` a cloud job's occurrence,
 * `work` a 任せた仕事, `continuation` a PC's run handed over or lost.
 */
export function cloudNightOnlyFor(limits: CloudLimits, kind: 'scheduled' | 'work' | 'continuation'): boolean {
  return kind === 'scheduled' ? limits.scheduledNightOnly : kind === 'work' ? limits.worksNightOnly : limits.continuationsNightOnly
}
/** A 任せた仕事's cloud run counts this many minutes against the member's day (it has no approved minutes of its own). */
export const CLOUD_WORK_MINUTES_COUNTED = 30

/** The failure code a runner's finish says the subscription's quota ran out with (taken as the quota wait, never a failure). */
export const CLOUD_QUOTA_WAIT_CODE = 'QUOTA_WAIT'
/** A provider's quota reset further than this is not taken as given (a week: a subscription's longest window). */
export const CLOUD_QUOTA_WAIT_MAX_MS = 7 * 24 * 60 * 60_000

const HHMM_RE = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/**
 * A company's stored limits read back over the defaults: each key given replaces the default when it is valid. The
 * answer's `problems` name the keys refused (a write with any problem is refused whole; a stored value that is no longer
 * valid falls back to its default, never to "no limit").
 */
export function parseCloudLimits(v: unknown): { limits: CloudLimits; problems: string[] } {
  const limits: CloudLimits = { ...DEFAULT_CLOUD_LIMITS, night: { ...DEFAULT_CLOUD_LIMITS.night } }
  const problems: string[] = []
  if (v === null || v === undefined) return { limits, problems }
  if (typeof v !== 'object' || Array.isArray(v)) return { limits, problems: ['BAD'] }
  const o = v as Record<string, unknown>
  for (const key of Object.keys(o)) {
    if (!(key in DEFAULT_CLOUD_LIMITS)) problems.push(`${key}.UNKNOWN`)
  }
  for (const key of ['scheduledNightOnly', 'worksNightOnly', 'continuationsNightOnly'] as const) {
    if (!(key in o)) continue
    if (typeof o[key] === 'boolean') limits[key] = o[key] as boolean
    else problems.push(`${key}.BAD`)
  }
  if ('night' in o) {
    const n = o.night as Record<string, unknown> | null
    if (n && typeof n === 'object' && typeof n.from === 'string' && typeof n.until === 'string' && HHMM_RE.test(n.from) && HHMM_RE.test(n.until) && n.from !== n.until) {
      limits.night = { from: n.from, until: n.until }
    } else problems.push('night.BAD')
  }
  for (const key of Object.keys(CLOUD_LIMIT_BOUNDS) as Array<keyof typeof CLOUD_LIMIT_BOUNDS>) {
    if (!(key in o)) continue
    const n = o[key]
    const b = CLOUD_LIMIT_BOUNDS[key]
    if (typeof n === 'number' && Number.isInteger(n) && n >= b.min && n <= b.max) limits[key] = n
    else problems.push(`${key}.BAD`)
  }
  return { limits, problems }
}

/**
 * The night a company-time moment (`YYYY-MM-DDTHH:MM`) is in, named by the date it began on (`2026-12-20` for 22:00 on the
 * 20th up to 07:00 on the 21st) — or null outside the night.
 */
export function cloudNightOf(companyLocal: string, night: CloudLimits['night'] = CLOUD_NIGHT): string | null {
  const day = companyLocal.slice(0, 10)
  const t = minutesOf(companyLocal.slice(11, 16))
  const from = minutesOf(night.from)
  const until = minutesOf(night.until)
  if (from < until) return t >= from && t < until ? day : null
  if (t >= from) return day
  if (t < until) return addDays(day, -1)
  return null
}

/**
 * The day a moment counts against (the daily caps): from the night's end (`night.until`) to the next one, named by the date
 * it began on. A crossing night is inside one day (`cloudNightOf` names it the same), so scheduled runs and continuations of
 * one day share the caps.
 */
export function cloudDayOf(companyLocal: string, night: CloudLimits['night'] = CLOUD_NIGHT): string {
  const day = companyLocal.slice(0, 10)
  return minutesOf(companyLocal.slice(11, 16)) < minutesOf(night.until) ? addDays(day, -1) : day
}

/** The company-time start (`YYYY-MM-DDTHH:MM`) of the next night at or after this moment (the moment itself when in one). */
export function nextCloudNightStart(companyLocal: string, night: CloudLimits['night'] = CLOUD_NIGHT): string {
  if (cloudNightOf(companyLocal, night) !== null) return companyLocal.slice(0, 16)
  const day = companyLocal.slice(0, 10)
  const t = minutesOf(companyLocal.slice(11, 16))
  // Not in the night: it starts later today, or (a night that does not cross midnight, already over today) tomorrow.
  return t < minutesOf(night.from) ? `${day}T${night.from}` : `${addDays(day, 1)}T${night.from}`
}

/**
 * Whether a member may start one more cloud run now, by the company's limits: `open` their runs in flight, `today` the runs
 * of their day already counted (with their approved minutes), `minutes` this run's. One judgement for the scheduled dispatch
 * and every continuation.
 */
export function cloudRoomFor(limits: CloudLimits, member: { open: number; today: readonly { minutes: number }[] }, minutes: number): 'AT_ONCE' | 'DAY_LIMIT' | null {
  if (member.open >= limits.runsAtOncePerMember) return 'AT_ONCE'
  if (member.today.length >= limits.runsPerDayPerMember) return 'DAY_LIMIT'
  if (member.today.reduce((n, d) => n + d.minutes, 0) + minutes > limits.minutesPerDayPerMember) return 'DAY_LIMIT'
  return null
}
