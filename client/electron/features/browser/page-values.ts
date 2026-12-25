// The headings' values off the page a run ended on, for the reading task and the writing task alike: a second closed AI only
// points at them, the app reads them from its own copy of the page (shared/browser-point.ts). Nothing pointed at, the run
// stopped meanwhile or this step failing costs only the values, never the run. What was not read is looked for once more
// (12/25: a number stood on the page, one step gave nothing, and nobody was told), and why is logged as a fixed word.
import { BROWSER_BROWSE_LIMITS as L, type BrowserBrowseSurface } from '../../../shared/browser-browse'
import { pointMaterial, pointPage, readPointed, type PointItem, type Pointed } from '../../../shared/browser-point'
import { logCode, logId, safeLog, type SafeLog } from '../../app-log'
import type { PreviewOperator, PreviewOperatorCli } from './preview'

/** Kept free at the end of a run's time, so reading its values never costs the run itself. */
const VALUES_MARGIN_MS = 5_000

/**
 * Why a look at the page gave no value for a label: the server did not let the run go on, the page's words could not be read,
 * no time left, the pointing AI ran out of its time or failed, its answer was not in its form, it was not sure (or what it
 * pointed at was not on the page), or the run was stopped.
 */
type NotRead = 'not-renewed' | 'no-page' | 'no-time' | 'timeout' | 'failed' | 'bad-answer' | 'unsure' | 'stopped'
/** Nothing changes by looking again. */
const FINAL: readonly NotRead[] = ['no-time', 'stopped']

const UNREAD: Pointed = { value: { kind: 'unsure' }, line: null }

/** One answer per label, in their order (`unsure` where nothing was read). */
export async function readPageValues(o: {
  win: BrowserBrowseSurface
  task: string
  labels: readonly string[]
  operator: PreviewOperator
  cli: PreviewOperatorCli
  parentEnv: Readonly<Record<string, string | undefined>>
  signal: AbortSignal
  /** The server lets the run go on (its lease renewed), asked before the page is read. */
  renew: () => Promise<boolean>
  current: () => boolean
  timeLeft: () => number
  runId: string
  log?: Pick<SafeLog, 'info'>
}): Promise<Pointed[]> {
  const out = o.labels.map(() => UNREAD)
  if (o.labels.length === 0 || !o.win.words) return out
  const words = o.win.words.bind(o.win)
  const timeLeft = () => o.timeLeft() - VALUES_MARGIN_MS
  /** The page the AI was last asked about. */
  let asked = ''
  const pageNow = async () => {
    const seen = await words().catch(() => null)
    return seen ? pointPage(seen) : null
  }

  /** One look for the labels still without a value; why any is left, or null. */
  const look = async (): Promise<NotRead | null> => {
    if (timeLeft() <= 0) return 'no-time'
    if (!(await o.renew().catch(() => false))) return o.current() ? 'not-renewed' : 'stopped'
    const page = await pageNow()
    if (!o.current()) return 'stopped'
    if (!page || page.lines.length === 0) return 'no-page'
    const left = timeLeft()
    if (left <= 0) return 'no-time'
    const at = out.flatMap((p, i) => (p.value.kind === 'unsure' ? [i] : []))
    const items = at.map((i): PointItem => ({ label: o.labels[i], kind: 'any' }))
    asked = JSON.stringify(page)
    const step = await o.operator.step({
      cli: o.cli, model: o.operator.model, signal: o.signal, timeoutMs: Math.min(L.roundMs, left), parentEnv: o.parentEnv, prompt: 'point', material: pointMaterial(o.task, items, page),
    }).catch(() => ({ ok: false as const, code: 'failed' as const }))
    if (!o.current()) return 'stopped'
    if (!step.ok) return step.code === 'timeout' ? 'timeout' : 'failed'
    const read = readPointed(step.text, items, page)
    if (!read) return 'bad-answer'
    read.forEach((p, n) => { out[at[n]] = p })
    return out.every(p => p.value.kind !== 'unsure') ? null : 'unsure'
  }

  for (const n of [1, 2]) {
    const why = await look()
    if (why === null) break
    const missing = out.filter(p => p.value.kind === 'unsure').length
    ;(o.log ?? safeLog).info('[browser] values not read off the page', { run: logId(o.runId), look: n, why: logCode(why), missing })
    if (n === 2 || FINAL.includes(why)) break
    // A page still drawing itself is a likely reason: it settles before the second look.
    await o.win.settled?.(o.signal).catch(() => {})
    // Not sure, and the page is the same: not asked about twice (a second look is no second chance to guess).
    if (why === 'unsure' && (!o.current() || JSON.stringify(await pageNow()) === asked)) break
  }
  // Stopped meanwhile: nothing of it is used, as before.
  return o.current() ? out : o.labels.map(() => UNREAD)
}
