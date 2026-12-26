/**
 * The run events the app really writes today, out of the contract's kinds (shared/core/run-events.ts). The contract is
 * ahead of the app: a plugin's demo may play a kind the app does not send yet, and the plugin kit says so from this list
 * (plugin-kit/src/demo/not-yet.ts), so a kind the app starts to send loses its mark with no change in the kit.
 *
 * The list cannot fall behind: `write` in electron/features/plugin-steps/runs.ts takes these kinds only (type), and
 * tests/run-events-sent.test.ts refuses one that nothing there writes. Pure.
 */
import type { RunEventKind } from '../../shared/core/run-events'

export const APP_RUN_EVENT_KINDS = [
  'run_started', 'activity', 'ask', 'answered', 'confirm', 'confirm_unsure', 'confirmed', 'cancelled', 'run_stopped', 'run_done', 'run_failed',
] as const satisfies readonly RunEventKind[]
export type AppRunEventKind = typeof APP_RUN_EVENT_KINDS[number]

/**
 * What the app may still write once a confirm of the run has closed: another draft's confirm, or an end. The confirm is
 * opened only when the AI's turn is over (runs.ts `openNextConfirm`), so nothing of the AI's follows a send.
 */
export const APP_KINDS_AFTER_CONFIRM: readonly AppRunEventKind[] = ['confirm', 'confirm_unsure', 'confirmed', 'cancelled', 'run_stopped', 'run_done', 'run_failed']
