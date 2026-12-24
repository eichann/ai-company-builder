// The headings' values off the page a run ended on, for the reading task and the writing task alike: a second closed AI only
// points at them, the app reads them from its own copy of the page (shared/browser-point.ts). Nothing pointed at, the run
// stopped meanwhile or this step failing costs only the values, never the run.
import { BROWSER_BROWSE_LIMITS as L, type BrowserBrowseSurface } from '../../../shared/browser-browse'
import { pointMaterial, pointPage, readPointed, type PointItem, type Pointed } from '../../../shared/browser-point'
import type { PreviewOperator, PreviewOperatorCli } from './preview'

/** Kept free at the end of a run's time, so reading its values never costs the run itself. */
const VALUES_MARGIN_MS = 5_000

/** One answer per label, in their order; empty when nothing was read. */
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
}): Promise<Pointed[]> {
  if (o.labels.length === 0 || !o.win.words || !(await o.renew())) return []
  const words = await o.win.words().catch(() => null)
  const page = words ? pointPage(words) : null
  const left = o.timeLeft() - VALUES_MARGIN_MS
  if (!page || page.lines.length === 0 || left <= 0 || !o.current()) return []
  const items = o.labels.map((label): PointItem => ({ label, kind: 'any' }))
  const step = await o.operator.step({
    cli: o.cli, model: o.operator.model, signal: o.signal, timeoutMs: Math.min(L.roundMs, left), parentEnv: o.parentEnv, prompt: 'point', material: pointMaterial(o.task, items, page),
  })
  return step.ok && o.current() ? readPointed(step.text, items, page) ?? [] : []
}
