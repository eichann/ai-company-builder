// A look at one page: the site's window goes to one address in `ai` mode (every write refused), and the closed, tool-less AI
// is shown the page's text once and points at the asked items; the app reads the values (shared/browser-look.ts). There is no
// next step to choose: the AI's answer has no form for pressing, typing or moving. The server's gate and its company × domain
// lock are asked as for every run; the run's log holds the page's pattern only.
//
// Who asks and when is the caller's (a press now, a time of day later). No Electron: the ports are browse.ts's.
import { browseLogStep, browsePathProblem, type BrowserBrowseSurface, type BrowserLookSurface, type BrowserPageWords } from '../../../shared/browser-browse'
import { lookPageProblem, lookQuestionOk, type BrowserLookOutcome, type BrowserLookWhy, type LookQuestion } from '../../../shared/browser-look'
import { pointMaterial, pointPage } from '../../../shared/browser-point'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import { BROWSER_RUN_ID_RE, BROWSER_RUN_LIMITS, type BrowserRunEndReason } from '../../../../shared/core/browser-run-log'
import type { BrowserBrowseDeps } from './browse'
import type { BrowserLinesAnswer } from './lines-api'
import { sendEnd } from './pending-ends'

export type BrowserLookDeps = Omit<BrowserBrowseDeps, 'toolset' | 'busyWindows' | 'log'> & {
  /** One window serves one run at a time, on every path: the plans' own set (`browserPlans.busyWindows`), never a new one. */
  busyWindows: Set<string>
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

/**
 * A page's own line in what the caller's `read` gives (`Pointed.line`) is for the member's screen alone: not for a record,
 * the server or an AI.
 */
export function createBrowserLook(deps: BrowserLookDeps) {
  const now = deps.now ?? Date.now
  const pause = deps.pause ?? pauseFor
  const notRead = (why: BrowserLookWhy): BrowserLookOutcome<never> => ({ kind: 'not-read', why })

  /** The page once it holds the target and stopped changing, or why it is not read. */
  async function drawn(win: BrowserBrowseSurface, view: BrowserLookSurface, q: LookQuestion<unknown>, host: string, signal: AbortSignal): Promise<BrowserPageWords | BrowserLookWhy> {
    const until = now() + LOOK_TIMES.drawMs
    let before: string | null = null
    for (;;) {
      if (!win.pageClean()) return 'cannot-see'
      const page = await win.snapshot()
      const words = page ? await win.words?.() ?? null : null
      if (signal.aborted) return 'interrupted'
      if (view.signInRefused()) return 'need-login'
      const problem = page && words ? lookPageProblem(q, page, words, host, view.writesRefused() > 0) : win.signingIn?.() ? 'need-login' : 'cannot-see'
      if (problem === 'need-login') return problem
      const text = JSON.stringify(words)
      if (words && !problem && text === before) return words
      if (now() >= until) return problem ?? 'cannot-see'
      before = text
      await pause(LOOK_TIMES.everyMs, signal)
    }
  }

  return async function look<T>(input: { companyId: string; host: string; question: LookQuestion<T>; signal: AbortSignal }): Promise<BrowserLookOutcome<T>> {
    const { companyId, host, question: q } = input
    const userId = deps.userId()
    if (!deps.aiSwitch() || !userId || !BROWSER_COMPANY_ID_RE.test(companyId) || !deps.registered(companyId, host)) return notRead('not-allowed')
    if (browsePathProblem(q.path) || !lookQuestionOk(q)) return notRead('failed')
    const operator = deps.operator()
    if (!operator) return notRead('not-allowed')
    const stillCurrent = deps.context.capture({ companyId, signal: input.signal })
    if (deps.stopped(companyId)) return notRead('interrupted')
    const found = await deps.openWindow?.(companyId, host, input.signal)
    if (!stillCurrent() || deps.stopped(companyId)) return notRead('interrupted')
    const win = deps.window(companyId, host)
    // No window and none to open again: this PC holds no login for the site.
    if (!win || win.closed()) return notRead(found?.kind === 'none' ? 'need-login' : 'interrupted')
    const windowKey = `${companyId}\0${host}`
    if (deps.busyWindows.has(windowKey)) return notRead('busy')

    deps.busyWindows.add(windowKey)
    const cut = new AbortController()
    const onStop = () => cut.abort()
    input.signal.addEventListener('abort', onStop, { once: true })
    const deadline = now() + LOOK_TIMES.totalMs
    const timer = setTimeout(onStop, LOOK_TIMES.totalMs)
    // The emergency stop ends the AI's step at once, not only after its answer.
    const watch = setInterval(() => { if (deps.stopped(companyId)) cut.abort() }, 500)
    const current = () => !cut.signal.aborted && stillCurrent() && !deps.stopped(companyId) && !win.closed() && deps.window(companyId, host) === win
    let runId = ''
    let entered = false
    let outcome: BrowserLookOutcome<T> = notRead('failed')
    try {
      outcome = await (async (): Promise<BrowserLookOutcome<T>> => {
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
        // What the person is typing there is never lost to a look: it waits for another time.
        const view = win.look
        if (!view || await view.inUse()) return notRead('busy')
        if (!current()) return notRead('interrupted')
        entered = true
        if (!(await win.enter(() => !current(), undefined, q.path))) return notRead(win.signingIn?.() || view.signInRefused() ? 'need-login' : current() ? 'cannot-see' : 'interrupted')
        const words = await drawn(win, view, q, host, cut.signal)
        if (!current()) return notRead('interrupted')
        if (typeof words === 'string') return notRead(words)
        // The server is asked again right before the AI is shown anything of the page.
        const going = await deps.api.runContinue(companyId, runId)
        if (going.kind !== 'ok') return notRead(serverWhy(going))
        if (!current()) return notRead('interrupted')
        const page = pointPage(words)
        const step = await operator.step({
          cli: resolved.cli, model: operator.model, signal: cut.signal, timeoutMs: Math.max(1, deadline - now()), parentEnv, prompt: 'point', material: pointMaterial(q.target, q.items, page),
        })
        if (!current() || deps.userId() !== userId) return notRead('interrupted')
        const read = step.ok ? q.read(step.text, page) : null
        if (!read) return notRead('failed')
        // Nothing found on a page that asked its site by a write: its content most likely never came.
        if (read.nothing && view.writesRefused() > 0) return notRead('cannot-see')
        return { kind: 'read', value: read.value }
      })()
      return outcome
    } finally {
      clearTimeout(timer)
      clearInterval(watch)
      input.signal.removeEventListener('abort', onStop)
      cut.abort()
      if (entered) await win.leave().catch(() => {})
      deps.busyWindows.delete(windowKey)
      if (runId) {
        const steps = entered ? [browseLogStep({ do: 'go', path: q.path }, { address: '/', title: '', text: '', truncated: false, elements: [] }, host)] : []
        const body = outcome.kind === 'read' ? { outcome: 'done' as const, steps } : { outcome: 'stopped' as const, reason: END[outcome.why], steps }
        void sendEnd(deps.pendingEnds, { runId, userId, companyId, until: now() + BROWSER_RUN_LIMITS.leaseMs }, () => deps.api.runFinish(companyId, runId, body))
      }
    }
  }
}
