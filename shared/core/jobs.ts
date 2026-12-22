/**
 * Scheduled jobs (定期の仕事, B 「実行を記録から分ける」 PR 3a, `.claude/rules/jobs.md`): the definition a
 * job's version holds, one strict parser for it, and the ids of jobs and their occurrences.
 *
 * A definition is data an owner / admin picks from lists — never a cron string, an expression or a
 * condition language. It says when (`trigger`, in the company's time), what is checked first without
 * the AI (`check`), what runs (`run`: a core operation on the server, or a company Skill pinned at a
 * fingerprint on the responsible person's PC), where (`placement`: `e` the server's own operation, `a`
 * the responsible person's PC), what happens to a missed occurrence (`missed`), and the grant — what
 * a run may touch, in the words business plugins' steps already use (`PLUGIN_STEP_TOOLS`,
 * `AI_ROUTES`), never new ones. Everything else is refused: an unknown key or value at any level is
 * an error, so a definition stored today means exactly one thing to every later build.
 *
 * `schema` versions the shape: a stored version keeps the schema it was written with, and a later
 * build adds `schema: 2` beside it instead of re-reading old rows differently.
 *
 * Pure (server/tests/unit/core-purity.test.ts). The server hashes `jobDefinitionCanonical` /
 * `jobConsentCanonical` (sha256) — this module never hashes.
 */
import { AI_ROUTES, AI_TURN_BASE_ROUTES } from './ai-turn-routes'
import { BUILTIN_CONNECTORS, isBuiltinConnectorId, type DeliveryPlaceKind } from './builtin-connectors'
import { canonicalJson } from './fixed-content'
import { isValidFolderName, isValidSkillName } from './names'
import { PLUGIN_STEP_TOOLS } from './plugin-flow-declaration'
import { deliverableFolderProblem } from './plugin-step-runs'
import { ONTOLOGY_NAME_RE, type TypeDefinition } from './record-types'
import { RECORD_ID_RE } from './records'

/**
 * The definition shapes this build reads: `1` — a time of day (`JobTimeTrigger`); `2` (stage 4a of event-triggered
 * jobs) — a record's event (`JobRecordTrigger`), run by the server's operation; `3` (stage 4b-1, owner memo 「段4b 設計メモ」
 * D2) — a record's event run by the responsible person's PC AI (a procedure, placement `a`, the check
 * `source_record`); `4` (member proposals, owner memo 「AIへの相談から定期の仕事」 第4版 §10-3) — schema 1's content (a time of day,
 * a Skill run by the responsible person's PC AI) with the mark `origin: 'member_proposal'`: a job a member proposed from the AI
 * chat. Every version of such a job stays schema 4 and only the proposal entrance makes one (jobs.md "Member proposals"); `5` (4b-4 PR1, owner memo 「4b-4 商談から提案書」 第6版 §2-1) — the set
 * watch 「これから来る、条件に合うもの全部」 (`JobSetTrigger`): a combination of fixed words that must be one of
 * `JOB_SET_WATCH_OPENED`, a department Skill run by the responsible person's PC AI. A version of a schema is made only by a client
 * that announced it reads that schema (`JOB_SCHEMAS_HEADER`): the screens announce what they can show (`ADMIN_JOB_SCHEMAS` /
 * `APP_JOB_SCHEMAS`), never this list.
 */
export const JOB_SCHEMAS = [1, 2, 3, 4, 5, 6, 7] as const
export type JobSchema = typeof JOB_SCHEMAS[number]
/** The schema of a job a member proposed (jobs.md "Member proposals"): schema 1's content plus `origin`. */
export const JOB_PROPOSAL_SCHEMA = 4
/** The mark a schema-4 definition carries (and no other schema may). */
export const JOB_PROPOSAL_ORIGIN = 'member_proposal'
/** The schema of a set watch (「これから来る、条件に合うもの全部」, jobs.md "The set watch (schema 5)"). */
export const JOB_SET_WATCH_SCHEMA = 5
/**
 * The schema of a job allowed to run in the cloud (クラウド実行 Level 1, owner decisions 2026-12-19/20): schema 1's time of day,
 * the `new_meetings` check, a Skill of the Skill shelf pinned at its version, run by **the responsible person's own cloud
 * runner** (placement `cloud`) on **their own subscription** (`subscription: 'member'`), and nothing but the one やること only
 * they see. Every other power is refused here (`parseJobDefinition`): files on a PC (`new_files`, reads, writes), sending or
 * drafting outside, a place outside, a browser, a plugin's code, any route but the found meetings' minutes. A job of any other
 * schema never runs in the cloud (its placement stays what it was: `a` is the member's PC).
 */
export const JOB_CLOUD_SCHEMA = 6
/**
 * Schema 7 (きっかけ ③a, design memo 「決まった日に記録を作る」 12-22): at a time of day the server, with no AI, makes one record of
 * a business plugin's type (`run.operation: 'create_record'`) in a department, as the responsible person — only what they could
 * make themselves then, the record's assignee being them. A step that starts in the record's first state picks it up the usual
 * way. Its only shape: the server's operation, a time of day, no check, `grant.creates` exactly that type.
 */
export const JOB_CREATE_RECORD_SCHEMA = 7
/**
 * Whose subscription a cloud run uses (part of what the responsible person consents to): `member` — their own (ACB never
 * collects or sees its login; the runner holds it). When it runs out, the run waits for it to come back: it never moves to a
 * paid road by itself. A company's own API is a later value here (and a new consent); none is opened today.
 */
export const JOB_CLOUD_SUBSCRIPTIONS = ['member'] as const
export type JobCloudSubscription = typeof JOB_CLOUD_SUBSCRIPTIONS[number]
/**
 * A cloud job's occurrence may wait at least this long (`missed.expiresAfterMinutes`): it runs at night only, and a day
 * always holds one — a shorter wait could expire before the night it would run in.
 */
export const JOB_CLOUD_EXPIRES_MIN_MINUTES = 24 * 60

/** A job's state: a draft until first approved; paused / retired keep it from running. */
export type JobState = 'draft' | 'active' | 'paused' | 'retired'

export const JOB_NAME_MAX = 60
export const JOB_TASK_TITLE_MAX = 80
/** Its summary's. Every instruction to the AI states these two from here (the cloud's said 400 and lost the answers over 300). */
export const JOB_TASK_SUMMARY_MAX = 300

/**
 * A job's id: `job.` + 32 lowercase hex. An occurrence's: `occ.` + 32 lowercase hex. An occurrence id
 * is what a run's subject id holds (`ai_runs.record_id`, the column every kind shares), so it must
 * never equal a record id: `RECORD_ID_RE` has no `.`, so no string matching these does
 * (`isOccurrenceId` checks it again, and the occurrence table's CHECK keeps the shape).
 */
export const JOB_ID_RE = /^job\.[0-9a-f]{32}$/
export const OCCURRENCE_ID_RE = /^occ\.[0-9a-f]{32}$/

export function isJobId(value: unknown): value is string {
  return typeof value === 'string' && JOB_ID_RE.test(value)
}

/** An occurrence id — and, by construction, never a record id. */
export function isOccurrenceId(value: unknown): value is string {
  return typeof value === 'string' && OCCURRENCE_ID_RE.test(value) && !RECORD_ID_RE.test(value)
}

const HEX32_RE = /^[0-9a-f]{32}$/
/** `hex`: 32 lowercase hex characters (the caller's randomness: this module has none). */
export function newJobId(hex: string): string {
  if (!HEX32_RE.test(hex)) throw new Error('newJobId: needs 32 lowercase hex characters')
  return `job.${hex}`
}
export function newOccurrenceId(hex: string): string {
  if (!HEX32_RE.test(hex)) throw new Error('newOccurrenceId: needs 32 lowercase hex characters')
  return `occ.${hex}`
}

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
 * Schema 2 (stage 4a of event-triggered jobs, owner memo 「出来事で動く定期の仕事」 §3-11 / §10-9): **one watched record**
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

export type JobTrigger = JobTimeTrigger | JobRecordTrigger | JobSetTrigger

/** A trigger of schema 2 / 3 (one watched record's event). */
export function isRecordTrigger(t: unknown): t is JobRecordTrigger {
  return !!t && typeof t === 'object' && (t as { kind?: unknown }).kind === 'record'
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

/**
 * What a set watch's scan wrote for one matching record (4b-4 PR2, the 「使った」 mark — one per record in the company, over
 * every version and job: `ai_job_meeting_reviews`): `made` (its occurrence), or why none was made — `paused` (it came while
 * the job or the company was stopped), `before_acceptance` (the meeting was first read, or the record made, before the job
 * was accepted — or that cannot be told), `day_limit` (beyond the day's limit), `not_matched` (a guard of the combination did
 * not hold: the meeting, its people, its outside attendees, the record's assignee), `step_busy` (a business plugin step runs
 * the same Skill for that meeting). Short codes, stored; never text.
 */
export const JOB_SET_MARK_OUTCOMES = ['made', 'paused', 'before_acceptance', 'day_limit', 'not_matched', 'step_busy'] as const
export type JobSetMarkOutcome = typeof JOB_SET_MARK_OUTCOMES[number]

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

/**
 * What is checked first, without the AI (owner decision D6: the clock alone never runs the AI).
 * `none`: nothing (only for a server operation). `new_files`: something new under `path` since the
 * job's previous occurrence (checked on the PC; `path` must be one of the grant's `reads.paths`).
 * `new_meetings` (B PR 5a-2): a meeting the responsible person attended since the previous occurrence
 * (the server finds them: `meeting` records whose people-only list names them), only those whose title
 * holds one of `titleWords` when any are given; its run may read those meetings' minutes only, and only
 * when the grant names `JOB_MINUTES_ROUTE` (part of what the responsible person accepts).
 */
export type JobCheck = { kind: 'none' } | { kind: 'new_files'; path: string } | { kind: 'new_meetings'; titleWords: string[] }
  | { kind: 'source_record'; doneMark: JobDoneMark } | { kind: 'matched_record' }

/**
 * The done mark of an event job run by the PC (schema 3, owner memo 「段4b 設計メモ」 D3): what, on the watched record, says
 * the work is done already, so the AI is not called — `none`, or `file_linked` (a file — a company file or a Drive file
 * a person linked — is linked from the record already). The server reads the record's links only, never a file.
 */
export const JOB_DONE_MARKS = ['none', 'file_linked'] as const
export type JobDoneMark = typeof JOB_DONE_MARKS[number]

/** The checks a PC can run (`none` is the server's operation only). The app says which it runs when it claims. */
export const JOB_PC_CHECK_KINDS = ['new_files', 'new_meetings'] as const
export type JobPcCheckKind = typeof JOB_PC_CHECK_KINDS[number]
/**
 * The check of an event job run by the PC (schema 3, stage 4b-1): `source_record` — the server checks, before the AI
 * and at every call, that the watched record still asks for it (still in the trigger's state, its assignee the
 * responsible person, theirs to read, not 「AI の番」, no done mark). Kept **out of** `JOB_PC_CHECK_KINDS`, which every
 * app build sends on its claim: an app names it only once it runs event occurrences (stage 4b-2), so a rebuilt older
 * app never claims one (together with the occurrence kind `event`, `JobOccurrenceKind`).
 */
export const JOB_EVENT_CHECK_KINDS = ['source_record'] as const
/**
 * The check of a set watch (schema 5, 4b-4): `matched_record` — the server checks, before the AI and at every call, that the
 * record its occurrence was made for still matches the combination and its guards (PR2). Kept out of `JOB_PC_CHECK_KINDS` and
 * `JOB_EVENT_CHECK_KINDS`, which released apps name on their claims: only an app that runs set watches (PR5) will name it.
 */
export const JOB_SET_CHECK_KIND = 'matched_record'
/**
 * The app's second lock for the set watch's second line (4b-4 A3, independent review M2): an app names it beside
 * `matched_record` (the turn list's `?checks=` and the claim's `checks`) only when it knows that line — its first message says
 * what triggered the run. A released app of PR5 names only `matched_record`: it is never listed or handed such a turn.
 */
export const JOB_SET_FIRST_READ_LOCK = 'set_first_read'
/**
 * How long an event occurrence run by the PC waits for the responsible person's app by default (owner memo D6: one day;
 * `missed.expiresAfterMinutes`). The admin form's default (stage 4b-3); the parser keeps the range of every job.
 */
export const JOB_EVENT_PC_EXPIRES_DEFAULT_MINUTES = 24 * 60
export const JOB_TITLE_WORDS_MAX = 5
export const JOB_TITLE_WORD_MAX = 40
/** The route that reads a meeting's minutes (`minutes_read`): a PC job's run reaches it only for the meetings its check found. */
export const JOB_MINUTES_ROUTE = 'GET /minutes/:recordId/text'

/**
 * A job's procedure, pinned when its version is made (the server reads the fingerprint, never the
 * caller): a company Skill of the shared company folder at its tree id (`company_skill`), or — in a
 * company without the shared folder (B PR 5a) — a Skill of the Skill shelf (`shelf_skill`): the shelf
 * item (`item`, which fixes its place) at its version (`fingerprint`, sha256 of `shelfListing`), `skill`
 * its name as the shelf had it.
 */
export type JobProcedure =
  | { source: 'company_skill'; skill: string; fingerprint: string }
  | { source: 'shelf_skill'; item: string; skill: string; fingerprint: string }
  | ({ source: 'department_skill' } & JobSkillPin)

/**
 * A department's Skill pinned at its tree (schema 5, 4b-4 §4-4): `<place>/.claude/skills/<skill>` on the shared branch, `place`
 * one department folder (`isValidFolderName`, NFC). The procedure of a set watch and each Skill its run may read
 * (`grant.reads.skills`): the server fills `fingerprint` (the tree id) when the version is made, never the caller.
 */
export interface JobSkillPin { place: string; skill: string; fingerprint: string }
/** At most this many Skills a set watch's run may read besides its procedure. */
export const JOB_READ_SKILLS_MAX = 4
/** Where a department Skill lives: the path its reader must read, and where the server's git reads it. */
export function departmentSkillPath(pin: { place: string; skill: string }): string {
  return `${pin.place}/.claude/skills/${pin.skill}`
}

/**
 * What runs. `operation` (placement `e`, on the server, no AI): today only `create_task` — a やること for
 * the responsible person titled `title`, due `dueBusinessDays` business days after the occurrence
 * (null: none). `procedure` (placement `a`, the responsible person's PC): a Skill pinned at the
 * fingerprint the server read when this version was made (`JobProcedure`).
 */
export type JobRun =
  | { kind: 'operation'; operation: 'create_task'; title: string; dueBusinessDays: number | null }
  /** Schema 7 only: a record of `type` (a business plugin's) titled `title`, in the department `folder`. */
  | { kind: 'operation'; operation: 'create_record'; type: string; folder: string; title: string; dueBusinessDays: number | null }
  | { kind: 'procedure'; procedure: JobProcedure }

/**
 * `e`: the server's own core operation. `a`: the responsible person's PC. `cloud` (schema 6 only, `JOB_CLOUD_SCHEMA`): the
 * responsible person's own cloud runner, a stand-in for their PC (the server still runs no AI). `auto` (schema 6 only, クラウド実行
 * Level 2–3, 「自動」): the responsible person's PC first; the cloud runner continues the same run only when the PC hands it over
 * or vanishes (`shared/core/cloud-continue.ts`). (`b`, `c` stay reserved for what they were set aside for: never this.)
 */
export const JOB_PLACEMENTS = ['e', 'a', 'cloud', 'auto'] as const
export type JobPlacement = typeof JOB_PLACEMENTS[number]

/** A missed occurrence: only the latest one runs (`latest_only`), or none (`skip`); either expires. */
export interface JobMissed { policy: 'latest_only' | 'skip'; expiresAfterMinutes: number }

/**
 * The tools a job's grant may name: business plugins' step tools without those that reach outside on
 * their own (`web_research`) or need a plugin's context (`plugin_operations`): neither is allowed to
 * an unattended run in schema 1.
 */
export const JOB_GRANT_TOOLS: readonly string[] = PLUGIN_STEP_TOOLS.filter(t => t !== 'web_research' && t !== 'plugin_operations')
/** Record types a job's run may create (schema 1: a やること only). */
export const JOB_CREATABLE_TYPES: readonly string[] = ['task']

/**
 * A place outside ACB where a job's deliverables go (owner decision 2026-11-11): a connector and a kind of
 * place it declares (`BUILTIN_CONNECTORS[…].deliveryPlaces`), and `ref` — the exact place. Never one
 * service's own field, so another connector's place (OneDrive, Box) is another `connector` / `kind`, not a new
 * shape. In a definition `ref` is null: the responsible person chooses it when accepting (`chosenBy:
 * 'responsible'` — under a per-member permission such as Drive's `drive.file` only their own pick opens it);
 * the accepted place has it filled (`parseJobAcceptedPlace`).
 */
export interface JobDeliveryPlace {
  connector: string
  kind: string
  ref: string | null
}

/**
 * The grant (実行契約, design memo §4-1): the most a run of this version may do, on top of the
 * responsible person's own rights. `routes` are names from `AI_ROUTES` (no conditions in schema 1);
 * `reads.calls` (connector reads) stays empty; `writes`: nothing, or only the deliverable folder
 * `<place>/.personal/<folder>/` on the PC (`<folder>`: one department-rule folder name, `deliverableFolderProblem`); `outbound`: `none`, or drafts only (sending is always a
 * person's); `limits`: minutes per run and runs per day. `deliverTo` (absent = none): a place outside ACB
 * the run may also put its deliverables (made in the deliverable folder first) into — and nothing else there.
 */
export interface JobGrant {
  tools: string[]
  creates: string[]
  routes: string[]
  /** `skills`: schema 5 only, and absent elsewhere (every other grant is byte for byte what it was) — department Skills the run reads. */
  reads: { paths: string[]; calls: never[]; skills?: JobSkillPin[] }
  writes: { area: 'none' } | { area: 'deliverable'; place: string; folder: string }
  outbound: 'none' | 'draft_only'
  limits: { minutes: number; runsPerDay: number }
  deliverTo?: JobDeliveryPlace
}

export interface JobDefinition {
  schema: JobSchema
  name: string
  /** The responsible person (責任者): the job runs as this member (owner decision D3). */
  actingUser: string
  trigger: JobTrigger
  check: JobCheck
  run: JobRun
  placement: JobPlacement
  missed: JobMissed
  grant: JobGrant
  /** Schema 4 only (and required there): the job came from a member's proposal (jobs.md "Member proposals"). */
  origin?: typeof JOB_PROPOSAL_ORIGIN
  /** Schema 6 only (and required there): whose subscription the cloud run uses (`JOB_CLOUD_SUBSCRIPTIONS`). */
  subscription?: JobCloudSubscription
  /**
   * Schema 5 only (and required there): the reasons the procedure's Skill declares for its judgement (`decision.json`, read by
   * the server from the pinned tree when the version is made — never the caller's). A run's report names one of them (PR3).
   */
  decision?: JobDecision
}

/** A judgement's reason the Skill declares: an ASCII code and its words for the person. */
export interface JobDecisionReason { code: string; label: string }
export interface JobDecision { reasons: JobDecisionReason[] }
export const JOB_DECISION_REASONS_MAX = 20
export const JOB_DECISION_LABEL_MAX = 40
const DECISION_CODE_RE = /^[a-z][a-z0-9_]{0,39}$/

/**
 * The reasons of a decision, strictly: `{ reasons: [{ code, label }] }`, 1–20, codes lower-case ASCII and unique (ACB's own
 * outcomes, such as `GATE_UNAVAILABLE`, are upper case and never one of them), labels one NFC line of at most 40. Null otherwise.
 */
export function parseJobDecision(v: unknown): JobDecision | null {
  if (!isObj(v) || Object.keys(v).length !== 1 || !Array.isArray(v.reasons)) return null
  if (v.reasons.length === 0 || v.reasons.length > JOB_DECISION_REASONS_MAX) return null
  const reasons: JobDecisionReason[] = []
  for (const r of v.reasons as unknown[]) {
    if (!isObj(r) || Object.keys(r).length !== 2 || typeof r.code !== 'string' || typeof r.label !== 'string') return null
    if (!DECISION_CODE_RE.test(r.code)) return null
    const label = r.label.normalize('NFC').trim()
    // eslint-disable-next-line no-control-regex
    if (label.length === 0 || label.length > JOB_DECISION_LABEL_MAX || label !== r.label || /[\u0000-\u001f\u007f\u2028\u2029]/.test(label)) return null
    reasons.push({ code: r.code, label })
  }
  if (new Set(reasons.map(r => r.code)).size !== reasons.length) return null
  return { reasons }
}

/** A Skill's `decision.json` text as a decision, or null (larger than 16 KB, not JSON, not one). */
export function parseJobDecisionFile(text: string): JobDecision | null {
  if (text.length > 16 * 1024) return null
  try { return parseJobDecision(JSON.parse(text)) } catch { return null }
}

/**
 * A set watch's judgement (4b-4 PR3, owner memo 第6版 §5 / §5-0 / 付録 B): 進める (`proceed`), 見送る (`decline`), 人に聞く
 * (`ask`) — or `gate_failed`, the app's gate could not judge (ACB's own outcome, never one of the Skill's reasons).
 */
export const JOB_SET_DECISIONS = ['proceed', 'decline', 'ask'] as const
export type JobSetDecision = typeof JOB_SET_DECISIONS[number]
/** The reason the server stores for `gate_failed` (upper case: never a Skill's code, `DECISION_CODE_RE`). */
export const JOB_GATE_UNAVAILABLE = 'GATE_UNAVAILABLE'
/**
 * What a judgement to go ahead (or ask) may say is not confirmed yet (§5): fixed words only — a free code could carry a
 * customer's name to the server (I6). 人数・予算・企業規模・助成金・月額.
 */
export const JOB_SET_UNCONFIRMED = ['headcount', 'budget', 'company_size', 'subsidy', 'monthly_fee'] as const
/**
 * The judgement as the server keeps it: fixed kinds only (I6) — no free text, no quote (`evidence` stays on the PC: the app
 * checks it, §5 O1), the confidence on a coarse scale (hundredths: a float's bits carry no words).
 */
export type JobSetReport =
  | { decision: JobSetDecision; reason: string; confidence: number; unconfirmed: string[]; updates: number }
  | { decision: 'gate_failed'; reason: typeof JOB_GATE_UNAVAILABLE; confidence: null; unconfirmed: []; updates: 0 }
/**
 * How many update proposals (更新案) a set watch's run left for its responsible person, at most (4b-4 PR3b, owner memo
 * 「4b-4 挟む部分」 §G-1): a count only — never what they are about (those stay in the person's own files on the PC).
 */
export const JOB_SET_UPDATES_MAX = 20

/**
 * The finish's `jobResult` of a set watch's run, strictly (`POST /ai-runs/:runId/finish`): `{ decision, reason, confidence,
 * unconfirmed? }` with `reason` one of the pinned definition's codes (an unknown one is refused, never stored as given),
 * `confidence` a number 0–1, `unconfirmed` 0–5 distinct words of `JOB_SET_UNCONFIRMED` and only with `proceed` / `ask`,
 * `updates` an integer 0–`JOB_SET_UPDATES_MAX` (absent = 0: an app before PR3b); or exactly `{ decision: 'gate_failed' }` (no
 * count: a gate that could not judge made nothing). Any other key — `evidence`, a title, a summary — is refused. Null when
 * not one.
 */
export function parseJobSetReport(v: unknown, decision: JobDecision | undefined): JobSetReport | null {
  if (!isObj(v)) return null
  if (v.decision === 'gate_failed') {
    return Object.keys(v).length === 1 ? { decision: 'gate_failed', reason: JOB_GATE_UNAVAILABLE, confidence: null, unconfirmed: [], updates: 0 } : null
  }
  if (!Object.keys(v).every(k => k === 'decision' || k === 'reason' || k === 'confidence' || k === 'unconfirmed' || k === 'updates')) return null
  if (!(JOB_SET_DECISIONS as readonly unknown[]).includes(v.decision)) return null
  const d = v.decision as JobSetDecision
  if (typeof v.reason !== 'string' || !decision?.reasons.some(r => r.code === v.reason)) return null
  if (typeof v.confidence !== 'number' || !Number.isFinite(v.confidence) || v.confidence < 0 || v.confidence > 1) return null
  const unconfirmed = v.unconfirmed === undefined ? [] : v.unconfirmed
  if (!Array.isArray(unconfirmed) || unconfirmed.length > JOB_SET_UNCONFIRMED.length) return null
  if (!unconfirmed.every(u => (JOB_SET_UNCONFIRMED as readonly unknown[]).includes(u)) || new Set(unconfirmed).size !== unconfirmed.length) return null
  if (d === 'decline' && unconfirmed.length > 0) return null
  const updates = v.updates === undefined ? 0 : v.updates
  if (typeof updates !== 'number' || !Number.isInteger(updates) || updates < 0 || updates > JOB_SET_UPDATES_MAX) return null
  return { decision: d, reason: v.reason, confidence: Math.round(v.confidence * 100) / 100, unconfirmed: [...unconfirmed] as string[], updates }
}

/**
 * A person's correction of a set watch's judgement (§5-2): ［作ってもらう］ after 見送る (`made_anyway`), ［まだ早かった］ after 進める
 * or 人に聞く (`too_early`), 仕上げた after 人に聞く (`went_ahead`). Kept with the occurrence and the time only (never who).
 */
export const JOB_SET_FEEDBACK_KINDS = ['made_anyway', 'too_early', 'went_ahead'] as const
export type JobSetFeedbackKind = typeof JOB_SET_FEEDBACK_KINDS[number]
/** Whether a correction answers the judgement it is about (a 見送る is never "too early"; nothing corrects a gate that failed). */
export function jobSetFeedbackFits(kind: JobSetFeedbackKind, decision: JobSetReport['decision']): boolean {
  if (kind === 'made_anyway') return decision === 'decline'
  if (kind === 'too_early') return decision === 'proceed' || decision === 'ask'
  return decision === 'ask'
}

/** A refusal's codes only — never the values (a path could name a private folder). */
export type JobDefinitionResult = { ok: true; definition: JobDefinition } | { ok: false; problems: string[] }

const AT_RE = /^(?:[01][0-9]|2[0-3]):[0-5][05]$/
const USER_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
const FINGERPRINT_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const SHELF_VERSION_RE = /^[0-9a-f]{64}$/
/** A shelf item's id (the server's own: a UUID today). */
export const SHELF_ITEM_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
/** An accepted place's `ref` (a connector's own id: a Drive folder id today). */
const PLACE_REF_RE = /^[A-Za-z0-9_-]{1,200}$/
const MAX_PATHS = 20
const MAX_ROUTES = 30
const PATH_MAX = 1024

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max

/**
 * A company path as a grant names it: NFC, `/`-separated, no empty / `.` / `..` segment, no leading or
 * trailing `/`, no control characters, no `.personal` / `.backups` / `.workspace` segment (never shared).
 * The company root is not a path here (a grant names places, never "everything").
 */
export function jobPathProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > PATH_MAX) return 'PATH'
  if (value !== value.normalize('NFC')) return 'PATH'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return 'PATH'
  const segs = value.split('/')
  if (segs.some(s => s === '' || s === '.' || s === '..')) return 'PATH'
  if (segs.some(s => ['.personal', '.backups', '.workspace'].includes(s.toLowerCase()))) return 'PATH'
  return null
}

function keysExactly(o: Obj, required: readonly string[], where: string, problems: string[]): boolean {
  const extra = Object.keys(o).filter(k => !required.includes(k))
  const missing = required.filter(k => !Object.prototype.hasOwnProperty.call(o, k))
  if (extra.length > 0) problems.push(`${where}.UNKNOWN_KEY`)
  for (const k of missing) problems.push(`${where}.${k}.MISSING`)
  return extra.length === 0 && missing.length === 0
}

function uniqueStrings(v: unknown, allowed: (s: string) => boolean, max: number): string[] | null {
  if (!Array.isArray(v) || v.length > max) return null
  if (!v.every(s => typeof s === 'string' && allowed(s))) return null
  if (new Set(v).size !== v.length) return null
  return [...(v as string[])]
}

function parseRecordTrigger(v: Obj, problems: string[]): JobRecordTrigger | null {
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
function parseSetTrigger(v: Obj, problems: string[]): JobSetTrigger | null {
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

function parseTrigger(v: unknown, schema: unknown, problems: string[]): JobTrigger | null {
  if (!isObj(v)) { problems.push('trigger.BAD'); return null }
  // Schema 5 is the set watch, and only that.
  if (schema === JOB_SET_WATCH_SCHEMA) {
    if (v.kind !== 'record_set') { problems.push('trigger.kind.BAD'); return null }
    return parseSetTrigger(v, problems)
  }
  // Schemas 2 and 3 are a record's event, and only that; schema 1 a time of day, and only that.
  if (schema === 2 || schema === 3) {
    if (v.kind !== 'record') { problems.push('trigger.kind.BAD'); return null }
    return parseRecordTrigger(v, problems)
  }
  if (v.every === 'day') {
    if (!keysExactly(v, ['every', 'at', 'businessDaysOnly'], 'trigger', problems)) return null
    if (typeof v.at !== 'string' || !AT_RE.test(v.at)) problems.push('trigger.at.BAD')
    if (typeof v.businessDaysOnly !== 'boolean') problems.push('trigger.businessDaysOnly.BAD')
    return problems.length ? null : { every: 'day', at: v.at as string, businessDaysOnly: v.businessDaysOnly as boolean }
  }
  if (v.every === 'week') {
    if (!keysExactly(v, ['every', 'weekday', 'at', 'businessDaysBefore'], 'trigger', problems)) return null
    if (!(JOB_WEEKDAYS as readonly unknown[]).includes(v.weekday)) problems.push('trigger.weekday.BAD')
    if (typeof v.at !== 'string' || !AT_RE.test(v.at)) problems.push('trigger.at.BAD')
    if (!isInt(v.businessDaysBefore, 0, 5)) problems.push('trigger.businessDaysBefore.BAD')
    return problems.length ? null : { every: 'week', weekday: v.weekday as JobWeekday, at: v.at as string, businessDaysBefore: v.businessDaysBefore as number }
  }
  if (v.every === 'month') {
    if (!keysExactly(v, ['every', 'day', 'at', 'ifHoliday'], 'trigger', problems)) return null
    if (!(v.day === 'last' || isInt(v.day, 1, 28))) problems.push('trigger.day.BAD')
    if (typeof v.at !== 'string' || !AT_RE.test(v.at)) problems.push('trigger.at.BAD')
    if (!['as_is', 'before', 'after'].includes(v.ifHoliday as string)) problems.push('trigger.ifHoliday.BAD')
    return problems.length ? null : { every: 'month', day: v.day as number | 'last', at: v.at as string, ifHoliday: v.ifHoliday as 'as_is' | 'before' | 'after' }
  }
  problems.push('trigger.every.BAD')
  return null
}

function parseCheck(v: unknown, problems: string[]): JobCheck | null {
  if (!isObj(v)) { problems.push('check.BAD'); return null }
  if (v.kind === 'none') return keysExactly(v, ['kind'], 'check', problems) ? { kind: 'none' } : null
  if (v.kind === 'new_files') {
    if (!keysExactly(v, ['kind', 'path'], 'check', problems)) return null
    if (jobPathProblem(v.path)) { problems.push('check.path.BAD'); return null }
    return { kind: 'new_files', path: v.path as string }
  }
  if (v.kind === 'new_meetings') {
    if (!keysExactly(v, ['kind', 'titleWords'], 'check', problems)) return null
    const words = uniqueStrings(v.titleWords, w => {
      const t = w.normalize('NFC').trim()
      // eslint-disable-next-line no-control-regex
      return t === w && t.length > 0 && t.length <= JOB_TITLE_WORD_MAX && !/[\u0000-\u001f\u007f]/.test(t)
    }, JOB_TITLE_WORDS_MAX)
    if (!words) { problems.push('check.titleWords.BAD'); return null }
    return { kind: 'new_meetings', titleWords: words }
  }
  if (v.kind === 'source_record') {
    if (!keysExactly(v, ['kind', 'doneMark'], 'check', problems)) return null
    if (!(JOB_DONE_MARKS as readonly unknown[]).includes(v.doneMark)) { problems.push('check.doneMark.BAD'); return null }
    return { kind: 'source_record', doneMark: v.doneMark as JobDoneMark }
  }
  if (v.kind === JOB_SET_CHECK_KIND) return keysExactly(v, ['kind'], 'check', problems) ? { kind: JOB_SET_CHECK_KIND } : null
  problems.push('check.kind.BAD')
  return null
}

/** A department Skill's place, name and tree id (`JobSkillPin`); its keys are checked by the caller. */
function parseSkillPin(p: Obj, where: string, problems: string[]): JobSkillPin | null {
  const start = problems.length
  // One department folder (the department folder rule), as written in the repository (NFC).
  if (typeof p.place !== 'string' || p.place.length > 100 || p.place !== p.place.normalize('NFC') || !isValidFolderName(p.place)) problems.push(`${where}.place.BAD`)
  if (typeof p.skill !== 'string' || !isValidSkillName(p.skill) || p.skill.length > 64) problems.push(`${where}.skill.BAD`)
  if (typeof p.fingerprint !== 'string' || !FINGERPRINT_RE.test(p.fingerprint)) problems.push(`${where}.fingerprint.BAD`)
  return problems.length > start ? null : { place: p.place as string, skill: p.skill as string, fingerprint: p.fingerprint as string }
}

function parseRun(v: unknown, schema: unknown, problems: string[]): JobRun | null {
  if (!isObj(v)) { problems.push('run.BAD'); return null }
  // Schema 7's operation, and only schema 7's: a record of a business plugin's type in a department.
  if (schema === JOB_CREATE_RECORD_SCHEMA) {
    if (v.kind !== 'operation' || v.operation !== 'create_record') { problems.push('run.CREATE_RECORD_ONLY'); return null }
    if (!keysExactly(v, ['kind', 'operation', 'type', 'folder', 'title', 'dueBusinessDays'], 'run', problems)) return null
    const start = problems.length
    if (typeof v.type !== 'string' || !ONTOLOGY_NAME_RE.test(v.type) || v.type === 'task') problems.push('run.type.BAD')
    // A department folder or one inside it: each step a folder name the company may have.
    if (jobPathProblem(v.folder) !== null || !(v.folder as string).split('/').every(isValidFolderName)) problems.push('run.folder.BAD')
    const title = typeof v.title === 'string' ? v.title.normalize('NFC').trim() : ''
    // eslint-disable-next-line no-control-regex
    if (title.length === 0 || title.length > JOB_TASK_TITLE_MAX || /[\u0000-\u001f\u007f]/.test(title) || title !== v.title) problems.push('run.title.BAD')
    if (!(v.dueBusinessDays === null || isInt(v.dueBusinessDays, 0, 20))) problems.push('run.dueBusinessDays.BAD')
    if (problems.length > start) return null
    return { kind: 'operation', operation: 'create_record', type: v.type as string, folder: v.folder as string, title, dueBusinessDays: v.dueBusinessDays as number | null }
  }
  if (v.kind === 'operation') {
    if (!keysExactly(v, ['kind', 'operation', 'title', 'dueBusinessDays'], 'run', problems)) return null
    const start = problems.length
    if (v.operation !== 'create_task') problems.push('run.operation.BAD')
    const title = typeof v.title === 'string' ? v.title.normalize('NFC').trim() : ''
    // eslint-disable-next-line no-control-regex
    if (title.length === 0 || title.length > JOB_TASK_TITLE_MAX || /[\u0000-\u001f\u007f]/.test(title) || title !== v.title) problems.push('run.title.BAD')
    if (!(v.dueBusinessDays === null || isInt(v.dueBusinessDays, 0, 20))) problems.push('run.dueBusinessDays.BAD')
    return problems.length > start ? null : { kind: 'operation', operation: 'create_task', title, dueBusinessDays: v.dueBusinessDays as number | null }
  }
  if (v.kind === 'procedure') {
    if (!keysExactly(v, ['kind', 'procedure'], 'run', problems)) return null
    const p = v.procedure
    if (!isObj(p)) { problems.push('run.procedure.BAD'); return null }
    if (p.source === 'department_skill') {
      if (!keysExactly(p, ['source', 'place', 'skill', 'fingerprint'], 'run.procedure', problems)) return null
      const pin = parseSkillPin(p, 'run.procedure', problems)
      return pin ? { kind: 'procedure', procedure: { source: 'department_skill', ...pin } } : null
    }
    const shelf = p.source === 'shelf_skill'
    if (!keysExactly(p, shelf ? ['source', 'item', 'skill', 'fingerprint'] : ['source', 'skill', 'fingerprint'], 'run.procedure', problems)) return null
    const start = problems.length
    if (p.source !== 'company_skill' && !shelf) problems.push('run.procedure.source.BAD')
    if (shelf && (typeof p.item !== 'string' || !SHELF_ITEM_ID_RE.test(p.item))) problems.push('run.procedure.item.BAD')
    if (typeof p.skill !== 'string' || !isValidSkillName(p.skill) || p.skill.length > 64) problems.push('run.procedure.skill.BAD')
    // A shelf version is sha256 (64 hex); a tree id is 40 or 64 hex.
    if (typeof p.fingerprint !== 'string' || !(shelf ? SHELF_VERSION_RE : FINGERPRINT_RE).test(p.fingerprint)) problems.push('run.procedure.fingerprint.BAD')
    if (problems.length > start) return null
    const procedure: JobProcedure = shelf
      ? { source: 'shelf_skill', item: p.item as string, skill: p.skill as string, fingerprint: p.fingerprint as string }
      : { source: 'company_skill', skill: p.skill as string, fingerprint: p.fingerprint as string }
    return { kind: 'procedure', procedure }
  }
  problems.push('run.kind.BAD')
  return null
}

function parseMissed(v: unknown, problems: string[]): JobMissed | null {
  if (!isObj(v) || !keysExactly(v, ['policy', 'expiresAfterMinutes'], 'missed', problems)) { if (!isObj(v)) problems.push('missed.BAD'); return null }
  const start = problems.length
  if (v.policy !== 'latest_only' && v.policy !== 'skip') problems.push('missed.policy.BAD')
  // At least one clock tick, at most a week.
  if (!isInt(v.expiresAfterMinutes, 5, 7 * 24 * 60)) problems.push('missed.expiresAfterMinutes.BAD')
  return problems.length > start ? null : { policy: v.policy as JobMissed['policy'], expiresAfterMinutes: v.expiresAfterMinutes as number }
}

/** The kind of place a connector declares for a job's deliverables, or undefined. */
function deliveryKind(connector: unknown, kind: unknown): DeliveryPlaceKind | undefined {
  if (!isBuiltinConnectorId(connector)) return undefined
  const places: readonly DeliveryPlaceKind[] = BUILTIN_CONNECTORS[connector].deliveryPlaces
  return places.find(p => p.kind === kind)
}

/** A definition's place: a declared connector and kind, `ref` null (the responsible person chooses it when accepting). */
function parseDeliverTo(v: unknown, problems: string[]): JobDeliveryPlace | null {
  if (!isObj(v) || !keysExactly(v, ['connector', 'kind', 'ref'], 'grant.deliverTo', problems)) { if (!isObj(v)) problems.push('grant.deliverTo.BAD'); return null }
  const declared = deliveryKind(v.connector, v.kind)
  if (!declared) { problems.push('grant.deliverTo.UNKNOWN_PLACE'); return null }
  // Schema 1: the exact place is the responsible person's choice (chosenBy 'responsible'), never the definition's.
  if (v.ref !== null) { problems.push('grant.deliverTo.ref.CHOSEN_WHEN_ACCEPTING'); return null }
  return { connector: v.connector as string, kind: v.kind as string, ref: null }
}

/**
 * The place the responsible person chose when accepting (`POST /me/jobs/:jobId/accept { place }`): the version's
 * connector and kind, with `ref` filled (the connector's id of it). Null when it is not one.
 */
export function parseJobAcceptedPlace(v: unknown, of: JobDeliveryPlace): JobDeliveryPlace | null {
  if (!isObj(v) || Object.keys(v).length !== 3) return null
  if (v.connector !== of.connector || v.kind !== of.kind || typeof v.ref !== 'string' || !PLACE_REF_RE.test(v.ref)) return null
  return { connector: of.connector, kind: of.kind, ref: v.ref }
}

/** The connector's AI routes a run may use for its grant's deliverable place (none without one). */
export function jobDeliveryRoutes(grant: JobGrant): readonly string[] {
  return grant.deliverTo ? deliveryKind(grant.deliverTo.connector, grant.deliverTo.kind)?.routes ?? [] : []
}

/** The connector's app tools a run may use for its grant's deliverable place (none without one). */
export function jobDeliveryTools(grant: JobGrant): readonly string[] {
  return grant.deliverTo ? deliveryKind(grant.deliverTo.connector, grant.deliverTo.kind)?.tools ?? [] : []
}

/** How the run puts a file into its chosen place (the first message's sentence, the place's id in it), or null. */
export function jobDeliveryHowTo(place: JobDeliveryPlace): string | null {
  const declared = deliveryKind(place.connector, place.kind)
  return declared && typeof place.ref === 'string' ? declared.howToPut.replace('{ref}', place.ref) : null
}

/**
 * After 「もう一度」: how the run may update a file an earlier run of the occurrence put into the place (the first
 * message's sentence after those files), or null for a place this build does not know.
 */
export function jobDeliveryUpdateHowTo(place: { connector: string; kind: string }): string | null {
  return deliveryKind(place.connector, place.kind)?.howToUpdateMadeBefore ?? null
}

/** Whether a value is a file id of this kind of place (the connector's own rule); false for a place this build does not know. */
export function jobDeliveryFileId(place: { connector: string; kind: string }, v: unknown): v is string {
  return typeof v === 'string' && deliveryKind(place.connector, place.kind)?.isFileId(v) === true
}

/** The words of a deliverable place's kind (「Google Drive のフォルダ」), or null for one this build does not know. */
export function jobDeliveryLabel(place: { connector: string; kind: string }): string | null {
  return deliveryKind(place.connector, place.kind)?.label ?? null
}

/** `grant.reads.skills`: 1–`JOB_READ_SKILLS_MAX` department Skills, each once (place and name). */
function parseReadSkills(v: unknown, problems: string[]): JobSkillPin[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > JOB_READ_SKILLS_MAX) { problems.push('grant.reads.skills.BAD'); return null }
  const pins: JobSkillPin[] = []
  for (const p of v as unknown[]) {
    if (!isObj(p)) { problems.push('grant.reads.skills.BAD'); return null }
    if (!keysExactly(p, ['place', 'skill', 'fingerprint'], 'grant.reads.skills', problems)) return null
    const pin = parseSkillPin(p, 'grant.reads.skills', problems)
    if (!pin) return null
    pins.push(pin)
  }
  if (new Set(pins.map(departmentSkillPath)).size !== pins.length) { problems.push('grant.reads.skills.BAD'); return null }
  return pins
}

function parseGrant(v: unknown, schema: unknown, problems: string[]): JobGrant | null {
  // `deliverTo` is optional (absent = none): a definition without it is exactly what it was before.
  const grantKeys = ['tools', 'creates', 'routes', 'reads', 'writes', 'outbound', 'limits', ...(isObj(v) && Object.prototype.hasOwnProperty.call(v, 'deliverTo') ? ['deliverTo'] : [])]
  if (!isObj(v) || !keysExactly(v, grantKeys, 'grant', problems)) {
    if (!isObj(v)) problems.push('grant.BAD')
    return null
  }
  const start = problems.length
  const tools = uniqueStrings(v.tools, s => JOB_GRANT_TOOLS.includes(s), JOB_GRANT_TOOLS.length)
  if (!tools) problems.push('grant.tools.BAD')
  // Schema 7 creates one business plugin's type (checked against its run below); every other schema a やること only.
  const creates = schema === JOB_CREATE_RECORD_SCHEMA
    ? uniqueStrings(v.creates, s => ONTOLOGY_NAME_RE.test(s) && s !== 'task', 1)
    : uniqueStrings(v.creates, s => JOB_CREATABLE_TYPES.includes(s), JOB_CREATABLE_TYPES.length)
  if (!creates) problems.push('grant.creates.BAD')
  const routes = uniqueStrings(v.routes, s => (AI_ROUTES as readonly string[]).includes(s), MAX_ROUTES)
  if (!routes) problems.push('grant.routes.BAD')
  let reads: JobGrant['reads'] | null = null
  // `skills` is optional (absent = none, schema 5 only: checked by the definition): without it a grant is what it was.
  const withSkills = isObj(v.reads) && Object.prototype.hasOwnProperty.call(v.reads, 'skills')
  if (isObj(v.reads) && keysExactly(v.reads, ['paths', 'calls', ...(withSkills ? ['skills'] : [])], 'grant.reads', problems)) {
    const paths = uniqueStrings(v.reads.paths, s => jobPathProblem(s) === null, MAX_PATHS)
    if (!paths) problems.push('grant.reads.paths.BAD')
    // Connector reads: refused to a run today (plugins' `callStepRefusal`), so none may be granted (memo D5 / §4-1).
    if (!Array.isArray(v.reads.calls) || v.reads.calls.length !== 0) problems.push('grant.reads.calls.BAD')
    const skills = withSkills ? parseReadSkills(v.reads.skills, problems) : undefined
    if (paths && Array.isArray(v.reads.calls) && v.reads.calls.length === 0 && skills !== null) reads = { paths, calls: [], ...(skills ? { skills } : {}) }
  } else if (!isObj(v.reads)) problems.push('grant.reads.BAD')
  let writes: JobGrant['writes'] | null = null
  const w = v.writes
  if (isObj(w) && w.area === 'none') {
    if (keysExactly(w, ['area'], 'grant.writes', problems)) writes = { area: 'none' }
  } else if (isObj(w) && w.area === 'deliverable') {
    if (keysExactly(w, ['area', 'place', 'folder'], 'grant.writes', problems)) {
      if (jobPathProblem(w.place)) problems.push('grant.writes.place.BAD')
      // The folder: one name by the department folder rule (Japanese too, owner decision 2026-11-23), NFC, at most
      // `DELIVERABLE_FOLDER_MAX` — the same rule a step's deliverable folder and the app's write guard (`insideDeliverableAt`) use.
      const folderOk = deliverableFolderProblem(w.folder) === null
      if (!folderOk) problems.push('grant.writes.folder.BAD')
      if (!jobPathProblem(w.place) && folderOk) writes = { area: 'deliverable', place: w.place as string, folder: w.folder as string }
    }
  } else problems.push('grant.writes.BAD')
  if (v.outbound !== 'none' && v.outbound !== 'draft_only') problems.push('grant.outbound.BAD')
  let limits: JobGrant['limits'] | null = null
  if (isObj(v.limits) && keysExactly(v.limits, ['minutes', 'runsPerDay'], 'grant.limits', problems)) {
    if (!isInt(v.limits.minutes, 1, 120)) problems.push('grant.limits.minutes.BAD')
    if (!isInt(v.limits.runsPerDay, 1, 24)) problems.push('grant.limits.runsPerDay.BAD')
    if (isInt(v.limits.minutes, 1, 120) && isInt(v.limits.runsPerDay, 1, 24)) limits = { minutes: v.limits.minutes, runsPerDay: v.limits.runsPerDay }
  } else if (!isObj(v.limits)) problems.push('grant.limits.BAD')
  const deliverTo = grantKeys.includes('deliverTo') ? parseDeliverTo(v.deliverTo, problems) : undefined
  if (problems.length > start || !tools || !creates || !routes || !reads || !writes || !limits || deliverTo === null) return null
  const grant: JobGrant = { tools, creates, routes, reads, writes, outbound: v.outbound as JobGrant['outbound'], limits, ...(deliverTo ? { deliverTo } : {}) }
  // Consistency: each power is named once, in the place that grants it.
  if (grant.reads.paths.length > 0 && !tools.includes('files_read')) problems.push('grant.reads.NEEDS_FILES_READ')
  if (tools.includes('files_read') && grant.reads.paths.length === 0) problems.push('grant.tools.FILES_READ_WITHOUT_PATHS')
  if ((grant.writes.area === 'deliverable') !== tools.includes('files_write')) problems.push('grant.writes.FILES_WRITE_MISMATCH')
  if ((grant.outbound === 'draft_only') !== tools.includes('outbound_draft')) problems.push('grant.outbound.OUTBOUND_DRAFT_MISMATCH')
  if (routes.length > 0 && !tools.includes('records') && !tools.includes('outbound_draft')) problems.push('grant.routes.NEEDS_RECORDS')
  // What goes outside is made in the deliverable folder first (the app puts a file from there).
  if (grant.deliverTo && grant.writes.area !== 'deliverable') problems.push('grant.deliverTo.NEEDS_DELIVERABLE')
  return problems.length > start ? null : grant
}

/**
 * The one parser of a job's definition: strict (an unknown key or value anywhere is a problem), every
 * problem a short code (`trigger.at.BAD`) — never the value sent. A valid definition is returned as a
 * fresh object built from known keys only.
 */
export function parseJobDefinition(input: unknown): JobDefinitionResult {
  const problems: string[] = []
  if (!isObj(input)) return { ok: false, problems: ['BAD'] }
  // Schema 4 (a member's proposal) carries its mark, and only schema 4 may.
  const proposal = input.schema === JOB_PROPOSAL_SCHEMA
  // Schema 5 (the set watch) carries its Skill's reasons, and only schema 5 may.
  const setWatch = input.schema === JOB_SET_WATCH_SCHEMA
  // Schema 6 (a cloud run) carries whose subscription it uses, and only schema 6 may.
  const cloud = input.schema === JOB_CLOUD_SCHEMA
  const keys = ['schema', 'name', 'actingUser', 'trigger', 'check', 'run', 'placement', 'missed', 'grant', ...(proposal ? ['origin'] : []), ...(setWatch ? ['decision'] : []), ...(cloud ? ['subscription'] : [])]
  keysExactly(input, keys, 'definition', problems)
  if (cloud && Object.prototype.hasOwnProperty.call(input, 'subscription') && !(JOB_CLOUD_SUBSCRIPTIONS as readonly unknown[]).includes(input.subscription)) problems.push('subscription.BAD')
  if (proposal && Object.prototype.hasOwnProperty.call(input, 'origin') && input.origin !== JOB_PROPOSAL_ORIGIN) problems.push('origin.BAD')
  const decision = setWatch && Object.prototype.hasOwnProperty.call(input, 'decision') ? parseJobDecision(input.decision) : null
  if (setWatch && Object.prototype.hasOwnProperty.call(input, 'decision') && !decision) problems.push('decision.BAD')
  if (!(JOB_SCHEMAS as readonly unknown[]).includes(input.schema)) problems.push('schema.UNKNOWN')
  const name = typeof input.name === 'string' ? input.name.normalize('NFC').trim() : ''
  // eslint-disable-next-line no-control-regex
  if (name.length === 0 || name.length > JOB_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name) || name !== input.name) problems.push('name.BAD')
  if (typeof input.actingUser !== 'string' || !USER_ID_RE.test(input.actingUser)) problems.push('actingUser.BAD')
  const trigger = parseTrigger(input.trigger, input.schema, problems)
  const check = parseCheck(input.check, problems)
  const run = parseRun(input.run, input.schema, problems)
  if (!(JOB_PLACEMENTS as readonly unknown[]).includes(input.placement)) problems.push('placement.BAD')
  const missed = parseMissed(input.missed, problems)
  const grant = parseGrant(input.grant, input.schema, problems)
  if (problems.length > 0 || !trigger || !check || !run || !missed || !grant) return { ok: false, problems: problems.length ? problems : ['BAD'] }
  const placement = input.placement as JobPlacement
  // What runs where: a server operation on the server, a procedure on the PC — or, in schema 6 only, in the cloud.
  if (run.kind === 'operation' && placement !== 'e') problems.push('placement.OPERATION_RUNS_ON_SERVER')
  // Schema 6: in the cloud (`cloud`), or the PC first and the cloud continuing (`auto`) — both kept to `cloudProblems`'s powers.
  if (run.kind === 'procedure' && !(cloud ? placement === 'cloud' || placement === 'auto' : placement === 'a')) problems.push(cloud ? 'placement.CLOUD_SCHEMA_RUNS_IN_CLOUD' : 'placement.PROCEDURE_RUNS_ON_PC')
  if (cloud) cloudProblems(trigger, check, run, grant, missed, problems)
  // D6: the clock alone never runs the AI — a procedure needs a check without the AI first.
  if (run.kind === 'procedure' && check.kind === 'none') problems.push('check.REQUIRED_FOR_PROCEDURE')
  // The server's operation runs no AI: it needs no AI powers, reads nothing on a PC (and so puts nothing outside:
  // a place outside needs the deliverable folder, which needs `files_write`).
  if (run.kind === 'operation' && (grant.tools.length > 0 || grant.routes.length > 0 || grant.reads.paths.length > 0 || check.kind !== 'none')) {
    problems.push('grant.OPERATION_TAKES_NO_AI_POWERS')
  }
  if (run.kind === 'operation' && run.operation === 'create_task' && !grant.creates.includes('task')) problems.push('grant.creates.OPERATION_NEEDS_TASK')
  // Schema 7: exactly its record's type, made by the server at a time of day.
  if (run.kind === 'operation' && run.operation === 'create_record' && (grant.creates.length !== 1 || grant.creates[0] !== run.type)) problems.push('grant.creates.CREATE_RECORD_ITS_TYPE')
  if (input.schema === JOB_CREATE_RECORD_SCHEMA && !isTimeTrigger(trigger)) problems.push('trigger.CREATE_RECORD_TIME_ONLY')
  if (input.schema === JOB_CREATE_RECORD_SCHEMA && grant.deliverTo) problems.push('grant.deliverTo.CREATE_RECORD_NONE')
  // The AI creates through its record tools.
  if (run.kind === 'procedure' && grant.creates.length > 0 && !grant.tools.includes('records')) problems.push('grant.creates.NEEDS_RECORDS')
  if (check.kind === 'new_files' && !grant.reads.paths.includes(check.path)) problems.push('check.path.NOT_IN_READS')
  // Reading the meetings' minutes is a power the responsible person accepts (the grant), not the check alone.
  if (check.kind === 'new_meetings' && !grant.routes.includes(JOB_MINUTES_ROUTE)) problems.push('check.NEEDS_MINUTES_ROUTE')
  // Stage 4a: a schema-2 event runs only the server's operation (no AI); the PC's AI for events is schema 3 (stage 4b-1).
  if (input.schema === 2 && run.kind !== 'operation') problems.push('trigger.EVENT_SERVER_ONLY')
  // Schema 3 (owner memo 「段4b 設計メモ」 D2): an event, run by the responsible person's PC AI, checked by the server on its
  // source record first (`source_record`, with its done mark) — and that check is schema 3's only.
  if (input.schema === 3 && run.kind !== 'procedure') problems.push('run.EVENT_PC_ONLY')
  if (input.schema === 3 && check.kind !== 'source_record') problems.push('check.EVENT_NEEDS_SOURCE_RECORD')
  if (check.kind === 'source_record' && input.schema !== 3) problems.push('check.SOURCE_RECORD_EVENTS_ONLY')
  // An event run must finish with its one やること (it may never finish 'nothing'): without `task` it could only run out its time.
  if (input.schema === 3 && !grant.creates.includes('task')) problems.push('grant.creates.EVENT_NEEDS_TASK')
  // Schema 4 (a member's proposal, owner decision Q1): a time of day (parseTrigger), an existing Skill run by the responsible
  // person's PC AI — never the server's operation.
  if (proposal && run.kind !== 'procedure') problems.push('run.PROPOSAL_PC_ONLY')
  // Schema 5, the set watch (4b-4, owner memo 第6版 §2 / §4 / 案A): a department Skill on the responsible person's PC, checked by
  // the server on the matched record, with the one やること; its AI reads the files and Skills granted and that meeting's
  // minutes only — no mail draft, no place outside, no other route. Each piece is schema 5's alone.
  const procedure = run.kind === 'procedure' ? run.procedure : null
  if (setWatch && procedure?.source !== 'department_skill') problems.push('run.SET_WATCH_DEPARTMENT_SKILL')
  if (!setWatch && procedure?.source === 'department_skill') problems.push('run.procedure.DEPARTMENT_SKILL_SET_WATCH_ONLY')
  if (!setWatch && grant.reads.skills !== undefined) problems.push('grant.reads.skills.SET_WATCH_ONLY')
  if (setWatch && check.kind !== JOB_SET_CHECK_KIND) problems.push('check.SET_WATCH_NEEDS_MATCHED_RECORD')
  if (!setWatch && check.kind === JOB_SET_CHECK_KIND) problems.push('check.MATCHED_RECORD_SET_WATCH_ONLY')
  if (setWatch && !grant.creates.includes('task')) problems.push('grant.creates.SET_WATCH_NEEDS_TASK')
  if (setWatch && grant.deliverTo) problems.push('grant.deliverTo.SET_WATCH_NONE')
  if (setWatch && grant.outbound !== 'none') problems.push('grant.outbound.SET_WATCH_NONE')
  if (setWatch && (grant.routes.length !== 1 || grant.routes[0] !== JOB_MINUTES_ROUTE)) problems.push('grant.routes.SET_WATCH_MINUTES_ONLY')
  if (problems.length > 0) return { ok: false, problems }
  return {
    ok: true,
    definition: {
      schema: input.schema as JobSchema, name, actingUser: input.actingUser as string, trigger, check, run, placement, missed, grant,
      ...(proposal ? { origin: JOB_PROPOSAL_ORIGIN } : {}), ...(setWatch && decision ? { decision } : {}),
      ...(cloud ? { subscription: input.subscription as JobCloudSubscription } : {}),
    },
  }
}

/**
 * What a cloud run may be (schema 6, クラウド実行 Level 1): the first and only kind is the 「新しい会議」 check at a time of
 * day, a Skill of the Skill shelf pinned at its version, the found meetings' minutes as its only read, and the one やること
 * only the responsible person sees as its only result. Refused: anything that needs the member's PC (`new_files`, files read
 * or written there), anything that goes outside (a mail draft, a place outside), any other route or tool (a browser, a
 * plugin's code or call), a company Skill of the shared folder (read from a PC's checkout).
 */
function cloudProblems(trigger: JobTrigger, check: JobCheck, run: JobRun, grant: JobGrant, missed: JobMissed, problems: string[]): void {
  if (!isTimeTrigger(trigger)) problems.push('trigger.CLOUD_TIME_ONLY')
  // It runs at night only (`CLOUD_NIGHT`): an occurrence that expires within a day might never see one.
  if (missed.expiresAfterMinutes < JOB_CLOUD_EXPIRES_MIN_MINUTES) problems.push('missed.CLOUD_EXPIRES_BEFORE_A_NIGHT')
  if (check.kind !== 'new_meetings') problems.push('check.CLOUD_NEW_MEETINGS_ONLY')
  if (run.kind !== 'procedure' || run.procedure.source !== 'shelf_skill') problems.push('run.CLOUD_SHELF_SKILL_ONLY')
  if (grant.tools.length !== 1 || grant.tools[0] !== 'records') problems.push('grant.tools.CLOUD_RECORDS_ONLY')
  if (grant.routes.length !== 1 || grant.routes[0] !== JOB_MINUTES_ROUTE) problems.push('grant.routes.CLOUD_MINUTES_ONLY')
  if (grant.creates.length !== 1 || grant.creates[0] !== 'task') problems.push('grant.creates.CLOUD_TASK_ONLY')
  if (grant.reads.paths.length > 0 || grant.reads.skills !== undefined) problems.push('grant.reads.CLOUD_NONE')
  if (grant.writes.area !== 'none') problems.push('grant.writes.CLOUD_NONE')
  if (grant.outbound !== 'none') problems.push('grant.outbound.CLOUD_NONE')
  if (grant.deliverTo) problems.push('grant.deliverTo.CLOUD_NONE')
  // The runner stops a minute early and starts nothing with less than a minute left: fewer than three could never run.
  if (grant.limits.minutes < 3) problems.push('grant.limits.CLOUD_TOO_SHORT')
}

/** A job allowed to run in the cloud (schema 6, placement `cloud`). */
export function isCloudJob(definition: Pick<JobDefinition, 'schema' | 'placement'>): boolean {
  return definition.schema === JOB_CLOUD_SCHEMA && definition.placement === 'cloud'
}

/**
 * A job whose run the cloud may continue (schema 6, placement `auto`, 「自動」, Level 2–3): started by the PC, continued by
 * the responsible person's own cloud runner on the same run. Its powers are `cloudProblems`'s (nothing on a PC, nothing
 * outside): whether a run may continue in the cloud is decided by the definition, never by the AI.
 */
export function isAutoJob(definition: Pick<JobDefinition, 'schema' | 'placement'>): boolean {
  return definition.schema === JOB_CLOUD_SCHEMA && definition.placement === 'auto'
}

/** The canonical text of a whole definition (its version's fingerprint is sha256 of it). */
export function jobDefinitionCanonical(definition: JobDefinition): string {
  return canonicalJson(definition)
}

/**
 * The part of a definition the responsible person consents to (owner decision D4): who it runs as,
 * what runs and where, and the grant. A new version that keeps this part (a name, a time, the missed
 * policy, the check changed) needs no new acceptance; any change to it does.
 */
export function jobConsentCanonical(definition: JobDefinition): string {
  // A set watch (schema 5, owner memo 「4b-4」 §2-6): which records it takes (the whole combination: the words, the counted causes
  // and their rule, the unit, the guards), the check, and the Skill's reasons are consented to with who, what, where and the
  // grant. Never what judges behind the app's one gate (Claude now, a local model later: §5-0) — the definition has no such key.
  if (definition.schema === JOB_SET_WATCH_SCHEMA) {
    return canonicalJson({
      actingUser: definition.actingUser, run: definition.run, placement: definition.placement, grant: definition.grant,
      trigger: definition.trigger, check: definition.check, decision: definition.decision ?? null,
    })
  }
  // A cloud run (schema 6): where it runs, whose subscription, and which meetings it reads (the check's words) are consented
  // to with who, what and the grant — a change to any of them is a new 受け取る (and running it on the PC again is too).
  if (definition.schema === JOB_CLOUD_SCHEMA) {
    return canonicalJson({
      actingUser: definition.actingUser, run: definition.run, placement: definition.placement, grant: definition.grant,
      check: definition.check, subscription: definition.subscription ?? null,
    })
  }
  // Schema 1: byte for byte what it always was (a time job's name or time change needs no new acceptance).
  if (!isRecordTrigger(definition.trigger)) {
    return canonicalJson({ actingUser: definition.actingUser, run: definition.run, placement: definition.placement, grant: definition.grant })
  }
  // An event job run by the PC (schema 3, owner memo 「段4b 設計メモ」 §5-1): the check — its done mark decides when the AI is
  // called — is part of the consent too. Schema 2's stays byte for byte what it was.
  if (definition.schema === 3) {
    return canonicalJson({ actingUser: definition.actingUser, run: definition.run, placement: definition.placement, grant: definition.grant, trigger: definition.trigger, check: definition.check })
  }
  // An event job (stage 4a, owner memo §10-5): what it watches is part of what the responsible person accepts — a
  // job never turns to watching something else without a new 受け取る.
  return canonicalJson({ actingUser: definition.actingUser, run: definition.run, placement: definition.placement, grant: definition.grant, trigger: definition.trigger })
}

/**
 * Reading a stored version (jobs.md "Shapes this build does not know", stage 4-0): its definition when its
 * `schema` is one `known` lists (by default this build's `JOB_SCHEMAS`) and the stored text says the same schema;
 * null otherwise — a newer shape (a later build wrote it, then the server was rolled back), or a text that is not
 * a definition. A null definition is never run, retried, claimed, approved or accepted, and never crashes a reader.
 * A known schema is returned exactly as stored (schema 1 byte for byte as before).
 */
export function storedJobDefinition(v: { schema: number; definition: string }, known: readonly number[] = JOB_SCHEMAS): JobDefinition | null {
  if (!known.includes(v.schema)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(v.definition)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as { schema?: unknown }).schema !== v.schema) return null
  return parsed as JobDefinition
}

/**
 * The header a client sends on job requests to say which definition schemas it can show and edit
 * (`X-ACB-Job-Schemas: 1,2`). Without it — every admin console and app before stage 4-0, and a tab left
 * open from then — the client reads schema 1 only: the server answers a newer version without its definition
 * (`needsUpdate`) and refuses to approve, accept or edit it from that client.
 */
export const JOB_SCHEMAS_HEADER = 'X-ACB-Job-Schemas'

/** The schemas a client announced (`JOB_SCHEMAS_HEADER`); schema 1 always (every client reads it), anything unreadable ignored. */
export function parseJobSchemasHeader(value: string | null | undefined): number[] {
  const announced = (value ?? '').split(',').map(s => s.trim()).filter(s => /^[1-9][0-9]{0,2}$/.test(s)).map(Number)
  return [...new Set([1, ...announced])].sort((a, b) => a - b)
}

/**
 * Approving and accepting are two presses (owner decision 2026-11-18, memo 「AI が自動化を提案する」 ⑦): an
 * owner/admin approving a job they are themselves responsible for has not consented to it running with their
 * rights. A client whose 「受け取る」 is its own press says so on the acceptance (`X-ACB-Job-Accept: separate`). An
 * admin console from before it made the acceptance part of the approval's press, so the server refuses an
 * acceptance by that version's own approver without it (`JOB_ACCEPT_SEPARATELY`) — unless it comes from the desktop
 * app, whose 「受け取る」 always was a press of its own. An older server ignores the header.
 */
export const JOB_ACCEPT_HEADER = 'X-ACB-Job-Accept'
export const JOB_ACCEPT_SEPARATE = 'separate'
/** What an approver who pressed only 承認する is told when an old screen tried to accept with the same press. */
export const JOB_ACCEPT_SEPARATELY = '承認はできました。この仕事をあなたの権限で動かすには、内容を確かめてから「受け取る」を別に押してください（この画面は古いため、画面を新しくしてください）'

/** What a screen says where a job's definition is of a shape it cannot show (the admin console, stage 4-0). */
export const JOB_NEEDS_NEWER_SCREEN = 'この画面では編集できません。画面を新しくしてください'
/** The same refusal to the desktop app (stage 4a): there the app must be updated, not a screen reloaded. */
export const JOB_NEEDS_NEWER_APP = 'このアプリでは扱えない定期の仕事です。アプリを新しくしてください'

/** A definition as an answer carried it, when this build knows its shape (the admin console); else null. */
export function knownJobDefinition(d: unknown): JobDefinition | null {
  if (!d || typeof d !== 'object') return null
  if (!(JOB_SCHEMAS as readonly unknown[]).includes((d as { schema?: unknown }).schema)) return null
  return isKnownJobTrigger((d as { trigger?: unknown }).trigger) ? d as JobDefinition : null
}

/** A trigger of a shape this build knows: a time of day (every day / week / month) or, since 4a, a record's event. */
export function isKnownJobTrigger(t: unknown): t is JobTrigger {
  if (!t || typeof t !== 'object') return false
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
 * The kind of an occurrence (stage 4-0): `time` — made by the clock for a slot (every occurrence today); `event` —
 * made for a ledger event by event-triggered jobs (stage 4a; its `due_slot` is `ev:<delivery number>`, owner memo
 * §10-2). A PC claims an occurrence only of a kind its app names (`kinds` on the claim, `?kinds=` on the turn list); an
 * app that names none runs `time` only — every app today, which therefore sends nothing new (a server before 4-0
 * refuses an unknown key in the claim's body). The app that runs events (4a) names `time,event`. On this build no
 * event occurrence exists (`isEventOccurrenceSlot` below), so naming `event` adds nothing here.
 */
export type JobOccurrenceKind = 'time' | 'event'
export function jobOccurrenceKind(dueSlot: string): JobOccurrenceKind {
  return isEventOccurrenceSlot(dueSlot) ? 'event' : 'time'
}

/** The `due_slot` prefix of an event occurrence (stage 4a, `ev:<delivery number>`). */
export const EVENT_OCCURRENCE_SLOT_PREFIX = 'ev:'
/**
 * An event occurrence's slot (stage 4a). **This build treats such an occurrence as nonexistent everywhere** (stage
 * 4-0.1, jobs.md "Event occurrences do not exist on this build"): 4a shows one only to people who read its source
 * record, a check this build cannot make — so after a rollback from 4a it must not list, count, tell, retry, run,
 * claim or expire one. The job repository (adapters/sqlite/jobs.ts) applies this rule to every read and write.
 */
export function isEventOccurrenceSlot(dueSlot: string): boolean {
  return dueSlot.startsWith(EVENT_OCCURRENCE_SLOT_PREFIX)
}
/**
 * Why an event job's chain of watched records stopped (owner decision ①, 2026-11-18): the scan's own — `DAY_LIMIT` (the
 * day's limit), `PAUSED_EVENT` (it came while the job or the company was stopped, or while an older build ran),
 * `VERSION_EVENT` (it came while a new content waited for its 受け取る) — or the code its occurrence ended with
 * (`JOB_OUTCOME_CODES`). Record-side causes (`JOB_CHAIN_RECORD_CODES`) are said in full only to someone who reads the
 * record now.
 */
export const JOB_CHAIN_RECORD_CODES: readonly string[] = ['EVENT_NOT_ASSIGNEE', 'EVENT_RECORD_GONE', 'EVENT_AI_TURN', 'EVENT_NOT_WATCHED']

/** An event occurrence's slot (stage 4a): `ev:<delivery number>`, one per job and event; never shown in an answer. */
export function eventDueSlot(deliverySeq: number): string {
  if (!Number.isSafeInteger(deliverySeq) || deliverySeq < 1) throw new Error('eventDueSlot: needs a delivery number')
  return `ev:${deliverySeq}`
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
/** The kinds a claim or a turn list asked for: `time` when none are named (an app before stage 4-0); null = not a list of kinds. */
export function parseJobOccurrenceKinds(value: unknown): JobOccurrenceKind[] | null {
  if (value === undefined || value === null || value === '') return ['time']
  const list = typeof value === 'string' ? value.split(',').map(s => s.trim()).filter(Boolean) : value
  if (!Array.isArray(list) || list.length > 10 || !list.every(k => typeof k === 'string' && /^[a-z_]{1,20}$/.test(k))) return null
  // Kinds this build does not know are left out; naming none it knows is a mistake, never "nothing to claim".
  const known = [...new Set(list.filter((k): k is JobOccurrenceKind => k === 'time' || k === 'event'))]
  return known.length > 0 ? known : null
}

/** Every company path a definition names (what the responsible person must be able to read). */
export function jobDefinitionPaths(definition: JobDefinition): string[] {
  const paths = [...definition.grant.reads.paths]
  if (definition.check.kind === 'new_files') paths.push(definition.check.path)
  if (definition.grant.writes.area === 'deliverable') paths.push(definition.grant.writes.place)
  // Schema 7: the department its record is made in — the responsible person must read it.
  if (definition.run.kind === 'operation' && definition.run.operation === 'create_record') paths.push(definition.run.folder)
  // A set watch's department Skills (schema 5): the one it runs and the ones it reads — the responsible person must read each.
  if (definition.run.kind === 'procedure' && definition.run.procedure.source === 'department_skill') paths.push(departmentSkillPath(definition.run.procedure))
  for (const pin of definition.grant.reads.skills ?? []) paths.push(departmentSkillPath(pin))
  return [...new Set(paths)]
}

/**
 * The department Skills a set watch pins (schema 5): the procedure and the ones it reads, by place and name. Empty for any other
 * job. A business plugin's step that runs one of these names (as its company Skill) is the same work run another way (4b-4 §3).
 */
export function jobPinnedDepartmentSkills(definition: JobDefinition): JobSkillPin[] {
  const run = definition.run.kind === 'procedure' && definition.run.procedure.source === 'department_skill' ? [definition.run.procedure] : []
  return [...run, ...(definition.grant.reads.skills ?? [])].map(p => ({ place: p.place, skill: p.skill, fingerprint: p.fingerprint }))
}

/** Why a job is paused (short codes, never text). */
export const JOB_PAUSE_REASONS = ['ADMIN', 'BY_RESPONSIBLE', 'OWNER_LEFT', 'OWNER_RIGHTS_CHANGED'] as const
export type JobPauseReason = typeof JOB_PAUSE_REASONS[number]
/** Pauses the server made by itself (the responsible person left, their rights shrank): told to owners/admins. */
export const JOB_SYSTEM_PAUSE_REASONS: readonly JobPauseReason[] = ['OWNER_LEFT', 'OWNER_RIGHTS_CHANGED']

/**
 * An occurrence's state (design memo §3-2): `due` (made by the clock, waiting for its run), `running`
 * (a PC's run, PR 5), `done`, `nothing` (the check found nothing, PR 5), `needs_person` (the run could
 * not do its work: a person looks), `skipped` (not run on purpose: the responsible person absent, a
 * newer occurrence, missed under `skip`), `expired` (its time ran out before it ran), `held` (the job
 * or the company was stopped, or the job is not runnable as pinned: never run, also not on resume).
 */
export const JOB_OCCURRENCE_STATES = ['due', 'running', 'done', 'nothing', 'needs_person', 'skipped', 'expired', 'held'] as const
export type JobOccurrenceState = typeof JOB_OCCURRENCE_STATES[number]

/**
 * Why an occurrence ended as it did (`outcome_code`, short codes only, never text):
 * held — `JOB_PAUSED`, `COMPANY_STOPPED`, `NOT_ACCEPTED`, `JOB_VERSION_CHANGED` (another version was
 * approved after the occurrence was made), `OWNER_LEFT` / `OWNER_RIGHTS_CHANGED` (the job was paused for it);
 * skipped — `OWNER_ABSENT` (D5: no delegate runs it), `SUPERSEDED` (a newer occurrence, `latest_only`),
 * `MISSED` (found late under `skip`); expired — `EXPIRED`; needs_person — `RECORDS_OFF`, `TASK_NOT_CREATED`,
 * `RUN_FAILED` (a PC's run ended waiting for a person), `TIME_LIMIT` (a PC's run past its approved minutes),
 * `RESULT_UNKNOWN` (a PC's run waits for a person to say whether an outside operation happened, and its time
 * ran out) — B PR 5a; `PLACE_NOT_USABLE` (the deliverable place the responsible person chose can no longer be used
 * — a Drive folder pick past its 90 days, or gone: they choose it again when accepting).
 */
export const JOB_OUTCOME_CODES = [
  'JOB_PAUSED', 'COMPANY_STOPPED', 'NOT_ACCEPTED', 'JOB_VERSION_CHANGED', 'OWNER_LEFT', 'OWNER_RIGHTS_CHANGED',
  'OWNER_ABSENT', 'SUPERSEDED', 'MISSED', 'EXPIRED', 'RECORDS_OFF', 'TASK_NOT_CREATED', 'RUN_FAILED', 'TIME_LIMIT', 'RESULT_UNKNOWN',
  'PLACE_NOT_USABLE',
  // Stage 4a, an event occurrence skipped right before it acted (not told: owner memo §3-7 / §10-1): its record is not
  // there for the responsible person any more (gone, or no longer theirs to read — the occurrence is then hidden from
  // them too), its assignee is someone else now, its state is now the AI's turn (owner decision ⑧), or the job watches
  // another record now (a new start record accepted since).
  'EVENT_RECORD_GONE', 'EVENT_NOT_ASSIGNEE', 'EVENT_AI_TURN', 'EVENT_NOT_WATCHED',
  // Stage 4b-1, an event occurrence run by the PC (owner memo 「段4b 設計メモ」 §4-4): its record no longer in the trigger's
  // state (`nothing`: no longer needed), its done mark found (`nothing`), or stopped after its run made something outside
  // that is known (`needs_person`: a person looks at what was made).
  'EVENT_NOT_NEEDED', 'EVENT_DONE_MARK', 'MADE_THEN_STOPPED',
  // 4b-4 PR2, a set watch's occurrence (schema 5): its combination is no longer one of `JOB_SET_WATCH_OPENED` (a line taken
  // out: its jobs stop), or the meeting it was made for is no longer the record's (the meeting link changed).
  'SET_WATCH_NOT_OPENED', 'SET_WATCH_MEETING_CHANGED',
  // 「使う記録」 (owner decision 2026-12-17, F20): skipped, not told — the responsible person turned やること off and the
  // company did not mark the job as required (record-switches.ts `automaticWorkAnswer`).
  'RECORD_SWITCH_OFF',
  // Schema 7 (きっかけ ③a): its record was not made — what the responsible person could make there now did not allow it.
  'RECORD_NOT_CREATED',
] as const
export type JobOutcomeCode = typeof JOB_OUTCOME_CODES[number]

/**
 * 「もう一度」 (B PR 5b, jobs.md "「もう一度」"): the states an owner / admin may send back to `due` — an occurrence that
 * ended without doing its work and was told (`needs_person`, `expired`). Never `skipped` (an absence or a newer
 * occurrence decided it on purpose), `held` (a pause or the stop said not to run it), nor one that ran.
 */
export const JOB_RETRY_STATES: readonly JobOccurrenceState[] = ['needs_person', 'expired']
/**
 * Reconciling an unknown outside result of an occurrence's run (stage 4b-0.5, owner memo 「段4b 設計メモ」 §4-1): the
 * states 「もう一度」 takes, and `held` — a pause, the company's stop or a restore ended its run while an outside
 * operation was in flight (a Drive put, a draft), so a person must still be able to say whether it happened.
 * Reconciling never resumes anything: a held occurrence stays held, and its run stays stopped.
 */
export const JOB_RECONCILE_STATES: readonly JobOccurrenceState[] = [...JOB_RETRY_STATES, 'held']

/**
 * Why 「もう一度」 cannot be pressed on an occurrence now (the API's codes; the words are job-words.ts
 * `jobRetryBlockText`): `NOT_RETRYABLE` (its state), `NOT_LATEST` (a later occurrence of the job came already:
 * its check covered this one's window), `JOB_PAUSED` / `JOB_STOPPED` (the job paused, the company's jobs stopped),
 * `AI_STOPPED` (the emergency stop covers its responsible person), `JOB_VERSION_CHANGED`, `JOB_NOT_ACCEPTED`,
 * `JOB_GRANT_EXCEEDS` (the responsible person's rights now), `JOB_SKILL_MISSING`, `JOB_PLACE_NOT_USABLE`,
 * `JOB_RESULT_UNKNOWN` (an outside operation of its run whose result nobody confirmed: 結果が分からないうちは再開しない),
 * `RETRY_LIMIT` (pressed `JOB_RETRY_MAX` times already), `NEXT_SLOT_SOON` (a whole run would not end before the next slot).
 */
export const JOB_RETRY_BLOCKS = [
  'NOT_RETRYABLE', 'NOT_LATEST', 'JOB_PAUSED', 'JOB_STOPPED', 'AI_STOPPED', 'JOB_VERSION_CHANGED', 'JOB_NOT_ACCEPTED',
  'JOB_GRANT_EXCEEDS', 'JOB_SKILL_MISSING', 'JOB_PLACE_NOT_USABLE', 'JOB_RESULT_UNKNOWN', 'RETRY_LIMIT', 'NEXT_SLOT_SOON',
  // Stage 4-0: the version is of a shape this server build does not know (a newer build wrote it).
  'JOB_SCHEMA_UNKNOWN',
  // Stage 4b-1, an event occurrence run by the PC (owner memo 「段4b 設計メモ」 §4-2): its source record no longer asks for it
  // (not in the trigger's state, another assignee, unreadable for the responsible person, 「AI の番」, another watch, the
  // done mark) — or the company's records are off (C7).
  'SOURCE_CHANGED', 'RECORDS_OFF',
] as const

/**
 * How often an occurrence may be sent back by 「もう一度」 (decision for the owner): each press gives a fresh run with
 * its own approved minutes, so the cap bounds what one slot can cost (`runsPerDay` stays not enforced: one occurrence
 * per slot).
 */
export const JOB_RETRY_MAX = 3
/** The shortest window a press may give for the app to claim it (the shortest `expiresAfterMinutes` a version may have). */
export const JOB_RETRY_MIN_CLAIM_MINUTES = 5
/** How many things an earlier run made a turn names (`JobTurnView.madeBefore`; the rest only counted, `madeBeforeTotal`). */
export const JOB_MADE_BEFORE_LISTED = 20
export type JobRetryBlock = typeof JOB_RETRY_BLOCKS[number]

/**
 * The new deadline of an occurrence sent back by 「もう一度」: from the press, as long as the pinned version gives a
 * slot (`missed.expiresAfterMinutes`; the clock's `expires_at` = `due_at` + it) — the window the approved version
 * chose, counted from now instead of from the slot — but early enough that a run claimed at the deadline still ends
 * (its approved `runMinutes`, a hard limit) before the job's next slot (`nextSlotAt`, UTC ISO). null: less than
 * `JOB_RETRY_MIN_CLAIM_MINUTES` would be left (the press is refused, `NEXT_SLOT_SOON`).
 */
export function jobRetryExpiresAt(nowMs: number, expiresAfterMinutes: number, runMinutes: number, nextSlotAt: string | null): string | null {
  const window = nowMs + expiresAfterMinutes * 60_000
  const next = nextSlotAt === null ? NaN : Date.parse(nextSlotAt)
  const end = Number.isNaN(next) ? window : Math.min(window, next - runMinutes * 60_000)
  return end - nowMs < JOB_RETRY_MIN_CLAIM_MINUTES * 60_000 ? null : new Date(end).toISOString()
}

/**
 * How late the clock may first see a slot and still count it on time (two clock runs): later than this
 * it was missed (the server was down) — `latest_only` runs it while not expired, `skip` does not.
 */
export const JOB_ON_TIME_MS = 10 * 60_000

/**
 * Who a server operation's change is by (the ledger's actor): the job itself, like the clock
 * (`CLOCK_ACTOR`) — kind `external`, an `acb:` id, so the cause is `system` (`ledgerCause`), with the
 * run's id beside it.
 */
export const JOB_ACTOR = Object.freeze({ id: 'acb:job', kind: 'external' as const, source: '定期の仕事' })

/** The step name of a job's server run (`ai_runs.step`): the server's own operation (placement `e`). */
export const JOB_SERVER_STEP = 'job-operation'

/** The id of the やること an occurrence's `create_task` makes: one per occurrence by construction. */
export function occurrenceTaskId(occurrenceId: string): string {
  if (!OCCURRENCE_ID_RE.test(occurrenceId)) throw new Error('occurrenceTaskId: not an occurrence id')
  return `task-${occurrenceId.slice(4)}`
}

/** Schema 7's record of an occurrence (きっかけ ③a): its type's, its id from the occurrence's — one occurrence, one record. */
export function occurrenceRecordId(type: string, occurrenceId: string): string {
  if (!OCCURRENCE_ID_RE.test(occurrenceId) || !ONTOLOGY_NAME_RE.test(type)) throw new Error('occurrenceRecordId: not an occurrence id or a type')
  return `${type}-${occurrenceId.slice(4)}`
}

/**
 * The step name of a PC job's run (`ai_runs.step`, placement `a`, B PR 5a): claimed by the responsible
 * person's app through `POST /job-run-claims`, never through the record claim.
 */
export const JOB_PC_STEP = 'job-procedure'

/**
 * The step name of a cloud job's run (`ai_runs.step`, placement `cloud`, クラウド実行 Level 1): claimed by the responsible
 * person's own cloud runner through its own route (server/src/routes/cloud-runner.ts), never by the PC's claim — and a run of
 * this step is never reached from a member's own routes (their session), nor a PC's run from the runner's.
 */
export const JOB_CLOUD_STEP = 'job-cloud'
/** The placement a job run's step belongs to: the PC's step runs placement `a`, the cloud's `cloud`; anything else null. */
export function jobStepPlacement(step: string): 'a' | 'cloud' | null {
  return step === JOB_PC_STEP ? 'a' : step === JOB_CLOUD_STEP ? 'cloud' : null
}

/**
 * Whether a job of this placement runs its procedure under this step: the PC's step a placement-`a` job and an `auto` one
 * (whose run the cloud continues under the same step — one run, one generation counter), the cloud's step a `cloud` one.
 */
export function jobRunsOnStep(placement: JobPlacement, step: string): boolean {
  if (step === JOB_PC_STEP) return placement === 'a' || placement === 'auto'
  if (step === JOB_CLOUD_STEP) return placement === 'cloud'
  return false
}

/** The outbound-draft routes (only with `grant.outbound: draft_only`). */
export const JOB_OUTBOUND_ROUTES: readonly string[] = ['POST /outbound-recipients', 'POST /outbound', 'GET /outbound/:messageId', 'PUT /outbound/:messageId']

/**
 * Every AI route a PC job's run may ever reach (B PR 5a, design memo §4-2), whatever its grant says: the
 * member's own record reads, mail drafts and (B PR 5a-2) the minutes of the meetings its `new_meetings` check
 * found — the server asks that per call (`jobRunRouteAllowed`'s `meetingFound`). Never a create (`POST /item`, `POST /decisions`: the one
 * やること a grant's `creates: ['task']` allows is made by the server when the run finishes, `JobRunResult`,
 * so a grant naming `POST /item` keeps its schema-1 shape but the token never creates), an action, a
 * plugin's operation or call, another connector read (threads, Drive, any other meeting's minutes) or a file link. A grant may
 * still name such a route (the parser takes every `AI_ROUTES` name): it is refused at every call. Beside it, only a grant
 * with a deliverable place outside (`deliverTo`) reaches that place's own routes (`jobDeliveryRoutes`: Drive's status,
 * put and receipt — never a read or a pick), and the connector's route puts only into the place the responsible person
 * chose (checked there, at every call).
 */
export const JOB_RUN_ROUTE_CEILING: readonly string[] = [
  'GET /types', 'GET /my-turn', 'POST /query', 'GET /item/:recordId', 'GET /item/:recordId/history',
  ...JOB_OUTBOUND_ROUTES,
  JOB_MINUTES_ROUTE,
]

/**
 * May a PC job's run use this AI route (`<METHOD> <path under /api/records-ai>`) under this grant? The
 * turn start's reads (`AI_TURN_BASE_ROUTES`) always; anything else only when the grant names it, it is
 * within `JOB_RUN_ROUTE_CEILING`, an outbound route only with `draft_only`, and the minutes route only for a
 * meeting the occurrence's check found (`meetingFound`, asked by the server per call; absent → never). The
 * server checks it at every call of the run's token.
 */
export function jobRunRouteAllowed(grant: JobGrant, route: string, meetingFound?: () => boolean): boolean {
  if ((AI_TURN_BASE_ROUTES as readonly string[]).includes(route)) return true
  // The deliverable place's own routes: only with a `deliverTo`, only those its connector declares for it.
  if (jobDeliveryRoutes(grant).includes(route)) return true
  if (!grant.routes.includes(route) || !JOB_RUN_ROUTE_CEILING.includes(route)) return false
  if (route === JOB_MINUTES_ROUTE) return meetingFound?.() === true
  return !JOB_OUTBOUND_ROUTES.includes(route) || grant.outbound === 'draft_only'
}

/**
 * What a PC job's run hands back when it finishes done (`POST /ai-runs/:runId/finish { jobResult }`):
 * `nothing` — the check found nothing new (no AI ran), the occurrence ends `nothing`; or the one やること
 * the server makes for the responsible person (owner-only, its id from the occurrence: one by
 * construction), `title` one line ≤ `JOB_TASK_TITLE_MAX`, `summary` ≤ `JOB_TASK_SUMMARY_MAX` or null. Never a place: the
 * server places it.
 */
export type JobRunResult = 'nothing' | { title: string; summary: string | null }

export function parseJobRunResult(v: unknown): JobRunResult | null {
  if (v === 'nothing') return 'nothing'
  if (!isObj(v) || !Object.keys(v).every(k => k === 'title' || k === 'summary')) return null
  const title = typeof v.title === 'string' ? v.title.normalize('NFC').trim() : ''
  // eslint-disable-next-line no-control-regex
  if (title.length === 0 || title.length > JOB_TASK_TITLE_MAX || /[\u0000-\u001f\u007f]/.test(title)) return null
  if (v.summary !== undefined && v.summary !== null && (typeof v.summary !== 'string' || v.summary.length > JOB_TASK_SUMMARY_MAX)) return null
  const summary = typeof v.summary === 'string' && v.summary.trim() !== '' ? v.summary.normalize('NFC') : null
  return { title, summary }
}

/**
 * Whether a schema 7 job's record can be made of this type as the job says (きっかけ ③a): its assignee is a person a create
 * may name (the responsible person: else no step's turn ever comes, as nobody is its assignee), and its due a date a create
 * may give when the job sets one. A problem code, or null. The type being a running business plugin's is the server's.
 */
export function jobRecordTypeProblem(def: Pick<TypeDefinition, 'fields'>, run: { dueBusinessDays: number | null }): string | null {
  const givable = (name: string, kind: string) => {
    const f = Object.prototype.hasOwnProperty.call(def.fields, name) ? def.fields[name] : undefined
    return !!f && f.kind === kind && f.source === 'server' && !f.onCreate && !f.money
  }
  if (!givable('assignee', 'person')) return 'run.type.NO_ASSIGNEE'
  if (run.dueBusinessDays !== null && !givable('due', 'date')) return 'run.type.NO_DUE'
  return null
}
