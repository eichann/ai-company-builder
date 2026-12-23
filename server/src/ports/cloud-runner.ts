/**
 * Cloud runs (クラウド実行 Level 1): the deliveries ACB keeps (db/schema/cloud-deliveries.ts) and the one thing ACB asks of
 * the cloud — start a member's own runner for one delivery (`CloudRunnerStarter`). The server never runs AI and never holds
 * the runner's login: what goes to the starter is ids, a deadline and the delivery's one-time pass (ACB's own, for the
 * runner's claim) — never a meeting's text, a result or a member's session.
 */
import type { CloudDeliveryReason } from '../../shared/core/cloud-continue'

/** A delivery's state: open while `reserved` / `started` / `claimed`; every other state is final. */
export type CloudDeliveryState = 'reserved' | 'started' | 'claimed' | 'ended' | 'lapsed' | 'refused' | 'quota_wait'
export const CLOUD_DELIVERY_OPEN: readonly CloudDeliveryState[] = ['reserved', 'started', 'claimed']

export interface CloudDeliveryRow {
  companyId: string
  id: string
  occurrenceId: string
  attempt: number
  userId: string
  state: CloudDeliveryState
  deadlineAt: string
  /** The company date the night it counts against began on (`cloudNightOf`). */
  night: string
  /** The approved minutes it counts against the night's cap. */
  minutes: number
  runnerId: string | null
  externalStartId: string | null
  /** sha256 (hex) of the one-time pass the runner claims with; null until the start is asked. */
  passHash: string | null
  /** sha256 (hex) of the run's own pass, handed at the claim (PR 3). */
  runTokenHash: string | null
  runId: string | null
  /** The run's generation this delivery's claim made (a work's): what its runner looks up after the run went on. */
  runGeneration?: number | null
  outcomeCode: string | null
  quotaUntil: string | null
  /** Why it was made: a scheduled cloud job's occurrence, or a continuation of an `auto` job's run (Level 2–3). */
  reason: CloudDeliveryReason
  /**
   * What it hands out (#1348): a job's occurrence (`occurrenceId` its id), or a 任せた仕事 (`occurrenceId` holds the work's id —
   * the subject's id — and `leaseId` the work's hold id for this offer). Absent on a row written before: an occurrence.
   */
  kind?: 'occurrence' | 'work'
  leaseId?: string | null
  createdAt: string
  updatedAt: string
}

export type CloudDeliveryChange = Partial<Pick<CloudDeliveryRow,
  'state' | 'deadlineAt' | 'runnerId' | 'externalStartId' | 'passHash' | 'runTokenHash' | 'runId' | 'runGeneration' | 'outcomeCode' | 'quotaUntil'>>

/** The deliveries of every company (the runner's route finds one by its pass alone). */
export interface CloudDeliveryRepository {
  /** false when an open one of the occurrence or the member is there already, or this attempt exists (nothing written). */
  insert(row: CloudDeliveryRow): boolean
  /** Change a delivery still in one of `from`; false = it was not (someone moved it first). */
  move(companyId: string, id: string, from: readonly CloudDeliveryState[], change: CloudDeliveryChange, at: string): boolean
  byId(companyId: string, id: string): CloudDeliveryRow | null
  byPassHash(passHash: string): CloudDeliveryRow | null
  byRunTokenHash(runTokenHash: string): CloudDeliveryRow | null
  /** The company's open deliveries (oldest first). */
  open(companyId: string): CloudDeliveryRow[]
  /** Every delivery of an occurrence, oldest attempt first. */
  ofOccurrence(companyId: string, occurrenceId: string): CloudDeliveryRow[]
  /** A member's deliveries that count against a day (`cloudDayOf`; every state but `refused`). */
  ofNight(companyId: string, userId: string, night: string): CloudDeliveryRow[]
  /** Close a reserved delivery no start was asked for yet (no pass): false when another server already gave it one. */
  closeUnstarted(companyId: string, id: string, state: 'ended' | 'lapsed', outcomeCode: string, at: string): boolean
  /** The delivery a work's offer made, by its hold id (the offer is idempotent per hold id). */
  byLease(companyId: string, leaseId: string): CloudDeliveryRow | null
  /** A member's open deliveries (their runs in flight, counted against `CloudLimits.runsAtOncePerMember`). */
  openOfMember(companyId: string, userId: string): CloudDeliveryRow[]
  /** The company's stored cloud limits (JSON of what it changed), or null: the defaults. */
  limits(companyId: string): string | null
  setLimits(companyId: string, limits: string, by: string, at: string): void
  /** Give a reserved delivery its one-time pass's hash — only once (false: not reserved any more, or a pass was given). */
  issuePass(companyId: string, id: string, passHash: string, at: string): boolean
  /** Until when the member's subscription waits for its quota (ISO), or null. */
  quotaWaitUntil(companyId: string, userId: string): string | null
  /** The member's subscription waits until `until` (kept when a later one is already there). */
  waitForQuota(companyId: string, userId: string, until: string, at: string): void
}

/** What ACB asks the cloud: start this member's runner for this one delivery. */
export interface CloudRunnerStartRequest {
  deliveryId: string
  companyId: string
  userId: string
  occurrenceId: string
  /** `work`: `occurrenceId` is a 任せた仕事's id (#1348). Absent: an occurrence. */
  kind?: 'work'
  attempt: number
  /** The runner must claim by then (else the delivery lapses and the next scan may try again). */
  deadlineAt: string
  /** The one-time pass the runner claims with (only its sha256 is kept). Never logged. */
  pass: string
}

/**
 * The starter's answer. `accepted`: the member's runner took it (`runnerId`: the runner, which then claims with the pass —
 * and only that runner may). Else a short code: `BUSY` (one at a time), `QUOTA_WAIT` (the subscription's limit is used up,
 * until `quotaWaitUntil` when known), `NOT_CONNECTED`, `CAPACITY`, `REVOKED`, … — never words.
 */
export type CloudRunnerStartAnswer =
  | { accepted: true; runnerId: string; externalStartId: string }
  | { accepted: false; code: string; quotaWaitUntil?: string | null }

/**
 * Start a member's runner (the Cloudflare adapter comes with the runner; tests use a fake). Must be idempotent per
 * `deliveryId`: asked twice (a lost answer), the same start answers. A throw counts as no answer (the delivery stays
 * reserved and lapses at its deadline).
 */
export interface CloudRunnerStarter {
  start(request: CloudRunnerStartRequest): Promise<CloudRunnerStartAnswer>
  /**
   * Can the member's runner carry on this conversation of a work's (`conversationId`: the id it gave at a finish) if it were
   * started now? false: dropped, expired, or not with the subscription connected now. null: no answer, or a runner that does
   * not know the question.
   */
  conversationKept?(companyId: string, userId: string, workId: string, conversationId: string): Promise<boolean | null>
}

/**
 * The member's own connection to their runner (their subscription's login lives in the runner, sealed; ACB never holds it):
 * the page they connect on, and what ACB may show of it.
 */
/** What the member's screen reads of their runner (never the login). */
export interface CloudRunnerConnectionView {
  connected: boolean
  /** Which subscription is connected (the runner's names), or null. */
  cli: 'claude' | 'codex' | null
  expiresAt: string | null
  quotaWaitUntil: string | null
  lastRunAt: string | null
}

export interface CloudRunnerConnections {
  /** The page the member connects their subscription on (valid 15 minutes, once). */
  connectLink(companyId: string, userId: string, label: string): Promise<string>
  status(companyId: string, userId: string): Promise<CloudRunnerConnectionView | null>
}
