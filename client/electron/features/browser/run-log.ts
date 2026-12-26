// What of a run's log its server is sent at the end. The app keeps every step of the run; how many the server takes is what
// it told at the start (`BrowserRunStarted.logSteps`). One from before that takes 60 steps and no count, and refuses the
// whole log for one more of either (the run would then keep the domain's lock until its lease): it is sent just that.
import { BROWSER_RUN_LIMITS, type BrowserRunLogStep, type BrowserRunWriteStep } from '../../../../shared/core/browser-run-log'
import type { BrowserRunFinish } from '../../../../shared/types/browser-runs'

/** `started`: the server's answer to the run's start. Steps past what it keeps are counted; a write done after them stands after the last one sent. */
export function runLogFor(started: unknown, steps: readonly BrowserRunLogStep[], writes: readonly BrowserRunWriteStep[] = []): Pick<BrowserRunFinish, 'steps' | 'stepsLeftOut' | 'writes'> {
  const told = (started as { logSteps?: unknown } | null)?.logSteps
  const counts = Number.isSafeInteger(told) && (told as number) >= 1
  const sent = steps.slice(0, counts ? (told as number) : BROWSER_RUN_LIMITS.steps)
  return {
    steps: sent,
    ...(counts && steps.length > sent.length ? { stepsLeftOut: steps.length - sent.length } : {}),
    ...(writes.length > 0 ? { writes: writes.map(w => ({ ...w, after: Math.min(w.after, sent.length) })) } : {}),
  }
}
