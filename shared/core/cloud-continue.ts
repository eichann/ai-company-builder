/**
 * Continuing a run in the cloud (クラウド実行 Level 2–3, owner decisions 12/20; the design: ACB開発 inbox 12-20
 * 「クラウド実行 Level2_3 設計」). A job of placement `auto` (「自動」, schema 6) runs on its responsible person's PC; the cloud
 * runner continues **the same run** — one run, one generation counter — when:
 *
 * - `handover` (Level 2): the PC holding the run handed it over itself (the run machine's `hand_over`: held at its
 *   generation → `open`, the lease returned), and a continuation delivery was made in the same transaction;
 * - `lease_lost` (Level 3): the run is still `running` but its lease ran out (the PC — or a cloud runner — vanished). A run
 *   that failed, waits for a person or was stopped is never `running`, so it is never picked up here.
 *
 * Either way it continues only with nothing unsettled outside, with time left inside its approved minutes (counted from the
 * run's first claim: a continuation never extends them), and — asked by the dispatch with this — the stop, the member's
 * rights, the quota wait and the company's limits (`cloud-run-limits.ts`). One writer at a time is the run machine's: a
 * continuation claims the run, which raises its generation; every older generation's write is refused.
 *
 * A **confirmed step** (`job_run_steps`): one meeting's note, written by the run's holder at its generation and stored by
 * ACB — what a continuation reads back instead of doing that meeting again. What the note says is the AI's (unverified, like
 * the やること's title); ACB vouches only that the holder wrote it for a meeting of the run's turn.
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */

/** A cloud runner's device on a run (`claimCloud`: `cloud-<runner id>`). A PC's claim may never use it. */
export const CLOUD_DEVICE_PREFIX = 'cloud-'
export const isCloudDevice = (deviceId: string | null | undefined): boolean => typeof deviceId === 'string' && deviceId.startsWith(CLOUD_DEVICE_PREFIX)

/** Why a delivery hands a run to the cloud: a scheduled cloud job's occurrence, or a continuation of an `auto` job's run. */
export const CLOUD_DELIVERY_REASONS = ['scheduled', 'handover', 'lease_lost'] as const
export type CloudDeliveryReason = typeof CLOUD_DELIVERY_REASONS[number]
export type CloudContinueReason = Exclude<CloudDeliveryReason, 'scheduled'>
export const isContinuation = (reason: CloudDeliveryReason): reason is CloudContinueReason => reason !== 'scheduled'

/** A run is not continued (nor handed over) with less of its approved minutes left than this: the runner could not finish. */
export const CLOUD_CONTINUE_MIN_LEFT_MS = 3 * 60_000

/** A confirmed step's note at most (the やること's summary's size). */
export const JOB_STEP_NOTE_MAX = 300
/** A step's key: the id of the meeting it covers (one of the run's turn: checked by the server). */
export const JOB_STEP_KEY_RE = /^[A-Za-z0-9._:@-]{1,200}$/
/** Steps one occurrence keeps at most (a turn reads ten meetings — more only when recorded at the same moment). */
export const JOB_STEPS_MAX = 50

export interface ContinueRunLike {
  state: string
  claimExpiresAt: string | null
  retryAt?: string | null
}

export type ContinueRefusal =
  | 'NOT_AUTO' // the job is not 「自動」
  | 'NOT_RUNNING' // the occurrence is not running this run
  | 'HELD' // somebody holds the run now (a live lease): never a second runner
  | 'NOT_LOST' // not handed over, and not running with its lease run out (failed, waiting, stopped, done)
  | 'RESULT_UNKNOWN' // an outside operation is in flight or unknown: a person reconciles first
  | 'TOO_LATE' // too little of the approved minutes is left

/**
 * Whether this run may be continued in the cloud now for this reason (the one judgement the reservation, the start and the
 * runner's claim ask). `deadlineMs`: the run's first claim + its approved minutes.
 */
export function continueWhyNot(i: {
  auto: boolean
  occurrenceRunsIt: boolean
  run: ContinueRunLike | null
  reason: CloudContinueReason
  unsettled: boolean
  deadlineMs: number
  nowMs: number
}): ContinueRefusal | null {
  if (!i.auto) return 'NOT_AUTO'
  if (!i.occurrenceRunsIt || i.run === null) return 'NOT_RUNNING'
  const live = i.run.state === 'running' && i.run.claimExpiresAt !== null && Date.parse(i.run.claimExpiresAt) > i.nowMs
  if (live) return 'HELD'
  // Handed over (or continued before): given back (`open`), or a temporary failure whose retry time has come — the PC may be
  // gone, so the cloud takes it up again (Codex on the runner's wiring). Lost: still `running` with its lease run out.
  const retryDue = i.run.state === 'retry_later' && !!i.run.retryAt && Date.parse(i.run.retryAt) <= i.nowMs
  const lost = i.reason === 'handover' ? i.run.state === 'open' || retryDue : i.run.state === 'running'
  if (!lost) return 'NOT_LOST'
  if (i.unsettled) return 'RESULT_UNKNOWN'
  if (i.deadlineMs - i.nowMs < CLOUD_CONTINUE_MIN_LEFT_MS) return 'TOO_LATE'
  return null
}

/** Where an occurrence's run is, as the member is told (`continueLine`). */
export type ContinueWhere =
  | 'pc' // the PC runs it, and the cloud may continue (「自動」)
  | 'pc_only' // the PC runs it, and only the PC (「このPCのみ」)
  | 'handing' // the cloud is being started to continue it
  | 'cloud' // the cloud runs it
  | 'person' // an outside result is unknown: a person reconciles first
  | 'done'

/** The one line a member reads about a running occurrence (design §8; the source memo's §3.1 one-liners). */
export function continueLine(where: ContinueWhere, confirmed: number, total: number): string {
  const progress = total > 0 ? `${total}件中${confirmed}件のまとめが終わりました。` : ''
  switch (where) {
    case 'pc': return `${progress}PC を閉じても続けられます。`
    case 'pc_only': return 'この PC で進めています。閉じると、次に開くまで待ちます。'
    case 'handing': return `保存済みの${confirmed}件分を確かめ、クラウドで続ける準備をしています（始まるまで10分ほどかかることがあります）。`
    case 'cloud': return `クラウドで続けています（${confirmed}件まで終わっています）。`
    case 'person': return '外への操作の結果を確かめられませんでした。確かめるまで続けません。'
    case 'done': return '終わりました。'
  }
}
