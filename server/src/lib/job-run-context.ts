/**
 * Whether the code runs for a request of a job's run (a run whose subject is a job's occurrence: nobody is there to
 * answer for it), carried across awaits (AsyncLocalStorage, as lib/request-context.ts). Set by the record token's
 * guard (routes/guards.ts) for a token bound to such a run; read at the one way out to a connected service
 * (services/plugins/plugin-connector.ts, injected by the composition), which sends nothing then: a job's run uses no
 * connected service's key (owner decision D3), whichever service led there.
 */
import { AsyncLocalStorage } from 'async_hooks'

const jobRuns = new AsyncLocalStorage<true>()

/** Run `fn` as a request of a job's run (the record token's guard). */
export function asJobRun<T>(fn: () => T): T {
  return jobRuns.run(true, fn)
}

/** Whether this code runs for a request of a job's run (also after awaits). */
export function inJobRun(): boolean {
  return jobRuns.getStore() === true
}
