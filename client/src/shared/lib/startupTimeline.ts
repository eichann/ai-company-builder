// The always-on startup timeline, the main window's side (shared/startup-timeline.ts has the format and the
// rules; main collects its own phases and the IPC calls it answers). Always on and cheap: a mark is one
// timestamp pushed into an array, the first time its name is seen; long tasks are summed until the report.
// Once startup settled, the marks go to main in one `startup:report` and nothing more is collected.
//
// Settled: everything in EXPECTED was painted, or nothing new for QUIET_MS after the screen (AppShell)
// mounted, or CAP_MS after the page started. Names and counts only — never a title, a path or a company.
import type { StartupMark, StartupRendererReport } from '../../../shared/startup-timeline'

export type StartupMarkName =
  | 'firstRender' // React rendered the app's root once
  | 'serverUrl' // the server address is known (config:getServerUrl)
  | 'session' // the session check answered (signed in or not)
  | 'companyOpen' // the remembered company was reopened (or not)
  | 'shell' // AppShell mounted: the main screen is there
  | 'tree' // the company folder's tree first showed rows (count: rows)
  | 'chatList.data' // 「AIへの相談」's summaries arrived (count: conversations)
  | 'chatList.painted' // …and its first rows were painted (count: rows shown)
  | 'chatList.topics' // the やること / 案件 the conversations are about arrived (count: records asked)
  | 'inbox.painted' // the 受け箱 showed its list (count: items)

const EXPECTED: readonly StartupMarkName[] = ['chatList.painted', 'inbox.painted']
const QUIET_MS = 10_000
const CAP_MS = 60_000

type Reporter = (report: StartupRendererReport) => unknown

const marks: StartupMark[] = []
const seen = new Set<string>()
const longTasks = { count: 0, totalMs: 0, maxMs: 0 }
let reporter: Reporter | null = null
let done = false
let settling = false
let quietTimer: ReturnType<typeof setTimeout> | undefined
let capTimer: ReturnType<typeof setTimeout> | undefined
let observer: PerformanceObserver | null = null

function epochNow(): number {
  return performance.timeOrigin + performance.now()
}

function send(reason: StartupRendererReport['reason']) {
  if (done) return
  done = true
  clearTimeout(quietTimer)
  clearTimeout(capTimer)
  observer?.disconnect()
  observer = null
  try {
    void Promise.resolve(reporter?.({ marks: [...marks], longTasks: { ...longTasks }, reason })).catch(() => {})
  } catch { /* an older main without the channel */ }
}

function settle(reason: StartupRendererReport['reason']) {
  if (done || settling) return
  settling = true
  // At the first idle moment: the report never competes with the screen's own work.
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => send(reason), { timeout: 2_000 })
  else setTimeout(() => send(reason), 0)
}

/** A phase reached, the first time only. `count`: how many things it shows (rows, conversations). */
export function startupMark(name: StartupMarkName, count?: number): void {
  if (done || seen.has(name)) return
  seen.add(name)
  marks.push(count === undefined ? { name, at: epochNow() } : { name, at: epochNow(), count })
  if (!reporter) return
  if (EXPECTED.every(n => seen.has(n))) { settle('painted'); return }
  if (seen.has('shell')) {
    clearTimeout(quietTimer)
    quietTimer = setTimeout(() => settle('quiet'), QUIET_MS)
  }
}

const scheduled = new Set<string>()

/**
 * The same, after the browser painted what this render put on the screen. Safe to call during render (no effect
 * needed): it only schedules one frame callback the first time, and does nothing after that.
 */
export function startupMarkAfterPaint(name: StartupMarkName, count?: number): void {
  if (done || seen.has(name) || scheduled.has(name)) return
  scheduled.add(name)
  requestAnimationFrame(() => setTimeout(() => startupMark(name, count), 0))
}

/** Time one awaited startup call by name (marked when it answers, whether it succeeded or not). */
export function startupTimed<T>(name: StartupMarkName, call: Promise<T>): Promise<T> {
  return call.finally(() => startupMark(name))
}

/** The main window only (main.tsx): where the report goes, the long-task count and the cap. */
export function startStartupTimeline(report: Reporter): void {
  if (reporter) return
  reporter = report
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      observer = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          longTasks.count += 1
          longTasks.totalMs += entry.duration
          if (entry.duration > longTasks.maxMs) longTasks.maxMs = entry.duration
        }
      })
      observer.observe({ type: 'longtask', buffered: true })
    } catch { observer = null }
  }
  capTimer = setTimeout(() => settle('cap'), Math.max(0, CAP_MS - performance.now()))
}
