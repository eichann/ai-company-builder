/**
 * Remove a member's runner record when they leave. The database marks the number as the membership ends
 * (db/schema/member-runners.ts), so leaving never waits for the runner and never fails with it; this asks the runner again,
 * every sweep, until it says it is done. A stopped AI marks nothing: a stop is for a while, and the member connects once.
 */
import type { Clock } from '../../ports/clock'
import type { MemberRunnerRepository, RunnerRecordRemover } from '../../ports/member-runners'
import { logAmount, type SafeLog } from '../../lib/error-log'

/** How many runners one sweep asks (side by side; the ones asked longest ago first, so one that never answers holds up none). */
const ASKED_AT_ONCE = 10
const DAY_MS = 24 * 60 * 60_000

export interface RunnerRemovalsDeps {
  runners: MemberRunnerRepository
  /** Null: cloud runs are not set up on this server (the marks wait, and nobody is told: there is no runner to look at). */
  remover: RunnerRecordRemover | null
  clock: Clock
  log: SafeLog
}

export function createRunnerRemovals(deps: RunnerRemovalsDeps) {
  const { runners, clock } = deps

  /** Told once one has waited longer than a day, and then at most once a day (a restart does not tell again). */
  function tellOperator(): void {
    const w = runners.waiting()
    if (w.oldestMarkedAt === null) return
    const nowMs = clock.nowMs()
    const ageMs = nowMs - Date.parse(w.oldestMarkedAt)
    if (ageMs <= DAY_MS || (w.lastWarnedAt !== null && nowMs - Date.parse(w.lastWarnedAt) < DAY_MS)) return
    runners.warned(clock.now())
    deps.log.warn('cloud-runner', 'runner records wait to be removed', { count: w.count, oldest: logAmount(ageMs / 3_600_000, 'h') })
  }

  return {
    async sweep(): Promise<void> {
      const remover = deps.remover
      if (!remover) return
      const done = await Promise.all(runners.toRemove(ASKED_AT_ONCE).map(async runnerId => {
        runners.asked(runnerId, clock.now())
        const gone = await remover.remove(runnerId).catch(() => false)
        if (gone) runners.confirmed(runnerId, clock.now())
        return gone
      }))
      const count = done.filter(Boolean).length
      if (count > 0) deps.log.info('cloud-runner', 'runner records removed', { count })
      tellOperator()
    },
  }
}
