/**
 * The AI action log's retention (services/agent-events.ts `prune`): once a
 * few seconds after the server starts, then every day. Timers are unref'd so
 * they never keep the process alive; a failed run is logged (counts only) and
 * the next one tries again.
 */
import { logError, logInfo, type LogLine } from './error-log'

export interface RetentionSchedule {
  stop(): void
}

export function scheduleAgentEventRetention(
  prune: () => Promise<{ deleted: number }>,
  options: { initialDelayMs?: number; intervalMs?: number; log?: LogLine } = {},
): RetentionSchedule {
  const initialDelayMs = options.initialDelayMs ?? 5_000
  const intervalMs = options.intervalMs ?? 24 * 60 * 60 * 1000
  const log = options.log ?? logInfo
  let running = false

  const run = async () => {
    if (running) return
    running = true
    try {
      const { deleted } = await prune()
      if (deleted > 0) log('agent-events', 'retention: deleted events past their company\'s retention', { deleted })
    } catch (error) {
      // Through the safe logger: the error's text (a database message) is not printed, only its kind.
      logError('agent-events', 'retention failed', error)
    } finally {
      running = false
    }
  }

  const first = setTimeout(() => { void run() }, initialDelayMs)
  const every = setInterval(() => { void run() }, intervalMs)
  first.unref?.()
  every.unref?.()
  return {
    stop() {
      clearTimeout(first)
      clearInterval(every)
    },
  }
}
