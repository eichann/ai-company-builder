// 気づき, the watch, in the app's main process (orchestrator design 2026-11-28 §3-4, stage 1 PR 1-1;
// .claude/rules/notifications.md "気づき in the app"): main reads `GET /me/insights` for the company on screen with
// the member's session — which never leaves main — and keeps the answer for the renderer (`insights:state`).
//
// Not on every look of the title bar's watcher: only at these moments, so the requests stay few (plan
// 「問い合わせを減らす計画」):
//   1. the company comes on screen (the app starts, another company, signed in again) and the main window gets
//      the focus back, when the last read is older than `focusFreshMs`;
//   2. the review window (見直し): every `reviewEveryMs` (30 minutes and a minute, the first one spread over
//      `firstReviewSpreadMs` per PC), only inside working hours of a business day, company time;
//   3. the title bar's watcher found 「あなたの番」 or the notices changed (`noticesChanged`, not its first look),
//      at most once per `signalGapMs` (a later one is read at the end of the gap);
//   and the panel asking (`refreshNow`, PR 1-2), when the answer is older than `panelFreshMs`.
// `POST /me/insights-review` only when a read's answer says one is due and something waits for it
// (`review.due && pending > 0`); its answer is the state (the server answers it as GET does).
//
// The member's switch 「気づき」 off (the server answers `available: false`), an older server (404) or no
// membership (403): nothing more is read until the company comes on screen again or the switch is turned on in this
// app (`memberSwitch`). Off line or a failing server: the last answer is kept, `unreached` (「確かめられていないもの」).
// A company switch, a sign-out (`stop`) or new cookies drop what was read and what is on its way (an era and the
// session's scope are compared before anything is kept). An answer that does not have the contract's shape is
// dropped; an item that does not, alone.

import { companyNow, companyTimeMs, DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import {
  INSIGHT_KIND_TABLE, INSIGHT_KINDS, INSIGHT_LIMITS, inWorkingHours, isInsightActedAction, isInsightDismissReason, isInsightKind, isInsightSnooze, parseInsightKey, type InsightTuningInput,
} from '../../../../shared/core/insights'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { InsightCoverage, InsightItem, InsightKind } from '../../../../shared/types/insights'
import { INSIGHTS_OFFLINE_TEXT, NO_INSIGHTS, type InsightMarkResult, type InsightsState } from '../../../shared/insights'
import { safeLog, type SafeLog, logAnswerCode } from '../../app-log'

export interface InsightsWatchDeps {
  baseUrl: () => string
  cookies: () => string[]
  /** This company's state changed: the renderer re-reads it (main.ts sends insights:changed). */
  onChanged: (companyId: string) => void
  /**
   * A review (`POST …/insights-review`) answered for the company on screen and its answer was kept: what it put at
   * the head and whether the server allows a Mac notification for them (main.ts → `desktop.ts`). Not for a GET, a
   * failed review or one whose answer came for an older era, company or session.
   */
  onReviewed?: (companyId: string, reviewed: { state: InsightsState; fresh: string[]; desktop: boolean }) => void
  /**
   * The member's tuning of this company, as it is sent (`tuning.ts` `input`: only what differs from the defaults; null =
   * nothing to send). Read at each request, so a change applies to the next read.
   */
  tuningOf?: (companyId: string) => InsightTuningInput | null
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  /** This PC's clock: only for how long ago main read (never for what is shown) and the working-hours gate. */
  now?: () => number
  /** [0, 1): where in the first spread this PC's review window falls. */
  random?: () => number
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

export const INSIGHTS_TIMING = Object.freeze({
  /** The review window: the server's 30 minutes and a minute, so a review is due when this PC asks. */
  reviewEveryMs: INSIGHT_LIMITS.reviewEveryMs + 60_000,
  /** The first review window falls somewhere in these minutes after the company comes on screen (per PC). */
  firstReviewSpreadMs: 5 * 60_000,
  /** The main window's focus reads only when the last read is older. */
  focusFreshMs: 5 * 60_000,
  /** The panel's ask reads only when the last read is older (design §4 「60 秒より古ければ読み直す」). */
  panelFreshMs: 60_000,
  /** Reads started by the title bar's watcher's changes, at most this often. */
  signalGapMs: 60_000,
})

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
const MEMBER = /^[A-Za-z0-9_-]{1,100}$/
const RECORD_TYPE = /^[a-z][a-z0-9_]{0,39}$/
const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/
const DAY_OR_LOCAL = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/
const COVERAGE: readonly InsightCoverage[] = ['record_cap', 'partial']
/** Items kept of one answer (the server looks at 500 records a read: one insight a record). */
const ITEMS_MAX = INSIGHT_LIMITS.recordsPerRead
const WORDS_MAX = 300

type Answer = { status: number; body: { data?: unknown; error?: unknown; code?: unknown } | null }
type Parsed = { state: InsightsState; due: boolean; fresh: string[]; desktop: boolean }
/** Signed out on the server (401): this read ends with nothing kept. */
const ENDED = Symbol('ended')

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function evidenceOf(v: unknown): InsightItem['evidence'] | null {
  if (!isObject(v)) return null
  const out: InsightItem['evidence'] = {}
  for (const k of ['waitedSince', 'waitUntil', 'noticedAt'] as const) {
    const x = v[k]
    if (x === null) out[k] = null
    else if (typeof x === 'string' && DAY_OR_LOCAL.test(x)) out[k] = x
  }
  for (const k of ['overAt', 'draftAt', 'askedAt', 'due', 'lastMovedAt', 'waitingSince'] as const) {
    const x = v[k]
    if (typeof x === 'string' && DAY_OR_LOCAL.test(x)) out[k] = x
  }
  if (typeof v.draftId === 'string' && RECORD_ID_RE.test(v.draftId)) out.draftId = v.draftId
  if (typeof v.assignee === 'string' && MEMBER.test(v.assignee)) out.assignee = v.assignee
  if (count(v.businessDays)) out.businessDays = v.businessDays
  if (count(v.days)) out.days = v.days
  return out
}

/** One item as the contract has it, or null (a key that does not parse, or parts that disagree with it). */
function itemOf(v: unknown): InsightItem | null {
  if (!isObject(v)) return null
  const key = parseInsightKey(v.key)
  if (!key || v.kind !== key.kind || v.recordId !== key.recordId) return null
  if (typeof v.recordType !== 'string' || !RECORD_TYPE.test(v.recordType)) return null
  if (typeof v.since !== 'string' || !DAY_OR_LOCAL.test(v.since) || typeof v.head !== 'boolean') return null
  const words = v.words
  if (!isObject(words) || typeof words.line !== 'string' || typeof words.evidence !== 'string' || !words.line) return null
  const evidence = evidenceOf(v.evidence)
  if (!evidence) return null
  return {
    key: v.key as string, kind: key.kind, recordId: key.recordId, recordType: v.recordType, since: v.since, head: v.head,
    evidence, words: { line: words.line.slice(0, WORDS_MAX), evidence: words.evidence.slice(0, WORDS_MAX) },
  }
}

/** The answer of `GET /me/insights` / `POST …/insights-review`, or null when it is not the contract's shape. */
export function insightsAnswerOf(data: unknown): Parsed | null {
  if (!isObject(data) || typeof data.available !== 'boolean') return null
  if (!data.available) return { state: NO_INSIGHTS, due: false, fresh: [], desktop: false }
  const review = data.review
  if (typeof data.checkedAt !== 'string' || !LOCAL.test(data.checkedAt) || !Array.isArray(data.items) || !Array.isArray(data.coverage)
    || !count(data.pending) || !isObject(review) || typeof review.due !== 'boolean') return null
  const items: InsightItem[] = []
  const seen = new Set<string>()
  for (const raw of data.items.slice(0, ITEMS_MAX)) {
    const item = itemOf(raw)
    if (item && !seen.has(item.key)) { seen.add(item.key); items.push(item) }
  }
  const coverage = COVERAGE.filter(c => (data.coverage as unknown[]).includes(c))
  const mutedKinds = Array.isArray(data.mutedKinds) ? [...new Set(data.mutedKinds.filter(isInsightKind))] as InsightKind[] : []
  // An older server says nothing: it looked for the kinds on by default.
  const watching = Array.isArray(data.watching)
    ? [...new Set(data.watching.filter(isInsightKind))] as InsightKind[]
    : INSIGHT_KINDS.filter(k => INSIGHT_KIND_TABLE[k].on)
  return {
    state: { available: true, checkedAt: data.checkedAt, coverage, items, pending: data.pending, mutedKinds, watching, unreached: false },
    due: review.due,
    // Only keys among the kept items (a key the answer does not show is no notification).
    fresh: Array.isArray(review.fresh) ? [...new Set(review.fresh.filter((k): k is string => typeof k === 'string' && seen.has(k)))] : [],
    desktop: review.desktop === true,
  }
}

/** A press as the server takes it: its path segment and body, or null when it is not one. */
function markRequest(input: unknown): { segment: 'snooze' | 'dismiss' | 'checked' | 'acted'; body: Record<string, string> } | null {
  if (!isObject(input)) return null
  if (input.mark === 'snooze' && isInsightSnooze(input.until)) return { segment: 'snooze', body: { until: input.until } }
  if (input.mark === 'dismiss' && (input.reason === undefined || isInsightDismissReason(input.reason))) {
    return { segment: 'dismiss', body: input.reason === undefined ? {} : { reason: input.reason } }
  }
  if (input.mark === 'checked') return { segment: 'checked', body: {} }
  if (input.mark === 'acted' && isInsightActedAction(input.action)) return { segment: 'acted', body: { action: input.action } }
  return null
}

export function createInsightsWatch(deps: InsightsWatchDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  const now = deps.now ?? Date.now
  const random = deps.random ?? Math.random
  const later = deps.setTimeout ?? ((fn: () => void, ms: number) => { const t = setTimeout(fn, ms); t.unref?.(); return t })
  const cancel = deps.clearTimeout ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>))

  /** The company on screen (only it is read). */
  let current: string | null = null
  /** Bumped by every change of company, sign-out and switch change: a read of an older era keeps nothing. */
  let era = 0
  /** What was read, for the company and session (server × cookies) it was read with. */
  let held: { companyId: string; scope: string; state: InsightsState } | null = null
  /** The current company answered that the watch is not for this member now: nothing more is read. */
  let off = false
  /** When the last read started (this PC's clock; only its age matters); 0 = none yet. */
  let lastReadAt = 0
  let running: { again: boolean; done: Promise<void> } | null = null
  /**
   * The server's company time minus this PC's clock, from the last answer's `checkedAt` (minute precision): the
   * working-hours gate of the review window follows the server's clock, not a PC's that is off.
   */
  let serverSkewMs = 0
  let reviewTimer: unknown = null
  let signalTimer: unknown = null

  const scope = () => `${deps.baseUrl().replace(/\/+$/, '')}\n${deps.cookies().join('; ')}`

  async function call(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer | null> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, body: await res.json().catch(() => null) as Answer['body'] }
    } catch {
      return null
    }
  }

  function keep(companyId: string, s: string, state: InsightsState) {
    const before = held && held.companyId === companyId ? held.state : NO_INSIGHTS
    held = { companyId, scope: s, state }
    if (JSON.stringify(before) !== JSON.stringify(state)) deps.onChanged(companyId)
  }

  function clearTimers() {
    if (reviewTimer !== null) { cancel(reviewTimer); reviewTimer = null }
    if (signalTimer !== null) { cancel(signalTimer); signalTimer = null }
  }

  /** The watch is not for this member now: drop what was read and read nothing more. */
  function turnOff(companyId: string, s: string) {
    off = true
    era++
    clearTimers()
    keep(companyId, s, NO_INSIGHTS)
  }

  /** One read of the company on screen (and the review, when due); asked meanwhile → once more after it. */
  function read(): Promise<void> {
    if (current === null || off) return Promise.resolve()
    if (running) { running.again = true; return running.done }
    const state = { again: false, done: Promise.resolve() }
    state.done = (async () => {
      try {
        do { state.again = false; await look() } while (state.again && current !== null && !off)
      } finally {
        running = null
      }
    })()
    running = state
    return state.done
  }

  async function look(): Promise<void> {
    const companyId = current
    if (companyId === null || off) return
    const myEra = era
    const s = scope()
    if (deps.cookies().length === 0) return
    lastReadAt = now()
    const stale = () => era !== myEra || current !== companyId || scope() !== s

    const startedAt = lastReadAt
    // The member's tuning goes with both requests (kept on this PC only; nothing when they chose nothing).
    const tuning = deps.tuningOf?.(companyId) ?? null
    const first = await call(companyId, 'GET', tuning ? `/me/insights?tuning=${encodeURIComponent(JSON.stringify(tuning))}` : '/me/insights')
    if (stale()) return
    let outcome = settle(companyId, s, first)
    if (outcome === ENDED) return
    // The tuning changed while a request was on its way (the member saved another): its answer — read, or reviewed,
    // with the old one — is neither kept nor told, and no review follows it; the read the change asked for
    // (`tuningChanged`, queued behind this one) reads and reviews with the new one.
    const tuningMoved = () => JSON.stringify(deps.tuningOf?.(companyId) ?? null) !== JSON.stringify(tuning)
    if (tuningMoved()) return
    let reviewedNow = false
    if (outcome && outcome.due && outcome.state.pending > 0) {
      const reviewed = await call(companyId, 'POST', '/me/insights-review', tuning ? { tuning } : undefined)
      if (stale()) return
      // The review's answer is the newer state; if it failed, GET's answer stands (the next read reviews) — unless
      // the session ended or the watch turned off meanwhile.
      const after = settle(companyId, s, reviewed)
      if (after === ENDED || stale() || off || tuningMoved()) return
      if (after) { outcome = after; reviewedNow = true }
    }
    if (outcome) {
      const serverAt = companyTimeMs(outcome.state.checkedAt, DEFAULT_COMPANY_TIME_ZONE)
      if (Number.isFinite(serverAt)) serverSkewMs = serverAt - startedAt
      keep(companyId, s, outcome.state)
      if (reviewedNow) {
        try { deps.onReviewed?.(companyId, { state: outcome.state, fresh: outcome.fresh, desktop: outcome.desktop }) } catch { /* the panel still shows them */ }
      }
    }
  }

  /** What an answer means: a state to keep, or null (handled here: off, unreached, signed out, dropped). */
  function settle(companyId: string, s: string, r: Answer | null): Parsed | null | typeof ENDED {
    if (!r || r.status >= 500) {
      if (r) log.warn('[insights] answered', { status: r.status })
      // Off line or a failing server: what was shown stays, said to be unconfirmed since its check.
      if (held && held.companyId === companyId && held.scope === s && held.state.available && !held.state.unreached) {
        keep(companyId, s, { ...held.state, unreached: true })
      }
      return null
    }
    // Signed out on the server: nothing of the old session is shown (a new sign-in watches again).
    if (r.status === 401) { keep(companyId, s, NO_INSIGHTS); return ENDED }
    // An older server that has no such route, or not a member (any more): nothing more is asked.
    if (r.status === 404 || r.status === 403) { turnOff(companyId, s); return null }
    if (r.status !== 200) { log.warn('[insights] answered', { status: r.status }); return null }
    const parsed = insightsAnswerOf(r.body?.data)
    if (!parsed) { log.warn('[insights] an answer that is not the contract\'s shape was dropped'); return null }
    if (!parsed.state.available) { turnOff(companyId, s); return null }
    return parsed
  }

  function scheduleReview(ms: number) {
    const myEra = era
    reviewTimer = later(() => {
      reviewTimer = null
      if (era !== myEra || current === null || off) return
      // Outside working hours no review can be due (the server's rule; its company holidays it decides itself).
      if (inWorkingHours(companyNow(now() + serverSkewMs, DEFAULT_COMPANY_TIME_ZONE))) void read()
      scheduleReview(INSIGHTS_TIMING.reviewEveryMs)
    }, ms)
  }

  const age = () => (lastReadAt === 0 ? Number.POSITIVE_INFINITY : now() - lastReadAt)

  return {
    /** The company on screen (null: none) — the title bar's watcher's (main.ts hands its `onWatch`). */
    watch(companyId: string | null): void {
      if (companyId !== null && !COMPANY.test(companyId)) return
      if (companyId === current) return
      current = companyId
      era++
      off = false
      held = null
      lastReadAt = 0
      clearTimers()
      if (companyId === null) return
      scheduleReview(Math.floor(random() * INSIGHTS_TIMING.firstReviewSpreadMs))
      void read()
    },

    state(companyId: string): InsightsState {
      return held && held.companyId === companyId && held.scope === scope() ? held.state : NO_INSIGHTS
    },

    /** The main window got the focus back. */
    focus(): void {
      if (current !== null && !off && age() >= INSIGHTS_TIMING.focusFreshMs) void read()
    },

    /** The title bar's watcher found 「あなたの番」 or the notices of this company changed (a look after its first). */
    noticesChanged(companyId: string): void {
      if (companyId !== current || off) return
      const wait = INSIGHTS_TIMING.signalGapMs - age()
      if (wait <= 0) { void read(); return }
      if (signalTimer !== null) return
      const myEra = era
      signalTimer = later(() => { signalTimer = null; if (era === myEra) void read() }, wait)
    },

    /** The panel asks (PR 1-2): read now when the answer is older than `panelFreshMs`, then answer it. */
    async refreshNow(companyId: string): Promise<InsightsState> {
      if (companyId !== current) return NO_INSIGHTS
      if (running) await running.done
      else if (!off && age() >= INSIGHTS_TIMING.panelFreshMs) await read()
      return this.state(companyId)
    },

    /**
     * The member's switch 「気づき」 as the server answered it to this app (`workSwitches:get` / `set`): on → the
     * company on screen is read now; off → what was read is dropped and nothing more is read.
     */
    memberSwitch(companyId: string, on: boolean | undefined): void {
      if (companyId !== current || on === undefined) return
      if (!on) { if (!off) turnOff(companyId, scope()); return }
      if (!off) return
      off = false
      era++
      scheduleReview(Math.floor(random() * INSIGHTS_TIMING.firstReviewSpreadMs))
      void read()
    },

    /** The member changed their tuning of this company (`insights:setTuning`): read again now, with it. */
    async tuningChanged(companyId: string): Promise<InsightsState> {
      if (companyId !== current || off) return this.state(companyId)
      lastReadAt = 0
      await read()
      return this.state(companyId)
    },

    /** A card's press (the member's own): sent with the session; the server checks the key against what they read. */
    async mark(companyId: unknown, key: unknown, input: unknown): Promise<InsightMarkResult> {
      const request = markRequest(input)
      if (typeof companyId !== 'string' || !COMPANY.test(companyId) || parseInsightKey(key) === null || !request) {
        return { success: false, code: 'BAD_REQUEST', error: '入力が正しくありません。' }
      }
      const myEra = era
      const s = scope()
      const r = await call(companyId, 'POST', `/me/insights/${encodeURIComponent(key as string)}/${request.segment}`, request.body)
      // Answered for the watch as it was when pressed: a sign-in, company switch or switch change meanwhile is not touched.
      const same = era === myEra && scope() === s && companyId === current
      if (!r) return { success: false, code: null, error: INSIGHTS_OFFLINE_TEXT }
      if (r.status !== 200) {
        const code = typeof r.body?.code === 'string' ? r.body.code : null
        log.warn('[insights] a mark answered', { status: r.status, code: logAnswerCode(code) })
        if (code === 'INSIGHTS_OFF' && same) turnOff(companyId, s)
        return {
          success: false, code,
          error: typeof r.body?.error === 'string' && r.status < 500 ? r.body.error.slice(0, WORDS_MAX) : `サーバーでエラーが起きました（HTTP ${r.status}）。`,
        }
      }
      // 後回し / 要らない take the card away: read again (an `acted` press changes nothing shown).
      if (request.segment !== 'acted' && same) { lastReadAt = 0; await read() }
      return { success: true, state: this.state(companyId) }
    },

    /** Sign-out / quit: forget everything (another account must not see this one's). */
    stop(): void {
      current = null
      era++
      off = false
      held = null
      lastReadAt = 0
      clearTimers()
    },
  }
}

export type InsightsWatch = ReturnType<typeof createInsightsWatch>
