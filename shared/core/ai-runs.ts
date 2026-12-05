/**
 * Execution runs of 「AI の番」 (stage 2 S10b, owner decision 2026-11-01:
 * conversations stay on the PC, the execution state lives on the server).
 * `.claude/rules/records.md` "Execution runs".
 *
 * One run per AI step of a record. The server keeps who claimed it (which
 * app instance, under which member's authority), until when (a claim that is
 * renewed while running), and a **claim generation**: a re-claim raises it and
 * every write of an older generation is refused (fencing). Each outside
 * operation within a run carries an idempotency key (the same key never repeats
 * the effect); an operation whose result is unknown blocks resuming until a
 * person has reconciled it. Failures are classified and each class has its own
 * destination — never silently back to 「AI の番」.
 *
 * Pure (shared/core): the server decides with it, the app shows its words.
 */
import type { PluginStepProcedurePin } from './plugin-declaration'

/** How long a claim lasts without renewal (the app renews about every minute while running). */
export const AI_RUN_CLAIM_TTL_MS = 5 * 60_000
/** Temporary failures in a row before the run goes to a person instead of retrying again. */
export const AI_RUN_TEMPORARY_LIMIT = 3

export const AI_RUN_STATES = [
  'running', // claimed by one app instance (until its claim expires)
  'open', // may be claimed (new, or given back by 「もう一度」 / reconciliation)
  'retry_later', // a temporary failure: claimable again from `retryAt`
  'waiting_setup', // a permission is missing: an admin / the member sets it up, then 「もう一度」
  'waiting_person', // bad input or missing information: a person looks, then 「もう一度」 or takes it over
  'waiting_reconcile', // an outside result is unknown: a person reconciles before anything resumes
  'done', // finished (closed)
] as const
export type AiRunState = typeof AI_RUN_STATES[number]

/**
 * What a run works on (B 「実行を記録から分ける」 PR 2): a record's AI step, or — since B PR 3b the server's
 * own run of a placement-e job (jobs.md "The runner") — a job's occurrence. Only a `record` run reaches what belongs to records
 * (the record's 「AI の番」, record tokens, the route scope, the minutes' read-back); every other kind
 * is refused there (`.claude/rules/ai-turns.md` "Execution runs on the server").
 */
export const AI_RUN_SUBJECT_KINDS = ['record', 'occurrence', 'outside-work'] as const
export type AiRunSubjectKind = typeof AI_RUN_SUBJECT_KINDS[number]

/**
 * The step of an outside work's run on its responsible member's PC (outside-works.md "The responsible member's PC"):
 * subject kind `outside-work`, id the work's. It reaches the work's own read and write only.
 */
export const OUTSIDE_WORK_RUN_STEP = 'outside-work'
/**
 * An outside work's run is a hard 15 minutes from its first claim (like a scheduled job's approved minutes): after it no
 * call goes through, the renew is refused and the work waits for a person (`TIME_LIMIT`). The app stops its AI a minute before.
 */
export const OUTSIDE_WORK_RUN_LIMIT_MS = 15 * 60_000
/**
 * How long an event-started outside work waits for its draft, from when it was made (owner decision 2026-12-03: the
 * safe side is the outside's own inbox — past this a person writes it, and the work goes to a person).
 */
export const OUTSIDE_WORK_DRAFT_WAIT_MS = 30 * 60_000
/** Works a kind of work's events start per company day by default (owners / admins change it, 1–`OUTSIDE_WORK_DAILY_CAP_MAX`). */
export const OUTSIDE_WORK_DAILY_CAP_DEFAULT = 50
export const OUTSIDE_WORK_DAILY_CAP_MAX = 1000

/**
 * A run's state changes, kept per run in order (`ai_run_events`): the run's row is overwritten, so
 * these say who claimed it again and when. Short codes only — never a reason's text or content.
 */
export const AI_RUN_EVENTS = ['claimed', 'finished', 'given_back', 'reconciled', 'refused_stopped'] as const
export type AiRunEvent = typeof AI_RUN_EVENTS[number]

/**
 * An outside operation of a run, by its idempotency key: in_progress (sent, no
 * answer yet), done, unknown (the effect may or may not have happened — a
 * person reconciles), not_done (a person said it did not happen: the key may run again).
 */
export type AiRunOperationState = 'in_progress' | 'done' | 'unknown' | 'not_done'

export const AI_RUN_FAILURE_CLASSES = ['temporary', 'permission', 'bad-input', 'unknown-result'] as const
export type AiRunFailureClass = typeof AI_RUN_FAILURE_CLASSES[number]

/** Where a failure of each class goes (the owner's table, 現行の仕様 §5-2). */
export function failureDestination(cls: AiRunFailureClass): AiRunState {
  switch (cls) {
    case 'temporary': return 'retry_later'
    case 'permission': return 'waiting_setup'
    case 'bad-input': return 'waiting_person'
    case 'unknown-result': return 'waiting_reconcile'
  }
}

/** Wait before the next try after the `attempt`-th temporary failure in a row: 5, 10, 20 … minutes, at most 60. */
export function retryDelayMs(attempt: number): number {
  const n = Math.max(1, Math.floor(attempt))
  return Math.min(60 * 60_000, 5 * 60_000 * 2 ** (n - 1))
}

/**
 * The class of a failed HTTP answer (ACB's own API or what it reports of an
 * outside system): null when it did not fail. A lost answer (`status` 0) and a
 * 5xx of a write are `unknown-result` — the effect may have happened.
 */
export function classifyFailure(answer: { status: number; code?: string | null; write?: boolean }): AiRunFailureClass | null {
  const { status, code } = answer
  if (status >= 200 && status < 300) return null
  if (status === 0) return answer.write === false ? 'temporary' : 'unknown-result'
  if (status === 429 || code === 'GOOGLE_UNAVAILABLE' || code === 'VERSION_CONFLICT' || code === 'RUN_CLAIMED') return 'temporary'
  if (status === 401 || status === 403 || code === 'GOOGLE_CONSENT_NEEDED' || code === 'MISSING_SCOPES') return 'permission'
  if (status >= 500) return answer.write === false || status === 503 ? 'temporary' : 'unknown-result'
  return 'bad-input'
}

/** An idempotency key: chosen by the caller, unique within its run (e.g. `log-meeting-1`). */
export const OPERATION_KEY_RE = /^[A-Za-z0-9._:-]{1,100}$/
/** A failure's reason as a short code (never free text: a reason could carry a customer's name). */
export const FAILURE_CODE_RE = /^[A-Z0-9_]{1,60}$/
/** An app instance's id (random, kept by the app). */
export const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,100}$/
/** A step's name (`minutes-reading`, `task-prep`). */
/**
 * Which procedure an automated AI turn used (owner decision 2026-11-01 「流れを測れる記録」,
 * records.md "Which procedure"): kept on the run at each claim and copied onto every ledger
 * entry written in it. `step` is the app's step (its tools and instructions); `app` the desktop
 * app build that ran it (`X-ACB-Client-Version`: version + commit — the step's definition and
 * first message are that build's code); `plugins` the business / connector plugins turned on
 * for the company then, with their versions (read by the server, not reported by the app).
 * A business plugin's step (`<pluginId>__<step>`, plan C5) also carries `pin`: what the work
 * is pinned to at its first run — the plugin's procedure at a version + fingerprint, or the
 * company Skill used instead with its tree id (plugin-steps.md "Pinned per work"). Read by the
 * server at the claim, never taken from the app. Other steps load no company Skill.
 */
export interface AiRunProcedure {
  step: string
  app: string | null
  plugins: Array<{ id: string; version: string }>
  /** A business plugin's step: the procedure the work is pinned to. Absent on other steps. */
  pin?: PluginStepProcedurePin
  /** A PC job's run (B PR 5a): the job's version it runs, pinned by its approval (its procedure is in that version). */
  job?: { id: string; version: number; fingerprint: string }
  /**
   * An outside work's run (outside-works.md "Reads around a work"): the business plugin and its connector it runs on
   * (`<business>+<connector>` fingerprints), compared before every send and after every answer of the work's reads.
   */
  uses?: { pluginId: string; fingerprint: string }
}

const HEX_ID_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/** A stored pin read back (null when not one). */
export function parseProcedurePin(v: unknown): PluginStepProcedurePin | null {
  if (typeof v !== 'object' || v === null) return null
  const p = v as Record<string, unknown>
  const str = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max
  if (p.source === 'plugin' && str(p.pluginId, 40) && str(p.version, 20) && str(p.fingerprint, 100)) {
    return { source: 'plugin', pluginId: p.pluginId as string, version: p.version as string, fingerprint: p.fingerprint as string }
  }
  if (p.source === 'company_skill' && str(p.skill, 64) && typeof p.fingerprint === 'string' && HEX_ID_RE.test(p.fingerprint)) {
    return { source: 'company_skill', skill: p.skill as string, fingerprint: p.fingerprint }
  }
  return null
}

/** A stored procedure read back (null when absent or not one). */
export function parseAiRunProcedure(raw: string | null | undefined): AiRunProcedure | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<AiRunProcedure>
    if (typeof v?.step !== 'string' || !Array.isArray(v.plugins)) return null
    const pin = parseProcedurePin(v.pin)
    const j = v.job as Record<string, unknown> | undefined
    const job = j && typeof j.id === 'string' && Number.isInteger(j.version) && typeof j.fingerprint === 'string'
      ? { id: j.id, version: j.version as number, fingerprint: j.fingerprint } : null
    const u = v.uses as Record<string, unknown> | undefined
    const uses = u && typeof u.pluginId === 'string' && u.pluginId.length <= 40 && typeof u.fingerprint === 'string' && u.fingerprint.length > 0 && u.fingerprint.length <= 300
      ? { pluginId: u.pluginId, fingerprint: u.fingerprint } : null
    return {
      step: v.step,
      app: typeof v.app === 'string' ? v.app : null,
      plugins: v.plugins.filter((p): p is { id: string; version: string } => typeof p?.id === 'string' && typeof p?.version === 'string'),
      ...(pin ? { pin } : {}),
      ...(job ? { job } : {}),
      ...(uses ? { uses } : {}),
    }
  } catch {
    return null
  }
}

export const AI_RUN_STEP_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/

/** What a person sees for each state (plain Japanese, no machinery). */
export const AI_RUN_STATE_LABELS: Record<AiRunState, string> = {
  running: 'AI が進めています',
  open: 'AI が始めるのを待っています',
  retry_later: '一時的にうまくいかなかったため、少し後にもう一度進めます',
  waiting_setup: '権限が足りないため止まりました。設定を確かめてから「もう一度」を押してください',
  waiting_person: '入力や情報が足りないため止まりました。内容を確かめてください',
  waiting_reconcile: '外への操作の結果が分かりません。相手先で確かめてから続きを進めます',
  done: '終わりました',
}

/** States a run cannot leave without a person (「もう一度」 or reconciliation). */
export const AI_RUN_PERSON_STATES: readonly AiRunState[] = ['waiting_setup', 'waiting_person', 'waiting_reconcile']

/**
 * The record types each built-in 「AI の番」 step may create (`records_create`), one copy for the
 * app's tool filter (`client/shared/ai-turn-steps/registry.ts`) and the server's check of a run's
 * creates (`record-engine/create.ts`, 403 `NOT_IN_STEP`). Text that came from outside starts these
 * runs, so a step makes only what its job needs: a meeting's homework and a message's task are
 * tasks; the others make none. A step not listed here (a business plugin's: the C4 gate) is not
 * narrowed by this table. Adding a type to a step is a deliberate change here, with its prompt.
 */
export const CORE_STEP_CREATE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'minutes-reading': ['task'],
  'inbox-triage': ['task'],
  'follow-up': [],
  'reply-check': [],
  'task-wait-over': [],
}

/** The types a built-in step may create, or undefined when the step is not a built-in one. */
export function coreStepCreateTypes(step: string): readonly string[] | undefined {
  return Object.prototype.hasOwnProperty.call(CORE_STEP_CREATE_TYPES, step) ? CORE_STEP_CREATE_TYPES[step] : undefined
}
