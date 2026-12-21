// これを外すと起きる事故：Google が本人に見せていない他人の予定（件名・非公開の予定・説明・参加者）を、ACB が本人の名前で AI や画面に渡してしまう（#1377）
/**
 * Google's side of reading another person's calendar (shared/core/calendar-others.ts): with the member's own
 * permission (`calendar.events.readonly`, the 予定と議事録を読む grant — no other scope), so Google decides on every
 * read what this member may see; ACB adds nothing to it.
 *
 * - Google refuses (403 / 404 / 410) or says the member has no access → `not-visible`: nothing of that calendar, not
 *   even its name, goes further (the service leaves it out whole).
 * - Google shows the member times only (`accessRole: freeBusyReader`), or says nothing of the access → every event
 *   without its title. An event marked private or confidential → without its title.
 * - Only id, title, start, end, all-day and busy come out (`VisibleCalendarEvent`, made only here). Google is asked
 *   for those fields alone (`fields`), so descriptions, guests, attachments and call links do not even arrive.
 * - Every page or no answer (a list cut short would call a taken time free). Nothing is stored or logged here; the
 *   one Google client logs the operation's name and status only.
 */
import { companyTimeMs, type CalendarTodayReason } from '../../shared/core/calendar'
import { GOOGLE_SCOPE } from '../../shared/core/google'
import { isPrivateEventVisibility } from '../../shared/core/minutes'
import type { OtherCalendarRead, OtherCalendarReader, VisibleCalendarEvent } from '../ports/calendar'
import type { GoogleRequester } from './google-meetings'

/** Pages read at most (250 events each): more answers `unavailable`, never a list cut short. */
const MAX_PAGES = 8
const TITLE_MAX = 200
/** Google is asked a day more on each side: another zone's all-day event could fall outside a narrow ask. */
const ASK_MARGIN_MS = 86_400_000
const ID_MAX = 1024
/** What Google is asked to send: nothing else of an event arrives. */
const FIELDS = 'accessRole,nextPageToken,items(id,status,eventType,summary,start,end,transparency,visibility)'
/** The member's access roles that show an event's details (a title); anything else shows times only. */
const DETAIL_ROLES = new Set(['reader', 'writer', 'owner'])

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const dateOnly = (v: string | null): string | null => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)
const ZONED_INSTANT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * One Google event as the member may see it, null when it is not one to show (cancelled, a working-location marker,
 * outside [fromMs, toMs)), or `unreadable` when its times cannot be read (the whole read is then no answer).
 */
export function visibleEventOf(raw: unknown, details: boolean, fromMs: number, toMs: number, timeZone: string): VisibleCalendarEvent | null | 'unreadable' {
  if (!isObj(raw)) return 'unreadable'
  if (raw.status === 'cancelled' || raw.eventType === 'workingLocation') return null
  const allDay = (isObj(raw.start) && raw.start.date !== undefined) || (isObj(raw.end) && raw.end.date !== undefined)
  let start: number, end: number
  if (allDay) {
    const s = isObj(raw.start) ? dateOnly(str(raw.start.date)) : null
    const e = isObj(raw.end) ? dateOnly(str(raw.end.date)) : null
    if (!s || !e) return 'unreadable'
    start = companyTimeMs(`${s}T00:00`, timeZone)
    end = companyTimeMs(`${e}T00:00`, timeZone)
  } else {
    const s = isObj(raw.start) ? str(raw.start.dateTime) ?? '' : ''
    const e = isObj(raw.end) ? str(raw.end.dateTime) ?? '' : ''
    if (!ZONED_INSTANT_RE.test(s) || !ZONED_INSTANT_RE.test(e)) return 'unreadable'
    start = Date.parse(s)
    end = Date.parse(e)
  }
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return 'unreadable'
  start = Math.max(start, fromMs)
  end = Math.min(end, toMs)
  if (!(end > start)) return null
  const id = str(raw.id)
  const titled = details && !isPrivateEventVisibility(raw.visibility)
  return {
    id: id && id.length <= ID_MAX ? id : null,
    title: titled ? (str(raw.summary) ?? '').trim().slice(0, TITLE_MAX) : null,
    startMs: start,
    endMs: end,
    allDay,
    // An all-day event takes its days whatever it is shown as (a trip or a day off is often left "available").
    busy: allDay || raw.transparency !== 'transparent',
  } as VisibleCalendarEvent
}

/** `reasonOf`: Google's failure as the own calendar's reason (google-calendar.ts `calendarReasonOf`, which builds this reader). */
export function createGoogleOtherCalendars(deps: { request: GoogleRequester; reasonOf: (r: Extract<Awaited<ReturnType<GoogleRequester>>, { ok: false }>) => CalendarTodayReason }): OtherCalendarReader {
  return {
    async eventsOf(companyId, userId, calendar, fromMs, toMs, timeZone): Promise<OtherCalendarRead> {
      const events: VisibleCalendarEvent[] = []
      let details: boolean | null = null
      let pageToken: string | null = null
      for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) return { ok: false, reason: 'unavailable' }
        const r = await deps.request(companyId, userId, {
          api: 'calendar', method: 'GET', path: `/calendar/v3/calendars/${encodeURIComponent(calendar)}/events`,
          query: {
            // A day more on each side: Google picks all-day events by the calendar's own zone (cut to the span below).
            timeMin: new Date(fromMs - ASK_MARGIN_MS).toISOString(), timeMax: new Date(toMs + ASK_MARGIN_MS).toISOString(), singleEvents: 'true', orderBy: 'startTime',
            maxResults: '250', fields: FIELDS, ...(pageToken ? { pageToken } : {}),
          },
          scope: GOOGLE_SCOPE.calendarEventsReadonly, operation: 'calendar.events.list.other',
        })
        if (!r.ok) {
          // Google's refusal of this calendar is "not shown to this member": nothing of it goes further.
          if (r.kind === 'refused' && (r.status === 403 || r.status === 404 || r.status === 410)) return { ok: false, reason: 'not-visible' }
          return { ok: false, reason: deps.reasonOf(r) }
        }
        const body = isObj(r.json) ? r.json : {}
        const role = str(body.accessRole)
        if (role === 'none') return { ok: false, reason: 'not-visible' }
        // The first page's access decides; a later page that shows less narrows it (never widens).
        const pageDetails = role !== null && DETAIL_ROLES.has(role)
        details = details === null ? pageDetails : details && pageDetails
        if (!Array.isArray(body.items)) return { ok: false, reason: 'unavailable' }
        for (const item of body.items) {
          const e = visibleEventOf(item, details, fromMs, toMs, timeZone)
          if (e === 'unreadable') return { ok: false, reason: 'unavailable' }
          if (e) events.push(e)
        }
        if (body.nextPageToken !== undefined && body.nextPageToken !== null && !str(body.nextPageToken)) return { ok: false, reason: 'unavailable' }
        pageToken = str(body.nextPageToken)
        if (!pageToken) break
      }
      // A title read on an earlier page of a calendar that later showed times only is taken back.
      const shown = details ? events : events.map(e => (e.title === null ? e : { ...e, title: null } as VisibleCalendarEvent))
      return { ok: true, detail: details ? 'full' : 'free-busy', events: shown }
    },
  }
}
