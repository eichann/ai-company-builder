/**
 * Google's side of 「今日の予定」 (stage 2 S7a, `.claude/rules/calendar.md`):
 * implements the provider-neutral `CalendarReader` port with the member's
 * own Google permission (the 予定と議事録を読む grant of milestone 4,
 * `calendar.events.readonly`). Everything Google-specific — the API path,
 * the event's shape, the Workspace domain, Google's refusals — stays in this
 * file, so the stage-3 role 「予定を読む」 replaces only this module.
 *
 * Every call goes through the one Google client (`google-client.ts`), so each
 * switch (operator stop, the company's Google off, the vault, the grant, the
 * scope) applies from the next call. Only `primary` — the signed-in member's
 * own calendar — is ever asked for; there is no parameter naming another one.
 * Nothing is stored or logged: titles and attendees are only passed through,
 * and attendee addresses never leave this module (a count and a flag do).
 */
import { companyNow, companyTimeMs, type CalendarTodayReason } from '../../shared/core/calendar'
import { GOOGLE_SCOPE, googleCompanyFeatureOn } from '../../shared/core/google'
import { isExternalAddress } from '../../shared/core/mail'
import { isPrivateEventVisibility } from '../../shared/core/minutes'
import type { CalendarNeighbour, CalendarRead, CalendarReadEvent, CalendarReader, CalendarWriteFailure, CalendarWriter } from '../ports/calendar'
import type { GoogleResult } from './google-client'
import type { GoogleRequester } from './google-meetings'

export interface GoogleCalendarDeps {
  request: GoogleRequester
  /** The company's Google Workspace domain (the G3 client's), null when none is set up. */
  internalDomain: (companyId: string) => string | null
}

const MAX_PAGES = 4
const TITLE_MAX = 200
const ID_MAX = 1024
/** Video-call links in an event's place (Zoom, Teams, Meet, Webex) count as online. */
const VIDEO_HOST_RE = /(^|[\s/.])(meet\.google\.com|([a-z0-9-]+\.)?zoom\.us|teams\.microsoft\.com|teams\.live\.com|([a-z0-9-]+\.)?webex\.com)\//i

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

/** Why a Google answer cannot give today's list, as the neutral reason. */
export function calendarReasonOf(r: Extract<GoogleResult, { ok: false }>): CalendarTodayReason {
  if (r.kind === 'not-sent') {
    if (['no-grant', 'grant-revoked', 'grant-stopped', 'scope-not-granted', 'feature-off', 'token-refused'].includes(r.reason)) return 'not-connected'
    if (['operator-stopped', 'not-configured', 'off', 'vault-off', 'not-member', 'practice-real-secret'].includes(r.reason)) return 'stopped'
  }
  if (r.kind === 'refused' && (r.status === 401 || r.status === 403)) return 'not-connected'
  return 'unavailable'
}

/** An all-day event's `YYYY-MM-DD`, else null. */
const dateOnly = (v: string | null): string | null => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)

/**
 * One Google event as the neutral shape, or null when it is not a meeting of the
 * member's window: cancelled, declined by the member, a working-location marker, or
 * outside [fromMs, toMs). All-day events are kept with `allDay`, spanning their own
 * days (local midnights in `timeZone`) cut to the window — for a one-day window,
 * exactly that day. Visibility private / confidential → `markedPrivate`.
 */
export function calendarEventOf(raw: unknown, domain: string | null, fromMs: number, toMs: number, timeZone: string): CalendarReadEvent | null {
  if (!isObj(raw) || raw.status === 'cancelled' || raw.eventType === 'workingLocation') return null
  const id = str(raw.id)
  if (!id || id.length > ID_MAX) return null
  const attendees = (Array.isArray(raw.attendees) ? raw.attendees : []).filter(isObj)
  if (attendees.some(a => a.self === true && a.responseStatus === 'declined')) return null

  let start: number, end: number, allDay = false
  const startDate = isObj(raw.start) ? dateOnly(str(raw.start.date)) : null
  if (startDate) {
    // An all-day event: its own days (end.date is the day after the last), as the company's
    // midnights, cut to the window.
    const endDate = isObj(raw.end) ? dateOnly(str(raw.end.date)) : null
    if (!endDate) return null
    allDay = true
    start = Math.max(fromMs, companyTimeMs(`${startDate}T00:00`, timeZone))
    end = Math.min(toMs, companyTimeMs(`${endDate}T00:00`, timeZone))
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null
  } else {
    start = Date.parse(isObj(raw.start) ? str(raw.start.dateTime) ?? '' : '')
    end = Date.parse(isObj(raw.end) ? str(raw.end.dateTime) ?? '' : '')
    if (Number.isNaN(start) || Number.isNaN(end) || end <= fromMs || start >= toMs) return null
  }

  const people = attendees.filter(a => a.resource !== true && typeof a.email === 'string')
  const organizer = isObj(raw.organizer) ? str(raw.organizer.email)?.toLowerCase() ?? null : null
  const emails = new Set(people.map(a => (a.email as string).toLowerCase()))
  // The organizer counts as invited when there is a guest list (a group calendar's address does not).
  if (organizer && emails.size > 0 && !organizer.endsWith('calendar.google.com')) emails.add(organizer)
  const conf = isObj(raw.conferenceData) ? raw.conferenceData : null
  const online = typeof raw.hangoutLink === 'string'
    || (conf !== null && Array.isArray(conf.entryPoints) && conf.entryPoints.some(e => isObj(e) && e.entryPointType === 'video'))
    || VIDEO_HOST_RE.test(str(raw.location) ?? '')
  return {
    id,
    title: (str(raw.summary) ?? '').trim().slice(0, TITLE_MAX),
    start: new Date(start).toISOString(),
    end: new Date(end).toISOString(),
    allDay,
    online,
    attendeeCount: emails.size,
    hasExternalAttendees: domain !== null && [...emails].some(e => isExternalAddress(e, [domain])),
    markedPrivate: isPrivateEventVisibility(raw.visibility),
  }
}

export function createGoogleCalendar(deps: GoogleCalendarDeps): CalendarReader {
  return {
    async eventsBetween(companyId, userId, fromMs, toMs, timeZone): Promise<CalendarRead> {
      const domain = deps.internalDomain(companyId)
      const events: CalendarReadEvent[] = []
      let pageToken: string | null = null
      for (let page = 0; page < MAX_PAGES; page++) {
        const r = await deps.request(companyId, userId, {
          api: 'calendar', method: 'GET', path: '/calendar/v3/calendars/primary/events',
          query: {
            timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString(),
            singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
            ...(pageToken ? { pageToken } : {}),
          },
          scope: GOOGLE_SCOPE.calendarEventsReadonly, operation: 'calendar.events.list',
        })
        if (!r.ok) return { ok: false, reason: calendarReasonOf(r) }
        const body = isObj(r.json) ? r.json : {}
        for (const item of Array.isArray(body.items) ? body.items : []) {
          const e = calendarEventOf(item, domain, fromMs, toMs, timeZone)
          if (e) events.push(e)
        }
        pageToken = str(body.nextPageToken)
        if (!pageToken) break
      }
      return { ok: true, events }
    },
  }
}

/** Why a calendar write did not happen, as the neutral failure (a lost answer stays `unknown`: the id makes a retry safe). */
export function calendarWriteFailureOf(r: Extract<GoogleResult, { ok: false }>): CalendarWriteFailure {
  if (r.kind === 'unknown') return 'unknown'
  const reason = calendarReasonOf(r)
  return reason === 'not-connected' ? 'not-allowed' : reason === 'stopped' ? 'stopped' : 'unavailable'
}

/** The calendar's own date-time for a company-time instant (`2026-12-23T10:00:00` in `Asia/Tokyo`). */
const zonedDateTime = (ms: number, timeZone: string) => ({ dateTime: `${companyNow(ms, timeZone)}:00`, timeZone })

/**
 * Whether the member's grant can put an event on their calendar, without a call (the inbox's gate: no AI turn is
 * spent on a reply's time for someone who has not allowed it): the company's client on with 予定と議事録を読む on, the grant active with `calendar.events`, the
 * 予定と議事録を読む feature not turned off by them. The client checks every switch again on the call itself.
 */
export function googleCalendarWritable(
  client: (Parameters<typeof googleCompanyFeatureOn>[1] & { enabled: boolean }) | null,
  grant: { status: string; scopes: readonly string[]; featuresOff: readonly string[] } | null,
): boolean {
  return !!client && client.enabled && googleCompanyFeatureOn('minutes', client)
    && !!grant && grant.status === 'active' && grant.scopes.includes(GOOGLE_SCOPE.calendarEvents) && !grant.featuresOff.includes('minutes')
}

/** Pages of a slot's neighbours read at most (250 each): more answers `unavailable`. */
const AROUND_MAX_PAGES = 4

/**
 * Google's side of 予定を入れる (owner decision 2026-12-16): one event on `primary` with ACB's own id, no guest,
 * `sendUpdates=none` — the one Google client refuses any other shape (`calendarCallAllowed`). The slot's
 * neighbours are read with the read permission like 「今日の予定」; the counterpart's addresses are compared here
 * and never leave this module.
 */
export function createGoogleCalendarWriter(deps: Pick<GoogleCalendarDeps, 'request'>): CalendarWriter {
  return {
    async create(companyId, userId, draft) {
      const r = await deps.request(companyId, userId, {
        api: 'calendar', method: 'POST', path: '/calendar/v3/calendars/primary/events', query: { sendUpdates: 'none' },
        body: {
          id: draft.eventId, summary: draft.title, description: draft.description,
          start: zonedDateTime(draft.startMs, draft.timeZone), end: zonedDateTime(draft.endMs, draft.timeZone),
          visibility: 'private',
        },
        scope: GOOGLE_SCOPE.calendarEvents, operation: 'calendar.events.insert',
      })
      if (r.ok) return { ok: true, outcome: 'created' }
      if (!(r.kind === 'refused' && r.status === 409)) return { ok: false, reason: calendarWriteFailureOf(r) }
      // The id was used before — never a second event. Is it there (an earlier try whose answer was lost), or deleted since?
      const found = await deps.request(companyId, userId, {
        api: 'calendar', method: 'GET', path: `/calendar/v3/calendars/primary/events/${draft.eventId}`,
        scope: GOOGLE_SCOPE.calendarEventsReadonly, operation: 'calendar.events.get',
      })
      if (!found.ok) return found.kind === 'refused' && (found.status === 404 || found.status === 410) ? { ok: true, outcome: 'gone' } : { ok: false, reason: calendarWriteFailureOf(found) }
      return { ok: true, outcome: isObj(found.json) && found.json.status !== 'cancelled' ? 'already' : 'gone' }
    },
    async remove(companyId, userId, eventId) {
      const r = await deps.request(companyId, userId, {
        api: 'calendar', method: 'DELETE', path: `/calendar/v3/calendars/primary/events/${eventId}`, query: { sendUpdates: 'none' },
        scope: GOOGLE_SCOPE.calendarEvents, operation: 'calendar.events.delete',
      })
      if (r.ok) return { ok: true, outcome: 'removed' }
      if (r.kind === 'refused' && (r.status === 404 || r.status === 410)) return { ok: true, outcome: 'gone' }
      return { ok: false, reason: calendarWriteFailureOf(r) }
    },
    async around(companyId, userId, fromMs, toMs, addresses) {
      const listed = addresses.map(a => a.trim().toLowerCase()).filter(Boolean)
      // `@domain` names everyone of that company (an assistant sending the invitation); else a whole address.
      const domains = listed.filter(a => a.startsWith('@'))
      const exact = new Set(listed.filter(a => !a.startsWith('@')))
      const wanted = { has: (email: string) => exact.has(email) || domains.some(d => email.endsWith(d)) }
      const items: unknown[] = []
      let pageToken: string | null = null
      for (let page = 0; ; page++) {
        // Every page, or no answer: a list cut short could miss their invitation.
        if (page >= AROUND_MAX_PAGES) return { ok: false, reason: 'unavailable' }
        const r = await deps.request(companyId, userId, {
          api: 'calendar', method: 'GET', path: '/calendar/v3/calendars/primary/events',
          query: {
            timeMin: new Date(fromMs).toISOString(), timeMax: new Date(toMs).toISOString(), singleEvents: 'true', maxResults: '250',
            ...(pageToken ? { pageToken } : {}),
          },
          scope: GOOGLE_SCOPE.calendarEventsReadonly, operation: 'calendar.events.list',
        })
        if (!r.ok) return { ok: false, reason: calendarWriteFailureOf(r) }
        const body = isObj(r.json) ? r.json : {}
        // An answer that does not read is no answer: an empty list would miss their invitation.
        if (!Array.isArray(body.items)) return { ok: false, reason: 'unavailable' }
        items.push(...body.items)
        pageToken = str(body.nextPageToken)
        if (!pageToken) break
      }
      const events: CalendarNeighbour[] = []
      for (const raw of items) {
        if (!isObj(raw) || raw.status === 'cancelled') continue
        const id = str(raw.id)
        if (!id || id.length > ID_MAX) continue
        const attendees = (Array.isArray(raw.attendees) ? raw.attendees : []).filter(isObj)
        if (attendees.some(a => a.self === true && a.responseStatus === 'declined')) continue
        const organizer = isObj(raw.organizer) ? str(raw.organizer.email)?.toLowerCase() ?? null : null
        const people = attendees.filter(a => a.resource !== true && typeof a.email === 'string').map(a => (a.email as string).toLowerCase())
        events.push({
          id,
          withAddress: (organizer !== null && wanted.has(organizer)) || people.some(p => wanted.has(p)),
          attendeeCount: new Set(people).size,
        })
      }
      return { ok: true, events }
    },
  }
}
