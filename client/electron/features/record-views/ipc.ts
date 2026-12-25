// What the app shows of records (milestone 5 U8, records.md "The app's views"), read with
// the member's session (it stays here):
//   recordViews:search   検索: records whose title or summary holds the words
//   recordViews:card     the read-only card a record opens in (fields, 経緯, つながっているもの);
//                        opening it also tells the server (POST …/opened), which keeps the first
//                        opening of the turn when the record waits for this member (records.md
//                        "Whose turn it was") — nothing is shown or kept here
//   recordViews:forFile  「つながっているもの」 of an open file
//   recordViews:topics   the やること / 案件 the member's AI consultations are about (title and kind
//                        only, for 「AIへの相談」); a plain read — never tells the server it was opened;
//                        one POST /records/topics for them all (an older server: one read per record)
//   recordViews:lineage  「同じ件」: the record's origin lineage (record-lineage.ts), each read a plain read — for
//                        ［この件を相談する］ finding the consultation of the 件
//   recordViews:find     探す: records found by words, with department, mine, 案件 and summaries
//   recordViews:findHome 探す with nothing typed: the member's unfinished 案件, this week's meetings
// The server answers only what the member may read (counts included); nothing is added here.

import { featuresFrom, type CompanyFeatures } from '../../../../shared/core/features'
import { recordTypeViewOnly, retirementOf, typeRetirementsFrom, type TypeRetirements } from '../../../../shared/core/type-retirement'
import type { TypeDefinition } from '../../../../shared/core/record-types'
import type { LedgerEntry } from '../../../../shared/core/record-ledger'
import { fileLinkPath, RECORD_ID_RE } from '../../../../shared/core/records'
import { MAX_RECORD_TOPIC_IDS, type RecordDetail, type RecordFindHome, type RecordFindResult, type RecordQueryResult, type RecordSummary, type RecordTopic, type RecordTypeView } from '../../../../shared/types/records'
import {
  cardFields, findHitView, historyEntries, historyLines, linkedPathOf, linkedPaths, makePrivateOfferOf, participantsOf, RECORD_VIEWS_OFFLINE_TEXT, removableOf, summaryView, waitsToBeSent,
  type FindHomeResult, type FindResult, type RecordCardLink, type RecordCardResult, type RecordCardView, type RecordListResult,
} from '../../../shared/record-views'
import { bundleActionsOf, bundleDetailOf, DETAIL_FIELDS, incomingHandle, recordDetailOf } from '../../../shared/record-details'
import { siteStateRows } from '../../../shared/seen-on-site'
import { linkedDriveFileOf } from '../../../shared/drive-links'
import { appLinkConnectorOf } from '../../../../shared/core/builtin-connectors'
import { PRIVATE_SCOPE_ID_RE, type MyPrivateFolder, type PrivateFolderMember } from '../../../shared/private-folder-ui'
import type { AiRunView } from '../../../../shared/types/ai-runs'
import type { ViewersAnswer, ViewersLabel } from '../../../../shared/types/viewers'
import type { IpcRegistrar } from '../../ipc/registrar'
import { originLineage, type RecordLineage } from '../../../shared/record-lineage'
import { APP_UPDATE_REQUIRED_STATUS } from '../../../../shared/core/client-version'
import { consultationTopicFrom, consultationTopicOf, MAX_TOPIC_IDS, type ConsultationTopic, type ConsultationTopicsResult } from '../../../shared/consultation-topics'
import { implementsInterface } from '../../../../shared/core/record-types'
import { safeLog, type SafeLog } from '../../app-log'

export interface RecordViewsDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<SafeLog, 'warn'>
  timeoutMs?: number
  /** The clock of the workspace ids kept for app links (tests move it). */
  now?: () => number
}

/**
 * How long a member's workspace id for a connector's app links is kept (owner FB 2026-12-02 follow-up: not one read
 * of the declared place per 来た連絡 opened). Bounded staleness, chosen: for up to this long after an admin turns the
 * connector off or registers another workspace, a card may still offer the app link — opening the app only, with
 * 「ブラウザで開く」 beside it — never another company's (the key is the company and the session).
 */
export const APP_LINK_SPACE_TTL_MS = 10 * 60_000

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/
const BAD_INPUT = { success: false as const, offline: false, error: '入力が正しくありません。' }

type Answer = { status: number; json: { data?: unknown; error?: unknown; code?: unknown } | null } | null

export function createRecordViewsApi(deps: RecordViewsDeps) {
  const doFetch = deps.fetch ?? fetch
  const log = deps.log ?? safeLog
  let me: { cookies: string; id: string } | null = null
  // The workspace ids read for app links: one server and session at a time (another sign-in clears them), per
  // company and declared place; only a 200 answer is kept, and an older read never replaces a newer one.
  let spaceScope = ''
  let spaceReads = 0
  const spaces = new Map<string, { at: number; read: number; value: string | null }>()

  async function call(companyId: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return null
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000),
        headers: { Cookie: cookies.join('; '), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      return { status: res.status, json: await res.json().catch(() => null) as NonNullable<Answer>['json'] }
    } catch {
      log.warn('[record-views] the server could not be reached')
      return null
    }
  }

  const disabled = (a: NonNullable<Answer>) => a.status === 404 && a.json?.code === 'RECORDS_DISABLED'
  const failure = (a: Answer) => ({
    success: false as const, offline: a === null || a.status >= 500,
    error: a === null || a.status >= 500 ? RECORD_VIEWS_OFFLINE_TEXT : '表示できませんでした。',
  })

  /**
   * The type definitions in force, the company's 「使う機能」 and the types a migration keeps 「見るだけ」, with why
   * (records.md "Retired types"); an older server sends neither = everything on, nothing closed.
   */
  async function typesAnswer(companyId: string): Promise<{ defs: Map<string, TypeDefinition>; features: CompanyFeatures; retired: TypeRetirements }> {
    const a = await call(companyId, 'GET', '/records/types')
    const data = a?.status === 200 ? (a.json?.data as { types?: RecordTypeView[]; features?: unknown; retiredTypes?: unknown } | undefined) : undefined
    return {
      defs: new Map((data?.types ?? []).map(t => [t.definition.name, t.definition])),
      features: featuresFrom(data?.features), retired: typeRetirementsFrom(data?.retiredTypes),
    }
  }
  /**
   * The member's workspace id for a 来た連絡 whose connector opens messages in its own desktop app (the connector's
   * declaration says where to read it); none — another record, an older server, a failure — leaves the web link.
   */
  async function appLinkSpaces(companyId: string, record: RecordDetail['record']): Promise<Record<string, string>> {
    const c = record.type === 'interaction' ? appLinkConnectorOf(record.fields.source_ref) : null
    if (!c) return {}
    const scopeNow = () => `${deps.baseUrl()}\n${deps.cookies().join('; ')}`
    const scope = scopeNow()
    if (scope !== spaceScope) { spaces.clear(); spaceScope = scope }
    const key = `${companyId}\n${c.appLink.space.path}\n${c.appLink.space.field}`
    const at = (deps.now ?? Date.now)()
    const kept = spaces.get(key)
    if (kept && at - kept.at >= 0 && at - kept.at < APP_LINK_SPACE_TTL_MS) return kept.value === null ? {} : { [c.id]: kept.value }
    const read = ++spaceReads
    const a = await call(companyId, 'GET', c.appLink.space.path)
    const v = a?.status === 200 ? (a.json?.data as Record<string, unknown> | undefined)?.[c.appLink.space.field] : undefined
    const value = typeof v === 'string' ? v : null
    // Kept only while the same session asks, and only over an older read (a late answer never undoes a newer one).
    if (a?.status === 200 && scopeNow() === spaceScope && spaceScope === scope && (spaces.get(key)?.read ?? 0) < read) spaces.set(key, { at, read, value })
    return value === null ? {} : { [c.id]: value }
  }

  async function types(companyId: string): Promise<Map<string, TypeDefinition>> {
    return (await typesAnswer(companyId)).defs
  }

  async function list(companyId: string, query: Record<string, unknown>): Promise<RecordListResult> {
    const [a, defs] = await Promise.all([call(companyId, 'POST', '/records/query', { ...query, limit: 100 }), types(companyId)])
    if (a && disabled(a)) return { success: true, available: false, total: 0, records: [] }
    if (a?.status !== 200) return failure(a)
    const result = a.json?.data as RecordQueryResult
    // 「続きあり」 from the server's scan budget is carried to the screen (PARTIAL_RESULTS_NOTE).
    return { success: true, available: true, total: result.total, records: result.records.map(r => summaryView(r, defs.get(r.type))), ...(result.more === true ? { more: true as const } : {}) }
  }

  /**
   * `POST /records/topics` (one request per MAX_RECORD_TOPIC_IDS ids): each id's record and 案件, null
   * where the single read answers not found. Known by its answer, not by a version: `older` — a server
   * without the route (any other 4xx but 401, so the single reads still decide) — falls back to one read per record.
   * An id whose answer is missing or malformed is left out (asked again later).
   */
  async function topicsInOneRead(companyId: string, ids: string[]): Promise<
    | { kind: 'answered'; topics: Record<string, RecordTopic | null> }
    | { kind: 'unreachable'; answer: Answer }
    | { kind: 'older' }
  > {
    const topics: Record<string, RecordTopic | null> = {}
    for (let i = 0; i < ids.length; i += MAX_RECORD_TOPIC_IDS) {
      const asked = ids.slice(i, i + MAX_RECORD_TOPIC_IDS)
      const a = await call(companyId, 'POST', '/records/topics', { ids: asked })
      // Signed out, or this app too old for the server (426): one read per record would only be refused 200 times.
      if (a === null || a.status >= 500 || a.status === 401 || a.status === APP_UPDATE_REQUIRED_STATUS) return { kind: 'unreachable', answer: a }
      // Records turned off: nothing to show for any of them (the single read's answer too).
      if (disabled(a)) { for (const id of asked) topics[id] = null; continue }
      const got = a.status === 200 ? (a.json?.data as { topics?: unknown } | undefined)?.topics : undefined
      if (typeof got !== 'object' || got === null) return { kind: 'older' }
      for (const id of asked) {
        const t = (got as Record<string, unknown>)[id] as RecordTopic | null | undefined
        if (t === null) topics[id] = null
        else if (t && typeof t === 'object' && t.record?.id === id) topics[id] = { record: t.record, bundle: t.bundle && typeof t.bundle === 'object' ? t.bundle : null }
      }
    }
    return { kind: 'answered', topics }
  }

  return {
    search(companyId: string, text: string): Promise<RecordListResult> | RecordListResult {
      const t = typeof text === 'string' ? text.normalize('NFC').trim() : ''
      if (!COMPANY.test(companyId) || t.length === 0 || t.length > 100) return BAD_INPUT
      return list(companyId, { text: t })
    },

    async find(companyId: string, text: string, today: string): Promise<FindResult> {
      const t = typeof text === 'string' ? text.normalize('NFC').trim() : ''
      if (!COMPANY.test(companyId) || t.length === 0 || t.length > 100 || typeof today !== 'string' || !DAY.test(today)) return BAD_INPUT
      const [a, defs] = await Promise.all([call(companyId, 'POST', '/records/find', { text: t, today }), types(companyId)])
      if (a && disabled(a)) return { success: true, available: false, total: 0, hits: [], hubs: [] }
      if (a?.status !== 200) return failure(a)
      const r = a.json?.data as RecordFindResult
      return { success: true, available: true, total: r.total, hits: r.hits.map(h => findHitView(h, defs.get(h.record.type))), hubs: r.hubs, ...(r.more === true ? { more: true as const } : {}) }
    },

    async findHome(companyId: string, today: string, from: string, to: string): Promise<FindHomeResult> {
      if (!COMPANY.test(companyId) || ![today, from, to].every(d => typeof d === 'string' && DAY.test(d))) return BAD_INPUT
      const [a, defs] = await Promise.all([call(companyId, 'POST', '/records/find-home', { today, from, to }), types(companyId)])
      if (a && disabled(a)) return { success: true, available: false, bundles: [], meetings: [] }
      if (a?.status !== 200) return failure(a)
      const r = a.json?.data as RecordFindHome
      return {
        success: true, available: true,
        bundles: r.bundles.map(b => ({ ...findHitView(b, defs.get(b.record.type)), hub: b.hub })),
        meetings: r.meetings.map(h => findHitView(h, defs.get(h.record.type))),
      }
    },

    forFile(companyId: string, companyPath: string): Promise<RecordListResult> | RecordListResult {
      const p = typeof companyPath === 'string' ? fileLinkPath(companyPath) : null
      if (!COMPANY.test(companyId) || !p) return BAD_INPUT
      return list(companyId, { linkedToFile: p })
    },

    async topics(companyId: string, recordIds: string[]): Promise<ConsultationTopicsResult> {
      if (!COMPANY.test(companyId) || !Array.isArray(recordIds)) return BAD_INPUT
      const ids = [...new Set(recordIds.filter(id => typeof id === 'string' && RECORD_ID_RE.test(id)))].slice(0, MAX_TOPIC_IDS)
      if (ids.length === 0) return { success: true, topics: {} }
      const [batched, defs] = await Promise.all([topicsInOneRead(companyId, ids), types(companyId)])
      if (batched.kind === 'answered') {
        const topics: Record<string, ConsultationTopic | null> = {}
        for (const [id, t] of Object.entries(batched.topics)) topics[id] = t ? consultationTopicFrom(t, defs) : null
        return { success: true, topics }
      }
      if (batched.kind === 'unreachable') return failure(batched.answer)
      // An older server (no batched read): each record read on its own, a few at a time.
      const topics: Record<string, ConsultationTopic | null> = {}
      let unreachable: Answer | undefined
      for (let i = 0; i < ids.length; i += 6) {
        await Promise.all(ids.slice(i, i + 6).map(async id => {
          const a = await call(companyId, 'GET', `/records/item/${encodeURIComponent(id)}`)
          if (a?.status === 200) topics[id] = consultationTopicOf(a.json?.data as RecordDetail, defs)
          // Not found, not allowed and records turned off are the same to the member: nothing to show.
          else if (a && (a.status === 404 || a.status === 403)) topics[id] = null
          else unreachable = a
        }))
      }
      if (unreachable !== undefined && Object.keys(topics).length === 0) return failure(unreachable)
      return { success: true, topics }
    },

    /** 「同じ件」 (memo 62): the origin lineage as the member may read it now; an unreadable start → no ids. */
    async lineage(companyId: string, recordId: string): Promise<RecordLineage> {
      if (!COMPANY.test(companyId) || typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return { ids: [], complete: true }
      return originLineage(recordId, async id => {
        const a = await call(companyId, 'GET', `/records/item/${encodeURIComponent(id)}`)
        if (a?.status === 200) return a.json?.data as RecordDetail
        if (a && (a.status === 404 || a.status === 403)) return null
        throw new Error('unreachable')
      })
    },

    async card(companyId: string, recordId: string): Promise<RecordCardResult> {
      if (!COMPANY.test(companyId) || typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return BAD_INPUT
      const id = encodeURIComponent(recordId)
      const [item, history, { defs, features, retired }, members, runs, me, viewers] = await Promise.all([
        call(companyId, 'GET', `/records/item/${id}`),
        call(companyId, 'GET', `/records/item/${id}/history`),
        typesAnswer(companyId),
        memberNames(companyId),
        call(companyId, 'GET', '/ai-runs'),
        myId(),
        call(companyId, 'POST', '/viewers', { records: [recordId] }),
      ])
      if (item?.status === 404) return { success: false, offline: false, notFound: true, error: '見つかりません。消されたか、見られないものです。' }
      if (item?.status !== 200) return failure(item)
      // Not awaited: the card never waits for it, and a failure changes nothing on screen.
      void call(companyId, 'POST', `/records/item/${id}/opened`, {})
      const detail = item.json?.data as RecordDetail
      const def = defs.get(detail.record.type)
      const entries = history?.status === 200 ? (history.json?.data as { entries?: LedgerEntry[] } | undefined)?.entries ?? [] : []
      // 「〇人はこのファイルを開けません」: a count per linked path (never who), when the server says.
      const paths = linkedPaths(detail.links)
      const gaps = paths.length > 0 ? await call(companyId, 'POST', '/viewers', { linked: { record: recordId, paths } }) : null
      const cannotOpen = gaps?.status === 200 ? (gaps.json?.data as { cannotOpen?: unknown } | undefined)?.cannotOpen : undefined
      // Drive files (records.md "Drive and PC file links"): their own list, never a path row; a PC file is not on this card.
      const driveFiles = detail.links.flatMap(l => { const d = linkedDriveFileOf(l); return d ? [d] : [] })
      const links: RecordCardLink[] = detail.links.filter(l => !l.drive && !l.local).map(l => {
        // Only this record's own link names say something; another record's link to it says nothing more than its kind.
        const label = l.direction === 'out' ? def?.links[l.name]?.label ?? l.name : ''
        const removable = removableOf(detail.record, l)
        return l.record
          ? { label, record: { ...summaryView(l.record, defs.get(l.record.type)), ...(waitsToBeSent(l.record, me) ? { toSend: true as const } : {}) }, ...(l.direction === 'out' && l.name === 'bundle' ? { bundle: true as const } : {}), ...(l.direction === 'out' && l.name === 'counterpart' ? { counterpart: true as const } : {}), recordVersion: l.record.version, ...(removable ? { removable } : {}) }
          : { label, ...linkedPathOf({ ...l, path: l.path as string }, cannotOpen) }
      })
      const isBundle = implementsInterface(def, 'bundle')
      // 「見るだけ」: its feature off, or its type retired by a migration — nothing to press (the server refuses any change).
      const viewOnly = recordTypeViewOnly(detail.record.type, features, retired)
      const retirement = retirementOf(detail.record.type, retired)
      // ［Google Drive のファイルをつなぐ］ on a 案件・プロジェクト whose type has exactly one file link (the server takes
      // it without a link name), its feature on (owner decision 2026-11-13).
      const driveLink = isBundle && !viewOnly && Object.values(def?.links ?? {}).filter(l => l.target === 'file').length === 1
      // A 非公開 案件: only a well-formed scope id and a company path (an older server sends none).
      const pf = detail.privateFolder
      const own = isBundle && pf && typeof pf.scopeId === 'string' && PRIVATE_SCOPE_ID_RE.test(pf.scopeId) && typeof pf.path === 'string' && fileLinkPath(pf.path)
        ? { scopeId: pf.scopeId, path: pf.path } : null
      // 「非公開にする」 (records.md "Making a 案件・プロジェクト private"): asked only for a public 案件 the member may
      // still act on; the server answers only who may make it private (anyone else: nothing offered).
      const plan = isBundle && !own && !viewOnly
        ? await call(companyId, 'GET', `/records/item/${id}/make-private`) : null
      const makePrivate = plan?.status === 200 ? makePrivateOfferOf(plan.json?.data, members) : null
      // A 案件・プロジェクト's own buttons (owner FB #30): from its type and the member's place in it.
      const bundleActions = isBundle ? bundleActionsOf(def, detail.record.state, detail.record.fields, me, members) : null
      const detailView = isBundle
        ? { ...bundleDetailOf(detail.record, detail.links.flatMap(l => (l.record ? [l.record] : [])), me, members), ...(bundleActions ? { actions: bundleActions } : {}) }
        : recordDetailOf(detail.record, members, me, def, await appLinkSpaces(companyId, detail.record))
      const shownElsewhere = DETAIL_FIELDS[isBundle ? 'bundle' : detail.record.type]
      const runList = runs?.status === 200 ? (runs.json?.data as { runs?: AiRunView[] } | undefined)?.runs ?? [] : []
      // A 届いた message of the member's own the AI does not work on now: ［対応済みにする］ (`incomingHandle`).
      const view = detailView?.kind === 'incoming' && incomingHandle(detail.record, me, runList, (deps.now ?? Date.now)()) ? { ...detailView, handle: true as const } : detailView
      const sites = viewOnly || detail.record.fromOldConnection ? [] : siteStateRows(detail.record, def)
      const rest = shownElsewhere ? { ...detail.record, fields: Object.fromEntries(Object.entries(detail.record.fields).filter(([k]) => !shownElsewhere.has(k))) } : detail.record
      return {
        success: true,
        card: {
          record: summaryView(detail.record, def),
          // 「見るだけ」 (the card offers nothing to press); a migration's says why in its own words.
          ...(viewOnly ? { featureOff: true as const } : {}),
          ...(retirement ? { retired: retirement } : {}),
          version: detail.record.version,
          ...(view ? { detail: view } : {}),
          ...(sites.length > 0 ? { sites } : {}), ...(Object.values(def?.fields ?? {}).some(f => Object.values(f.seenOnSite?.means ?? {}).includes('waiting')) ? { reminders: true as const } : {}),
          fields: cardFields(rest, def, members),
          history: historyLines(entries, def, members),
          links,
          ...(driveFiles.length > 0 ? { driveFiles } : {}),
          ...(driveLink ? { driveLink: true as const } : {}),
          ai: aiOnRecord(recordId, runList, entries, def, members, detail.links.flatMap(l => (l.record ? [l.record] : [])), me),
          ...viewersOf(viewers, recordId),
          ...(own ? { privateFolder: own, participants: await participantsFor(companyId, own.scopeId) } : {}),
          ...(makePrivate ? { makePrivate } : {}),
        },
      }
    },
  }

  /** A 非公開 案件's 参加者: the full list when the server answers it (who may change it), else the readers' names. */
  async function participantsFor(companyId: string, scopeId: string) {
    const full = await call(companyId, 'GET', `/private-folders/${encodeURIComponent(scopeId)}`)
    const members = full?.status === 200 ? (full.json?.data as { members?: PrivateFolderMember[] } | undefined)?.members ?? null : null
    if (members) return participantsOf(scopeId, members, null)
    const mine = await call(companyId, 'GET', '/me/private-folders')
    return participantsOf(scopeId, null, mine?.status === 200 ? (mine.json?.data as MyPrivateFolder[] | undefined) ?? null : null)
  }

  /** The member's own id (for 「あなたの番」), cached per session; null when unreachable. */
  async function myId(): Promise<string | null> {
    const cookies = deps.cookies().join('; ')
    if (me && me.cookies === cookies) return me.id
    const base = deps.baseUrl().replace(/\/+$/, '')
    if (!base || !cookies) return null
    try {
      const res = await doFetch(`${base}/api/me`, { redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000), headers: { Cookie: cookies } })
      const id = ((await res.json().catch(() => null)) as { data?: { id?: unknown } } | null)?.data?.id
      if (res.status !== 200 || typeof id !== 'string') return null
      me = { cookies, id }
      return id
    } catch {
      return null
    }
  }

  /** Member ids → names (any member may list the company's members); empty when unreachable. */
  async function memberNames(companyId: string): Promise<Record<string, string>> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const cookies = deps.cookies()
    if (!base || cookies.length === 0) return {}
    try {
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/members`, {
        redirect: 'error', signal: AbortSignal.timeout(deps.timeoutMs ?? 20_000), headers: { Cookie: cookies.join('; ') },
      })
      const json = await res.json().catch(() => null) as { data?: Array<{ userId?: unknown; id?: unknown; name?: unknown; email?: unknown }> } | null
      const out: Record<string, string> = {}
      for (const m of json?.data ?? []) {
        const id = typeof m.userId === 'string' ? m.userId : typeof m.id === 'string' ? m.id : null
        const name = typeof m.name === 'string' && m.name ? m.name : null
        if (id && name) out[id] = name
      }
      return out
    } catch {
      return {}
    }
  }
}

/** 見られる人 of this record, only when the server answered it (a record left out says nothing). */
function viewersOf(a: Answer, recordId: string): { viewers?: ViewersLabel } {
  const label = a?.status === 200 ? (a.json?.data as ViewersAnswer | undefined)?.records?.[recordId] : undefined
  return label && typeof label.text === 'string' && typeof label.kind === 'string' ? { viewers: label } : {}
}

/**
 * The AI on a record (plan I.4): a run of it the AI holds or may pick up now is 「反映しています」;
 * otherwise, when the newest change is the AI's, what it did. Nothing about the run's contents.
 * The 承認のお願い about it (`linked`) made since the last change before the AI's latest ones and still pending are what it prepared
 * but did not write: `waitsFor` names who checks them, and `prepared` says nothing of its own was written — the
 * band never says 「反映しました」 for what waits.
 */
export function aiOnRecord(
  recordId: string, runs: AiRunView[], entries: LedgerEntry[], def: TypeDefinition | undefined, people: Record<string, string>,
  linked: readonly RecordSummary[] = [], me: string | null = null,
): RecordCardView['ai'] {
  const working = runs.some(r => r.recordId === recordId && (r.state === 'running' || r.state === 'open'))
  // The newest change 経緯 shows (a tag change is not one).
  const shown = historyEntries(entries, def)
  const newest = shown[0]
  if (working || newest?.actorKind !== 'ai') return { working, done: null }
  const done: NonNullable<NonNullable<RecordCardView['ai']>['done']> = { at: newest.at, text: historyLines([newest], def, people)[0].text.replace(/^AI：/, '') }
  // The AI's latest changes: the newest ones in a row that are the AI's, since the last change of someone else (a
  // person's press may have started the turn; a 承認のお願い it made leaves no entry here).
  const others = shown.findIndex(e => e.actorKind !== 'ai')
  const turn = others < 0 ? shown : shown.slice(0, others)
  const since = others < 0 ? '' : shown[others].at
  const approvers: string[] = []
  for (const a of linked) {
    const by = typeof a.fields.assignee === 'string' ? a.fields.assignee : ''
    if (a.type === 'approval' && a.state === 'pending' && a.updatedAt >= since && by && !approvers.includes(by)) approvers.push(by)
  }
  if (approvers.length === 0) return { working, done }
  const wrote = turn.some(e => e.changes.some(c => c.field !== 'state' && !c.field.startsWith('links.')))
  const who = approvers.map(id => (id === me ? 'あなた' : people[id] ? `${people[id]}さん` : 'メンバー')).join('・')
  return { working, done: { ...done, waitsFor: who, ...(wrote ? {} : { prepared: true as const }) } }
}

export function registerRecordViewsIpc(ipc: IpcRegistrar, deps: RecordViewsDeps): void {
  const api = createRecordViewsApi(deps)
  ipc.handle('recordViews:search', (_event, companyId, text) => api.search(companyId, text))
  ipc.handle('recordViews:card', (_event, companyId, recordId) => api.card(companyId, recordId))
  ipc.handle('recordViews:find', (_event, companyId, text, today) => api.find(companyId, text, today))
  ipc.handle('recordViews:findHome', (_event, companyId, today, from, to) => api.findHome(companyId, today, from, to))
  ipc.handle('recordViews:forFile', (_event, companyId, companyPath) => api.forFile(companyId, companyPath))
  ipc.handle('recordViews:topics', (_event, companyId, recordIds) => api.topics(companyId, recordIds))
  ipc.handle('recordViews:lineage', (_event, companyId, recordId) => api.lineage(companyId, recordId))
}
