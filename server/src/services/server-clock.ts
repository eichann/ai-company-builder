/**
 * The server clock (stage 2 S14, owner decision 2026-11-01;
 * `.claude/rules/notifications.md` "The server clock"). **The AI never runs on
 * the server.** The clock only notices that a time has come and:
 *
 * 1. moves a waiting task whose 「返事・届く見込み」 (`wait_until`) has passed to
 *    the right turn so 追いかけ can happen (core-types.ts `WAIT_OVER`): the
 *    AI's turn when the assignee's own 自動で進める is on (their PC runs it:
 *    shared/core/work-switches.ts) and the type has an AI step there, else
 *    the assignee's — through the service writer (its value
 *    and reader checks, compare-and-set, one ledger entry with the clock as
 *    actor, `CLOCK_ACTOR`), which tells the assignee (a notice, S5);
 * 2. writes the overdue (A-2) and stuck-AI-turn (C-18) notices
 *    (`notifications.sweep`);
 * 3. erases expired content (the content store's retention, `expireContent`);
 * 4. reads each connected member's new mail into the inbox (`pollInbox`,
 *    inbox.md "Receiving": header facts and pointers, never the text);
 * D. sweeps Google Drive's waiting overwrites and kept reads (`driveSweep`, google-drive.md "Continuing a document people
 *    edited": a waiting content is gone once it expired) and puts a stopped process left `sending` (→ `unknown`, looked up
 *    by their id; google-drive.md "A put left half-done"), records on or off;
 * I. a mail / Slack reply a stopped process left `sending` → `unknown`, for the person to answer (`interruptedSends`,
 *    outbound-mail.md "A send left half-done"; never re-sent);
 * 0. looks for suspicious activity (「気になる動き」, `securitySweep`, security-alerts.md), records on or off;
 * H. closes holding tickets past their 30 days (`expireHoldingTickets`, private-folders.md "Access removed") and keeps the
 *    holding place's retention (`sweepHolding`: items left unfinished, waiting past 30 days, their contents), records on or off;
 * R. deletes 「ブラウザ操作」 recordings past their 30 days (`expireBrowserRecordings`, agent-browser.md "Recording") and Skill drafts past
 *    theirs (`expireBrowserSkillDrafts`, "A Skill's draft from a recording"), records on or off;
 * 5. finds each member's meetings of the last days on their calendar (`pollMeetings`,
 *    minutes.md "Meetings for their attendees": ids and versions, never the minutes' text).
 * J. makes scheduled jobs' occurrences (`makeOccurrences`, jobs.md "The clock"), first, for every
 *    company, records on or off — then starts the jobs' runner (`startJobRunner`) without waiting for
 *    it, so neither waits for any company's slower work below.
 *
 * Everything is derived from stored data (no state kept between runs is
 * needed for correctness): running twice changes nothing more — a moved task
 * is no longer waiting, a notice's dedupe key is already there. One run at a
 * time per server; each company in its own batch with limits, so one
 * company's backlog cannot hold up another, with a yield to the event loop
 * between companies (requests keep being served). Each company only through
 * its own handle.
 */
import { CLOCK_ACTOR, WAIT_OVER, WAIT_OVER_ACTION } from '../../shared/core/core-types'
import { aiTurnStates } from '../../shared/core/record-types'
import type { LedgerValue } from '../../shared/core/record-ledger'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { ServiceRecordWriter } from './record-engine'
import { companyNow } from './notifications'
import { currentTypes } from './record-index'
import { logErrorName, logId, logInfo, type LogLine } from '../lib/error-log'

/** Per company and run: tasks moved at most, records looked at per notice kind at most. */
export const CLOCK_LIMITS = Object.freeze({ moves: 50, notices: 500 })
/** How often the clock runs (overdue notices wait for 09:00; a few minutes late is fine). */
export const CLOCK_INTERVAL_MS = 5 * 60_000

export interface ServerClockDeps {
  companyIds: () => string[]
  companyData: CompanyDataSource
  clock: Clock
  writer: Pick<ServiceRecordWriter, 'transition'>
  notifications: { sweep(companyId: string, limit: number): number }
  /**
   * Whether 自動で進める is on for the record's assignee (their own switch within the company's
   * 使ってよいか; services/work-switches.ts `isOn`). No assignee: the company's 初めの値.
   */
  autoRunFor: (companyId: string, assignee: string | null) => boolean
  /** What a meeting should have begun and did not: begun again, else its person told (plugin-steps.ts `startLate`). The notices written. */
  startLate?: (companyId: string, limit: number) => Promise<number>
  timeZoneOf: (companyId: string) => string
  /**
   * The content store's retention (records.md "The content store"): erase
   * what expired in this company (reason `retention`), the number erased.
   */
  expireContent?: (companyId: string) => number | Promise<number>
  /** The inbox's poll of this company's mail (inbox.md): the number of messages read; `between` yields between members. */
  pollInbox?: (companyId: string, between: () => Promise<void>) => Promise<number>
  /** The minutes' discovery for every member of this company (minutes.md): the meetings recorded; `between` yields between members. */
  pollMeetings?: (companyId: string, between: () => Promise<void>) => Promise<number>
  /** 「気になる動き」 (security-alerts.md): the alerts written for this company. Runs whether records are on or not. */
  securitySweep?: (companyId: string) => Promise<number>
  /** Google Drive's retention (google-drive.md): expired overwrite contents and old reads removed. Runs whether records are on or not. */
  driveSweep?: (companyId: string) => void
  /**
   * The company spreadsheets' copies (services/sheet-copies.ts `sweep`): rows of records that went away or no longer go
   * to every member are emptied. Started, not awaited (its outside calls never hold the clock up); runs whether records
   * are on or not.
   */
  sheetSweep?: (companyId: string) => void
  /** Sends a stopped process left `sending` → `unknown` (outbound-mail.md "A send left half-done"): the number settled. */
  interruptedSends?: (companyId: string) => number
  /**
   * Scheduled jobs (jobs.md "The clock"): make this company's due occurrences — fast, no content, nothing
   * outside. Run for every company first, records on or off. The number made or expired.
   */
  makeOccurrences?: (companyId: string) => number
  /**
   * Cloud jobs (クラウド実行 Level 1): after the company's occurrences, reserve the ones its members' own cloud runners take
   * now and ask the starts without waiting for them — fast, nothing awaited. The number reserved.
   */
  dispatchCloud?: (companyId: string) => number
  /** Holding tickets past their expiry (private-folders.md "Access removed: holding tickets"): the number expired. Every company. */
  expireHoldingTickets?: (companyId: string) => number
  /** 「ブラウザ操作」 recordings past their 30 days (agent-browser.md "Recording"): the number deleted. Every company. */
  expireBrowserRecordings?: (companyId: string) => number
  /** Skill drafts past their 30 days (agent-browser.md "A Skill's draft from a recording"). */
  expireBrowserSkillDrafts?: (companyId: string) => number
  /** Declined / replaced 「会社で使えるようにする」 requests 30 days after: their copied texts emptied (services/browser-skill-requests.ts). */
  clearBrowserSkillRequests?: (companyId: string) => number
  /** Received webhook events past their retention (webhooks.md): the number removed. Every company. */
  expireWebhookEvents?: (companyId: string) => number
  /** The declared polls that are due (outside-works.md "Reading the events list"), before the routing: the polls run. Every company. */
  pollOutsideEvents?: (companyId: string) => Promise<number>
  /** Received events that start works (outside-works.md "From an event to a work"): the works made. Every company. */
  routeOutsideEvents?: (companyId: string) => Promise<number>
  /** What starts a business plugin's step for one record (services/plugins/step-arrivals.ts): also when the outside's part of the pass failed. */
  sweepStepArrivals?: (companyId: string) => number
  /** The holding place's retention (private-folders.md "Holding: the member's upload"): items expired or removed. Every company. */
  sweepHolding?: (companyId: string) => Promise<number>
  /** 「OK を省く」 (services/ok-waivers.ts `sweep`): lapsed waivers end, their givers and the day's digests are told. Every company. */
  okWaiverSweep?: (companyId: string) => number
  /** 任せた催促 (services/mail/entrusted-reminders.ts `sweep`): sends nothing; rounds whose time went by are told, old texts cleared. Every company. */
  reminderSweep?: (companyId: string) => void
  /** 見守り (services/site-watches.ts `sweep`): sends nothing outside; days that came are told. Every company. */
  watchSweep?: (companyId: string) => void
  /** 「人に聞いて続ける」 (services/run-questions.ts `remind`): questions not answered are told again. The notices written. */
  remindQuestions?: (companyId: string) => number
  /** Start the jobs' runner (services/job-occurrences.ts `createJobRunner`): never awaited by the clock. */
  startJobRunner?: () => void
  /** Let the event loop serve requests between companies. */
  yieldNow: () => Promise<void>
  log?: LogLine
  limits?: { moves: number; notices: number }
}

export interface ClockRun {
  /** False when a run was still going (nothing done). */
  ran: boolean
  moved: number
  notices: number
  expired: number
  mailRead: number
  /** Meeting records made from members' calendars. */
  meetingsFound: number
  /** 「気になる動き」 written. */
  alerts: number
  /** Scheduled jobs' occurrences made or expired. */
  occurrences: number
  /** Cloud jobs' occurrences handed to their members' own runners (deliveries reserved). */
  cloudReserved: number
  /** Sends left `sending` by a stopped process, made `unknown`. */
  interrupted: number
  /** Holding tickets past their expiry, closed. */
  ticketsExpired: number
  /** Holding items expired (30 days) or removed (left unfinished). */
  holdingSwept: number
  /** 「ブラウザ操作」 recordings deleted after their 30 days. */
  recordingsDeleted: number
  draftsDeleted: number
  failedCompanies: number
}

export function createServerClock(deps: ServerClockDeps) {
  const limits = deps.limits ?? CLOCK_LIMITS
  const log = deps.log ?? logInfo
  let running = false
  let jobsRunning = false

  /** Waiting records of one company whose expected time has passed, moved to the right turn. */
  function moveWaitOver(companyId: string): number {
    const records = deps.companyData.forCompany(companyId).records
    const types = currentTypes(records)
    const now = companyNow(deps.clock.nowMs(), deps.timeZoneOf(companyId))
    const today = now.slice(0, 10)
    let moved = 0
    for (const [type, rule] of Object.entries(WAIT_OVER)) {
      const def = types.get(type)?.definition
      if (!def || def.fields[rule.field]?.kind !== 'date' || !def.states.includes(rule.from)) continue
      const left = limits.moves - moved
      if (left <= 0) break
      // A day is over (`< today`), or a time today has come (`today T…` up to now) — oldest first.
      const sort = { field: rule.field, order: 'asc' as const }
      const passed = [
        ...records.candidates({ types: [type], states: [rule.from], ranges: [{ name: rule.field, lt: today }], sort }, left),
        ...records.candidates({ types: [type], states: [rule.from], ranges: [{ name: rule.field, gte: `${today}T`, lt: now }], sort }, left),
      ].slice(0, left)
      if (passed.length === 0) continue
      const hasAiStep = aiTurnStates(def).has(rule.aiTurn)
      for (const s of records.states(passed.map(r => r.id))) {
        if (s.state !== rule.from) continue
        let fields: Record<string, LedgerValue> = {}
        try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { continue }
        const assignee = typeof fields.assignee === 'string' && fields.assignee !== '' ? fields.assignee : null
        // The AI's turn runs on the assignee's PC: their own 自動で進める decides.
        const to = hasAiStep && deps.autoRunFor(companyId, assignee) ? rule.aiTurn : rule.personTurn
        if (!def.states.includes(to)) continue
        const r = deps.writer.transition(companyId, {
          recordId: s.recordId, action: WAIT_OVER_ACTION, expectedVersion: s.version, to,
          // The assignee's turn (also while the AI prepares: 「AI の番」 shows whose).
          ...(assignee ? { fields: { next_actor: assignee } } : {}),
          // 経緯 says why it came back, with the 見込み it passed (「返事の見込み（11/6）を過ぎました」).
          actor: { ...CLOCK_ACTOR }, note: waitOverNote(fields[rule.field]),
        })
        // `stale`: someone moved it in between — their change stands; the next run looks again.
        if (r.ok) moved++
      }
    }
    return moved
  }

  async function runCompany(companyId: string, run: ClockRun) {
    if (deps.expireHoldingTickets) run.ticketsExpired += deps.expireHoldingTickets(companyId)
    if (deps.sweepHolding) run.holdingSwept += await deps.sweepHolding(companyId)
    if (deps.expireBrowserRecordings) run.recordingsDeleted += deps.expireBrowserRecordings(companyId)
    if (deps.expireBrowserSkillDrafts) run.draftsDeleted += deps.expireBrowserSkillDrafts(companyId)
    if (deps.clearBrowserSkillRequests) run.draftsDeleted += deps.clearBrowserSkillRequests(companyId)
    if (deps.expireWebhookEvents) deps.expireWebhookEvents(companyId)
    try {
      if (deps.pollOutsideEvents) await deps.pollOutsideEvents(companyId)
      if (deps.routeOutsideEvents) await deps.routeOutsideEvents(companyId)
    } finally {
      deps.sweepStepArrivals?.(companyId)
    }
    if (deps.securitySweep) run.alerts += await deps.securitySweep(companyId)
    deps.driveSweep?.(companyId)
    deps.sheetSweep?.(companyId)
    deps.okWaiverSweep?.(companyId)
    deps.reminderSweep?.(companyId)
    deps.watchSweep?.(companyId)
    const handle = deps.companyData.forCompany(companyId)
    if (!handle.records.settings().enabled) return
    if (deps.interruptedSends) run.interrupted += deps.interruptedSends(companyId)
    run.moved += moveWaitOver(companyId)
    run.notices += deps.notifications.sweep(companyId, limits.notices)
    if (deps.remindQuestions) run.notices += deps.remindQuestions(companyId)
    if (deps.startLate) run.notices += await deps.startLate(companyId, limits.notices)
    if (deps.expireContent) run.expired += await deps.expireContent(companyId)
    if (deps.pollInbox) run.mailRead += await deps.pollInbox(companyId, deps.yieldNow)
  }

  /**
   * Scheduled jobs (jobs.md "The clock"): every company's occurrences, then the runner started (never
   * awaited). Its own overlap guard, apart from the rest of the pass, so a hung company elsewhere in an
   * earlier pass never stops it.
   */
  async function jobsPass(run: ClockRun) {
    if (jobsRunning || (!deps.makeOccurrences && !deps.startJobRunner)) return
    jobsRunning = true
    try {
      if (deps.makeOccurrences) {
        for (const companyId of deps.companyIds()) {
          try {
            run.occurrences += deps.makeOccurrences(companyId)
            if (deps.dispatchCloud) run.cloudReserved += deps.dispatchCloud(companyId)
          } catch (error) {
            run.failedCompanies++
            log('server-clock', 'company jobs failed', { company: logId(companyId), error: logErrorName(error) })
          }
          await deps.yieldNow()
        }
      }
      // The runner goes on by itself (its own overlap guard); the clock does not wait for it.
      try { deps.startJobRunner?.() } catch { /* the next run starts it again */ }
    } finally {
      jobsRunning = false
    }
  }

  return {
    /**
     * One pass over every company. A call while a pass is running does nothing more than the scheduled
     * jobs' part (`ran: false`).
     */
    async runOnce(): Promise<ClockRun> {
      const run: ClockRun = { ran: false, moved: 0, notices: 0, expired: 0, mailRead: 0, meetingsFound: 0, alerts: 0, occurrences: 0, cloudReserved: 0, interrupted: 0, ticketsExpired: 0, holdingSwept: 0, recordingsDeleted: 0, draftsDeleted: 0, failedCompanies: 0 }
      // Scheduled jobs first, with their own guard: a pass whose slow work (mail, calendar) still hangs
      // never keeps a later run from making occurrences or starting the runner.
      await jobsPass(run)
      if (running) return run
      running = true
      run.ran = true
      try {
        for (const companyId of deps.companyIds()) {
          try {
            await runCompany(companyId, run)
          } catch (error) {
            // One company's failure never stops the others (no content in the log).
            run.failedCompanies++
            log('server-clock', 'company failed', { company: logId(companyId), error: logErrorName(error) })
          }
          await deps.yieldNow()
        }
        // Meetings last, after every company's moves and notices: a slow calendar never holds those up.
        if (deps.pollMeetings) {
          for (const companyId of deps.companyIds()) {
            try {
              if (deps.companyData.forCompany(companyId).records.settings().enabled) run.meetingsFound += await deps.pollMeetings(companyId, deps.yieldNow)
            } catch (error) {
              run.failedCompanies++
              log('server-clock', 'company meetings failed', { company: logId(companyId), error: logErrorName(error) })
            }
            await deps.yieldNow()
          }
        }
      } finally {
        running = false
      }
      if (run.moved + run.notices + run.expired + run.mailRead + run.meetingsFound + run.alerts + run.occurrences + run.interrupted + run.ticketsExpired + run.holdingSwept + run.recordingsDeleted + run.draftsDeleted + run.failedCompanies > 0) {
        log('server-clock', 'ran', {
          moved: run.moved, notices: run.notices, expired: run.expired, mailRead: run.mailRead, meetings: run.meetingsFound, alerts: run.alerts,
          occurrences: run.occurrences, interruptedSends: run.interrupted || null, holdingTicketsExpired: run.ticketsExpired || null,
          holdingItemsSwept: run.holdingSwept || null, browserRecordingsDeleted: run.recordingsDeleted || null,
          skillDraftsDeleted: run.draftsDeleted || null, failedCompanies: run.failedCompanies || null,
        })
      }
      return run
    },
  }
}

export type ServerClock = ReturnType<typeof createServerClock>

/** The clock's 経緯 note: 「返事の見込み（11/6）を過ぎました」, 「…（11/6 15:00）…」 with a time. */
export function waitOverNote(waitUntil: LedgerValue | undefined): string {
  const m = typeof waitUntil === 'string' ? /^\d{4}-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?/.exec(waitUntil) : null
  return m ? `返事の見込み（${Number(m[1])}/${Number(m[2])}${m[3] ? ` ${m[3]}` : ''}）を過ぎました` : '返事の見込みを過ぎました'
}
