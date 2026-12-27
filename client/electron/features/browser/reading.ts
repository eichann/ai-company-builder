// The page a read run ended on, read once more by the closed, tool-less AI for what was asked (shared/browser-reading.ts), with
// a picture of it: what is chosen, drawn or coloured is not in its words. The words are read before and after the picture is
// taken, so the two are of one moment; a page that never holds still is read by its words alone. Whatever fails here costs
// the reading only, never the run.
import type { BrowserBrowseSurface, BrowserPageWords } from '../../../shared/browser-browse'
import { browserStopScreen } from '../../../shared/browser-operator-trail'
import type { BrowserOperatorImage } from '../../../shared/browser-operator'
import { pointPage } from '../../../shared/browser-point'
import { BROWSER_READING_LIMITS, readingMaterial, readReading, type SiteReading } from '../../../shared/browser-reading'
import type { PreviewOperator, PreviewOperatorCli } from './preview'

/** One step, and what is kept free of the run's time after it. */
const STEP_MS = 60_000
const MARGIN_MS = 5_000

interface Seen { words: BrowserPageWords; at: string; image: BrowserOperatorImage | null }

async function seePage(win: BrowserBrowseSurface, going: () => boolean): Promise<Seen | null> {
  let last: Seen | null = null
  for (let take = 0; take < BROWSER_READING_LIMITS.takes && going(); take++) {
    const words = await win.words?.()
    const page = words ? await win.snapshot() : null
    if (!words || !page) return last
    // Without its elements the picture carries none of the operator's marks.
    const image = await win.screenshot?.({ ...page, elements: [] }) ?? null
    const after = await win.words?.()
    if (!after) return last
    if (JSON.stringify(after) === JSON.stringify(words)) return { words, at: page.address, image }
    last = { words: after, at: page.address, image: null }
  }
  return last
}

export async function readForPerson(o: {
  win: BrowserBrowseSurface
  task: string
  answers: readonly string[]
  operator: PreviewOperator
  cli: PreviewOperatorCli
  parentEnv: Readonly<Record<string, string | undefined>>
  signal: AbortSignal
  /** The server lets the run go on (its lease renewed). */
  renew: () => Promise<boolean>
  current: () => boolean
  timeLeft: () => number
  /** Why there is no reading, in a fixed word: the card without it says nothing of it. */
  none: (why: 'no-time' | 'no-page' | 'step-failed' | 'answer' | 'threw') => void
}): Promise<SiteReading | null> {
  const none = (why: Parameters<typeof o.none>[0]) => { o.none(why); return null }
  try {
    if (!o.win.words || o.win.signingIn?.() || o.timeLeft() <= MARGIN_MS || !(await o.renew()) || !o.current()) return none('no-time')
    const seen = await seePage(o.win, o.current)
    const left = o.timeLeft() - MARGIN_MS
    if (!seen || seen.words.lines.length === 0 || left <= 0 || !o.current()) return none('no-page')
    const page = pointPage(seen.words)
    const partOnly = seen.words.truncated || seen.words.frames
    const step = await o.operator.step({
      cli: o.cli, model: o.operator.model, signal: o.signal, timeoutMs: Math.min(STEP_MS, left), parentEnv: o.parentEnv,
      prompt: 'reading', material: readingMaterial(o.task, o.answers, page, partOnly), ...(seen.image ? { image: seen.image } : {}),
    })
    if (!step.ok || !o.current()) return none('step-failed')
    const screen = browserStopScreen(seen.image, bytes => Buffer.from(bytes).toString('base64'))
    const reading = readReading(step.text, o.answers, page, screen !== null)
    if (!reading) return none('answer')
    return { ...reading, asked: o.answers.length > 0, at: seen.at.split('?')[0], partOnly, ...(screen ? { screen } : {}) }
  } catch {
    return none('threw')
  }
}
