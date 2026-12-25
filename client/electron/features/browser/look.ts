// A look at one page: a window of its own, hidden and read only, goes to one address of the site with the member's login, and
// the closed, tool-less AI is shown the page's words once and points; the app reads them (the caller's `read`). There is no
// next step to choose: the AI's answer has no form for pressing, typing or moving. The member's own window is not touched.
// The server's gate and its company × domain lock are asked as for every run; the run's log holds the page's pattern only.
//
// Who asks and when is the caller's (features/browser/seen.ts: a press, or a time of day). No Electron: ports only.
import { browseLogStep, browsePathProblem, type BrowserPageSnapshot, type BrowserPageWords } from '../../../shared/browser-browse'
import { lookPageProblem, type BrowserLookWhy } from '../../../shared/browser-look'
import { pointMaterial, pointPage } from '../../../shared/browser-point'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import { BROWSER_RUN_ID_RE, BROWSER_RUN_LIMITS, type BrowserRunEndReason } from '../../../../shared/core/browser-run-log'
import type { BrowserBrowseDeps } from './browse'
import type { BrowserLinesAnswer } from './lines-api'
import { sendEnd } from './pending-ends'
import type { PageLook, PageLooked } from './seen'

/** The hidden window on the one page: it reads, and nothing it holds can write to the site. */
export interface LookPage {
  snapshot(): Promise<BrowserPageSnapshot | null>
  words(): Promise<BrowserPageWords | null>
  /**
   * The page as drawn with line `line` framed (a data address), only while that line still reads as in `words`; null when it
   * cannot be made. For the member's screen.
   */
  picture(line: number, words: BrowserPageWords): Promise<string | null>
  /** The writes to the site the gate refused: a page that asks by a write does not draw by reading alone. */
  writesRefused(): number
  /** The page is, or was going to, a sign-in page: the login ran out. */
  signIn(): boolean
  /** No frame the gate does not see. */
  pageClean(): boolean
  closed(): boolean
  close(): Promise<void>
}

export type BrowserLookDeps = Omit<BrowserBrowseDeps, 'toolset' | 'busyWindows' | 'log' | 'window' | 'openWindow' | 'carried' | 'againMs'> & {
  /** One site serves one run at a time, on every path: the plans' own set (`browserPlans.busyWindows`), never a new one. */
  busyWindows: Set<string>
  /** The page in a window of its own; `need-login`: this PC holds no login for the site. Null: it could not be opened. */
  openPage(companyId: string, host: string, path: string, signal: AbortSignal): Promise<LookPage | 'need-login' | null>
  pause?: (ms: number, signal: AbortSignal) => Promise<void>
}

/** The whole look, the wait for the page to draw itself, and how often it is looked at meanwhile. */
export const LOOK_TIMES = Object.freeze({ totalMs: 2 * 60_000, drawMs: 10_000, everyMs: 500 })

const END: Record<BrowserLookWhy, BrowserRunEndReason> = {
  'need-login': 'need-login', 'not-found': 'not-found', moved: 'blocked', 'cannot-see': 'blocked',
  busy: 'refused', 'not-allowed': 'refused', interrupted: 'context-changed', failed: 'operator-failed',
}

function serverWhy(answer: Exclude<BrowserLinesAnswer, { kind: 'ok' }>): BrowserLookWhy {
  if (answer.kind === 'no-answer') return 'failed'
  return answer.code === 'BROWSER_RUN_BUSY' ? 'busy' : answer.code === 'BROWSER_AI_STOPPED' ? 'interrupted' : 'not-allowed'
}

const pauseFor = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  if (signal.aborted) { resolve(); return }
  const timer = setTimeout(end, ms)
  function end() { clearTimeout(timer); signal.removeEventListener('abort', end); resolve() }
  signal.addEventListener('abort', end, { once: true })
})

export function createBrowserLook(deps: BrowserLookDeps) {
  const now = deps.now ?? Date.now
  const pause = deps.pause ?? pauseFor
  const notRead = (why: BrowserLookWhy): PageLooked<BrowserLookWhy> => ({ kind: 'not-read', why })

  /** The page once it holds the thing and stopped changing, or why it is not read. */
  async function drawn(page: LookPage, q: PageLook, signal: AbortSignal): Promise<BrowserPageWords | BrowserLookWhy> {
    const until = now() + LOOK_TIMES.drawMs
    let before: string | null = null
    for (;;) {
      if (!page.pageClean()) return 'cannot-see'
      const shown = await page.snapshot()
      const words = shown ? await page.words() : null
      if (signal.aborted) return 'interrupted'
      if (page.signIn()) return 'need-login'
      const problem = shown && words ? lookPageProblem(q, shown, words, q.host, page.writesRefused() > 0) : 'cannot-see'
      if (problem === 'need-login') return problem
      const text = JSON.stringify(words)
      if (words && !problem && text === before) return words
      if (now() >= until) return problem ?? 'cannot-see'
      before = text
      await pause(LOOK_TIMES.everyMs, signal)
    }
  }

  return async function look(q: PageLook): Promise<PageLooked<BrowserLookWhy>> {
    const { companyId, host } = q
    const userId = deps.userId()
    if (!deps.aiSwitch() || !userId || !BROWSER_COMPANY_ID_RE.test(companyId) || !deps.registered(companyId, host)) return notRead('not-allowed')
    if (browsePathProblem(q.path)) return notRead('failed')
    const operator = deps.operator()
    if (!operator) return notRead('not-allowed')
    const cut = new AbortController()
    const signal = q.signal ? AbortSignal.any([q.signal, cut.signal]) : cut.signal
    const stillCurrent = deps.context.capture({ companyId, signal })
    if (deps.stopped(companyId)) return notRead('interrupted')
    const key = `${companyId}\0${host}`
    if (deps.busyWindows.has(key)) return notRead('busy')

    deps.busyWindows.add(key)
    const deadline = now() + LOOK_TIMES.totalMs
    const timer = setTimeout(() => cut.abort(), LOOK_TIMES.totalMs)
    // The emergency stop ends the AI's step at once, not only after its answer.
    const watch = setInterval(() => { if (deps.stopped(companyId)) cut.abort() }, 500)
    const current = () => stillCurrent() && !deps.stopped(companyId)
    let runId = ''
    let page: LookPage | null = null
    let outcome = notRead('failed')
    try {
      outcome = await (async () => {
        await deps.pendingEnds?.flush(userId, companyId)
        const started = await deps.api.runStart(companyId, { host })
        if (started.kind !== 'ok') return notRead(serverWhy(started))
        const id = (started.value as { runId?: unknown } | null)?.runId
        if (typeof id !== 'string' || !BROWSER_RUN_ID_RE.test(id)) return notRead('failed')
        runId = id
        const parentEnv = deps.parentEnv()
        const resolved = await operator.resolve(deps.cliPath(), parentEnv)
        if (!resolved.ok) return notRead('failed')
        if (!current()) return notRead('interrupted')
        const opened = await deps.openPage(companyId, host, q.path, signal)
        if (opened === 'need-login') return notRead('need-login')
        page = opened
        if (!current()) return notRead('interrupted')
        if (!opened) return notRead('cannot-see')
        const words = await drawn(opened, q, signal)
        if (!current() || opened.closed()) return notRead('interrupted')
        if (typeof words === 'string') return notRead(words)
        // The server is asked again right before the AI is shown anything of the page.
        const going = await deps.api.runContinue(companyId, runId)
        if (going.kind !== 'ok') return notRead(serverWhy(going))
        if (!current()) return notRead('interrupted')
        const lines = pointPage(words)
        const step = await operator.step({
          cli: resolved.cli, model: operator.model, signal, timeoutMs: Math.max(1, deadline - now()), parentEnv, prompt: 'point', material: pointMaterial(q.target, [q.item], lines),
        })
        if (!current() || deps.userId() !== userId) return notRead('interrupted')
        const value = step.ok ? q.read(step.text, lines) : null
        if (!value) return notRead('failed')
        // Nothing found on a page that asked its site by a write: its content most likely never came.
        if (value.kind === 'unsure') return opened.writesRefused() > 0 ? notRead('cannot-see') : { kind: 'read', value, picture: null }
        const picture = q.picture ? await opened.picture(value.at, words).catch(() => null) : null
        return current() ? { kind: 'read', value, picture } : notRead('interrupted')
      })()
      return outcome
    } finally {
      clearTimeout(timer)
      clearInterval(watch)
      cut.abort()
      const opened = page as LookPage | null
      if (opened) await opened.close().catch(() => {})
      deps.busyWindows.delete(key)
      if (runId) {
        const steps = opened ? [browseLogStep({ do: 'go', path: q.path }, { address: '/', title: '', text: '', truncated: false, elements: [] }, host)] : []
        const body = outcome.kind === 'read' ? { outcome: 'done' as const, steps } : { outcome: 'stopped' as const, reason: END[outcome.why], steps }
        void sendEnd(deps.pendingEnds, { runId, userId, companyId, until: now() + BROWSER_RUN_LIMITS.leaseMs }, () => deps.api.runFinish(companyId, runId, body))
      }
    }
  }
}
