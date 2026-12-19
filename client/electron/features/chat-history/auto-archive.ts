// Putting consultations away by themselves (stage B of the archive memo, 2026-12-04; chat-ui-and-history.md "The
// archive"): **the one place that decides whether a consultation may be put away** (`keptBecause`, asked again by the
// history store right before each move), and when to ask (10 s after an app-started one stops being held, and a sweep
// a minute after start and every 6 hours). Main knows what runs (turns, runs, とまり, 「伝える」, consultation windows);
// the main window's panes tell it which consultations their tabs hold (`holding`). The store moves; this only chooses.
//
//   - App-started (`isAppStarted`, or とまり handed it): put away once held nowhere — 10 s after its tab closed, or at the
//     next sweep.
//   - The member's (Skill ［実行］ included, owner decision 2): held nowhere and unchanged for 14 days, counted from
//     `updatedAt` (the last change of its words or draft, owner decision 6). A time in the future never counts.
//   - Never: pinned, a draft, held by a tab, shown in a window of its own, an AI turn / run / request in it, とまり's work
//     on it not over, 「伝える」's words waiting for it. Unsure (とまり's file unreadable) → kept.
//
// Safety does not rest on this alone: the store moves only the very object checked, and any later save brings it back.

import type { ChatSession } from '../../../shared/chat-history'
import { isAppStarted } from '../../../shared/chat-history-summary'
import { keepsItselfLive } from '../../chat-history-archive'
import { safeLog, logErrorKind, type SafeLog } from '../../app-log'

export const APP_STARTED_AFTER_MS = 10_000
export const MEMBER_UNTOUCHED_MS = 14 * 24 * 60 * 60_000
export const FIRST_SWEEP_MS = 60_000
export const SWEEP_EVERY_MS = 6 * 60 * 60_000
export const SWEEP_GAP_MS = 5_000
export const SWEEP_BUSY_RETRY_MS = 30_000
export const SWEEP_BATCH = 200

/** What main knows of a consultation in use, each fact from the part of main that owns it. */
export interface ConsultationUse {
  /** Shown in a consultation window of its own (「別ウィンドウで開く」). */
  shownInWindow(sessionId: string): boolean
  /** An AI turn of this app (AI の番, a scheduled job, an outside work) runs in it. */
  aiTurnRuns(sessionId: string): boolean
  /** A chat request is being prepared or runs in it. */
  turnBusy(sessionId: string): boolean
  /** とまり handed work to it that is not over (working, needs you, queued). Throws when it cannot tell. */
  tomariWorking(companyId: string, sessionId: string): boolean
  /** とまり started it (a hand-off): an app-started one. Throws when it cannot tell. */
  tomariStarted(companyId: string, sessionId: string): boolean
  /** 「伝える」's words wait for it (pending or sending). */
  relayWaiting(companyId: string, sessionId: string): boolean
}

export type KeptBecause = 'pinned-or-draft' | 'held' | 'window' | 'ai-turn' | 'turn' | 'tomari' | 'relay'

export interface Timers {
  set(fn: () => void, ms: number): unknown
  clear(timer: unknown): void
}

export interface AutoArchiveDeps {
  history: {
    /** The live consultations (never the archive). */
    list(companyId: string): readonly ChatSession[]
    /** Puts these away (≤ 200; each re-checked right before it moves); answers those put away. */
    archive(companyId: string, sessionIds: readonly string[]): Promise<string[]>
  }
  use: ConsultationUse
  /** One notice per move (the list re-reads once: chatSummariesStore). */
  archived(companyId: string): void
  /** Nothing of the AI runs now: a sweep waits otherwise (the member is at work). */
  quiet(): boolean
  now?: () => number
  timers?: Timers
  log?: Pick<SafeLog, 'info' | 'warn'>
}

/** The last sweep that put something away (a one-line notice in the list: 「終わった相談 N 件をしまいました」). */
export interface SweepNotice { id: string; moved: number }

interface Holder {
  page: string
  companyId: string
  ids: ReadonlySet<string>
  alive: () => boolean
}

const realTimers: Timers = {
  set: (fn, ms) => { const t = setTimeout(fn, ms); (t as { unref?: () => void }).unref?.(); return t },
  clear: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
}

export function createAutoArchive(deps: AutoArchiveDeps) {
  const now = deps.now ?? Date.now
  const timers = deps.timers ?? realTimers
  const log = deps.log ?? safeLog
  // `<sender>:<pane>` → what that pane's tabs hold; `<sender>` → its page (a reload makes a new page: its old panes go).
  const holders = new Map<string, Holder>()
  const pages = new Map<string, string>()
  /** Companies a pane reported on: only those are swept (what their tabs hold is known). */
  const known = new Set<string>()
  /**
   * `<company>\u0000<id>` → when the member brought it back (［戻す］, opening it): from then on it follows the member's
   * rule, 14 days from then, whoever started it (in memory: after a restart the usual rules apply again).
   */
  const broughtBack = new Map<string, number>()
  /** `<company>\u0000<id>` → when it stopped being held. */
  const released = new Map<string, number>()
  const notices = new Map<string, SweepNotice>()
  let releaseTimer: unknown = null
  let sweepTimer: unknown = null
  let disposed = false

  // A sweep's pauses end early when the app quits (the sweep then stops: `disposed`).
  const sleepers = new Map<unknown, () => void>()
  const sleep = (ms: number) => new Promise<void>(resolve => {
    const timer = timers.set(() => { sleepers.delete(timer); resolve() }, ms)
    sleepers.set(timer, resolve)
  })

  function isHeld(companyId: string, sessionId: string): boolean {
    for (const holder of holders.values()) {
      if (holder.companyId === companyId && holder.ids.has(sessionId) && holder.alive()) return true
    }
    return false
  }

  function heldIn(companyId: string): Set<string> {
    const out = new Set<string>()
    for (const holder of holders.values()) if (holder.companyId === companyId && holder.alive()) for (const id of holder.ids) out.add(id)
    return out
  }

  /** Why it stays live now, or null: the one decision (the store asks it again right before the move). */
  function keptBecause(companyId: string, session: ChatSession): KeptBecause | null {
    if (keepsItselfLive(session)) return 'pinned-or-draft'
    if (isHeld(companyId, session.id)) return 'held'
    if (deps.use.shownInWindow(session.id)) return 'window'
    if (deps.use.aiTurnRuns(session.id)) return 'ai-turn'
    if (deps.use.turnBusy(session.id)) return 'turn'
    try { if (deps.use.tomariWorking(companyId, session.id)) return 'tomari' } catch { return 'tomari' }
    if (deps.use.relayWaiting(companyId, session.id)) return 'relay'
    return null
  }

  function appStarted(companyId: string, session: ChatSession): boolean {
    if (isAppStarted(session)) return true
    // Unsure whether とまり started it: the member's rule (14 days), the later of the two.
    try { return deps.use.tomariStarted(companyId, session.id) } catch { return false }
  }

  /** Its time has come: app-started at once, the member's after 14 days unchanged (never from a time in the future). */
  function due(companyId: string, session: ChatSession, at: number): boolean {
    const back = broughtBack.get(`${companyId}\u0000${session.id}`)
    if (back !== undefined && at - back < MEMBER_UNTOUCHED_MS) return false
    if (back === undefined && appStarted(companyId, session)) return true
    // A time in the future is younger than 14 days by this count too.
    const changed = Date.parse(session.updatedAt)
    return Number.isFinite(changed) && at - changed >= MEMBER_UNTOUCHED_MS
  }

  function candidates(companyId: string): string[] {
    const at = now()
    return deps.history.list(companyId).filter(s => due(companyId, s, at) && keptBecause(companyId, s) === null).map(s => s.id)
  }

  /** Moves under way (the release check's and the sweeps'): `settled` waits for them. */
  const underway = new Set<Promise<unknown>>()
  function track<T>(work: Promise<T>): Promise<T> {
    underway.add(work)
    void work.finally(() => underway.delete(work)).catch(() => undefined)
    return work
  }

  async function move(companyId: string, ids: readonly string[]): Promise<number> {
    if (!ids.length) return 0
    const moved = await deps.history.archive(companyId, ids)
    if (moved.length) deps.archived(companyId)
    return moved.length
  }

  /**
   * Puts away every consultation whose time has come, 200 at a time with 5 s between, waiting while the AI works. Safe
   * to stop anywhere (each move is whole; the next sweep goes on) and to run twice (the store moves one company's at a
   * time, and one moved already is not live any more).
   */
  async function sweep(companyId: string): Promise<number> {
    const started = now()
    let total = 0
    for (;;) {
      if (disposed) break
      if (!deps.quiet()) { await sleep(SWEEP_BUSY_RETRY_MS); continue }
      const ids = candidates(companyId)
      if (!ids.length) break
      const moved = await move(companyId, ids.slice(0, SWEEP_BATCH))
      total += moved
      // Every one refused at its move (it changed meanwhile): the next sweep looks again.
      if (!moved || ids.length <= SWEEP_BATCH) break
      await sleep(SWEEP_GAP_MS)
    }
    if (total) {
      notices.set(companyId, { id: `${started.toString(36)}-${total}`, moved: total })
      log.info('[chat-history] swept', { conversations: total, ms: Math.round(now() - started) })
    }
    return total
  }

  async function sweepAll(): Promise<void> {
    for (const companyId of [...known]) {
      try { await sweep(companyId) } catch (error) { log.warn('[chat-history] Sweep deferred', { error: logErrorKind(error) }) }
    }
  }

  function scheduleSweep(ms: number): void {
    if (disposed) return
    sweepTimer = timers.set(() => { void track(sweepAll()).finally(() => scheduleSweep(SWEEP_EVERY_MS)) }, ms)
  }

  /** App-started consultations no tab or window has held for 10 s are put away (those still held wait for their release). */
  async function afterRelease(): Promise<void> {
    releaseTimer = null
    const at = now()
    const byCompany = new Map<string, string[]>()
    for (const [key, since] of released) {
      if (at - since < APP_STARTED_AFTER_MS) continue
      released.delete(key)
      const [companyId, id] = key.split('\u0000')
      byCompany.set(companyId, [...(byCompany.get(companyId) ?? []), id])
    }
    for (const [companyId, ids] of byCompany) {
      const live = new Map(deps.history.list(companyId).map(s => [s.id, s]))
      const ready = ids.filter(id => {
        const session = live.get(id)
        return !!session && appStarted(companyId, session) && due(companyId, session, at) && keptBecause(companyId, session) === null
      })
      try { await move(companyId, ready.slice(0, SWEEP_BATCH)) } catch (error) { log.warn('[chat-history] Put-away deferred', { error: logErrorKind(error) }) }
    }
    scheduleRelease()
  }

  function scheduleRelease(): void {
    if (disposed || releaseTimer !== null || released.size === 0) return
    const first = Math.min(...released.values())
    releaseTimer = timers.set(() => { void track(afterRelease()) }, Math.max(0, first + APP_STARTED_AFTER_MS - now()))
  }

  return {
    keptBecause,
    due,
    sweep,

    /** The store's question right before a move. */
    archivable: (companyId: string, session: ChatSession) => keptBecause(companyId, session) === null,

    /**
     * A pane of a page says which consultations its tabs hold now (all of them, each time they change). A page seen
     * with a new id is a reload: the panes of its old page hold nothing any more. `alive`: false once the page's
     * window is gone. Consultations no longer held anywhere are looked at again 10 s later.
     */
    holding(sender: string, page: string, pane: string, companyId: string, sessionIds: readonly string[], alive: () => boolean): void {
      const companies = new Set([companyId, ...[...holders.values()].map(h => h.companyId)])
      const before = new Map([...companies].map(c => [c, heldIn(c)]))
      if (pages.get(sender) !== page) {
        for (const [key, holder] of holders) if (key.startsWith(`${sender}:`) && holder.page !== page) holders.delete(key)
        pages.set(sender, page)
      }
      holders.set(`${sender}:${pane}`, { page, companyId, ids: new Set(sessionIds), alive })
      known.add(companyId)
      const at = now()
      for (const [company, was] of before) {
        const still = heldIn(company)
        for (const id of was) if (!still.has(id)) released.set(`${company}\u0000${id}`, at)
      }
      scheduleRelease()
    },

    /** The member brought it back (［戻す］, opening it from 「しまったもの」): not put away again for 14 days. */
    broughtBack(companyId: string, sessionId: string): void { broughtBack.set(`${companyId}\u0000${sessionId}`, now()) },

    /** The last sweep that put something away in this company (null when none since the app started). */
    lastSweep: (companyId: string): SweepNotice | null => notices.get(companyId) ?? null,

    /** Resolves once the moves started so far have ended (a timer's work runs in the background). */
    async settled(): Promise<void> {
      while (underway.size) await Promise.allSettled([...underway])
    },

    /** The sweeps: a minute after start, then every 6 hours. */
    start(): void { scheduleSweep(FIRST_SWEEP_MS) },

    dispose(): void {
      disposed = true
      for (const [timer, wake] of sleepers) { timers.clear(timer); wake() }
      sleepers.clear()
      if (releaseTimer !== null) timers.clear(releaseTimer)
      if (sweepTimer !== null) timers.clear(sweepTimer)
    },
  }
}

export type AutoArchive = ReturnType<typeof createAutoArchive>
