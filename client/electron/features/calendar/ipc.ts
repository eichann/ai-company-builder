// 「今日の予定」 (stage 2 S7a, .claude/rules/calendar.md):
//   calendar:today    the member's own meetings today, read now by the server with
//                     their own permission (nothing stored on either side)
// `upcoming` (no IPC): the next days for とまり's tool (N10, `tool.ts`), the same session.
// Provider-neutral: the app never knows which calendar service answers (Google
// today, the role 「予定を読む」 later). The session cookie stays here; the
// renderer gets the server's CalendarToday or a sentence built from the status
// only. Logged: the status, never a title.

import { CALENDAR_OFFLINE_TEXT, calendarErrorText, isCalendarToday, isCalendarUpcoming, type CalendarTodayOptions, type CalendarTodayResult, type CalendarUpcomingResult } from '../../../shared/calendar'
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
  return {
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
}
