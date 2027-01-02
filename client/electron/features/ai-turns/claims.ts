// 「AI の番」 run automatically (stage 2 S10, .claude/rules/ai-turns.md): main's
// part. The run is a hidden consultation in the main window; here main only
//   - claims the record before the AI starts: the type's first AI action
//     (its step's `claim`, ai-turn-steps/; meeting: start_reading) with a record token of that consultation, at the
//     version the app saw — the server's compare-and-set lets one PC win;
//   - looks at the record after the turn and puts an unfinished one back to
//     「AI の番」 (`retry`, the member's own action, with the session).
// It never writes history and never starts an AI itself.
//
// Execution runs (S10b, .claude/rules/ai-turns.md "Execution runs"): before
// anything, main claims the record's step on the server (`POST /ai-run-claims`,
// this app instance's id) — one PC wins, and a re-claim by another PC after the
// claim expired raises the generation so this PC's later calls are refused. The
// run goes into the registry, which binds every record token of the
// consultation to it (records/api.ts); main renews the claim every minute while
// the AI works and finishes it after the turn, with the failure's class (never
// silently back to 「AI の番」: the server decides where it goes).

import type { AgentId } from '../../../shared/agents/registry'
import { agentCan } from '../../../shared/agents/registry'
import { aiTurnStepForRecord } from '../../../shared/ai-turn-steps/registry'
import { claimStates } from '../../../shared/ai-turn-steps/types'
import { readAutoTurnSettings, readOwnAutoRun, type AiTurnClaimResult, type AiTurnSettleResult, StopCorrectionResult, type AutoTurnSettings } from '../../../shared/ai-turns'
import type { RecordsApi } from '../../records/api'
import type { RunRegistry } from '../../records/runs'
import { isOccurrenceId, type JobRunResult } from '../../../../shared/core/jobs'
import { createSetWatchTools } from './set-watch-tools'
import { createOutsideWorkRuns, isOutsideWorkCandidate } from './outside-work-runs'
import { arrivalTool } from './arrival-tool'
import { createAskPerson, type RunNow } from './ask-person'
import { createCorrectionRuns } from './correction-runs'
import { correctedRunOf } from '../../../shared/ai-turn-steps/correction'
import { AI_RUN_RENEW_EVERY_MS, JOB_CONFIRM_MAX_AGE_MS, JOB_RENEW_TIMEOUT_MS, createJobRuns, jobRunGoneOnCall, jobRunGoneOnRenew, type ClockStamp, type HoldHandle, type JobRunDeps } from './job-runs'
// lane C ▼
import {
  isPluginRunStep, parsePluginStepTurns, parsePluginStepsOn, parseProcedurePin, pluginStepFirstMessage, pluginStepToolAccess,
  type PluginStepProcedurePin, type PluginStepToolAccess, type QueuedPluginStep,
} from '../../../shared/ai-turn-steps/plugin'
import { ARRIVAL_READ_TOOL, parseStepArrivals, readsArrival, startedByWords, withArrivals } from '../../../shared/ai-turn-steps/step-arrival'
import { parseGoesOn } from '../../../shared/ai-turn-steps/goes-on'
import { AI_RUN_CLAIM_TTL_MS } from '../../../../shared/core/ai-runs'
import { WAITING_ANSWER_CODE } from '../../../../shared/core/run-questions'
import { safeLog, type SafeLog } from '../../app-log'
// lane C ▲

export interface AiTurnClaimsDeps {
  baseUrl: () => string
  cookies: () => string[]
  records: Pick<RecordsApi, 'openTurn'>
  /** The member's chosen AI now (config): only an agent with record actions takes an AI turn. */
  agent: () => AgentId
  /** The main window is open (a closed window runs nothing). */
  windowOpen: () => boolean
  /** The emergency stop allows AI (agent-stop.md). */
  aiAllowed: () => boolean
  /**
   * The company's stop policy is confirmed by the server recently (agent-stop.ts
   * `stopPolicyConfirmed`): an AI turn has no person present, so it never starts on a policy this
   * app cannot confirm (owner decision 2026-11-09).
   */
  stopPolicyConfirmed: (companyId: string) => Promise<boolean>
  /** Which consultation runs which execution run (shared with the records API). */
  runs: RunRegistry
  /** This app instance (random per launch): the server's claim holder. */
  deviceId: string
  /**
   * The record moved on since the app's notice (another PC finished it, a person acted): the
   * notices are read again, so this PC stops showing it as waiting for the AI.
   */
  recordMovedOn?: (companyId: string) => void
  /** How often a running claim is renewed (default 60 s; the server's claim lasts 5 minutes). */
  renewEveryMs?: number
  /**
   * A scheduled job's run fails closed (stage 4b-2, jobs.md "The app's runner" "Fail closed"): how long its renew may
   * take before its answer is ignored (default `JOB_RENEW_TIMEOUT_MS`), and how long after the last confirmed renew its
   * AI is stopped (default `JOB_CONFIRM_MAX_AGE_MS`). Tests shorten them.
   */
  jobRenewTimeoutMs?: number
  jobConfirmMaxAgeMs?: number
  /** How often at most a job run's watch reads its age (default `JOB_WATCH_TICK_MS`); tests shorten it. */
  jobWatchTickMs?: number
  /**
   * The clocks a job run's age is read on (stage 4b-2): monotonic (default `performance.now`) and wall (default `Date.now`).
   * The age is the larger of the two elapsed times — a wall clock set back never keeps a run going, and the time a Mac
   * slept (which `performance.now` does not count) or a wall clock moved forward always counts.
   */
  monotonicNow?: () => number
  wallNow?: () => number
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  // lane C ▼
  /**
   * A business plugin's step's procedure (plugin-steps.md): the text of the pinned plugin
   * version's file (`<userData>/plugins/<id>@<version>/<file>`, kept by C2), or of the company
   * Skill's SKILL.md at the pinned tree in the member's company folder. null = not on this PC.
   */
  readProcedure?: (companyId: string, pin: PluginStepProcedurePin, file: string, companyRoot: string | null) => Promise<string | null>
  // lane C ▲
  /**
   * A scheduled job's run on this PC (jobs.md "The app's runner", job-runs.ts): reading a shelf Skill's
   * pinned version, the new files under a place, and stopping a consultation's AI.
   * Absent: no job runs.
   */
  jobs?: Pick<JobRunDeps, 'readShelfSkill' | 'fetchMark' | 'checkPoint' | 'newFiles' | 'stopTurn' | 'siteReads' | 'setWatch' | 'gate' | 'keepAwake'>
}

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
/** A run waiting to be tried again is asked no sooner than this. */
const RETRY_AGAIN_MIN_MS = 30_000
const CONVERSATION = /^[A-Za-z0-9-]{8,100}$/

/**
 * A run this app instance holds. `guard` (a scheduled job's run only, stage 4b-2): when the server last confirmed it may
 * go on (a renew answered within its deadline, timed from when that renew was sent, on the monotonic clock) and the
 * timer that stops it once that is `JOB_CONFIRM_MAX_AGE_MS` ago.
 */
interface HeldRun {
  runId: string
  generation: number
  conversationId: string
  timer: ReturnType<typeof setInterval>
  onLost?: () => void
  guard?: { confirmedAt: ClockStamp; watch: ReturnType<typeof setTimeout> | null; renewing: boolean }
}

/** A job run's watch looks at the age at least this often, so a wake from sleep is noticed within it (timers pause in sleep). */
export const JOB_WATCH_TICK_MS = 15_000

export function createAiTurnClaims(deps: AiTurnClaimsDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  const mono = deps.monotonicNow ?? (() => performance.now())
  const wall = deps.wallNow ?? Date.now
  const stamp = (): ClockStamp => ({ mono: mono(), wall: wall() })
  /** Time since `from`: the larger of the monotonic and the wall elapsed time (sleep and a clock moved forward count; set back never shortens it). */
  const ageAt = (from: ClockStamp, at: ClockStamp) => Math.max(at.mono - from.mono, at.wall - from.wall)
  const since = (from: ClockStamp) => ageAt(from, stamp())
  const renewTimeoutMs = deps.jobRenewTimeoutMs ?? JOB_RENEW_TIMEOUT_MS
  const confirmMaxAgeMs = deps.jobConfirmMaxAgeMs ?? JOB_CONFIRM_MAX_AGE_MS
  const watchTickMs = deps.jobWatchTickMs ?? JOB_WATCH_TICK_MS
  /** Runs this app instance holds: record → its run, generation, consultation and renewal timer. */
  const held = new Map<string, HeldRun>()
  const heldKey = (companyId: string, recordId: string) => `${companyId}\n${recordId}`
  // lane C ▼
  /** The member's records at a plugin's ai_turn step, as last listed (company → record → turn). */
  const pluginTurns = new Map<string, Map<string, QueuedPluginStep>>()
  /**
   * Plugin step runs this app holds: record → the state it started at and when (settle: moved on =
   * done; a person's step run by itself: done when its やること for the record came, what it made). `runId`: also once the
   * hold was lost. `goesOn`: a run that goes on from a question, answered or given up on, with what was done `before`. `said`: its AI's last words, once it
   * ended its reply by itself.
   */
  const pluginStarts = new Map<string, { runId: string; conversationId: string; state: string; at: string; auto: boolean; arrival: boolean; goesOn: { before: string | null } | null; said: string | null }>()
  /** The tool ceiling and deliverable folder of each plugin step's consultation (the chat server asks them). */
  const pluginTools = new Map<string, { step: string; access: PluginStepToolAccess; deliverableFolder: string; files: readonly string[] }>()
  // A plugin step's AI asks a colleague (ask-person.ts). Only where a turn can be stopped (jobs' `stopTurn`).
  const asking = deps.jobs ? createAskPerson({ session, runNow, stopTurn: deps.jobs.stopTurn }) : null
  // lane C ▲

  function release(companyId: string, recordId: string) {
    const h = held.get(heldKey(companyId, recordId))
    if (!h) return null
    clearInterval(h.timer)
    if (h.guard?.watch) clearTimeout(h.guard.watch)
    held.delete(heldKey(companyId, recordId))
    deps.runs.clear(companyId, h.conversationId)
    pluginTools.delete(h.conversationId)
    asking?.ended(h.conversationId)
    return h
  }

  /** Finish the run on the server: done, or failed with its class (the server decides where it goes). A job's done carries its result. */
  async function finishRun(companyId: string, recordId: string, failure: { class: 'temporary' | 'bad-input' | 'permission' | 'unknown-result'; code: string } | null, extra?: { jobResult: JobRunResult | Record<string, unknown> } | { left: string[] }) {
    const h = release(companyId, recordId)
    if (!h) return null
    const r = await session(companyId, 'POST', `/ai-runs/${encodeURIComponent(h.runId)}/finish`,
      { generation: h.generation, outcome: failure ? 'failed' : 'done', ...(failure ? { failure } : {}), ...(!failure && extra ? extra : {}) })
    if (!r || r.status >= 300) log.warn('[ai-turns] finish run: answered', { status: r?.status })
    return r
  }

  /** Raised at each sign-out: what was asked for the person before is not taken as the next one's. */
  let era = 0

  async function session(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 20_000): Promise<{ status: number; data: unknown; code?: string; error?: string; run?: unknown } | null> {
    const asked = era
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const json = await res.json().catch(() => null) as { data?: unknown; code?: unknown; error?: unknown; run?: unknown } | null
      // A claim answered after its person signed out is held by nobody: the server gives it out again once it runs out.
      if (era !== asked) return null
      // A refusal's code (short, A–Z and _ only): what some callers decide on (a job's claim, jobs.md).
      const code = typeof json?.code === 'string' && /^[A-Z_]{1,60}$/.test(json.code) ? json.code : undefined
      // …and its words for the member (shown only where a person waits for the answer: a correction).
      const error = typeof json?.error === 'string' && code && json.error.length <= 300 ? json.error : undefined
      return { status: res.status, data: json?.data, ...(code ? { code } : {}), ...(error ? { error } : {}), ...(json?.run !== undefined ? { run: json.run } : {}) }
    } catch {
      return null
    }
  }

  /**
   * A claim the server refused: another has the turn or a person is waited for (`taken`: not tried again) — or the run only
   * waits out a failure that passes by itself, and is asked again when its time has come. The two share a code
   * (`RUN_WAITING`); which it is, the run's state in the refusal says.
   */
  function notClaimed(refused: { code?: string; run?: unknown }): AiTurnClaimResult {
    const run = typeof refused.run === 'object' && refused.run !== null ? refused.run as { state?: unknown; retryAt?: unknown } : {}
    if (refused.code !== 'RUN_WAITING' || run.state !== 'retry_later') return { claimed: false, reason: 'taken' }
    const left = typeof run.retryAt === 'string' ? Date.parse(run.retryAt) - wall() : NaN
    // The two clocks may differ: neither at once, nor later than another PC's claim would run out.
    return { claimed: false, reason: 'unavailable', retryAfterMs: Math.min(AI_RUN_CLAIM_TTL_MS, Math.max(RETRY_AGAIN_MIN_MS, Number.isNaN(left) ? 0 : left)) }
  }

  async function recordOf(companyId: string, recordId: string): Promise<{ state: string; version: number; type: string | null; title: string | null; files: string[] } | null> {
    const r = await session(companyId, 'GET', `/records/item/${encodeURIComponent(recordId)}`)
    const record = (r?.status === 200 ? (r.data as { record?: { state?: unknown; version?: unknown; type?: unknown; title?: unknown } } | undefined)?.record : undefined)
    const links = (r?.data as { links?: unknown } | undefined)?.links
    const files = (Array.isArray(links) ? links as Array<{ path?: unknown } | null> : []).flatMap(l => typeof l?.path === 'string' ? [l.path] : [])
    return record && typeof record.state === 'string' && typeof record.version === 'number'
      ? { state: record.state, version: record.version, type: typeof record.type === 'string' ? record.type : null, title: typeof record.title === 'string' && record.title.trim() ? record.title : null, files } : null
  }

  /** The settle's answer, with the record's title as last read (the run may have named it: the runner renames the consultation). */
  function settled(outcome: AiTurnSettleResult['outcome'], record: { title: string | null } | null): AiTurnSettleResult {
    return record?.title ? { outcome, title: record.title } : { outcome }
  }

  /** The run is lost here: released (its tokens unbound, no more renewals) and its holder told (a job's AI stops). */
  function lose(companyId: string, recordId: string, entry: HeldRun) {
    if (held.get(heldKey(companyId, recordId)) !== entry) return
    release(companyId, recordId)
    entry.onLost?.()
  }

  /**
   * A job's run stops once the server last confirmed it more than `confirmMaxAgeMs` ago (stage 4b-2, fail closed): the
   * timer is set for that moment and moved on by every confirmation.
   */
  function arm(companyId: string, recordId: string, entry: HeldRun) {
    const guard = entry.guard
    if (!guard) return
    if (guard.watch) clearTimeout(guard.watch)
    guard.watch = setTimeout(() => {
      guard.watch = null
      if (held.get(heldKey(companyId, recordId)) !== entry) return
      if (since(guard.confirmedAt) >= confirmMaxAgeMs) lose(companyId, recordId, entry)
      else arm(companyId, recordId, entry)
      // Never longer than a tick: timers do not run while the PC sleeps, so after a wake the age is read again soon.
    }, Math.min(watchTickMs, Math.max(0, confirmMaxAgeMs - since(guard.confirmedAt))))
    guard.watch.unref?.()
  }

  /**
   * One renew of the held run. A record's run: a 409 (taken over, or ended) loses it, as before. A job's run (stage 4b-2,
   * jobs.md "Fail closed"): the request has a deadline; an answer counts only for **this** hold (a run released, or held
   * again since — another claim — is neither extended nor stopped by an older request's answer); a success counts only
   * when it arrived within the deadline and names this run and generation, and then it confirms the run from when the
   * request was sent; a refusal (`jobRunGoneOnRenew`: 401 / 403 / 404 / 409) loses it, also late. True: confirmed now.
   */
  async function renewOnce(companyId: string, recordId: string, entry: HeldRun): Promise<boolean> {
    const sent = stamp()
    // Past the window already (asleep longer, a clock moved forward, before the watch's next look): lost, never revived
    // by a renew sent now (Codex re-review of 4b-2).
    if (entry.guard && ageAt(entry.guard.confirmedAt, sent) >= confirmMaxAgeMs) {
      lose(companyId, recordId, entry)
      return false
    }
    if (entry.guard) entry.guard.renewing = true
    const r = await session(companyId, 'POST', `/ai-runs/${encodeURIComponent(entry.runId)}/renew`, { generation: entry.generation }, entry.guard ? renewTimeoutMs : undefined)
      .finally(() => { if (entry.guard) entry.guard.renewing = false })
    if (held.get(heldKey(companyId, recordId)) !== entry) return false
    if (!entry.guard) {
      // Taken over by another PC (or ended): this PC's tokens are refused from now on; stop renewing.
      if (r && r.status === 409) lose(companyId, recordId, entry)
      return false
    }
    if (r && jobRunGoneOnRenew(r.status)) {
      lose(companyId, recordId, entry)
      return false
    }
    // Late (past its deadline): never an extension — the AI may already have gone on unconfirmed for that long.
    if (since(sent) > renewTimeoutMs) return false
    const run = r && r.status >= 200 && r.status < 300 ? (r.data as { run?: { id?: unknown; generation?: unknown } } | undefined)?.run : undefined
    if (!run || run.id !== entry.runId || run.generation !== entry.generation) return false
    // Accepted only while the confirmation it replaces was still in force when it was sent — else lost, never revived.
    if (ageAt(entry.guard.confirmedAt, sent) >= confirmMaxAgeMs) {
      lose(companyId, recordId, entry)
      return false
    }
    // From when it was sent, never moved back.
    if (sent.mono >= entry.guard.confirmedAt.mono) entry.guard.confirmedAt = sent
    arm(companyId, recordId, entry)
    return true
  }

  /**
   * Hold a claimed run: register it for the consultation's tokens and renew it while running. `confirmedAt` (a job's
   * run, stage 4b-2): when the claim was sent — the run then fails closed from there (`renewOnce`, `arm`). The answer is
   * this hold (`holds`, `confirm` ask about exactly it).
   */
  function hold(companyId: string, recordId: string, conversationId: string, run: { id: string; generation: number }, onLost?: () => void, guard?: { confirmedAt: ClockStamp }): HoldHandle {
    release(companyId, recordId)
    deps.runs.set(companyId, conversationId, { id: run.id, generation: run.generation })
    const timer = setInterval(() => {
      const entry = held.get(heldKey(companyId, recordId))
      // A job's hold sends no second timed renew while one is still out (stage 4b-2): never two answers racing on one hold.
      if (entry?.timer === timer && !entry.guard?.renewing) void renewOnce(companyId, recordId, entry)
    }, deps.renewEveryMs ?? AI_RUN_RENEW_EVERY_MS)
    timer.unref?.()
    const entry: HeldRun = { runId: run.id, generation: run.generation, conversationId, timer, ...(onLost ? { onLost } : {}), ...(guard ? { guard: { confirmedAt: guard.confirmedAt, watch: null, renewing: false } } : {}) }
    held.set(heldKey(companyId, recordId), entry)
    arm(companyId, recordId, entry)
    return entry
  }

  /** A job's run, asked right before its AI starts (stage 4b-2): renewed now — true only when the server confirmed it. */
  async function confirm(companyId: string, recordId: string, handle: HoldHandle): Promise<boolean> {
    const entry = held.get(heldKey(companyId, recordId))
    return !!entry?.guard && entry === handle && renewOnce(companyId, recordId, entry)
  }

  // lane C ▼
  /** The run as the server has it now (ask-person.ts); null: not known. */
  async function runNow(companyId: string, runId: string, since?: string): Promise<RunNow | null> {
    const r = await session(companyId, 'GET', `/ai-runs/${encodeURIComponent(runId)}`)
    const run = r?.status === 200 ? (r.data as { run?: { state?: unknown; generation?: unknown; failure?: { code?: unknown } | null; operations?: unknown; endsHere?: unknown } } | undefined)?.run : undefined
    if (typeof run?.state !== 'string') return null
    return {
      waits: run.state === 'waiting_person' && run.failure?.code === WAITING_ANSWER_CODE,
      endsHere: run.endsHere === true,
      running: run.state === 'running' && typeof run.generation === 'number' ? run.generation : null,
      wrote: !Array.isArray(run.operations) || run.operations.some((o: { state?: unknown; updatedAt?: unknown } | null) => o?.state === 'done' && (since === undefined || Date.parse(String(o.updatedAt)) >= Date.parse(since))),
    }
  }

  /** Whether a やること linked to the record (its まとまり), with its preparation, was made or changed since `at`: what a step run by itself hands over. null: not known. */
  async function madeSince(companyId: string, recordId: string, at: string): Promise<boolean | null> {
    const r = await session(companyId, 'POST', '/records/query', { type: 'task', link: { name: 'bundle', id: recordId }, limit: 20 })
    const records = r?.status === 200 ? (r.data as { records?: unknown } | undefined)?.records : undefined
    if (!Array.isArray(records)) return null
    const since = Date.parse(at)
    // What the run made: a やること carrying its preparation (確かめる点), changed since the claim.
    return records.some(x => {
      const r = typeof x === 'object' && x !== null ? x as { id?: unknown; updatedAt?: unknown; fields?: { prep_summary?: unknown } } : null
      return !!r && typeof r.updatedAt === 'string' && Date.parse(r.updatedAt) >= since
        && typeof r.fields?.prep_summary === 'string' && r.fields.prep_summary.trim() !== ''
    })
  }

  /**
   * A business plugin's step (plugin-steps.md): the server's run of `<pluginId>__<step>` is the
   * claim (the step has no claim action); the claim's pin names the procedure, read on this PC
   * (the package C2 keeps, or the company Skill at the pinned tree); the step's tools — narrowed
   * by the pinned version on the server — are the consultation's ceiling.
   */
  async function claimPluginStep(companyId: string, turn: QueuedPluginStep, conversationId: string, companyRoot: string | null): Promise<AiTurnClaimResult> {
    const { recordId } = turn
    const now = await recordOf(companyId, recordId)
    if (!now) return { claimed: false, reason: 'unavailable' }
    const { arrivalId } = turn
    const claimed = arrivalId ? await session(companyId, 'POST', '/step-arrival-claims', { arrivalId, deviceId: deps.deviceId, conversationId, ...(turn.asksPeople ? { continues: true } : {}) })
      : await session(companyId, 'POST', '/ai-run-claims', { recordId, step: turn.runStep, deviceId: deps.deviceId, conversationId, continues: true })
    if (!claimed || claimed.status >= 500) return { claimed: false, reason: 'unavailable' }
    const given = claimed.status < 300 ? claimed.data as { run?: { id?: unknown; generation?: unknown; updatedAt?: unknown; operations?: unknown; procedure?: { pin?: unknown } | null }; continues?: unknown; questionsLeft?: unknown; step?: unknown } | undefined : undefined
    const run = given?.run
    if (!run || typeof run.id !== 'string' || typeof run.generation !== 'number') {
      // A person answered for this turn: should the PC that has it stop halfway, this one still goes on once that claim ran out.
      if (turn.goesOnFrom && claimed.code === 'RUN_CLAIMED') return { claimed: false, reason: 'unavailable', retryAfterMs: AI_RUN_CLAIM_TTL_MS }
      return notClaimed(claimed)
    }
    hold(companyId, recordId, conversationId, { id: run.id, generation: run.generation })
    const giveBack = async (code: string): Promise<AiTurnClaimResult> => {
      await finishRun(companyId, recordId, { class: 'temporary', code })
      return { claimed: false, reason: 'unavailable' }
    }
    const pin = parseProcedurePin(run.procedure?.pin)
    // Not a step the record waits at: what arrived says which, in the claim's own answer.
    const on = arrivalId ? { status: 200, data: { steps: [given.step] } } : await session(companyId, 'GET', `/me/plugin-steps/records/${encodeURIComponent(recordId)}`)
    const step = on?.status === 200 ? parsePluginStepsOn(on.data)?.find(s => s.pluginId === turn.pluginId && s.step === turn.step) : undefined
    if (!pin || !step || !now.type) return giveBack('STEP_NOT_READABLE')
    // What a person answered goes to the AI, or the AI does not start.
    const goesOn = given.continues === undefined ? null : parseGoesOn(given.continues)
    if (given.continues !== undefined && !goesOn) return giveBack('ANSWER_NOT_READABLE')
    const text = await (deps.readProcedure?.(companyId, pin, step.procedure, companyRoot) ?? Promise.resolve(null)).catch(() => null)
    // Not on this PC yet (the package not fetched, the Skill not synced): tried again later.
    if (text === null) return giveBack('PROCEDURE_NOT_HERE')
    // A person's step only runs by itself when the company chose so: then nothing that reaches outside.
    const auto = turn.auto && step.start === 'person'
    if (turn.auto !== auto) return giveBack('STEP_NOT_READABLE')
    const deliverableFolder = step.deliverableFolder ?? turn.deliverableFolder
    // The server's time of the claim (what the record's times are compared with), else this PC's.
    const at = typeof run.updatedAt === 'string' && !Number.isNaN(Date.parse(run.updatedAt)) ? run.updatedAt : new Date().toISOString()
    pluginStarts.set(heldKey(companyId, recordId), { runId: run.id, conversationId, state: now.state, at, auto, arrival: arrivalId !== undefined, goesOn: goesOn && { before: goesOn.soFar }, said: null })
    const ofStep = pluginStepToolAccess(step, now.type, { automatic: auto })
    // The server keeps such a run's reads near its record, a search too.
    const access = readsArrival(turn.startedBy) ? { ...ofStep, allowsRecordTool: (name: string) => name === ARRIVAL_READ_TOOL || ofStep.allowsRecordTool(name) } : ofStep
    const mayAsk = !!asking && typeof given.questionsLeft === 'number' && given.questionsLeft > 0
    pluginTools.set(conversationId, { step: turn.runStep, access: mayAsk ? asking.starts(conversationId, { companyId, runId: run.id, generation: run.generation }, access) : access, deliverableFolder, files: now.files })
    return {
      claimed: true, version: now.version,
      message: pluginStepFirstMessage({ label: step.label, recordId, version: now.version, procedure: text, source: pin.source, deliverableFolder, auto, mayAsk, ...(goesOn ? { goesOn } : {}), ...(turn.startedBy ? { startedBy: startedByWords(turn.startedBy) } : {}) }),
    }
  }
  // lane C ▲

  /**
   * 「自動で進める」 for this member: their own switch within the company's (`GET
   * /me/work-switches`, shared/core/work-switches.ts — the AI's turn runs on the assignee's PC),
   * with the company's limits (`autoRun` of S6's task settings). Not readable → off; a server
   * without the member's switch (404, older) → the company's switch as before.
   */
  async function autoTurnSettings(companyId: string): Promise<AutoTurnSettings> {
    if (!COMPANY.test(companyId)) return readAutoTurnSettings(undefined)
    const [r, mine] = await Promise.all([session(companyId, 'GET', '/task-settings'), session(companyId, 'GET', '/me/work-switches')])
    const view = r?.status === 200 ? r.data as { settings?: { autoRun?: unknown } } | undefined : undefined
    const company = readAutoTurnSettings(view?.settings?.autoRun)
    if (mine?.status === 404) return company
    return { ...company, enabled: company.enabled && readOwnAutoRun(mine?.status === 200 ? mine.data : undefined) }
  }

  // A scheduled job's run (job-runs.ts): this module's claim, hold and finish, with what only main knows.
  const jobs = deps.jobs ? createJobRuns({
    session, hold, finishRun, confirm, clockStamp: stamp, deviceId: deps.deviceId, log,
    holds: (companyId, key, handle) => held.get(heldKey(companyId, key)) === handle,
    readCompanySkill: (companyId, skill, tree, companyRoot) =>
      deps.readProcedure?.(companyId, { source: 'company_skill', skill, fingerprint: tree }, 'SKILL.md', companyRoot) ?? Promise.resolve(null),
    // A timed plugin step's file of the installed version, from the package this PC keeps (job-runs.ts checks its text
    // against the fingerprint the person accepted; the package's own fingerprint is the store's, not asked here).
    ...(deps.readProcedure ? {
      readStepProcedure: (companyId: string, pluginId: string, version: string, file: string) =>
        deps.readProcedure!(companyId, { source: 'plugin', pluginId, version, fingerprint: '' }, file, null),
    } : {}),
    ...deps.jobs,
  }) : null
  // An outside work's run (outside-work-runs.ts, server outside-works.md): held like a job's run (it fails closed), with
  // only the work's two tools. Only where jobs run (it needs their stop of a turn).
  const outsideWorks = deps.jobs ? createOutsideWorkRuns({
    session, hold, confirm, finishRun, clockStamp: stamp, deviceId: deps.deviceId, stopTurn: deps.jobs.stopTurn,
    holds: (companyId, key, handle) => held.get(heldKey(companyId, key)) === handle,
    // The plugin's procedure of the pinned version, from the package this PC keeps (a company Skill is never one here).
    readProcedure: (companyId, pin, file) => deps.readProcedure?.(companyId, pin, file, null) ?? Promise.resolve(null),
  }) : null

  // ［AI に直してもらう］ (correction-runs.ts): the member's own press. Only where a turn can be stopped (jobs' `stopTurn`).
  const corrections = deps.jobs && deps.readProcedure ? createCorrectionRuns({
    session, hold, release, finishRun, recordOf, readProcedure: deps.readProcedure, deviceId: deps.deviceId, stopTurn: deps.jobs.stopTurn,
    holds: (companyId, key, handle) => held.get(heldKey(companyId, key)) === handle,
  }) : null

  return {
    /** The person signed out: nothing they held is renewed here any more, and the lists read for them go. */
    signedOut(): void {
      era++
      for (const [key, entry] of [...held]) {
        const [companyId, recordId] = key.split('\n')
        lose(companyId, recordId, entry)
      }
      pluginTurns.clear()
      pluginStarts.clear()
    },
    /** The tools of the consultation's own run: `correction_report` of a correction; `arrival_read` when what arrived started a plugin step's, `ask_person` while its AI may ask, or `site_read` of a timed step that reads a site. None for any other. */
    runTools(conversationId: string) {
      const arrived = [...pluginStarts.values()].some(s => s.arrival && s.conversationId === conversationId)
      return [corrections?.reportTools(conversationId), arrived ? arrivalTool : null, asking?.toolsOf(conversationId), jobs?.siteTool(conversationId)].flatMap(t => t ?? [])
    },
    /** ［直すのをやめる］ of the set `of` (`runId`: the open correction as the card read it). */
    async stopCorrection(companyId: string, key: string, runId: string | null): Promise<StopCorrectionResult> {
      return corrections && COMPANY.test(companyId) && correctedRunOf(key) ? corrections.stop(companyId, key, runId) : { ok: false, error: '入力が正しくありません。' }
    },
    /** The member's scheduled jobs' occurrences this app can run now (`GET /me/job-turns`); none without job support. */
    async jobTurns(companyId: string) {
      return jobs && COMPANY.test(companyId) ? jobs.turns(companyId) : []
    },
    /** The member's event-started outside works this app can run now (`GET /me/outside-work-turns`). */
    async outsideWorkTurns(companyId: string) {
      return outsideWorks && COMPANY.test(companyId) ? outsideWorks.turns(companyId) : []
    },
    /** An outside work run's tool ceiling for its consultation (step `outside-work`); null for any other. */
    outsideWorkTools(conversationId: string, step: string) {
      return outsideWorks?.toolsOf(conversationId, step) ?? null
    },
    /** The outside work a consultation's run holds (its two tools reach only it); null for any other consultation. */
    outsideWorkOf(conversationId: string) {
      return outsideWorks?.workOf(conversationId) ?? null
    },
    /**
     * A run this app holds is in this consultation (「AI の番」 of a record, a scheduled job's run, a business plugin step's
     * run): no person is in it, so 「伝える」 refuses it (chat-and-agents.md "Passing words to another consultation").
     */
    runsConversation(conversationId: string): boolean {
      for (const entry of held.values()) if (entry.conversationId === conversationId) return true
      return pluginTools.has(conversationId) || (corrections?.writeAreaOf(conversationId) ?? null) !== null || (jobs?.writeAreaOf(conversationId) ?? null) !== null || (outsideWorks?.workOf(conversationId) ?? null) !== null
    },
    /** A reply of a consultation is over (`said`: its words when its AI ended it by itself, else null; chat-turns.ts): the last one is what `settle` goes by. */
    turnEnded(conversationId: string, said: string | null): void {
      for (const start of pluginStarts.values()) if (start.conversationId === conversationId) start.said = said
    },
    /** A job run's tool ceiling for its consultation (the chat server asks it with step `job-procedure`). */
    jobTools(conversationId: string, step: string) {
      return jobs?.toolsOf(conversationId, step) ?? null
    },
    /** A job run's consultation: the connector of its deliverable place outside (null: none); null for any other consultation. */
    jobDelivery(conversationId: string) {
      return jobs?.deliveryOf(conversationId) ?? null
    },
    /** Where a job run's consultation may write; null for any other consultation. */
    jobWriteArea(conversationId: string) {
      return jobs?.writeAreaOf(conversationId) ?? null
    },
    /** A job run's `job_report` for its consultation; null for any other (and for a set watch's run, which has its own tools). */
    jobReporter(conversationId: string) {
      return jobs?.reporter(conversationId) ?? null
    },
    /** An `auto` job run's `job_step` for its consultation (クラウド実行 Level 2–3); null for any other. */
    jobStepper(conversationId: string) {
      return jobs?.stepper(conversationId) ?? null
    },
    /** 「クラウドで続ける」: the company's `auto` job run this app holds goes to the member's cloud runner. */
    async jobHandOver(companyId: string, occurrenceId: string) {
      return jobs && COMPANY.test(companyId) ? jobs.handOver(companyId, occurrenceId) : { ok: false as const, reason: 'この仕事は、いまこの PC で進めていません。' }
    },
    /** The `auto` job runs this app holds now. */
    jobContinuable(companyId: string) {
      return jobs && COMPANY.test(companyId) ? jobs.continuable(companyId) : []
    },
    /** A set watch run's tools for its consultation (4b-4 PR5: `proposal_folder`, `job_report`); null for any other. */
    jobSetTools(conversationId: string) {
      const handlers = jobs?.setHandlers(conversationId) ?? null
      return handlers ? createSetWatchTools(handlers) : null
    },
    /** The minutes a consultation's `minutes_read` answered: a set watch's run keeps its meeting's to check quotes against. */
    jobMinutesRead(conversationId: string, recordId: string, text: string, docVersion: string | null) {
      jobs?.minutesRead(conversationId, recordId, text, docVersion)
    },
    /**
     * A call of a run-bound record token was refused (records/api.ts `onRunRefused`, stage 4b-2): when it is a job's run
     * this app holds for that consultation and the refusal says the run may not go on (`jobRunGoneOnCall`), the run is
     * lost here and its AI stops. A record's run is unchanged (the server's fence refuses its later calls).
     */
    runRefused(companyId: string, conversationId: string, runId: string, status: number, code: string | undefined) {
      if (!jobRunGoneOnCall(status, code)) return
      for (const [key, entry] of held) {
        if (entry.guard && entry.conversationId === conversationId && entry.runId === runId && key.startsWith(`${companyId}\n`)) {
          lose(companyId, key.slice(companyId.length + 1), entry)
        }
      }
    },

    // lane C ▼
    /**
     * The member's records waiting at a business plugin's `start: ai_turn` step (`GET
     * /me/plugin-step-turns`), remembered for the claim. Not readable (offline, an older server):
     * the last list.
     */
    async pluginTurns(companyId: string): Promise<QueuedPluginStep[]> {
      if (!COMPANY.test(companyId)) return []
      const r = await session(companyId, 'GET', '/me/plugin-step-turns')
      const waiting = r?.status === 200 ? parsePluginStepTurns(r.data) : null
      const turns = waiting && withArrivals(waiting, parseStepArrivals(r?.data))
      if (turns === null) return [...(pluginTurns.get(companyId)?.values() ?? [])]
      pluginTurns.set(companyId, new Map(turns.map(t => [t.recordId, t])))
      return turns
    },

    /**
     * The tool ceiling of a plugin step's consultation this app claimed (the chat server's
     * least-privilege filter); null for any other consultation or step.
     */
    pluginStepTools(conversationId: string, step: string): PluginStepToolAccess | null {
      const known = pluginTools.get(conversationId)
      return known && isPluginRunStep(step) && known.step === step ? known.access : corrections?.toolsOf(conversationId, step) ?? null
    },

    /** The deliverable folder of a plugin step's run this app holds (its writes go only there); null for any other consultation. */
    pluginStepWriteArea(conversationId: string): string | null {
      return pluginTools.get(conversationId)?.deliverableFolder ?? corrections?.writeAreaOf(conversationId) ?? null
    },
    /** The files linked to the run's record as they were before its AI started; empty for any other run. */
    pluginStepRunFiles(conversationId: string): readonly string[] {
      return pluginTools.get(conversationId)?.files ?? []
    },
    // lane C ▲

    /** 「自動で進める」 for this member (`autoTurnSettings`). */
    settings: autoTurnSettings,

    /** The runner asks before it starts anything: the stop policy is confirmed (else it waits and says why). */
    stopPolicyConfirmed(companyId: string): Promise<boolean> {
      return COMPANY.test(companyId) ? deps.stopPolicyConfirmed(companyId).catch(() => false) : Promise.resolve(false)
    },

    /**
     * Take the record's AI turn for this consultation, or learn that another PC (or person) was
     * first. The version comes from the record read now: the notice's may be old (an earlier run
     * was put back), and claiming at it would be refused every time.
     */
    async claim(companyId: string, recordId: string, noticeVersion: number, conversationId: string, companyRoot?: string | null, correction?: { words: string; run: string | null } | null, siteWindows?: readonly string[]): Promise<AiTurnClaimResult> {
      // ［AI に直してもらう］ (`fix:<run id>`): the same refusals, except 「自動で進める」 — the member asked for it themselves.
      if (correctedRunOf(recordId)) {
        if (!corrections || !correction || !COMPANY.test(companyId) || !CONVERSATION.test(conversationId)) return { claimed: false, reason: 'not-allowed' }
        if (!deps.windowOpen() || !deps.aiAllowed() || !agentCan(deps.agent(), 'recordActions')) return { claimed: false, reason: 'not-allowed' }
        return corrections.claim(companyId, recordId, conversationId, companyRoot ?? null, correction, () => deps.stopPolicyConfirmed(companyId).catch(() => false))
      }
      // An outside work (`ow:<id>`): the same refusals as a job's (no person present), then its own claim.
      if (isOutsideWorkCandidate(recordId)) {
        if (!outsideWorks || !COMPANY.test(companyId) || !CONVERSATION.test(conversationId) || !outsideWorks.isWork(companyId, recordId)) return { claimed: false, reason: 'not-allowed' }
        if (!deps.windowOpen() || !deps.aiAllowed() || !agentCan(deps.agent(), 'recordActions')) return { claimed: false, reason: 'not-allowed' }
        if (!(await deps.stopPolicyConfirmed(companyId).catch(() => false))) return { claimed: false, reason: 'not-allowed' }
        if (!(await autoTurnSettings(companyId)).enabled) return { claimed: false, reason: 'not-allowed' }
        return outsideWorks.claim(companyId, recordId, conversationId)
      }
      // A scheduled job's occurrence: the same refusals first (no person present), then its own claim.
      if (isOccurrenceId(recordId)) {
        if (!jobs || !COMPANY.test(companyId) || !CONVERSATION.test(conversationId) || !jobs.isJob(companyId, recordId)) return { claimed: false, reason: 'not-allowed' }
        if (!deps.windowOpen() || !deps.aiAllowed() || !agentCan(deps.agent(), 'recordActions')) return { claimed: false, reason: 'not-allowed' }
        if (!(await deps.stopPolicyConfirmed(companyId).catch(() => false))) return { claimed: false, reason: 'not-allowed' }
        // A job has no person who asked: only while the member's 「自動で進める」 is on (read now, off when unreadable).
        if (!(await autoTurnSettings(companyId)).enabled) return { claimed: false, reason: 'not-allowed' }
        return jobs.claim(companyId, recordId, conversationId, companyRoot ?? null, siteWindows)
      }
      const pluginTurn = pluginTurns.get(companyId)?.get(recordId) ?? null
      const kind = pluginTurn ? null : aiTurnStepForRecord(recordId)
      if (!COMPANY.test(companyId) || (!kind && !pluginTurn) || !Number.isInteger(noticeVersion) || noticeVersion < 1 || !CONVERSATION.test(conversationId)) {
        return { claimed: false, reason: 'not-allowed' }
      }
      const agent = deps.agent()
      if (!deps.windowOpen() || !deps.aiAllowed() || !agentCan(agent, 'recordActions')) return { claimed: false, reason: 'not-allowed' }
      // No person present: not without a stop policy the server confirmed (before any server call).
      if (!(await deps.stopPolicyConfirmed(companyId).catch(() => false))) return { claimed: false, reason: 'not-allowed' }
      if (pluginTurn) return claimPluginStep(companyId, pluginTurn, conversationId, companyRoot ?? null)
      if (!kind) return { claimed: false, reason: 'not-allowed' }
      const now = await recordOf(companyId, recordId)
      // The record's state now picks the step (a meeting's reading, or its まとまり's part).
      const step = aiTurnStepForRecord(recordId, now?.state) ?? kind
      // No longer waiting for the AI (another PC read it, a person skipped it): nothing to claim.
      if (now && !claimStates(step).includes(now.state)) {
        deps.recordMovedOn?.(companyId)
        return { claimed: false, reason: 'taken' }
      }
      const expectedVersion = now?.version ?? noticeVersion
      // The server's execution run first: one PC holds it (another PC, a run waiting for a person
      // or for reconciliation → taken; the server is the authority).
      const claimed = await session(companyId, 'POST', '/ai-run-claims', { recordId, step: step.step, deviceId: deps.deviceId, conversationId })
      if (!claimed || claimed.status >= 500) return { claimed: false, reason: 'unavailable' }
      const run = claimed.status < 300 ? (claimed.data as { run?: { id?: unknown; generation?: unknown } } | undefined)?.run : undefined
      if (!run || typeof run.id !== 'string' || typeof run.generation !== 'number') return notClaimed(claimed)
      hold(companyId, recordId, conversationId, { id: run.id, generation: run.generation })

      const access = await deps.records.openTurn(companyId, { conversationId, agent, scope: 'act' })
      if (!access) {
        await finishRun(companyId, recordId, { class: 'temporary', code: 'OFFLINE' })
        return { claimed: false, reason: 'unavailable' }
      }
      try {
        if (access.scope !== 'act') {
          await finishRun(companyId, recordId, { class: 'permission', code: 'READ_ONLY_TOKEN' })
          return { claimed: false, reason: 'not-allowed' }
        }
        // No start mark in the type (an interaction in 届いた): the server's run is the claim.
        if (step.claim.action === null) return { claimed: true, version: now?.version ?? null }
        const started = await access.call('POST', `/item/${encodeURIComponent(recordId)}/actions/${encodeURIComponent(step.claim.action)}`, { expectedVersion }) as { record?: { version?: unknown } } | undefined
        const version = started?.record?.version
        return { claimed: true, version: typeof version === 'number' ? version : null }
      } catch (error) {
        const code = (error as { code?: unknown }).code
        if (code === 'VERSION_CONFLICT' || code === 'BAD_STATE') deps.recordMovedOn?.(companyId)
        // Not started: the run is given back for later (VERSION_CONFLICT — the member or another PC was first —,
        // offline); the server's claim keeps a second PC from starting it meanwhile.
        await finishRun(companyId, recordId, { class: 'temporary', code: typeof code === 'string' && /^[A-Z0-9_]{1,60}$/.test(code) ? code : 'NOT_STARTED' })
        if (code === 'OFFLINE' || code === 'SERVER_ERROR') return { claimed: false, reason: 'unavailable' }
        return { claimed: false, reason: 'taken' }
      } finally {
        await access.close()
      }
    },

    /**
     * 「もう一度」: give a run the server holds for a person (waiting for setup / a person, or
     * retried later) back to the AI. One with an unknown outside result stays until reconciled.
     */
    async retry(companyId: string, recordId: string): Promise<{ ok: boolean }> {
      // A job's occurrence: nothing to give back here (its 「もう一度」 is the server's, 5b); the server lists it again when it may run.
      if (isOccurrenceId(recordId) || isOutsideWorkCandidate(recordId) || correctedRunOf(recordId)) return { ok: true }
      if (!COMPANY.test(companyId) || (!aiTurnStepForRecord(recordId) && !pluginTurns.get(companyId)?.has(recordId))) return { ok: false }
      const list = await session(companyId, 'GET', '/ai-runs')
      const runs = list?.status === 200 ? (list.data as { runs?: Array<{ id?: unknown; recordId?: unknown }> } | undefined)?.runs ?? [] : []
      const run = runs.find(r => r.recordId === recordId && typeof r.id === 'string')
      if (!run) return { ok: true }
      const r = await session(companyId, 'POST', `/ai-runs/${encodeURIComponent(run.id as string)}/retry`)
      return { ok: !!r && r.status < 300 }
    },

    /** After the automatic turn: finished, failed, or still in progress → back to 「AI の番」. */
    async settle(companyId: string, recordId: string): Promise<AiTurnSettleResult> {
      if (isOccurrenceId(recordId)) return jobs && COMPANY.test(companyId) ? jobs.settle(companyId, recordId) : { outcome: 'unknown' }
      if (correctedRunOf(recordId)) return corrections && COMPANY.test(companyId) ? corrections.settle(companyId, recordId) : { outcome: 'unknown' }
      if (isOutsideWorkCandidate(recordId)) return outsideWorks && COMPANY.test(companyId) ? outsideWorks.settle(companyId, recordId) : { outcome: 'unknown' }
      // lane C ▼
      const started = pluginStarts.get(heldKey(companyId, recordId))
      if (started !== undefined && COMPANY.test(companyId)) {
        // A plugin step is done when the record left the step's state; otherwise it is tried again later.
        // A person's step run by itself leaves the record where it is: done when it handed over what it made.
        pluginStarts.delete(heldKey(companyId, recordId))
        const record = await recordOf(companyId, recordId)
        // null: not known (nothing is said of the work then, it is looked at again later).
        // What arrived started it: no state says it is done, so it is once its AI ended its reply by itself.
        const done = started.arrival ? started.said !== null : !record ? null : started.auto ? await madeSince(companyId, recordId, started.at) : record.state !== started.state
        // The turn after a question, ended by its AI and short of the end: to its person, never tried again by itself (ask-person.ts).
        // With no question left it stops there too, with the AI's words in the consultation.
        const h = held.get(heldKey(companyId, recordId))
        const goesBack = done === false && started.goesOn !== null && started.said !== null && h !== undefined && !(await runNow(companyId, started.runId))?.endsHere
        if (goesBack && await asking?.goesBack({ companyId, runId: h.runId, generation: h.generation }, { since: started.at, said: started.said!, before: started.goesOn!.before })) {
          release(companyId, recordId)
          return settled('waits', record)
        }
        const ended = await finishRun(companyId, recordId, done ? null : goesBack ? { class: 'bad-input', code: 'STUCK_AFTER_ANSWER' } : { class: 'temporary', code: done === false ? 'UNFINISHED' : 'NOT_READABLE' })
        // No longer this PC's (a refusal now, or of a renewal before): it may have ended itself, to wait for an answer.
        if ((!ended || ended.code === 'RUN_SUPERSEDED') && (await runNow(companyId, started.runId))?.waits) return settled('waits', record)
        // The server knows a step whose record stays until its person sends what it prepared (`RunSubjects.endsHere`).
        if (done || (ended?.data as { run?: { state?: unknown } } | undefined)?.run?.state === 'done') return settled('done', record)
        return settled(record ? 'put-back' : 'unknown', record)
      }
      // lane C ▲
      if (!COMPANY.test(companyId) || !aiTurnStepForRecord(recordId)) return { outcome: 'unknown' }
      const record = await recordOf(companyId, recordId)
      const step = aiTurnStepForRecord(recordId, record?.state)!
      const { settle } = step
      if (!record) {
        await finishRun(companyId, recordId, { class: 'temporary', code: 'NOT_READABLE' })
        return { outcome: 'unknown' }
      }
      if (settle.done.includes(record.state)) {
        await finishRun(companyId, recordId, null)
        return settled('done', record)
      }
      // The AI said it could not (missing or bad input): a person looks (waiting_person on the server).
      const couldNot = settle.couldNot.includes(record.state)
      if (couldNot || settle.closed.includes(record.state)) {
        await finishRun(companyId, recordId, couldNot ? { class: 'bad-input', code: 'AI_COULD_NOT_FINISH' } : null)
        return settled('failed', record)
      }
      // Stopped without finishing: tried again later (a few times, then a person — the server counts).
      // Finishing the run puts the reading back (the ledger names the run, not the member).
      const ran = held.has(heldKey(companyId, recordId))
      const finished = await finishRun(companyId, recordId, { class: 'temporary', code: 'UNFINISHED' })
      // The claim was lost (its lease ran out, or another PC took the run): this PC stops here and puts nothing back —
      // the record may be another holder's now; one left reading goes back by the server's own clock.
      if (finished?.code === 'RUN_SUPERSEDED') return settled('unknown', record)
      if (record.state !== settle.working && !claimStates(step).includes(record.state)) return settled('unknown', record)
      const after = ran ? await recordOf(companyId, recordId) : record
      if (after && claimStates(step).includes(after.state)) return settled('put-back', after)
      if (!after || after.state !== settle.working || settle.putBack === null) return settled('unknown', after ?? record)
      // An older server leaves it reading: put it back with the member's session, as before.
      const r = await session(companyId, 'POST', `/records/item/${encodeURIComponent(recordId)}/actions/${encodeURIComponent(settle.putBack)}`, { expectedVersion: after.version })
      if (!r || r.status >= 300) log.warn('[ai-turns] retry: answered', { status: r?.status })
      return settled(r && r.status < 300 ? 'put-back' : 'unknown', after)
    },
  }
}

export type AiTurnClaims = ReturnType<typeof createAiTurnClaims>
