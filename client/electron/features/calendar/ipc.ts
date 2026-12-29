// 「今日の予定」 (stage 2 S7a, .claude/rules/calendar.md):
//   calendar:today    the member's own meetings today, read now by the server with
//                     their own permission (nothing stored on either side)
//   calendar:checkEntry / putEntry / removeEntry
//                     a consultation's proposed event: whether it is there / overlaps, and the
//                     member's own press that puts it on their calendar or takes it away
// `upcoming` (no IPC): the next days for とまり's tool (N10, `tool.ts`), the same session.
// Provider-neutral: the app never knows which calendar service answers (Google
// today, the role 「予定を読む」 later). The session cookie stays here; the
// renderer gets the server's CalendarToday or a sentence built from the status
// only. Logged: the status, never a title.

import { CALENDAR_OFFLINE_TEXT, calendarErrorText, isCalendarToday, isCalendarUpcoming, type CalendarTodayOptions, type CalendarTodayResult, type CalendarUpcomingResult } from '../../../shared/calendar'
import { CALENDAR_ENTRY_ID_RE, parseCalendarEntry, type CalendarEntry } from '../../../../shared/core/calendar-entry'
import type { CalendarEntryAnswer, CalendarEntryCheck, CalendarEntryWrite } from '../../../shared/calendar-entry'
import type { IpcRegistrar } from '../../ipc/registrar'
import { safeLog, type SafeLog } from '../../app-log'

export interface CalendarDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
}

/** `today`: the read shared between the task list and 「確かめること」 (main.ts, `services/calendar-today-reads.ts`). */
export type CalendarIpcDeps = CalendarDeps & { today?: (companyId: string, options?: CalendarTodayOptions) => Promise<CalendarTodayResult> }

const offline = { success: false, offline: true, error: CALENDAR_OFFLINE_TEXT } as const
const invalid = { success: false, offline: false, error: '入力が正しくありません。' } as const

export function createCalendarApi(deps: CalendarDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  /** One call about a card's event, with the member's session. Logged: the status only. */
  async function entryCall<T>(method: 'POST' | 'PUT' | 'DELETE', companyId: string, path: string, body?: CalendarEntry): Promise<CalendarEntryAnswer<T>> {
    const base = deps.baseUrl()
    if (!base) return { success: false, offline: true, status: null }
    let res: Response
    let json: unknown
    try {
      res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/calendar/entries/${path}`, {
        method, headers: { Cookie: deps.cookies().join('; '), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      json = await res.json().catch(() => null)
    } catch {
      log.warn('[calendar] entry: the server could not be reached')
      return { success: false, offline: true, status: null }
    }
    const data = (json as { data?: unknown } | null)?.data
    if (res.ok && typeof data === 'object' && data !== null) return { success: true, data: data as T }
    log.warn('[calendar] entry: answered', { status: res.status })
    return { success: false, offline: false, status: res.status }
  }
  return {
    checkEntry: (companyId: string, entryId: string, entry: CalendarEntry) => entryCall<CalendarEntryCheck>('POST', companyId, `${entryId}/check`, entry),
    putEntry: (companyId: string, entryId: string, entry: CalendarEntry) => entryCall<CalendarEntryWrite>('PUT', companyId, entryId, entry),
    removeEntry: (companyId: string, entryId: string) => entryCall<CalendarEntryWrite>('DELETE', companyId, entryId),
    async today(companyId: string): Promise<CalendarTodayResult> {
      const base = deps.baseUrl()
      if (!base) return offline
      let res: Response
      let json: unknown
      try {
        res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/calendar/today`, {
          method: 'GET', headers: { Cookie: deps.cookies().join('; ') },
        })
        json = await res.json().catch(() => null)
      } catch {
        log.warn('[calendar] GET today: the server could not be reached')
        return offline
      }
      const data = (json as { data?: unknown } | null)?.data
      if (res.ok && isCalendarToday(data)) return { success: true, data }
      log.warn('[calendar] GET today: answered', { status: res.status })
      return { success: false, offline: false, error: calendarErrorText(res.status) }
    },
    /**
     * The member's own events from today for `days` company days (1…14; the server holds the cap and
     * refuses anything else). Only the route `/me/calendar/upcoming`: it answers a private event's time
     * only, where today's keeps the title for the member's own screen. Logged: the status only.
     */
    async upcoming(companyId: string, days: number, signal?: AbortSignal): Promise<CalendarUpcomingResult> {
      const base = deps.baseUrl()
      if (!base) return { success: false, offline: true, status: null }
      let res: Response
      let json: unknown
      try {
        res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/calendar/upcoming?days=${days}`, {
          method: 'GET', headers: { Cookie: deps.cookies().join('; ') }, ...(signal ? { signal } : {}),
        })
        json = await res.json().catch(() => null)
      } catch {
        log.warn('[calendar] GET upcoming: the server could not be reached')
        return { success: false, offline: true, status: null }
      }
      const data = (json as { data?: unknown } | null)?.data
      if (res.ok && isCalendarUpcoming(data)) return { success: true, data }
      log.warn('[calendar] GET upcoming: answered', { status: res.status })
      return { success: false, offline: false, status: res.status }
    },
  }
}

export function registerCalendarIpc(ipc: IpcRegistrar, deps: CalendarIpcDeps): void {
  const today = deps.today ?? createCalendarApi(deps).today
  ipc.handle('calendar:today', async (_, companyId: string, options?: CalendarTodayOptions) => {
    if (typeof companyId !== 'string' || !companyId || companyId.length > 200) return invalid
    return today(companyId, { fresh: options?.fresh === true })
  })

  // A consultation's proposed event: the card's own values, checked again here and by the server.
  const api = createCalendarApi(deps)
  const rejected = { success: false as const, offline: false, status: null }
  const company = (v: unknown): v is string => typeof v === 'string' && !!v && v.length <= 200
  const card = (v: unknown): v is string => typeof v === 'string' && CALENDAR_ENTRY_ID_RE.test(v)
  ipc.handle('calendar:checkEntry', async (_, companyId: string, entryId: string, entry: CalendarEntry) => {
    const parsed = parseCalendarEntry(entry)
    return company(companyId) && card(entryId) && parsed ? api.checkEntry(companyId, entryId, parsed) : rejected
  })
  ipc.handle('calendar:putEntry', async (_, companyId: string, entryId: string, entry: CalendarEntry) => {
    const parsed = parseCalendarEntry(entry)
    return company(companyId) && card(entryId) && parsed ? api.putEntry(companyId, entryId, parsed) : rejected
  })
  ipc.handle('calendar:removeEntry', async (_, companyId: string, entryId: string) =>
    company(companyId) && card(entryId) ? api.removeEntry(companyId, entryId) : rejected)
}
