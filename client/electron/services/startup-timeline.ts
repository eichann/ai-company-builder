// The always-on startup timeline, main's side (shared/startup-timeline.ts has the format and the rules).
// Marks are a timestamp pushed into an array; IPC calls answered before startup settled are summed per
// channel. Nothing touches the disk until the startup is over: then one `[startup] …` line goes to the log
// and to `<userData>/startup-timeline.log` (the last KEEP_STARTUPS startups), written once, asynchronously.
import fs from 'node:fs/promises'
import path from 'node:path'
import { appendRolling, formatStartupLine, rendererMarks, type StartupCalls, type StartupMark, type StartupTimeline } from '../../shared/startup-timeline'

/** When main stops waiting for the renderer's report and writes what it has. */
export const STARTUP_CAP_MS = 90_000

export interface StartupTimelineDeps {
  /** Milliseconds since the main process started (Node's `performance.now()`). */
  now: () => number
  /** Epoch milliseconds of the process's start (Node's `performance.timeOrigin`). */
  originEpochMs: number
  version: string
  /** The rolling file (in userData); asked only when the line is written. */
  file: () => string
  log: Pick<Console, 'info' | 'warn'>
  capMs?: number
}

export type StartupTimelineRecorder = ReturnType<typeof createStartupTimeline>

export function createStartupTimeline(deps: StartupTimelineDeps) {
  const marks: StartupMark[] = []
  const calls = new Map<string, StartupCalls>()
  let finished = false
  let capTimer: ReturnType<typeof setTimeout> | null = null

  function mark(name: string, count?: number) {
    if (finished) return
    marks.push(count === undefined ? { name, at: deps.now() } : { name, at: deps.now(), count })
  }

  /** One IPC call answered (its handler's time in main): summed per channel while the startup lasts. */
  function call(name: string, durationMs: number) {
    if (finished) return
    const entry = calls.get(name)
    if (entry) {
      entry.count += 1
      entry.totalMs += durationMs
      if (durationMs > entry.maxMs) entry.maxMs = durationMs
    } else calls.set(name, { name, count: 1, totalMs: durationMs, maxMs: durationMs })
  }

  async function write(line: string) {
    const file = deps.file()
    let existing = ''
    try { existing = await fs.readFile(file, 'utf8') } catch { /* the first startup */ }
    const temporary = `${file}.${process.pid}.tmp`
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(temporary, appendRolling(existing, line))
    await fs.rename(temporary, file)
  }

  function finish(timeline: Omit<StartupTimeline, 'version'>): string | null {
    if (finished) return null
    finished = true
    if (capTimer) clearTimeout(capTimer)
    const line = formatStartupLine({ version: deps.version, ...timeline })
    deps.log.info(`[startup] ${line}`)
    void write(line).catch(error => deps.log.warn(`[startup] Could not keep the timeline: ${error instanceof Error ? error.name : 'error'}`))
    return line
  }

  return {
    mark,
    call,
    /** True until the startup's line was written (the IPC registrar times calls only while it is). */
    active: () => !finished,
    /** Wait for the renderer at most `capMs` from now; then write main's part alone. */
    armCap() {
      if (finished || capTimer) return
      capTimer = setTimeout(() => finish({ reason: 'no-renderer', marks, calls: [...calls.values()] }), deps.capMs ?? STARTUP_CAP_MS)
      capTimer.unref?.()
    },
    /** The main window's renderer reported (once): the startup is over. Returns the line written, or null. */
    rendererReported(report: unknown): string | null {
      if (finished) return null
      const renderer = rendererMarks(report, deps.originEpochMs)
      marks.push(...renderer.marks)
      const all = [...calls.values()]
      if (renderer.longTasks) all.push(renderer.longTasks)
      return finish({ reason: renderer.reason, marks, calls: all })
    },
  }
}
