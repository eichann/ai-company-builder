/**
 * Reading meetings from Google for the minutes (milestone 4 G7,
 * `.claude/rules/minutes.md`) — Google's side of the core role 会議の記録を読む
 * (`ports/meeting-records.ts`, `.claude/rules/connector-roles.md`): the member's calendar events in a window, the
 * Meet conference of an event, its smart notes and transcripts, and a
 * document's text and version. Every call goes through the one Google client
 * (`services/google-client.ts` `request`) with the member's own grant, so
 * every switch (operator stop, the company's Google off, the vault, the
 * grant, the scope) is checked from the next call.
 *
 * Nothing here is stored or logged: the callers keep opaque ids only, and
 * the text goes to the one route that hands it to the member's AI.
 */
import { CUT_END_LINE } from '../../shared/core/outside-text'
import { GOOGLE_SCOPE } from '../../shared/core/google'
import { isPrivateEventVisibility, MINUTES_TEXT_MAX } from '../../shared/core/minutes'
import { MeetingReadFailed as GoogleReadFailed, type MeetArtifactDoc, type MeetEvent, type MeetingAttendee, type MeetingRecordsReader } from '../ports/meeting-records'
import type { GoogleRequest, GoogleResult } from './google-client'
import { docsBodyText } from './google-docs-text'

export type GoogleRequester = (companyId: string, userId: string, req: GoogleRequest) => Promise<GoogleResult>

/** A Google call that did not give an answer we can use (the minutes map it to a refusal). */
export { MeetingReadFailed as GoogleReadFailed } from '../ports/meeting-records'
export type { MeetArtifactDoc, MeetEvent, MeetingAttendee } from '../ports/meeting-records'

const MAX_EVENT_PAGES = 4
const MEETING_CODE_RE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/
const ID_RE = /^[A-Za-z0-9_-]{1,200}$/
/**
 * A conference counts for an event when it started from this much before the event's start until
 * its end (a personal Meet link is reused by back-to-back meetings: a wide window would hand one
 * meeting's record to another).
 */
const CONFERENCE_EARLY_MS = 15 * 60 * 1000
const TRUNCATED = `\n${CUT_END_LINE}`
/** A long meeting's transcript entries are read 100 at a time, this many pages at most. */
const MAX_ENTRY_PAGES = 60
const MAX_PARTICIPANT_PAGES = 5
const UNKNOWN_SPEAKER = '参加者'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)

function eventOf(raw: unknown): MeetEvent | null {
  if (!isObj(raw) || raw.status === 'cancelled') return null
  const eventId = str(raw.id)
  const conf = isObj(raw.conferenceData) ? raw.conferenceData : null
  const code = conf ? str(conf.conferenceId) : null
  const isMeet = conf && isObj(conf.conferenceSolution) && isObj(conf.conferenceSolution.key) && conf.conferenceSolution.key.type === 'hangoutsMeet'
  const start = isObj(raw.start) ? str(raw.start.dateTime) : null
  const end = isObj(raw.end) ? str(raw.end.dateTime) : null
  if (!eventId || !ID_RE.test(eventId) || !code || !isMeet || !MEETING_CODE_RE.test(code) || !start || !end) return null
  const s = Date.parse(start)
  const e = Date.parse(end)
  if (Number.isNaN(s) || Number.isNaN(e)) return null
  const organizer = isObj(raw.organizer) ? str(raw.organizer.email)?.toLowerCase() ?? null : null
  const attendees: MeetingAttendee[] = []
  for (const a of Array.isArray(raw.attendees) ? raw.attendees : []) {
    if (!isObj(a) || typeof a.email !== 'string' || a.resource === true) continue
    attendees.push({
      email: a.email.toLowerCase(), name: str(a.displayName) ?? '', organizer: a.organizer === true || a.email.toLowerCase() === organizer,
      declined: a.responseStatus === 'declined', listed: true,
    })
  }
  if (organizer && !attendees.some(a => a.email === organizer)) attendees.push({ email: organizer, name: '', organizer: true, declined: false, listed: false })
  const series = str(raw.recurringEventId)
  return {
    eventId, title: (str(raw.summary) ?? '').trim(), start: new Date(s).toISOString(), end: new Date(e).toISOString(),
    meetingCode: code, organizer, attendees,
    private: isPrivateEventVisibility(raw.visibility),
    series: series && ID_RE.test(series) ? series : null,
  }
}

/** Docs' plain-text export: no byte-order mark, `\n` line ends, NFC. */
export function cleanExportText(text: string): string {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').normalize('NFC')
}

function cutToMax(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `${text.slice(0, Math.max(0, max - TRUNCATED.length)).trimEnd()}${TRUNCATED}`, truncated: true }
}

/**
 * What Drive says of copying this document: blocked for this member (the owner's setting, and it
 * applies to them: a writer may still download), free, or unknown (the answer lacks it).
 */
function copyRule(file: unknown): 'blocked' | 'free' | 'unknown' {
  if (!isObj(file) || typeof file.copyRequiresWriterPermission !== 'boolean') return 'unknown'
  if (!file.copyRequiresWriterPermission) return 'free'
  return isObj(file.capabilities) && file.capabilities.canDownload === true ? 'free' : 'blocked'
}

/** The Docs API did not answer in a way that ends the reading: no such scope, Google said no, or too big for one answer. */
function docsFallsBack(r: Extract<GoogleResult, { ok: false }>): boolean {
  return r.kind === 'refused' || r.reason === 'scope-not-granted' || r.reason === 'answer-too-large'
}

/** A participant's name in the meeting (signed in, anonymous or by phone), or null. */
function participantName(p: Record<string, unknown>): string | null {
  for (const kind of ['signedinUser', 'anonymousUser', 'phoneUser']) {
    const who = p[kind]
    const name = isObj(who) ? str(who.displayName) : null
    if (name) return name
  }
  return null
}

export function createGoogleMeetings(request: GoogleRequester): MeetingRecordsReader {
  async function call(companyId: string, userId: string, req: GoogleRequest): Promise<Extract<GoogleResult, { ok: true }>> {
    const r = await request(companyId, userId, req)
    if (!r.ok) throw new GoogleReadFailed(r)
    return r
  }

  /** One event of the member's calendar as it came; null when it is not there any more. */
  async function calendarEvent(companyId: string, userId: string, eventId: string): Promise<unknown> {
    if (!ID_RE.test(eventId)) return null
    const r = await request(companyId, userId, {
      api: 'calendar', method: 'GET', path: `/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`,
      scope: GOOGLE_SCOPE.calendarEventsReadonly, operation: 'calendar.events.get',
    })
    if (!r.ok && r.kind === 'refused' && (r.status === 404 || r.status === 410)) return null
    if (!r.ok) throw new GoogleReadFailed(r)
    return r.json
  }

  return {
    /** The member's events with a Meet conference in [from, to] (single events, by start time). */
    async meetEvents(companyId: string, userId: string, from: Date, to: Date): Promise<MeetEvent[]> {
      const out: MeetEvent[] = []
      let pageToken: string | null = null
      for (let page = 0; page < MAX_EVENT_PAGES; page++) {
        const r = await call(companyId, userId, {
          api: 'calendar', method: 'GET', path: '/calendar/v3/calendars/primary/events',
          query: {
            timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
            ...(pageToken ? { pageToken } : {}),
          },
          scope: GOOGLE_SCOPE.calendarEventsReadonly, operation: 'calendar.events.list',
        })
        const body = isObj(r.json) ? r.json : {}
        for (const item of Array.isArray(body.items) ? body.items : []) {
          const e = eventOf(item)
          if (e) out.push(e)
        }
        pageToken = str(body.nextPageToken)
        if (!pageToken) break
      }
      return out
    },

    /** One event of the member's calendar (null when it is not there any more). */
    async event(companyId: string, userId: string, eventId: string): Promise<MeetEvent | null> {
      return eventOf(await calendarEvent(companyId, userId, eventId))
    },

    async eventIsPrivate(companyId: string, userId: string, eventId: string): Promise<boolean> {
      const raw = await calendarEvent(companyId, userId, eventId)
      return isObj(raw) && isPrivateEventVisibility(raw.visibility)
    },

    /** The conference record of a Meet code that started near the event (null when none yet). */
    async conferenceFor(companyId: string, userId: string, event: MeetEvent): Promise<string | null> {
      const from = new Date(Date.parse(event.start) - CONFERENCE_EARLY_MS).toISOString()
      const to = new Date(Date.parse(event.end)).toISOString()
      const r = await call(companyId, userId, {
        api: 'meet', method: 'GET', path: '/v2/conferenceRecords',
        query: { filter: `space.meeting_code = "${event.meetingCode}" AND start_time >= "${from}" AND start_time <= "${to}"`, pageSize: '10' },
        scope: GOOGLE_SCOPE.meetReadonly, operation: 'meet.conferenceRecords.list',
      })
      const body = isObj(r.json) ? r.json : {}
      const records = (Array.isArray(body.conferenceRecords) ? body.conferenceRecords : [])
        .flatMap(c => {
          const name = isObj(c) ? str(c.name) : null
          const id = name?.startsWith('conferenceRecords/') ? name.slice('conferenceRecords/'.length) : null
          const at = isObj(c) ? Date.parse(str(c.startTime) ?? '') : NaN
          return id && ID_RE.test(id) && !Number.isNaN(at) ? [{ id, at }] : []
        })
        .sort((a, b) => Math.abs(a.at - Date.parse(event.start)) - Math.abs(b.at - Date.parse(event.start)))
      return records[0]?.id ?? null
    },

    /** The conference's smart notes and transcripts whose document is generated (notes first). */
    async documents(companyId: string, userId: string, conferenceId: string): Promise<MeetArtifactDoc[]> {
      if (!ID_RE.test(conferenceId)) return []
      const out: MeetArtifactDoc[] = []
      for (const [kind, plural] of [['notes', 'smartNotes'], ['transcript', 'transcripts']] as const) {
        const r = await call(companyId, userId, {
          api: 'meet', method: 'GET', path: `/v2/conferenceRecords/${encodeURIComponent(conferenceId)}/${plural}`, query: { pageSize: '10' },
          scope: GOOGLE_SCOPE.meetReadonly, operation: `meet.${plural}.list`,
        })
        const body = isObj(r.json) ? r.json : {}
        for (const a of Array.isArray(body[plural]) ? body[plural] as unknown[] : []) {
          if (!isObj(a) || a.state !== 'FILE_GENERATED' || !isObj(a.docsDestination)) continue
          const docId = str(a.docsDestination.document)
          if (docId && ID_RE.test(docId)) out.push({ kind, docId })
        }
      }
      return out
    },

    /** A document's version (Drive's `version`, a number as text). */
    async docVersion(companyId: string, userId: string, docId: string): Promise<string> {
      const r = await call(companyId, userId, {
        api: 'drive', method: 'GET', path: `/drive/v3/files/${encodeURIComponent(docId)}`, query: { fields: 'id,version' },
        scope: GOOGLE_SCOPE.driveMeetReadonly, operation: 'drive.files.get',
      })
      const v = isObj(r.json) ? r.json.version : null
      if (typeof v !== 'string' && typeof v !== 'number') throw new GoogleReadFailed({ ok: false, kind: 'unreadable', reason: 'unreadable' })
      return String(v)
    },

    /**
     * A document as plain text (BOM removed, `\n`, NFC), at most `max` characters with a notice:
     * by the Docs API when the member's grant has it, else by Drive's export. The Docs API does not
     * answer to a copy block as the export does, so it is used only once Drive says there is none,
     * and a blocked document is refused here as the export would (minutes.md "The text").
     */
    async docText(companyId: string, userId: string, docId: string, max = MINUTES_TEXT_MAX): Promise<{ text: string; truncated: boolean }> {
      const meta = await request(companyId, userId, {
        api: 'drive', method: 'GET', path: `/drive/v3/files/${encodeURIComponent(docId)}`, query: { fields: 'copyRequiresWriterPermission,capabilities(canDownload)' },
        scope: GOOGLE_SCOPE.driveMeetReadonly, operation: 'drive.files.get',
      })
      const copy = meta.ok ? copyRule(meta.json) : 'unknown'
      if (copy === 'blocked') throw new GoogleReadFailed({ ok: false, kind: 'refused', reason: 'refused', status: 403, googleReason: 'cannotDownloadFile' })
      if (copy === 'free') {
        const r = await request(companyId, userId, {
          api: 'docs', method: 'GET', path: `/v1/documents/${encodeURIComponent(docId)}`, query: { includeTabsContent: 'true' },
          scope: GOOGLE_SCOPE.documentsReadonly, operation: 'docs.documents.get',
        })
        if (r.ok) {
          const text = cleanExportText(docsBodyText(r.json))
          if (text.trim() !== '') return cutToMax(text, max)
        } else if (!docsFallsBack(r)) throw new GoogleReadFailed(r)
      }
      const r = await call(companyId, userId, {
        api: 'drive', method: 'GET', path: `/drive/v3/files/${encodeURIComponent(docId)}/export`, query: { mimeType: 'text/plain' },
        scope: GOOGLE_SCOPE.driveMeetReadonly, operation: 'drive.files.export',
      })
      const raw = r.text ?? (typeof r.json === 'string' || typeof r.json === 'number' ? String(r.json) : null)
      if (raw === null) throw new GoogleReadFailed({ ok: false, kind: 'unreadable', reason: 'unreadable' })
      return cutToMax(cleanExportText(raw), max)
    },

    /**
     * Meet's own transcript entries, under `meetings.space.readonly` (the grant's 予定と議事録を読む):
     * the words without Drive. Google keeps them 30 days after the conference and they may differ
     * slightly from the document. Names are best effort; reading stops once `max` is reached.
     */
    async transcriptText(companyId: string, userId: string, conferenceId: string, max = MINUTES_TEXT_MAX): Promise<{ text: string; truncated: boolean } | null> {
      if (!ID_RE.test(conferenceId)) return null
      const base = `/v2/conferenceRecords/${encodeURIComponent(conferenceId)}`
      const list = await call(companyId, userId, {
        api: 'meet', method: 'GET', path: `${base}/transcripts`, query: { pageSize: '10' },
        scope: GOOGLE_SCOPE.meetReadonly, operation: 'meet.transcripts.list',
      })
      const listed = isObj(list.json) && Array.isArray(list.json.transcripts) ? list.json.transcripts as unknown[] : []
      const ids = listed.flatMap(t => {
        const id = isObj(t) && t.state !== 'STARTED' ? str(t.name)?.split('/').pop() : null
        return id && ID_RE.test(id) ? [id] : []
      })
      if (ids.length === 0) return null

      const names = new Map<string, string>()
      let token: string | null = null
      for (let page = 0; page < MAX_PARTICIPANT_PAGES; page++) {
        const r = await request(companyId, userId, {
          api: 'meet', method: 'GET', path: `${base}/participants`, query: { pageSize: '100', ...(token ? { pageToken: token } : {}) },
          scope: GOOGLE_SCOPE.meetReadonly, operation: 'meet.participants.list',
        })
        if (!r.ok) break
        const body = isObj(r.json) ? r.json : {}
        for (const p of Array.isArray(body.participants) ? body.participants as unknown[] : []) {
          const key = isObj(p) ? str(p.name) : null
          const name = isObj(p) ? participantName(p) : null
          if (key && name) names.set(key, name)
        }
        token = str(body.nextPageToken)
        if (!token) break
      }

      const lines: string[] = []
      let size = 0
      let more = false
      for (const id of ids) {
        let pageToken: string | null = null
        for (let page = 0; page < MAX_ENTRY_PAGES && size <= max; page++) {
          const r = await call(companyId, userId, {
            api: 'meet', method: 'GET', path: `${base}/transcripts/${encodeURIComponent(id)}/entries`,
            query: { pageSize: '100', ...(pageToken ? { pageToken } : {}) },
            scope: GOOGLE_SCOPE.meetReadonly, operation: 'meet.transcripts.entries.list',
          })
          const body = isObj(r.json) ? r.json : {}
          for (const e of Array.isArray(body.transcriptEntries) ? body.transcriptEntries as unknown[] : []) {
            const said = isObj(e) ? str(e.text)?.trim() : null
            if (!said || !isObj(e)) continue
            const line = `${names.get(str(e.participant) ?? '') ?? UNKNOWN_SPEAKER}: ${said}`
            lines.push(line)
            size += line.length + 1
          }
          pageToken = str(body.nextPageToken)
          if (!pageToken) break
        }
        more ||= pageToken !== null
      }
      if (lines.length === 0) return null
      const got = cutToMax(cleanExportText(lines.join('\n')), max)
      return more && !got.truncated ? { text: `${got.text}${TRUNCATED}`, truncated: true } : got
    },
  }
}

export type GoogleMeetings = MeetingRecordsReader
