/**
 * Runs the 任せた仕事 hand-over (services/works/works.ts `sweep`): every minute, one sweep per company — a PC's hold that
 * lapsed lets the work wait again, and a waiting work the cloud may take is offered to the dispatch. The server never runs
 * a work. One scheduler per server process, started by index.ts; a run still going is not overlapped; a failed run is
 * logged (its name only). Timers are unref'd.
 */
import type { RetentionSchedule } from './agent-event-retention'
import { logError } from './error-log'

export const scheduleWorkHandover = (runOnce: () => Promise<unknown>, options: { intervalMs?: number } = {}): RetentionSchedule =>
  everyMinute(runOnce, error => logError('works', 'hand-over sweep failed', error), options)

/** The removal of the runner records of members who left (services/jobs/runner-removals.ts): the same clock, its own run. */
export const scheduleRunnerRemovals = (runOnce: () => Promise<unknown>, options: { intervalMs?: number } = {}): RetentionSchedule =>
  everyMinute(runOnce, error => logError('cloud-runner', 'runner record removal failed', error), options)

function everyMinute(runOnce: () => Promise<unknown>, failed: (error: unknown) => void, options: { intervalMs?: number }): RetentionSchedule {
  let running = false
  const run = () => {
    if (running) return
    running = true
    runOnce().catch(failed).finally(() => { running = false })
  }
  const every = setInterval(run, options.intervalMs ?? 60_000)
  every.unref?.()
  return { stop() { clearInterval(every) } }
}
