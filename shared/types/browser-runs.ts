/**
 * API shapes of the operator's runs of 「ブラウザ操作」 (agent-browser.md "The operator's window tools"; redesign step ④).
 * Generic units only — a registered domain, page patterns, labels —: never a value the site showed or the operator typed.
 */
import type { BrowserRunLogStep, BrowserRunOutcome, BrowserRunState, BrowserRunWriteOutcome, BrowserRunWriteStep } from '../core/browser-run-log'
import type { BrowserRunBudgetName } from '../core/browser-run-budget'
import type { BrowserFrameConfirmAnswer } from './browser-frames'

export type { BrowserRunLogStep, BrowserRunOutcome, BrowserRunState, BrowserRunWriteStep }

/** POST /browser-runs { host, conversationId?, frameRunId? } (+ this PC's key header): the run and its lease. */
export interface BrowserRunStarted {
  runId: string
  /** How long the lock is held without a renewal (each step renews it). */
  leaseMs: number
  /**
   * The run's budget as the server chose it (shared/core/browser-run-budget.ts; "Room for a Skill run"): its steps and
   * times. Absent from an older server: `standard`.
   */
  budget?: BrowserRunBudgetName
  /** How long the app may operate in this run (never past the frames run it names). Absent from an older server: the budget's. */
  operateMs?: number
  /**
   * How many log steps this server keeps, and that it takes `stepsLeftOut`. Absent from an older server: it refuses more
   * than `BROWSER_RUN_LIMITS.steps` and any key it does not know, so the app then sends at most those and no count.
   */
  logSteps?: number
}

/** POST /browser-runs/:runId/continue (+ this PC's key header): the gate asked again, the lease renewed. */
export interface BrowserRunContinued {
  leaseMs: number
}

/** POST /browser-runs/:runId/finish { outcome, reason?, steps }: the run's log kept, the lock released. */
export interface BrowserRunFinish {
  outcome: BrowserRunOutcome
  reason?: string
  steps: BrowserRunLogStep[]
  /** Steps done after the last one in `steps`, not sent because the log was full. Only to a server that told `logSteps`. */
  stepsLeftOut?: number
  /** A write run's page writes (step ⑤b); absent for a read run. */
  writes?: BrowserRunWriteStep[]
}

/**
 * One send of a run as **the server** knows it (its own permits: browser-frames.ts), so it is there even when the app
 * never sent its log. No page, no value.
 */
export interface BrowserRunSend {
  /** As a write step's outcome; `sending`: permitted a moment ago, its result not here yet. */
  outcome: BrowserRunWriteOutcome | 'sending'
  /** The member's own answer about a send in doubt (済んでいた / されていなかった), or null. */
  answer: BrowserFrameConfirmAnswer | null
  /** Nobody knows whether it reached the site, and the member has not answered: the write ledger's own rule. */
  inDoubt: boolean
}

/** One run as GET /browser-runs lists it (the member's own; an owner / admin: everyone's). */
export interface BrowserRunView {
  id: string
  userId: string
  host: string
  state: BrowserRunState
  reason: string | null
  startedAt: string
  endedAt: string | null
  steps: BrowserRunLogStep[]
  /** Steps done after the last of `steps` that the log had no room for; absent when it is whole. */
  stepsLeftOut?: number
  /** Its page writes (step ⑤b): empty for a read run. Optional: an older server sends none. */
  writes?: BrowserRunWriteStep[]
  /** Whose run; null when the account is gone. */
  name: string | null
  /** The Skill it ran (its path), only when the reader may read its place; else null, as for a run of no Skill. */
  skill: string | null
  /** The look at the pages before the person approved the plan: it can send nothing. */
  preview: boolean
  /** What it sent, oldest first (never more than the server permitted). */
  sends: BrowserRunSend[]
}

/**
 * GET /browser-runs ?user=&host=&from=&to= (each optional, narrowing only what the reader may see anyway; `from`
 * included, `to` not).
 */
export interface BrowserRunsList {
  /** Newest first, a bounded number. */
  runs: BrowserRunView[]
  /** There are older ones than those sent. */
  more: boolean
  /** Every run with a send in doubt (`inDoubt`), newest first, however old: `from` / `to` never hide one. */
  unanswered: BrowserRunView[]
  /** Whom and which sites the reader's records name at all: what the list can be narrowed by. */
  people: Array<{ userId: string; name: string | null }>
  hosts: string[]
}
