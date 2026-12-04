// The startup timeline's one report to main (shared/lib/startupTimeline.ts, electron/services/startup-timeline.ts).
import type { StartupRendererReport } from '../../../shared/startup-timeline'
import type { ElectronPort } from './electron-api'

/** Sends the main window's startup marks; a no-op where nothing listens (preview pages, an older main). */
export function reportStartup(report: StartupRendererReport, port: Partial<ElectronPort<'reportStartup'>> | undefined = window.electronAPI) {
  return port?.reportStartup?.(report)
}
