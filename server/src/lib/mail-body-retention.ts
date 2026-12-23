/**
 * Outbound mail's retention (services/mail/outbound-mail.ts `cleanupBodies`: bodies and files
 * 30 days after sent / discarded, files of drafts unchanged for 90 days;
 * `.claude/rules/outbound-mail.md`): once a few seconds after the server
 * starts, then every day — one run per server, each company through its own
 * handle. Timers are unref'd; a failed run is logged (counts only, never a
 * subject, body or address) and the next one tries again.
 */
import type { RetentionSchedule } from './agent-event-retention'
import { logError, logInfo, type LogLine } from './error-log'

export function scheduleMailBodyRetention(
  cleanup: () => { deleted: number; draftFiles: number },
  options: { initialDelayMs?: number; intervalMs?: number; log?: LogLine } = {},
): RetentionSchedule {
  const log = options.log ?? logInfo
  let running = false
  const run = () => {
    if (running) return
    running = true
    try {
      const { deleted, draftFiles } = cleanup()
      if (deleted > 0) log('outbound-mail', 'retention: deleted the bodies of mails sent or discarded 30+ days ago', { deleted })
      if (draftFiles > 0) log('outbound-mail', 'retention: deleted files of drafts unchanged for 90+ days', { files: draftFiles })
    } catch (error) {
      logError('outbound-mail', 'retention failed', error)
    } finally {
      running = false
    }
  }
  const first = setTimeout(run, options.initialDelayMs ?? 5_000)
  const every = setInterval(run, options.intervalMs ?? 24 * 60 * 60 * 1000)
  first.unref?.()
  every.unref?.()
  return { stop() { clearTimeout(first); clearInterval(every) } }
}
