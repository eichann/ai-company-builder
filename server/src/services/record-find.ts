/**
 * 探す, the left tab (records.md "探す"; contract `RecordFindResult` / `RecordFindHome` in
 * shared/types/records.ts): the records whose title or summary holds the words, each with what the
 * tab narrows and labels by — its department, whether the caller is in it, its 案件 — and, for a
 * 相手 / 案件 whose name holds them, a summary (counts, next meeting, last move). With nothing
 * typed: the caller's unfinished 案件 and this week's meetings.
 *
 * Everything goes through the caller's reader (services/record-access.ts): hits, totals, the
 * linked records counted and the files counted are only what they may read, and a link from
 * outside a private folder into it is never followed (`linkAllowed`), so a summary never counts
 * what the caller could not open.
 */
import { foldAsciiCase } from '../../shared/core/paths'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import { companyDayOf } from '../../shared/core/company-day'
import { fileLinkKind, fileLinkShown } from '../../shared/core/records'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { RecordFindHit, RecordFindHome, RecordFindHub, RecordFindResult, RecordSummary } from '../../shared/types/records'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordAccessRow, RecordCandidateFilter, RecordRepository } from '../ports/records'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { keepPrimed, linkAllowed, recordReader, type RecordReader, type ConcernedReading } from './record-access'
import { currentTypes, type CurrentType } from './record-index'
import { implementsInterface } from '../../shared/core/record-types'
import { neighbours, readableCandidates, RECORDS_DISABLED, recordSummaries } from './records'

export interface RecordFindDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  companyData: CompanyDataSource
  /**
   * The 相手 records the caller is told are one with these (services/identities.ts `sameActor`: their 名寄せ group as the
   * caller sees it, new 相手 caught up first). Without it a 相手's summary is its own record's only.
   */
  sameActor?: (member: Member, recordIds: string[], leaveOut: ReadonlySet<string>) => string[]
}

/** Hits answered (newest first); `total` still counts every readable match. */
export const FIND_MAX_HITS = 200
/** Summary cards per search, and 案件 on the empty tab. */
export const FIND_MAX_HUBS = 5
const HOME_MAX = 5
/** Linked ids handed back per summary (for this PC's consultations). */
const MAX_MEMBER_IDS = 300
const DAY = /^\d{4}-\d{2}-\d{2}$/

type Defs = Map<string, CurrentType>

/** The department folder of a record: the first part of its path, or of a server-only record's folder. */
export function departmentOf(r: Pick<RecordAccessRow, 'path' | 'folder'>): string | null {
  const where = r.path ?? r.folder ?? ''
  const i = where.indexOf('/')
  if (r.path !== null) return i > 0 ? where.slice(0, i) : null
  return where === '' ? null : i > 0 ? where.slice(0, i) : where
}

function attendeeIds(raw: unknown): string[] {
  try {
    const list = typeof raw === 'string' ? JSON.parse(raw) as unknown : null
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** The caller is in it: owner-only for them, named in a person field of its type, or a meeting's attendee. */
export function involves(userId: string, r: RecordSummary, def: TypeDefinition | undefined): boolean {
  if (r.personal) return true
  for (const [name, f] of Object.entries(def?.fields ?? {})) {
    if (f.kind === 'person' && r.fields[name] === userId) return true
  }
  return attendeeIds(r.fields.attendees).includes(userId)
}

const isHubType = (def: TypeDefinition | undefined) => !!def && (implementsInterface(def, 'bundle') || implementsInterface(def, 'actor'))
const meetingAt = (r: RecordSummary): string | null => {
  const v = r.fields.meeting_at ?? r.fields.occurred_at
  return typeof v === 'string' && v ? v : null
}

export function createRecordFind(deps: RecordFindDeps) {
  const handleOf = (member: Member) => deps.companyData.forCompany(member.companyId)

  function hitsOf(records: RecordRepository, reader: RecordReader, defs: Defs, member: Member, rows: RecordAccessRow[], old: ReadonlySet<string>): RecordFindHit[] {
    const sums = recordSummaries(records, records.byIds(rows.map(r => r.id)), old, r => !reader.record(r) && reader.stub(r), reader)
    // Each one's 案件: its outgoing `bundle` link, shown only when the caller reads it and may follow it.
    const bundleLinks = records.linksFrom(rows.map(r => r.id)).filter(l => l.name === 'bundle' && l.targetId !== null)
    const targets = new Map(records.byIds([...new Set(bundleLinks.map(l => l.targetId as string))]).map(t => [t.id, t]))
    const byRow = new Map(rows.map(r => [r.id, r]))
    const bundleOf = new Map<string, { id: string; title: string }>()
    for (const l of bundleLinks) {
      const t = targets.get(l.targetId as string)
      const s = byRow.get(l.sourceId)
      if (t && s && linkAllowed(s, t) && reader.record(t)) bundleOf.set(l.sourceId, { id: t.id, title: t.title || '（名前なし）' })
    }
    return rows.flatMap(row => {
      const record = sums.get(row.id)
      if (!record) return []
      const bundle = bundleOf.get(row.id)
      return [{ record, department: departmentOf(row), mine: involves(member.userId, record, defs.get(row.type)?.definition), ...(bundle ? { bundle } : {}) }]
    })
  }

  /**
   * The other records of a 相手's identity (名寄せ, `identity.md`) the caller is told are one with it (`deps.sameActor`:
   * tied through records they read only, design 2026-12-13 §9-5) — live, readable 相手 records not left behind by an
   * old connection (as every hit here). Only these are where the hub goes on from.
   */
  function sameActor(member: Member, records: RecordRepository, reader: RecordReader, defs: Defs, old: ReadonlySet<string>, hub: RecordAccessRow): RecordAccessRow[] {
    // Old connections' records are left out of the group too, so they never tie two others (Codex review 2026-12-14).
    const others = (deps.sameActor?.(member, [hub.id], old) ?? []).filter(id => id !== hub.id)
    if (others.length === 0) return []
    return records.byIds(others).filter(r => r.removedAt === null && !old.has(r.id) && implementsInterface(defs.get(r.type)?.definition, 'actor') && reader.record(r))
  }

  /**
   * A 相手's or 案件's summary over what the caller reads (a 相手: its 案件 and what is in them too — across every
   * 相手 record of its identity the caller reads, so one company's work across projects and services shows in one).
   */
  function hubOf(member: Member, records: RecordRepository, reader: RecordReader, defs: Defs, old: ReadonlySet<string>, hub: RecordAccessRow, today: string): RecordFindHub {
    const viewerId = member.userId
    const def = defs.get(hub.type)?.definition
    const isActor = implementsInterface(def, 'actor')
    const starts = [hub, ...(isActor ? sameActor(member, records, reader, defs, old, hub) : [])]
    const startIds = new Set(starts.map(r => r.id))
    const hop1 = neighbours(records, reader, starts).filter(r => !startIds.has(r.id))
    const bundles = hop1.filter(r => implementsInterface(defs.get(r.type)?.definition, 'bundle'))
    const linked = isActor && bundles.length > 0
      ? [...new Map([...hop1, ...neighbours(records, reader, bundles)].filter(r => !startIds.has(r.id)).map(r => [r.id, r])).values()]
      : hop1
    // 「送ったことだけ」 neighbours are counted and shown reduced (outbound-mail.md "Who reads a sent mail").
    const sums = recordSummaries(records, records.byIds([hub.id, ...linked.map(r => r.id)]), undefined, r => !reader.record(r) && reader.stub(r), reader)
    const list = linked.flatMap(r => { const s = sums.get(r.id); return s ? [s] : [] })
    const finalOf = (s: RecordSummary) => (s.state !== null && defs.get(s.type)?.definition.final.includes(s.state)) ?? false
    const meetings = list.filter(s => s.type === 'meeting')
    // The meeting's day as the company counts it (an 08:30 meeting in Japan is today's, not yesterday's: #766).
    const next = meetings.map(meetingAt).filter((at): at is string => !!at && (companyDayOf(at, DEFAULT_COMPANY_TIME_ZONE) ?? '') >= today).sort()[0] ?? null
    const sources = new Map([...starts, ...bundles].map(r => [r.id, r]))
    const fileLinks = records.linksFrom([...sources.keys()])
      // A company path the caller reads; a Drive file for every reader; a PC file for its owner only.
      .filter(l => l.targetPath !== null && (fileLinkKind(l.targetPath) !== 'company-path' || reader.file(l.targetPath))
        && fileLinkShown(viewerId, sources.get(l.sourceId) ?? { personalOwner: null }, l))
    const moved = [sums.get(hub.id)?.updatedAt ?? '', ...list.map(s => s.updatedAt)].sort()
    return {
      id: hub.id,
      counts: {
        bundles: isActor ? bundles.length : 0,
        openTasks: list.filter(s => s.type === 'task' && !finalOf(s)).length,
        meetings: meetings.length,
        decisions: list.filter(s => s.type === 'decision').length,
        files: new Set(fileLinks.map(l => l.targetPath)).size,
      },
      nextMeetingAt: next,
      lastMovedAt: moved[moved.length - 1] ?? '',
      memberIds: list.filter(s => s.type === 'task' || implementsInterface(defs.get(s.type)?.definition, 'bundle')).map(s => s.id).slice(0, MAX_MEMBER_IDS),
    }
  }

  function context(member: Member) {
    const handle = handleOf(member)
    const records = handle.records
    if (!records.settings().enabled) return null
    return {
      records,
      reader: recordReader(member, handle.scopes.listWithRules(), deps.concerned),
      defs: currentTypes(records),
      old: new Set(handle.plugins.oldConnectionRecordIds()),
    }
  }

  return {
    find(member: Member, body: unknown): Outcome<RecordFindResult> {
      const b = (typeof body === 'object' && body !== null ? body : {}) as { text?: unknown; today?: unknown }
      const text = typeof b.text === 'string' ? b.text.normalize('NFC').trim() : ''
      if (text.length === 0 || text.length > 100) return refuse('bad-request', 'text: 1–100 characters')
      if (typeof b.today !== 'string' || !DAY.test(b.today)) return refuse('bad-request', 'today must be a date (YYYY-MM-DD)')
      const c = context(member)
      if (!c) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const { rows: visible, capped } = readableCandidates(c.records, { text }, keepPrimed(c.reader, r => c.reader.record(r) && !c.old.has(r.id)), Infinity)
      const hits = hitsOf(c.records, c.reader, c.defs, member, visible.slice(0, FIND_MAX_HITS), c.old)
      const words = foldAsciiCase(text)
      const hubHits = hits
        .filter(h => isHubType(c.defs.get(h.record.type)?.definition) && foldAsciiCase(h.record.title.normalize('NFC')).includes(words))
        .slice(0, FIND_MAX_HUBS)
      const hubs = hubHits
        .map(h => hubOf(member, c.records, c.reader, c.defs, c.old, visible.find(r => r.id === h.record.id)!, b.today as string))
      return ok({ total: visible.length, ...(capped ? { more: true as const } : {}), hits, hubs })
    },

    home(member: Member, body: unknown): Outcome<RecordFindHome> {
      const b = (typeof body === 'object' && body !== null ? body : {}) as { today?: unknown; from?: unknown; to?: unknown }
      if (![b.today, b.from, b.to].every(d => typeof d === 'string' && DAY.test(d))) return refuse('bad-request', 'today, from and to must be dates (YYYY-MM-DD)')
      const c = context(member)
      if (!c) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const bundleTypes = [...c.defs].filter(([, t]) => implementsInterface(t.definition, 'bundle')).map(([n]) => n)
      const readable = (filter: RecordCandidateFilter) => readableCandidates(c.records, filter, keepPrimed(c.reader, r => c.reader.record(r) && !c.old.has(r.id)), Infinity).rows
      // Newest first already; only the caller's own and unfinished, read until five are found.
      const bundles: RecordFindHome['bundles'] = []
      const candidates = bundleTypes.length > 0 ? readable({ types: bundleTypes }) : []
      for (let i = 0; i < candidates.length && bundles.length < HOME_MAX; i += 50) {
        for (const h of hitsOf(c.records, c.reader, c.defs, member, candidates.slice(i, i + 50), c.old)) {
          const def = c.defs.get(h.record.type)?.definition
          if (bundles.length >= HOME_MAX || !h.mine || (h.record.state !== null && def?.final.includes(h.record.state))) continue
          bundles.push({ ...h, hub: hubOf(member, c.records, c.reader, c.defs, c.old, candidates.find(r => r.id === h.record.id)!, b.today as string) })
        }
      }
      const meetingRows = readable({ types: ['meeting'], ranges: [{ name: 'meeting_at', gte: b.from as string, lt: b.to as string }] })
      const meetings = hitsOf(c.records, c.reader, c.defs, member, meetingRows.slice(0, 500), c.old)
        .filter(h => h.mine)
        .sort((x, y) => (meetingAt(x.record) ?? '').localeCompare(meetingAt(y.record) ?? ''))
        .slice(0, HOME_MAX)
      return ok({ bundles, meetings })
    },
  }
}

export type RecordFind = ReturnType<typeof createRecordFind>
