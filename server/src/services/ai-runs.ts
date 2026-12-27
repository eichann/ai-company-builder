/**
 * Execution runs of 「AI の番」 (stage 2 S10b, `.claude/rules/records.md`
 * "Execution runs"; owner decision 2026-11-01). The AI never runs on the
 * server: the member's app runs it and this service only stores and checks.
 *
 * - **Claim** (one per record × step at a time): an app instance claims the
 *   run for a while (`AI_RUN_CLAIM_TTL_MS`) and renews it while running. Each
 *   claim raises the run's **generation**; the AI's record token is bound to
 *   a run and a generation, and once the run is claimed again every call with
 *   the older generation is refused (`fence`, used by record-ai-tokens).
 * - **Idempotency key per outside operation** (`keyed`): the first call with a
 *   key runs and its result is kept (what it made, never the bodies); the same
 *   key again answers what it made without running anything. A key is never
 *   reused for another request (the request's fingerprint).
 * - **「結果が分からない」**: an operation whose answer was lost (a 5xx, an
 *   outside write `sent-unknown`, or still in flight when the claim was taken
 *   over) is `unknown`; while one is, the run cannot be resumed — a person
 *   reconciles it first (`reconcile`).
 * - **Failures go to their own place** (`finish`): temporary → retried later
 *   (a few times, then a person), missing permission → waiting for setup,
 *   bad input → waiting for a person, unknown result → waiting for
 *   reconciliation. Never silently back to 「AI の番」: the last three wait for
 *   a person's 「もう一度」 (`retry`).
 * - **What a run works on** (`run.subject`, B PR 2): `POST /ai-run-claims` always makes a record's run, and a PC
 *   job's claim (`claimOccurrence`, B PR 5a) an occurrence's — one claim core (`claimSubject`); what
 *   belongs to records (the list the app reads, binding a record token, the built-in steps' route
 *   scope) is reached only by a `record` run. Every state change is kept in `ai_run_events` (`event`).
 */
import {
  AI_RUN_CLAIM_TTL_MS, AI_RUN_FAILURE_CLASSES, AI_RUN_PERSON_STATES, AI_RUN_STATE_LABELS, AI_RUN_STEP_RE,
  DEVICE_ID_RE, FAILURE_CODE_RE, OPERATION_KEY_RE, OUTSIDE_WORK_RUN_STEP, TURN_STOPPED_CODES, WORK_CLOUD_RUN_STEP, parseAiRunProcedure, type AiRunFailureClass, type AiRunProcedure, type AiRunState,
} from '../../shared/core/ai-runs'
import { claimedAt, heldAt, nextRun, startRun, type AiRunMove } from '../../shared/core/ai-run-machine'
import { CORRECTION_LEFT_LINE_MAX, CORRECTION_LEFT_MAX, SET_CORRECTED, parseCorrectionLines, storedCorrectionLeft } from '../../shared/core/run-correction'
import { parseClientVersion } from '../../shared/core/client-version'
import { aiTurnRouteAllowed } from '../../shared/core/ai-turn-routes'
import { notInStep } from './not-in-step'
import type { PluginStepProcedurePin } from '../../shared/core/plugins'
import { RECORD_ID_RE } from '../../shared/core/records'
import { storedWriteOutcome, WriteEffect } from '../../shared/core/send-outcome'
import { JOB_CLOUD_STEP, JOB_PC_STEP, isOccurrenceId, parseJobOccurrenceKinds } from '../../shared/core/jobs'
import type { AiRunView } from '../../shared/types/ai-runs'
import type { AgentStopPolicy } from '../../shared/types/agent-stop'
import { aiStopCovers } from '../../shared/core/agent-stop'
import { isCloudDevice } from '../../shared/core/cloud-continue'
import type { AiRunEventRow, AiRunOperationRow, AiRunRepository, AiRunRow } from '../ports/ai-runs'
import type { RunSubject, RunSubjects, RunWriting } from '../ports/run-subjects'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { TokenDigest } from '../ports/key-broker'
import type { Transactions } from '../ports/transactions'
import type { Member } from './access'
import { ok, refuse, type Outcome, type Refusal } from './outcome'
import { type ConcernedReading } from './record-access'
import { RECORD_NOT_FOUND } from './records'
import { runRefReader } from './run-refs'
import type { Role } from '../../shared/core/roles'
import type { RunContinuation } from '../../shared/types/run-questions'
import { createRunWaits } from './run-waits'

export interface AiRunDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  /** sha256 (hex): a request's fingerprint. */
  tokenDigest: TokenDigest
  /**
   * What a run works on (ports/run-subjects.ts): whether its step is the member's 「AI の番」, what it
   * is pinned to, and what its step does after it ends. Records only today (services/run-subjects.ts).
   */
  subjects: RunSubjects<Refusal>
  /** The emergency stop in force for this member (everyone's stops and their own: agent-stops.ts `policyFor`). */
  aiStops: (member: Member) => AgentStopPolicy
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  /** What a run that waited goes on with, for the member who claims it (services/run-questions.ts); null: it never waited. */
  continuationOf?: (member: Member, runId: string) => RunContinuation | null
  /** How many questions the run's AI may still write to a colleague (services/run-questions.ts). */
  questionsLeft?: (companyId: string, run: AiRunRow) => number
}

/** What a claim answers: the run, what came while it waited (`continues`), and how many questions its AI may still write (absent: none). */
export interface AiRunClaimed { run: AiRunView; created: boolean; continues?: RunContinuation; questionsLeft?: number }

/** Who sends an outside operation within a run: the holder of a run-bound record token. */
export interface RunBoundCaller {
  companyId: string
  userId: string
  /** The member's role now (the token's member): a replay is shown by what they read now. */
  role: Role
  runId: string
  generation: number
  /** The record the request acts on (its URL's record), when it names one: a replay is answered only while it is readable. */
  target?: string | null
}

/** An HTTP answer as the route built it (status + JSON body). */
export interface KeyedAnswer {
  status: number
  body: unknown
  /** What happened outside when the caller is refused the answer (outcome.ts `Refusal.effect`); kept, never answered. */
  effect?: WriteEffect
}

/** What a correction's claim corrects, and what is asked of it in the claim's transaction before a new run is made. */
interface Corrects { runId: string; leaving: () => Refusal | null }

/** Who reaches a run: the member with their session, or their own cloud runner through its route (`ownRun`). */
export type RunCaller = 'member' | 'cloud-runner'

const RUN_NOT_FOUND = { error: '実行の記録が見つかりません', code: 'RUN_NOT_FOUND' }
export const OPERATION_CHANGED = { error: 'この操作は、画面を開いた後に動きがありました。いまの状態を見て、もう一度確かめてください。', code: 'OPERATION_CHANGED' }
export const RUN_SUPERSEDED = {
  error: 'この実行はほかの PC が引き受け直したか、もう終わっています。ここからの続きは書き込めません。', code: 'RUN_SUPERSEDED',
}
/** 「直す」 (`claimCorrection`): something of the set is being sent right now. */
const SET_SENDING = { error: 'いま送っているものがあります。終わってから、もう一度押してください', code: 'PRESS_IN_PROGRESS' } as const
const RUN_CLAIMED = { error: 'ほかの PC が進めています', code: 'RUN_CLAIMED' }
const RUN_NEEDS_RECONCILE = { error: '外への操作の結果が分からないものがあります。確かめてから続きを進めます。', code: 'RUN_NEEDS_RECONCILE' }
/** The run goes on from an answer, and the app that claims it would not hand the AI what came. */
const RUN_NEEDS_NEWER_APP = { error: 'この仕事の続きには、新しい ACB が必要です。ACB を新しくしてください', code: 'RUN_NEEDS_NEWER_APP' }
const RUN_WAITING = { error: '人の確認を待っています。「もう一度」を押すと AI が続きを進めます。', code: 'RUN_WAITING' }
/**
 * The emergency stop and runs with nobody present (agent-stop.md "Runs with no person present").
 * A claim is refused by the whole AI and by each kind an unattended run can reach — a plugin step's
 * files in its deliverable folder (`write`), `web_research` (`web`), outside services through
 * connectors and plugin operations (`mcp-external`). Not `command`: no unattended run has a shell
 * (ai-turns.md). A running run's token is refused by the whole AI only (`runStopped`).
 * 503: a released app reads a claim's 5xx as 「今は無理」 (claims.ts → `unavailable`, tried again
 * later), where a 4xx would mark the record taken at that version; a record call's 5xx is a tool failure.
 * The kinds are the one judgement's path `unattended-run` (shared/core/agent-stop.ts); a job's 「もう一度」 asks it too.
 */
export function unattendedRunStopped(stop: AgentStopPolicy): boolean {
  return aiStopCovers(stop, 'unattended-run')
}
export const AI_RUN_STOPPED = {
  error: '管理者が AI の利用を一時停止しています。再開されるまで AI の番は進みません。', code: 'AI_STOPPED',
}
/** A run stopped with a failure: neither held nor waiting for a reconciliation (`stoppedOn`). */
const STOPPED_STATES: readonly AiRunState[] = ['waiting_person', 'waiting_setup', 'retry_later']
const CONTROL = /[\u0000-\u001f\u007f]/ // eslint-disable-line no-control-regex

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const shortText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !CONTROL.test(v)

/** The request as one text (method, path, body with sorted keys): what a key is bound to. */
function requestText(method: string, path: string, body: unknown): string {
  const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v
  return `${method} ${path}\n${JSON.stringify(canonical(body) ?? null)}`
}

/**
 * Each kind of write a run makes by key, and whether it leaves ACB (a connected service, Google Drive). While one that
 * leaves waits for its answer, no other of its kind starts (`keyed`). A new kind does not compile until it is said here.
 */
const RUN_WRITE_LEAVES = {
  'plugin-operation': true, 'drive-put': true,
  decision: false, 'record-create': false, 'plugin-create': false, 'mail-draft': false, 'mail-draft-version': false, 'inbox-judgement': false, 'inbox-reply-check': false,
} as const satisfies Record<string, boolean>
type RunWriteKind = keyof typeof RUN_WRITE_LEAVES

/** What an answer made (`ref`) and whether it is known to have had an effect. */
function outcomeOf(answer: KeyedAnswer): { state: 'done' | 'unknown' | 'none'; ref: { kind: string; id: string } | null } {
  if (answer.effect) return { state: answer.effect.state, ref: answer.effect.ref }
  if (answer.status >= 500) return { state: 'unknown', ref: null }
  if (answer.status < 200 || answer.status >= 300) return { state: 'none', ref: null }
  const data = isObj(answer.body) && isObj(answer.body.data) ? answer.body.data : {}
  const idOf = (v: unknown) => (isObj(v) && typeof v.id === 'string' ? v.id : null)
  const op = idOf(data.operation)
  // An outside write (a plugin's, a Google Drive put): its stored word read by the one reading (send-outcome.ts) —
  // pending / sending is 分からない, never done (concept audit 12-21 §2-2).
  const put = isObj(data.drivePut) ? data.drivePut : null
  const written = op ? WriteEffect.ofSend(storedWriteOutcome('plugin-write', (data.operation as Record<string, unknown>).state), { kind: 'plugin-operation', id: op })
    : put && typeof put.id === 'string' ? WriteEffect.ofSend(storedWriteOutcome('drive-put', put.state), { kind: 'drive-put', id: put.id })
    : undefined
  if (written !== undefined) return written ? { state: written.state, ref: written.ref } : { state: 'none', ref: null }
  for (const [field, kind] of [['approval', 'approval'], ['draft', 'outbound'], ['record', 'record']] as const) {
    const id = idOf(data[field])
    if (id) return { state: 'done', ref: { kind, id } }
  }
  return { state: 'done', ref: null }
}

export function createAiRunService(deps: AiRunDeps) {
  const { companyData, clock, ids, transactions, subjects } = deps
  const repo = (companyId: string): AiRunRepository => companyData.forCompany(companyId).aiRuns
  const nowIso = (ms: number) => new Date(ms).toISOString()
  const waits = createRunWaits(deps)

  function view(r: AiRunRepository, run: AiRunRow, viewer?: Member): AiRunView {
    const operations = r.operations(run.id)
    // Shown to its member (every route of theirs): each operation's target only while they read it now (review #11).
    const refs = viewer ? runRefReader(viewer, companyData.forCompany(viewer.companyId), deps.concerned) : null
    return {
      // `recordId` is the contract's (released apps match on it): a record run's id, nothing for another kind.
      id: run.id, recordId: run.subject.kind === 'record' ? run.subject.id : '', subject: { kind: run.subject.kind, id: run.subject.id }, step: run.step, state: run.state, label: AI_RUN_STATE_LABELS[run.state], generation: run.generation,
      deviceId: run.deviceId, conversationId: run.conversationId, claimExpiresAt: run.claimExpiresAt,
      failure: run.failureClass ? { class: run.failureClass, code: run.failureCode } : null,
      retryAt: run.retryAt, attempts: run.attempts, pluginVersion: run.pluginVersion, stepsVersion: run.stepsVersion,
      procedure: parseAiRunProcedure(run.procedure),
      ...(run.revises ? { corrects: run.revises } : {}),
      needsPerson: AI_RUN_PERSON_STATES.includes(run.state),
      operations: operations.map(o => ({
        key: o.key, kind: o.kind, state: o.state, ref: o.refKind && o.refId && (!refs || refs.shows({ kind: o.refKind, id: o.refId })) ? { kind: o.refKind, id: o.refId } : null, updatedAt: o.updatedAt,
      })),
      createdAt: run.createdAt, updatedAt: run.updatedAt,
    }
  }

  /**
   * Which procedure a claim runs (records.md "Which procedure"): the step, the app build that
   * sent the claim (its X-ACB-Client-Version, kept only when it parses) and the plugins turned
   * on for the company now — read here, never taken from the app.
   */
  function procedureOf(companyId: string, step: string, appBuild: string | null | undefined, pin: PluginStepProcedurePin | null, job?: AiRunProcedure['job'], uses?: AiRunProcedure['uses']): AiRunProcedure {
    const plugins = companyData.forCompany(companyId).plugins.installs()
      .filter(i => i.enabled).map(i => ({ id: i.pluginId, version: i.version })).sort((a, b) => a.id.localeCompare(b.id))
    return { step, app: parseClientVersion(appBuild)?.raw.slice(0, 120) ?? null, plugins, ...(pin ? { pin } : {}), ...(job ? { job } : {}), ...(uses ? { uses } : {}) }
  }

  /** A subject's in-transaction refusal: thrown to roll the transaction back, then answered. */
  class SubjectRefused extends Error {
    constructor(readonly refusal: Refusal) { super('refused by the run subject'); this.name = 'SubjectRefused' }
  }
  function subjectRefusal<T>(work: () => Outcome<T>): Outcome<T> {
    try { return work() } catch (e) { if (e instanceof SubjectRefused) return e.refusal; throw e }
  }
  const liveRun = (run: AiRunRow) => ({ id: run.id, subject: run.subject, step: run.step, userId: run.userId, state: run.state })
  /** `RunSubjects.endsHere`; never a correction, which is over only once its AI said so: one cut off left its mail half corrected. */
  const endsHere = (member: Member, run: AiRunRow): boolean => !run.revises && subjects.endsHere?.(member, liveRun(run)) === true

  /** Whether the member reads this record now (a missing one: no) — every type by its own rule, approvals and drafts too. */
  function readsNow(member: Member): (recordId: string) => boolean {
    return runRefReader(member, companyData.forCompany(member.companyId), deps.concerned).readsRecord
  }

  /**
   * A record's run is shown to its member only while they read the record now (review #11): one they lost reading
   * is as if it did not exist in the list and the detail (its record, its consultation, its operations' targets).
   */
  function shownTo(member: Member, run: AiRunRow, reads = readsNow(member)): boolean {
    const recordId = repo(member.companyId).recordOf(run)
    return recordId === null || reads(recordId)
  }

  /**
   * Who may reach a run (クラウド実行 Level 1–3): a cloud job's run (the cloud step) and a run a cloud runner holds now (an
   * `auto` job's run it continues: its device is `cloud-…`) only the runner; every other run only the member. So a member's
   * session never renews, finishes or binds a token to the cloud's claim — not even with its generation, which they can read —
   * and the runner never reaches a PC's.
   */
  function reachableBy(run: AiRunRow, via: RunCaller): boolean {
    // A 任せた仕事's run is its cloud runner's only (its step says so after it closed, as a cloud job's does).
    const cloudsNow = run.step === JOB_CLOUD_STEP || run.step === WORK_CLOUD_RUN_STEP || isCloudDevice(run.deviceId)
    // A closed run of the PC's step (a continuation the runner finished — its device is cleared then): the runner still looks
    // it up after a finish whose answer was lost (only its own delivery's run: cloud-runs.ts), and nothing changes a closed run.
    if (via === 'cloud-runner' && run.step === JOB_PC_STEP && run.state === 'done') return true
    return cloudsNow === (via === 'cloud-runner')
  }

  /**
   * The member's own run (anyone else's, another company's or a missing one: the same 404). `via`: who calls — the member
   * (their session: their app, their screens) or their own cloud runner (クラウド実行 Level 1, its own route): `reachableBy`.
   */
  function ownRun(member: Member, runId: string, via: RunCaller = 'member'): { r: AiRunRepository; run: AiRunRow } | Refusal {
    const r = repo(member.companyId)
    const run = typeof runId === 'string' && runId.length <= 100 ? r.byId(runId) : null
    if (!run || run.userId !== member.userId) return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
    if (!reachableBy(run, via)) return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
    // A job occurrence's run the subject does not show the member (an event occurrence unless a PC's of
    // schema 3 whose record they read now — stage 4b-1, ⑥) is a missing run too: no get, renew, finish or token binding.
    // Without the subject's say (an older composition), every event occurrence's run stays hidden (4-0.1's rule).
    if (run.subject.kind === 'occurrence') {
      const hidden = subjects.hides ? subjects.hides(member, liveRun(run)) : companyData.forCompany(member.companyId).jobs.isHiddenOccurrence(run.subject.id)
      if (hidden) return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
    }
    // A record's run whose record the member no longer reads is a missing run on every route of theirs — get, renew,
    // finish, retry, reconcile, token binding — not only the reading ones (review #11; Codex round 1 on #1203).
    if (!shownTo(member, run)) return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
    return { r, run }
  }

  const unsettled = (ops: AiRunOperationRow[]) => ops.filter(o => o.state === 'unknown' || o.state === 'in_progress')

  /** Operations still in flight when a claim ends are unknown from now on (their answer may never come). */
  function inFlightToUnknown(r: AiRunRepository, run: AiRunRow, at: string): void {
    for (const o of r.operations(run.id)) if (o.state === 'in_progress') r.updateOperation(run.id, o.key, ['in_progress'], { state: 'unknown' }, at)
  }

  /** Store a move of the run (the machine's, shared/core/ai-run-machine.ts); false = someone changed it first. */
  function save(companyId: string, r: AiRunRepository, move: AiRunMove<AiRunRow>): boolean {
    if (!r.update(move)) return false
    // It left a stop by another way than what it waited for: nothing waits for that any more.
    if (move.before?.state === 'waiting_person') waits.left(companyId, move.after.id)
    return true
  }

  /** The claim is still held: running, at this generation, and its lease not run out (server time). */
  const held = heldAt

  /**
   * Fencing: a run-bound token's calls go through only while its generation is the run's, the run is claimed and its
   * lease has not run out — an expired step is not refused merely because nobody re-claimed it yet: another step of
   * the same record may already hold a live claim (`liveOtherStep` ignores expired ones).
   */
  function fence(companyId: string, userId: string, runId: string, generation: number): boolean {
    const run = repo(companyId).byId(runId)
    return run !== null && run.userId === userId && held(run, generation, clock.nowMs())
  }

  function claimStopped(member: Member): Refusal | null {
    if (!unattendedRunStopped(deps.aiStops(member))) return null
    return refuse('unavailable', AI_RUN_STOPPED.error, { code: AI_RUN_STOPPED.code })
  }

  function generationOf(body: unknown): number | null {
    const g = isObj(body) ? body.generation : undefined
    return typeof g === 'number' && Number.isInteger(g) && g >= 1 ? g : null
  }

  /**
   * A state change of the run, in the same synchronous stretch (or transaction) as the change itself
   * (`ai_run_events`): short codes only.
   */
  function event(r: AiRunRepository, run: AiRunRow, e: Pick<AiRunEventRow, 'event' | 'code'> & { stateAfter?: AiRunRow['state'] | null }, at: string): void {
    r.appendEvent({ runId: run.id, event: e.event, generation: run.generation, stateAfter: e.stateAfter === undefined ? run.state : e.stateAfter, code: e.code, at })
  }

  /**
   * The emergency stop refused something of this run: kept once per generation, not once per call — the app
   * asks again every pass (claims) and on every tool call (tokens), so a long stop would grow the table.
   */
  function stoppedOnce(r: AiRunRepository, run: AiRunRow, at: string): void {
    const last = r.lastEvent(run.id)
    if (last?.event === 'refused_stopped' && last.generation === run.generation) return
    event(r, run, { event: 'refused_stopped', code: AI_RUN_STOPPED.code, stateAfter: null }, at)
  }

  /**
   * The claim of one subject's step (a record's, or a job occurrence's): one app instance wins; a re-claim
   * raises the generation. Refused (503 `AI_STOPPED`) while the emergency stop covers the member
   * (`aiStopCovers` path `unattended-run`), before anything is read; whose turn it is and what it is pinned to is the
   * subject's (`subjects.resolve`), and the subject takes the run in the same transaction (`claimed`).
   */
  async function claimSubject(
    member: Member, subject: RunSubject, step: string, deviceId: string, conversationId: string, appBuild: string | null | undefined,
    reported: { pluginVersion: string | null; stepsVersion: string | null },
    corrects: Corrects | null = null,
    /** The app says it hands the AI what a run waited for (`continues`). */
    handsOn = false,
  ): Promise<Outcome<AiRunClaimed>> {
    // Before the turn check and the pin: a stopped AI's claim reads no record, makes and pins nothing.
    const stopped = claimStopped(member)
    if (stopped) {
      // The member's own open run of that step, if one waits to be resumed, keeps that it was refused.
      const r = repo(member.companyId)
      const waiting = r.openRun(subject, step)
      if (waiting && waiting.userId === member.userId) stoppedOnce(r, waiting, clock.now())
      return stopped
    }
    // Whose turn, and the procedure the work runs (pinned at its first run; the operator's stop refuses there).
    // A core step answers at once: its turn check and the write below stay in one synchronous stretch, as before.
    const answer = subjects.resolve(member, subject, step)
    const resolved = answer instanceof Promise ? await answer : answer
    if (!resolved.ok) return resolved
    const { pin, job, uses } = resolved.value

    const r = repo(member.companyId)
    const nowMs = clock.nowMs()
    const at = nowIso(nowMs)
    const expires = nowIso(nowMs + AI_RUN_CLAIM_TTL_MS)
    const versions = { ...reported, procedure: JSON.stringify(procedureOf(member.companyId, step, appBuild, pin, job, uses)) }
    // Only to an app that hands on what comes of one.
    const asks = (run: AiRunRow) => { const n = handsOn ? deps.questionsLeft?.(member.companyId, run) ?? 0 : 0; return n > 0 ? { questionsLeft: n } : {} }
    const taken = (run: AiRunRow) => {
      const refused = subjects.claimed?.(member, liveRun(run), subject) ?? null
      if (refused) throw new SubjectRefused(refused)
    }
    return subjectRefusal(() => transactions.run((): Outcome<AiRunClaimed> => {
      // The subject's own check first, before any run is looked at or changed (outside-works.md "The handover": a member
      // who lost the race to take a work learns nothing of the winner's run and changes nothing).
      const before = subjects.claiming?.(member, subject) ?? null
      if (before) return before as Outcome<AiRunClaimed>
      // One run per record (ai-turns.md "One claim per record"): another step's live claim on the same
      // record — a core step and a business plugin's, say — refuses this one. The answer names neither
      // that run nor its step (it may be another member's).
      if (r.liveOtherStep(subject, step, at)) return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
      let open = r.openRun(subject, step)
      if (corrects) {
        // The correction there is of this set (it goes on, or is over); else only one that starts beside nothing: no
        // other open run of the step, no press of the set under way, nothing of it on its way outside.
        const mine = r.correctionOf(corrects.runId)
        if (mine ? mine.closedAt !== null : r.press(corrects.runId)?.state === 'pressing' && r.press(corrects.runId)!.leaseUntil >= at) {
          return mine ? refuse('conflict', SET_CORRECTED.error, { code: SET_CORRECTED.code }) : refuse('conflict', SET_SENDING.error, { code: SET_SENDING.code })
        }
        if (open && open.id !== mine?.id) return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
        const refused = mine ? null : corrects.leaving()
        if (refused) return refused
      } else if (open?.revises) {
        // The step's own turn came again (a later meeting's) while a correction is open: one someone is on goes first; one
        // left where it stopped ends there, so that it never holds the new work up.
        if (claimedAt(open, nowMs)) return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
        inFlightToUnknown(r, open, at)
        if (unsettled(r.operations(open.id)).length > 0) return refuse('conflict', RUN_NEEDS_RECONCILE.error, { code: RUN_NEEDS_RECONCILE.code, run: view(r, open, member) })
        if (!endCorrection(member.companyId, r, open, at, 'NEW_TURN')) return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
        open = null
      }
      if (!open) {
        const move = startRun<AiRunRow>({ ...(corrects ? { revises: corrects.runId } : {}), id: ids.newId(), subject, step, userId: member.userId, conversationId, ...versions, createdAt: at }, { deviceId, expiresAt: expires }, at)
        r.insert(move)
        const run = move.after
        event(r, run, { event: 'claimed', code: null }, at)
        taken(run)
        return ok({ run: view(r, run, member), created: true, ...asks(run) })
      }
      // A run that waited goes on with what came, or not at all: an app that would not hand it to the AI does not take it.
      // So does one whose answer came when it waited no more: it is kept for this turn.
      const came = handsOn ? null : deps.continuationOf?.(member, open.id)
      if (!handsOn && (waits.hasGoneOn(member.companyId, open.id) || (came && came.answers.length + came.withheld > 0))) return refuse('conflict', RUN_NEEDS_NEWER_APP.error, { code: RUN_NEEDS_NEWER_APP.code })
      // Stopped for another member who took back what it waited for: the one who takes the work up now is not held by that.
      if (open.userId !== member.userId) open = waits.passOn(member.companyId, open.id) ?? open
      // An operation in flight counts as unsettled: taking the run over makes it unknown (below).
      const next = nextRun(open, { kind: 'claim', deviceId, nowMs, at, expiresAt: expires, unsettled: unsettled(r.operations(open.id)).length > 0, take: { userId: member.userId, conversationId, ...versions } })
      if (!next.ok) {
        switch (next.refused) {
          case 'needs_reconcile': return refuse('conflict', RUN_NEEDS_RECONCILE.error, { code: RUN_NEEDS_RECONCILE.code, run: view(r, open, member) })
          case 'waiting': return refuse('conflict', RUN_WAITING.error, { code: RUN_WAITING.code, run: view(r, open, member) })
          case 'claimed':
          case 'superseded':
          case 'done':
          case 'unchanged': return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code, run: view(r, open, member) })
        }
      }
      // Taking it over: whatever the previous holder had in flight is unknown, and blocks resuming.
      inFlightToUnknown(r, open, at)
      const run = next.move.after
      if (run.state === 'waiting_reconcile') {
        if (save(member.companyId, r, next.move)) event(r, run, { event: 'claimed', code: 'RESULT_UNKNOWN' }, at)
        return refuse('conflict', RUN_NEEDS_RECONCILE.error, { code: RUN_NEEDS_RECONCILE.code, run: view(r, run, member) })
      }
      if (!save(member.companyId, r, next.move)) return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
      event(r, run, { event: 'claimed', code: null }, at)
      taken(run)
      // At every claim until the run is done, not once: an app that stopped right after claiming gets it again. Also of a
      // question given up on (no answer came of it): an app that hands nothing on may take that run, as before.
      const continues = handsOn ? deps.continuationOf?.(member, run.id) : null
      return ok({ run: view(r, run, member), created: false, ...(continues ? { continues } : {}), ...asks(run) })
    }))
  }

  /**
   * Ends a correction where it is, before the AI finished it (［やめる］, or the step's new turn): the run is closed — its
   * holder's later calls are refused — and it is always said that some of it may not be corrected. In the caller's transaction.
   */
  function endCorrection(companyId: string, r: AiRunRepository, run: AiRunRow, at: string, code: string): AiRunRow | null {
    const closed = nextRun(run, { kind: 'closed', at })
    if (!closed.ok || !save(companyId, r, closed.move)) return null
    r.setCorrectionLeft(run.id, storedCorrectionLeft({ stopped: true, lines: [] }))
    event(r, closed.move.after, { event: 'finished', code }, at)
    return closed.move.after
  }

  /**
   * A scheduled job's run may go on after a reconciliation only while its occurrence is `running` (stage 4b-0.5, owner memo
   * 「段4b 設計メモ」 §4-1): one held, needing a person, expired — or not there for this build — stays stopped; only the
   * occurrence's 「もう一度」 (or nothing, for a held one) runs it again. Any other run: as before.
   */
  function mayGoOn(companyId: string, run: AiRunRow): boolean {
    return run.subject.kind !== 'occurrence' || companyData.forCompany(companyId).jobs.occurrence(run.subject.id)?.state === 'running'
  }

  /** A person says whether an operation of unknown result happened; with nothing unknown left, a run waiting for it is `open` (`mayGoOn`). */
  function reconcileRun(companyId: string, r: AiRunRepository, run: AiRunRow, key: string, done: boolean, byUserId: string, viewer?: Member, seen?: string): Outcome<{ run: AiRunView }> {
    const op = OPERATION_KEY_RE.test(key) ? r.operation(run.id, key) : null
    if (!op) return refuse('not-found', '操作が見つかりません', { code: 'OPERATION_NOT_FOUND' })
    if (seen !== undefined && op.updatedAt !== seen) return refuse('conflict', OPERATION_CHANGED.error, { code: OPERATION_CHANGED.code })
    const at = clock.now()
    return transactions.run((): Outcome<{ run: AiRunView }> => {
      if (!r.updateOperation(run.id, key, ['unknown'], { state: done ? 'done' : 'not_done', reconciledBy: byUserId }, at)) {
        return refuse('conflict', 'この操作は結果の確かめを待っていません', { code: 'OPERATION_NOT_UNKNOWN' })
      }
      let current = run
      const next = run.state === 'waiting_reconcile'
        ? nextRun(run, { kind: 'reconciled', at, unsettled: unsettled(r.operations(run.id)).length > 0, mayGoOn: mayGoOn(companyId, run) })
        : null
      if (next?.ok && save(companyId, r, next.move)) current = next.move.after
      event(r, current, { event: 'reconciled', code: done ? 'DONE' : 'NOT_DONE' }, at)
      return ok({ run: view(r, current, viewer) })
    })
  }

  return {
    /** A run that waits (services/run-waits.ts): the same runs, so the same rules hold them. */
    waits,

    /**
     * POST …/ai-run-claims — one app instance wins; a re-claim raises the generation.
     * Whether the step is the member's 「AI の番」 and what it is pinned to is the subject's
     * (`subjects.resolve`: a core step, or a business plugin's step `<pluginId>__<step>` at its
     * state, running the procedure its work is pinned to).
     * Refused (503 `AI_STOPPED`) while the emergency stop covers the member (`aiStopCovers` path `unattended-run`).
     */
    async claim(member: Member, body: unknown, appBuild?: string | null): Promise<Outcome<AiRunClaimed>> {
      if (!isObj(body)) return refuse('bad-request', 'Body must be a JSON object')
      const { recordId, step, deviceId, conversationId, pluginVersion, stepsVersion } = body
      if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return refuse('bad-request', 'recordId is a record id')
      if (typeof step !== 'string' || !AI_RUN_STEP_RE.test(step)) return refuse('bad-request', 'step is a short name')
      if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) return refuse('bad-request', 'deviceId is 8–100 letters, digits, _ or -')
      if (!shortText(conversationId, 200)) return refuse('bad-request', 'conversationId is required (1–200 characters)')
      for (const v of [pluginVersion, stepsVersion]) {
        if (v !== undefined && !shortText(v, 60)) return refuse('bad-request', 'pluginVersion / stepsVersion are short texts')
      }
      // The claim of the app's 「AI の番」 is always a record's (B PR 2): the body's shape never changes.
      return claimSubject(member, { kind: 'record', id: recordId }, step, deviceId, conversationId as string, appBuild, {
        pluginVersion: (pluginVersion as string | undefined) ?? null, stepsVersion: (stepsVersion as string | undefined) ?? null,
      }, null, body.continues === true)
    },

    /**
     * 「直す」 (services/prepared-press.ts `startCorrection`, which judged the set): a run of the same step that corrects what
     * the member's own finished run prepared — or goes on with the correction of it that is open. Everything a claim checks
     * (the stop, the claim held by one app, the step still there and theirs) but the record's state, which went on.
     * `leaving`: asked in the claim's transaction before a new one is made (nothing of the set on its way outside).
     */
    async claimCorrection(member: Member, runId: string, body: unknown, leaving: () => Refusal | null, appBuild?: string | null): Promise<Outcome<AiRunClaimed>> {
      const own = ownRun(member, runId)
      if ('ok' in own) return own
      if (own.run.subject.kind !== 'record') return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
      if (own.run.state !== 'done') return refuse('conflict', RUN_WAITING.error, { code: 'PREPARE_NOT_DONE' })
      if (!isObj(body)) return refuse('bad-request', 'Body must be a JSON object')
      if (typeof body.deviceId !== 'string' || !DEVICE_ID_RE.test(body.deviceId) || isCloudDevice(body.deviceId)) return refuse('bad-request', 'deviceId is 8–100 letters, digits, _ or -')
      if (!shortText(body.conversationId, 200)) return refuse('bad-request', 'conversationId is required (1–200 characters)')
      return claimSubject(member, { kind: 'record', id: own.run.subject.id, correcting: true }, own.run.step, body.deviceId, body.conversationId, appBuild,
        { pluginVersion: null, stepsVersion: null }, { runId, leaving })
    },

    /**
     * ［やめる］ of a correction: it ends where it is, and its set — what it corrected with everything it did not touch — is
     * what there is to press, always with 「途中で止めました…」 (`endCorrection`). Refused while a write of it waits for its
     * answer or has an unknown one: a set is never pressed over a write nobody knows the end of.
     */
    stopCorrection(member: Member, runId: string): Outcome<{ run: AiRunView }> {
      const own = ownRun(member, runId)
      if ('ok' in own) return own
      const { r } = own
      const stopped = transactions.run((): Outcome<{ run: AiRunView }> => {
        const run = r.byId(runId)
        if (!run?.revises) return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
        if (run.state === 'done') return refuse('conflict', 'この実行はもう終わっています', { code: 'RUN_DONE' })
        const nowMs = clock.nowMs()
        const at = nowIso(nowMs)
        if (claimedAt(run, nowMs) && r.operations(run.id).some(o => o.state === 'in_progress')) return refuse('conflict', 'いま書き込んでいます。少し待ってから、もう一度押してください', { code: 'OPERATION_IN_PROGRESS' })
        inFlightToUnknown(r, run, at)
        if (unsettled(r.operations(run.id)).length > 0) return refuse('conflict', RUN_NEEDS_RECONCILE.error, { code: RUN_NEEDS_RECONCILE.code, run: view(r, run, member) })
        const ended = endCorrection(member.companyId, r, run, at, 'STOPPED_BY_PERSON')
        return ended ? ok({ run: view(r, ended, member) }) : refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
      })
      if (stopped.ok) {
        try { subjects.afterDone(member, { id: own.run.id, subject: own.run.subject, step: own.run.step, createdAt: own.run.createdAt, corrects: true }) } catch { /* the app's next look */ }
      }
      return stopped
    },

    /**
     * POST …/job-run-claims { occurrenceId, deviceId, conversationId, checks } (B PR 5a): the responsible person's
     * app claims a PC job's occurrence — the same run core as a record's claim (the emergency stop's 503 first,
     * generations, one open run per subject, fencing), with step `job-procedure`. Whether it is theirs to run
     * now is the occurrence's resolver (services/job-runs.ts), which also refuses one whose check kind is not
     * among `checks` (B PR 5a-2: what this app can run; absent = none), and one whose kind is not among `kinds`
     * (stage 4-0: the occurrence kinds this app runs; absent = `time` only, every app before it).
     */
    async claimOccurrence(member: Member, body: unknown, appBuild?: string | null): Promise<Outcome<AiRunClaimed>> {
      if (!isObj(body)) return refuse('bad-request', 'Body must be a JSON object')
      const { occurrenceId, deviceId, conversationId, checks, checkedCommit } = body
      if (!Object.keys(body).every(k => ['occurrenceId', 'deviceId', 'conversationId', 'checks', 'checkedCommit', 'kinds'].includes(k))) return refuse('bad-request', 'Body is { occurrenceId, deviceId, conversationId, checks, checkedCommit?, kinds? }')
      const kinds = parseJobOccurrenceKinds(body.kinds)
      if (kinds === null) return refuse('bad-request', 'kinds is a list of occurrence kinds')
      if (checkedCommit !== undefined && (typeof checkedCommit !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(checkedCommit))) return refuse('bad-request', 'checkedCommit is a commit id')
      if (!isOccurrenceId(occurrenceId)) return refuse('bad-request', 'occurrenceId is an occurrence id')
      if (checks !== undefined && (!Array.isArray(checks) || checks.length > 10 || !checks.every(k => typeof k === 'string' && /^[a-z_]{1,40}$/.test(k)))) return refuse('bad-request', 'checks is a list of check kinds')
      if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) return refuse('bad-request', 'deviceId is 8–100 letters, digits, _ or -')
      // A cloud runner's device is the runner's alone (クラウド実行 Level 2–3): a PC naming one would make its run the runner's.
      if (isCloudDevice(deviceId)) return refuse('bad-request', 'deviceId is not a cloud runner\'s')
      if (!shortText(conversationId, 200)) return refuse('bad-request', 'conversationId is required (1–200 characters)')
      return claimSubject(member, { kind: 'occurrence', id: occurrenceId, checks: (checks as string[] | undefined) ?? [], kinds, ...(typeof checkedCommit === 'string' ? { checkedCommit } : {}) }, JOB_PC_STEP, deviceId, conversationId, appBuild, { pluginVersion: null, stepsVersion: null })
    },

    /**
     * The member's own cloud runner claims a cloud job's occurrence (クラウド実行 Level 1; services/jobs/cloud-runs.ts, which
     * resolved the member and the occurrence from the delivery — never from what the runner sent): the same run core as the
     * PC's claim (the stop first, generations, one open run, the occurrence's resolver with every check of the PC's claim), with
     * the cloud step. Its device is the runner (`cloud-<runner id>`).
     */
    async claimCloud(member: Member, occurrenceId: string, runnerId: string, continuing = false): Promise<Outcome<AiRunClaimed>> {
      if (!isOccurrenceId(occurrenceId) || !DEVICE_ID_RE.test(`cloud-${runnerId}`)) return refuse('bad-request', 'not a cloud delivery')
      // A continuation (クラウド実行 Level 2–3) takes the `auto` job's run that is there, under the PC's step: the same run, its
      // generation raised by this claim (so every older generation's write is refused), its approved minutes unchanged.
      const subject = { kind: 'occurrence' as const, id: occurrenceId, checks: ['new_meetings'], kinds: ['time'], ...(continuing ? { continuing: true } : {}) }
      return claimSubject(member, subject, continuing ? JOB_PC_STEP : JOB_CLOUD_STEP, `cloud-${runnerId}`, `cloud-${runnerId}`, null, { pluginVersion: null, stepsVersion: null })
    },

    /**
     * The member's own cloud runner claims a 任せた仕事's run (概念の棚卸し 12-21 2-1; services/jobs/cloud-runs.ts, which resolved
     * the member and the work from the delivery — never from what the runner sent): the same run core as every claim (the stop
     * first, generations, one open run per work, fencing); whether the work may run now and the work's own move are its subject's
     * (services/works `runSubjects`). Its device is the runner (`cloud-<runner id>`).
     */
    async claimCloudWork(member: Member, workId: string, runnerId: string): Promise<Outcome<AiRunClaimed>> {
      if (!/^wk_[0-9a-f]{32}$/.test(workId) || !DEVICE_ID_RE.test(`cloud-${runnerId}`)) return refuse('bad-request', 'not a cloud delivery')
      return claimSubject(member, { kind: 'work', id: workId }, WORK_CLOUD_RUN_STEP, `cloud-${runnerId}`, `cloud-${runnerId}`, null, { pluginVersion: null, stepsVersion: null })
    },

    /**
     * The subject ended for good (a 任せた仕事 its requester stopped): its open run is closed, whoever holds it, so the holder's
     * later calls are refused (fencing) and no open run is left behind. In the caller's transaction; nothing open: nothing done.
     */
    endOf(companyId: string, subject: RunSubject, step: string, code: string): void {
      const r = repo(companyId)
      const run = r.openRun(subject, step)
      if (!run) return
      const at = clock.now()
      const closed = nextRun(run, { kind: 'closed', at })
      if (!closed.ok || !save(companyId, r, closed.move)) throw new Error('ai run: the run moved while its subject ended')
      event(r, closed.move.after, { event: 'finished', code }, at)
    },

    /**
     * The holder hands its `auto` job's run over to the cloud (クラウド実行 Level 2, services/jobs/cloud-handover.ts): only the
     * member's own run, held at `generation` by their PC; in one transaction the run returns its lease (`hand_over`) and
     * `reserve` makes the continuation's delivery — a refusal from it rolls both back (the PC's run goes on, nothing changed).
     * Something in flight outside: the run waits for a person's reconciliation instead (409 `RUN_NEEDS_RECONCILE`).
     */
    handOver(member: Member, runId: string, body: unknown, reserve: (run: AiRunRow, at: string) => Refusal | null, via: RunCaller = 'member', code = 'HANDED_TO_CLOUD'): Outcome<{ run: AiRunView }> {
      const own = ownRun(member, runId, via)
      if ('ok' in own) return own
      const generation = generationOf(body)
      if (generation === null) return refuse('bad-request', 'generation is a whole number ≥ 1')
      const r = own.r
      return subjectRefusal(() => transactions.run((): Outcome<{ run: AiRunView }> => {
        const run = r.byId(runId)
        if (!run || !reachableBy(run, via)) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
        const nowMs = clock.nowMs()
        const at = nowIso(nowMs)
        const ops = r.operations(run.id)
        const next = nextRun(run, { kind: 'hand_over', generation, nowMs, at, unsettled: unsettled(ops).length > 0 })
        if (!next.ok) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
        if (next.move.after.state === 'waiting_reconcile') {
          inFlightToUnknown(r, run, at)
          if (!save(member.companyId, r, next.move)) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
          event(r, next.move.after, { event: 'finished', code: 'RESULT_UNKNOWN' }, at)
          return refuse('conflict', RUN_NEEDS_RECONCILE.error, { code: RUN_NEEDS_RECONCILE.code, run: view(r, next.move.after, member) })
        }
        if (!save(member.companyId, r, next.move)) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
        event(r, next.move.after, { event: 'given_back', code }, at)
        const refused = reserve(next.move.after, at)
        if (refused) throw new SubjectRefused(refused)
        return ok({ run: view(r, next.move.after, member) })
      }))
    },

    /**
     * POST /outside-work-claims { workId, deviceId, conversationId } — the responsible member's app claims an outside work's run
     * (outside-works.md "The responsible member's PC"); whose turn it is and what the run may reach are the work's subject.
     */
    async claimOutsideWork(member: Member, body: unknown, appBuild?: string | null): Promise<Outcome<AiRunClaimed>> {
      if (!isObj(body)) return refuse('bad-request', 'Body must be a JSON object')
      if (!Object.keys(body).every(k => ['workId', 'deviceId', 'conversationId'].includes(k))) return refuse('bad-request', 'Body is { workId, deviceId, conversationId }')
      const { workId, deviceId, conversationId } = body
      if (typeof workId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(workId)) return refuse('bad-request', 'workId is a work id')
      if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) return refuse('bad-request', 'deviceId is 8–100 letters, digits, _ or -')
      if (!shortText(conversationId, 200)) return refuse('bad-request', 'conversationId is required (1–200 characters)')
      return claimSubject(member, { kind: 'outside-work', id: workId }, OUTSIDE_WORK_RUN_STEP, deviceId, conversationId, appBuild, { pluginVersion: null, stepsVersion: null })
    },

    /** A run of a plugin step's arrival (services/plugins/step-arrivals.ts `claim`): whose turn it is is that subject's. */
    async claimArrival(member: Member, asked: { arrivalId: string; step: string; deviceId: unknown; conversationId: unknown; continues: boolean }, appBuild?: string | null): Promise<Outcome<AiRunClaimed>> {
      const { deviceId, conversationId } = asked
      if (typeof deviceId !== 'string' || !DEVICE_ID_RE.test(deviceId)) return refuse('bad-request', 'deviceId is 8–100 letters, digits, _ or -')
      if (!shortText(conversationId, 200)) return refuse('bad-request', 'conversationId is required (1–200 characters)')
      return claimSubject(member, { kind: 'step-arrival', id: asked.arrivalId }, asked.step, deviceId, conversationId, appBuild, { pluginVersion: null, stepsVersion: null }, null, asked.continues)
    },

    /** POST …/ai-runs/:runId/renew { generation } — the holder extends its claim. */
    renew(member: Member, runId: string, body: unknown, via: RunCaller = 'member'): Outcome<{ run: AiRunView }> {
      const own = ownRun(member, runId, via)
      if ('ok' in own) return own
      const generation = generationOf(body)
      if (generation === null) return refuse('bad-request', 'generation is a whole number ≥ 1')
      const { r, run } = own
      // A lease that ran out is not extended: meanwhile another step of the record may have claimed it (the app
      // stops this run on the 409; claiming again raises the generation).
      const at = clock.nowMs()
      if (!held(run, generation, at)) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
      // The subject's conditions at every renew (stage 4b-1: a PC event job's run whose record no longer asks for it — the
      // subject ends the run itself, so the renew is refused and the app stops its AI).
      const refused = subjects.renewRefusal?.(member, liveRun(run)) ?? null
      if (refused) return refused
      // Not refused while stopped: the run's token is (`runStopped`). A lease left to run out would let another
      // PC or step claim the record the moment the stop is released, while this PC still holds the run.
      const next = nextRun(run, { kind: 'renew', generation, nowMs: at, at: nowIso(at), expiresAt: nowIso(at + AI_RUN_CLAIM_TTL_MS) })
      if (!next.ok || !save(member.companyId, r, next.move)) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
      return ok({ run: view(r, next.move.after, member) })
    },

    /** POST …/ai-runs/:runId/finish — done, or failed with a class that decides where it goes. */
    finish(member: Member, runId: string, body: unknown, via: RunCaller = 'member'): Outcome<{ run: AiRunView }> {
      const own = ownRun(member, runId, via)
      if ('ok' in own) return own
      const generation = generationOf(body)
      if (generation === null) return refuse('bad-request', 'generation is a whole number ≥ 1')
      const b = body as Record<string, unknown>
      if (b.outcome !== 'done' && b.outcome !== 'failed') return refuse('bad-request', 'outcome is done or failed')
      let cls: AiRunFailureClass | null = null
      let code: string | null = null
      if (b.outcome === 'failed') {
        const f = b.failure
        if (!isObj(f) || !AI_RUN_FAILURE_CLASSES.includes(f.class as AiRunFailureClass)) {
          return refuse('bad-request', `failure.class is one of ${AI_RUN_FAILURE_CLASSES.join(', ')}`)
        }
        if (f.code !== undefined && (typeof f.code !== 'string' || !FAILURE_CODE_RE.test(f.code))) return refuse('bad-request', 'failure.code is a short code (A-Z, 0-9, _)')
        cls = f.class as AiRunFailureClass
        code = (f.code as string | undefined) ?? null
      }
      const { r, run } = own
      // The app goes by the record having moved. Judged here, so that apps from before such steps end them too.
      if (code !== null && TURN_STOPPED_CODES.includes(code) && endsHere(member, run)) cls = code = null
      // What a PC job's run hands back (B PR 5a) is for that kind of run only.
      // What the AI could not correct (「直っていない所」): a correction's done finish only, and never cut to fit.
      const left = b.left === undefined ? [] : parseCorrectionLines(b.left)
      if (left === null || (b.left !== undefined && (!run.revises || cls !== null))) return refuse('bad-request', `left is up to ${CORRECTION_LEFT_MAX} lines of a correction, each up to ${CORRECTION_LEFT_LINE_MAX} characters`)
      if (b.jobResult !== undefined && run.subject.kind === 'record') return refuse('bad-request', 'jobResult is for a job’s run only')
      // Only while the claim is held — its lease too, even when nobody claimed the run again (Codex on #1311): a late
      // finish changes nothing and the run stays as its expiry left it, for the next claim (or a job's clock) to take over.
      // One moment for the check and the move (the machine asks held again with it: no window between the two).
      const nowMs = clock.nowMs()
      if (!held(run, generation, nowMs)) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
      // The subject may refuse it first (a PC job's run past its approved minutes: it ends the run itself).
      const before = subjects.beforeFinish?.(member, liveRun(run), b) ?? null
      if (before) return before
      const at = nowIso(nowMs)
      const finished = subjectRefusal(() => transactions.run((): Outcome<{ run: AiRunView }> => {
        inFlightToUnknown(r, run, at)
        // Where it goes is the machine's: done, the failure's own place, or waiting for a reconciliation when an outside
        // result is unknown, whatever the app says.
        const moved = nextRun(run, { kind: 'finish', generation, nowMs, at, failure: cls === null ? null : { class: cls, code }, unsettled: unsettled(r.operations(run.id)).length > 0 })
        if (!moved.ok || !save(member.companyId, r, moved.move)) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
        const next = moved.move.after
        event(r, next, { event: 'finished', code: next.failureCode }, at)
        if (run.revises && next.state === 'done') r.setCorrectionLeft(run.id, storedCorrectionLeft({ stopped: false, lines: left }))
        // The subject's part, all or nothing with the finish (a job's occurrence and its one やること).
        const refused = subjects.finishing?.(member, liveRun(next), b) ?? null
        if (refused) throw new SubjectRefused(refused)
        return ok({ run: view(r, next, member) })
      }))
      if (finished.ok && finished.value.run.state === 'done') {
        try { subjects.afterDone(member, { id: run.id, subject: run.subject, step: run.step, createdAt: run.createdAt, ...(run.revises ? { corrects: true as const } : {}) }) } catch { /* asked again by the next meeting */ }
      }
      if (finished.ok && cls !== null) {
        try { subjects.afterFailed(member, { id: run.id, subject: run.subject, step: run.step, createdAt: run.createdAt, state: finished.value.run.state }) } catch { /* the 30-minute rule catches up */ }
      }
      return finished
    },

    /** POST …/ai-runs/:runId/retry — 「もう一度」: a person gives a stopped run back to the AI. */
    retry(member: Member, runId: string): Outcome<{ run: AiRunView }> {
      const own = ownRun(member, runId)
      if ('ok' in own) return own
      const { r, run } = own
      // A job occurrence's run is retried on its occurrence only (stage 4b-1, owner memo 「段4b 設計メモ」 §4-3 / D11:
      // `POST /jobs/:jobId/occurrences/:id/retry`, who may press it and when are that route's): a missing run here.
      // An outside work's run likewise: its work is looked at and closed on the work (outside-works.md).
      // An arrival that stopped is over: its person was told, and goes on by hand.
      if (run.subject.kind === 'occurrence' || run.subject.kind === 'outside-work' || run.subject.kind === 'step-arrival') return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
      const nowMs = clock.nowMs()
      // What a person's 「もう一度」 leaves: claimable, the failure forgotten; the run's operations (idempotency keys) stay.
      const moved = nextRun(run, { kind: 'give_back', nowMs, at: nowIso(nowMs), unsettled: unsettled(r.operations(run.id)).length > 0 })
      if (!moved.ok) {
        switch (moved.refused) {
          case 'done': return refuse('conflict', 'この実行はもう終わっています', { code: 'RUN_DONE' })
          case 'unchanged': return ok({ run: view(r, run, member) })
          case 'needs_reconcile': return refuse('conflict', RUN_NEEDS_RECONCILE.error, { code: RUN_NEEDS_RECONCILE.code, run: view(r, run, member) })
          case 'claimed':
          case 'superseded':
          case 'waiting': return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
        }
      }
      const next = moved.move.after
      return transactions.run((): Outcome<{ run: AiRunView }> => {
        if (!save(member.companyId, r, moved.move)) return refuse('conflict', RUN_CLAIMED.error, { code: RUN_CLAIMED.code })
        event(r, next, { event: 'given_back', code: 'RETRY' }, next.updatedAt)
        return ok({ run: view(r, next, member) })
      })
    },

    /**
     * Whether an app holds the record's step now: its run `running` with a live lease (one whose lease ran
     * out is not held: its app stopped renewing it). The minutes' takeover (minutes.md "The organiser first")
     * never moves such a meeting to another reader.
     */
    claimedNow(companyId: string, recordId: string, step: string): boolean {
      const run = repo(companyId).openRun({ kind: 'record', id: recordId }, step)
      return !!run && claimedAt(run, clock.nowMs())
    },

    /** The AI's run of the step on this record stopped with a failure (not held, not waiting for a reconciliation). */
    stoppedOn(companyId: string, recordId: string, step: string): boolean {
      const run = repo(companyId).openRun({ kind: 'record', id: recordId }, step)
      return !!run && STOPPED_STATES.includes(run.state)
    },

    /**
     * A person asked for the record's step anew (［AI に読ませる］, minutes.md): that is the answer the
     * stopped run waits for, whoever's run it was (another attendee may press; `retry` is the run's
     * own member only). A run someone is on, or one with an unknown outside result, stays as it is.
     */
    askedAgain(companyId: string, recordId: string, step: string): void {
      const r = repo(companyId)
      const run = r.openRun({ kind: 'record', id: recordId }, step)
      if (!run || !this.stoppedOn(companyId, recordId, step)) return
      const moved = nextRun(run, { kind: 'asked_again', at: clock.now() })
      if (!moved.ok) return
      const next = moved.move.after
      transactions.run(() => { if (save(companyId, r, moved.move)) event(r, next, { event: 'given_back', code: 'ASKED_AGAIN' }, next.updatedAt) })
    },

    /**
     * POST …/ai-runs/:runId/operations/:key/reconcile { done, seen? } — a person says
     * whether an operation of unknown result happened (looked in the outside
     * system). done: the key answers as done from now on; not done: the key may
     * run again. With nothing unknown left, a run waiting for this may go on. `seen`: the operation's `updatedAt` as the
     * person's screen showed it — an answer about an earlier attempt is refused (absent from apps before it).
     */
    reconcile(member: Member, runId: string, key: string, body: unknown): Outcome<{ run: AiRunView }> {
      const own = ownRun(member, runId)
      if ('ok' in own) return own
      // A job occurrence's run is reconciled on its occurrence only (stage 4b-1, D11: who may say what happened is that
      // route's — the version's responsible person while they read its record, or an owner / admin who does): missing here.
      if (own.run.subject.kind === 'occurrence' || own.run.subject.kind === 'outside-work' || own.run.subject.kind === 'step-arrival') return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
      if (!isObj(body) || typeof body.done !== 'boolean') return refuse('bad-request', 'done is true or false')
      if (body.seen !== undefined && typeof body.seen !== 'string') return refuse('bad-request', 'seen is the operation\'s updatedAt')
      return reconcileRun(member.companyId, own.r, own.run, key, body.done, member.userId, member, body.seen)
    },

    /**
     * The same reconciliation for a run that is not the caller's own (B PR 5b: an owner / admin says, for a job's
     * occurrence they send back with 「もう一度」, whether its run's outside operation happened). Who may is the
     * calling service's rule (services/job-retry.ts); the run is found in the company's handle only.
     */
    reconcileFor(companyId: string, runId: string, key: string, done: boolean, byUserId: string): Outcome<{ run: AiRunView }> {
      const r = repo(companyId)
      const run = r.byId(runId)
      if (!run) return refuse('not-found', '操作が見つかりません', { code: 'OPERATION_NOT_FOUND' })
      return reconcileRun(companyId, r, run, key, done, byUserId)
    },

    /** GET …/ai-runs — the member's open runs of records only: the app's 「AI の番」 knows no other kind. */
    list(member: Member): Outcome<{ runs: AiRunView[] }> {
      const r = repo(member.companyId)
      const reads = readsNow(member)
      return ok({ runs: r.openOf(member.userId).filter(run => run.subject.kind === 'record' && shownTo(member, run, reads)).map(run => view(r, run, member)) })
    },

    get(member: Member, runId: string, via: RunCaller = 'member'): Outcome<{ run: AiRunView }> {
      const own = ownRun(member, runId, via)
      if ('ok' in own) return own
      return ok({ run: { ...view(own.r, own.run, member), ...(own.run.state === 'running' && endsHere(member, own.run) ? { endsHere: true as const } : {}) } })
    },

    /**
     * Binding a record token to a run (POST /me/record-tokens { run }): the
     * member's own run, claimed now at this generation, for this consultation.
     */
    bindable(member: Member, run: unknown, conversationId: string): Outcome<{ runId: string; generation: number }> {
      if (!isObj(run) || typeof run.id !== 'string') return refuse('bad-request', 'run is { id, generation }')
      const generation = generationOf(run)
      if (generation === null) return refuse('bad-request', 'run.generation is a whole number ≥ 1')
      const own = ownRun(member, run.id)
      if ('ok' in own) return own
      // A record token works on records: a record's run binds one, and of the other kinds only a run whose
      // every call the subject scopes (a PC job's, B PR 5a: `routeRefusal`); another is a missing run here.
      if (own.run.subject.kind !== 'record' && !subjects.bindsTokens?.(liveRun(own.run))) return refuse('not-found', RUN_NOT_FOUND.error, { code: RUN_NOT_FOUND.code })
      if (!held(own.run, generation, clock.nowMs()) || own.run.conversationId !== conversationId) {
        return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
      }
      return ok({ runId: own.run.id, generation })
    },

    fence,

    /**
     * The fence again at the moment of a write (records.md "Execution runs": "Fenced at the write"): called in the
     * same synchronous stretch as the write — inside its transaction, or right before an outside call leaves, after
     * every await — so a stop, a re-claim or a lease that ran out while the request awaited stops the write. The
     * token check (`authenticate`) ran before those awaits. 409 `RUN_SUPERSEDED` (the run moved on) or 403
     * `AI_STOPPED` (the whole AI stopped for the member, the company's stop included): both 4xx, so a keyed
     * operation is freed (nothing happened), never left `unknown`.
     */
    writeFence(member: Member, run: { id: string; generation: number }, writing?: RunWriting): Refusal | null {
      const row = repo(member.companyId).byId(run.id)
      if (!row || row.userId !== member.userId || !held(row, run.generation, clock.nowMs())) return refuse('conflict', RUN_SUPERSEDED.error, { code: RUN_SUPERSEDED.code })
      if (aiStopCovers(deps.aiStops(member), 'run-token')) return refuse('forbidden', AI_RUN_STOPPED.error, { code: AI_RUN_STOPPED.code })
      return subjects.writeRefusal?.(member, liveRun(row), writing) ?? null
    },

    /**
     * The whole AI is stopped for this member (the company's or theirs): a run-bound token reaches nothing
     * (record-ai-tokens). The run keeps that it was refused, once per generation (not once per call).
     */
    runStopped(member: Member, run?: { id: string; generation: number }): boolean {
      if (!aiStopCovers(deps.aiStops(member), 'run-token')) return false
      if (run) {
        const r = repo(member.companyId)
        const row = r.byId(run.id)
        if (row) stoppedOnce(r, row, clock.now())
      }
      return true
    },

    /**
     * The server's scope of a built-in step's token (ai-turns.md, `shared/core/ai-turn-routes.ts`):
     * a record token bound to a run of a built-in step may use only that step's routes; anything
     * else is 403 `NOT_IN_STEP` before the handler, whatever build the caller says it is
     * (X-ACB-Client-Version is the caller's own word and relaxes nothing). A business plugin's
     * step (the C4 gate) and a missing run (the token check fences it) are not decided here.
     */
    routeRefusal(member: Member, runId: string, route: string, params: Readonly<Record<string, string | undefined>>): Refusal | null {
      const run = repo(member.companyId).byId(runId)
      // Only a record's run is the built-in steps':
      // a run of any other kind reaches only what its subject allows now (a PC job's grant, checked at every
      // call, B PR 5a; any other: nothing), whatever build calls.
      if (run && run.userId === member.userId && run.subject.kind !== 'record') {
        return subjects.routeRefusal ? subjects.routeRefusal(member, liveRun(run), route, params) : notInStep()
      }
      if (!run || run.userId !== member.userId) return null
      return aiTurnRouteAllowed(run.step, route, params, run.subject.id) ? null : notInStep()
    },

    /** The records a live run of the member's is kept to (its subject's); null: all the member reads. */
    recordsWithin(member: Member, runId: string): ReadonlySet<string> | null {
      const run = repo(member.companyId).byId(runId)
      return run && run.userId === member.userId ? subjects.recordsWithin?.(member, liveRun(run)) ?? null : null
    },

    /**
     * An outside operation within a run, by its idempotency key (header
     * `Idempotency-Key`). Runs `exec` at most once per key with an effect:
     * a key already done answers what it made; one in flight or of unknown
     * result is refused; a refused request (no effect) frees the key.
     */
    async keyed(caller: RunBoundCaller, key: string | undefined, request: { method: string; path: string; body: unknown }, kind: RunWriteKind, exec: () => Promise<KeyedAnswer>): Promise<KeyedAnswer> {
      const refusal = (status: number, error: string, code: string): KeyedAnswer => ({ status, body: { error, code } })
      if (!key) return refusal(400, '実行の中の外への操作には Idempotency-Key が必要です', 'OPERATION_KEY_REQUIRED')
      if (!OPERATION_KEY_RE.test(key)) return refusal(400, 'Idempotency-Key is 1–100 letters, digits, . _ : -', 'OPERATION_KEY_INVALID')
      const fingerprint = deps.tokenDigest.digest(requestText(request.method, request.path, request.body))
      const r = repo(caller.companyId)
      const at = clock.now()
      // While another operation of this run has an unknown result, no new side effect starts (a replay of a done key
      // still answers): the AI redoing the same work with a slightly different request is a new key, and a second
      // send of what may already have happened must wait for a person's reconciliation (records.md "Execution runs").
      const otherUnknown = () => r.operations(caller.runId).some(o => o.state === 'unknown' && o.key !== key)
      // The same before the answer comes: a write that left ACB and is still waited for may turn out unknown, and the app
      // gives up waiting sooner than the server does. One inside ACB is not held up.
      const inFlight = () => RUN_WRITE_LEAVES[kind] && r.operations(caller.runId).some(o => o.state === 'in_progress' && o.kind === kind && o.key !== key)
      const WAIT_FOR_ANSWER = refusal(409, '前の書き込みの答えを待っています。答えが返ってから、もう一度してください。', 'OPERATION_IN_PROGRESS')
      const started = transactions.run((): KeyedAnswer | null => {
        if (!fence(caller.companyId, caller.userId, caller.runId, caller.generation)) return refusal(409, RUN_SUPERSEDED.error, RUN_SUPERSEDED.code)
        const existing = r.operation(caller.runId, key)
        if (existing) {
          if (existing.fingerprint !== fingerprint) return refusal(409, 'この Idempotency-Key は別の操作に使われています', 'OPERATION_KEY_REUSED')
          if (existing.state === 'done') {
            const ref = existing.refKind && existing.refId ? { kind: existing.refKind, id: existing.refId } : null
            // A replay runs no route, so it is authorized here, for the reader as they are now (second authorization
            // review #4): the record the request acts on and what it made, else the ordinary missing-record answer.
            const refs = runRefReader({ companyId: caller.companyId, userId: caller.userId, role: caller.role }, companyData.forCompany(caller.companyId), deps.concerned)
            if ((caller.target && !refs.readsRecord(caller.target)) || (ref && !refs.shows(ref))) {
              return refusal(404, RECORD_NOT_FOUND.error, RECORD_NOT_FOUND.code)
            }
            return { status: 200, body: { success: true, data: { replayed: true, operationKey: key, ref } } }
          }
          if (existing.state === 'in_progress') return refusal(409, 'この操作はまだ答えを待っています', 'OPERATION_IN_PROGRESS')
          if (existing.state === 'unknown') return refusal(409, RUN_NEEDS_RECONCILE.error, 'OPERATION_RESULT_UNKNOWN')
          if (otherUnknown()) return refusal(409, RUN_NEEDS_RECONCILE.error, RUN_NEEDS_RECONCILE.code)
          if (inFlight()) return WAIT_FOR_ANSWER
          // not_done (a person said it did not happen): it may run again.
          r.updateOperation(caller.runId, key, ['not_done'], { state: 'in_progress', generation: caller.generation, reconciledBy: null }, at)
          return null
        }
        if (otherUnknown()) return refusal(409, RUN_NEEDS_RECONCILE.error, RUN_NEEDS_RECONCILE.code)
        if (inFlight()) return WAIT_FOR_ANSWER
        const inserted = r.insertOperation({
          runId: caller.runId, key, fingerprint, kind, state: 'in_progress', generation: caller.generation, refKind: null, refId: null,
          status: null, reconciledBy: null, createdAt: at, updatedAt: at,
        })
        return inserted ? null : refusal(409, 'この操作はまだ答えを待っています', 'OPERATION_IN_PROGRESS')
      })
      if (started) return started
      let answer: KeyedAnswer
      try {
        answer = await exec()
      } catch (err) {
        // The effect may have happened before the failure (this attempt's key only: a later generation's is not ours).
        r.updateOperation(caller.runId, key, ['in_progress'], { state: 'unknown' }, clock.now(), caller.generation)
        throw err
      }
      const outcome = outcomeOf(answer)
      const done = clock.now()
      // A late answer also settles an operation a re-claim marked unknown — only while it is still this attempt's
      // (`caller.generation`): once a person said "not done" and a later generation sent the key again, that send's
      // own answer settles it, not this one (concept audit 12-21 §2-2).
      if (outcome.state === 'none') {
        if (!r.deleteOperation(caller.runId, key, 'in_progress', caller.generation)) r.updateOperation(caller.runId, key, ['unknown'], { state: 'not_done', status: answer.status }, done, caller.generation)
      } else {
        r.updateOperation(caller.runId, key, ['in_progress', 'unknown'], {
          state: outcome.state, status: answer.status, refKind: outcome.ref?.kind ?? null, refId: outcome.ref?.id ?? null,
        }, done, caller.generation)
      }
      return answer
    },
  }
}

export type AiRunService = ReturnType<typeof createAiRunService>
