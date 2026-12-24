// Meetings for their attendees (.claude/rules/minutes.md "Meetings for their attendees", owner
// decision 2026-11-04): the task list's 「議事録が届きました」 and the meeting card's buttons, with the
// member's session (it stays here). Ids, titles, times, counts and member names only — never
// minutes text. An older server without these routes answers nothing usable: no banner, no
// buttons (quietly; the card still shows as before).

import { RECORD_ID_RE } from '../../../../shared/core/records'
import type { RecordDetail } from '../../../../shared/types/records'
import type { MeetingArrival, MeetingArrivals, MeetingFindings, MeetingFindingsPress } from '../../../../shared/types/minutes'
import { isMeetingAutoReadMode, type MeetingAutoReadMode } from '../../../../shared/core/minutes'
import {
  MEETING_NO_ACCESS_TEXT, type MeetingAutoReadResult, MINUTES_ID_RE, MINUTES_OFFLINE_TEXT,
  type MeetingFindingsPressKind, type MeetingFindingsResult, type MeetingFindingsView, type MeetingAfterResult, MeetingArrivalsResult, type MeetingArrivalView, type MeetingCardStateResult, type InviteSet, type MeetingInviteChoicesResult, type MeetingInviteResult, type MeetingPressResult, type MinutesActionResult,
} from '../../../shared/minutes-app'
import { reviewOf } from '../../../shared/task-card'
import { safeLog, logLabel, type SafeLog } from '../../app-log'

export interface MeetingsDeps {
  baseUrl: () => string
  cookies: () => string[]
  /** ［AI に読ませる］ was accepted: the received minutes (the AI turn runner's queue) are read again now. */
  onReadRequested?: (companyId: string) => void
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  timeoutMs?: number
}

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
const MEMBER = /^[A-Za-z0-9_-]{1,100}$/
const BAD_INPUT = { success: false as const, error: '入力が正しくありません。' }
const STATUSES = new Set<MeetingArrival['status']>(['arrived', 'asked', 'reading', 'read', 'skipped', 'failed'])
/** A meeting record's state → its place in the reading (`received` is the AI's turn after ［AI に読ませる］). */
const STATUS_OF: Record<string, MeetingArrival['status']> = { arrived: 'arrived', received: 'asked', reading: 'reading', read: 'read', skipped: 'skipped', failed: 'failed' }

type Answer = { status: number; json: { data?: unknown; error?: unknown; code?: unknown; version?: unknown } | null } | null

/** A server sentence for the member (Japanese), else a plain fallback. */
function memberText(a: Answer, fallback: string): string {
  const error = a?.json?.error
  return typeof error === 'string' && /[぀-ヿ一-鿿]/.test(error) ? error.slice(0, 300) : fallback
}

/** One item of the server's answer, checked field by field (anything malformed is left out). */
function arrivalOf(x: unknown): MeetingArrival | null {
  const a = x as Partial<MeetingArrival> | null
  if (!a || typeof a.recordId !== 'string' || !MINUTES_ID_RE.test(a.recordId) || typeof a.title !== 'string' || typeof a.version !== 'number') return null
  if (!STATUSES.has(a.status as MeetingArrival['status'])) return null
  const by = a.by && typeof a.by.memberId === 'string' && typeof a.by.displayName === 'string' ? { memberId: a.by.memberId, displayName: a.by.displayName.slice(0, 100) } : null
  return {
    recordId: a.recordId, title: a.title.slice(0, 200), version: a.version,
    meetingAt: typeof a.meetingAt === 'string' ? a.meetingAt : null,
    status: a.status as MeetingArrival['status'],
    attendeeCount: typeof a.attendeeCount === 'number' && a.attendeeCount >= 0 ? a.attendeeCount : 0,
    by, byYou: a.byYou === true, series: a.series === true, autoSeries: a.autoSeries === true,
    // Absent from an older server: left absent, so the card keeps that server's two buttons.
    ...(a.seriesChoice === 'auto' || a.seriesChoice === 'off' || a.seriesChoice === null ? { seriesChoice: a.seriesChoice } : {}),
    ...(a.askedAutomatically === true ? { askedAutomatically: true } : {}),
    ...(a.byOrganiser === true ? { byOrganiser: true } : {}),
  }
}

/** The server's findings for this member (`me`; the words of what is hidden come only to the one who hid it), an erased statement left out; null when the answer is not of the shape. */
function findingsOf(data: unknown, me: string | null): MeetingFindingsView | null {
  const d = data as Partial<MeetingFindings> | undefined
  if (!d || !Array.isArray(d.items)) return null
  return {
    items: d.items.flatMap(f => (typeof f?.id === 'string' && typeof f.text === 'string'
      ? [{ id: f.id, text: f.text, quote: typeof f.quote === 'string' ? f.quote : null, saidBy: typeof f.saidBy?.name === 'string' ? f.saidBy.name : null }] : [])),
    hidden: Array.isArray(d.hidden)
      ? d.hidden.flatMap(h => (typeof h?.id === 'string' && typeof h.by === 'string' ? [{ id: h.id, mine: h.by === me || typeof h.text === 'string', by: h.by, text: typeof h.text === 'string' ? h.text : null }] : []))
      : null,
    version: typeof d.version === 'string' ? d.version : null,
  }
}

/** The server's 「届いた議事録を AI が自動で読む」, checked (anything else: nothing to show). */
function autoReadOf(a: Answer): MeetingAutoReadResult {
  const d = a?.json?.data as { mode?: unknown; chosen?: unknown } | undefined
  return a?.status === 200 && isMeetingAutoReadMode(d?.mode) && typeof d?.chosen === 'boolean'
    ? { success: true, setting: { mode: d.mode, chosen: d.chosen } }
    : { success: false, error: '' }
}

/** What the reading made, from the meeting's links: decisions not retracted, tasks from it but the review task. */
export function madeOf(detail: RecordDetail): { decisions: number; proposals: number } {
  let decisions = 0
  let proposals = 0
  for (const l of detail.links) {
    const r = l.record
    if (!r) continue
    if (r.type === 'decision' && r.state !== 'retracted') decisions++
    if (r.type === 'task' && r.fields.task_kind !== 'minutes_review' && r.state !== 'cancelled') proposals++
  }
  return { decisions, proposals }
}

export function createMeetingsApi(deps: MeetingsDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  /** `<company>:<meeting>@<version>` → what its reading made: a meeting's links change only with its version… */
  const madeCache = new Map<string, { decisions: number; proposals: number }>()
  let me: { cookies: string; id: string } | null = null

  async function request(url: string, method: 'GET' | 'POST' | 'PUT', body?: unknown): Promise<Answer> {
    const cookies = deps.cookies()
    if (cookies.length === 0) return null
    try {
      const res = await doFetch(url, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, json: await res.json().catch(() => null) as NonNullable<Answer>['json'] }
    } catch {
      return null
    }
  }
  const base = () => deps.baseUrl().replace(/\/+$/, '')
  const call = (companyId: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<Answer> =>
    base() ? request(`${base()}/api/companies/${encodeURIComponent(companyId)}${path}`, method, body) : Promise.resolve(null)
  const meetingPath = (id: string) => `/me/minutes/item/${encodeURIComponent(id)}`

  async function myId(): Promise<string | null> {
    const cookies = deps.cookies().join('; ')
    if (me && me.cookies === cookies) return me.id
    if (!base()) return null
    const a = await request(`${base()}/api/me`, 'GET')
    const id = (a?.json?.data as { id?: unknown } | undefined)?.id
    if (a?.status !== 200 || typeof id !== 'string') return null
    me = { cookies, id }
    return id
  }

  async function detailOf(companyId: string, id: string): Promise<RecordDetail | null> {
    const a = await call(companyId, 'GET', `/records/item/${encodeURIComponent(id)}`)
    const d = a?.status === 200 ? a.json?.data as RecordDetail | undefined : undefined
    return d?.record && Array.isArray(d.links) ? d : null
  }

  /**
   * The names of the 責任者 who cannot read this meeting's decisions (`decisionChecks`, decision version 6),
   * for 「〇〇さんはこの会議を見られません」: the members list is asked only when there is one.
   */
  async function namesOf(companyId: string, detail: RecordDetail): Promise<Record<string, string>> {
    const ids = new Set(Object.values(detail.decisionChecks ?? {}).flatMap(c => c.cannotRead))
    if (ids.size === 0) return {}
    const a = await call(companyId, 'GET', '/members')
    const out: Record<string, string> = {}
    for (const m of (a?.status === 200 && Array.isArray(a.json?.data) ? a.json.data : []) as Array<{ userId?: unknown; name?: unknown }>) {
      if (typeof m.userId === 'string' && ids.has(m.userId) && typeof m.name === 'string' && m.name.trim()) out[m.userId] = m.name.trim().slice(0, 100)
    }
    return out
  }

  /** The reading's outputs of a read meeting, looked up once per version. */
  async function made(companyId: string, item: MeetingArrival, detail?: RecordDetail | null): Promise<MeetingArrivalView['made']> {
    if (item.status !== 'read') return null
    const key = `${companyId}:${item.recordId}@${item.version}`
    const known = madeCache.get(key)
    if (known) return known
    const d = detail ?? await detailOf(companyId, item.recordId)
    if (!d) return null
    const counts = madeOf(d)
    madeCache.set(key, counts)
    return counts
  }

  async function arrivalsOf(companyId: string): Promise<MeetingArrival[] | null> {
    const a = await call(companyId, 'GET', '/me/minutes/arrivals')
    // An older server (404 without the route), records off, offline: no banner.
    if (a?.status !== 200) return null
    const items = (a.json?.data as Partial<MeetingArrivals> | undefined)?.items
    return Array.isArray(items) ? items.map(arrivalOf).filter((x): x is MeetingArrival => x !== null) : null
  }

  async function press(companyId: string, id: string, what: 'read-request' | 'skip', expectedVersion: number): Promise<MeetingPressResult> {
    if (!COMPANY.test(companyId) || !MINUTES_ID_RE.test(id) || !Number.isInteger(expectedVersion)) return BAD_INPUT
    const a = await call(companyId, 'POST', `${meetingPath(id)}/${what}`, { expectedVersion })
    if (!a) return { success: false, error: MINUTES_OFFLINE_TEXT }
    const version = (a.json?.data as { version?: unknown } | undefined)?.version
    if (a.status === 200 && typeof version === 'number') {
      if (what === 'read-request') deps.onReadRequested?.(companyId)
      return { success: true, version }
    }
    log.warn('[minutes] answered', { op: logLabel(what), status: a.status })
    if (a.json?.code === 'MINUTES_NO_ACCESS') return { success: false, error: MEETING_NO_ACCESS_TEXT, noAccess: true }
    return { success: false, error: memberText(a, `できませんでした（サーバーの応答 ${a.status}）。`) }
  }

  return {
    /** 「議事録が届きました」: the member's meetings of the last days, each read one with what it made. */
    async arrivals(companyId: string): Promise<MeetingArrivalsResult> {
      if (!COMPANY.test(companyId)) return { available: false, items: [] }
      const items = await arrivalsOf(companyId)
      if (!items) return { available: false, items: [] }
      return { available: true, items: await Promise.all(items.map(async item => ({ ...item, made: await made(companyId, item) }))) }
    },

    /** One meeting for its card: from the banner's answer when it is there, else from the record (older than the banner). */
    async meeting(companyId: string, id: string): Promise<MeetingCardStateResult> {
      if (!COMPANY.test(companyId) || !MINUTES_ID_RE.test(id)) return BAD_INPUT
      const [detail, items, mine, google] = await Promise.all([detailOf(companyId, id), arrivalsOf(companyId), myId(), call(companyId, 'GET', '/me/google')])
      if (!detail || detail.record.type !== 'meeting') return { success: false, error: MINUTES_OFFLINE_TEXT }
      // Without the banner's route (an older server) the card offers nothing new.
      if (!items) return { success: false, error: '' }
      const r = detail.record
      const listed = items.find(i => i.recordId === id)
      const status = STATUS_OF[r.state ?? '']
      if (!status) return { success: false, error: '' }
      const assignee = typeof r.fields.assignee === 'string' ? r.fields.assignee : null
      const at = r.fields.meeting_at
      // The record is read now: its state and version win over the banner's answer of a moment ago.
      const item: MeetingArrival = listed
        ? { ...listed, title: r.title || listed.title, version: r.version, status }
        : {
          recordId: r.id, title: r.title || '会議', version: r.version, meetingAt: typeof at === 'string' ? at : null, status,
          attendeeCount: 0, by: null, byYou: !!assignee && assignee === mine && status !== 'arrived' && status !== 'skipped', series: false, autoSeries: false,
        }
      return {
        success: true,
        meeting: { ...item, made: await made(companyId, item, detail) },
        review: status === 'read' && mine ? reviewOf(detail, mine, await namesOf(companyId, detail)) : null,
        ...(google?.status === 200 && ((google.json?.data as { renew?: unknown } | undefined)?.renew as unknown[] | undefined)?.includes('minutes') ? { renewGoogle: true as const } : {}),
      }
    },

    /** ［AI に読ませる］: the meeting becomes the AI's turn on this member's PC (the server checks their Google first). */
    requestReading: (companyId: string, id: string, expectedVersion: number) => press(companyId, id, 'read-request', expectedVersion),

    /** ［読まない］: nobody is asked again; the record stays (取り消す is the generic undo of that entry). */
    skip: (companyId: string, id: string, expectedVersion: number) => press(companyId, id, 'skip', expectedVersion),

    /** 「会議で分かったこと」: what the server shows this member. An older server and someone it does not show them to: nothing, quietly. */
    async findings(companyId: string, id: string): Promise<MeetingFindingsResult> {
      if (!COMPANY.test(companyId) || !MINUTES_ID_RE.test(id)) return BAD_INPUT
      const [a, mine] = await Promise.all([call(companyId, 'GET', `${meetingPath(id)}/findings`), myId()])
      if (a?.status === 403 || a?.status === 404) return { success: true, findings: null }
      const findings = a?.status === 200 ? findingsOf(a.json?.data, mine) : null
      return findings ? { success: true, findings } : { success: false, error: '会議で分かったことを読み込めませんでした。' }
    },

    /** Whether what follows a read meeting has not begun; `start`: ［もう一度］. A server without the question (404) has nothing to say. */
    async after(companyId: string, id: string, start: boolean): Promise<MeetingAfterResult> {
      if (!COMPANY.test(companyId) || !MINUTES_ID_RE.test(id)) return BAD_INPUT
      const a = await call(companyId, start ? 'POST' : 'GET', `/me/plugin-steps/meetings/${encodeURIComponent(id)}${start ? '/start' : ''}`)
      if (!a) return { success: false, error: MINUTES_OFFLINE_TEXT }
      const data = a.json?.data as { notStarted?: unknown; started?: unknown } | undefined
      if (a.status === 200 && typeof data?.notStarted === 'boolean') return { success: true, notStarted: data.notStarted, started: data.started === true }
      if (!start && a.status === 404) return { success: true, notStarted: false, started: false }
      log.warn('[minutes] after: answered', { status: a.status })
      return { success: false, error: memberText(a, 'できませんでした。少し待ってからもう一度お試しください。') }
    },

    /** ［隠す］［全部隠す］［元に戻す］, at the list shown; the server decides who may and answers the list after. */
    async pressFindings(companyId: string, id: string, press: MeetingFindingsPressKind, version: string, finding: string): Promise<MeetingFindingsResult> {
      if (!COMPANY.test(companyId) || !MINUTES_ID_RE.test(id)) return BAD_INPUT
      const [a, mine] = await Promise.all([call(companyId, 'POST', `${meetingPath(id)}/findings/${press}`, { version, finding } satisfies MeetingFindingsPress), myId()])
      if (!a) return { success: false, error: MINUTES_OFFLINE_TEXT }
      const findings = a.status === 200 ? findingsOf(a.json?.data, mine) : null
      if (findings) return { success: true, findings }
      log.warn('[minutes] findings: answered', { status: a.status })
      return { success: false, error: memberText(a, 'できませんでした。少し待ってからもう一度お試しください。'), ...(a.json?.code === 'FINDINGS_CHANGED' ? { changed: true as const } : {}) }
    },

    /**
     * 「この定例は次から自動で読む」 / 「読まない」 / 「設定に従う」 (null): the member's own choice for the
     * series. An older server answers 400 to null (its words are passed on).
     */
    async autoSeries(companyId: string, id: string, auto: boolean | null): Promise<MinutesActionResult> {
      if (!COMPANY.test(companyId) || !MINUTES_ID_RE.test(id) || (typeof auto !== 'boolean' && auto !== null)) return BAD_INPUT
      const a = await call(companyId, 'PUT', `${meetingPath(id)}/auto-series`, { auto })
      if (!a) return { success: false, error: MINUTES_OFFLINE_TEXT }
      if (a.status === 200) return { success: true }
      log.warn('[minutes] auto-series: answered', { status: a.status })
      return { success: false, error: memberText(a, `できませんでした（サーバーの応答 ${a.status}）。`) }
    },

    /** 「届いた議事録を AI が自動で読む」: the member's own setting (an older server: nothing, quietly). */
    async autoRead(companyId: string): Promise<MeetingAutoReadResult> {
      if (!COMPANY.test(companyId)) return { success: false, error: '' }
      return autoReadOf(await call(companyId, 'GET', '/me/minutes/auto-read'))
    },

    /** Changes the member's own setting; the server's answer is what holds now. */
    async setAutoRead(companyId: string, mode: MeetingAutoReadMode): Promise<MeetingAutoReadResult> {
      if (!COMPANY.test(companyId) || !isMeetingAutoReadMode(mode)) return BAD_INPUT
      const a = await call(companyId, 'PUT', '/me/minutes/auto-read', { mode })
      if (!a) return { success: false, error: MINUTES_OFFLINE_TEXT }
      const r = autoReadOf(a)
      if (r.success) return r
      log.warn('[minutes] auto-read: answered', { status: a.status })
      return { success: false, error: memberText(a, `変えられませんでした（サーバーの応答 ${a.status}）。`) }
    },

    /**
     * ［招待する］: members — and groups / departments, written as a place rule's subjects — added to a
     * members-only record's list (never undone; the server checks the caller is on it and who may add
     * a group or a department).
     */
    async invite(companyId: string, recordId: string, add: string[], expectedVersion: number, sets: InviteSet[] = []): Promise<MeetingInviteResult> {
      if (!COMPANY.test(companyId) || typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId) || !Number.isInteger(expectedVersion)) return BAD_INPUT
      if (!Array.isArray(add) || !add.every(m => typeof m === 'string' && MEMBER.test(m))) return BAD_INPUT
      if (!Array.isArray(sets) || !sets.every(s => s && (s.type === 'group' || s.type === 'department') && typeof s.id === 'string' && MEMBER.test(s.id))) return BAD_INPUT
      const people = [...new Set(add)]
      if (people.length + sets.length === 0 || people.length + sets.length > 200) return BAD_INPUT
      const subjects = [...people, ...sets.map(s => ({ subjectType: s.type, subjectId: s.id }))]
      const a = await call(companyId, 'POST', `/records/item/${encodeURIComponent(recordId)}/members`, { add: subjects, expectedVersion })
      if (!a) return { success: false, error: MINUTES_OFFLINE_TEXT }
      if (a.status === 200 || a.status === 201) {
        const data = a.json?.data as { added?: unknown; addedSets?: unknown } | undefined
        const added = Array.isArray(data?.added) ? data.added.filter((x): x is string => typeof x === 'string') : []
        const addedSets = Array.isArray(data?.addedSets)
          ? data.addedSets.filter((x): x is InviteSet => !!x && typeof x === 'object' && ((x as InviteSet).type === 'group' || (x as InviteSet).type === 'department') && typeof (x as InviteSet).id === 'string')
          : []
        return { success: true, added, addedSets }
      }
      log.warn('[minutes] invite: answered', { status: a.status })
      return { success: false, error: memberText(a, `招待できませんでした（サーバーの応答 ${a.status}）。`) }
    },

    /** What ［招待する］ may offer besides people (the server's answer, reshaped only). */
    async inviteChoices(companyId: string, recordId: string): Promise<MeetingInviteChoicesResult> {
      if (!COMPANY.test(companyId) || typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return BAD_INPUT
      const a = await call(companyId, 'GET', `/records/item/${encodeURIComponent(recordId)}/members/choices`)
      if (!a) return { success: false, error: MINUTES_OFFLINE_TEXT }
      if (a.status !== 200) {
        log.warn('[minutes] invite choices: answered', { status: a.status })
        return { success: false, error: memberText(a, `読み込めませんでした（サーバーの応答 ${a.status}）。`) }
      }
      const d = (a.json?.data ?? {}) as Record<string, unknown>
      const named = (v: unknown) => Array.isArray(v)
        ? v.filter((x): x is { id: string; name: string } => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string' && typeof (x as { name?: unknown }).name === 'string')
          .map(x => ({ id: x.id, name: x.name }))
        : []
      const listed = Array.isArray(d.listed)
        ? d.listed.filter((x): x is InviteSet & { name: string } => !!x && typeof x === 'object' && ((x as InviteSet).type === 'group' || (x as InviteSet).type === 'department')
          && typeof (x as InviteSet).id === 'string' && typeof (x as { name?: unknown }).name === 'string').map(x => ({ type: x.type, id: x.id, name: x.name }))
        : []
      return { success: true, maySets: d.maySets === true, groups: named(d.groups), departments: named(d.departments), listed }
    },
  }
}

export type MeetingsApi = ReturnType<typeof createMeetingsApi>
