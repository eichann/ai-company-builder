/**
 * The parts that start work (きっかけの部品): one copy for the scheduled jobs (`jobs.ts`) and, later, for business plugins'
 * steps started the same way. A time of day in the company's time (`JobTimeTrigger`), one watched record's event
 * (`JobRecordTrigger`), the set watch of fixed words (`JobSetTrigger`); what of the ledger is an event at all
 * (`ledgerRowIsEvent`) and whether a row is the change a trigger watches (`triggerMatches`); the strict reading of each.
 *
 * The shapes are stored in jobs' versions and hashed into what their responsible person accepted: a part's shape never
 * changes, a new kind is added beside it. Which schema may hold which part is the job's (`parseJobDefinition`).
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */
import { canonicalJson } from './fixed-content'
import { ONTOLOGY_NAME_RE } from './record-types'
import { RECORD_ID_RE } from './records'
import { isInt, keysExactly, uniqueStrings, type Obj } from './strict-shape'

export const JOB_WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type JobWeekday = typeof JOB_WEEKDAYS[number]

/**
 * When, in the company's time (its zone is the company's, today Asia/Tokyo for every company; the
 * occurrence keeps the zone it was computed in). `at` is `HH:MM` on a 5-minute step (the server
 * clock runs every 5 minutes).
 * - `day`: every day at `at`; `businessDaysOnly` skips weekends, public holidays and the company's days off.
 * - `week`: `weekday` at `at`, moved `businessDaysBefore` business days earlier (「火曜の1営業日前」 = tue, 1).
 * - `month`: day `day` (1–28, or `last`) at `at`; a day that is not a business day stays, or moves to the
 *   business day before / after (`ifHoliday`).
 */
export type JobTimeTrigger =
  | { every: 'day'; at: string; businessDaysOnly: boolean }
  | { every: 'week'; weekday: JobWeekday; at: string; businessDaysBefore: number }
  | { every: 'month'; day: number | 'last'; at: string; ifHoliday: 'as_is' | 'before' | 'after' }

/**
 * Schema 2 (stage 4a of event-triggered jobs, owner memo 「出来事で動く自動の仕事」 §3-11 / §10-9): **one watched record**
 * entered state `to` (from `from` when given; only a real change: the state before and after differ).
 *
 * - **What is watched** (owner decision 2026-11-18, after a Codex review — else 「自分が担当のやることが完了したら」 fires on
 *   every task): a record the server keeps per job (the *watch target*), never matched by a title. It starts at
 *   `startRecord`, the record the person saving the job and the responsible person both read (the responsible person
 *   accepts it: the trigger is part of the consent); with `followMadeTask` the やること an occurrence makes becomes the
 *   next target (set by the server in the same transaction — a duplicate, a tag, an edit or a re-creation never moves
 *   it); replacing it is a new version the responsible person accepts. Each target fires once (an undo and a second
 *   completion of the same record make nothing more).
 * - `assignee: 'responsible'`: the target's assignee is the responsible person at the event (its ledger version) and
 *   right before the job acts — whoever completed it (the requester, the checker…). Their reading it is checked then too.
 * - What is never an event (a migration's or the server's own row, a run's row, an outside system's) is
 *   `ledgerRowIsEvent`; a person's later change of a record a job made counts like any other.
 */
export interface JobRecordTrigger {
  kind: 'record'
  type: string
  event: 'state'
  to: string
  from?: string
  assignee: 'responsible'
  startRecord: string
  followMadeTask: boolean
}

/**
 * Schema 5 (4b-4 PR1, owner memo 「4b-4 商談から提案書」 第6版 §2-1 / 付録 B): the set watch — 「これから来る、条件に合うもの
 * 全部」, beside the one watched record of schemas 2 / 3 (which stay as they are). Not a condition language: every key takes
 * words from its own list (`JOB_SET_WATCH_WORDS`), and the whole combination must be one the core opened
 * (`JOB_SET_WATCH_OPENED`, exact match) — else it is never saved, approved, accepted or resumed. What the words mean:
 * - `recordType` / `taskKind`: what the record is (a やること whose `task_kind` is 「議事録を確認する」 — a server field no
 *   person's or AI's create may write, records.md "Task version 11").
 * - `origin`: where it came from — `meeting`: its one `links.meeting`, and its id the one the meeting's output id gives
 *   (`minutes-review.ts`); never told by a title.
 * - `causes` + `causeRule`: which changes count — `human` under `ledger_v1`: exactly `ledgerRowIsEvent` (a person, or their own
 *   consultation AI; never a migration, the server's own actors, a run, an outside writer or a business plugin's screen).
 * - `assignee`: `responsible_from_creation` — its assignee was the job's responsible person from its first version on.
 * - `event`: `first_done` — the first `done` in the record's whole ledger (never a later one after a reopen).
 * - `unit`: `record` — one occurrence per record at most, over every version and every job (the server's mark, PR2).
 * - `guards`: what the opened combination also checks (PR2 enforces them; written here so the responsible person consents to
 *   them and a changed list is a changed combination): `people_only_meeting` (the meeting has its own attendee list, so one
 *   from before 2026-11-04 is out), `attendee_responsible` (the responsible person attends the meeting or is its assignee, and
 *   reads it now), `outside_attendee` (at least one attendee from outside the company), `after_acceptance` (the meeting first
 *   read and the record made after the job was accepted), `plugin_step_exclusive` (no business plugin step runs the same Skill).
 * The second line (4b-4 A3, 「AI が議事録を読み終えたとき」) is the meeting itself: `recordType` / `taskKind` `meeting` (the meeting
 * record, no kind of its own), `causes: reader_ai` under `reader_v1` (the `finish_reading` → `read` row written by the AI of
 * **any** of the meeting's people — in their 「AI の番」 reading run of that meeting or their own consultation; never a person, the
 * AI of someone not on the meeting, the server, a migration or any other run: owner decision 2026-11-25, the reading is shared
 * with every attendee), `assignee: attendee` (the job runs for its responsible person when they are one of the meeting's people —
 * whoever had it read; their PC does not read it again), `event: first_read` (the first `read` of the meeting's whole ledger), the
 * same `unit` (once per meeting for each responsible person) and guards, `after_acceptance` meaning the meeting first read after
 * the acceptance (it may have arrived before).
 */
export interface JobSetTrigger {
  kind: 'record_set'
  recordType: string
  taskKind: string
  origin: string
  causes: string[]
  causeRule: string
  assignee: string
  event: string
  unit: string
  guards: string[]
}

/**
 * A business plugin's step started by an event (schema 7 only; design memo 「when 2b」 §14): `minutes_read` — a meeting's
 * minutes first read — about the one open record of type `about` (one of the plugin's own types) the meeting is linked to.
 * Which record it is is the server's to find at the event (exactly one, or nothing runs); the step never chooses.
 */
export interface JobStepEventTrigger {
  kind: 'step_event'
  event: JobStepEvent
  about: string
}
/** The events a step's `when:` may name today (each opened on its own; the mail and the outside signal come later). */
export const JOB_STEP_EVENTS = ['minutes_read'] as const
export type JobStepEvent = typeof JOB_STEP_EVENTS[number]

export type JobTrigger = JobTimeTrigger | JobRecordTrigger | JobSetTrigger | JobStepEventTrigger

/** A missed occurrence: only the latest one runs (`latest_only`), or none (`skip`); either expires. */
export interface JobMissed { policy: 'latest_only' | 'skip'; expiresAfterMinutes: number }

/**
 * What starts a business plugin's step instead of a record's state (`when:` in its declaration, design memo 「きっかけで動く手順」
 * §1). One kind today, a time of day in the company's time (the same `JobTimeTrigger` a scheduled job holds); the events
 * (minutes read, a mail from the counterpart, an outside signal) are added beside it as their own kinds, never by changing it.
 */
export type PluginStepJobWhen =
  | { kind: 'time'; time: JobTimeTrigger }
  /** 2c: a meeting's minutes first read, about the one open record of the plugin's type `about` it is linked to. */
  | { kind: 'event'; event: JobStepEvent; about: string }
/** The connector's event `event`, about the one open record of `about` whose field `match` holds the event's value of the same name. */
export interface PluginStepOutsideWhen { kind: 'outside'; event: string; about: string; match: string }
/**
 * Every record of `of` whose field `by` points at a record of `about` is over (one of its type's `final` states), and there
 * is at least one, while that record is in `state`: once each time an action brought it into `state`.
 */
export interface PluginStepSettledWhen { kind: 'all_settled'; of: string; by: string; about: string; state: string }
/**
 * An answer came to a mail the record's `assignee` sent from ACB about that record (a まとまり): the answer to that one mail,
 * nothing else of the mailbox. `personalInfo` is always written: only a business that says it uses none has this start.
 */
export interface PluginStepReplyWhen { kind: 'mail_reply'; about: string; personalInfo: 'not_used' }
/** What happens for one record (`about`), run for that record's `assignee` (never one chosen person: no job is made of it). */
export type PluginStepArrivalWhen = PluginStepOutsideWhen | PluginStepSettledWhen | PluginStepReplyWhen
export type PluginStepWhen = PluginStepJobWhen | PluginStepArrivalWhen
/** How long what arrived (from outside, an answer to a mail) may wait for its person's PC, counted from when it happened. After that it is never started. */
export const STEP_ARRIVAL_WAIT_MS = 24 * 3_600_000

/** The first app version whose AI takes a turn an answer to a mail started. Until a member's app does, such an answer is an ordinary message to them. */
export const MAIL_REPLY_APP_VERSION = '0.12.0'

/**
 * How long a step's time occurrence waits for the responsible person's PC by default (design §4, owner decision 2026-12-22):
 * two hours, then it is not started and they are told. Only the latest missed occurrence runs.
 */
export const STEP_TIME_MISSED_DEFAULT: Readonly<JobMissed> = Object.freeze({ policy: 'latest_only', expiresAfterMinutes: 120 })

/** At most this many occurrences of one triggered step a day (design §5, owner decision 2026-12-22; the job's `runsPerDay`). */
export const STEP_RUNS_PER_DAY_DEFAULT = 20

/** A trigger of schema 2 / 3 (one watched record's event). */
export function isRecordTrigger(t: unknown): t is JobRecordTrigger {
  return !!t && typeof t === 'object' && (t as { kind?: unknown }).kind === 'record'
}

/** A trigger of schema 7 started by an event (`JobStepEventTrigger`). */
export function isStepEventTrigger(t: unknown): t is JobStepEventTrigger {
  return !!t && typeof t === 'object' && (t as { kind?: unknown }).kind === 'step_event'
}

/**
 * How long a step's event occurrence waits for the responsible person's PC by default (design §14, decided 2026-12-22): a day,
 * counted from the event. Only the occurrence of that event runs.
 */
export const STEP_EVENT_MISSED_DEFAULT: Readonly<JobMissed> = Object.freeze({ policy: 'latest_only', expiresAfterMinutes: 24 * 60 })

export function parseStepEventTrigger(v: Obj, problems: string[]): JobStepEventTrigger | null {
  if (!keysExactly(v, ['kind', 'event', 'about'], 'trigger', problems)) return null
  if (!(JOB_STEP_EVENTS as readonly unknown[]).includes(v.event)) { problems.push('trigger.event.BAD'); return null }
  if (typeof v.about !== 'string' || !ONTOLOGY_NAME_RE.test(v.about)) { problems.push('trigger.about.BAD'); return null }
  return { kind: 'step_event', event: v.event as JobStepEvent, about: v.about }
}

/** A trigger of schema 5 (the set watch). */
export function isSetTrigger(t: unknown): t is JobSetTrigger {
  return !!t && typeof t === 'object' && (t as { kind?: unknown }).kind === 'record_set'
}

/**
 * The words a set watch is written in (schema 5), each key its own list; a value outside it is `trigger.<key>.BAD`. Adding a
 * word here opens nothing: only `JOB_SET_WATCH_OPENED` does.
 */
export const JOB_SET_WATCH_WORDS = {
  recordType: ['task', 'meeting'],
  taskKind: ['minutes_review', 'meeting'],
  origin: ['meeting'],
  causes: ['human', 'reader_ai'],
  causeRule: ['ledger_v1', 'reader_v1'],
  assignee: ['responsible_from_creation', 'attendee'],
  event: ['first_done', 'first_read'],
  unit: ['record'],
  guards: ['after_acceptance', 'attendee_responsible', 'outside_attendee', 'people_only_meeting', 'plugin_step_exclusive'],
} as const satisfies Record<Exclude<keyof JobSetTrigger, 'kind'>, readonly string[]>

/**
 * The combinations a set watch may be (owner decision 2026-11-23, memo 第6版 §2-1): saved, approved, accepted and resumed only
 * when its trigger is exactly one of these, lists in the order written here. The first and only one is 4b-4's: 「自分が担当の
 * 『議事録を確認する』が、その一生で初めて完了したとき」. Opening another combination is one more line here, with its own guards
 * and tests reviewed then; removing a line stops every job of it (never approved, accepted or resumed again).
 */
export const JOB_SET_WATCH_OPENED: readonly JobSetTrigger[] = [
  {
    kind: 'record_set', recordType: 'task', taskKind: 'minutes_review', origin: 'meeting', causes: ['human'], causeRule: 'ledger_v1',
    assignee: 'responsible_from_creation', event: 'first_done', unit: 'record',
    guards: ['after_acceptance', 'attendee_responsible', 'outside_attendee', 'people_only_meeting', 'plugin_step_exclusive'],
  },
  {
    kind: 'record_set', recordType: 'meeting', taskKind: 'meeting', origin: 'meeting', causes: ['reader_ai'], causeRule: 'reader_v1',
    assignee: 'attendee', event: 'first_read', unit: 'record',
    guards: ['after_acceptance', 'attendee_responsible', 'outside_attendee', 'people_only_meeting', 'plugin_step_exclusive'],
  },
]

/**
 * Which opened line a set watch is (4b-4 A3, owner decision D2 2026-11-25: the admin chooses per job; the first line stays as it
 * is): `review_done` — 「自分が担当の『議事録を確認する』を初めて完了したとき」 (the line of 4b-4 PR1); `first_read` — 「自分が出た
 * 会議の議事録を、出た人のだれかの AI が初めて読み終えたとき」. null for a combination not opened (never guessed from some of its words).
 */
export type JobSetWatchLine = 'review_done' | 'first_read'
export function jobSetWatchLine(trigger: JobSetTrigger): JobSetWatchLine | null {
  if (!jobSetWatchOpened(trigger)) return null
  return trigger.event === 'first_read' ? 'first_read' : trigger.event === 'first_done' ? 'review_done' : null
}

/** Is this set watch exactly one of the opened combinations (every key, every list in its order)? */
export function jobSetWatchOpened(trigger: JobSetTrigger): boolean {
  const text = canonicalJson(trigger)
  return JOB_SET_WATCH_OPENED.some(o => canonicalJson(o) === text)
}

/**
 * Stage 4a: the record types an event-triggered job may watch, and the states of each it may name (`to` / `from`).
 * Only a やること for now (owner decision ⑤: 「自分が担当のやることが完了したら、次のやることを自分に作る」). Never the AI's
 * turn (`preparing`) or a proposal (`proposed`, `dismissed`): the AI's turn is refused anyway (⑧, checked again by the
 * server against the company's types and business plugins), and a proposal is nobody's turn.
 */
export const JOB_EVENT_STATES: Readonly<Record<string, readonly string[]>> = {
  task: ['todo', 'in_progress', 'review', 'waiting', 'done', 'cancelled', 'declined', 'awaiting_acceptance'],
}
export const JOB_EVENT_TYPES: readonly string[] = Object.keys(JOB_EVENT_STATES)

const AT_RE = /^(?:[01][0-9]|2[0-3]):[0-5][05]$/

export function parseRecordTrigger(v: Obj, problems: string[]): JobRecordTrigger | null {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(v, k)
  // Never without its watched record: refused with its own code (the server says it in plain words).
  if (!has('startRecord')) { problems.push('trigger.startRecord.REQUIRED'); return null }
  if (!keysExactly(v, ['kind', 'type', 'event', 'to', 'assignee', 'startRecord', 'followMadeTask', ...(has('from') ? ['from'] : [])], 'trigger', problems)) return null
  const start = problems.length
  const states = typeof v.type === 'string' && Object.prototype.hasOwnProperty.call(JOB_EVENT_STATES, v.type) ? JOB_EVENT_STATES[v.type] : null
  if (!states) problems.push('trigger.type.BAD')
  // Only a state reached (a record made is never one existing record to watch).
  if (v.event !== 'state') problems.push('trigger.event.BAD')
  if (v.assignee !== 'responsible') problems.push('trigger.assignee.BAD')
  if (typeof v.to !== 'string' || (states !== null && !states.includes(v.to))) problems.push('trigger.to.BAD')
  if (has('from') && (typeof v.from !== 'string' || (states !== null && !states.includes(v.from)) || v.from === v.to)) problems.push('trigger.from.BAD')
  if (typeof v.startRecord !== 'string' || !RECORD_ID_RE.test(v.startRecord) || !v.startRecord.startsWith(`${String(v.type)}-`)) problems.push('trigger.startRecord.BAD')
  if (typeof v.followMadeTask !== 'boolean') problems.push('trigger.followMadeTask.BAD')
  if (problems.length > start) return null
  return {
    kind: 'record', type: v.type as string, event: 'state', to: v.to as string, ...(has('from') ? { from: v.from as string } : {}),
    assignee: 'responsible', startRecord: v.startRecord as string, followMadeTask: v.followMadeTask as boolean,
  }
}

const SET_WATCH_ONE_WORD = ['recordType', 'taskKind', 'origin', 'causeRule', 'assignee', 'event', 'unit'] as const
const SET_WATCH_LISTS = ['causes', 'guards'] as const

/** Schema 5: every key from its own list, then the whole combination one of `JOB_SET_WATCH_OPENED` (`trigger.NOT_OPENED`). */
export function parseSetTrigger(v: Obj, problems: string[]): JobSetTrigger | null {
  if (!keysExactly(v, ['kind', ...SET_WATCH_ONE_WORD, ...SET_WATCH_LISTS], 'trigger', problems)) return null
  const start = problems.length
  for (const k of SET_WATCH_ONE_WORD) {
    const words: readonly string[] = JOB_SET_WATCH_WORDS[k]
    if (typeof v[k] !== 'string' || !words.includes(v[k] as string)) problems.push(`trigger.${k}.BAD`)
  }
  const lists: Partial<Record<typeof SET_WATCH_LISTS[number], string[]>> = {}
  for (const k of SET_WATCH_LISTS) {
    const words: readonly string[] = JOB_SET_WATCH_WORDS[k]
    const list = uniqueStrings(v[k], s => words.includes(s), words.length)
    // At least one counted cause: a set watch that counts no change would be a different thing, never "everything".
    if (!list || (k === 'causes' && list.length === 0)) problems.push(`trigger.${k}.BAD`)
    else lists[k] = list
  }
  if (problems.length > start) return null
  const trigger: JobSetTrigger = {
    kind: 'record_set', recordType: v.recordType as string, taskKind: v.taskKind as string, origin: v.origin as string,
    causes: lists.causes as string[], causeRule: v.causeRule as string, assignee: v.assignee as string, event: v.event as string,
    unit: v.unit as string, guards: lists.guards as string[],
  }
  // Words alone open nothing: only a combination the core opened is a set watch (owner decision 2026-11-23, §2-1).
  if (!jobSetWatchOpened(trigger)) { problems.push('trigger.NOT_OPENED'); return null }
  return trigger
}

/** A time of day (schema 1's trigger): `every` day / week / month, each with exactly its own keys. */
export function parseTimeTrigger(v: Obj, problems: string[]): JobTimeTrigger | null {
  // Only this trigger's own problems count: a caller may pass a list that holds others already.
  const start = problems.length
  if (v.every === 'day') {
    if (!keysExactly(v, ['every', 'at', 'businessDaysOnly'], 'trigger', problems)) return null
    if (typeof v.at !== 'string' || !AT_RE.test(v.at)) problems.push('trigger.at.BAD')
    if (typeof v.businessDaysOnly !== 'boolean') problems.push('trigger.businessDaysOnly.BAD')
    return problems.length > start ? null : { every: 'day', at: v.at as string, businessDaysOnly: v.businessDaysOnly as boolean }
  }
  if (v.every === 'week') {
    if (!keysExactly(v, ['every', 'weekday', 'at', 'businessDaysBefore'], 'trigger', problems)) return null
    if (!(JOB_WEEKDAYS as readonly unknown[]).includes(v.weekday)) problems.push('trigger.weekday.BAD')
    if (typeof v.at !== 'string' || !AT_RE.test(v.at)) problems.push('trigger.at.BAD')
    if (!isInt(v.businessDaysBefore, 0, 5)) problems.push('trigger.businessDaysBefore.BAD')
    return problems.length > start ? null : { every: 'week', weekday: v.weekday as JobWeekday, at: v.at as string, businessDaysBefore: v.businessDaysBefore as number }
  }
  if (v.every === 'month') {
    if (!keysExactly(v, ['every', 'day', 'at', 'ifHoliday'], 'trigger', problems)) return null
    if (!(v.day === 'last' || isInt(v.day, 1, 28))) problems.push('trigger.day.BAD')
    if (typeof v.at !== 'string' || !AT_RE.test(v.at)) problems.push('trigger.at.BAD')
    if (!['as_is', 'before', 'after'].includes(v.ifHoliday as string)) problems.push('trigger.ifHoliday.BAD')
    return problems.length > start ? null : { every: 'month', day: v.day as number | 'last', at: v.at as string, ifHoliday: v.ifHoliday as 'as_is' | 'before' | 'after' }
  }
  problems.push('trigger.every.BAD')
  return null
}

/**
 * A trigger of a shape this build knows: a time of day (every day / week / month), since 4a a record's event, since 4b-4 a set
 * watch (its words; whether the combination is opened is `parseJobDefinition`'s).
 */
export function isKnownJobTrigger(t: unknown): t is JobTrigger {
  if (!t || typeof t !== 'object') return false
  if (isSetTrigger(t)) return true
  if (isStepEventTrigger(t)) return (JOB_STEP_EVENTS as readonly string[]).includes(t.event) && typeof t.about === 'string'
  if (isRecordTrigger(t)) return JOB_EVENT_TYPES.includes(t.type) && t.event === 'state' && typeof t.to === 'string'
  return isTimeTrigger(t)
}

/** A trigger that is a time of day (schema 1). */
export function isTimeTrigger(t: unknown): t is JobTimeTrigger {
  if (!t || typeof t !== 'object') return false
  const { every, at } = t as { every?: unknown; at?: unknown }
  return (every === 'day' || every === 'week' || every === 'month') && typeof at === 'string' && /^\d{2}:\d{2}$/.test(at)
}

/**
 * A ledger row as the event scan sees it (stage 4a, owner memo §3-4 / §12 ②): its delivery number, the record's type,
 * the change (action, the state before and after), who (`actorKind`, `actorId`), `runId` and the origin mark.
 */
export interface LedgerEventRow {
  seq: number
  recordId: string
  version: number
  type: string
  action: string
  fromState: string | null
  toState: string | null
  actorKind: string
  actorId: string
  runId: string | null
  origin: string | null
  /** A person's call through a business plugin's screen (the ledger's `via`, JSON), or null. */
  via: string | null
  at: string
}

/**
 * Whether a ledger row may be an event at all (owner decision ②). Never: a row with an origin mark (a startup
 * migration's; the server's own actors' — the clock, a job's operation, the inbox's intake); a row written in an
 * execution run (`runId`: a scheduled job's run, on the server or a PC, or an 「AI の番」 — a business plugin's step, the
 * inbox's judgement; the origin mark alone is not enough: a PC run's row has none); a row of an outside actor
 * (`external`: a connector plugin's import, the minutes intake — stage 4-0's decision 7). A person's change counts, and
 * so does their AI's in their own consultation (`ai` with no run).
 */
export function ledgerRowIsEvent(row: Pick<LedgerEventRow, 'origin' | 'runId' | 'actorKind'> & { via?: string | null }): boolean {
  if (row.origin !== null) return false
  if (row.runId !== null) return false
  // A change written through a business plugin's screen (owner decision ②, 2026-11-18): its code and a person's press
  // cannot be told apart, so it is never an event.
  if (row.via !== undefined && row.via !== null) return false
  return row.actorKind === 'human' || row.actorKind === 'ai'
}

/**
 * Whether the row is the change the trigger watches for: its type, a real change of state into `to` (from `from` when
 * named — never a row whose state did not change). Which record (the watch target), its assignee and the responsible
 * person's reading are the server's (they need the job and the record).
 */
export function triggerMatches(trigger: JobRecordTrigger, row: Pick<LedgerEventRow, 'type' | 'fromState' | 'toState'>): boolean {
  if (row.type !== trigger.type) return false
  if (row.fromState === null || row.toState === null || row.fromState === row.toState) return false
  if (row.toState !== trigger.to) return false
  return trigger.from === undefined || row.fromState === trigger.from
}
