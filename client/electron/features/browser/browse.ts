// The operator's window tools of 「ブラウザ操作」, wired (redesign step ④; agent-browser.md "The operator's window tools"):
// the consultation AI asks (`browser_browse`: a registered domain, an instruction in words, the headings it wants) → the
// server's gate and the company × domain lock (`POST /browser-runs`) → the operator AI (the member's closed Claude Code, no
// tool) is shown the page and answers one action a step; main does it in the member's own window, in `ai` mode with a gate
// that refuses every write → before every step the server is asked again (`continue`) → the run's log (no value) goes to
// the server and the lock is released, whatever happened (`finish`).
//
// Isolation (design memo I6): the page's text reaches the operator only. The consultation AI gets fixed words and its own
// headings by number (`browseWordsForAi`); what the operator read is on the member's card alone, kept here in memory
// (never on disk, the server, a log or the consultation AI). No Electron: main.ts hands in the window controller's
// `browseWindow`, the policy store's stop, the session's HTTP client, the context and the operator.
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import {
  BROWSER_BROWSE_LIMITS as L, BROWSER_BROWSE_WORDS as W, browseCard, browseMaterial, browseWordsForAi, FRAMES_UNREAD_ALL_READ_FOR_AI, FRAMES_UNREAD_FOR_AI, parseBrowseAnswer, readAllAsked,
  type BrowserBrowseSurface,
} from '../../../shared/browser-browse'
import { carriedWordsForAi, localMinute } from '../../../shared/browser-carried'
import type { CarriedValues } from './carried-values'
import type { BrowserInspectionView } from '../../../shared/browser-inspection'
import type { WorkAnswer } from '../../../shared/browser-frame-writes'
import { BROWSER_OPERATOR_REFUSED_WORDS } from '../../../shared/browser-operator'
import { createOperatorTrail } from '../../../shared/browser-operator-trail'
import { DEFAULT_BROWSER_OPERATOR_TOOLSET, type BrowserOperatorToolset } from '../../../shared/browser-operator-toolsets'
import { BROWSER_WORDS, noWindowWords, type BrowserRunWindow } from '../../../shared/browser-operation'
import { BROWSER_RUN_ID_RE, BROWSER_RUN_LIMITS, type BrowserRunEndReason, type BrowserRunLogStep, type BrowserRunOutcome } from '../../../../shared/core/browser-run-log'
import type { BrowserAiSwitch } from './ai-switch'
import type { BrowserContext } from './context'
import type { BrowserLinesAnswer, BrowserRunsApi } from './lines-api'
import { createFileReading } from './file-reading'
import { FILE_NOTE, fileWordsForAi } from '../../../shared/browser-file-words'
import type { ReceiveStore } from './receive-file'
import { NO_PAGE_WRITES, operatePage } from './page-operation'
import { readPageValues } from './page-values'
import { sendEnd, type PendingEnds } from './pending-ends'
import type { PreviewOperator } from './preview'
import { safeLog, type SafeLog, logId, logCode } from '../../app-log'
import { runLogFor } from './run-log'

export interface BrowserBrowseDeps {
  aiSwitch: BrowserAiSwitch
  userId: () => string | null
  /** The context the plans use too (sign-in, the company's setting, quitting, the switch). */
  context: BrowserContext
  /** `browserAiStopped(policy.stop(companyId))`. */
  stopped(companyId: string): boolean
  /** The member's open window of the domain as the window tools act on it (controller `browseWindow`), or null. */
  window(companyId: string, host: string): BrowserBrowseSurface | null
  /** Whether the company registered the domain (its current valid policy, controller `siteNow`). */
  registered(companyId: string, host: string): boolean
  /**
   * The window a run needs (controller `windowForRun`, agent-browser.md "The window a run needs"): asked before the run
   * looks for it, so a window closed meanwhile opens again by itself while this app run holds the member's login.
   */
  openWindow?(companyId: string, host: string, signal: AbortSignal): Promise<BrowserRunWindow>
  api: BrowserRunsApi
  /** The member's agent's operator (`browserOperatorOf`), its CLI and the app's environment. */
  operator(): PreviewOperator | null
  cliPath(): string
  parentEnv(): Readonly<Record<string, string | undefined>>
  /** One window serves one run at a time, on every path (the plans' runner shares the set). */
  busyWindows?: Set<string>
  now?: () => number
  log?: Pick<SafeLog, 'warn' | 'info'>
  /** Ends the server did not hear (a lost `finish`): retried, and flushed before this member's next task. */
  pendingEnds?: PendingEnds
  /** This PC's tool set for the operator (agent-browser.md "The operator's tool sets"), read once per run; absent: `current`. */
  toolset?: () => BrowserOperatorToolset
  /** Where the values read for the consultation's headings are held for its next write task; absent: none is read. */
  carried?: CarriedValues
  /** Where a file the site hands out lies while it is read (receive-file.ts); absent, or no `carried`: every download stays refused. */
  receive?: () => ReceiveStore
  /** The waits before the operator is asked again after no answer (tests shorten them). */
  againMs?: readonly number[]
}

export type BrowserBrowseOutcome =
  | { kind: 'card'; runId: string; words: string }
  | { kind: 'refused'; words: string }

/** How often the AI stop is asked while a run goes on (an emergency stop ends the operator's step within this). */
const STOP_CHECK_MS = 500

/** The cards kept in memory (per signed-in member), at most this many: the oldest go first. */
const KEPT_CARDS = 100

/** The server's refusal of a run → the consultation AI's fixed words. */
function refusedWords(answer: Exclude<BrowserLinesAnswer, { kind: 'ok' }>): string {
  if (answer.kind === 'no-answer') return W.offline
  switch (answer.code) {
    case 'BROWSER_RUN_BUSY': return W.busy
    case 'BROWSER_NOT_ALLOWED': return W.notAllowed
    case 'BROWSER_TYPE_NOT_GRANTED': return W.notGranted
    case 'BROWSER_AI_STOPPED': return W.stopped
    default: return answer.code?.startsWith('BROWSER_DEVICE_') ? W.pc : W.failed
  }
}

export function wireBrowserBrowse(deps: BrowserBrowseDeps) {
  const now = deps.now ?? Date.now
  const busyWindows = deps.busyWindows ?? new Set<string>()
  const cards = new Map<string, BrowserInspectionView>()
  const key = (userId: string, companyId: string, runId: string) => `${userId}|${companyId}|${runId}`
  const keep = (k: string, view: BrowserInspectionView) => {
    cards.delete(k)
    cards.set(k, view)
    while (cards.size > KEPT_CARDS) cards.delete(cards.keys().next().value as string)
  }

  /** The consultation AI's read task: a card for the member, fixed words for the AI. Off: nothing read, started or sent. */
  async function browse(input: {
    companyId: string; conversationId: string | null; site: string; task: string; items: readonly string[]; signal: AbortSignal
  }): Promise<BrowserBrowseOutcome> {
    const refused = (words: string): BrowserBrowseOutcome => ({ kind: 'refused', words })
    if (!deps.aiSwitch()) return refused(W.off)
    const userId = deps.userId()
    if (!userId || !BROWSER_COMPANY_ID_RE.test(input.companyId)) return refused(W.failed)
    const { companyId } = input
    const host = input.site
    // Only a domain the company registered (its current valid policy): the request's host is a name, nothing more.
    if (!deps.registered(companyId, host)) return refused(W.notAllowed)
    if (deps.stopped(companyId)) return refused(W.stopped)
    const operator = deps.operator()
    if (!operator) return refused(W.noOperator)
    // The context is taken before the wait for the window, so a sign-in or setting change meanwhile is seen (Codex review).
    const stillCurrent = deps.context.capture({ companyId, signal: input.signal })
    const found = await deps.openWindow?.(companyId, host, input.signal)
    if (found && deps.stopped(companyId)) return refused(W.stopped)
    const win = deps.window(companyId, host)
    if (!win || win.closed()) return refused(noWindowWords(W.noWindow, found))
    const windowKey = `${companyId}\0${host}`
    if (busyWindows.has(windowKey)) return refused(W.busy)
    if (!stillCurrent()) return refused(W.interrupted)

    // The server decides first: nothing is read or started unless it gives the run (and its lock). The window is taken
    // before asking, so a plan's run cannot start in it meanwhile.
    busyWindows.add(windowKey)
    let runId = ''
    let started: BrowserLinesAnswer
    try {
      // This member's own leftover ends on this company go first, so the lock they hold is let go.
      await deps.pendingEnds?.flush(userId, companyId)
      started = await deps.api.runStart(companyId, { host, ...(input.conversationId ? { conversationId: input.conversationId } : {}) })
      if (started.kind !== 'ok') return refused(refusedWords(started))
      const id = (started.value as { runId?: unknown } | null)?.runId
      if (typeof id !== 'string' || !BROWSER_RUN_ID_RE.test(id)) return refused(W.failed)
      runId = id
    } finally {
      if (!runId) busyWindows.delete(windowKey)
    }

    const steps: BrowserRunLogStep[] = []
    // One tool set for the whole run: only what the operator is told and how its answer is read (the same actions after).
    const toolset = deps.toolset?.() ?? DEFAULT_BROWSER_OPERATOR_TOOLSET
    let outcome: BrowserRunOutcome = 'failed'
    let reason: BrowserRunEndReason | undefined
    let entered = false
    // The run's own signal: the turn's (the member's stop, an administrator's stop, a closed consultation) or the deadline.
    const cut = new AbortController()
    const onTurn = () => cut.abort()
    input.signal.addEventListener('abort', onTurn, { once: true })
    const deadline = now() + L.totalMs
    const timer = setTimeout(() => cut.abort(), L.totalMs)
    // The emergency stop ends the operator's step at once (its CLI killed), not only after its answer (review L5).
    const watchStop = setInterval(() => { if (deps.stopped(companyId)) cut.abort() }, STOP_CHECK_MS)
    const current = () => !cut.signal.aborted && stillCurrent() && !deps.stopped(companyId)
      && !win.closed() && deps.window(companyId, host) === win
    const whyNot = (): BrowserRunEndReason => (input.signal.aborted ? 'stopped-by-person' : deps.stopped(companyId) ? 'ai-stopped'
      : !stillCurrent() ? 'context-changed'
        : win.closed() || deps.window(companyId, host) !== win ? 'window-closed' : now() >= deadline ? 'timeout' : 'context-changed')
    try {
      const parentEnv = deps.parentEnv()
      const resolved = await operator.resolve(deps.cliPath(), parentEnv)
      if (!resolved.ok) { reason = 'operator-failed'; return refused(BROWSER_OPERATOR_REFUSED_WORDS[resolved.code]) }
      if (!current()) { outcome = 'stopped'; reason = whyNot(); return refused(W.interrupted) }
      // `ai` mode: every write the page makes is refused, whatever the operator presses (step ⑤ adds writes).
      // Left in `finally` whatever `enter` answers or throws (a gate attached late must not keep the window in `ai` mode).
      entered = true
      const renew = async () => (await deps.api.runContinue(companyId, runId, { wait: true })).kind === 'ok'
      const files = deps.receive && deps.carried && input.conversationId ? createFileReading({
        store: deps.receive(), target: input.task, items: input.items, today: localMinute(new Date(now()).toISOString()).slice(0, 10), renew, signal: cut.signal, current, timeLeft: () => deadline - now(),
        ask: async (prompt, material, signal, timeoutMs) => {
          const step = await operator.step({ cli: resolved.cli, model: operator.model, parentEnv, prompt, material, signal, timeoutMs: Math.min(L.roundMs, timeoutMs) })
          return step.ok ? step.text : null
        },
      }) : null
      // On a company account screen (or moving there) the AI never starts: the person finishes the login first.
      if (!(await win.enter(() => deps.stopped(companyId) || !current(), undefined, files?.door))) { reason = win.signingIn?.() ? 'need-login' : 'refused'; return refused(win.signingIn?.() ? BROWSER_WORDS.signingIn : W.failed) }

      // Its trail for the member's card only (outside text: never the chat AI's words or the server's log).
      const trail = createOperatorTrail('browse', toolset)
      // The server's last refusal of a step, for the consultation AI's words.
      let refusal: Exclude<BrowserLinesAnswer, { kind: 'ok' }> | null = null
      // The server asks again before every step: the PC, the setting, the stop, the person's level; the lease renewed.
      const mayGoOn = async (...wait: [{ wait: true }] | []) => {
        const going = await deps.api.runContinue(companyId, runId, ...wait)
        if (going.kind === 'ok') return null
        refusal = going
        return { reason: going.kind === 'no-answer' ? 'no-answer' as const : 'refused' as const, why: 'server-refused' as const }
      }
      const got = await operatePage({
        win,
        operator: { toolset, prompt: 'browse', ask: turn => operator.step({ cli: resolved.cli, model: operator.model, parentEnv, prompt: 'browse', toolset, ...turn }) },
        task: {
          host, items: input.items.length, values: [],
          material: turn => browseMaterial({ task: input.task, items: input.items, ...turn, ...(files ? { files: FILE_NOTE } : {}) }),
          read: (text, page) => {
            const parsed = parseBrowseAnswer(text, { snapshot: page, items: input.items.length })
            if ('problem' in parsed) return parsed
            const answer: WorkAnswer = parsed.answer.do === 'done' ? { ...parsed.answer, checks: [], comparedName: null }
              : parsed.answer.do === 'stop' ? { ...parsed.answer, question: null } : parsed.answer
            return { ...parsed, answer }
          },
        },
        writes: NO_PAGE_WRITES,
        ...(files ? { files } : {}),
        going: {
          // `whyNot` is told in this run's own reasons below; the loop only passes it on.
          current, whyNot: () => 'context-changed', steps: L.rounds, timeLeft: () => deadline - now(), signal: cut.signal,
          ...(deps.againMs ? { againMs: deps.againMs } : {}),
          nextStep: () => mayGoOn(), nextField: () => mayGoOn({ wait: true }),
        },
        record: { trail, log: steps },
      })
      if (got.kind === 'end') {
        outcome = got.reason === 'operator-failed' || got.reason === 'bad-answer' || got.reason === 'blocked' ? 'failed' : 'stopped'
        reason = got.reason === 'context-changed' ? whyNot() : got.reason
        if (refusal) return refused(refusedWords(refusal))
        if (got.end.kind === 'stopped' && got.end.why === 'site-window-login') return refused(W.siteWindowLogin)
        return refused(got.reason === 'context-changed' || got.reason === 'timeout' || got.reason === 'rounds' ? W.interrupted : W.failed)
      }
      const answer = got.answer
      const end = answer.do === 'stop' ? { kind: 'stopped' as const, why: answer.why } : { kind: 'done' as const, result: answer.do === 'done' ? answer.result : '' }
      outcome = end.kind
      if (end.kind === 'stopped') reason = end.why
      // The headings' values off the page the operator ended on (page-values.ts), what a stop meanwhile leaves out aside: what
      // the operator had read by then is still the member's card.
      // Once a file was read, its numbers are the answer or there is none: never one of the screen's in their place.
      const file = answer.do === 'done' ? files?.result() ?? null : null
      const items = file?.read?.labels ?? input.items
      const unread = file?.read ? file.read.values.flatMap((v, i) => (v.value.kind === 'unsure' ? [i + 1] : [])) : answer.unread
      const labels = file?.read ? items : items.filter((_, i) => !unread.includes(i + 1))
      const read = file?.read ? file.read.values : deps.carried && input.conversationId && answer.do === 'done' ? await readPageValues({
        runId, ...(deps.log ? { log: deps.log } : {}), win, task: input.task, labels, operator, cli: resolved.cli, parentEnv, signal: cut.signal, current, timeLeft: () => deadline - now(),
        renew: async () => (await deps.api.runContinue(companyId, runId)).kind === 'ok',
      }) : []
      // Kept for this member only, in memory: the card is the one place what the operator read is shown.
      if (deps.userId() !== userId) { outcome = 'stopped'; reason = 'context-changed'; return refused(W.interrupted) }
      const carried = deps.carried?.keep({ userId, companyId, conversationId: input.conversationId }, host, labels, read) ?? []
      // Asked for and not held (not read for certain, or a secret): said, so the AI does not look for its number.
      const missing = read.length > 0 && !file?.read ? labels.filter(l => !carried.some(c => c.label === l)) : []
      const k = key(userId, companyId, runId)
      const readAt = new Date(now()).toISOString()
      const view = (values: typeof carried): BrowserInspectionView => ({
        card: browseCard({ host, items, outcome: end, unread, carried: values, ...(got.framesUnread ? { framesUnread: got.framesUnread } : {}), ...(file?.read ? { counted: true } : {}) }),
        readAt, siteLabel: host, trail: [trail.view()], ...(file?.read?.counted && values.length > 0 && values.length === read.filter(r => r.line !== null).length ? { counted: file.read.counted } : {}),
      })
      keep(k, view(carried))
      // The card's copy of the values goes when they do; the rest of the card stays.
      if (carried.length > 0) deps.carried?.whenGone(() => { if (cards.has(k)) cards.set(k, view([])) })
      return { kind: 'card', runId, words: [browseWordsForAi(end.kind === 'done' ? { kind: 'done' } : end, items, unread), !got.framesUnread ? '' : readAllAsked(end.kind === 'done', items, unread) ? FRAMES_UNREAD_ALL_READ_FOR_AI : FRAMES_UNREAD_FOR_AI, carriedWordsForAi(carried, missing), file ? fileWordsForAi(file.last) : ''].filter(w => w !== '').join('\n') }
    } finally {
      clearTimeout(timer)
      clearInterval(watchStop)
      input.signal.removeEventListener('abort', onTurn)
      cut.abort()
      if (entered) await win.leave().then(() => { if (outcome === 'done') win.finished?.() }).catch(() => {})
      busyWindows.delete(windowKey)
      // The log and the lock: always told (no value in it); lost to the network = kept and sent again until its lease is
      // over (agent-browser.md "Letting a domain go"; a run past its lease counts as ended on the server anyway).
      const body = { outcome, ...(reason ? { reason } : {}), ...runLogFor(started.value, steps) }
      // This PC's own record of which tool set the run used (agent-browser.md "The operator's tool sets"); never the server's.
      ;(deps.log ?? safeLog).info('[browser] operator run ended', { run: logId(runId), phase: logCode('read'), toolset: logCode(toolset), outcome: logCode(outcome), reason: logCode(reason) })
      void sendEnd(deps.pendingEnds, { runId, userId, companyId, until: now() + BROWSER_RUN_LIMITS.leaseMs }, () => deps.api.runFinish(companyId, runId, body))
    }
  }

  return {
    /** Whether the tool may exist at all (the switch, asked per turn). */
    available: () => deps.aiSwitch(),
    browse,
    /** The member's card of a run (the inspection card's IPC asks it for a `bo_` id). */
    card(userId: string, companyId: string, runId: string): BrowserInspectionView | undefined {
      return cards.get(key(userId, companyId, runId))
    },
    /** Sign-out: no card of the previous account stays in memory. */
    clear: () => cards.clear(),
  }
}

export type BrowserBrowseWiring = ReturnType<typeof wireBrowserBrowse>
