/**
 * 気づき (the watch, orchestrator stage 0 PR 0-1): the pure rules that find what is stopped and
 * worth a second look — after the notice (知らせ) was the first. Design 「見張り役の AI（オーケス
 * トレーター）設計書」 §3-2 (the kinds and thresholds), §2-3 / §2-5 (後回し・要らない・見直し), §5
 * (invariants). The server builds the list again on every read (0-2); nothing here stores, sends,
 * changes a record or calls an AI. The words are `insight-words.ts`.
 *
 * What the rules look at: states, dates, `assignee` / `requested_by`, the ledger's moves, the
 * notices written and the AI's drafts (`prepared`). **Never a title or any other text**: no input
 * type of `findInsights` has a place for one (invariant 5-1-9 and §4 「届いた文の中の指示」).
 *
 * The kinds, strongest first (one insight per record; the strongest wins). Each is a row of `INSIGHT_KIND_TABLE`
 * (what it reads, its default threshold and bounds) plus its detector; the member may turn each off or change its
 * threshold in their own app (`InsightTuning`, `readInsightTuning`: the one rule of the bounds). The defaults:
 *
 * | kind | the member | why now |
 * |---|---|---|
 * | `nudge_draft_waiting` | the assignee of a record the clock gave back (`WAIT_OVER`) | the AI's nudge draft made after it came back has waited 4 working hours unsent |
 * | `reply_overdue` | the same, no draft waiting | 1 business day after its last entry (the clock's `wait_over`, or the AI handing it back) |
 * | `asked_overdue` | the requester; the assignee someone else; open | 1 business day after the later of the overdue notice's morning (09:00 of the business day after the due's day) and the record's last entry |
 * | `asked_not_accepted` | the same, in 引き受け待ち | 3 business days after it began to wait (the notice comes after 1) |
 *
 * "N business days after T" is the same time of day N business days after T's day (weekends,
 * Japanese holidays and the company's own skipped) — the rule `acceptance_waiting` already uses.
 * Working hours are 09:00–18:00 of a business day (design D4). All times out are company time
 * `YYYY-MM-DDTHH:MM` (`companyNow`), so the clock of a PC never decides anything.
 *
 * Pure: imports only sibling core modules (server/tests/unit/core-purity.test.ts).
 */
import { addBusinessDays, addDays, businessDaysBetween, isBusinessDay, isCalendarDate, nextBusinessDay, WORKING_HOURS } from './business-days'
import { companyNow, companyTimeMs, DEFAULT_COMPANY_TIME_ZONE, OVERDUE_NOTICE_HOUR } from './calendar'
import { acceptanceOf, CLOCK_ACTOR, INBOX_ACTIONS, proposalOf, WAIT_OVER, WAIT_OVER_ACTION, waitCameBack } from './core-types'
import { RECORD_ID_RE } from './records'
import { REPLY_OWED_STATES } from './reply-seen'

/** The kinds, strongest first: one record shows only the first that applies. A closed list (stored as codes). */
export const INSIGHT_KINDS = [
  'nudge_draft_waiting', 'reply_overdue', 'asked_overdue', 'asked_not_accepted',
  // Added 2026-12-15 (owner): each off until the member turns it on.
  'approval_waiting', 'message_unanswered', 'meeting_task_untouched', 'bundle_stalled',
] as const
export type InsightKind = typeof INSIGHT_KINDS[number]

export function isInsightKind(value: unknown): value is InsightKind {
  return typeof value === 'string' && (INSIGHT_KINDS as readonly string[]).includes(value)
}

/**
 * What the server gathers for a kind (`services/insights.ts` has one reader per entry, each through the member's own
 * `recordReader`): `given_back` — the clock's given-back turns where the member is `assignee`; `asked` — the open
 * `task`s where the member is `requested_by`; `approvals` — pending 承認のお願い waiting on the member (`next_actor`, else
 * `assignee`); `unanswered` — the 返事のお願い in the member's (or their AI's) turn, with their `interaction` origin;
 * `meeting_tasks` — the open `task`s assigned to the member, with their `meeting` origin; `bundles` — the open records of
 * a type implementing `bundle` whose `owner` is the member.
 */
export const INSIGHT_READS = ['given_back', 'asked', 'approvals', 'unanswered', 'meeting_tasks', 'bundles'] as const
export type InsightReads = typeof INSIGHT_READS[number]

/** How a kind's threshold is counted: working hours (09:00–18:00 of business days), business days, or days. */
export type InsightUnit = 'working_hours' | 'business_days' | 'days'

/** One kind's row: what it reads, its threshold (the default) and the bounds a member may tune it within. */
export interface InsightKindRow {
  reads: InsightReads
  unit: InsightUnit
  /** The default threshold, in `unit`. */
  threshold: number
  /** A member's threshold must be a whole number in [min, max]. */
  min: number
  max: number
  /** On when the member chose nothing (a kind added later starts off: owner decision 2026-12-15). */
  on: boolean
}

/**
 * The kinds' table (owner decision 2026-12-15): adding a kind is one row here, its detector (`DETECTORS` below), its
 * words (`insight-words.ts`, typed per kind) and, when it reads something new, one reader on the server.
 */
export const INSIGHT_KIND_TABLE: Readonly<Record<InsightKind, Readonly<InsightKindRow>>> = Object.freeze({
  /** The AI's nudge draft made after the clock gave it back has waited unsent. */
  nudge_draft_waiting: { reads: 'given_back', unit: 'working_hours', threshold: 4, min: 1, max: 90, on: true },
  /** A record the clock gave back stayed as the clock (or the AI) left it. */
  reply_overdue: { reads: 'given_back', unit: 'business_days', threshold: 1, min: 1, max: 10, on: true },
  /** What the member asked of someone else is overdue: after the overdue notice's morning (and its last entry). */
  asked_overdue: { reads: 'asked', unit: 'business_days', threshold: 1, min: 1, max: 10, on: true },
  /** What the member asked of someone else is still in 引き受け待ち. */
  asked_not_accepted: { reads: 'asked', unit: 'business_days', threshold: 3, min: 1, max: 10, on: true },
  /** A 承認のお願い has waited on the member since it was asked. */
  approval_waiting: { reads: 'approvals', unit: 'working_hours', threshold: 4, min: 1, max: 90, on: false },
  /** A message that came in needs the member's reply (its 返事のお願い) and has none yet. */
  message_unanswered: { reads: 'unanswered', unit: 'business_days', threshold: 2, min: 1, max: 10, on: false },
  /** A やること from a meeting's minutes, the member's, untouched since it became theirs. */
  meeting_task_untouched: { reads: 'meeting_tasks', unit: 'business_days', threshold: 3, min: 1, max: 10, on: false },
  /** A 案件・プロジェクト the member is 責任者 of has had no entry in its history. */
  bundle_stalled: { reads: 'bundles', unit: 'days', threshold: 14, min: 1, max: 90, on: false },
})

/** The numbers of the rules (design §2-5, §3-2, D3). The thresholds are the table's. */
export const INSIGHT_LIMITS = Object.freeze({
  /** Records looked at per member and read; more → the `record_cap` marker (「ほかにもあるかもしれません」). */
  recordsPerRead: 500,
  /** A review (見直し) at most this often per member. */
  reviewEveryMs: 30 * 60_000,
  /** New insights added per review; per company day the default of the member's `freshPerDay`. */
  freshPerReview: 3,
  freshPerDay: 9,
  /** Mac notifications per member and company day: the default of the member's `desktopPerDay`. */
  desktopPerDay: 2,
  /** How many times one insight is put at the head (the first time, and after a 後回し ends). */
  headTimes: 2,
  /** Marks older than this are forgotten (as notices: `NOTIFICATION_KEEP_DAYS`). */
  markKeepDays: 90,
})

// ─── The member's tuning (owner decision 2026-12-15) ──────────────────────────────────────────

/**
 * What a member tuned in their own app (設定 → AI に任せること → 「気づきを出す」), per account × company, kept on their PC
 * only: the server never stores it. The app sends it with each read (`GET …/me/insights?tuning=`) and review (`POST
 * …/me/insights-review { tuning }`); the server applies it to that answer. Missing = the defaults.
 */
export interface InsightTuning {
  kinds: { [K in InsightKind]: { on: boolean; threshold: number } }
  /** New insights first put at the head per company day. */
  freshPerDay: number
  /** Mac notifications per company day. */
  desktopPerDay: number
}

/** The bounds of the two day limits. */
export const INSIGHT_TUNING_LIMITS = Object.freeze({
  freshPerDay: Object.freeze({ min: 1, max: 20 }),
  desktopPerDay: Object.freeze({ min: 0, max: 5 }),
})

/** The wire's and the store's form: only what differs from the defaults. */
export interface InsightTuningInput {
  kinds?: { [kind: string]: { on?: boolean; threshold?: number } }
  freshPerDay?: number
  desktopPerDay?: number
}

/** The longest `tuning` a GET may carry (characters of its JSON); longer is refused. */
export const INSIGHT_TUNING_MAX_LENGTH = 2000

export function defaultInsightTuning(): InsightTuning {
  const kinds = {} as InsightTuning['kinds']
  for (const kind of INSIGHT_KINDS) kinds[kind] = { on: INSIGHT_KIND_TABLE[kind].on, threshold: INSIGHT_KIND_TABLE[kind].threshold }
  return { kinds, freshPerDay: INSIGHT_LIMITS.freshPerDay, desktopPerDay: INSIGHT_LIMITS.desktopPerDay }
}

const wholeIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const CODE = /^[a-z][a-z0-9_]{0,47}$/
const KIND_ENTRY_KEYS = new Set(['on', 'threshold'])
const TUNING_KEYS = new Set(['kinds', 'freshPerDay', 'desktopPerDay'])
const TUNING_KINDS_MAX = 40

/**
 * **The one rule over a member's tuning**, asked by the app before it keeps or sends one and by the server before it
 * applies one (out of range → the server answers 400, the app never sends it). Left out (`undefined` / `null`, or a
 * key left out) → the default. Null — refused — for anything that is not exactly the form: an unknown key, a threshold
 * that is not a whole number within its kind's bounds (`INSIGHT_KIND_TABLE`), a day limit outside
 * `INSIGHT_TUNING_LIMITS`, an `on` that is not a boolean, a kind name that is not code-shaped. A code-shaped kind this
 * build does not know is dropped (a newer app may know more kinds).
 */
export function readInsightTuning(value: unknown): InsightTuning | null {
  const out = defaultInsightTuning()
  if (value === undefined || value === null) return out
  if (!isPlain(value) || Object.keys(value).some(k => !TUNING_KEYS.has(k))) return null
  if (value.freshPerDay !== undefined) {
    const { min, max } = INSIGHT_TUNING_LIMITS.freshPerDay
    if (!wholeIn(value.freshPerDay, min, max)) return null
    out.freshPerDay = value.freshPerDay
  }
  if (value.desktopPerDay !== undefined) {
    const { min, max } = INSIGHT_TUNING_LIMITS.desktopPerDay
    if (!wholeIn(value.desktopPerDay, min, max)) return null
    out.desktopPerDay = value.desktopPerDay
  }
  if (value.kinds !== undefined) {
    if (!isPlain(value.kinds)) return null
    const entries = Object.entries(value.kinds)
    if (entries.length > TUNING_KINDS_MAX) return null
    for (const [kind, entry] of entries) {
      if (!CODE.test(kind) || !isPlain(entry) || Object.keys(entry).some(k => !KIND_ENTRY_KEYS.has(k))) return null
      if (entry.on !== undefined && typeof entry.on !== 'boolean') return null
      if (!isInsightKind(kind)) continue
      const row = INSIGHT_KIND_TABLE[kind]
      if (entry.threshold !== undefined && !wholeIn(entry.threshold, row.min, row.max)) return null
      if (typeof entry.on === 'boolean') out.kinds[kind].on = entry.on
      if (typeof entry.threshold === 'number') out.kinds[kind].threshold = entry.threshold
    }
  }
  return out
}

/** A tuning as it is kept and sent: only what differs from the defaults; null when nothing does (nothing is sent). */
export function insightTuningInput(tuning: InsightTuning): InsightTuningInput | null {
  const base = defaultInsightTuning()
  const out: InsightTuningInput = {}
  const kinds: NonNullable<InsightTuningInput['kinds']> = {}
  for (const kind of INSIGHT_KINDS) {
    const entry: { on?: boolean; threshold?: number } = {}
    if (tuning.kinds[kind].on !== base.kinds[kind].on) entry.on = tuning.kinds[kind].on
    if (tuning.kinds[kind].threshold !== base.kinds[kind].threshold) entry.threshold = tuning.kinds[kind].threshold
    if (Object.keys(entry).length > 0) kinds[kind] = entry
  }
  if (Object.keys(kinds).length > 0) out.kinds = kinds
  if (tuning.freshPerDay !== base.freshPerDay) out.freshPerDay = tuning.freshPerDay
  if (tuning.desktopPerDay !== base.desktopPerDay) out.desktopPerDay = tuning.desktopPerDay
  return Object.keys(out).length > 0 ? out : null
}

/** What the server reads for a tuning: the reads of the kinds left on, in `INSIGHT_READS`' order. */
export const insightReadsOn = (tuning: InsightTuning): InsightReads[] =>
  INSIGHT_READS.filter(r => INSIGHT_KINDS.some(k => tuning.kinds[k].on && INSIGHT_KIND_TABLE[k].reads === r))

/*
 * The admin's per-kind day figures (design §8, D9 「種類ごとの合計だけ」): a company day's figure of one kind is shown
 * only from `SMALL_GROUP_FLOOR` members (`small-group-floor.ts`, the one copy shared with とまりの数); fewer → 「5人未満」.
 */
/** Company days the admin's figures cover: days that are over, yesterday back (today's would show each press as it happens). */
export const INSIGHT_COUNTS_DAYS = 28

/** Working hours of a business day (design D4): insights are added only inside them. One copy: `business-days.ts`. */
export { WORKING_HOURS }

/** The asked kinds look at this type only (stage 1). */
const ASKED_TYPE = 'task'

/** The AI's nudge draft: a `prepared` link of this type still in this state (not sent, not discarded). */
export const NUDGE_DRAFT = Object.freeze({ type: 'outbound_message', state: 'draft' })

// ─── Input ────────────────────────────────────────────────────────────────────────────────────

/** One ledger entry, as the record's history stores it (only what the rules read). */
export interface InsightLedgerEntry {
  version: number
  action: string
  actorId: string
  /** ISO instant. */
  at: string
  fromState: string | null
  toState: string | null
}

/** A record the AI prepared for this one (its `prepared` link), read with the member's reader. */
export interface InsightPrepared {
  id: string
  type: string
  state: string
  /** ISO instant it was made. */
  createdAt: string
}

/**
 * One record the member reads now (the server passes them through the member's own reader). No
 * title, no text field: the rules never read words.
 */
export interface InsightRecord {
  id: string
  type: string
  state: string
  /** The state is one of the type's final states (the definition in force says). */
  final: boolean
  /** Server fields; only `assignee`, `requested_by`, `due`, `wait_until` are read. */
  fields: Readonly<Record<string, unknown>>
  /** Oldest first (sorted by version here anyway). */
  ledger: readonly InsightLedgerEntry[]
  prepared?: readonly InsightPrepared[]
  /** The names of the origin links it has to a record the member reads (`meeting`, `interaction`): never the target. */
  origins?: readonly string[]
  /** Its type implements `bundle` (まとまり: 案件・プロジェクト), as the definition in force says. */
  bundle?: boolean
}

/** A notice written to the member: kind, record, when (ISO). No text. */
export interface InsightNoticeFact {
  kind: string
  recordId: string
  createdAt: string
}

export interface InsightsInput {
  memberId: string
  /** The server's now. */
  nowMs: number
  timeZone?: string
  companyHolidays?: readonly string[]
  /** What the server read, newest change first; anything malformed is skipped. */
  records: readonly unknown[]
  notices?: readonly unknown[]
  /** The member's tuning (`readInsightTuning`); left out = the defaults. A kind turned off is never found. */
  tuning?: InsightTuning
}

// ─── Output ───────────────────────────────────────────────────────────────────────────────────

/** The facts behind an insight, all company time (`YYYY-MM-DDTHH:MM`) or a value's own form. */
export interface InsightEvidence {
  /** reply kinds: when it began to wait (null when the history does not say). */
  waitedSince?: string | null
  /** reply kinds: the 見込み it passed (as stored: a day or a day + time). */
  waitUntil?: string | null
  /** reply kinds: when the clock gave it back. */
  overAt?: string
  /** `nudge_draft_waiting`: the draft (an id, for the card) and when it was made. */
  draftId?: string
  draftAt?: string
  /** asked kinds: the assignee's member id (the words get the name as data). */
  assignee?: string
  /** `asked_not_accepted`: when it began to wait for acceptance. */
  askedAt?: string
  /** `asked_overdue`: the due as stored. */
  due?: string
  /** The record's last entry. */
  lastMovedAt?: string
  /** Business days counted for the words (past the 見込み, in 引き受け待ち, unanswered, untouched). */
  businessDays?: number
  /** Calendar days counted for the words (`bundle_stalled`). */
  days?: number
  /** `approval_waiting`: when it began to wait on the member; `message_unanswered`: when the reply was asked for. */
  waitingSince?: string
  /** When the notice this insight follows was written (null: none found). */
  noticedAt?: string | null
}

export interface Insight {
  /** `<kind>:<record id>:<material>` (`insightKey`). */
  key: string
  kind: InsightKind
  recordId: string
  recordType: string
  /** When the threshold's clock started (company time). */
  since: string
  evidence: InsightEvidence
}

/** Why the list may be short: `record_cap` — more records than one read looks at; `partial` — a rule failed on some record. */
export type InsightCoverage = 'record_cap' | 'partial'

export interface InsightsResult {
  /** Company time of the check. */
  checkedAt: string
  items: Insight[]
  coverage: InsightCoverage[]
}

// ─── Keys ─────────────────────────────────────────────────────────────────────────────────────

const KEY_RE = /^([a-z_]+):([a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32}):((?:[vdw][0-9]{1,16}){1,2})$/

/**
 * An insight's key: kind, record id and the version of its material — `v<n>` (a ledger version: the
 * clock's `wait_over`, the entry that began 引き受け待ち), for the reply kinds followed by `w<digits>` of
 * the 見込み it passed (`v2w20261125`; none stored: `v2`), or `d<digits>` (the due: `2026-11-26` →
 * `d20261126`, `2026-11-26T15:00` → `d202611261500`). A changed material is a new key, so a
 * 「要らない」 holds until it changes (§3-6). Ids, codes and digits only: never a title or a name
 * (invariant 5-1-9). Null when a part does not fit.
 */
export function insightKey(kind: InsightKind, recordId: string, material: string): string | null {
  const key = `${kind}:${recordId}:${material}`
  return parseInsightKey(key) ? key : null
}

/** The parts of a key, or null for anything that is not exactly one (also an unknown kind). */
export function parseInsightKey(value: unknown): { kind: InsightKind; recordId: string; material: string } | null {
  if (typeof value !== 'string') return null
  const m = KEY_RE.exec(value)
  if (!m || !isInsightKind(m[1])) return null
  return { kind: m[1], recordId: m[2], material: m[3] }
}

// ─── Reading the input ────────────────────────────────────────────────────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
/** An ISO instant with its zone (`Z` or an offset): a time without one would be read in the host's own zone. */
const isInstant = (v: unknown): v is string =>
  typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && !Number.isNaN(Date.parse(v))
const nameOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const DATE_VALUE = /^(\d{4})-(\d{2})-(\d{2})(?:T([01]\d|2[0-3]):([0-5]\d))?$/
const dateValue = (v: unknown): string | null => (typeof v === 'string' && DATE_VALUE.test(v) && isCalendarDate(v.slice(0, 10)) ? v : null)

function readEntry(v: unknown): InsightLedgerEntry | null {
  if (!isObject(v)) return null
  const { version, action, actorId, at, fromState, toState } = v
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) return null
  if (typeof action !== 'string' || typeof actorId !== 'string' || !isInstant(at)) return null
  if ((fromState !== null && typeof fromState !== 'string') || (toState !== null && typeof toState !== 'string')) return null
  return { version, action, actorId, at, fromState, toState }
}

function readPrepared(v: unknown): InsightPrepared | null {
  if (!isObject(v)) return null
  const { id, type, state, createdAt } = v
  if (typeof id !== 'string' || typeof type !== 'string' || typeof state !== 'string' || !isInstant(createdAt)) return null
  return { id, type, state, createdAt }
}

/**
 * A record as the rules read it; null when it is not one at all; `broken` when its history cannot be
 * trusted (an entry malformed — the newest move may be the one missing): left out and said (`partial`).
 */
function readRecord(v: unknown): InsightRecord | 'broken' | null {
  if (!isObject(v)) return null
  const { id, type, state, final, fields, ledger, prepared, origins, bundle } = v
  if (typeof id !== 'string' || !RECORD_ID_RE.test(id) || typeof type !== 'string' || typeof state !== 'string') return null
  if (typeof final !== 'boolean' || !isObject(fields) || !Array.isArray(ledger)) return null
  const read = ledger.map(readEntry)
  if (read.some(e => e === null)) return 'broken'
  const entries = (read as InsightLedgerEntry[]).sort((a, b) => a.version - b.version)
  if (entries.length === 0) return null
  const preps = Array.isArray(prepared) ? prepared.map(readPrepared).filter((p): p is InsightPrepared => p !== null) : []
  const names = Array.isArray(origins) ? origins.filter((o): o is string => typeof o === 'string') : []
  return { id, type, state, final, fields, ledger: entries, prepared: preps, origins: names, bundle: bundle === true }
}

function readNotice(v: unknown): InsightNoticeFact | null {
  if (!isObject(v)) return null
  const { kind, recordId, createdAt } = v
  if (typeof kind !== 'string' || typeof recordId !== 'string' || !isInstant(createdAt)) return null
  return { kind, recordId, createdAt }
}

// ─── Company time ─────────────────────────────────────────────────────────────────────────────

/** Company time `n` business days after `start` (same time of day). */
export function businessDaysAfter(start: string, n: number, companyHolidays: Iterable<string> = []): string {
  return `${addBusinessDays(start.slice(0, 10), n, companyHolidays)}T${start.slice(11, 16)}`
}

const minutesOf = (local: string) => Number(local.slice(11, 13)) * 60 + Number(local.slice(14, 16))

/** Working minutes (09:00–18:00 of business days) from `from` to `to`, company time. */
export function workingMinutesBetween(from: string, to: string, companyHolidays: Iterable<string> = []): number {
  if (to <= from) return 0
  const own = new Set(companyHolidays)
  let total = 0
  let day = from.slice(0, 10)
  const last = to.slice(0, 10)
  for (let i = 0; i < 400 && day <= last; i++, day = addDays(day, 1)) {
    if (!isBusinessDay(day, own)) continue
    const open = `${day}T${WORKING_HOURS.from}`
    const close = `${day}T${WORKING_HOURS.until}`
    const start = from > open ? from : open
    const end = to < close ? to : close
    if (end > start) total += minutesOf(end) - minutesOf(start)
  }
  return total
}

/** Within working hours of a business day, company time. */
export function inWorkingHours(local: string, companyHolidays: Iterable<string> = []): boolean {
  const t = local.slice(11, 16)
  return isBusinessDay(local.slice(0, 10), companyHolidays) && t >= WORKING_HOURS.from && t < WORKING_HOURS.until
}

/** A stored 見込み (a day, or a day + time) has passed by `now` — the clock's own rule (server-clock.ts). */
function passed(value: string, now: string): boolean {
  return value.length === 10 ? value < now.slice(0, 10) : value <= now
}

// ─── The rules ────────────────────────────────────────────────────────────────────────────────

interface Ctx {
  memberId: string
  now: string
  today: string
  holidays: readonly string[]
  local: (iso: string) => string
  noticeAt: (kind: string, recordId: string, from: string) => string | null
  /** The member's tuning: whether a kind is on, its threshold. */
  on: (kind: InsightKind) => boolean
  threshold: (kind: InsightKind) => number
}

type RuleHit = Omit<Insight, 'key'> & { material: string }

/** `from` plus the kind's threshold has been reached by `now` (in the kind's unit). */
function reached(kind: InsightKind, from: string, c: Ctx): boolean {
  const n = c.threshold(kind)
  switch (INSIGHT_KIND_TABLE[kind].unit) {
    case 'working_hours': return workingMinutesBetween(from, c.now, c.holidays) >= n * 60
    case 'business_days': return c.now >= businessDaysAfter(from, n, c.holidays)
    case 'days': return c.now >= `${addDays(from.slice(0, 10), n)}${from.slice(10)}`
  }
}

/** The reply kinds: a record the clock gave back to the member (its assignee). */
function followUp(rec: InsightRecord, c: Ctx): RuleHit | null {
  const rule = Object.prototype.hasOwnProperty.call(WAIT_OVER, rec.type) ? WAIT_OVER[rec.type] : undefined
  if (!rule || rec.final || nameOf(rec.fields.assignee) !== c.memberId) return null
  if (rec.state !== rule.personTurn && rec.state !== rule.aiTurn) return null
  const came = waitCameBack(rec.type, rec.ledger)
  if (!came) return null
  // A new 見込み set since (「もう少し待つ」): the member chose to wait.
  const waitUntil = dateValue(rec.fields[rule.field])
  if (waitUntil !== null && !passed(waitUntil, c.now)) return null
  const over = [...rec.ledger].reverse().find(e => e.action === WAIT_OVER_ACTION && e.actorId === CLOCK_ACTOR.id)
  if (!over) return null
  const overAt = c.local(over.at)
  const lastMovedAt = c.local(rec.ledger[rec.ledger.length - 1].at)
  const base = {
    recordId: rec.id, recordType: rec.type, material: `v${over.version}${waitUntil === null ? '' : `w${waitUntil.replace(/\D/g, '')}`}`,
  }
  const evidence: InsightEvidence = {
    waitedSince: came.waitedSince === null ? null : c.local(came.waitedSince),
    waitUntil,
    overAt,
    lastMovedAt,
    businessDays: waitUntil === null ? 0 : businessDaysBetween(waitUntil.slice(0, 10), c.today, c.holidays),
  }
  // The AI's nudge draft made after the clock gave it back, still unsent: that is the next step (unless the member
  // turned that kind off: then the record is judged as one with no draft).
  const draft = !c.on('nudge_draft_waiting') ? undefined : (rec.prepared ?? [])
    .filter(p => p.type === NUDGE_DRAFT.type && p.state === NUDGE_DRAFT.state && Date.parse(p.createdAt) >= Date.parse(over.at))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]
  if (draft) {
    if (rec.state !== rule.personTurn) return null
    const draftAt = c.local(draft.createdAt)
    if (!reached('nudge_draft_waiting', draftAt, c)) return null
    return { ...base, kind: 'nudge_draft_waiting', since: draftAt, evidence: { ...evidence, draftId: draft.id, draftAt } }
  }
  if (!reached('reply_overdue', lastMovedAt, c)) return null
  return { ...base, kind: 'reply_overdue', since: lastMovedAt, evidence: { ...evidence, noticedAt: c.noticeAt('wait_over', rec.id, `${overAt.slice(0, 10)}T00:00`) } }
}

/** The asked kinds: what the member asked of someone else, still open. Strongest first. */
function asked(rec: InsightRecord, c: Ctx): RuleHit[] {
  // Stage 1 asks only about やること (design §3-2, D2); other request types come with their own words.
  if (rec.type !== ASKED_TYPE || rec.final || nameOf(rec.fields.requested_by) !== c.memberId) return []
  const assignee = nameOf(rec.fields.assignee)
  if (assignee === null || assignee === c.memberId) return []
  const acceptance = acceptanceOf(rec.type)
  // Sent back to the member (受けられない) or a proposal nobody took up: not waiting on the assignee.
  if (acceptance?.releases.includes(rec.state) || proposalOf(rec.type)?.state === rec.state) return []
  const lastMovedAt = c.local(rec.ledger[rec.ledger.length - 1].at)
  const out: RuleHit[] = []
  const due = dateValue(rec.fields.due)
  if (due !== null) {
    const noticeMorning = `${nextBusinessDay(due.slice(0, 10), c.holidays)}T${String(OVERDUE_NOTICE_HOUR).padStart(2, '0')}:00`
    const since = lastMovedAt > noticeMorning ? lastMovedAt : noticeMorning
    if (reached('asked_overdue', since, c)) {
      out.push({
        kind: 'asked_overdue', recordId: rec.id, recordType: rec.type, material: `d${due.replace(/\D/g, '')}`, since,
        evidence: { assignee, due, lastMovedAt, noticedAt: c.noticeAt('overdue', rec.id, `${due.slice(0, 10)}T00:00`) },
      })
    }
  }
  if (acceptance && rec.state === acceptance.state) {
    const began = [...rec.ledger].reverse().find(e => e.toState === rec.state && e.fromState !== rec.state)
    if (began) {
      const askedAt = c.local(began.at)
      if (reached('asked_not_accepted', askedAt, c)) {
        out.push({
          kind: 'asked_not_accepted', recordId: rec.id, recordType: rec.type, material: `v${began.version}`, since: askedAt,
          evidence: {
            assignee, askedAt, lastMovedAt,
            businessDays: businessDaysBetween(askedAt.slice(0, 10), c.today, c.holidays),
            noticedAt: c.noticeAt('acceptance_waiting', rec.id, `${askedAt.slice(0, 10)}T00:00`),
          },
        })
      }
    }
  }
  return out
}

/**
 * The types and states the newer kinds read — the one copy, which the server's readers ask too (a type of another name is
 * never one of them): a pending 承認のお願い; a 返事のお願い in the member's turn or their AI's preparation of it; a やること
 * not started (todo, 引き受け待ち — never a proposal, the AI's preparation, in progress or 受けられない).
 */
export const INSIGHT_READ_STATES = Object.freeze({
  approval: Object.freeze({ type: 'approval', states: Object.freeze(['pending']) }),
  replyOwed: Object.freeze({ type: 'reply_request', states: REPLY_OWED_STATES }),
  taskUntouched: Object.freeze({ type: 'task', states: Object.freeze(['todo', 'awaiting_acceptance']) }),
})
/** The states a task has been in while nobody started it (a task once in any other — in progress, waiting… — was touched). */
const TASK_NOT_STARTED: readonly string[] = ['todo', 'awaiting_acceptance', 'preparing', 'proposed']
/** The origin links the rules ask about (`InsightRecord.origins`): the server hands only these names, only for a target the member reads. */
export const INSIGHT_ORIGINS: readonly string[] = Object.freeze(['meeting', 'interaction'])
const APPROVAL = INSIGHT_READ_STATES.approval
const REPLY_REQUEST = INSIGHT_READ_STATES.replyOwed
const TASK_WORK_STATES: readonly string[] = INSIGHT_READ_STATES.taskUntouched.states

const lastEntry = (rec: InsightRecord) => rec.ledger[rec.ledger.length - 1]
/** The newest entry that brought the record into its current state (else its first). */
const enteredState = (rec: InsightRecord) =>
  [...rec.ledger].reverse().find(e => e.toState === rec.state && e.fromState !== rec.state) ?? rec.ledger[0]

/** `approval_waiting`: a pending 承認のお願い that waits on the member (its approver), asked by someone else. */
function approvalWaiting(rec: InsightRecord, c: Ctx): RuleHit | null {
  if (rec.type !== APPROVAL.type || rec.final || !APPROVAL.states.includes(rec.state)) return null
  const approver = nameOf(rec.fields.next_actor) ?? nameOf(rec.fields.assignee)
  if (approver !== c.memberId || nameOf(rec.fields.requested_by) === c.memberId) return null
  const began = enteredState(rec)
  const since = c.local(began.at)
  if (!reached('approval_waiting', since, c)) return null
  const requester = nameOf(rec.fields.requested_by)
  return {
    kind: 'approval_waiting', recordId: rec.id, recordType: rec.type, material: `v${began.version}`, since,
    evidence: { waitingSince: since, lastMovedAt: c.local(lastEntry(rec).at), ...(requester ? { assignee: requester } : {}) },
  }
}

/**
 * `message_unanswered`: a 返事のお願い made from a message that came in (its `interaction` origin), in the member's turn
 * (or their AI's preparation of the reply) — not one the clock gave back after a wait (that is `reply_overdue`).
 */
function messageUnanswered(rec: InsightRecord, c: Ctx): RuleHit | null {
  if (rec.type !== REPLY_REQUEST.type || rec.final || !REPLY_REQUEST.states.includes(rec.state)) return null
  if (nameOf(rec.fields.assignee) !== c.memberId || !(rec.origins ?? []).includes('interaction')) return null
  // Waited on their side once already (返事待ち), or someone of the company replied in the thread (the inbox's
  // `member_replied`, even when the AI handed it back afterwards): no longer a reply the member owes.
  if (rec.ledger.some(e => e.toState === 'waiting_reply' || e.action === INBOX_ACTIONS.memberReplied) || waitCameBack(rec.type, rec.ledger)) return null
  const made = rec.ledger[0]
  const since = c.local(made.at)
  if (!reached('message_unanswered', since, c)) return null
  return {
    kind: 'message_unanswered', recordId: rec.id, recordType: rec.type, material: `v${made.version}`, since,
    evidence: { waitingSince: since, lastMovedAt: c.local(lastEntry(rec).at), businessDays: businessDaysBetween(since.slice(0, 10), c.today, c.holidays) },
  }
}

/** `meeting_task_untouched`: the member's やること from a meeting (its `meeting` origin) with no entry since it became theirs. */
function meetingTaskUntouched(rec: InsightRecord, c: Ctx): RuleHit | null {
  if (rec.type !== INSIGHT_READ_STATES.taskUntouched.type || rec.final || !TASK_WORK_STATES.includes(rec.state)) return null
  if (nameOf(rec.fields.assignee) !== c.memberId || !(rec.origins ?? []).includes('meeting')) return null
  // Started once (in progress, then a wait the clock gave back…): touched, never 手つかず.
  if (rec.ledger.some(e => e.toState !== null && !TASK_NOT_STARTED.includes(e.toState))) return null
  const last = lastEntry(rec)
  const since = c.local(last.at)
  if (!reached('meeting_task_untouched', since, c)) return null
  return {
    kind: 'meeting_task_untouched', recordId: rec.id, recordType: rec.type, material: `v${last.version}`, since,
    evidence: { lastMovedAt: since, businessDays: businessDaysBetween(since.slice(0, 10), c.today, c.holidays) },
  }
}

/** `bundle_stalled`: an open まとまり the member is 責任者 of, with no entry in its history for N days. */
function bundleStalled(rec: InsightRecord, c: Ctx): RuleHit | null {
  if (!rec.bundle || rec.final || nameOf(rec.fields.owner) !== c.memberId) return null
  const last = lastEntry(rec)
  const since = c.local(last.at)
  if (!reached('bundle_stalled', since, c)) return null
  return {
    kind: 'bundle_stalled', recordId: rec.id, recordType: rec.type, material: `v${last.version}`, since,
    evidence: { lastMovedAt: since, days: daysBetween(since.slice(0, 10), c.today) },
  }
}

const daysBetween = (from: string, to: string) => Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000))

/** One detector per thing read (`INSIGHT_READS`): each finds the kinds of its rows in `INSIGHT_KIND_TABLE`. */
const DETECTORS: Readonly<Record<InsightReads, (rec: InsightRecord, c: Ctx) => RuleHit | RuleHit[] | null>> = {
  given_back: followUp,
  asked,
  approvals: approvalWaiting,
  unanswered: messageUnanswered,
  meeting_tasks: meetingTaskUntouched,
  bundles: bundleStalled,
}
const strength = (k: InsightKind) => INSIGHT_KINDS.indexOf(k)

/**
 * The member's insights now: at most one per record (the strongest kind), strongest first, then the
 * oldest. Looks at the first `recordsPerRead` records (the server reads one more to know there are
 * more → `record_cap`); a malformed record or notice is skipped; a rule that throws on one record
 * leaves that record out and says `partial` (design §5-3).
 */
export function findInsights(input: InsightsInput): InsightsResult {
  const timeZone = input.timeZone ?? DEFAULT_COMPANY_TIME_ZONE
  const holidays = (input.companyHolidays ?? []).filter(isCalendarDate)
  let now: string
  try { now = companyNow(input.nowMs, timeZone) } catch { return { checkedAt: '', items: [], coverage: ['partial'] } }
  const coverage = new Set<InsightCoverage>()
  const local = (iso: string) => companyNow(Date.parse(iso), timeZone)
  const notices = (input.notices ?? []).map(readNotice).filter((n): n is InsightNoticeFact => n !== null)
  const tuning = input.tuning ?? defaultInsightTuning()
  const reads = insightReadsOn(tuning)
  const ctx: Ctx = {
    memberId: input.memberId, now, today: now.slice(0, 10), holidays, local,
    on: kind => tuning.kinds[kind].on,
    threshold: kind => tuning.kinds[kind].threshold,
    noticeAt: (kind, recordId, from) => {
      const times = notices.filter(n => n.kind === kind && n.recordId === recordId).map(n => local(n.createdAt)).filter(t => t >= from).sort()
      return times.length > 0 ? times[times.length - 1] : null
    },
  }
  const raw = input.records.length > INSIGHT_LIMITS.recordsPerRead ? input.records.slice(0, INSIGHT_LIMITS.recordsPerRead) : input.records
  if (input.records.length > INSIGHT_LIMITS.recordsPerRead) coverage.add('record_cap')
  const best = new Map<string, Insight>()
  for (const r of raw) {
    const rec = readRecord(r)
    if (rec === 'broken') { coverage.add('partial'); continue }
    if (!rec) continue
    let found: RuleHit[] = []
    try { found = reads.flatMap(r => DETECTORS[r](rec, ctx) ?? []) } catch { coverage.add('partial'); continue }
    for (const f of found) {
      if (!tuning.kinds[f.kind].on) continue
      const { material, ...rest } = f
      const key = insightKey(f.kind, f.recordId, material)
      if (key === null) continue
      const held = best.get(f.recordId)
      if (!held || strength(f.kind) < strength(held.kind)) best.set(f.recordId, { key, ...rest })
    }
  }
  const items = [...best.values()].sort((a, b) =>
    strength(a.kind) - strength(b.kind) || (a.since < b.since ? -1 : a.since > b.since ? 1 : 0) || (a.recordId < b.recordId ? -1 : 1))
  return { checkedAt: now, items, coverage: [...coverage] }
}

// ─── Marks and the review (見直し) ────────────────────────────────────────────────────────────

export const INSIGHT_MARK_STATES = ['surfaced', 'snoozed', 'dismissed', 'acted'] as const
export type InsightMarkState = typeof INSIGHT_MARK_STATES[number]

/** One member's mark on one key (0-2's `insight_marks`; times ISO instants). */
export interface InsightMark {
  key: string
  state: InsightMarkState
  /** Times it was put at the head. */
  surfacedCount: number
  firstSurfacedAt: string | null
  snoozeUntil: string | null
  updatedAt: string
}

/** 後回し: 「明日の朝まで」 / 「来週の月曜まで」. */
export const INSIGHT_SNOOZES = ['tomorrow', 'next_week'] as const
export type InsightSnooze = typeof INSIGHT_SNOOZES[number]

/**
 * Why 「要らない」 (design §3-8; optional). Stored as this code (`insight_marks.dismiss_reason`), never a
 * text the member typed. A closed list: adding one is additive, renaming one is not.
 */
export const INSIGHT_DISMISS_REASONS = ['done_already', 'waiting_on_purpose', 'not_mine'] as const
export type InsightDismissReason = typeof INSIGHT_DISMISS_REASONS[number]

/**
 * 「確認した」 (owner decision 2026-12-15): seen and handled. **Put away exactly as 要らない** — the mark is `dismissed`, so
 * `reviewDecision`'s one rule hides it until its material changes (a new key) — but asks no reason and is not negative
 * feedback: kept as this code in `dismiss_reason` (never one a member may send to `…/dismiss`) and counted as its own
 * event in the admin's figures (`checked`), apart from 要らない.
 */
export const INSIGHT_CHECKED_REASON = 'checked'

/**
 * What the member pressed on an insight's card that opened something (`POST …/acted`, design §3-7's
 * `InsightAction` without 後回し / 要らない, which have their own routes). Counted only: it never changes a
 * record, so no 承認・送信・実行・確定 may ever be one of these. Stored as the code (`insight_marks.action_code`).
 */
export const INSIGHT_ACTED_ACTIONS = ['openRecord', 'openApprovalCard', 'openMailDraft', 'openConsultation', 'consultNudge', 'openContactCard'] as const
export type InsightActedAction = typeof INSIGHT_ACTED_ACTIONS[number]

const inList = <T extends string>(list: readonly T[]) => (v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)
export const isInsightSnooze = inList(INSIGHT_SNOOZES)
export const isInsightDismissReason = inList(INSIGHT_DISMISS_REASONS)
export const isInsightActedAction = inList(INSIGHT_ACTED_ACTIONS)

/**
 * The mark of a muted kind (「この種類は出さない」, design §3-5): one row per member and kind, kept until
 * turned back on (never forgotten after `markKeepDays`, unlike the marks of one insight).
 */
export const insightMuteKey = (kind: InsightKind): string => `mute:${kind}`
export function parseInsightMuteKey(value: unknown): InsightKind | null {
  if (typeof value !== 'string' || !value.startsWith('mute:')) return null
  const kind = value.slice(5)
  return isInsightKind(kind) ? kind : null
}

/**
 * When a 後回し ends, as an ISO instant: `tomorrow` = 09:00 of the next business day (on a Friday,
 * Monday's — insights are not added outside working hours anyway), `next_week` = 09:00 of next
 * week's Monday (the next Monday after today). Company time.
 */
export function snoozeUntil(choice: InsightSnooze, nowMs: number, timeZone: string = DEFAULT_COMPANY_TIME_ZONE, companyHolidays: Iterable<string> = []): string {
  const today = companyNow(nowMs, timeZone).slice(0, 10)
  const [y, m, d] = today.split('-').map(Number)
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
  const day = choice === 'tomorrow' ? nextBusinessDay(today, companyHolidays) : addDays(today, ((8 - dow) % 7) || 7)
  return new Date(companyTimeMs(`${day}T${WORKING_HOURS.from}`, timeZone)).toISOString()
}

function readMark(v: unknown): InsightMark | null {
  if (!isObject(v)) return null
  const { key, state, surfacedCount, firstSurfacedAt, snoozeUntil: until, updatedAt } = v
  if (typeof key !== 'string' || parseInsightKey(key) === null) return null
  if (typeof state !== 'string' || !(INSIGHT_MARK_STATES as readonly string[]).includes(state)) return null
  if (typeof surfacedCount !== 'number' || !Number.isInteger(surfacedCount) || surfacedCount < 0 || !isInstant(updatedAt)) return null
  if ((firstSurfacedAt !== null && !isInstant(firstSurfacedAt)) || (until !== null && !isInstant(until))) return null
  return { key, state: state as InsightMarkState, surfacedCount, firstSurfacedAt, snoozeUntil: until, updatedAt }
}

export interface InsightReviewInput {
  nowMs: number
  timeZone?: string
  companyHolidays?: readonly string[]
  /** The member is absent today (records.md "Absence and the delegate"). */
  absentToday?: boolean
  /** `findInsights(...).items`, in its order. */
  insights: readonly Insight[]
  marks: readonly unknown[]
  /** Kinds the member turned off (「この種類は出さない」). */
  mutedKinds?: readonly string[]
  /** 0-2's `insight_surfaces`: the last review (ISO), the company day its counter is for, Mac notifications that day. */
  surfaces?: { lastReviewAt: string | null; day: string | null; desktopToday: number } | null
  /** The member's day limits (`InsightTuning`); left out = `INSIGHT_LIMITS`' 9 and 2. */
  perDay?: { fresh: number; desktop: number }
}

export interface InsightReview {
  /** This read is a review: working hours, not absent, 30 minutes since the last. */
  review: boolean
  /** Keys put at the head now (new ones, and ones whose 後回し ended): ≤ 3, ≤ 9 new a day. */
  fresh: string[]
  /** What the panel shows, in order; `head` — among the head's cards (else under 「ほかに N 件」). */
  visible: { key: string; head: boolean }[]
  /** Insights waiting for a review to be added (not shown yet). */
  pending: number
  /** A Mac notification may be shown for `fresh` (≤ the member's `desktopPerDay` a day). */
  desktop: boolean
}

/**
 * What to show and add now (design §2-5, invariant 5-1-7): 「要らない」 never again for that key;
 * 後回し hidden until it ends, then back at the head once more (the head at most `headTimes`);
 * a muted kind never; new ones only at a review — inside working hours, not absent, 30 minutes
 * after the last — at most 3 per review and 9 first surfacings per company day; a Mac notification
 * at most the member's `desktopPerDay` a day (default 2). A mark older than `markKeepDays` counts as none. Insights that are gone
 * (the record moved on) are simply not in `insights`: their marks say nothing.
 */
export function reviewDecision(input: InsightReviewInput): InsightReview {
  const timeZone = input.timeZone ?? DEFAULT_COMPANY_TIME_ZONE
  const holidays = (input.companyHolidays ?? []).filter(isCalendarDate)
  const now = companyNow(input.nowMs, timeZone)
  const today = now.slice(0, 10)
  const keepMs = INSIGHT_LIMITS.markKeepDays * 24 * 60 * 60_000
  const marks = new Map<string, InsightMark>()
  for (const raw of input.marks) {
    const mark = readMark(raw)
    if (mark && input.nowMs - Date.parse(mark.updatedAt) < keepMs) marks.set(mark.key, mark)
  }
  const muted = new Set(input.mutedKinds ?? [])
  const last = input.surfaces?.lastReviewAt
  const review = inWorkingHours(now, holidays) && input.absentToday !== true &&
    (typeof last !== 'string' || Number.isNaN(Date.parse(last)) || input.nowMs - Date.parse(last) >= INSIGHT_LIMITS.reviewEveryMs)
  const surfacedToday = [...marks.values()].filter(m => m.firstSurfacedAt !== null && companyNow(Date.parse(m.firstSurfacedAt), timeZone).slice(0, 10) === today).length

  const shown: { key: string; head: boolean }[] = []
  const candidates: { key: string; first: boolean }[] = []
  for (const insight of input.insights) {
    if (muted.has(insight.kind) || parseInsightKey(insight.key) === null) continue
    const mark = marks.get(insight.key)
    if (!mark) { candidates.push({ key: insight.key, first: true }); continue }
    if (mark.state === 'dismissed') continue
    if (mark.state === 'snoozed') {
      if (mark.snoozeUntil !== null && Date.parse(mark.snoozeUntil) > input.nowMs) continue
      if (mark.surfacedCount < INSIGHT_LIMITS.headTimes) { candidates.push({ key: insight.key, first: false }); continue }
      shown.push({ key: insight.key, head: false })
      continue
    }
    shown.push({ key: insight.key, head: mark.surfacedCount <= INSIGHT_LIMITS.headTimes })
  }
  const fresh: string[] = []
  if (review) {
    let firstLeft = Math.max(0, (input.perDay?.fresh ?? INSIGHT_LIMITS.freshPerDay) - surfacedToday)
    for (const c of candidates) {
      if (fresh.length >= INSIGHT_LIMITS.freshPerReview) break
      if (c.first) { if (firstLeft <= 0) continue; firstLeft-- }
      fresh.push(c.key)
    }
  }
  const freshSet = new Set(fresh)
  const order = new Map(input.insights.map((i, n) => [i.key, n]))
  const visible = [...shown, ...fresh.map(key => ({ key, head: true }))]
    .sort((a, b) => Number(b.head) - Number(a.head) || (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0))
  const desktopToday = input.surfaces?.day === today ? Math.max(0, input.surfaces.desktopToday) : 0
  return {
    review,
    fresh,
    visible,
    pending: candidates.filter(c => !freshSet.has(c.key)).length,
    desktop: fresh.length > 0 && desktopToday < (input.perDay?.desktop ?? INSIGHT_LIMITS.desktopPerDay),
  }
}
