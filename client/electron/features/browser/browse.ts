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
import { browserRunAllowance, browserRunStalled } from '../../../../shared/core/browser-run-budget'
import type { BrowserPageSnapshot } from '../../../shared/browser-browse'
import { OTHER_SITE_WORDS, type OtherSiteRead } from './other-site'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import {
  BROWSER_BROWSE_LIMITS as L, BROWSER_BROWSE_WORDS as W, browseCard, browseMaterial, browseWordsForAi, FRAMES_UNREAD_ALL_READ_FOR_AI, FRAMES_UNREAD_FOR_AI, parseBrowseAnswer, readAllAsked,
  type BrowserBrowseSurface,
  type BrowserPageWords,
} from '../../../shared/browser-browse'
import { carriedWordsForAi, localMinute } from '../../../shared/browser-carried'
import type { CarriedValues } from './carried-values'
import { readingWordsForAi } from '../../../shared/browser-reading'
import type { BrowserInspectionView } from '../../../shared/browser-inspection'
import type { BrowserCard } from '../../../../shared/core/browser-card'
import type { WorkAnswer } from '../../../shared/browser-frame-writes'
import { BROWSER_OPERATOR_REFUSED_WORDS } from '../../../shared/browser-operator'
import { createOperatorTrail } from '../../../shared/browser-operator-trail'
import { BROWSER_WORDS, afterLoginRemoved, type BrowserRunWindow } from '../../../shared/browser-operation'
import { BROWSER_RUN_ID_RE, BROWSER_RUN_LIMITS, type BrowserRunEndReason, type BrowserRunLogStep, type BrowserRunOutcome } from '../../../../shared/core/browser-run-log'
import type { BrowserAiSwitch } from './ai-switch'
import type { BrowserContext } from './context'
import type { BrowserLinesAnswer, BrowserRunsApi } from './lines-api'
import { createFileReading } from './file-reading'
import type { KeptFiles } from './keep-received'
import { FILE_NOTE, fileSourceForAi, fileSourceNote, fileWordsForAi, LAST_FILE_ONLY, ROWS_LABEL, keptWordsForAi } from '../../../shared/browser-file-words'
import type { ReceiveStore } from './receive-file'
import { NO_PAGE_WRITES, operatePage, signInPlace } from './page-operation'
import { readPageValues } from './page-values'
import { PART_WORDS, type OpenPart, type PartAsk } from './part'
import { readForPerson } from './reading'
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
  /** `asking`: this one read, for a window opened for it alone (other-site.ts). */
  window(companyId: string, host: string, asking?: OtherSiteRead): BrowserBrowseSurface | null
  /** Whether the company registered the domain (its current valid policy, controller `siteNow`). */
  registered(companyId: string, host: string): boolean
  /**
   * The window a run needs (controller `windowForRun`, agent-browser.md "The window a run needs"): asked before the run
   * looks for it, so the member never opens it themselves.
   */
  openWindow?(companyId: string, host: string, signal: AbortSignal, asking?: OtherSiteRead): Promise<BrowserRunWindow>
  /**
   * The card of a run that met the site's login takes ［開いてログインする］ and goes on once the member is back (work-cards.ts
   * `loginAsk`); false, or absent (a step with nobody there): the card only says a login is needed.
   */
  loginAsk?(of: { companyId: string; conversationId: string; host: string }, runId: string, signInAt: string | null): boolean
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
  /** Where the values read for the consultation's headings are held for its next write task; absent: none is read. */
  carried?: CarriedValues
  /** Where a file the site hands out lies while it is read (receive-file.ts); absent, or no `carried`: every download stays refused. */
  receive?: () => ReceiveStore
  /** Where a received file stays for a later step. Absent: a PDF is not received. */
  kept?: () => Pick<KeptFiles, 'keep'>
  /** What a company's Skill reads for one of its records (part.ts); absent: no Skill can be named. */
  part?: OpenPart
  /** The waits before the operator is asked again after no answer (tests shorten them). */
  againMs?: readonly number[]
}

/** A read run for the app itself: every page as the operator saw it, then one step of a tool-less AI. No card, and no word of it to an AI. */
export interface BrowseLook {
  /** `opened`: loaded since the operator took the window: by an address it gave, or at another one than it stood on. A press alone may have loaded nothing. */
  page(page: BrowserPageSnapshot, opened: boolean): void
  /** The operator is through (`whole`: it said it saw all it was asked to), before the window is given back. */
  then(o: { step(turn: Pick<Parameters<PreviewOperator['step']>[0], 'prompt' | 'material' | 'timeoutMs'>): ReturnType<PreviewOperator['step']>; /** The site's account as the page's own mark says it (`BrowserBrowseSurface.accountMarker`). */ account(meta: string): Promise<string | null>; /** The page it stopped on, as the app's own words of it (`words()`); null: too long, or gone. */ words(): Promise<BrowserPageWords | null>; whole: boolean; timeLeft(): number }): Promise<void>
}

export type BrowserBrowseOutcome =
  | { kind: 'card'; runId: string; words: string; /** Two things on the site have the record's number: none was read. */ twice?: true; /** It stopped before its end (a login, a stop). */ unfinished?: true }
  | { kind: 'refused'; words: string }

/** How often the AI stop is asked while a run goes on (an emergency stop ends the operator's step within this). */
const STOP_CHECK_MS = 500

/** What the card says of what was kept: files and rows' pictures apart, and an amount the app cannot be sure of. */
/** The card of a run with a file of another host's says whose it is, among what is never folded away. */
const fromElsewhere = (card: BrowserCard, page: string, sources: readonly string[]): BrowserCard => ({ ...card, notes: [...card.notes, ...sources.map(from => fileSourceNote(from, page))] })
const keptOnCard = (kept: ReadonlyArray<{ row?: { dateSure: boolean; amountSure: boolean } }>) => {
  const rows = kept.filter(k => k.row)
  return { ...(kept.length > rows.length ? { kept: kept.length - rows.length } : {}), ...(rows.length > 0 ? { keptRows: rows.length } : {}), ...(rows.some(k => !k.row!.dateSure || !k.row!.amountSure) ? { rowAmountUnsure: true } : {}) }
}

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
    companyId: string; conversationId: string | null; site: string; task: string; items: readonly string[]; answers?: readonly string[]; signal: AbortSignal; /** Instead of the site, the task and the items: the Skill and the record say them. */ part?: PartAsk; look?: BrowseLook; /** Only `browseAcrossSites` gives it: no other read opens a page another site asked for. */ asking?: OtherSiteRead
  }): Promise<BrowserBrowseOutcome> {
    const { look } = input
    const refused = (words: string): BrowserBrowseOutcome => ({ kind: 'refused', words })
    if (!deps.aiSwitch()) return refused(W.off)
    const userId = deps.userId()
    if (!userId || !BROWSER_COMPANY_ID_RE.test(input.companyId)) return refused(W.failed)
    const { companyId } = input
    if (input.part && (!deps.part || !deps.carried || !input.conversationId)) return refused(PART_WORDS.off)
    const opened = input.part ? await deps.part!(companyId, input.part) : null
    if (opened && 'refused' in opened) return refused(opened.refused)
    if (deps.userId() !== userId || input.signal.aborted) return refused(W.interrupted)
    const part = opened?.part ?? null
    const host = part?.site ?? input.site
    const task = part?.task ?? input.task
    const items = part ? part.gives.map(g => g.label) : input.items
    // Only a domain the company registered (its current valid policy): the request's host is a name, nothing more.
    if (!deps.registered(companyId, host)) return refused(W.notAllowed)
    if (deps.stopped(companyId)) return refused(W.stopped)
    const operator = deps.operator()
    if (!operator) return refused(W.noOperator)
    // The context is taken before the wait for the window, so a sign-in or setting change meanwhile is seen (Codex review).
    const stillCurrent = deps.context.capture({ companyId, signal: input.signal })
    const { asking } = input
    const found = await deps.openWindow?.(companyId, host, input.signal, asking)
    if (found && deps.stopped(companyId)) return refused(W.stopped)
    if (found?.kind === 'none' && found.notForMember) return refused(W.notAllowed)
    // A window of one read goes with the run: no ［開いてログインする］ for it, and no login told as missing.
    const oneRead = !!found && found.kind !== 'none' && !!found.oneRead
    const win = deps.window(companyId, host, asking)
    if (!win || win.closed()) return refused(W.noWindow)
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
    let outcome: BrowserRunOutcome = 'failed'
    let reason: BrowserRunEndReason | undefined
    let entered = false
    // The run's own signal: the turn's (the member's stop, an administrator's stop, a closed consultation) or the deadline.
    const cut = new AbortController()
    const onTurn = () => cut.abort()
    input.signal.addEventListener('abort', onTurn, { once: true })
    const startedAt = now()
    const { budget, steps: rounds, operateMs } = browserRunAllowance(started.value)
    const deadline = startedAt + operateMs
    const timer = setTimeout(() => cut.abort(), operateMs)
    // The emergency stop ends the operator's step at once (its CLI killed), not only after its answer (review L5).
    const watchStop = setInterval(() => { if (deps.stopped(companyId)) cut.abort() }, STOP_CHECK_MS)
    const current = () => !cut.signal.aborted && stillCurrent() && !deps.stopped(companyId)
      && !win.closed() && deps.window(companyId, host, asking) === win
    const whyNot = (): BrowserRunEndReason => (input.signal.aborted ? 'stopped-by-person' : deps.stopped(companyId) ? 'ai-stopped'
      : !stillCurrent() ? 'context-changed'
        : win.closed() || deps.window(companyId, host, asking) !== win ? 'window-closed' : now() >= deadline ? 'timeout' : 'context-changed')
    try {
      const parentEnv = deps.parentEnv()
      const resolved = await operator.resolve(deps.cliPath(), parentEnv)
      if (!resolved.ok) { reason = 'operator-failed'; return refused(BROWSER_OPERATOR_REFUSED_WORDS[resolved.code]) }
      if (!current()) { outcome = 'stopped'; reason = whyNot(); return refused(W.interrupted) }
      // `ai` mode: every write the page makes is refused, whatever the operator presses (step ⑤ adds writes).
      // Left in `finally` whatever `enter` answers or throws (a gate attached late must not keep the window in `ai` mode).
      entered = true
      // A Skill's reading of a page is declared: a file is no answer to it; nor to a look at what is there.
      const files = deps.receive && deps.carried && input.conversationId && !part && !look ? createFileReading({
        store: deps.receive(), companyId, target: input.task,
        // How many rows, where nothing was asked for: a file is said to be of something.
        items: input.items.length > 0 ? input.items : [ROWS_LABEL], today: localMinute(new Date(now()).toISOString()).slice(0, 10),
        renew: async () => (await deps.api.runContinue(companyId, runId, { wait: true })).kind === 'ok', signal: cut.signal, current, timeLeft: () => deadline - now(),
        ...(deps.kept ? { keep: ({ from, ...file }) => deps.kept!().keep(companyId, { ...file, origin: { hosts: [from ?? host], elsewhere: from ? [from] : [] } }) } : {}),
        ...(win.rowPicture ? { shoot: at => win.rowPicture!(at) } : {}),
        ask: async (prompt, material, signal, timeoutMs) => {
          const step = await operator.step({ cli: resolved.cli, model: operator.model, parentEnv, prompt, material, signal, timeoutMs: Math.min(L.roundMs, timeoutMs) })
          return step.ok ? step.text : null
        },
      }) : null
      // On a company account screen (or moving there) the AI never starts: the person finishes the login first.
      /** The member's ［開いてログインする］ on this run's card: only a consultation of theirs can go on after it. */
      const offerLogin = (signInAt: string | null): boolean => !look && !!input.conversationId && deps.userId() === userId
        && deps.loginAsk?.({ companyId, conversationId: input.conversationId, host }, runId, signInAt) === true
      if (!(await win.enter(() => deps.stopped(companyId) || !current(), undefined, files?.door))) {
        if (oneRead) { reason = 'refused'; return refused(afterLoginRemoved(OTHER_SITE_WORDS.notOpened(host), found)) }
        if (!win.signingIn?.()) { reason = 'refused'; return refused(W.failed) }
        reason = 'need-login'
        // A company account's screen before the AI ever started: the same card, so the press is there too.
        if (!offerLogin(signInPlace(win.address?.() ?? null, host))) return refused(afterLoginRemoved(BROWSER_WORDS.signingIn, found))
        keep(key(userId, companyId, runId), {
          card: browseCard({ host, items, outcome: { kind: 'stopped', why: 'need-login' }, unread: items.map((_, i) => i + 1), login: true }),
          readAt: new Date(now()).toISOString(), siteLabel: host, next: { kind: 'login', resume: true },
        })
        return { kind: 'card', runId, words: afterLoginRemoved(browseWordsForAi({ kind: 'stopped', why: 'need-login' }, items, [], false, true), found) }
      }

      // Its trail for the member's card only (outside text: never the chat AI's words or the server's log).
      const trail = createOperatorTrail('browse')
      // The server's last refusal of a step, for the consultation AI's words.
      let refusal: Exclude<BrowserLinesAnswer, { kind: 'ok' }> | null = null
      // The server asks again before every step: the PC, the setting, the stop, the person's level; the lease renewed.
      const mayGoOn = async (...wait: [{ wait: true }] | []) => {
        const going = await deps.api.runContinue(companyId, runId, ...wait)
        if (going.kind === 'ok') return null
        refusal = going
        return { reason: going.kind === 'no-answer' ? 'no-answer' as const : 'refused' as const, why: 'server-refused' as const }
      }
      // Two things on the site have the record's number: by the operator where it stops, by the app on the page it ended on.
      let twice = false
      // The same window, its every page handed on as the operator sees it.
      let went = false
      let stood: string | null = null
      const watched = !look ? win : Object.assign(Object.create(win) as typeof win, {
        async snapshot() {
          const page = await win.snapshot()
          if (!page) return page
          stood ??= page.address
          went ||= page.address !== stood
          look.page(page, went)
          return page
        },
        async act(...[action, ...rest]: Parameters<typeof win.act>) {
          const did = await win.act(action, ...rest)
          if (action.do === 'go' && did.outcome === 'ok') went = true
          // Back may show a page again as it was left (the sent form): it is stood on, not opened.
          if (action.do === 'back') { went = false; stood = null }
          return did
        },
      })
      const got = await operatePage({
        win: watched,
        operator: { prompt: 'browse', ask: turn => operator.step({ cli: resolved.cli, model: operator.model, parentEnv, prompt: 'browse', ...turn }) },
        task: {
          host, items: items.length, values: [],
          material: turn => browseMaterial({ task, items, ...(part ? { steps: part.steps } : {}), ...(files ? { files: FILE_NOTE } : {}), ...turn }),
          read: (text, page) => {
            const parsed = parseBrowseAnswer(text, { snapshot: page, items: items.length })
            if ('problem' in parsed) return parsed
            if (part && parsed.answer.do === 'stop') twice = parsed.answer.twice === true
            const answer: WorkAnswer = parsed.answer.do === 'done' ? { ...parsed.answer, checks: [], comparedName: null }
              : parsed.answer.do === 'stop' ? { ...parsed.answer, question: null } : parsed.answer
            return { ...parsed, answer }
          },
        },
        writes: NO_PAGE_WRITES,
        ...(files ? { files } : {}),
        going: {
          // `whyNot` is told in this run's own reasons below; the loop only passes it on.
          current, whyNot: () => 'context-changed', steps: rounds, stalled: (step, staleLooks) => browserRunStalled(budget, { step, staleLooks, ranMs: now() - startedAt }), timeLeft: () => deadline - now(), signal: cut.signal,
          ...(deps.againMs ? { againMs: deps.againMs } : {}),
          nextStep: () => mayGoOn(), nextField: () => mayGoOn({ wait: true }),
        },
        record: { trail, log: steps },
      })
      const ended = got.kind === 'answer' ? got.answer : null
      if (look && current() && !(ended?.do === 'stop' && ended.why === 'need-login') && (await mayGoOn()) === null && current()) {
        await look.then({ step: turn => operator.step({ cli: resolved.cli, model: operator.model, parentEnv, signal: cut.signal, ...turn }), account: async meta => await win.accountMarker?.(meta).catch(() => null) ?? null, words: async () => await win.words?.().catch(() => null) ?? null, whole: ended?.do === 'done', timeLeft: () => deadline - now() })
      }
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
      if (look) return refused('')
      // The headings' values off the page the operator ended on (page-values.ts), what a stop meanwhile leaves out aside: what
      // the operator had read by then is still the member's card.
      const asked = items.flatMap((_, i) => (answer.unread.includes(i + 1) ? [] : [i]))
      // Once a file was read, its numbers are the answer or there is none: never one of the screen's in their place.
      const file = answer.do === 'done' ? files?.result() ?? null : null
      /** Whose the files are that the operated site did not hand out. */
      const sources = files?.sources() ?? []
      const labels = file?.read ? file.read.labels : asked.map(i => items[i])
      const reader = part?.reader(asked)
      const renew = async () => (await deps.api.runContinue(companyId, runId)).kind === 'ok'
      const read = file?.read ? file.read.values : deps.carried && input.conversationId && answer.do === 'done' ? await readPageValues({
        runId, ...(deps.log ? { log: deps.log } : {}), win, task, labels, ...(reader ? { by: reader } : {}), operator, cli: resolved.cli, parentEnv, signal: cut.signal, current, timeLeft: () => deadline - now(),
        renew,
      }) : []
      // What was asked for, understood by an AI without tools and shown beside the page's own lines. `carried` holds the two
      // hours it is kept for: without it nothing is read.
      const answers = input.answers ?? []
      // A Skill's own answers are declared: nothing is left to understand.
      const reading = deps.carried && !part && !file?.read && answer.do === 'done' ? await readForPerson({
        win, task: input.task, answers, operator, cli: resolved.cli, parentEnv, signal: cut.signal, renew, current, timeLeft: () => deadline - now(),
        none: why => (deps.log ?? safeLog).info('[browser] page not read for the person', { run: logId(runId), why: logCode(why) }),
      }) : null
      twice ||= !!part && read.some(r => r.twice)
      // Kept for this member only, in memory: the card is the one place what the operator read is shown.
      if (deps.userId() !== userId) { outcome = 'stopped'; reason = 'context-changed'; return refused(W.interrupted) }
      const needsLogin = end.kind === 'stopped' && end.why === 'need-login'
      if (needsLogin && oneRead) { reason = 'refused'; return refused(afterLoginRemoved(OTHER_SITE_WORDS.notOpened(host), found)) }
      const login = needsLogin && offerLogin((got.kind === 'answer' ? got.signInAt : null) ?? null)
      const carried = deps.carried?.keep({ userId, companyId, conversationId: input.conversationId }, file?.read?.from ?? host, labels, read, part ? asked.map(i => part.gives[i]) : []) ?? []
      // Asked for and not held (not read for certain, or a secret): said, so the AI does not look for its number.
      const missing = !part && !file?.read && read.length > 0 ? labels.filter(l => !carried.some(c => c.label === l)) : []
      // A Skill's answer the app could not make sure of is unread, whatever the operator said of it.
      const unread = part ? items.flatMap((label, i) => (carried.some(c => c.label === label) ? [] : [i + 1]))
        : file?.read ? file.read.values.flatMap((v, i) => (v.value.kind === 'unsure' ? [i + 1] : [])) : answer.unread
      const shown = file?.read ? file.read.labels : items
      const k = key(userId, companyId, runId)
      const readAt = new Date(now()).toISOString()
      const view = (values: typeof carried, seen: typeof reading): BrowserInspectionView => ({
        card: fromElsewhere(browseCard({ host, items: shown, outcome: end, unread, carried: values, reading: !!seen, twice, login, ...(file?.read ? { counted: true, ...(file.read.lost ? { fileLost: true } : {}) } : file && file.last !== 'file-kept' ? { fileLost: true } : {}), ...(files ? keptOnCard(files.kept()) : {}), ...(got.framesUnread ? { framesUnread: got.framesUnread } : {}) }), host, sources),
        ...(login ? { next: { kind: 'login' as const, resume: true as const } } : {}),
        readAt, siteLabel: host, trail: [trail.view()],
        ...(file?.read?.counted && values.length > 0 && values.length === read.filter(r => r.line !== null).length ? { counted: file.read.counted } : {}), ...(seen ? { reading: { ...seen, ...(seen.answer === null && end.kind === 'done' && end.result.trim() !== '' ? { soFar: end.result } : {}) } } : {}),
      })
      keep(k, view(carried, reading))
      // The card's copy of the values goes when they do, and the reading with them; the rest of the card stays.
      if (carried.length > 0 || reading) deps.carried?.whenGone(() => { if (cards.has(k)) cards.set(k, view([], null)) })
      return { kind: 'card', runId, ...(twice ? { twice: true as const } : {}), ...(end.kind === 'done' ? {} : { unfinished: true as const }), words: [needsLogin ? afterLoginRemoved(browseWordsForAi(end, shown, unread, twice, login), found) : browseWordsForAi(end.kind === 'done' ? { kind: 'done' } : end, shown, unread, twice), !got.framesUnread ? '' : readAllAsked(end.kind === 'done', shown, unread) ? FRAMES_UNREAD_ALL_READ_FOR_AI : FRAMES_UNREAD_FOR_AI, carriedWordsForAi(carried, missing), file ? fileWordsForAi(file.last) : '', ...sources.map(from => fileSourceForAi(from, host)), keptWordsForAi(files?.kept() ?? []), file?.read?.several ? `${LAST_FILE_ONLY}。ユーザーにもそう伝えてください。` : '', readingWordsForAi(reading, answers.length > 0 && !file?.read)].filter(w => w !== '').join('\n') }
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
      ;(deps.log ?? safeLog).info('[browser] operator run ended', { run: logId(runId), phase: logCode('read'), outcome: logCode(outcome), reason: logCode(reason) })
      const told = sendEnd(deps.pendingEnds, { runId, userId, companyId, until: now() + BROWSER_RUN_LIMITS.leaseMs }, () => deps.api.runFinish(companyId, runId, body))
      // The next run in this window is the app's own, at once: the lock is let go first.
      if (look) await told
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
