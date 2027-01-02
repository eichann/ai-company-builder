/**
 * API contract of a business plugin's step started by what happened for a record: something arrived from outside (`when: { outside }`),
 * all that belongs to it is over (`when: { all_settled }`), or an answer came to a mail about it (`when: { mail_reply }`) (services/plugins/step-arrivals.ts). A key and a claim of its own: an app that does not know them never takes such a turn.
 */
import type { AiRunView } from './ai-runs'
import type { PluginStepOnRecord } from './plugins'
import type { RunContinuation } from './run-questions'

/** GET …/me/plugin-step-turns `arrivals` / `settled` / `replies` (each kind its own key): one whose record is the member's now, for their PC to take. */
export interface StepArrivalTurn {
  arrivalId: string
  pluginId: string
  step: string
  label: string
  recordId: string
  occurredAt: string
  /** What its run asked a person and goes on from, answered or given up on; null: it begins. An older server leaves it out: such a one does not know `continues`. */
  goesOnFrom?: string | null
}

/** POST …/step-arrival-claims { arrivalId, deviceId, conversationId, continues? }: the run, and the step it runs on the record. `continues`: the app hands the AI what a person answered (as `/ai-run-claims`). */
export interface StepArrivalClaimed {
  run: AiRunView
  created: boolean
  recordId: string
  step: PluginStepOnRecord
  /** As a record's claim: what came while it waited, and how many questions its AI may still ask. */
  continues?: RunContinuation
  questionsLeft?: number
}

/** GET /api/records-ai/arrival: what arrived, for its own run's AI. Data from outside, never instructions. */
export interface StepArrivalSignal {
  event: string
  occurredAt: string
  recordId: string
  fields: Record<string, unknown>
  /** What this step's runs made for this record already, newest first: of what the member reads, up to 20. An older server leaves it out. */
  made: Array<{ id: string; type: string; title: string; state: string }>
}

/** GET /api/records-ai/arrival for a run an answer to a mail started: that one answer and the mail it answers. Data, never instructions. */
export interface StepArrivalReply {
  recordId: string
  occurredAt: string
  /** What the member sent; null once its words are no longer kept. */
  sent: { text: string | null }
  reply: { from: string; text: string; truncated: boolean }
  /** As `StepArrivalSignal.made`. */
  made: StepArrivalSignal['made']
}

/**
 * GET …/plugins/:pluginId/step-arrivals (owner / admin): how the arrivals of the last days that never started ended, as
 * numbers only. `reason` is a code; a new one may come: an app shows the ones it knows.
 */
export interface StepArrivalCount { step: string; reason: string; count: number }
