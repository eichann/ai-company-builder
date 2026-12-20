/**
 * The access log's retention (services/plugins/plugin-calls.ts `cleanupAccessLog`,
 * plugins.md "Contract 3"): once a few seconds after the server starts, then every
 * day, so a year's limit holds for a connector nobody reads through any more. One
 * run per server, each company through its own handle. Timers are unref'd; a failed
 * run is logged (counts only, never an id) and the next one tries again.
 */
import type { RetentionSchedule } from './agent-event-retention'
import { logError, logInfo, type LogLine } from './error-log'

export function scheduleAccessLogRetention(
  cleanup: () => { deleted: number },
  options: { initialDelayMs?: number; intervalMs?: number; log?: LogLine } = {},
): RetentionSchedule {
  const log = options.log ?? logInfo
  const run = () => {
    try {
      const { deleted } = cleanup()
      if (deleted > 0) log('plugin-calls', 'retention: deleted access log rows a year old', { deleted })
    } catch (error) {
      logError('plugin-calls', 'retention failed', error)
    }
  }
  const first = setTimeout(run, options.initialDelayMs ?? 5_000)
  const every = setInterval(run, options.intervalMs ?? 24 * 60 * 60 * 1000)
  first.unref?.()
  every.unref?.()
  return { stop() { clearTimeout(first); clearInterval(every) } }
}
