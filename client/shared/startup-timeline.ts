// The always-on startup timeline (where each startup's time went): pure types and the one-line format.
// Main collects its own marks and every IPC call it answered before startup settled; the main window's
// renderer reports its marks once (`startup:report`); main writes one `[startup] …` line per startup to
// the log and to a small rolling file in userData.
//
// Names, milliseconds and counts only: never a title, a path, a company, a message or a token. The renderer
// is not trusted to keep that promise, so every name is checked here (`safeName`) and anything else is dropped.

/** A point on the timeline: a phase reached. `count` is how many things it showed (rows, conversations). */
export interface StartupMark {
  name: string
  /** Milliseconds since the main process started (main's marks) or epoch milliseconds (renderer's report). */
  at: number
  count?: number
}

/** Repeated work timed by name (an IPC channel, the renderer's long tasks). */
export interface StartupCalls {
  name: string
  count: number
  totalMs: number
  maxMs: number
}

/** What the main window's renderer reports once its startup settled. `at` of each mark is epoch ms. */
export interface StartupRendererReport {
  marks: StartupMark[]
  /** Long tasks (≥ 50 ms of blocked renderer) between the page's start and the report. */
  longTasks: { count: number; totalMs: number; maxMs: number }
  /** Why the renderer reported: everything expected was painted, nothing new for a while, or the cap. */
  reason: 'painted' | 'quiet' | 'cap'
}

export interface StartupTimeline {
  /** The app's version (BUILD_INFO.semver). */
  version: string
  /**
   * `late`: the main window reported after main had written its part alone (`no-renderer`); this second line carries
   * the renderer's marks and long tasks only (a renderer kept busy past main's cap, as in the owner's 0.7.8 startup).
   */
  reason: 'painted' | 'quiet' | 'cap' | 'no-renderer' | 'late'
  /** Every mark in ms since the main process started. */
  marks: StartupMark[]
  calls: StartupCalls[]
}

/** The most marks and call names one line carries (the line stays short; a renderer cannot flood it). */
export const MAX_MARKS = 40
export const MAX_CALLS = 15
/** How many startups the rolling file keeps. */
export const KEEP_STARTUPS = 20

const NAME = /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/

/** A mark or call name as it may appear in the line: a short identifier, never free text. */
export function safeName(name: unknown): string | null {
  return typeof name === 'string' && NAME.test(name) ? name : null
}

function ms(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 86_400_000 ? Math.round(value) : null
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < 10_000_000 ? value : null
}

/**
 * Turn the renderer's report (epoch ms) into marks on main's clock (ms since main's start), keeping only
 * well-formed names and numbers. `mainOriginEpochMs` is main's `performance.timeOrigin`.
 */
export function rendererMarks(report: unknown, mainOriginEpochMs: number): { marks: StartupMark[]; longTasks: StartupCalls | null; reason: StartupRendererReport['reason'] } {
  const r = (report && typeof report === 'object' ? report : {}) as Partial<StartupRendererReport>
  const marks: StartupMark[] = []
  for (const raw of Array.isArray(r.marks) ? r.marks.slice(0, MAX_MARKS) : []) {
    const name = safeName(raw?.name)
    const at = ms(typeof raw?.at === 'number' ? raw.at - mainOriginEpochMs : null)
    if (!name || at === null) continue
    const c = count(raw?.count)
    marks.push(c === null ? { name: `r.${name}`, at } : { name: `r.${name}`, at, count: c })
  }
  const lt = r.longTasks
  const longTasks = lt && count(lt.count) !== null && ms(lt.totalMs) !== null && ms(lt.maxMs) !== null
    ? { name: 'r.longtask', count: lt.count, totalMs: Math.round(lt.totalMs), maxMs: Math.round(lt.maxMs) } : null
  const reason = r.reason === 'painted' || r.reason === 'quiet' || r.reason === 'cap' ? r.reason : 'cap'
  return { marks, longTasks, reason }
}

/**
 * The one line for a startup: `v=… end=… | mark=ms mark=ms(count) … | calls name=N×totalms/max …`.
 * Marks in time order; calls by total time, the largest first. Anything not a safe name or a number is left out.
 */
export function formatStartupLine(timeline: StartupTimeline): string {
  const version = /^[0-9A-Za-z.+-]{1,64}$/.test(timeline.version) ? timeline.version : '?'
  const marks = timeline.marks
    .map(m => ({ name: safeName(m.name), at: ms(m.at), count: m.count === undefined ? null : count(m.count) }))
    .filter((m): m is { name: string; at: number; count: number | null } => m.name !== null && m.at !== null)
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_MARKS)
    .map(m => `${m.name}=${m.at}${m.count === null ? '' : `(${m.count})`}`)
  const calls = timeline.calls
    .map(c => ({ name: safeName(c.name), count: count(c.count), total: ms(c.totalMs), max: ms(c.maxMs) }))
    .filter((c): c is { name: string; count: number; total: number; max: number } => c.name !== null && c.count !== null && c.total !== null && c.max !== null)
    .sort((a, b) => b.total - a.total)
    .slice(0, MAX_CALLS)
    .map(c => `${c.name}=${c.count}x${c.total}ms/max${c.max}`)
  return `v=${version} end=${timeline.reason} | ${marks.join(' ')} | calls ${calls.join(' ')}`
}

/** The rolling file's new content: the earlier lines plus this one, at most `keep` lines, a newline at the end. */
export function appendRolling(existing: string, line: string, keep = KEEP_STARTUPS): string {
  const lines = existing.split('\n').filter(l => l.trim() !== '')
  lines.push(line.replace(/\n/g, ' '))
  return lines.slice(-keep).join('\n') + '\n'
}
