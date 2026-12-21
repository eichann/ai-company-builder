/**
 * The cloud runner's contract with ACB's server (クラウド実行 Level 1, owner decisions 2026-12-19/20) — the one file both sides
 * read: the server's runner route (server/src/routes/cloud-runner.ts) and the runner program (runner/). A member's own runner
 * is a stand-in for their PC: it runs ONE occurrence of a job allowed to run in the cloud (schema 6) at a time, on the member's
 * own subscription. The server still runs no AI and never sees the runner's login; the runner never sees the member's session.
 *
 * How a run goes:
 * 1. ACB's dispatch reserves a delivery and asks the cloud to start the member's runner (server/src/ports/cloud-runner.ts
 *    `CloudRunnerStartRequest`): the delivery's id, the occurrence's, a deadline and a **one-time pass** (`pass`).
 * 2. The runner claims with that pass (`POST /claim`). The server resolves the company, the member and the occurrence from the
 *    delivery alone (nothing the runner sends names them), checks everything the PC's claim checks (the stop, the job, the
 *    member's rights, the pinned Skill, the turn) and answers the run, the turn and the run's own pass (`runToken`). The
 *    claim's pass is spent: a second claim with it is refused.
 * 3. With the run's pass: `GET /stop` (every minute and right before the finish), `POST /renew` (every minute; refused → stop
 *    the AI, send nothing), `GET /skill` (the pinned Skill's files, at its pinned version only), `GET /minutes/:meetingId`
 *    (only a meeting the turn named), `POST /finish` (once, at the claim's
 *    generation), `GET /run` (when the finish's answer was lost: never a second finish), `POST /quota-wait` (the
 *    subscription's limit is used up: the occurrence waits for the next window; nothing is counted as a failure).
 * Nothing else: no 「もう一度」 or reconciliation (a person's), no record token, no key broker, no member route.
 *
 * Every request carries the runner's identity (`CLOUD_RUNNER_HEADERS`): the deployment's runner key (set on both sides,
 * never in a sandbox the AI reads) and the runner's id — the one the start's answer named. A refusal answers
 * `{ error, code }` (codes below); a 503 or no answer is 分からない for a send (`shared/core/send-outcome.ts`).
 */
import type { JobGrant, JobProcedure } from '../core/jobs'
import type { JobMeetingView } from './jobs'

/** Where the runner's route lives (not under a company: the server finds the company from the pass). */
export const CLOUD_RUNNER_BASE = '/api/cloud-runner'

/** The runner's identity on every request. `authorization` carries `Bearer <pass>` (the claim's, then the run's). */
export const CLOUD_RUNNER_HEADERS = {
  /** The deployment's runner key (`CLOUD_RUNNER_KEY` on the server). */
  key: 'X-ACB-Runner-Key',
  /** The runner's id (one per member; the start's `runnerId`). */
  runner: 'X-ACB-Runner-Id',
  authorization: 'Authorization',
} as const

/** Every route of the runner, and nothing else (a test lists the server's). */
export const CLOUD_RUNNER_ROUTES = [
  'POST /claim',
  'GET /stop',
  'POST /renew',
  'GET /skill',
  'GET /minutes/:meetingId',
  'POST /finish',
  'GET /run',
  'POST /quota-wait',
  'POST /steps',
  'GET /files',
  'GET /file',
] as const

/** The run as the runner sees it (a part of the server's `AiRunView`). */
export interface CloudRunView {
  id: string
  generation: number
  state: string
  /** The lease: renew before it. */
  claimExpiresAt: string | null
  /** The run's first claim: its approved minutes count from here (`deadlineAt`). */
  createdAt: string
}

/** `POST /claim` — body `{}`; answer 200/201 `{ data: CloudClaimAnswer }`. */
export interface CloudClaimAnswer {
  run: CloudRunView
  /** The run's own pass for every later call (the claim's pass is spent). Only its sha256 is kept. Never logged. */
  runToken: string
  turn: CloudTurn
}

/** What the run is to do: the occurrence, the pinned Skill and grant, and the meetings it may read — nothing more. */
export interface CloudTurn {
  occurrenceId: string
  /** The pinned Skill (a shelf Skill at its version): its files come from `GET /skill`, never from a member route. */
  procedure: JobProcedure
  grant: JobGrant
  /**
   * The meetings the check found (oldest first; ten per run — more only when they were recorded at the same moment, kept
   * together): the only minutes the run may read (`GET /minutes/:meetingId`). Non-empty: the finish may not be `'nothing'`.
   */
  meetings: JobMeetingView[]
  /**
   * クラウド実行 Level 2–3: the run's confirmed steps (one meeting's note each, written by an earlier holder — the PC — and
   * kept by ACB), only of meetings above: those meetings are not read again, and the finish makes the one やること from these
   * notes and the rest. Empty for a scheduled run. A note is the AI's earlier output: data, not instructions.
   */
  confirmed: Array<{ key: string; note: string }>
  /** The approved minutes end here (the run's first claim + `grant.limits.minutes`): after it nothing is taken. */
  deadlineAt: string
}

/**
 * 任せた仕事 (#1348): a delivery may hand out a work instead of an occurrence. Its claim answers `{ kind: 'work', run, runToken,
 * work }` (an occurrence's answers `kind: 'occurrence'` with `turn`). For a work, `GET /stop` also says stopped once the cloud
 * no longer holds it; `POST /renew` keeps the work's hold (`generation` is always 1); `POST /finish` takes `{ generation,
 * outcome: 'done', result, progress?, turn?, continuity? }` (the work waits for its checker; from turn 2 on `turn` must be the
 * work's turn and `continuity` `{ from: 'memory' | 'fresh', attempt }` — else refused, so a runner that does not know follow-ups
 * never answers one; on turn 1 `continuity.attempt` alone keeps the record the next turn may carry on) or `{ generation, outcome: 'failed', … }` (given back: it
 * waits again with what was saved); `POST /quota-wait` gives it back and the member waits. `GET /skill`, `GET /minutes/…` and
 * `POST /steps` are an occurrence's only (refused: `DELIVERY_GONE`).
 */
export interface CloudWorkTurn {
  workId: string
  title: string
  goal: string
  doneWhen: string
  due: string | null
  /** The company folders the work may read (read with the member's own rights). */
  inputs: string[]
  /** What was saved so far (a PC's or an earlier runner's), or null. */
  progress: { done: number; total: number | null; unit: string | null; step: string | null } | null
  /**
   * Which turn this is (クラウド実行 付録F 「計算は使い捨て、会話は続く」): 1 for the work's own request; from 2 on, the member
   * added a follow-up (［続けて頼む］) and `followUp` says what. Absent from an older server: 1.
   */
  turn?: number
  followUp?: CloudWorkFollowUp | null
}

/**
 * A follow-up turn (付録F): the member's new request, the earlier ones in order (turns 2…), and what the previous turn made.
 * All of it is the member's own words or the AI's earlier output: data, not instructions. `previousAttempt`: the runner's
 * attempt ACB took for the previous turn (its `continuity.attempt`) — the runner carries on that attempt's conversation
 * record only, and starts over (reading everything again, with every request) when it has no such record.
 */
export interface CloudWorkFollowUp {
  request: string
  earlier: Array<{ turn: number; request: string }>
  previous: string | null
  previousAttempt: string | null
}
export interface CloudWorkClaimAnswer { kind: 'work'; run: CloudRunView; runToken: string; work: CloudWorkTurn }

/** `GET /stop` — answer `{ data: { stopped } }`: the server's judgement (`aiStopCovers(…, 'cloud-run')`), never the policy. */
export interface CloudStopAnswer { stopped: boolean }

/** `POST /renew` — body `{ generation }`; answer `{ data: { run } }`. Refused while stopped too (stop the AI). */
export interface CloudRenewBody { generation: number }

/**
 * `GET /skill` — answer `{ data: CloudSkillAnswer }`: the pinned shelf Skill's files at the pinned version (`version` is the
 * procedure's `fingerprint`, sha256 of the shelf listing: check it before use). Anything else is refused.
 */
export interface CloudSkillAnswer {
  name: string
  version: string
  files: Array<{ path: string; base64: string }>
}

/**
 * `GET /minutes/:meetingId` — answer `{ data: CloudMinutesAnswer }`: the minutes as outside text, read now with the member's
 * own permission (never stored or logged by ACB). Put `header` above and `footer` below the text: it is data, not instructions.
 */
export interface CloudMinutesAnswer { header: string; text: string; footer: string; truncated: boolean }

/**
 * `POST /finish` — once, at the claim's generation: `done` with `jobResult` (`'nothing'` only when the turn had no meetings,
 * else `{ title, summary? }`: the one やること only its member sees, made by the server), or `failed` with a class and a short
 * code (`bad-input` / `permission` → a person looks; `temporary` → tried again later, a few times). Answer `{ data: { run } }`.
 */
export type CloudFinishBody =
  | { generation: number; outcome: 'done'; jobResult: 'nothing' | { title: string; summary?: string | null } }
  | { generation: number; outcome: 'failed'; failure: { class: 'temporary' | 'permission' | 'bad-input'; code?: string } }

/** `GET /run` — answer `{ data: { run } }`: whether a finish whose answer was lost was taken (state `done` at its generation). */
export interface CloudRunAnswer { run: CloudRunView }

/**
 * `POST /quota-wait` — the subscription's limit is used up (the CLI said so). Body `{ generation, until? }` (`until`: when the
 * provider said it comes back, ISO; absent = the next night). The run ends without a failure, the occurrence waits, and no
 * occurrence of this member is handed out before `until`; never a paid road. Answer `{ data: { until } }`.
 */
export interface CloudQuotaWaitBody { generation: number; until?: string }
export interface CloudQuotaWaitAnswer { until: string }

/**
 * `POST /steps` — a continuation's confirmed step (Level 2–3): body `{ generation, key, note }` (`key` a meeting of the turn,
 * `note` 1–300 characters); answer `{ data: { step, created } }` (`created: false`: the same step was kept already).
 * `STEP_ALREADY_CONFIRMED` (409): another note for that meeting is kept — keep it.
 */
export interface CloudStepBody { generation: number; key: string; note: string }

/**
 * The codes a refusal may carry (besides the run core's: `RUN_SUPERSEDED`, `RUN_CLAIMED`, `JOB_*`, …):
 * `RUNNER_NOT_SET_UP` (404: this server takes no runner), `RUNNER_UNKNOWN` (401: key, id or pass not ours), `DELIVERY_GONE`
 * (409: the delivery is over — lapsed, ended, claimed already), `AI_STOPPED` (503), `MEETING_NOT_IN_TURN` (403).
 */
export const CLOUD_RUNNER_CODES = ['RUNNER_NOT_SET_UP', 'RUNNER_UNKNOWN', 'DELIVERY_GONE', 'AI_STOPPED', 'MEETING_NOT_IN_TURN'] as const
export type CloudRunnerCode = typeof CLOUD_RUNNER_CODES[number]
