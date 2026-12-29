/**
 * The operator's runs of 「ブラウザ操作」 (redesign step ④; agent-browser.md "The operator's window tools"; design memo §3 I5 /
 * I8, §7-1, D10). The operator AI moves through a registered domain's pages in the member's own window, **reading only**
 * (the window's gate refuses every write). The server decides whether a run may start and go on, holds the lock, and
 * keeps the run's log.
 *
 * Invariants (each tested in tests/unit/browser-runs.test.ts):
 * - **The gate** (start — after the body's shape — and every continue, in this order): this PC (`devices.check`: an enabled registration of the
 *   member, for every role as on the plan paths, and on a continue the very registration the run
 *   started from), the company's mode with the member's override on and the domain registered exactly
 *   (`BROWSER_NOT_ALLOWED`), the AI not stopped (`BROWSER_AI_STOPPED`), the member's own level on the domain at least
 *   見るだけ (`siteGrants.allows(…, 'read')`, `BROWSER_TYPE_NOT_GRANTED`). A refusal at a continue ends the run
 *   (`refused`) and lets the lock go. Finishing and the list never ask it: clean-up never stops.
 * - **The lock** (D10): at most one running run per company × domain — the partial unique index on `browser_runs`; a
 *   second start is `BROWSER_RUN_BUSY` and changes nothing. A run holds it until it finishes, is refused, its member
 *   leaves, its lease (`BROWSER_RUN_LIMITS.leaseMs`, renewed by each continue) runs out, or it reaches its budget's
 *   `runMs` whatever its renewals — judged on every touch (start on that domain, continue, finish), never by a timer, so
 *   a crashed app frees the domain at the latest a lease later.
 * - **Left behind** (`leftBehind`): a run whose app died (quit, restart, crash) is ended by the same PC's next app process:
 *   the member's own runs, bound to that PC's registration, started before a time of **this server's clock** that the app
 *   took (`asOf`) before it sent any start — so it never reaches a run of the asking process, however late the request
 *   arrives. A frames run is ended as the app ends it itself: a write still on its way keeps the site busy until it is
 *   reported or becomes `unknown`.
 * - **The budget** ("Room for a Skill run", shared/core/browser-run-budget.ts): chosen here at the start by the core's one
 *   rule `browserRunBudgetFor` from this server's own rows — `skill` only for a write task's run naming its member's
 *   frames run of an approved company Skill that is open, `skill_preview` for one naming it while it still waits (its
 *   preview: an allowance of its own, never the work's); everything else `standard` — stored with the row (fixed by
 *   trigger) and answered. **Once per frames run**: a later write run naming a frames run that already had its `skill`
 *   run is refused (`BROWSER_RUN_WORK_TAKEN`; the check here and a partial unique index). Every continue takes one of its
 *   `steps` (compare-and-set): past them the run ends (`timed_out`, `rounds`). A continue `{ wait: true }` (the app waits
 *   for the person's answer on a card: a press, 「書いてよい」) asks the same gate and renews the lease without a step — a
 *   card's ten minutes are not cut by the two-minute lease, and still never past the run's hard end.
 * - **Never past the frames run** (`browserRunWindow`): a run naming a frames run ends (`ends_at`, fixed) no later than
 *   that frames run does, and the answer's `operateMs` tells the app how long it may operate; with less than a minute left
 *   it is refused (`BROWSER_RUN_TOO_LATE`).
 * - **Past its lease = ended, everywhere** (agent-browser.md "Letting a domain go"): a running row past its lease or hard end
 *   is ended `timed_out` on every touch — the lock (`runningOn`, start), a continue, the finish, the list, and the frames
 *   run asking whether its work is over (`workRunOver`) — so nothing reads it as still holding the domain.
 * - **The log** (I8): only steps that pass `browserRunLogProblem` (page patterns, the fixed actions, labels already in
 *   the kept form): no value can be stored. A log with no room for every step says how many are missing. Written once per run, append-only (trigger). The member sees their own runs,
 *   an owner / admin everyone's; another company's run is the same 404 as none.
 * - **A sign-in nobody comes to** (`loginWaits`): a run that stopped at a site's sign-in while its member is away is told to
 *   that member, once. The app names the run and nothing else; whom, which site and the words come from this run's row, so
 *   no one can be sent a text or told of another's work: the member's own run, ended needing a sign-in between
 *   `BROWSER_LOGIN_WAIT.tellAfterMs` and `goneAfterMs` ago, no run of theirs on that site since (they went on), the site
 *   still the company's. Once per run by the notice's unique key, written before anything is sent (a send that fails is not
 *   tried again). The words hold the site as registered — never a page's text or address, nor the request's words.
 * Nothing here reads, stores or answers a value the site showed or the operator typed.
 */
import { browserAiStopped, levelAllows, normalizeBrowserHost, type BrowserOperationSettings } from '../../shared/core/browser-operation'
import {
  BROWSER_RUN_ID_RE, BROWSER_RUN_LIMITS, BROWSER_RUN_OUTCOMES, browserRunLogProblem, browserRunWritesProblem, isBrowserRunEndReason, isBrowserRunStepsLeftOut,
  type BrowserRunLogStep, type BrowserRunOutcome, type BrowserRunState, type BrowserRunWriteStep,
} from '../../shared/core/browser-run-log'
import { BROWSER_LOGIN_WAIT } from '../../shared/core/browser-login-wait'
import { BROWSER_RUN_BUDGETS, browserRunBudgetFor, browserRunWindow } from '../../shared/core/browser-run-budget'
import type { BrowserRunContinued, BrowserRunSend, BrowserRunsList, BrowserRunStarted, BrowserRunView } from '../../shared/types/browser-runs'
import type { NotificationKind } from '../../shared/types/notifications'
import type { BrowserRunFilter, BrowserRunRepository, BrowserRunRow } from '../ports/browser-runs'
import type { AccountDirectory } from '../ports/accounts'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { NotificationRow } from '../ports/notifications'
import type { Transactions } from '../ports/transactions'
import { hasFullAccess, type Member } from './access'
import type { BrowserDeviceGate } from './browser-devices'
import type { BrowserFrameRunSends } from './browser-frames'
import type { BrowserSiteGrants } from './browser-site-grants'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

export interface BrowserRunDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  browserPolicy: (member: Member) => BrowserOperationSettings
  aiStops: (member: Member) => { all: boolean; tools: readonly string[] }
  devices: Pick<BrowserDeviceGate, 'check'>
  siteGrants: Pick<BrowserSiteGrants, 'allows'>
  /**
   * The frames run holding this domain (services/browser-frames.ts `holderOn`; step ⑤b joins the two locks): its id,
   * member, source and state (the budget's rule reads the last two) and when it ends by its times (ms), `busy` while an
   * ended run's write may still be on its
   * way, or null. Absent: no frames service (tests of ④).
   */
  frameRunOn?: (companyId: string, host: string) => { runId: string; userId: string; source: string; draft?: boolean; state: string; endsAt: number } | 'busy' | null
  /** What the frames runs sent, for the list (services/browser-frames.ts `sendsOf`, `runsInDoubt`). */
  sends: {
    sendsOf: (companyId: string, frameRunIds: readonly string[]) => ReadonlyMap<string, BrowserFrameRunSends>
    runsInDoubt: (companyId: string) => string[]
  }
  /** A Skill's path as this reader may be told it (services/browser-skills.ts `readsSkill`). */
  readsSkill: (member: Member, skill: string) => Outcome<string>
  accounts: Pick<AccountDirectory, 'byIds'>
  /** The frames run's own end (services/browser-frames.ts `end`): what the app sends when its work is over. Absent: tests of ④. */
  endFrameRun?: (member: Member, runId: string) => unknown
  /** The member's apps read their notices again. Absent: they do at their next check. */
  noticesChanged?: (companyId: string, userIds: string[]) => void
  /** The notices' way out of ACB (as services/notifications.ts `outside`); must not block. Absent: told in ACB only. */
  outside?: (companyId: string, rows: NotificationRow[]) => void
}

export const BROWSER_OPERATOR_RUN_WORDS = {
  badRun: '頼み方の形が正しくありません',
  badFilter: '絞り込みの形が正しくありません',
  notFound: 'この作業が見つかりません',
  notAllowed: 'この会社では、いまこのサイトは使えません',
  aiStopped: 'AI が止められているので、ブラウザ操作はできません',
  notGranted: 'このサイトを AI に見てもらうことは、管理者から認められていません',
  busy: 'このサイトでは、いま別の AI の作業が動いています。終わってから、もう一度頼んでください',
  ended: 'この作業は、もう終わっています',
  elsewhere: 'この作業は、別の PC で始めたものです',
  workTaken: 'この計画の作業は、もう始まっています。もう一度頼んでください',
  notWaiting: 'この作業は、いまログインを待っていません',
  loginNotice: (site: string) => `ブラウザの仕事が、ログインのところで止まりました（サイト：${site}）。「AIへの相談」を開いてログインすると、続けられます。時間がたっていたら、もう一度頼んでください`,
  loginOutside: (site: string) => `ACB：ブラウザの仕事が、ログインのところで止まりました（サイト：${site}）。\nACB を開いてログインすると、続けられます。時間がたっていたら、もう一度頼んでください。`,
  /** The same of a run no consultation asked for (a timed step's): nothing to open there and nothing to ask for again. */
  loginNoticeByItself: (site: string) => `自動の仕事が、ログインを待っています（サイト：${site}）。ACB でログインすると、次の回から進みます`,
  loginOutsideByItself: (site: string) => `ACB：自動の仕事が、ログインを待っています（サイト：${site}）。\nACB を開いてログインすると、次の回から進みます。`,
  tooLate: '時間切れです。計画の残り時間が足りないため、作業を始めませんでした。もう一度頼んでください',
} as const
const W = BROWSER_OPERATOR_RUN_WORDS

const LOGIN_KIND: NotificationKind = 'browser_login_waiting'
/** A run waiting for its member's sign-in: one notice per run. */
const LOGIN_KEY_RE = /^browser_login_waiting:(bo_[0-9a-f]{32})$/
/** The member's newest runs looked through for a later one on the site (runs take turns on a site: few fit in the wait). */
const LATER_RUNS_SEEN = 200

const CONVERSATION_RE = /^[A-Za-z0-9_-]{1,100}$/
const FRAME_RUN_ID_RE = /^bf_[0-9a-f]{32}$/
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const iso = (ms: number) => new Date(ms).toISOString()

function grouped<T, K>(items: readonly T[], keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>()
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item])
  return groups
}

/** What GET /browser-runs may be asked, as it came. */
export interface BrowserRunListQuery {
  user?: string
  host?: string
  from?: string
  to?: string
}

/** The list's query as a filter, or null: a part that is there but not a time, a person or a site. */
function listFilter(query: BrowserRunListQuery): BrowserRunFilter | null {
  const { user, host, from, to } = query
  const time = (v: string) => (/^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v)) ? iso(Date.parse(v)) : null)
  const [since, until] = [from, to].map(v => (v === undefined ? undefined : time(v)))
  if (since === null || until === null || (user !== undefined && (user === '' || user.length > 200)) || (host !== undefined && normalizeBrowserHost(host) !== host)) return null
  return { ...(user !== undefined ? { userId: user } : {}), ...(host !== undefined ? { host } : {}), ...(since !== undefined ? { from: since } : {}), ...(until !== undefined ? { to: until } : {}) }
}

/** A run's refusal reason word as stored (fixed words only). */
const REFUSAL_REASON: Record<string, string> = {
  BROWSER_NOT_ALLOWED: 'setting', BROWSER_AI_STOPPED: 'ai-stopped', BROWSER_TYPE_NOT_GRANTED: 'not-granted',
}

export function createBrowserRunService(deps: BrowserRunDeps) {
  const repo = (companyId: string): BrowserRunRepository => deps.companyData.forCompany(companyId).browserRuns

  /** The setting, the stop and the person's level on the domain (the PC is checked by the caller). */
  function allowed(member: Member, host: string): Refusal | null {
    const settings = deps.browserPolicy(member)
    if (settings.mode !== 'on' || !settings.sites.some(s => s.host === host)) return refuse('conflict', W.notAllowed, { code: 'BROWSER_NOT_ALLOWED' })
    if (browserAiStopped(deps.aiStops(member))) return refuse('conflict', W.aiStopped, { code: 'BROWSER_AI_STOPPED' })
    if (!deps.siteGrants.allows(member, host, 'read')) return refuse('forbidden', W.notGranted, { code: 'BROWSER_TYPE_NOT_GRANTED' })
    return null
  }

  /** A run's hard end: as fixed at its start (an older build's row: its start + its budget's `runMs`). */
  const endOf = (row: BrowserRunRow) => (row.endsAt !== null ? Date.parse(row.endsAt) : Date.parse(row.startedAt) + BROWSER_RUN_BUDGETS[row.budget].runMs)
  /** Has a running row run out (its lease, or its hard end)? */
  const outOfTime = (row: BrowserRunRow, now: number) => Date.parse(row.leaseUntil) <= now || endOf(row) <= now

  /** A running row past its time ends `timed_out` (on every touch). True when it did. */
  function settleTime(companyId: string, row: BrowserRunRow, now: number): boolean {
    if (row.state !== 'running' || !outOfTime(row, now)) return false
    return repo(companyId).end(row.id, 'timed_out', 'timeout', iso(now))
  }

  /** The member's own run (anyone else's, another company's: the same 404 as none). */
  function ownRun(member: Member, runId: unknown): BrowserRunRow | null {
    if (typeof runId !== 'string' || !BROWSER_RUN_ID_RE.test(runId)) return null
    const row = repo(member.companyId).byId(runId)
    return row && row.userId === member.userId ? row : null
  }

  function view(row: BrowserRunRow, steps: BrowserRunLogStep[]) {
    return { id: row.id, userId: row.userId, host: row.host, state: row.state, reason: row.reason, startedAt: row.startedAt, endedAt: row.endedAt, steps, ...(row.stepsLeftOut > 0 ? { stepsLeftOut: row.stepsLeftOut } : {}) }
  }

  /** Does this run of the member still wait for their sign-in? */
  function waitsForSignIn(member: Member, run: BrowserRunRow): boolean {
    if (run.reason !== 'need-login' || run.endedAt === null) return false
    const ended = Date.parse(run.endedAt)
    if (deps.clock.nowMs() - ended > BROWSER_LOGIN_WAIT.goneAfterMs) return false
    const settings = deps.browserPolicy(member)
    if (settings.mode !== 'on' || !settings.sites.some(s => s.host === run.host)) return false
    return !repo(member.companyId).list(LATER_RUNS_SEEN, { userId: member.userId }).some(r => r.id !== run.id && r.host === run.host && Date.parse(r.startedAt) >= ended)
  }

  const loginWaits = {
    /** POST /browser-runs/:runId/login-wait (no body): the member's app says they have not come back to this run's sign-in. */
    tell(member: Member, runId: string): Outcome<{ told: boolean }> {
      const run = ownRun(member, runId)
      if (!run) return refuse('not-found', W.notFound, { code: 'BROWSER_RUN_NOT_FOUND' })
      if (!waitsForSignIn(member, run) || deps.clock.nowMs() - Date.parse(run.endedAt as string) < BROWSER_LOGIN_WAIT.tellAfterMs) {
        return refuse('conflict', W.notWaiting, { code: 'BROWSER_LOGIN_NOT_WAITING' })
      }
      const row: NotificationRow = {
        id: deps.ids.newId(), userId: member.userId, kind: LOGIN_KIND, recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: `${LOGIN_KIND}:${run.id}`, createdAt: deps.clock.now(), readAt: null,
      }
      if (deps.companyData.forCompany(member.companyId).notifications.insert([row]).length === 0) return ok({ told: false })
      deps.noticesChanged?.(member.companyId, [member.userId])
      deps.outside?.(member.companyId, [row])
      return ok({ told: true })
    },

    /** The notice's text in the member's inbox, built when read: only while the run still waits (else null, not shown). */
    noticeText(member: Member, dedupeKey: string | null): string | null {
      const run = ownRun(member, LOGIN_KEY_RE.exec(dedupeKey ?? '')?.[1])
      return run && waitsForSignIn(member, run) ? (run.conversationId === null ? W.loginNoticeByItself : W.loginNotice)(run.host) : null
    },

    /** The words sent outside for a notice of this kind; null for any other. */
    outsideText(companyId: string, row: NotificationRow): string | null {
      const id = row.kind === LOGIN_KIND ? LOGIN_KEY_RE.exec(row.dedupeKey ?? '')?.[1] : undefined
      const run = id ? repo(companyId).byId(id) : null
      return run && run.userId === row.userId ? (run.conversationId === null ? W.loginOutsideByItself : W.loginOutside)(run.host) : null
    },
  }

  return {
    loginWaits,

    /**
     * POST /browser-runs { host, conversationId?, frameRunId? } + this PC's key header: the gate, then the lock. One lock per
     * company × domain across both kinds of run (step ⑤b): while a frames run holds the domain, only its own member's run
     * that names it (`frameRunId`: the preview of its plan, or its writes) may start; a run naming a frames run that no
     * longer holds the domain is refused.
     */
    start(member: Member, body: unknown, deviceKey: string | undefined): Outcome<BrowserRunStarted> {
      if (!isMap(body) || Object.keys(body).some(k => k !== 'host' && k !== 'conversationId' && k !== 'frameRunId' && k !== 'write') || typeof body.host !== 'string'
        || (body.write !== undefined && body.write !== true)
        || (body.conversationId !== undefined && (typeof body.conversationId !== 'string' || !CONVERSATION_RE.test(body.conversationId)))
        || (body.frameRunId !== undefined && (typeof body.frameRunId !== 'string' || !FRAME_RUN_ID_RE.test(body.frameRunId)))) {
        return refuse('bad-request', W.badRun, { code: 'BROWSER_BAD_RUN' })
      }
      const frameRunId = typeof body.frameRunId === 'string' ? body.frameRunId : null
      const host = normalizeBrowserHost(body.host)
      if (!host || host !== body.host) return refuse('conflict', W.notAllowed, { code: 'BROWSER_NOT_ALLOWED' })
      const pc = deps.devices.check(member, deviceKey, null)
      if (!pc.ok) return pc
      const refused = allowed(member, host)
      if (refused) return refused
      // A write task's run (step ⑤b, `write: true`): the person's own level 変えてよい and the site's level allowing writes,
      // asked before anything is read — a person at 見るだけ never gets a write task's preview.
      if (body.write === true) {
        const site = deps.browserPolicy(member).sites.find(s => s.host === host)
        if (!site || !levelAllows(site.level, 'write')) return refuse('conflict', W.notAllowed, { code: 'BROWSER_NOT_ALLOWED' })
        if (!deps.siteGrants.allows(member, host, 'write')) return refuse('forbidden', W.notGranted, { code: 'BROWSER_TYPE_NOT_GRANTED' })
      }
      const conversationId = typeof body.conversationId === 'string' ? body.conversationId : null
      return deps.transactions.run((): Outcome<BrowserRunStarted> => {
        const now = deps.clock.nowMs()
        const r = repo(member.companyId)
        const holder = r.runningOn(host)
        if (holder) settleTime(member.companyId, holder, now)
        // The frames run's lock (step ⑤b): the same domain is never operated by two runs at once.
        const framed = deps.frameRunOn ? deps.frameRunOn(member.companyId, host) : null
        if (framed === 'busy') return refuse('conflict', W.busy, { code: 'BROWSER_RUN_BUSY' })
        // `freeAt`: the latest the holder can keep the domain (its hard end), so the AI can say roughly when it frees up.
        if (framed && (framed.runId !== frameRunId || framed.userId !== member.userId)) {
          return refuse('conflict', W.busy, { code: 'BROWSER_RUN_BUSY', freeAt: iso(framed.endsAt) })
        }
        if (!framed && frameRunId) return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
        // The budget: from this server's own frames run (its member's, the one named, checked just above), never the app's word.
        const named = framed && frameRunId ? framed : null
        const budget = browserRunBudgetFor({ write: body.write === true, frameRun: named })
        // A frames run's work is one operator run: the `skill` budget once (a modified app cannot start a second one).
        if (budget === 'skill' && named && r.skillRunOf(named.runId)) return refuse('conflict', W.workTaken, { code: 'BROWSER_RUN_WORK_TAKEN' })
        // Never past the frames run it names; too little time left → refused, nothing started.
        const window = browserRunWindow(BROWSER_RUN_BUDGETS[budget], now, named ? named.endsAt : null)
        if (!window) return refuse('conflict', W.tooLate, { code: 'BROWSER_RUN_TOO_LATE' })
        const id = `bo_${deps.ids.newToken().slice(0, 32)}`
        const inserted = r.insert({
          id, userId: member.userId, host, deviceId: pc.value.deviceId, conversationId, state: 'running', reason: null,
          startedAt: iso(now), leaseUntil: iso(Math.min(now + BROWSER_RUN_LIMITS.leaseMs, window.endsAt)), endedAt: null, budget, steps: 0,
          frameRunId: named ? named.runId : null, endsAt: iso(window.endsAt),
        })
        if (!inserted) {
          const still = r.runningOn(host)
          return refuse('conflict', W.busy, { code: 'BROWSER_RUN_BUSY', ...(still ? { freeAt: iso(endOf(still)) } : {}) })
        }
        return ok({ runId: id, leaseMs: BROWSER_RUN_LIMITS.leaseMs, budget, operateMs: window.operateMs, logSteps: BROWSER_RUN_LIMITS.stepsKept })
      })
    },

    /**
     * POST /browser-runs/:runId/continue + this PC's key header: before each of the operator's steps, the gate again. With
     * `{ wait: true }` (and nothing else) the same gate while the app waits for the person on a card: the lease, no step.
     */
    continue(member: Member, runId: string, deviceKey: string | undefined, body?: unknown): Outcome<BrowserRunContinued> {
      const row = ownRun(member, runId)
      if (!row) return refuse('not-found', W.notFound, { code: 'BROWSER_RUN_NOT_FOUND' })
      const now = deps.clock.nowMs()
      if (row.state !== 'running' || settleTime(member.companyId, row, now)) return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
      const pc = deps.devices.check(member, deviceKey, null)
      if (!pc.ok || pc.value.deviceId !== row.deviceId) {
        repo(member.companyId).end(row.id, 'refused', 'device', iso(now))
        return pc.ok ? refuse('conflict', W.elsewhere, { code: 'BROWSER_DEVICE_ELSEWHERE' }) : pc
      }
      const refused = allowed(member, row.host)
      if (refused) {
        repo(member.companyId).end(row.id, 'refused', REFUSAL_REASON[refused.body.code as string] ?? 'refused', iso(now))
        return refused
      }
      const budget = BROWSER_RUN_BUDGETS[row.budget]
      const until = Math.min(now + BROWSER_RUN_LIMITS.leaseMs, endOf(row))
      // Waiting for the person: the lease only (the run's hard end still bounds it), no step taken.
      if (isMap(body) && Object.keys(body).length === 1 && body.wait === true) {
        if (!repo(member.companyId).keepLease(row.id, iso(until))) return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
        return ok({ leaseMs: until - now })
      }
      // One of the budget's steps (compare-and-set): past them the run ends here.
      if (!repo(member.companyId).renew(row.id, iso(until), budget.steps)) {
        repo(member.companyId).end(row.id, 'timed_out', 'rounds', iso(now))
        return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
      }
      return ok({ leaseMs: until - now })
    },

    /**
     * POST /browser-runs/:runId/finish { outcome, reason?, steps, stepsLeftOut?, writes? }: the log kept (once), the lock
     * released. A run that already ended (timed out, refused) still gets its log once: what was done is always known afterwards (I8).
     */
    finish(member: Member, runId: string, body: unknown): Outcome<{ state: BrowserRunState }> {
      const row = ownRun(member, runId)
      if (!row) return refuse('not-found', W.notFound, { code: 'BROWSER_RUN_NOT_FOUND' })
      if (!isMap(body) || Object.keys(body).some(k => k !== 'outcome' && k !== 'reason' && k !== 'steps' && k !== 'stepsLeftOut' && k !== 'writes')
        || !(BROWSER_RUN_OUTCOMES as readonly unknown[]).includes(body.outcome) || browserRunLogProblem(body.steps)
        || (body.writes !== undefined && browserRunWritesProblem(body.writes, (body.steps as unknown[]).length))
        || (body.stepsLeftOut !== undefined && !isBrowserRunStepsLeftOut(body.stepsLeftOut))
        || (body.reason !== undefined && typeof body.reason !== 'string')) {
        return refuse('bad-request', W.badRun, { code: 'BROWSER_BAD_RUN' })
      }
      // Copied field by field (only the five kept words: nothing else of the body is stored).
      const writes: BrowserRunWriteStep[] = ((body.writes ?? []) as BrowserRunWriteStep[]).map(w => ({ after: w.after, frame: w.frame, method: w.method, page: w.page, outcome: w.outcome }))
      const outcome = body.outcome as BrowserRunOutcome
      const reason = isBrowserRunEndReason(body.reason) ? body.reason : null
      const steps = body.steps as BrowserRunLogStep[]
      return deps.transactions.run((): Outcome<{ state: BrowserRunState }> => {
        const r = repo(member.companyId)
        const now = deps.clock.nowMs()
        const current = r.byId(row.id)
        if (!current) return refuse('not-found', W.notFound, { code: 'BROWSER_RUN_NOT_FOUND' })
        // The log is written once, even an empty one (a flag on the run, not a count of its rows).
        if (!r.markLogWritten(current.id, (body.stepsLeftOut as number | undefined) ?? 0)) return refuse('conflict', W.ended, { code: 'BROWSER_RUN_ENDED' })
        if (current.state === 'running' && !settleTime(member.companyId, current, now)) r.end(current.id, outcome, reason, iso(now))
        r.appendLog(steps.map((s, i) => ({ runId: current.id, idx: i + 1, page: s.page, action: s.action, label: s.label })))
        if (writes.length > 0) r.appendWrites(current.id, writes)
        return ok({ state: r.byId(current.id)?.state ?? current.state })
      })
    },

    /**
     * GET /browser-runs ?user=&host=&from=&to=: the member's own runs; an owner / admin: everyone's. The query only narrows
     * that (a member's `user` is not read: theirs is always their own). Newest first with their logs, `more` when older ones
     * were left out; and apart from them every run with a send in doubt, whatever its age or the asked period.
     */
    list(member: Member, query: BrowserRunListQuery = {}): Outcome<BrowserRunsList> {
      const asked = listFilter(query)
      if (!asked) return refuse('bad-request', W.badFilter, { code: 'BROWSER_BAD_RUN' })
      const own = hasFullAccess(member.role) ? undefined : member.userId
      const filter: BrowserRunFilter = { ...asked, ...(own !== undefined ? { userId: own } : {}) }
      const r = repo(member.companyId)
      const now = deps.clock.nowMs()
      const settled = (rows: BrowserRunRow[]) => rows.map(row => (settleTime(member.companyId, row, now) ? r.byId(row.id) ?? row : row))
      const found = settled(r.list(BROWSER_RUN_LIMITS.list + 1, filter))
      const rows = found.slice(0, BROWSER_RUN_LIMITS.list)

      // Every operator run of the frames runs concerned: a send belongs to the last one started when it was permitted (the
      // preview and the work name the same frames run).
      const frameRunIds = [...new Set([...rows.map(row => row.frameRunId).filter(id => id !== null), ...deps.sends.runsInDoubt(member.companyId)])]
      const framed = deps.sends.sendsOf(member.companyId, frameRunIds)
      const siblings = grouped(r.ofFrameRuns(frameRunIds), row => row.frameRunId)
      const sendsOf = (row: BrowserRunRow): BrowserRunSend[] => {
        const runs = siblings.get(row.frameRunId) ?? []
        return (framed.get(row.frameRunId ?? '')?.sends ?? [])
          .filter(s => (runs.filter(x => x.startedAt <= s.at).at(-1) ?? runs[0])?.id === row.id)
          .map(s => ({ outcome: s.outcome, answer: s.answer, inDoubt: s.inDoubt }))
      }
      const inDoubt = settled([...siblings.values()].flat()
        .filter(row => (filter.userId === undefined || row.userId === filter.userId) && (filter.host === undefined || row.host === filter.host))
        .filter(row => sendsOf(row).some(s => s.inDoubt))
        .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)))
      const unanswered = inDoubt.slice(0, BROWSER_RUN_LIMITS.list)

      const ids = [...new Set([...rows, ...unanswered].map(row => row.id))]
      const log = grouped(r.logOf(ids), l => l.runId)
      const writes = grouped(r.writesOf(ids), w => w.runId)
      const named = r.named(own)
      const people = deps.accounts.byIds(named.userIds)
      const shown = (row: BrowserRunRow): BrowserRunView => {
        const frameRun = framed.get(row.frameRunId ?? '')
        const skill = frameRun?.skill ? deps.readsSkill(member, frameRun.skill) : null
        return {
          ...view(row, (log.get(row.id) ?? []).map(l => ({ page: l.page, action: l.action, label: l.label }))),
          writes: (writes.get(row.id) ?? []).map(w => ({ after: w.after, frame: w.frame, method: w.method, page: w.page, outcome: w.outcome })),
          name: people.get(row.userId)?.name ?? null,
          skill: skill?.ok ? skill.value : null,
          preview: frameRun !== undefined && (frameRun.approvedAt === null || row.startedAt < frameRun.approvedAt),
          sends: sendsOf(row),
        }
      }
      return ok({
        runs: rows.map(shown), more: found.length > rows.length || inDoubt.length > unanswered.length, unanswered: unanswered.map(shown),
        people: named.userIds.map(userId => ({ userId, name: people.get(userId)?.name ?? null })), hosts: named.hosts,
      })
    },

    /**
     * Whether an operator run holds this domain now (a run past its lease or its hard end is ended first): the frames run's
     * start asks it. `until`: the latest it can hold the domain (its hard end), for the busy answer's `freeAt`.
     */
    runningOn(companyId: string, host: string): { until: number } | null {
      const row = repo(companyId).runningOn(host)
      return row && !settleTime(companyId, row, deps.clock.nowMs()) ? { until: endOf(row) } : null
    },

    /**
     * Whether the frames run's one work run (its `skill` run, at most one: "Room for a Skill run") was started and is over —
     * finished, refused, timed out, or past its lease or hard end (ended here first: a run past its lease counts as ended
     * everywhere). The frames service then lets the domain go at once (`holderOn`, `settle`) instead of at its hour.
     */
    workRunOver(companyId: string, frameRunId: string): boolean {
      const row = repo(companyId).skillRunFor(frameRunId)
      if (!row) return false
      return row.state !== 'running' || settleTime(companyId, row, deps.clock.nowMs())
    },

    leftBehind: {
      /** GET /browser-runs-left-behind: this server's time now, for the app to name later (ends nothing). */
      asOf(): Outcome<{ asOf: string }> {
        return ok({ asOf: iso(deps.clock.nowMs()) })
      },

      /**
       * POST /browser-runs-left-behind { before } + this PC's key header: the member's runs from this PC's registration that
       * started before `before` end. Another member's, or another PC's, are never looked at. Each end is its own transaction:
       * one stopped halfway is finished by the next call.
       */
      end(member: Member, body: unknown, deviceKey: string | undefined): Outcome<{ ended: number }> {
        const now = deps.clock.nowMs()
        const before = isMap(body) && Object.keys(body).length === 1 && typeof body.before === 'string' ? Date.parse(body.before) : Number.NaN
        if (!(before <= now)) return refuse('bad-request', W.badRun, { code: 'BROWSER_BAD_RUN' })
        const pc = deps.devices.check(member, deviceKey, null)
        if (!pc.ok) return pc
        const left = (run: { deviceId: string | null }, startedAt: string) => run.deviceId === pc.value.deviceId && Date.parse(startedAt) < before
        let ended = 0
        for (const run of deps.companyData.forCompany(member.companyId).browserFrames.unsettledRunsOf(member.userId)) {
          if (!deps.endFrameRun || run.state === 'ended' || !left(run, run.createdAt)) continue
          deps.endFrameRun(member, run.id)
          ended++
        }
        const r = repo(member.companyId)
        for (const id of r.runningOf(member.userId)) {
          const run = r.byId(id)
          if (!run || !left(run, run.startedAt) || settleTime(member.companyId, run, now)) continue
          if (r.end(run.id, 'stopped', 'context-changed', iso(now))) ended++
        }
        return ok({ ended })
      },
    },

    /** In removeMember's transaction: their running runs end (`left`), the lock goes. */
    memberLeft(companyId: string, userId: string): void {
      const at = iso(deps.clock.nowMs())
      for (const id of repo(companyId).runningOf(userId)) repo(companyId).end(id, 'left', null, at)
    },
  }
}

export type BrowserRunService = ReturnType<typeof createBrowserRunService>
