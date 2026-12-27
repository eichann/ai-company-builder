/**
 * A scheduled job's PC run (自動の仕事, placement `a`, B PR 5a-2, `.claude/rules/jobs.md` "The app's runner"):
 * a kind of 「AI の番」 made from the server's answers, like a business plugin's step (`plugin.ts`). The
 * server lists the member's occurrences to claim (`GET /me/job-turns`), the claim answers what it runs (the
 * check, the pinned procedure, the grant); this module is pure: the parser of those answers (through the
 * one definition parser, `parseJobDefinition`), the run's tool ceiling in the app's tool names, where it may
 * write, and the first message.
 *
 * The run's step is `job-procedure` (`JOB_PC_STEP`): the server scopes its token to the grant at every call.
 */
import type { OUTSIDE_WORK_RUN_STEP } from '../../../shared/core/ai-runs'
import { JOB_START_LINE } from '../automatic-start'
import {
  JOB_PC_STEP, JOB_SET_CHECK_KIND, JOB_STEP_CHECK_KIND, JOB_STEP_EVENT_LOCK, jobStepRouteAllowed, JOB_SET_WATCH_OPENED, JOB_SET_WATCH_SCHEMA, JOB_TASK_SUMMARY_MAX, JOB_TASK_TITLE_MAX, OCCURRENCE_ID_RE, jobDeliveryFileId, jobDeliveryHowTo, jobDeliveryTools, jobDeliveryUpdateHowTo, jobRunRouteAllowed, parseJobAcceptedPlace, parseJobDefinition,
  type JobCheck, type JobDeliveryPlace, type JobGrant, type JobProcedure, type JobStepRun,
} from '../../../shared/core/jobs'
import { STEP_FILE_RE } from '../../../shared/core/plugin-flow-declaration'
import { PLUGIN_VERSION_RE } from '../../../shared/core/plugin-declaration'
import { SERVICE_OWNED_TYPES } from '../../../shared/core/core-types'
import { stepMayCompute, stepRunMayWrite } from '../../../shared/core/plugin-step-runs'
import { computeToolName } from '../../../shared/core/plugin-compute-tools'
import { OUTSIDE_TITLE_NOTE, outsideTitle } from '../../../shared/core/outside-text'
import { jobOperationKindText } from '../../../shared/core/job-words'
import type { AiTurnCandidate } from './types'
import { AUTOMATIC_NO_SHELL_RULE } from './plugin'
import { PROPOSAL_FOLDER_TOOL } from './set-watch'

export { JOB_PC_STEP }
/** The run step a job's automatic send carries (`aiTurnStep`): the chat server asks main for its ceiling. */
/** A run main holds for a hidden consultation that is not a record's: a job's, or an outside work's (`outside-work.ts`). */
export type JobRunStep = typeof JOB_PC_STEP | typeof OUTSIDE_WORK_RUN_STEP

/** One occurrence the member may claim now, as the runner's queue and main's claim keep it. */
export interface QueuedJobTurn {
  occurrenceId: string
  jobId: string
  name: string
  dueAt: string
  expiresAt: string
  /** `due`, or `running` when its run may be claimed again (the queue's `state`: a re-listed one is another try). */
  state: 'due' | 'running'
  /**
   * Stage 4b-2: `event` — an event occurrence (schema 3, `jobs.md` "Event jobs on the PC"): its check is the server's
   * (`source_record`), made again at the claim and at every call; `source` the record the event happened to. Absent: a
   * time slot.
   */
  kind?: 'event'
  /**
   * The record the event happened to; a set watch's (schema 5, 4b-4 PR5) also names the meeting its occurrence was made for —
   * the one meeting whose minutes its run may read (the server checks it at every call).
   */
  source?: { recordId: string; meetingId?: string }
  /** 4b-4 PR5: a set watch's occurrence (schema 5: `matched_record`, a department Skill). */
  set?: true
  check: JobCheck
  checkSince: string
  /** Where the check stops (the occurrence's own time); absent from an older server. */
  checkUntil?: string
  /** A `new_files` check in the shared folder: the previous occurrence's commit, and this one's first claim's. */
  sinceCommit?: string | null
  checkedCommit?: string | null
  /** What it runs: a Skill's procedure (every job before schema 7), or a business plugin's step started by `when:` (`step`). */
  procedure?: JobProcedure
  /**
   * Schema 7 (`plugin_step`): the step, the procedure's text pinned by its fingerprint, and where the text is now (the
   * installed version's file): this app reads it from the package it keeps and runs it only when the text is the one pinned.
   */
  step?: QueuedJobStep
  grant: JobGrant
  /** Only in a claim's answer for a `new_meetings` check: what it found (the only minutes the run may read). */
  meetings?: Array<{ id: string; title: string; at: string }>
  /** クラウド実行 Level 2–3: an `auto` job's turn (the server says so): its run confirms steps and may go on in the cloud. */
  cloudContinue?: true
  /** The deliverable place outside its responsible person chose (the grant's `deliverTo` with its id); absent: none. */
  deliverTo?: JobDeliveryPlace
  /** How often an owner / admin sent the occurrence back with 「もう一度」 (jobs.md, B PR 5b); absent: never. */
  retries?: number
  /** After a press: what earlier runs of the occurrence already made outside (kinds and ids, no body); absent: nothing. */
  madeBefore?: Array<{ kind: string; ref: { kind: string; id: string } | null; file?: { id: string; name: string } }>
  /** How many in all when `madeBefore` names only some (the server's cap, or this app's trim). */
  madeBeforeTotal?: number
}

/** A timed plugin step's turn (schema 7): the step as the person accepted it, and where its text is on this PC now. */
export type QueuedJobStep = JobStepRun & { version: string; file: string }

/** A plugin step's frame (schema 7): only the check, the run and the grant come from the server (the one parser's pairing). */
const STEP_FRAME = { schema: 7, trigger: { every: 'day', at: '09:00', businessDaysOnly: false } } as const

/**
 * What this app names beside a plugin step's turn (the list's `?checks=` and the claim's `checks`) when it runs them: the step's
 * check, and the lock of a step started by a meeting's minutes (`JOB_STEP_EVENT_LOCK`) — this app reads that turn (its meeting and
 * record, `parseStepTurn`) and says both in its first message. One list for the list and the claim.
 */
export const JOB_STEP_APP_CHECKS: readonly string[] = [JOB_STEP_CHECK_KIND, JOB_STEP_EVENT_LOCK]

/**
 * A plugin step's turn, checked by the one parser (schema 7); null: not one this app runs. A timed one carries no source; one
 * started by a meeting's minutes (2c, `kind: 'event'`) names both the record it is about and the meeting (the one meeting whose
 * minutes its run may read: the server checks it at every call) — never one without the other.
 */
function parseStepTurn(t: Record<string, unknown>): Pick<QueuedJobTurn, 'check' | 'step' | 'grant' | 'kind' | 'source'> | null {
  // Nothing of another kind of turn rides on a step's (a set watch, a Skill's procedure, a place outside, meetings, the cloud).
  if ((t.kind !== undefined && t.kind !== 'time' && t.kind !== 'event') || t.procedure !== undefined) return null
  const event = t.kind === 'event'
  const source = (typeof t.source === 'object' && t.source !== null ? t.source : null) as Record<string, unknown> | null
  if (!event && t.source !== undefined && t.source !== null) return null
  if (event && (!source || !str(source.recordId, 80) || !RECORD_ID.test(source.recordId)
    || !str(source.meetingId, 80) || !RECORD_ID.test(source.meetingId) || source.meetingId === source.recordId)) return null
  if (t.deliverTo !== undefined || t.meetings !== undefined || t.cloudContinue !== undefined || t.madeBefore !== undefined) return null
  const s = (typeof t.step === 'object' && t.step !== null ? t.step : null) as Record<string, unknown> | null
  if (!s || typeof s.version !== 'string' || !PLUGIN_VERSION_RE.test(s.version) || typeof s.file !== 'string' || !STEP_FILE_RE.test(s.file)) return null
  const { version, file, ...run } = s
  const parsed = parseJobDefinition({
    ...STEP_FRAME, name: '自動の仕事', actingUser: 'u', check: t.check, run, placement: 'a',
    missed: { policy: 'latest_only', expiresAfterMinutes: 60 }, grant: t.grant,
  })
  if (!parsed.ok || parsed.definition.run.kind !== 'plugin_step' || parsed.definition.run.procedure.source !== 'plugin') return null
  return {
    check: parsed.definition.check, step: { ...parsed.definition.run, version, file }, grant: parsed.definition.grant,
    ...(event && source ? { kind: 'event' as const, source: { recordId: source.recordId as string, meetingId: source.meetingId as string } } : {}),
  }
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const iso = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v))
const RECORD_ID = /^[a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32}$/
/**
 * The definition a turn's parts are checked within (the one parser): a time trigger for a time occurrence, a record
 * event for an event occurrence (schema 3). Only the check, the procedure and the grant come from the server; the rest
 * is a stand-in the parser needs, never shown or used — so a `source_record` check is read only on an event turn and an
 * event turn only with that check (the parser's own pairing, `check.SOURCE_RECORD_EVENTS_ONLY` / `…EVENT_NEEDS_SOURCE_RECORD`).
 */
const TIME_FRAME = { schema: 1, trigger: { every: 'day', at: '09:00', businessDaysOnly: false } } as const
const EVENT_FRAME = {
  schema: 3, trigger: { kind: 'record', type: 'task', event: 'state', to: 'done', assignee: 'responsible', startRecord: 'task-000000', followMadeTask: false },
} as const
/**
 * A set watch's frame (schema 5, 4b-4 PR5): the one opened combination stands in for the trigger (the turn does not carry it), so
 * the parser's own pairing holds — `matched_record` only with a department Skill, the one やること, the minutes route alone, no
 * mail draft or place outside. Its reasons are read from the pinned Skill's `decision.json` on this PC, not from the turn.
 */
const SET_FRAME = { schema: JOB_SET_WATCH_SCHEMA, trigger: JOB_SET_WATCH_OPENED[0], decision: { reasons: [{ code: 'stand_in', label: '使わない' }] } } as const
/** An operation's kind or what it made: ids only (letters, digits, . _ : -), never text. */
const SHORT_ID = /^[A-Za-z0-9._:-]+$/
/** At most this many things made before are named to the AI (the rest counted). */
const MADE_BEFORE_KEPT = 20

/**
 * One turn of the server's answer, checked: the check, the procedure and the grant go through the server's
 * own definition parser (strict: anything this build does not know refuses the turn; a procedure's check is never
 * `none`). null: not a turn this app runs.
 */
export function parseJobTurn(v: unknown): QueuedJobTurn | null {
  if (typeof v !== 'object' || v === null) return null
  const t = v as Record<string, unknown>
  if (!str(t.occurrenceId, 40) || !OCCURRENCE_ID_RE.test(t.occurrenceId) || !str(t.jobId, 40) || !str(t.name, 200)) return null
  if (!iso(t.dueAt) || !iso(t.expiresAt) || !iso(t.checkSince) || (t.state !== 'due' && t.state !== 'running')) return null
  if (t.checkUntil !== undefined && !iso(t.checkUntil)) return null
  // Schema 7: a business plugin's step started by `when:` (its check `plugin_step`, named only by this app on its claim).
  if (typeof t.check === 'object' && t.check !== null && (t.check as { kind?: unknown }).kind === JOB_STEP_CHECK_KIND) {
    const stepTurn = parseStepTurn(t)
    if (!stepTurn) return null
    return {
      occurrenceId: t.occurrenceId, jobId: t.jobId, name: t.name, dueAt: t.dueAt, expiresAt: t.expiresAt, state: t.state, ...stepTurn,
      checkSince: t.checkSince, ...(typeof t.checkUntil === 'string' ? { checkUntil: t.checkUntil } : {}),
    }
  }
  const commit = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v))
  if (!commit(t.sinceCommit) || !commit(t.checkedCommit)) return null
  // Stage 4b-2: an event occurrence names the record its event happened to; any other kind is not a turn this app runs.
  // A time slot may say so (`kind: 'time'`, `source: null` — harmless forms a server may send); an event is strict.
  if (t.kind !== undefined && t.kind !== 'event' && t.kind !== 'time') return null
  const event = t.kind === 'event'
  const source = (typeof t.source === 'object' && t.source !== null ? t.source : null) as Record<string, unknown> | null
  if (event && (!source || !str(source.recordId, 80) || !RECORD_ID.test(source.recordId))) return null
  if (!event && t.source !== undefined && t.source !== null) return null
  // 4b-4 PR5: a set watch is an event turn checked by `matched_record`, naming the meeting it was made for (else not run here).
  const set = event && typeof t.check === 'object' && t.check !== null && (t.check as { kind?: unknown }).kind === JOB_SET_CHECK_KIND
  if (event && source && source.meetingId !== undefined && !set) return null
  if (set && (!source || !str(source.meetingId, 80) || !RECORD_ID.test(source.meetingId))) return null
  const parsed = parseJobDefinition({
    ...(set ? SET_FRAME : event ? EVENT_FRAME : TIME_FRAME), name: '自動の仕事', actingUser: 'u',
    check: t.check, run: { kind: 'procedure', procedure: t.procedure }, placement: 'a',
    missed: { policy: event ? 'skip' : 'latest_only', expiresAfterMinutes: 60 }, grant: t.grant,
  })
  if (!parsed.ok || parsed.definition.run.kind !== 'procedure') return null
  const { check, grant } = parsed.definition
  // The chosen place: only of the grant's own connector and kind (the one parser); without a grant's place, none.
  let deliverTo: JobDeliveryPlace | undefined
  if (t.deliverTo !== undefined) {
    const place = grant.deliverTo ? parseJobAcceptedPlace(t.deliverTo, grant.deliverTo) : null
    if (!place) return null
    deliverTo = place
  }
  let meetings: QueuedJobTurn['meetings']
  if (t.meetings !== undefined) {
    if (!Array.isArray(t.meetings) || t.meetings.length > 50) return null
    meetings = []
    for (const m of t.meetings as unknown[]) {
      const x = (typeof m === 'object' && m !== null ? m : {}) as Record<string, unknown>
      if (!str(x.id, 80) || !RECORD_ID.test(x.id) || typeof x.title !== 'string' || x.title.length > 500 || !iso(x.at)) return null
      meetings.push({ id: x.id, title: x.title, at: x.at })
    }
  }
  let made: QueuedJobTurn['madeBefore']
  let madeTotal: number | undefined
  if (t.madeBefore !== undefined) {
    if (!Array.isArray(t.madeBefore)) return null
    // A long list is trimmed, never a reason to drop the turn (it would never be claimed and expire); the rest counted.
    const total = typeof t.madeBeforeTotal === 'number' && Number.isInteger(t.madeBeforeTotal) && t.madeBeforeTotal > 0 ? t.madeBeforeTotal : t.madeBefore.length
    if (total > MADE_BEFORE_KEPT || t.madeBefore.length > MADE_BEFORE_KEPT) madeTotal = Math.max(total, t.madeBefore.length)
    else if (total > t.madeBefore.length) madeTotal = total
    made = []
    for (const m of (t.madeBefore as unknown[]).slice(0, MADE_BEFORE_KEPT)) {
      const x = (typeof m === 'object' && m !== null ? m : {}) as Record<string, unknown>
      const ref = (typeof x.ref === 'object' && x.ref !== null ? x.ref : null) as Record<string, unknown> | null
      if (!str(x.kind, 40) || !SHORT_ID.test(x.kind)) return null
      if (x.ref !== null && (!ref || !str(ref.kind, 40) || !SHORT_ID.test(ref.kind) || !str(ref.id, 100) || !SHORT_ID.test(ref.id))) return null
      // The file it is in the job's place (only with a place): a malformed one is left out, never the turn.
      const f = (typeof x.file === 'object' && x.file !== null ? x.file : null) as Record<string, unknown> | null
      const file = deliverTo && f && jobDeliveryFileId(deliverTo, f.id) && str(f.name, 500) ? { id: f.id, name: f.name } : null
      made.push({ kind: x.kind, ref: ref ? { kind: ref.kind as string, id: ref.id as string } : null, ...(file ? { file } : {}) })
    }
  }
  return {
    occurrenceId: t.occurrenceId, jobId: t.jobId, name: t.name, dueAt: t.dueAt, expiresAt: t.expiresAt, state: t.state,
    ...(event && source ? { kind: 'event' as const, source: { recordId: source.recordId as string, ...(set ? { meetingId: source.meetingId as string } : {}) } } : {}),
    ...(set ? { set: true as const } : {}),
    check, checkSince: t.checkSince, ...(typeof t.checkUntil === 'string' ? { checkUntil: t.checkUntil } : {}),
    ...(typeof t.sinceCommit === 'string' ? { sinceCommit: t.sinceCommit } : {}), ...(typeof t.checkedCommit === 'string' ? { checkedCommit: t.checkedCommit } : {}), procedure: parsed.definition.run.procedure, grant, ...(meetings ? { meetings } : {}),
    ...(deliverTo ? { deliverTo } : {}),
    ...(t.cloudContinue === true ? { cloudContinue: true as const } : {}),
    ...(typeof t.retries === 'number' && Number.isInteger(t.retries) && t.retries > 0 && t.retries < 1_000_000 ? { retries: t.retries } : {}),
    ...(made && made.length > 0 ? { madeBefore: made, ...(madeTotal ? { madeBeforeTotal: madeTotal } : {}) } : {}),
  }
}

/** The answer of `GET /me/job-turns`, each turn checked (the rest left out); null when the answer is not one. */
export function parseJobTurns(data: unknown): QueuedJobTurn[] | null {
  const turns = typeof data === 'object' && data !== null ? (data as { turns?: unknown }).turns : undefined
  if (!Array.isArray(turns)) return null
  return turns.slice(0, 200).map(parseJobTurn).filter((t): t is QueuedJobTurn => t !== null)
}

/** The runner's queue entry: never handed to the person for being due soon (its due is the slot, not a deadline). */
export function jobTurnCandidate(turn: QueuedJobTurn): AiTurnCandidate {
  return {
    // `version` counts the presses of 「もう一度」 (a job claim names no record version): a PC that saw the occurrence
    // taken by another before a press asks again after it (the runner remembers what was taken per id and version).
    id: turn.occurrenceId, title: turn.name, version: 1 + (turn.retries ?? 0), dueAt: turn.dueAt, state: turn.state, job: true, notUrgent: true,
    // 「もう一度」: each press is tried afresh on this PC (today's attempts count per occurrence and press).
    ...(turn.retries ? { attemptKey: `${turn.occurrenceId}#${turn.retries}` } : {}),
  }
}

/** The hidden consultation's title: 「<仕事の名前>（M/D）」. */
export function jobConsultationTitle(name: string, now = new Date()): string {
  return `${name}（${now.getMonth() + 1}/${now.getDate()}）`
}

/**
 * The record tools a job's run may get, each with the one AI route it calls: given only when the grant's
 * tool group allows it and the server would let its route through (`jobRunRouteAllowed`, the ceiling the
 * server applies at every call). `job_report` (how the run hands back its やること's title) calls nothing.
 */
const JOB_RECORD_TOOLS: ReadonlyArray<{ name: string; group: 'records' | 'outbound_draft'; route: string }> = [
  { name: 'records_types', group: 'records', route: 'GET /types' },
  { name: 'records_my_turn', group: 'records', route: 'GET /my-turn' },
  { name: 'records_query', group: 'records', route: 'POST /query' },
  { name: 'records_get', group: 'records', route: 'GET /item/:recordId' },
  { name: 'records_history', group: 'records', route: 'GET /item/:recordId/history' },
  { name: 'minutes_read', group: 'records', route: 'GET /minutes/:recordId/text' },
  { name: 'mail_recipients', group: 'outbound_draft', route: 'POST /outbound-recipients' },
  { name: 'mail_draft_create', group: 'outbound_draft', route: 'POST /outbound' },
  { name: 'colleague_message_draft', group: 'outbound_draft', route: 'POST /outbound' },
  { name: 'mail_draft_update', group: 'outbound_draft', route: 'PUT /outbound/:messageId' },
  { name: 'mail_draft_show', group: 'outbound_draft', route: 'GET /outbound/:messageId' },
]
export const JOB_REPORT_TOOL = 'job_report'
/** Reads a site for a record, only what the step's `site_reads` names (features/browser/step-site-reads.ts). */
export const SITE_READ_TOOL = 'site_read'
/** クラウド実行 Level 2–3: an `auto` job's run confirms one meeting's note on ACB (what a continuation reads back). */
export const JOB_STEP_TOOL = 'job_step'

const BUILTIN: Record<string, readonly string[]> = {
  files_read: ['Read', 'Glob', 'Grep'],
  files_write: ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit'],
}

/** The run's ceiling (the chat server's least-privilege filter, `AiTurnToolCeiling`): never more than the grant. */
export interface JobToolAccess {
  allowsRecordTool(name: string): boolean
  /** The types records_create may make (a timed plugin step's: what it declares); absent: as its tools allow. */
  createTypes?: readonly string[]
  /** Checked at each call with its input (a timed plugin step's records_create: only its declared types). */
  allowsRecordCall?(name: string, input: unknown): boolean
  builtinTools: string[]
}

/** The app's record tools a timed plugin step's run may get, each with the one AI route it calls (the server's list). */
const JOB_STEP_RECORD_TOOLS: ReadonlyArray<{ name: string; route: string }> = [
  { name: 'records_types', route: 'GET /types' },
  { name: 'records_my_turn', route: 'GET /my-turn' },
  { name: 'records_query', route: 'POST /query' },
  { name: 'records_get', route: 'GET /item/:recordId' },
  { name: 'records_history', route: 'GET /item/:recordId/history' },
  { name: 'records_link_file', route: 'POST /item/:recordId/file-links' },
  { name: 'records_unlink_file', route: 'POST /item/:recordId/file-links/remove' },
  { name: 'approvals_list', route: 'GET /approvals' },
  { name: 'approvals_show', route: 'GET /approvals/:approvalId' },
  { name: 'mail_recipients', route: 'POST /outbound-recipients' },
  { name: 'mail_draft_create', route: 'POST /outbound' },
  { name: 'colleague_message_draft', route: 'POST /outbound' },
  { name: 'mail_draft_update', route: 'PUT /outbound/:messageId' },
  { name: 'mail_draft_show', route: 'GET /outbound/:messageId' },
]

/** Whether a timed step's tool may leave something written: every one that is not known to only read. */
export const jobStepToolMayWrite = (name: string): boolean => name !== SITE_READ_TOOL && name !== JOB_REPORT_TOOL && name !== 'minutes_read'
  && !JOB_STEP_RECORD_TOOLS.some(t => t.name === name && (t.route.startsWith('GET ') || t.route === 'POST /query' || t.route === 'POST /outbound-recipients'))

/**
 * A timed plugin step's ceiling (schema 7): the routes the server lets its run reach (`jobStepRouteAllowed`, at every call),
 * and of the writes only what the step declares (`stepRunMayWrite`, the server's gate): creates of its `creates`, its
 * `actions` (`<type>__<action>`), a decision when it creates one; and the 業務の関数 it names. No plugin operation, no file or web tool (no place to
 * write, nothing outside), and `job_report` to end it.
 */
export function jobStepToolAccess(step: Pick<JobStepRun, 'tools' | 'actions' | 'creates'> & Partial<Pick<JobStepRun, 'plugin' | 'computes' | 'siteReads'>>, source?: QueuedJobTurn['source']): JobToolAccess {
  const routed = new Set(JOB_STEP_RECORD_TOOLS.filter(t => jobStepRouteAllowed(step, t.route)).map(t => t.name))
  // A step started by a meeting's minutes: that one meeting's minutes too (the server lets only that meeting through, §15-5).
  if (source?.meetingId) routed.add('minutes_read')
  const createTypes = step.creates.filter(t => !SERVICE_OWNED_TYPES.includes(t) && stepRunMayWrite(step, { kind: 'create', type: t }))
  if (jobStepRouteAllowed(step, 'POST /item') && createTypes.length > 0) routed.add('records_create')
  if (jobStepRouteAllowed(step, 'POST /decisions') && stepRunMayWrite(step, { kind: 'create', type: 'decision' })) routed.add('decisions_record')
  if (jobStepRouteAllowed(step, 'POST /item/:recordId/actions/:action')) {
    // Its declared actions only (the route is the records tool's: none without it).
    for (const a of step.actions) {
      const [type, action] = a.split('.')
      if (type && action) routed.add(`${type}__${action}`)
    }
  }
  // Its plugin's 業務の関数 it names (and the person accepted).
  if (step.plugin !== undefined && jobStepRouteAllowed(step, 'POST /plugins/:pluginId/ops/:op')) {
    for (const c of step.computes ?? []) {
      const tool = stepMayCompute(step, c) ? computeToolName(step.plugin, c) : null
      if (tool !== null) routed.add(tool)
    }
  }
  if (step.siteReads) routed.add(SITE_READ_TOOL)
  routed.add(JOB_REPORT_TOOL)
  const allowsRecordTool = (name: string) => routed.has(name)
  const allowsRecordCall = (name: string, input: unknown) => allowsRecordTool(name)
    && (name !== 'records_create' || createTypes.includes((input as { type?: unknown } | null)?.type as string))
  return { allowsRecordTool, allowsRecordCall, createTypes, builtinTools: [] }
}

export function jobToolAccess(grant: JobGrant, check: JobCheck, deliverTo?: JobDeliveryPlace, cloudContinue = false): JobToolAccess {
  // The meeting check's meetings, or a set watch's one meeting (the server checks which at every call).
  const minutes = check.kind === 'new_meetings' || check.kind === JOB_SET_CHECK_KIND
  const allowed = new Set(JOB_RECORD_TOOLS
    .filter(t => grant.tools.includes(t.group) && jobRunRouteAllowed(grant, t.route, () => minutes))
    .map(t => t.name))
  allowed.add(JOB_REPORT_TOOL)
  // クラウド実行 Level 2–3: an 「自動」 job's run keeps each meeting's note (the server takes it from this claim only).
  if (cloudContinue) allowed.add(JOB_STEP_TOOL)
  // A set watch's run folder (4b-4 PR5): made by the app, the only place its run writes.
  if (check.kind === JOB_SET_CHECK_KIND) allowed.add(PROPOSAL_FOLDER_TOOL)
  // The deliverable place's own tools (its connector declares them), only once its responsible person chose it.
  if (deliverTo) for (const name of jobDeliveryTools(grant)) allowed.add(name)
  return {
    allowsRecordTool: name => allowed.has(name),
    builtinTools: [...new Set(grant.tools.flatMap(t => BUILTIN[t] ?? []))],
  }
}

/**
 * Where the run may write (the write guard's `writeArea`): only `<place>/.personal/<folder>/`, or nowhere; and
 * where its file tools may read (`reads`, the guard's `readArea`): the grant's read paths only.
 */
export type JobWriteArea = ({ place: string; folder: string; run?: string | null } | { nowhere: true }) & { reads: string[]; readOutside?: string }

export function jobWriteArea(grant: JobGrant): JobWriteArea {
  const reads = [...grant.reads.paths]
  return grant.writes.area === 'deliverable' ? { place: grant.writes.place, folder: grant.writes.folder, reads } : { nowhere: true, reads }
}

/**
 * What the check found, as the first message names it. `record` (stage 4b-2): an event occurrence — the server checked
 * its record (`source_record`) at the claim; the run starts from that record.
 */
export type JobFound = { kind: 'files'; files: string[] } | { kind: 'meetings'; meetings: Array<{ id: string; title: string; at: string }> }
  | { kind: 'record'; recordId: string }

/**
 * The run's first message: the job, what the check found (meetings' titles quoted as outside text), the
 * pinned procedure as the instructions, the places it may read and write, and how it hands back its one
 * やること (`job_report`) — the server makes it; the run never creates one itself.
 */
export function jobFirstMessage(input: { name: string; found: JobFound; procedure: string; grant: JobGrant; deadline: string; deliverTo?: JobDeliveryPlace; madeBefore?: QueuedJobTurn['madeBefore']; madeBeforeTotal?: number }): string {
  const howTo = input.deliverTo ? jobDeliveryHowTo(input.deliverTo) : null
  // After 「もう一度」: files an earlier run put into the place, and how this run may update the same one.
  const madeFiles = input.deliverTo ? (input.madeBefore ?? []).some(m => m.file) : false
  const updateHowTo = madeFiles && input.deliverTo ? jobDeliveryUpdateHowTo(input.deliverTo) : null
  const { found, grant } = input
  const foundLines = found.kind === 'files'
    ? ['前の回のあとに新しく入ったファイル：', ...found.files.slice(0, 50).map(f => `- ${f}`), ...(found.files.length > 50 ? [`（ほか ${found.files.length - 50} 件）`] : [])]
    : found.kind === 'record'
    ? [
      `きっかけ：見張っていたやること（${found.recordId}）が、決めた状態になりました。`,
      ...(grant.tools.includes('records') && jobRunRouteAllowed(grant, 'GET /item/:recordId', () => false) ? ['そのやることの中身は records_get で読めます。'] : []),
      '途中でそのやることが変わったとき（状態・担当など）は、この仕事は止められます。',
    ]
    : [
      '前の回のあとにあった、あなたが出た会議（minutes_read で読めるのはこの会議の議事録だけです）：',
      ...found.meetings.map(m => `- ${m.id}：${outsideTitle(m.title)}（${m.at}）`),
      OUTSIDE_TITLE_NOTE,
    ]
  return [
    JOB_START_LINE,
    '',
    `自動の仕事「${input.name}」を、次の手順書どおりに進めてください。`,
    '',
    ...foundLines,
    '',
    ...(input.madeBefore && input.madeBefore.length > 0 ? [
      'この回は、「もう一度」が押されてやり直しています。前回すでに次のものを作りました（同じものをもう一つ作らないでください。直すときは、それを直してください）：',
      ...input.madeBefore.map(m => m.file && input.deliverTo
        ? `- ${jobOperationKindText(m.kind)} ${outsideTitle(m.file.name)}（fileId: ${m.file.id}）`
        : `- ${jobOperationKindText(m.kind)}${m.ref ? `（${m.ref.id}）` : ''}`),
      ...(input.madeBeforeTotal && input.madeBeforeTotal > input.madeBefore.length ? [`（ほか ${input.madeBeforeTotal - input.madeBefore.length} 件）`] : []),
      ...(madeFiles ? [OUTSIDE_TITLE_NOTE] : []),
      ...(updateHowTo ? [updateHowTo] : []),
      '',
    ] : []),
    '手順書（会社の Skill）:',
    '-----',
    input.procedure.trim(),
    '-----',
    '',
    '自動で進めるときの決まり：',
    '- 使えるのはこの仕事に許された道具だけです。使えない道具や足りない情報があっても止まらず、最後のやることの説明にまとめてください。',
    ...(grant.reads.paths.length > 0 ? [`- 読んでよい場所は ${grant.reads.paths.map(p => `「${p}」`).join('・')} の中だけです。`] : []),
    grant.writes.area === 'deliverable'
      ? `- ファイルを保存できるのは「${grant.writes.place}/.personal/${grant.writes.folder}/」の中だけです（あなただけのフォルダで、共有されません）。`
      : '- この仕事ではファイルを保存できません。',
    ...(howTo ? [`- ${howTo}`] : []),
    '- 送る・承認するは人がします。メールは下書きまでにしてください。',
    '- やることや記録は自分で作らないでください。',
    AUTOMATIC_NO_SHELL_RULE,
    `- ${input.deadline} までに終えてください。それを過ぎると止まります。`,
    '',
    `終わったら、必ず ${JOB_REPORT_TOOL} を1回呼んで、私へのやることの名前（title、${JOB_TASK_TITLE_MAX}文字まで）と、作ったもの・確かめてほしいことの短い説明（summary、${JOB_TASK_SUMMARY_MAX}文字まで）を渡してください。やることはそのときに作られます。${JOB_REPORT_TOOL} が断ったときは、やることは作られていません。作ったとは言わず、そのとおり伝えてください。`,
  ].join('\n')
}

/**
 * A timed plugin step's first message (schema 7): the job, the procedure (the plugin's file, checked against the pinned text),
 * what it may write, and how it ends — `job_report` closes the occurrence; it makes no やること of its own (what the step makes
 * is made through its tools, within what it declares).
 */
export function jobStepFirstMessage(input: { name: string; procedure: string; step: Pick<JobStepRun, 'tools' | 'creates' | 'actions' | 'siteReads'>; deadline: string; source?: QueuedJobTurn['source'] }): string {
  const { step, source } = input
  // A step started by a meeting's minutes (2c): the meeting and the one record it is about — what the lock promises to say.
  const trigger = source?.meetingId ? [
    `きっかけ：会議（${source.meetingId}）の議事録ができました。この会議の記録（${source.recordId}）について進めてください。`,
    'この会議の議事録は minutes_read で読めます（読めるのはこの会議の議事録だけです）。',
    ...(jobStepRouteAllowed(step, 'GET /item/:recordId') ? ['その記録の中身は records_get で読めます。'] : []),
    '途中でその記録が閉じられたり、会議につながる記録が変わったりしたときは、この仕事は止められます。',
    '',
  ] : []
  return [
    JOB_START_LINE,
    '',
    `自動の仕事「${input.name}」を、次の手順書どおりに進めてください。`,
    '',
    ...trigger,
    '手順書（業務プラグインの手順）:',
    '-----',
    input.procedure.trim(),
    '-----',
    '',
    '自動で進めるときの決まり：',
    '- 使えるのはこの手順に許された道具だけです。使えない道具や足りない情報があっても止まらず、最後の説明にまとめてください。',
    step.creates.length > 0 ? `- 作ってよい記録の種類は ${step.creates.map(t => `「${t}」`).join('・')} だけです。` : '- この手順では記録を作れません。',
    ...(step.actions.length > 0 ? [`- 進めてよい操作は ${step.actions.map(a => `「${a}」`).join('・')} だけです。`] : []),
    '- この仕事ではファイルを保存できません。',
    ...(step.siteReads ? [`- サイトは ${SITE_READ_TOOL} で読めます（読むだけ）。読めるのは、${step.siteReads.map(r => `Skill「${r.skill}」で種類「${r.record}」の記録`).join('、')}だけです。読めなかった記録は変えず、最後の説明にまとめてください。まだサイトに載っていなかった記録は変えず、「まだ載っていません」と1行書いてください。渡されなかった値の欄は変えず、どの欄を変えていないかも最後の説明に書いてください。読みに行かなかった記録は「見ていません」に数え、読んだ件数に入れないでください。`] : []),
    step.tools.includes('outbound_draft') ? '- 送る・承認するは人がします。メールは下書きまでにしてください。' : '- 送る・承認するは人がします。',
    AUTOMATIC_NO_SHELL_RULE,
    `- ${input.deadline} までに終えてください。それを過ぎると止まります。`,
    '',
    `終わったら、必ず ${JOB_REPORT_TOOL} を1回呼んで、したことの短い名前（title、${JOB_TASK_TITLE_MAX}文字まで）と、作ったもの・確かめてほしいことの短い説明（summary、${JOB_TASK_SUMMARY_MAX}文字まで）を渡してください。これでこの回が終わります（やることは新しく作られません）。${JOB_REPORT_TOOL} が断ったときは、終わったとは言わず、そのとおり伝えてください。`,
  ].join('\n')
}
