// とまり's Mac notification (とまり design 2026-11-30 D11, invariant 8, piece T15; the model is 気づき's
// `features/insights/desktop.ts`; .claude/rules/notifications.md "とまり's Mac notification"). Only when a 「頼んだこと」 became
// 「あなたの番です」 — its state is T1's (`tomariRefreshed`, kept in とまり's file by the store), never decided here:
//   - only where とまり is shown (T10's gate), for the member signed in when the change was told and still now;
//   - once per change: the change is the request id with the time it entered 「あなたの番です」 (`since`), remembered in
//     `<userData>/tomari-notified.json` (ids and counts, no text), so a restart never repeats it, and a request that
//     leaves and comes back is a new change;
//   - just before showing, とまり's file is read again: a request no longer 「あなたの番です」 (or since another time) is not
//     shown;
//   - only a change of the last `TOMARI_TURN_FRESH_MS`: what became the member's turn while the app was closed or in the
//     quiet hours is never told later (「昨日から」 and the row above the inbox tell it);
//   - at most `TOMARI_TURN_PER_DAY` (3) a day per company on this PC (this PC's day: とまり's facts live on this PC);
//   - quiet hours: nothing outside 9:00–18:00 of a business day by this PC's clock (`inWorkingHours`, the weekends and
//     Japanese holidays; company holidays are the server's and not known here);
//   - nothing while とまり's conversation is shown in the focused main window (the member sees it): those changes are
//     remembered as seen, never told later.
// The words are `tomariTurnNotice` (client/shared/tomari-asked.ts): how many and where to look — never a title, a name, a
// consultation or an id. The record is written before the notification is shown; not written → not shown (a notification
// lost is better than one shown twice).

import { inWorkingHours } from '../../../../shared/core/insights'
import { companyNow } from '../../../../shared/core/calendar'
import { atomicWrite } from '../../chat-history-store'
import fs from 'node:fs'
import { tomariTurnNotice } from '../../../shared/tomari-asked'
import type { TomariListedRequest } from '../../../shared/tomari-requests'
import { safeLog, type SafeLog } from '../../app-log'

/** At most this many とまり Mac notifications a day per company on this PC (design D11: 「会社の1日に3回まで」). */
export const TOMARI_TURN_PER_DAY = 3
/** A change older than this is not told any more (the app was closed, the quiet hours, the gate slow to answer). */
export const TOMARI_TURN_FRESH_MS = 15 * 60_000
/** Changes remembered (older ones are past `TOMARI_TURN_FRESH_MS` long ago: never told again anyway). */
const NOTIFIED_KEEP = 500
const ENTRY_MAX = 400
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** What this PC remembers (ids and counts only). */
export interface TomariNotified {
  /** This PC's day (`YYYY-MM-DD`) `counts` are for. */
  day: string
  /** Notifications shown that day, per company id. */
  counts: Record<string, number>
  /** `<userId>/<companyId>/<request id>@<since>`: changes told (or seen on screen) on this PC. */
  keys: string[]
}

export interface TomariNotifiedStore {
  load(): unknown
  save(record: TomariNotified): void
}

const empty = (): TomariNotified => ({ day: '', counts: {}, keys: [] })

/** A stored record as it may be read back (anything else: none). */
export function tomariNotifiedOf(raw: unknown): TomariNotified {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return empty()
  const r = raw as Record<string, unknown>
  const day = typeof r.day === 'string' && DAY.test(r.day) ? r.day : ''
  const counts: Record<string, number> = {}
  if (day && typeof r.counts === 'object' && r.counts !== null && !Array.isArray(r.counts)) {
    for (const [company, n] of Object.entries(r.counts as Record<string, unknown>)) {
      if (company.length <= ENTRY_MAX && typeof n === 'number' && Number.isInteger(n) && n >= 0) counts[company] = n
    }
  }
  const keys = Array.isArray(r.keys) ? r.keys.filter((k): k is string => typeof k === 'string' && k.length <= ENTRY_MAX) : []
  return { day, counts, keys: keys.slice(-NOTIFIED_KEEP) }
}

/** One change of one request into 「あなたの番です」. */
export const tomariTurnKey = (userId: string, companyId: string, request: Pick<TomariListedRequest, 'since'> & { id: string }) =>
  `${userId}/${companyId}/${request.id}@${request.since}`

export interface TomariTurnMoment {
  userId: string
  companyId: string
  /** とまり's file as read just now (T1's states and since). */
  requests: readonly (TomariListedRequest & { id: string })[]
  /** This PC's clock (ms), and the local time (`YYYY-MM-DDTHH:MM`) of a moment on it. */
  now: number
  localAt: (ms: number) => string
  /** とまり's conversation is shown in the focused main window. */
  onScreen: boolean
}

/**
 * What this moment gives: a notification and the record after it, the record alone (seen on screen: remembered, nothing
 * shown), or null (nothing new, quiet hours, the day's 3 used). A change that began in the quiet hours is never told, even
 * when it is still fresh at 9:00.
 */
export function tomariTurnDecision(m: TomariTurnMoment, before: TomariNotified):
  { notice: { title: string; body: string } | null; record: TomariNotified } | null {
  const told = new Set(before.keys)
  const fresh = m.requests
    .filter(r => r.state === 'yourTurn' && r.since <= m.now && m.now - r.since <= TOMARI_TURN_FRESH_MS && inWorkingHours(m.localAt(r.since)))
    .map(r => tomariTurnKey(m.userId, m.companyId, r))
    .filter(key => !told.has(key))
  if (fresh.length === 0) return null
  const keys = [...before.keys, ...fresh].slice(-NOTIFIED_KEEP)
  if (m.onScreen) return { notice: null, record: { ...before, keys } }
  const local = m.localAt(m.now)
  if (!inWorkingHours(local)) return null
  const day = local.slice(0, 10)
  // A day before the one remembered (the clock set back): counted as used up, the count never starts again backwards.
  if (before.day !== '' && day < before.day) return null
  const counts = before.day === day ? before.counts : {}
  const used = counts[m.companyId] ?? 0
  if (used >= TOMARI_TURN_PER_DAY) return null
  return { notice: tomariTurnNotice(fresh.length), record: { day, counts: { ...counts, [m.companyId]: used + 1 }, keys } }
}

/**
 * Whether とまり's conversation is in front of the member (`tomari:onScreen` from the main window's chat, for the member who
 * said so, in the focused window). A page that went (reloaded, crashed) or a closed window forgets it: until the new page
 * says so, とまり is not in front.
 */
export function createTomariOnScreen(deps: { userId: () => string | null; focused: () => boolean }) {
  let shown: { userId: string; companyId: string } | null = null
  return {
    /** The chat's report (`companyId` null: not shown). */
    set(companyId: string | null): void {
      const userId = deps.userId()
      shown = companyId && userId ? { userId, companyId } : null
    },
    clear(): void { shown = null },
    is(companyId: string): boolean {
      return shown !== null && shown.companyId === companyId && shown.userId === deps.userId() && deps.focused()
    },
  }
}

/** This PC's local time as `YYYY-MM-DDTHH:MM`. */
export function localNow(nowMs: number): string {
  return companyNow(nowMs, Intl.DateTimeFormat().resolvedOptions().timeZone)
}

export interface TomariDesktopDeps {
  /** The member signed in now (null: nobody). */
  userId: () => string | null
  /** T10's gate: とまり is shown for the member in this company. */
  shown: (companyId: string) => Promise<boolean>
  /** とまり's file of the member signed in now (null: none, or not readable). */
  requests: (companyId: string) => readonly (TomariListedRequest & { id: string })[] | null
  /** とまり's conversation of this company is shown in the focused main window. */
  onScreen: (companyId: string) => boolean
  /** The shell's notification; its click opens 受け箱 of `companyId` (main.ts). */
  notify: (title: string, body: string, companyId: string) => void
  store: TomariNotifiedStore
  now?: () => number
  local?: (nowMs: number) => string
  log?: Pick<SafeLog, 'warn'>
}

export function createTomariDesktop(deps: TomariDesktopDeps) {
  const now = deps.now ?? (() => Date.now())
  const local = deps.local ?? localNow
  const log = deps.log ?? safeLog
  let record: TomariNotified | null = null
  const current = (): TomariNotified => {
    if (record === null) {
      try { record = tomariNotifiedOf(deps.store.load()) } catch { record = empty() }
    }
    return record
  }

  return {
    /** とまり's state file of this company changed (the store's `stateChanged`). Never throws. */
    async changed(companyId: string): Promise<void> {
      const userId = deps.userId()
      if (!userId) return
      let shown = false
      try { shown = await deps.shown(companyId) } catch { shown = false }
      // Read again now, after the gate: the same member, and the request still 「あなたの番です」 since the same time.
      if (!shown || deps.userId() !== userId) return
      let requests: ReturnType<TomariDesktopDeps['requests']> = null
      try { requests = deps.requests(companyId) } catch { requests = null }
      if (!requests) return
      const at = now()
      const decision = tomariTurnDecision({ userId, companyId, requests, now: at, localAt: local, onScreen: deps.onScreen(companyId) }, current())
      if (!decision) return
      try {
        deps.store.save(decision.record)
      } catch {
        // Not remembered → not shown: after a restart it could be shown a second time.
        log.warn('[tomari] the Mac notification was not shown: this PC could not remember it')
        return
      }
      record = decision.record
      if (!decision.notice) return
      try { deps.notify(decision.notice.title, decision.notice.body, companyId) } catch { /* the row above the inbox still shows it */ }
    },
  }
}

export type TomariDesktop = ReturnType<typeof createTomariDesktop>

/** `<userData>/tomari-notified.json` (owner only, ids and counts). A missing or broken file reads as none. */
export function fileTomariNotifiedStore(file: string): TomariNotifiedStore {
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown } catch { return null }
    },
    // Replaced whole (a fsynced temporary file renamed over it): a failed write keeps the last record.
    save(record) { atomicWrite(file, JSON.stringify(record)) },
  }
}
