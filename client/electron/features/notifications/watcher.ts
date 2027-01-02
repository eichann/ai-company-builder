// The title bar's 「あなたの番 N」 and the bell (知らせ, stage 2 S5,
// .claude/rules/notifications.md "The app"): main asks the server for the
// member's turn (`/records/my-turn`) and notices (`/me/notifications`) for the
// company on screen — at start, every 5 minutes, and when the push channel
// says something changed. The session stays here.
//
// The push channel's `records` / `notifications` signals carry no content: they
// only make this module ask the server again (「かもしれない運転」). A Mac
// notification (E-27, gather.ts: at once or with the others of the day) goes out only for an approval request, a new item in
// 「あなたの番」 or a notice the server marks fresh (`desktop`: the morning's
// 「今日のあなたの番」, 「明日が期限」, being asked) — only from what the server
// answered, never from a signal; each notice once per PC (`shownNotices`).

import { RECORDLESS_NOTIFICATION_KINDS, type NotificationItem, type NotificationList } from '../../../../shared/types/notifications'
import { BROWSER_ACCESS_REQUEST_STATES } from '../../../../shared/types/browser-access-requests'
import { BROWSER_ACCESS_REQUEST_ID_RE } from '../../../shared/browser-access'
import { RUN_QUESTION_ID_RE } from '../../../shared/run-questions'
import type { DesktopTarget, NoticesActionResult, NoticesState, SetToPress, TurnItem } from '../../../shared/notifications-app'
import { NO_NOTICES, NOTICES_OFFLINE_TEXT, thisWeeksTurn } from '../../../shared/notifications-app'
import { companyNow, dayWindow, DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import { turnTiming } from '../../../../shared/core/turn-timing'
import type { MyTurnReads } from '../../services/turn-reads'
import type { NudgeOutcome } from '../../../shared/nudge-proposals'
import { nudgeOutcomeOf } from '../../../shared/nudge-proposal-press'
import { MEMBER_ID_RE } from '../../../shared/ask-proposals'
import { createGather, type GatherDay, type GatherMemory } from './gather'
import { logErrorKind, safeLog, type SafeLog } from '../../app-log'

export interface NotificationsWatcherDeps {
  baseUrl: () => string
  cookies: () => string[]
  /** This company's state may have changed: the renderer re-reads it (main.ts sends notifications:changed). */
  onChanged: (companyId: string) => void
  /**
   * 「あなたの番」 changed and nothing had told the app yet (a look on the 5-minute timer, a
   * `notifications` signal alone): main tells the task list (records:changed). Not called for a
   * look a records signal started — that signal already told it — nor for the first look.
   */
  onTurnChanged?: (companyId: string) => void
  /** `GET /records/my-turn` shared with the task list (main.ts); absent → asked here. */
  myTurn?: MyTurnReads
  /**
   * A look of the company starts (its first, the 5-minute check, a push signal, the member's own write): what reads on the
   * same moments without a clock of its own (the new 受け箱's 決めること, main.ts) reads now. What it answers settles when
   * that read is over: only then is an item new in あなたの番 told, so that a set found by it (`sets`) speaks for its requests.
   */
  onLook?: (companyId: string) => void | Promise<void>
  /** The sets to press as that read found them; null: not read (inbox/decide-watch.ts). */
  sets?: (companyId: string) => SetToPress[] | null
  /** What this PC told of あなたの番, kept across restarts (gather.ts), under the member signed in. */
  gathered?: { load(): unknown; save(all: Record<string, GatherMemory>): void }
  userId?: () => string | null
  /** Keep the company's push channel open, so its signals arrive. */
  watchSignals?: (companyId: string) => void
  /** The company on screen changed (null: none) — 気づき follows the same company (main.ts). */
  onWatch?: (companyId: string | null) => void
  /**
   * A look after the company's first found 「あなたの番」 or the notices changed — one of 気づき's moments to read
   * (main.ts; orchestrator design §3-4). Not called for the first look, which `onWatch` already announced.
   */
  onChangeFound?: (companyId: string) => void
  /** A Mac notification (the shell's); a click brings the app's window forward (and opens `target`). */
  desktopNotify?: (title: string, body: string, click: { companyId: string; target: DesktopTarget }) => void
  /** The notice ids already shown as a Mac notification on this PC (kept across restarts). */
  shownNotices?: { load(): string[]; save(ids: string[]): void }
  fetch?: typeof fetch
  /** The clock (tests): the company's today decides which of the turn is this week's. */
  now?: () => number
  log?: Pick<SafeLog, 'warn'>
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (handle: unknown) => void
}

export const NOTICES_CHECK_INTERVAL_MS = 5 * 60_000
/** How long the company's holidays and the member's absence are kept as read. */
const DAY_KEEP_MS = 30 * 60_000

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
const RECORD = /^[a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32}$/
const NOTICE_ID = /^[A-Za-z0-9-]{1,100}$/
const PLUGIN_ID = /^[a-z][a-z0-9-]{0,63}$/

type Answer = { status: number; body: { data?: unknown; error?: unknown } | null }

function turnItemOf(r: unknown, today: string): TurnItem | null {
  const x = r as { id?: unknown; type?: unknown; title?: unknown; state?: unknown; fields?: Record<string, unknown>; waitCameBack?: unknown; tellNow?: unknown } | null
  if (!x || typeof x.id !== 'string' || !RECORD.test(x.id) || typeof x.type !== 'string' || typeof x.title !== 'string') return null
  const due = x.fields?.due
  const state = typeof x.state === 'string' ? x.state : null
  const cameBack = !!x.waitCameBack && typeof x.waitCameBack === 'object'
  // Which of the turn is this week's: the server's morning summary counts with the same rule.
  const timing = turnTiming({ type: x.type, state, fields: x.fields && typeof x.fields === 'object' ? x.fields : {}, waitCameBack: cameBack }, today)
  return {
    id: x.id, type: x.type, title: x.title.slice(0, 200), state, due: typeof due === 'string' ? due : null,
    ...(cameBack ? { waitCameBack: true as const } : {}),
    ...(timing !== 'now' ? { timing } : {}),
    ...(typeof x.tellNow === 'boolean' ? { tellNow: x.tellNow } : {}),
  }
}

const RECORDLESS = new Set<string>(RECORDLESS_NOTIFICATION_KINDS)
/** The most fields one AI change names that the inbox keeps (a type has far fewer; more is not a real answer). */
const AI_CHANGE_FIELDS_MAX = 100
/** The most places one AI change names (the outside system and the plugin's spreadsheets: a handful). */
const AI_CHANGE_PLACES_MAX = 20

function noticeOf(i: NotificationItem): NotificationItem | null {
  if (!i || typeof i.id !== 'string' || !NOTICE_ID.test(i.id) || typeof i.text !== 'string' || typeof i.recordId !== 'string') return null
  // A notice is about a record, except the kinds about none (the morning summary: '').
  if (!(RECORD.test(i.recordId) || (i.recordId === '' && RECORDLESS.has(i.kind)))) return null
  const d = i.desktop as { title?: unknown; body?: unknown } | undefined
  const a = i.aiChange as { pluginId?: unknown; operationId?: unknown; undone?: unknown; changed?: unknown; place?: unknown; places?: unknown } | undefined
  const out: NotificationItem = { ...i }
  delete out.desktop
  delete out.aiChange
  delete out.aiTurnOver
  delete out.browserAccess
  // The 「サイトを使えるようにする」 request it is of: which one and how it stands, or nothing (the text alone, as before).
  const access = i.browserAccess as { requestId?: unknown; state?: unknown; words?: unknown } | undefined
  if (typeof access === 'object' && access !== null && typeof access.requestId === 'string' && BROWSER_ACCESS_REQUEST_ID_RE.test(access.requestId)) {
    const state = BROWSER_ACCESS_REQUEST_STATES.find(s => s === access.state)
    if (state) {
      out.browserAccess = { requestId: access.requestId, state }
      // The text also tells an app without the card to be updated; this one has it.
      if (typeof access.words === 'string' && access.words.length > 0) out.text = access.words
    }
  }
  delete out.watchRecordId
  if (typeof i.watchRecordId === 'string' && RECORD.test(i.watchRecordId)) out.watchRecordId = i.watchRecordId
  delete out.questionId
  if (typeof i.questionId === 'string' && RUN_QUESTION_ID_RE.test(i.questionId)) out.questionId = i.questionId
  delete out.tellNow
  if (typeof i.tellNow === 'boolean') out.tellNow = i.tellNow
  if (i.aiTurnOver === true) out.aiTurnOver = true
  if (typeof d === 'object' && d !== null && typeof d.title === 'string' && typeof d.body === 'string') {
    out.desktop = { title: d.title.slice(0, 200), body: d.body.slice(0, 200) }
  }
  // An AI's automatic change: the operation ［元に戻す］ sends back (plain ids only; the server decides).
  if (typeof a === 'object' && a !== null && typeof a.pluginId === 'string' && PLUGIN_ID.test(a.pluginId)
    && typeof a.operationId === 'string' && NOTICE_ID.test(a.operationId) && typeof a.undone === 'boolean') {
    out.aiChange = { pluginId: a.pluginId, operationId: a.operationId, undone: a.undone }
    // What it changed and where it wrote (words the inbox shows, bounded): kept only when they are plain short strings.
    const words = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max
    if (Array.isArray(a.changed) && a.changed.length <= AI_CHANGE_FIELDS_MAX && a.changed.every(c => words(c, 80))) out.aiChange.changed = a.changed as string[]
    if (words(a.place, 80)) out.aiChange.place = a.place as string
    if (Array.isArray(a.places) && a.places.length <= AI_CHANGE_PLACES_MAX && a.places.every(p => words(p, 80))) out.aiChange.places = a.places as string[]
  }
  return out
}

function noticeListOf(data: unknown): NotificationList | null {
  const x = data as Partial<NotificationList> | null
  if (!x || typeof x.available !== 'boolean' || typeof x.unread !== 'number' || !Array.isArray(x.items)) return null
  const items = x.items.map(noticeOf).filter((i): i is NotificationItem => i !== null)
  return { available: x.available, unread: x.unread, items }
}

export function createNotificationsWatcher(deps: NotificationsWatcherDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  const every = deps.setInterval ?? ((fn: () => void, ms: number) => { const t = setInterval(fn, ms); t.unref?.(); return t })
  const stopEvery = deps.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>))

  let current: string | null = null
  /** Counts the sign-outs (`stop`). */
  let stops = 0
  let timer: unknown = null
  const known = new Map<string, NoticesState>()
  /** A look running per company: `again` = asked once more meanwhile; `untold` = one of the askers was not a records signal. */
  const refreshing = new Map<string, { again: boolean; untold: boolean; done: Promise<void> }>()
  /** Looks are numbered as they start; per company, the look whose answer `known` holds (`refreshNow`: a look started after the ask). */
  let looksStarted = 0
  const answeredBy = new Map<string, number>()

  async function call(companyId: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Answer | null> {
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

  function publishState(companyId: string, next: NoticesState, untold: boolean) {
    const before = known.get(companyId)
    known.set(companyId, next)
    if (JSON.stringify(before) !== JSON.stringify(next)) {
      deps.onChanged(companyId)
      if (before !== undefined) deps.onChangeFound?.(companyId)
    }
    if (untold && before !== undefined && JSON.stringify(before.myTurn) !== JSON.stringify(next.myTurn)) deps.onTurnChanged?.(companyId)
  }

  /** The member's turn: the shared read when main gave one ('discarded': asked for another session or server). */
  async function myTurn(companyId: string): Promise<Answer | null | 'discarded'> {
    if (!deps.myTurn) return call(companyId, 'GET', '/records/my-turn')
    const shared = await deps.myTurn.myTurn(companyId)
    if (shared.discarded) return 'discarded'
    return shared.value ? { status: shared.value.status, body: shared.value.json } : null
  }

  /** The company's own holidays and whether the member is away (gather.ts); unreadable: at work, on any business day. */
  const days = new Map<string, { at: number; day: GatherDay }>()
  async function dayOf(companyId: string): Promise<GatherDay> {
    const at = (deps.now ?? Date.now)()
    const kept = days.get(companyId)
    if (kept && at >= kept.at && at - kept.at < DAY_KEEP_MS) return kept.day
    const asked = stops
    const [settings, away] = await Promise.all([call(companyId, 'GET', '/task-settings'), call(companyId, 'GET', '/absences')])
    const own = (settings?.body?.data as { settings?: { companyHolidays?: unknown } } | undefined)?.settings?.companyHolidays
    const absences = (away?.body?.data as { absences?: unknown } | undefined)?.absences
    const day: GatherDay = {
      holidays: Array.isArray(own) ? own.map(h => (h as { date?: unknown } | null)?.date).filter((d): d is string => typeof d === 'string') : [],
      absent: Array.isArray(absences) && absences.some(a => (a as { active?: unknown } | null)?.active === true),
    }
    if (asked === stops && settings?.status === 200 && away?.status === 200) days.set(companyId, { at, day })
    return day
  }

  const gather = createGather({
    notify: (companyId, n) => deps.desktopNotify?.(n.title, n.body, { companyId, target: n.target }),
    day: dayOf, shownNotices: deps.shownNotices, memory: deps.gathered,
  })
  /** One look's Mac notifications after another's, each once 決めること's own read of that look is over. */
  let telling: Promise<void> = Promise.resolve()
  function tellDesktop(companyId: string, turn: { items: TurnItem[]; total: number } | null, notices: NotificationItem[], looked: Promise<void>) {
    // Signed out since: not the next account's news. (Another company on screen since: still told — found while this one
    // was, and never news again.)
    const asked = stops
    const userId = deps.userId?.() ?? ''
    const now = companyNow((deps.now ?? Date.now)(), DEFAULT_COMPANY_TIME_ZONE)
    telling = telling.then(() => looked).then(() => gather.look({ companyId, userId, turn, notices, sets: deps.sets?.(companyId) ?? null, now }, () => asked !== stops))
      .catch(error => { log.warn('[notifications] the Mac notifications of a look were not told', { error: logErrorKind(error) }) })
  }

  /** `told`: a records signal started it, and the task list has been told already. */
  async function refresh(companyId: string, told = false): Promise<void> {
    const running = refreshing.get(companyId)
    // Asked while one runs: it runs once more, and this ask is done when that last look is (`refreshNow`).
    if (running) { running.again = true; if (!told) running.untold = true; return running.done }
    const state = { again: false, untold: !told, done: Promise.resolve() }
    state.done = look(companyId, state)
    refreshing.set(companyId, state)
    return state.done
  }

  async function look(companyId: string, state: { again: boolean; untold: boolean }): Promise<void> {
    try {
      do {
        state.again = false
        const lookId = ++looksStarted
        // A read that fails says nothing of a set: the turn's own notifications come as they always did.
        const looked = Promise.resolve(deps.onLook?.(companyId)).catch(() => {})
        const untold = state.untold
        state.untold = false
        const [turn, notices] = await Promise.all([myTurn(companyId), call(companyId, 'GET', '/me/notifications')])
        // Asked for another session or server than now (signed out meanwhile): nothing is shown or
        // notified, but a look asked meanwhile (the next account's watch) still runs.
        if (turn === 'discarded') continue
        const publish = (next: NoticesState) => { publishState(companyId, next, untold); answeredBy.set(companyId, lookId) }
        // Off line or an older server: keep what was shown.
        if (!turn || !notices) return
        if (turn.status !== 200 || notices.status !== 200) {
          if (turn.status === 404 && notices.status === 200) {
            // Records off: nothing of a record — only the company's own notices (a restore), with the bell alone.
            const list = noticeListOf(notices.body?.data)
            if (!list || list.items.length === 0) { publish(NO_NOTICES); return }
            if (companyId === current) tellDesktop(companyId, null, list.items, looked)
            publish({ available: true, bellOnly: true, myTurn: { total: 0, items: [] }, notices: list })
            return
          }
          if (notices.status !== 404) log.warn('[notifications] answered', { turn: turn.status, notices: notices.status })
          return
        }
        const data = turn.body?.data as { total?: unknown; records?: unknown[] } | undefined
        const today = dayWindow((deps.now ?? Date.now)(), DEFAULT_COMPANY_TIME_ZONE).date
        const items = (data?.records ?? []).map(r => turnItemOf(r, today)).filter((i): i is TurnItem => i !== null)
        const list = noticeListOf(notices.body?.data)
        if (!list) return
        if (companyId === current) tellDesktop(companyId, { items, total: typeof data?.total === 'number' ? data.total : items.length }, list.items, looked)
        publish({
          available: list.available,
          myTurn: thisWeeksTurn(items, typeof data?.total === 'number' ? data.total : items.length),
          notices: list,
        })
      } while (state.again)
    } finally {
      refreshing.delete(companyId)
    }
  }

  return {
    /** The company on screen (null: none): checked now, every 5 minutes, and on its signals. */
    async watch(companyId: string | null): Promise<void> {
      if (companyId !== null && !COMPANY.test(companyId)) return
      if (companyId === current) return
      current = companyId
      if (timer !== null) { stopEvery(timer); timer = null }
      deps.onWatch?.(companyId)
      if (companyId === null) return
      deps.watchSignals?.(companyId)
      timer = every(() => { if (current) void refresh(current) }, NOTICES_CHECK_INTERVAL_MS)
      await refresh(companyId)
    },

    state(companyId: string): NoticesState {
      return known.get(companyId) ?? NO_NOTICES
    },

    /**
     * A push signal (no content): ask the server again for the company on screen. `told`: a
     * records signal, which main has already passed on to the task list.
     */
    signal(companyId: string, told = false): void {
      if (companyId === current) void refresh(companyId, told)
    },

    /**
     * The renderer learnt that what it shows is older than the server's answer (a contact gone, inbox.md): the company
     * on screen is read again now, and this answers what the look that started after the ask left (another company:
     * nothing read, nothing answered).
     */
    async refreshNow(companyId: string): Promise<NoticesState> {
      if (companyId !== current) return NO_NOTICES
      const asked = looksStarted
      await refresh(companyId)
      // Off line, an older server or signed out meanwhile: what is kept is from before the ask — nothing is answered.
      if (companyId !== current || (answeredBy.get(companyId) ?? 0) <= asked) return NO_NOTICES
      return known.get(companyId) ?? NO_NOTICES
    },

    async markRead(companyId: string, ids: string[] | 'all'): Promise<NoticesActionResult> {
      if (!COMPANY.test(companyId)) return { success: false, error: '入力が正しくありません。' }
      if (ids !== 'all' && (!Array.isArray(ids) || ids.length === 0 || ids.length > 200 || !ids.every(i => typeof i === 'string' && NOTICE_ID.test(i)))) {
        return { success: false, error: '入力が正しくありません。' }
      }
      const r = await call(companyId, 'POST', '/me/notifications/read', ids === 'all' ? { all: true } : { ids })
      if (!r) return { success: false, error: NOTICES_OFFLINE_TEXT }
      if (r.status !== 200) return { success: false, error: `既読にできませんでした（サーバーの応答 ${r.status}）。` }
      await refresh(companyId)
      return { success: true }
    },

    async settings(companyId: string): Promise<{ success: true; kinds: Record<string, boolean> } | { success: false; error: string }> {
      if (!COMPANY.test(companyId)) return { success: false, error: '入力が正しくありません。' }
      const r = await call(companyId, 'GET', '/me/notifications/settings')
      const kinds = (r?.body?.data as { kinds?: unknown } | undefined)?.kinds
      if (!r) return { success: false, error: NOTICES_OFFLINE_TEXT }
      if (r.status !== 200 || typeof kinds !== 'object' || kinds === null) return { success: false, error: `知らせの設定を読めませんでした（サーバーの応答 ${r.status}）。` }
      return { success: true, kinds: kinds as Record<string, boolean> }
    },

    async setSetting(companyId: string, kind: string, on: boolean): Promise<NoticesActionResult> {
      if (!COMPANY.test(companyId) || !/^[a-z_]{1,40}$/.test(kind) || typeof on !== 'boolean') return { success: false, error: '入力が正しくありません。' }
      const r = await call(companyId, 'PUT', '/me/notifications/settings', { kinds: { [kind]: on } })
      if (!r) return { success: false, error: NOTICES_OFFLINE_TEXT }
      if (r.status !== 200) return { success: false, error: `知らせの設定を変えられませんでした（サーバーの応答 ${r.status}）。` }
      await refresh(companyId)
      return { success: true }
    },

    /**
     * 「知らせる案」's ［知らせる］ (client/shared/nudge-proposals.ts; notifications.md "A colleague's nudge"): `POST /nudges`
     * with the member's session — the member's own press, the only way the app sends one. The server decides (who, once a day).
     */
    async nudge(companyId: string, recordId: string, to: string): Promise<NudgeOutcome> {
      if (!COMPANY.test(companyId) || !RECORD.test(recordId) || !MEMBER_ID_RE.test(to)) return { kind: 'error', text: '入力が正しくありません。' }
      const r = await call(companyId, 'POST', '/nudges', { recordId, to })
      return r ? nudgeOutcomeOf(r.status, r.body) : { kind: 'error', text: NOTICES_OFFLINE_TEXT }
    },

    /** Sign-out / quit: forget everything (another account must not see this one's). */
    stop(): void {
      current = null
      stops++
      if (timer !== null) { stopEvery(timer); timer = null }
      known.clear()
      answeredBy.clear()
      days.clear()
      gather.forget()
    },
  }
}

export type NotificationsWatcher = ReturnType<typeof createNotificationsWatcher>
