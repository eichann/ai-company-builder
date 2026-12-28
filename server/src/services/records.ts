/**
 * The company map's API (stage 4-2, `.claude/rules/records.md`; contract
 * `shared/types/records.ts`): the per-company switch, type definitions, and
 * the fixed-shape query — by type or interface, state, server-field values,
 * links up to two hops, text in title and summary, counts. No free SQL.
 *
 * Every answer holds only what the caller may read (services/record-access.ts):
 * counts and link traversals included, so a private record is never even
 * counted for someone who cannot read it. The handle is the caller's company
 * (`member.companyId`): another company's record id is a record that does not exist.
 */
import type { RecordSwitch } from '../../shared/core/record-switches'
import { findPrivateScope, type ScopeWithRules } from '../../shared/core/permissions'
import { aiTurnStates, implementsInterface, noTurnStates, type TypeDefinition } from '../../shared/core/record-types'
import { driveLinkFileId, fileLinkKind, fileLinkShown, localLinkPath, RECORD_ID_RE } from '../../shared/core/records'
import { isOrderedField, parseRecordQuery, queryProblem } from '../../shared/core/record-query'
import { pathKey } from '../../shared/core/paths'
import { turnsOf } from '../../shared/core/record-turns'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import { enteredByWaitOver, SERVICE_STATE_TYPES, TASK_WAIT_OVER_STEP, WAIT_OVER, waitCameBack } from '../../shared/core/core-types'
import { featuresFrom, typeGiven, type CompanyFeatures } from '../../shared/core/features'
import { recordTypeViewOnly, type TypeRetirements } from '../../shared/core/type-retirement'
import type {
  RecordDetail, RecordFieldValue, RecordIndexProblem, RecordLinkView, RecordQueryResult, RecordSettings, RecordSummary, RecordTopic, RecordTopicsResult, RecordTypeView,
} from '../../shared/types/records'
import { DECISION_CHECK_ACTIONS, MAX_RECORD_TOPIC_IDS, recordTopicOf, DECISION_EXCEPTION_NOTICE, DECISION_PROPOSAL_NOTICE, OLD_CONNECTION_LABEL, type DecisionCheck } from '../../shared/types/records'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordFileRepo, RecordFileSource } from '../ports/record-files'
import type { RecordAccessRow, RecordCandidateFilter, RecordLinkRow, RecordRepository, RecordRow } from '../ports/records'
import type { Member } from './access'
import { requireFullAccess } from './access'
import { logError, logId } from '../lib/error-log'
import { ok, refuse, type Outcome } from './outcome'
import { keepPrimed, linkAllowed, recordReader, recordReaders, type KeepRow, type RecordReader, type ConcernedReading } from './record-access'
import { MAIL_STUB_FIELDS } from '../../shared/core/mail-visibility'
import { readableRows, readRow, whoAndWhenOnlySummary } from './readable-row'
import { createWorkStories, type WorkStoryServiceDeps } from './work-stories'
import { currentTypes, unusedTypeParts, type CurrentType, type RecordIndexer } from './record-index'
import { SOURCE_FIELD_NAMES, sourceFieldsView, sourceFieldTypes } from './source-fields'
import type { Role } from '../../shared/core/roles'
import type { LedgerValue } from '../../shared/core/record-ledger'
import { withFieldValues } from '../../shared/core/who-subjects'

export const RECORDS_DISABLED = { error: 'この会社では記録の機能が有効になっていません', code: 'RECORDS_DISABLED' }
export const RECORD_NOT_FOUND = { error: '記録が見つかりません', code: 'RECORD_NOT_FOUND' }
const ADMIN_ONLY = 'Only owners and admins can manage the company map'

/** Rows read from SQL before the caller's read access is applied (a count beyond it is not exact). */
export const MAX_CANDIDATES = 20000
/** Field kinds a query may compare by range or sort by (stored values order correctly as text or number). */
/** Records reached per hop of a link traversal. */
const MAX_NEIGHBOURS = 2000

/** `topics` reads again what the member may read after this many records. */
const TOPIC_CHUNK = 25

/** What one answer reads once: the member's view of the map (`readView`), shared by every record it reads. */
type ReadView = { records: RecordRepository; scopes: ScopeWithRules[]; reader: RecordReader; types: Map<string, CurrentType>; oldConnection: Set<string> }

export interface RecordServiceDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  companyData: CompanyDataSource
  clock: Clock
  indexer: RecordIndexer
  /**
   * Tells whether linked files still exist (the detail's `broken`). Without
   * it (tests that read no repository) file links carry no `broken`.
   */
  recordFiles?: Pick<RecordFileSource, 'existing'>
  /**
   * The kinds the member turned off in 「使う記録」: their AI makes one only when they ask (tasks.md). None without it.
   * `runId`: the run the AI's token is bound to — work the company requires is not told so for its kinds (F20).
   */
  onlyWhenAsked?: (member: Member, runId?: string) => RecordSwitch[]
  /**
   * Whether the member's AI takes this record up by itself now (a meeting the member's 会議 does not read by itself is
   * theirs to press: minutes.ts `aiTakesUp`). Asked by 「AI の番」's list and its claim alike, so the two never differ.
   * Absent → every record.
   */
  aiTakesUp?: (member: Member, record: { id: string; type: string }) => boolean
  /** Whom this member covers today (代わりの人, services/absences.ts); nobody without it. */
  actsFor?: (companyId: string, userId: string) => string[]
  /**
   * The engine's answer to which actions the member may run on a record (record-engine `whoMay`),
   * for `decisionChecks` (decision version 6). Without it the detail carries none.
   */
  whoMay?: (member: Member, recordId: string, actions: readonly string[]) => { may: Record<string, boolean>; responsible: string[]; cannotRead: string[] } | null
  /**
   * The record's ledger exactly as this member is shown it (record-engine `shownHistory`), for the one place a detail
   * repeats a ledger reason. Without it the detail carries none; never the stored ledger read past this judgement.
   */
  shownHistory?: (member: Member, recordId: string) => Outcome<{ entries: Array<Pick<LedgerEntry, 'action' | 'toState' | 'actorId' | 'at' | 'note'>> }>
  /**
   * 「使う機能」 (records.md "Features on and off"): the company's features, answered with the type
   * definitions (`GET /records/types`, session and the AI's token), and whether records of a type are
   * 「見るだけ」 now — those stay readable everywhere but are out of 「あなたの番」 and 「AI の番」 (no
   * action can be taken on them). Absent → every feature on.
   */
  features?: (companyId: string) => CompanyFeatures
  /**
   * The types a migration keeps 「見るだけ」 in the company now, and why (`services/type-retirement.ts`, records.md
   * "Retired types"): like a feature that is off, and told to the app with the definitions. Absent → none.
   */
  retirements?: (companyId: string) => TypeRetirements
  /**
   * The member's role now (null = no longer a member): read again after an await before answering
   * (second authorization review #3). Without it the role the request started with stands.
   */
  roleOf?: (companyId: string, userId: string) => Role | null
  /** Everyone in the company, for `readByAllReadersOf`. Absent → nobody is known, so nothing is read by all. */
  membersOf?: (companyId: string) => Member[]
  /**
   * The 相手 records the caller is told are one with these (名寄せ, services/identities.ts `sameActor`: their group as the
   * caller sees it — live, readable, tied through readable members only). For `actor` queries; absent → the record alone.
   */
  sameActor?: (member: Member, recordIds: string[], leaveOut: ReadonlySet<string>) => string[]
}

/**
 * Which of these company paths exist now, and which are folders: each read
 * from the repository holding it (a private folder's own, else the
 * company's). Paths in a repository that cannot be read are left out of
 * every answer.
 */
async function missingPaths(files: Pick<RecordFileSource, 'existing'>, companyId: string, paths: string[], scopes: ScopeWithRules[]): Promise<{ missing: Set<string>; known: Set<string>; folders: Set<string> }> {
  const groups = new Map<string, { repo: RecordFileRepo; prefix: string; paths: string[] }>()
  for (const p of paths) {
    const s = findPrivateScope(scopes, p)
    const key = s ? `scope:${s.id}` : 'company'
    const g = groups.get(key) ?? { repo: s ? { kind: 'scope', repoId: s.repoId as string } : { kind: 'company' }, prefix: s ? s.path : '', paths: [] }
    g.paths.push(p)
    groups.set(key, g)
  }
  const missing = new Set<string>()
  const known = new Set<string>()
  const folders = new Set<string>()
  for (const g of groups.values()) {
    const inside = (p: string) => (g.prefix === '' ? p : p.slice(g.prefix.length + 1))
    let found: Map<string, 'file' | 'folder'> | null = null
    try {
      found = await files.existing(companyId, g.repo, g.paths.filter(p => p !== g.prefix).map(inside))
    } catch (err) {
      logError('records', 'Checking linked files failed', err, { company: logId(companyId) })
    }
    if (found === null) continue
    for (const p of g.paths) {
      known.add(p)
      if (p !== g.prefix && !found.has(inside(p))) missing.add(p)
      if (p !== g.prefix && found.get(inside(p)) === 'folder') folders.add(p)
    }
  }
  return { missing, known, folders }
}

type Scalar = RecordFieldValue

/**
 * `old`: records imported through an earlier connection of an outside system
 * (`oldConnectionIds`), marked so that people and the AI can tell them from
 * the ones in use.
 */
export function recordSummaries(records: RecordRepository, rows: RecordRow[], old?: ReadonlySet<string>, reduced?: (r: RecordRow) => boolean, reader: RecordReader | null = null): Map<string, RecordSummary> {
  const states = new Map(records.states(rows.map(r => r.id)).map(s => [s.recordId, s]))
  // A source's values (the minutes quote, a similar candidate, a slot key) by the source's read rule now; without a
  // reader, none of them (source-fields.ts, records.md "Values from a source").
  const sources = sourceFieldsView(records, reader)
  return new Map(rows.map((r): [string, RecordSummary] => {
    const s = states.get(r.id)
    let fields: Record<string, Scalar> = {}
    try { fields = s ? JSON.parse(s.fields) as Record<string, Scalar> : {} } catch { fields = {} }
    // 「送ったことだけ」 (outbound-mail.md "Who reads a sent mail"): who, when, the channel — built new from the allowed
    // fields only (readable-row.ts), never this row with fields taken away.
    if (reduced?.(r)) return [r.id, whoAndWhenOnlySummary(r, s)]
    fields = sources.project(r, fields)
    return [r.id, {
      id: r.id, type: r.type, typeVersion: r.typeVersion, title: r.title, summary: r.summary, path: r.path,
      state: s?.state ?? null, fields, version: s?.version ?? 0, updatedAt: s && s.updatedAt > r.updatedAt ? s.updatedAt : r.updatedAt,
      ...(old?.has(r.id) ? { fromOldConnection: true as const, notice: OLD_CONNECTION_LABEL } : {}),
      ...(r.personalOwner !== null ? { personal: true as const } : {}),
      ...(r.members !== null ? { membersOnly: true as const } : {}),
      // 例外（この件だけ）: said in words wherever the AI reads it (never a precedent elsewhere).
      ...(r.type === 'decision' && fields.exception === true ? { exceptionNotice: DECISION_EXCEPTION_NOTICE } : {}),
      // 決めたことの案 (decision version 6): not a decision until a person confirms it — never a precedent.
      ...(r.type === 'decision' && s?.state === 'unconfirmed' ? { proposalNotice: DECISION_PROPOSAL_NOTICE } : {}),
    } satisfies RecordSummary]
  }))
}

/** Ids read per round when only some of them will be shown. */
const SHOWN_CHUNK = 1000
/**
 * The first `max` of `ids` (in their order) whose row `keep` accepts, reading at most `SCAN_CAP` of them: a row the
 * caller may not see never takes the place of one they may (records.md "No leaks": cut after the read check). `more`
 * when a readable one beyond `max` was found or the scan budget ran out first (then whether more exist is not known).
 */
export function firstShown(records: RecordRepository, ids: readonly string[], keep: (r: RecordRow) => boolean, max: number): { rows: RecordRow[]; more: boolean } {
  const out: RecordRow[] = []
  const end = Math.min(ids.length, SCAN_CAP)
  for (let i = 0; i < end; i += SHOWN_CHUNK) {
    const chunk = ids.slice(i, Math.min(i + SHOWN_CHUNK, end))
    const rows = new Map(records.byIds(chunk).map(r => [r.id, r]))
    for (const id of chunk) {
      const r = rows.get(id)
      if (!r || !keep(r)) continue
      if (out.length >= max) return { rows: out, more: true }
      out.push(r)
    }
  }
  return { rows: out, more: ids.length > end }
}

/**
 * The per-company scan budget of one answer (records.md "No leaks"): at most this many candidates are read, in the
 * answer's own order, before the read check decides what is shown. The same budget the query always had.
 */
export const SCAN_CAP = MAX_CANDIDATES
/**
 * The candidates a whole read (a count or a sum) may read, so that records the caller cannot read rarely decide
 * whether it is complete (it stops at SCAN_CAP readable ones), while one answer's memory stays bounded.
 */
const WHOLE_SCAN_CAP = MAX_CANDIDATES * 10
/** Candidates handed to a primed read check at once (`readableCandidates`). */
const PRIME_PAGE = 500

/** What the caller reads among the candidates, and whether there may be more (「続きあり」). */
export interface ReadableCandidates {
  rows: RecordAccessRow[]
  /** More readable ones than `want`, or the scan budget ran out first (then how many more is not known). */
  more: boolean
  /** The scan budget ran out: `rows` holds what was read within it, and no total beyond is claimed. */
  capped: boolean
}

/**
 * Up to `want` live records matching `filter` that `keep` accepts (the caller's read check), in the answer's order (most
 * recently changed first, or its sort): candidates are read in that order and the read check comes before every cut,
 * so records the caller cannot read never push readable ones out nor make a count or a "more" (records.md "No leaks";
 * before, the first `MAX_CANDIDATES` rows were cut before the check). Reading stops once `want` readable ones and one
 * more are found, or after `cap` candidates: then `capped`, and the answer says 「続きあり」 without a count.
 */
export function readableCandidates(records: RecordRepository, filter: RecordCandidateFilter, keep: KeepRow,
  want: number, cap: number = SCAN_CAP): ReadableCandidates {
  const scanned = records.candidates(filter, cap + 1)
  const capped = scanned.length > cap
  const rows: RecordAccessRow[] = []
  const end = Math.min(scanned.length, cap)
  for (let i = 0; i < end; i++) {
    // A primed check reads the concerned types' facts a page at a time (`keepPrimed`), never row by row.
    if (keep.prime && i % PRIME_PAGE === 0) keep.prime(scanned.slice(i, Math.min(end, i + PRIME_PAGE)))
    if (!keep(scanned[i])) continue
    if (rows.length >= want) return { rows, more: true, capped: false }
    rows.push(scanned[i])
  }
  return { rows, more: capped, capped }
}

/** Readable records linked to `from` (either direction), the link allowed for anyone — 「送ったことだけ」 ones too (shown reduced); `more` as `firstShown`'s. */
export function linkedReadable(records: RecordRepository, reader: RecordReader, from: RecordAccessRow[]): { rows: RecordAccessRow[]; more: boolean } {
  const ids = from.map(r => r.id)
  const byId = new Map(from.map(r => [r.id, r]))
  const out = records.linksFrom(ids).filter(l => l.targetId !== null)
  const inn = records.linksTo(ids)
  const otherIds = [...new Set([...out.map(l => l.targetId as string), ...inn.map(l => l.sourceId)])].filter(id => !byId.has(id))
  // Cut after the read check: a record the caller cannot read never takes a reachable one's place.
  const outTo = new Map<string, RecordAccessRow[]>()
  for (const l of out) outTo.set(l.targetId as string, [...(outTo.get(l.targetId as string) ?? []), byId.get(l.sourceId)!])
  const inFrom = new Map<string, RecordAccessRow[]>()
  for (const l of inn) inFrom.set(l.sourceId, [...(inFrom.get(l.sourceId) ?? []), byId.get(l.targetId as string)!])
  const reachable = (r: RecordRow) => (reader.record(r) || reader.stub(r))
    && ((outTo.get(r.id) ?? []).some(src => linkAllowed(src, r)) || (inFrom.get(r.id) ?? []).some(tgt => linkAllowed(r, tgt)))
  const first = firstShown(records, otherIds, reachable, MAX_NEIGHBOURS)
  const others = new Map(first.rows.map(r => [r.id, r]))
  const found = new Map<string, RecordAccessRow>()
  for (const l of out) {
    const t = others.get(l.targetId as string)
    if (t && linkAllowed(byId.get(l.sourceId)!, t) && (reader.record(t) || reader.stub(t))) found.set(t.id, t)
  }
  for (const l of inn) {
    const s = others.get(l.sourceId)
    if (s && linkAllowed(s, byId.get(l.targetId as string)!) && (reader.record(s) || reader.stub(s))) found.set(s.id, s)
  }
  return { rows: [...found.values()], more: first.more }
}

/** Readable records linked to `from` (either direction), the link allowed for anyone (as far as the scan budget reads). */
export function neighbours(records: RecordRepository, reader: RecordReader, from: RecordAccessRow[]): RecordAccessRow[] {
  return linkedReadable(records, reader, from).rows
}

function parseFields(raw: string | undefined): Record<string, Scalar> {
  try { return raw ? JSON.parse(raw) as Record<string, Scalar> : {} } catch { return {} }
}

/**
 * Records of every type implementing `work` that wait for one of
 * `userIds` — `next_actor` is them, or nobody is next and they are the
 * `assignee` — in a state that is neither final nor the AI's turn, with whom
 * each waits for. Only records `keep` accepts (the caller's read check),
 * applied before the scan budget cuts (records.md "No leaks": one the reader
 * cannot see never pushes a readable one out); `capped` when that budget ran
 * out (「続きあり」). A record of an earlier connection (`old`) waits for nobody.
 */
export function waitingFor(records: RecordRepository, userIds: string[], old: ReadonlySet<string>, keep: KeepRow):
  { items: Array<{ row: RecordAccessRow; userId: string }>; capped: boolean } {
  const types = [...currentTypes(records)].filter(([, t]) => implementsInterface(t.definition, 'work'))
  if (types.length === 0 || userIds.length === 0) return { items: [], capped: false }
  const names = types.map(([n]) => n)
  // Not final, not the AI's turn (a task being prepared reaches the person when the AI hands it over), not a proposal (案).
  const finalOf = new Map(types.map(([n, t]) => [n, noTurnStates(t.definition)]))
  const shown: KeepRow = Object.assign((r: RecordAccessRow) => !old.has(r.id) && keep(r), { prime: keep.prime })
  const next = readableCandidates(records, { types: names, fields: [{ name: 'next_actor', values: userIds }] }, shown, Infinity)
  const assignedOnly = readableCandidates(records, {
    types: names, fields: [{ name: 'assignee', values: userIds }, { name: 'next_actor', values: [null] }],
  }, shown, Infinity)
  const [nextRows, assigned] = [next.rows, assignedOnly.rows]
  const seen = new Set<string>()
  const rows = [...nextRows, ...assigned].filter(r => !seen.has(r.id) && (seen.add(r.id), true))
  const states = new Map(records.states(rows.map(r => r.id)).map(s => [s.recordId, s]))
  const out: Array<{ row: RecordAccessRow; userId: string }> = []
  for (const row of rows) {
    const s = states.get(row.id)
    if (finalOf.get(row.type)?.has(s?.state ?? '')) continue
    const fields = parseFields(s?.fields)
    const who = typeof fields.next_actor === 'string' ? fields.next_actor : fields.assignee
    if (typeof who === 'string' && userIds.includes(who)) out.push({ row, userId: who })
  }
  return { items: out, capped: next.capped || assignedOnly.capped }
}

/**
 * A Drive or PC-file link as `viewerId` may see it (records.md "Drive and PC file links"), or null: a PC file only to its owner; a Drive file to every reader of the record, its
 * name and what ACB read only to the member who linked it.
 */
export function typedLinkView(viewerId: string, source: { personalOwner: string | null }, l: RecordLinkRow): Pick<RecordLinkView, 'local' | 'drive'> | null {
  if (l.targetPath === null || !fileLinkShown(viewerId, source, l)) return null
  const kind = fileLinkKind(l.targetPath)
  if (kind === 'local') {
    const path = localLinkPath(l.targetPath)
    return path ? { local: { path } } : null
  }
  if (kind !== 'drive') return null
  const fileId = driveLinkFileId(l.targetPath)
  if (!fileId) return null
  const mine = !!l.createdBy && l.createdBy === viewerId
  const d = mine ? l.drive : null
  return {
    drive: {
      fileId, mine,
      ...(d ? { name: d.name, revisionId: d.revisionId, sha256: d.sha256, mimeType: d.mimeType, linkedAt: d.linkedAt } : {}),
    },
  }
}

/** Ledger rows read per step of `changesAfter` (≤ 200: one query's ids), and at most per call. */
const CHANGES_BATCH = 200
const CHANGES_SCAN = 2000

/** Records whose field names one record, looked at once: far above what one piece of work gathers. */
const POINTED_AT_MOST = 2000

/**
 * The rows every one of `people` reads in full. Asked a person at a time: one reader each, its facts read for all the
 * rows left at once, so many people and many mails do not multiply the queries.
 */
export function readByEveryone(records: Pick<RecordRepository, 'states'>, rows: readonly RecordRow[], people: readonly Member[], scopes: ScopeWithRules[], concerned?: ConcernedReading): RecordRow[] {
  let left = [...rows]
  for (const member of people) {
    if (left.length === 0) break
    const reader = recordReader(member, scopes, concerned)
    reader.prime(left)
    left = readableRows(reader, member, records, left)
  }
  return left
}

export function createRecordService(deps: RecordServiceDeps) {
  const { companyData, clock, indexer } = deps
  /** Whom the member covers today (services/absences.ts, the one resolution point); none without it. */
  const actsFor = (member: Member): string[] => deps.actsFor?.(member.companyId, member.userId) ?? []
  const aiTakesUp = (member: Member, record: { id: string; type: string }): boolean => deps.aiTakesUp?.(member, record) ?? true

  /** A turn list's answer: the first 200, those of an absentee marked `actingFor`. */
  function turnAnswer(records: RecordRepository, member: Member, waiting: Array<{ row: RecordAccessRow; userId: string }>, capped = false): RecordQueryResult {
    const page = waiting.slice(0, 200)
    const byId = recordSummaries(records, records.byIds(page.map(w => w.row.id)), undefined, undefined, recordReader(member, handleOf(member).scopes.listWithRules(), deps.concerned))
    const out: RecordSummary[] = []
    for (const w of page) {
      const sum = byId.get(w.row.id)
      if (sum) out.push(w.userId === member.userId ? sum : { ...sum, actingFor: w.userId })
    }
    return { total: waiting.length, records: out, ...(capped ? { more: true as const } : {}) }
  }
  const handleOf = (member: Member) => companyData.forCompany(member.companyId)
  const featuresOf = (member: Member): CompanyFeatures => deps.features?.(member.companyId) ?? featuresFrom(null)
  const retiredOf = (member: Member): TypeRetirements => deps.retirements?.(member.companyId) ?? {}
  /** Whether a type's records are 「見るだけ」 for this member's company now — its feature off or the type retired (read once per answer). */
  const viewOnlyOf = (member: Member) => {
    const f = featuresOf(member)
    const retired = retiredOf(member)
    return (type: string) => recordTypeViewOnly(type, f, retired)
  }
  /** Records of an earlier connection of an outside system (plugins.md "Connections"). */
  const oldConnectionIds = (member: Member): Set<string> => new Set(handleOf(member).plugins.oldConnectionRecordIds())
  const enabled = (member: Member) => handleOf(member).records.settings().enabled

  function settingsView(member: Member): RecordSettings {
    const s = handleOf(member).records.settings()
    return { enabled: s.enabled, updatedAt: s.updatedAt }
  }

  /**
   * One record and its links as `member` reads it — `GET /records/item/:id` and the batched topic read
   * (`topics`) both answer from here, so the batch can never show more than the single read. Unreadable,
   * deleted and missing ids are one answer: null. `extras: false` leaves out what only the card shows
   * (whether linked files still exist, who may confirm a decision); the record and its links are the same.
   */
  async function readDetail(
    member: Member, view: ReadView, recordId: string, extras: boolean, current?: () => Member | null | Promise<Member | null>,
  ): Promise<RecordDetail | null> {
    const first = detailOf(member, view, recordId, extras, null)
    if (!first || !extras || !deps.recordFiles || first.filePaths.length === 0) return first?.detail ?? null
    const files = await missingPaths(deps.recordFiles, member.companyId, first.filePaths, view.scopes)
    // Access may be taken away while git answers (second authorization review #3): the caller's credential (`current`:
    // the session or the AI's token, read again by the route; its last await comes first), the member, the records
    // switch, the record and its links are read again after the await, and only what they read now is answered (the
    // file facts kept for the paths still shown). Any of them gone → the same answer as a missing record.
    if (current) {
      const holder = await current()
      if (!holder || holder.companyId !== member.companyId || holder.userId !== member.userId) return null
    }
    if (!enabled(member)) return null
    const now = deps.roleOf ? deps.roleOf(member.companyId, member.userId) : member.role
    if (now === null) return null
    const fresh = { ...member, role: now }
    return detailOf(fresh, readView(fresh), recordId, extras, files)?.detail ?? null
  }

  /**
   * The send-back still in effect on an approval request, copied only from the entries `shownHistory` says this member
   * is shown now. A blank note is how that judgement says the reason is not theirs to read, so nothing of it is repeated.
   */
  function sendBackShown(member: Member, row: RecordRow, state: string | null): RecordDetail['sentBack'] | undefined {
    if (row.type !== 'approval' || state !== 'sent_back' || !deps.shownHistory) return undefined
    const shown = deps.shownHistory(member, row.id)
    if (!shown.ok) return undefined
    const entry = [...shown.value.entries].reverse().find(e => e.action === 'send_back' && e.toState === 'sent_back')
    if (!entry || entry.note.trim() === '') return undefined
    return { by: entry.actorId, at: entry.at, reason: entry.note }
  }

  /**
   * The detail from one synchronous read (`readDetail`'s two halves; `detailNow` for a record-only projection):
   * `files` are the linked paths' facts looked up meanwhile (null = not looked up), `filePaths` the company paths
   * shown to this reader, which `readDetail` looks up.
   */
  function detailOf(member: Member, view: ReadView, recordId: string, extras: boolean, files: Awaited<ReturnType<typeof missingPaths>> | null): { detail: RecordDetail; filePaths: string[] } | null {
    const { records, scopes, reader, types } = view
    const row = RECORD_ID_RE.test(recordId) ? records.byIds([recordId]).find(r => reader.record(r) || reader.stub(r)) : undefined
    if (!row) return null
    const shows = (r: RecordRow) => reader.record(r) || reader.stub(r)
    const out = records.linksFrom([row.id])
    const inn = records.linksTo([row.id])
    const outIds = new Set(out.flatMap(l => (l.targetId ? [l.targetId] : [])))
    const inIds = new Set(inn.map(l => l.sourceId))
    // Cut after the read check (records.md "No leaks"): a linked record the reader cannot see never takes a shown one's place.
    const otherIds = [...new Set([...outIds, ...inIds])]
    const first = firstShown(records, otherIds, r => shows(r)
      && ((outIds.has(r.id) && linkAllowed(row, r)) || (inIds.has(r.id) && linkAllowed(r, row))), MAX_NEIGHBOURS)
    const others = new Map(first.rows.map(r => [r.id, r]))
    const shown = new Map<string, RecordRow>()
    const links: Array<{ name: string; direction: 'out' | 'in'; id?: string; path?: string; typed?: Pick<RecordLinkView, 'local' | 'drive'>; fixed: boolean; origin?: boolean }> = []
    // Whether a link of `source` cannot be removed by hand (records.md "Linking records later"):
    // an origin link (出どころ), a record whose links only its service changes, a file record's text.
    const isOrigin = (source: RecordRow, name: string) => types.get(source.type)?.definition.links[name]?.origin === true
    const fixed = (source: RecordRow, name: string) =>
      isOrigin(source, name) || SERVICE_STATE_TYPES.includes(source.type) || source.path !== null
    for (const l of out) {
      if (l.targetPath !== null) {
        const kind = fileLinkKind(l.targetPath)
        if (kind === 'company-path') { if (reader.file(l.targetPath) && fileLinkShown(member.userId, row, l)) links.push({ name: l.name, direction: 'out', path: l.targetPath, fixed: fixed(row, l.name) }); continue }
        // A Drive file or a file of a member's PC (records.md "Drive and PC file links").
        const typed = typedLinkView(member.userId, row, l)
        if (typed) links.push({ name: l.name, direction: 'out', typed, fixed: fixed(row, l.name) })
        continue
      }
      const t = others.get(l.targetId as string)
      if (t && linkAllowed(row, t) && shows(t)) { shown.set(t.id, t); links.push({ name: l.name, direction: 'out', id: t.id, fixed: fixed(row, l.name), origin: isOrigin(row, l.name) }) }
    }
    for (const l of inn) {
      const s = others.get(l.sourceId)
      if (s && linkAllowed(s, row) && shows(s)) { shown.set(s.id, s); links.push({ name: l.name, direction: 'in', id: s.id, fixed: fixed(s, l.name), origin: isOrigin(s, l.name) }) }
    }
    const sums = recordSummaries(records, [row, ...shown.values()], view.oldConnection, r => !reader.record(r) && reader.stub(r), reader)
    // Only paths already shown to this reader are looked up.
    const filePaths = links.flatMap(l => (l.path !== undefined ? [l.path] : []))
    // A 非公開 案件・プロジェクト (records.md "Private 案件・プロジェクト"): the private folder that is its
    // 見える範囲, for its participants' card. The caller reads the record, so they read that folder.
    const own = row.path === null && row.folder !== null && implementsInterface(types.get(row.type)?.definition, 'bundle')
      ? scopes.find(s => s.repoId !== null && pathKey(s.path) === pathKey(row.folder as string)) : undefined
    // Who may confirm each decision here (decision version 6): the engine's answer; the 責任者's id only
    // to a caller who reads that まとまり (it is a field of the まとまり).
    const decisionChecks: Record<string, DecisionCheck> = {}
    for (const d of extras ? [row, ...shown.values()].filter(r => r.type === 'decision') : []) {
      const answer = deps.whoMay?.(member, d.id, DECISION_CHECK_ACTIONS)
      if (!answer) continue
      const bundleIds = records.linksFrom([d.id]).filter(l => l.name === 'bundle' && l.targetId !== null).map(l => l.targetId as string)
      const readsBundle = bundleIds.length > 0 && records.byIds(bundleIds).some(b => b.removedAt === null && linkAllowed(d, b) && reader.record(b))
      decisionChecks[d.id] = {
        may: { confirm: answer.may.confirm === true, reject: answer.may.reject === true, retract: answer.may.retract === true },
        responsible: readsBundle ? answer.responsible : [],
        cannotRead: readsBundle ? answer.cannotRead : [],
      }
    }
    const summary = sums.get(row.id)!
    // Only for one record being opened: a batch or a projection does not read a ledger per request.
    const sentBack = extras ? sendBackShown(member, row, summary.state) : undefined
    const detail: RecordDetail = {
      record: summary,
      ...(own ? { privateFolder: { scopeId: own.id, path: own.path } } : {}),
      ...(Object.keys(decisionChecks).length > 0 ? { decisionChecks } : {}),
      ...(first.more ? { linksMore: true as const } : {}),
      ...(sentBack ? { sentBack } : {}),
      links: links.map((l): RecordLinkView => ({
        ...(l.id
          ? { name: l.name, direction: l.direction, record: sums.get(l.id)! }
          : l.typed
            ? { name: l.name, direction: l.direction, ...l.typed }
            : { name: l.name, direction: l.direction, path: l.path!, ...(files?.known.has(l.path!) ? { broken: files.missing.has(l.path!) } : {}), ...(files?.folders.has(l.path!) ? { folder: true as const } : {}) }),
        ...(l.fixed ? { fixed: true as const } : {}),
        // Where the record came from (an origin link of the source's type): the app's 「同じ件」 walks only these.
        ...(l.origin ? { origin: true as const } : {}),
      })),
    }
    return { detail, filePaths }
  }

  /** A records query as the member reads it now: a page of it, or (`whole`) every record it finds (`queryAll`). */
  function runQuery(member: Member, body: unknown, whole: boolean): Outcome<RecordQueryResult> {
    const records = handleOf(member).records
    if (!records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
    const q = parseRecordQuery(body)
    if (typeof q === 'string') return refuse('bad-request', q)
    const types = currentTypes(records)
    const filter: RecordCandidateFilter = {}
    if (q.type) filter.types = [q.type]
    if (q.implements) {
      const implementing = [...types].filter(([, t]) => implementsInterface(t.definition, q.implements!)).map(([n]) => n)
      filter.types = filter.types ? filter.types.filter(t => implementing.includes(t)) : implementing
    }
    // A source's value is shown only to the source's readers: never a predicate (records.md "Values from a source").
    // A whole read (a count or a sum) never compares or orders by one either: its answer would tell what is not shown.
    const sourceField = [...q.fields, ...(whole ? [...q.ranges, ...q.contains, ...(q.sort ? [{ name: q.sort.field }] : [])] : [])].find(f => SOURCE_FIELD_NAMES.has(f.name))
    if (sourceField) return refuse('bad-request', `Field ${sourceField.name} cannot be searched`)
    // The same for a field that is a source's on one type only: asked of that type, refused; of others, that type is left out.
    for (const name of new Set([...q.fields, ...q.ranges, ...q.contains, ...(q.sort ? [{ name: q.sort.field }] : [])].map(f => f.name))) {
      const hiding = sourceFieldTypes(name)
      if (hiding.length === 0) continue
      if (q.type && hiding.includes(q.type)) return refuse('bad-request', `Field ${name} cannot be searched`)
      filter.types = (filter.types ?? [...types.keys()]).filter(t => !hiding.includes(t))
    }
    if (q.type && types.has(q.type)) {
      const problem = queryProblem(q, types.get(q.type)!.definition)
      if (problem !== null) return refuse('bad-request', problem)
    }
    if (q.contains.length > 0) {
      // Only types whose field of that name holds tags (a text field that happens to look like a list is never searched).
      const withTags = [...types].filter(([, t]) => q.contains.every(c => t.definition.fields[c.name]?.kind === 'tags')).map(([n]) => n)
      filter.types = filter.types ? filter.types.filter(t => withTags.includes(t)) : withTags
      filter.contains = q.contains
    }
    // Ranges and sorting: only types whose field of that name is ordered (date, date and time, number).
    const orderedFields = [...q.ranges.map(r => r.name), ...(q.sort ? [q.sort.field] : [])]
    if (orderedFields.length > 0) {
      const fit = [...types].filter(([, t]) => orderedFields.every(n => isOrderedField(t.definition, n))).map(([n]) => n)
      filter.types = filter.types ? filter.types.filter(t => fit.includes(t)) : fit
      if (q.ranges.length > 0) filter.ranges = q.ranges
      if (q.sort) filter.sort = q.sort
    }
    if (q.finishedSince) {
      // Final states differ per type: the pairs (type, final state); a type without any is never finished.
      const finals = [...types].flatMap(([n, t]) => t.definition.final.map(s => ({ type: n, state: s })))
      const withFinal = new Set(finals.map(f => f.type))
      filter.types = (filter.types ?? [...types.keys()]).filter(t => withFinal.has(t))
      filter.finishedSince = { since: q.finishedSince, finals }
    }
    if (q.state) filter.states = q.state
    if (q.fields.length > 0) filter.fields = q.fields
    if (q.text) filter.text = q.text
    // Only these records — read access is applied below as for every query, so an id the caller cannot read is simply absent.
    if (q.ids) filter.ids = q.ids

    const reader = recordReader(member, handleOf(member).scopes.listWithRules(), deps.concerned)
    /** The linked records were cut (more than `MAX_NEIGHBOURS`, or the scan budget spent): 「続きあり」. */
    let linksCut = false
    /** The rows of these ids the member reads: where a query starts from (linkedTo, actor, link). */
    const readable = (ids: string[]) => records.byIds(ids).filter(r => reader.record(r))
    const liveActors = (ids: string[]) => readable(ids).filter(r => r.removedAt === null && implementsInterface(types.get(r.type)?.definition, 'actor'))
    if (q.linkedTo) {
      const start = readable([q.linkedTo.id])
      if (start.length === 0) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const hop1 = linkedReadable(records, reader, start)
      const reached = new Map(hop1.rows.map(r => [r.id, r]))
      linksCut = hop1.more
      if (q.linkedTo.hops === 2) {
        const hop2 = linkedReadable(records, reader, hop1.rows)
        for (const r of hop2.rows) reached.set(r.id, r)
        linksCut ||= hop2.more
      }
      reached.delete(q.linkedTo.id)
      filter.ids = [...reached.keys()]
    }
    if (q.actor) {
      // A 相手 across 案件 (design 2026-12-13 §4-2): what links to it or to any record of its 名寄せ the caller is told
      // about — each start a live, readable 相手 (else the missing record's answer, as linkedTo), each record found
      // readable as every answer here; an unreadable one is neither listed nor counted.
      const start = liveActors([q.actor])
      if (start.length === 0) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      // Records of an earlier connection neither join the group nor tie two others (as 探す's hub), unless asked for;
      // one named itself answers nothing (it is left out of every default query too).
      const leaveOut: ReadonlySet<string> = q.includeOldConnection ? new Set() : oldConnectionIds(member)
      if (leaveOut.has(q.actor)) return ok({ total: 0, records: [] })
      const others = (deps.sameActor?.(member, [q.actor], leaveOut) ?? []).filter(id => id !== q.actor)
      const group = [...start, ...liveActors(others)]
      const linked = linkedReadable(records, reader, group)
      linksCut = linked.more
      const groupIds = new Set(group.map(r => r.id))
      filter.ids = linked.rows.map(r => r.id).filter(id => !groupIds.has(id))
    }
    if (q.linkedToFile) {
      // Only for a file the caller reads; a link into a private folder counts only from inside that folder
      // (linkAllowed). Otherwise the answer is the same empty one as for a file nothing links to.
      const path = q.linkedToFile
      if (!reader.file(path)) return ok({ total: 0, records: [] })
      const target = { scopeId: findPrivateScope(handleOf(member).scopes.listWithRules(), path)?.id ?? null }
      const linksTo = records.fileLinksTo([path])
      const sourceIds = [...new Set(linksTo.map(l => l.sourceId))]
      // A `.personal/` path counts only where the caller made the link (records.md "Links into .personal/"); cut after
      // the read check, so an unreadable source never takes a readable one's place.
      const first = firstShown(records, sourceIds, r => reader.record(r) && linkAllowed(r, target)
        && linksTo.some(l => l.sourceId === r.id && fileLinkShown(member.userId, r, l)), MAX_NEIGHBOURS)
      filter.ids = first.rows.map(r => r.id)
      linksCut = first.more
    }
    // By a link (a task's bundle): the target must be one the member reads, as linkedTo; a link that
    // may not be followed (public → private) never matches.
    let linkTarget: RecordAccessRow | undefined
    if (q.link) {
      linkTarget = readable([q.link.id])[0]
      if (!linkTarget) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      filter.link = q.link
    }
    // Kept near a record: only those are looked through, so how many others match tells nothing (nor costs anything).
    if (member.recordsWithin) filter.ids = filter.ids?.filter(id => member.recordsWithin?.has(id)) ?? [...member.recordsWithin]
    if (filter.types?.length === 0 || filter.ids?.length === 0) return ok({ total: 0, records: [], ...(linksCut ? { more: true as const } : {}) })

    const old = oldConnectionIds(member)
    // 「送ったことだけ」 is found only by what it shows (outbound-mail.md "Who reads a sent mail"): never by its subject's
    // words or a field it does not show, so neither a hit nor a count tells what was hidden.
    // (A typed text never finds one: the candidates were matched on the title and summary it does not show.)
    const stubFound = !q.text
      && [...q.fields, ...q.contains, ...q.ranges].every(f => MAIL_STUB_FIELDS.includes(f.name))
      && (!q.sort || MAIL_STUB_FIELDS.includes(q.sort.field))
    // The whole budget is read for `total`: an exact count of what the caller reads, or — the budget spent — 「続きあり」
    // (`more`) with `total` only what was found within it. Counts and limits after the rule.
    // A whole read (a count or a sum) reads every candidate and stops only past `SCAN_CAP` readable ones, so records the
    // caller cannot read never decide whether the answer is complete (operations rule 1).
    const { rows: visible, capped, more: beyond } = readableCandidates(records, filter, keepPrimed(reader,
      r => (reader.record(r) || (stubFound && reader.stub(r))) && (q.includeOldConnection || !old.has(r.id)) && (!linkTarget || linkAllowed(r, linkTarget))),
    whole ? SCAN_CAP : Infinity, whole ? WHOLE_SCAN_CAP : SCAN_CAP)
    // A whole read is not complete past SCAN_CAP readable records, nor past its own (larger) candidate budget.
    const more = (whole ? beyond : capped) || linksCut ? { more: true as const } : {}
    if (q.countOnly && !whole) return ok({ total: visible.length, records: [], ...more })
    const page = whole ? visible : visible.slice(q.offset, q.offset + q.limit)
    const byId = recordSummaries(records, records.byIds(page.map(r => r.id)), old, r => !reader.record(r) && reader.stub(r), reader)
    return ok({ total: visible.length, records: page.map(r => byId.get(r.id)).filter((s): s is RecordSummary => !!s), ...more })
  }

  /** What `member` may read now (read once per answer). */
  function readView(member: Member): ReadView {
    const records = handleOf(member).records
    const scopes = handleOf(member).scopes.listWithRules()
    return { records, scopes, reader: recordReader(member, scopes, deps.concerned), types: currentTypes(records), oldConnection: oldConnectionIds(member) }
  }

  /**
   * Of these records, the ones that everyone who reads record `id` now reads too, by every rule of who reads a record
   * (`readByEveryone`): what a run reads of them and writes on `id` reaches nobody who may not read it. Kept in their order.
   */
  function readByAllReadersOf(companyId: string, id: string, others: readonly string[]): string[] {
    return readByAllReaders(companyId)(id, others)
  }
  /** `readByAllReadersOf` for several records asked in one breath: the members and the rules are read once. Never kept over an await. */
  function readByAllReaders(companyId: string): (id: string, others: readonly string[]) => string[] {
    const { records, scopes } = deps.companyData.forCompany(companyId)
    const rules = scopes.listWithRules()
    const members = deps.membersOf?.(companyId) ?? []
    return (id, others) => {
      const own = records.byIds([id])[0]
      const readers = new Set(own && others.length > 0 ? recordReaders(companyId, own, members, rules, deps.concerned) : [])
      if (readers.size === 0) return []
      const all = new Set(readByEveryone(records, records.byIds([...others]), members.filter(m => readers.has(m.userId)), rules, deps.concerned).map(r => r.id))
      return others.filter(o => all.has(o))
    }
  }

  /** Everyone who reads the record now. */
  function readersOf(companyId: string, id: string): string[] {
    const { records, scopes } = deps.companyData.forCompany(companyId)
    const own = records.byIds([id])[0]
    return own ? recordReaders(companyId, own, deps.membersOf?.(companyId) ?? [], scopes.listWithRules(), deps.concerned) : []
  }

  /** Everyone who reads the record after these fields are written (its type's `field` subjects answer of them). */
  function readersAfter(companyId: string, id: string, fieldsAfter: Readonly<Record<string, LedgerValue>>): string[] {
    const { records, scopes } = deps.companyData.forCompany(companyId)
    const own = records.byIds([id])[0]
    if (!own) return []
    const after = { ...own, typeAudience: own.typeAudience == null ? null : withFieldValues(own.typeAudience, fieldsAfter) }
    return recordReaders(companyId, after, deps.membersOf?.(companyId) ?? [], scopes.listWithRules(), deps.concerned)
  }

  return {
    readByAllReadersOf,
    readByAllReaders,
    readersOf,
    readersAfter,

    /**
     * The record `id` and those one step from it that the member is shown: linked either way, or pointed at by a field — its
     * own, or one of `types`' (a quote that names its deal holds no link). Read anew at each call: a link taken off, or a
     * record no longer readable, is out at the next one. Two steps away is never in, nor one that someone who reads `id` does
     * not read (`readByAllReadersOf`).
     */
    oneStepFrom(member: Member, id: string, types: readonly string[]): ReadonlySet<string> {
      const { records, reader, types: known } = readView(member)
      const shown = (r: RecordRow) => readRow(reader, member, records, r).kind !== 'none'
      const own = records.byIds([id]).find(shown)
      if (!own) return new Set()
      const pointing = (type: string) => Object.entries(types.includes(type) ? known.get(type)?.definition.fields ?? {} : {}).filter(([, f]) => f.kind === 'record').map(([name]) => name)
      const fields = parseFields(records.states([id])[0]?.fields)
      const named = pointing(own.type).map(name => fields[name]).filter((v): v is string => typeof v === 'string' && v !== '')
      const back = types.flatMap(t => pointing(t).flatMap(name => records.candidates({ types: [t], fields: [{ name, values: [id] }] }, POINTED_AT_MOST).map(r => r.id)))
      const linked = [...records.linksFrom([id]).flatMap(l => (l.targetId === null ? [] : [l.targetId])), ...records.linksTo([id]).map(l => l.sourceId)]
      const near = records.byIds([...new Set([...linked, ...named, ...back])])
      const allowed = near.filter(r => (linkAllowed(own, r) || linkAllowed(r, own)) && shown(r)).map(r => r.id)
      return new Set([id, ...readByAllReadersOf(member.companyId, id, allowed)])
    },

    /** 「仕事の説明」 (work-stories.ts), read by this service's own rule of who reads a record and by no other. */
    workStories(rest: Pick<WorkStoryServiceDeps, 'transactions' | 'writer' | 'typeOff' | 'invite' | 'companyDay' | 'isMember'>) {
      const off = (member: Member) => (enabled(member) ? null : refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code }))
      return createWorkStories({
        ...rest, companyData: deps.companyData, clock, recordsOff: off,
        opened(member, recordId, type) {
          const { records, reader } = readView(member)
          const [row] = readableRows(reader, member, records, records.byIds([recordId]).filter(r => r.type === type))
          return off(member) ?? (row ? ok(row) : refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code }))
        },
      })
    },

    settings(member: Member): Outcome<RecordSettings> {
      const allowed = requireFullAccess(member, ADMIN_ONLY)
      if (!allowed.ok) return allowed
      return ok(settingsView(member))
    },

    updateSettings(member: Member, body: unknown): Outcome<RecordSettings> {
      const allowed = requireFullAccess(member, ADMIN_ONLY)
      if (!allowed.ok) return allowed
      const value = (body as { enabled?: unknown } | null)?.enabled
      if (typeof body !== 'object' || body === null || typeof value !== 'boolean') return refuse('bad-request', 'enabled must be true or false')
      handleOf(member).records.setEnabled(value, member.userId, clock.now())
      if (value) void indexer.schedule(member.companyId)
      return ok(settingsView(member))
    },

    problems(member: Member): Outcome<{ problems: RecordIndexProblem[] }> {
      const allowed = requireFullAccess(member, ADMIN_ONLY)
      if (!allowed.ok) return allowed
      if (!enabled(member)) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const records = handleOf(member).records
      // What of a company's own part is not in force, worked out now: a core update makes no push that would store it.
      const unused = unusedTypeParts(records).flatMap(t => t.unused.map((u): RecordIndexProblem => ({
        repo: 'company', path: `.acb/types/${t.type}.md`, kind: 'type_part_unused', detail: u.reason, foundAt: t.storedAt,
      })))
      return ok({ problems: [...unused, ...records.problems(500)] })
    },

    /** `{ full: true }`: forget what was indexed and read every repository again. */
    reindex(member: Member, body: unknown): Outcome<{ scheduled: true }> {
      const allowed = requireFullAccess(member, ADMIN_ONLY)
      if (!allowed.ok) return allowed
      if ((body as { full?: unknown } | null)?.full !== true) return refuse('bad-request', 'Send { "full": true } to rebuild the index from the files')
      if (!enabled(member)) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      handleOf(member).records.clearHeads()
      void indexer.schedule(member.companyId)
      return ok({ scheduled: true })
    },

    /** After an accepted push to any of the company's repositories (git-http). Never throws. */
    afterPush(member: Member): void {
      try {
        if (enabled(member)) void indexer.schedule(member.companyId)
      } catch {
        // The index catches up at the next push.
      }
    },

    /** Index the member's company now and resolve when it is current (operators, tests). */
    refreshIndex(member: Member): Promise<void> {
      return indexer.schedule(member.companyId)
    },

    /** Every current definition as written (an interface's old or new name alike: records.md "Interface names"). */
    types(member: Member, runId?: string): Outcome<{ types: RecordTypeView[]; features: CompanyFeatures; onlyWhenAsked?: RecordSwitch[]; retiredTypes?: TypeRetirements; meetingFindings: true }> {
      const records = handleOf(member).records
      if (!records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const versions = new Map<string, number[]>()
      for (const row of records.typeVersions()) versions.set(row.name, [...(versions.get(row.name) ?? []), row.version])
      const features = featuresOf(member)
      const types = [...currentTypes(records)].filter(([name]) => typeGiven(name, features)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, t]): RecordTypeView => ({
        definition: t.definition, source: t.source, versions: versions.get(name) ?? [t.version],
      }))
      // 「使う機能」 rides along (an older app ignores it): the app's tools and screens follow it.
      // So do the kinds the member's AI makes only when they ask (「使う記録」), when there is one.
      const onlyWhenAsked = deps.onlyWhenAsked?.(member, runId) ?? []
      // The types a migration keeps 「見るだけ」, and why, ride along too (an older app ignores them; the server refuses any change anyway).
      const retiredTypes = retiredOf(member)
      return ok({
        types, features,
        // This server takes 「会議で分かったこと」 with the end of a reading: a newer app asks its AI for them only then.
        meetingFindings: true,
        ...(onlyWhenAsked.length > 0 ? { onlyWhenAsked } : {}),
        ...(Object.keys(retiredTypes).length > 0 ? { retiredTypes } : {}),
      })
    },

    query(member: Member, body: unknown): Outcome<RecordQueryResult> {
      return runQuery(member, body, false)
    },

    /**
     * Every record of a query the member reads now, not a page (`limit` / `offset` / `countOnly` do not apply), for a
     * count or a sum (services/operations, `records.count` / `records.sum`). `complete` is false when the scan budget
     * ran out or the linked records were cut: then `records` is not all of them, and nothing may be counted as a whole.
     */
    queryAll(member: Member, body: unknown): Outcome<{ records: RecordSummary[]; complete: boolean }> {
      const r = runQuery(member, body, true)
      return r.ok ? ok({ records: r.value.records, complete: r.value.more !== true }) : r
    },

    /**
     * Which records of `type` the member reads now changed after delivery number `afterSeq` (the ledger's own order:
     * a change written later is never numbered before one already told), newest version each, oldest change first.
     * Reads at most `CHANGES_SCAN` ledger rows a call; `afterSeq` null: none, only where the next call starts. `cursor`
     * is where the next call starts; `more` while rows up to the number taken at the start are left.
     */
    changesAfter(member: Member, type: string, afterSeq: number | null, want: number): Outcome<{ records: RecordSummary[]; cursor: number; more: boolean }> {
      const handle = handleOf(member)
      if (!handle.records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const upTo = handle.ledger.seqNow()
      if (afterSeq === null) return ok({ records: [], cursor: upTo, more: false })
      let cursor = Math.min(afterSeq, upTo)
      const told = new Map<string, RecordSummary>()
      for (let read = 0; read < CHANGES_SCAN && told.size < want && cursor < upTo; read += CHANGES_BATCH) {
        const rows = handle.ledger.changedOfType(type, cursor, upTo, CHANGES_BATCH)
        if (rows.length === 0) { cursor = upTo; break }
        // As the member reads them now (the query's own read check, at most 200 ids a query).
        const r = runQuery(member, { type, ids: rows.map(x => x.recordId) }, true)
        if (!r.ok) return r
        const now = new Map(r.value.records.map(x => [x.id, x]))
        for (const x of rows) { const seen = now.get(x.recordId); if (seen) { told.delete(x.recordId); told.set(x.recordId, seen) } }
        cursor = rows[rows.length - 1].seq
      }
      return ok({ records: [...told.values()], cursor, more: cursor < upTo })
    },

    /** The current definition of a type in the member's company, or null (its field kinds, which hold money). */
    typeOf(member: Member, type: string): TypeDefinition | null {
      return currentTypes(handleOf(member).records).get(type)?.definition ?? null
    },

    /**
     * 「あなたの番」 (4-4): records of every type implementing `work` that
     * wait for the member — `next_actor` is them, or nobody is next and they
     * are the `assignee` — in a state that is not final. The type does not
     * matter: a new kind of request appears here without changing this.
     * During an absence, the absentee's items also wait for their delegate
     * (`actsFor`, the one resolution point; marked `actingFor`), read with the
     * delegate's own reader. `preparing`: requests a run at work still prepares the rest of their set around
     * (prepared-press.ts `preparing`) — not listed nor counted on a person's screen until it ends or stops.
     */
    myTurn(member: Member, preparing: ReadonlySet<string> = new Set()): Outcome<RecordQueryResult> {
      const records = handleOf(member).records
      if (!records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const reader = recordReader(member, handleOf(member).scopes.listWithRules(), deps.concerned)
      const viewOnly = viewOnlyOf(member)
      const found = waitingFor(records, [member.userId, ...actsFor(member)], oldConnectionIds(member), keepPrimed(reader, r => reader.record(r) && !viewOnly(r.type) && !preparing.has(r.id)))
      const answer = turnAnswer(records, member, found.items, found.capped)
      // Given back by the clock (task version 12): 「先方からの返事が来ていません（n日）」 and the Mac notice.
      for (const r of answer.records) {
        const rule = Object.prototype.hasOwnProperty.call(WAIT_OVER, r.type) ? WAIT_OVER[r.type] : undefined
        if (!rule || r.state !== rule.personTurn || typeof r.fields[rule.field] !== 'string') continue
        const back = waitCameBack(r.type, records.ledger(r.id))
        if (back) r.waitCameBack = back
      }
      return ok(answer)
    },

    /**
     * 「AI の番」 (milestone 4, design §3-1 / q16): records whose current
     * state has an action only the AI may do (`who` exactly `[ai]`), for which
     * the member is the `assignee` or `next_actor`, readable by them. Nothing
     * new in the type format and no type named here: a state with an AI-only
     * action left is the AI's turn. During an absence the absentee's AI turns
     * are the delegate's too (they run on the delegate's PC, S10), read with
     * the delegate's own reader.
     */
    aiTurn(member: Member): Outcome<RecordQueryResult> {
      const records = handleOf(member).records
      if (!records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const aiStates = new Map<string, Set<string>>()
      for (const [name, t] of currentTypes(records)) {
        const states = aiTurnStates(t.definition)
        if (states.size > 0) aiStates.set(name, states)
      }
      if (aiStates.size === 0) return ok({ total: 0, records: [] })
      const names = [...aiStates.keys()]
      const ids = [member.userId, ...actsFor(member)]
      const reader = recordReader(member, handleOf(member).scopes.listWithRules(), deps.concerned)
      const seen = new Set<string>()
      const viewOnly = viewOnlyOf(member)
      // Cut after the read check (records.md "No leaks"), like 「あなたの番」.
      const scans = ['assignee', 'next_actor']
        .map(field => readableCandidates(records, { types: names, fields: [{ name: field, values: ids }] }, keepPrimed(reader, r => reader.record(r) && !viewOnly(r.type)), Infinity))
      const visible = scans.flatMap(x => x.rows).filter(r => !seen.has(r.id) && (seen.add(r.id), true))
      const states = new Map(records.states(visible.map(r => r.id)).map(s => [s.recordId, s]))
      const waiting = visible.filter(r => aiStates.get(r.type)?.has(states.get(r.id)?.state ?? '') && aiTakesUp(member, r)).map(row => {
        const fields = parseFields(states.get(row.id)?.fields)
        const people = [fields.assignee, fields.next_actor]
        const userId = people.includes(member.userId) ? member.userId : people.find((v): v is string => typeof v === 'string' && ids.includes(v)) ?? member.userId
        return { row, userId }
      })
      const answer = turnAnswer(records, member, waiting, scans.some(x => x.capped))
      // A wait that is over (the clock put it here): what the PC's wait-over step runs.
      for (const r of answer.records) if (enteredByWaitOver(records.ledger(r.id))) r.waitOver = true
      return ok(answer)
    },

    /**
     * Whether one record is in the member's 「AI の番」 now (the rule of `aiTurn`
     * above, for one record): what an execution run may be claimed for
     * (services/ai-runs.ts) — by the delegate's app too during an absence.
     * Unreadable = not found.
     */
    aiTurnOf(member: Member, recordId: string, step?: string): 'yes' | 'not-ai-turn' | 'not-found' | 'disabled' {
      const records = handleOf(member).records
      if (!records.settings().enabled) return 'disabled'
      const reader = recordReader(member, handleOf(member).scopes.listWithRules(), deps.concerned)
      const row = RECORD_ID_RE.test(recordId) ? records.byIds([recordId]).find(r => reader.record(r)) : undefined
      if (!row) return 'not-found'
      // 「見るだけ」 (its feature off): no AI step runs on it until the feature is on again.
      if (viewOnlyOf(member)(row.type)) return 'not-ai-turn'
      const def = currentTypes(records).get(row.type)?.definition
      const state = records.states([row.id])[0]
      if (!def || !state) return 'not-ai-turn'
      const fields = JSON.parse(state.fields) as Record<string, unknown>
      // The member's own, or an absent member's they cover today (records.md "Absence and the delegate").
      const ids = [member.userId, ...actsFor(member)]
      const mine = ids.includes(fields.assignee as string) || ids.includes(fields.next_actor as string)
      if (!mine || !aiTurnStates(def).has(state.state ?? '')) return 'not-ai-turn'
      // The wait-over step runs only a task the clock put in the AI's turn (a task a consultation
      // created in 準備中 is that consultation's to prepare).
      if (step === TASK_WAIT_OVER_STEP && (row.type !== 'task' || !enteredByWaitOver(records.ledger(row.id)))) return 'not-ai-turn'
      if (!aiTakesUp(member, row)) return 'not-ai-turn'
      return 'yes'
    },

    /**
     * `POST …/records/item/:recordId/opened` (session only): the member's app
     * opened the record (the card). When the record waits for them — or for an
     * absentee they cover today — the first opening of this turn is kept
     * (records.md "Whose turn it was": 着手 without pressing 着手). One
     * timestamp per record and turn, never a view log, never in an answer:
     * the reply is the same whether anything was kept. Unreadable = not found
     * (owner-only records stay their owner's).
     */
    opened(member: Member, recordId: string): Outcome<Record<string, never>> {
      const records = handleOf(member).records
      if (!records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const reader = recordReader(member, handleOf(member).scopes.listWithRules(), deps.concerned)
      const row = RECORD_ID_RE.test(recordId) ? records.byIds([recordId]).find(r => reader.record(r)) : undefined
      if (!row) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const def = currentTypes(records).get(row.type)?.definition
      if (!def || !implementsInterface(def, 'work')) return ok({})
      const turn = turnsOf(def, records.ledger(row.id)).at(-1)
      const holder = turn?.holder
      if (!turn || !holder || (holder !== member.userId && !actsFor(member).includes(holder))) return ok({})
      records.noteTurnOpened({ recordId: row.id, turnVersion: turn.sinceVersion, holderId: holder, openedBy: member.userId, openedAt: clock.now() })
      return ok({})
    },

    /**
     * One record and its record links, read in one synchronous stretch: no file facts, no decision checks
     * (`extras: false`). For a caller that hands the answer on at once and must not await between the read
     * check and the answer — a plugin screen's bridge (second authorization review #3).
     */
    detailNow(member: Member, recordId: string): Outcome<RecordDetail> {
      if (!enabled(member)) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const read = detailOf(member, readView(member), recordId, false, null)
      if (!read) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      return ok(read.detail)
    },

    /** `current`: the caller's credential read again after git answered (routes: the session, the AI's token). */
    async get(member: Member, recordId: string, current?: () => Member | null | Promise<Member | null>): Promise<Outcome<RecordDetail>> {
      if (!enabled(member)) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const detail = await readDetail(member, readView(member), recordId, true, current)
      if (!detail) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      return ok(detail)
    },

    /**
     * `POST /records/topics { ids }`: what 「AIへの相談」 shows of many records in one request — each id's
     * record and the 案件 it belongs to (its first readable `bundle` link), read by `readDetail` as `get`
     * reads it; null for every id `get` answers not found (deleted, missing, not readable: one null, so
     * nothing tells them apart). At most MAX_RECORD_TOPIC_IDS ids; a repeated id is answered once.
     */
    async topics(member: Member, body: unknown): Promise<Outcome<RecordTopicsResult>> {
      if (!enabled(member)) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const ids = (body as { ids?: unknown } | null)?.ids
      if (typeof body !== 'object' || body === null || !Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id.length <= 100)) return refuse('bad-request', 'ids must be a list of record ids')
      if (ids.length > MAX_RECORD_TOPIC_IDS) return refuse('bad-request', `ids may list at most ${MAX_RECORD_TOPIC_IDS} records`)
      let view = readView(member)
      const topics: Record<string, RecordTopic | null> = {}
      let read = 0
      for (const id of new Set(ids as string[])) {
        // Other requests run between two records, as between single reads (server.md: a handler never holds the
        // process); what the member may read is read again every TOPIC_CHUNK records, never older than that.
        if (read > 0) await new Promise<void>(resolve => setImmediate(resolve))
        if (read > 0 && read % TOPIC_CHUNK === 0) view = readView(member)
        read++
        const detail = await readDetail(member, view, id, false)
        topics[id] = detail ? recordTopicOf(detail) : null
      }
      // Answered after the yields: every topic found is built again, in one synchronous stretch, by the member and
      // what they read now (Codex rounds 1–2, second authorization review) — not only whether it is still shown: a
      // source value or a full summary narrowed to a stub meanwhile is answered as it reads now.
      const role = deps.roleOf ? deps.roleOf(member.companyId, member.userId) : member.role
      if (role === null || !enabled(member)) return ok({ topics: Object.fromEntries(Object.keys(topics).map(id => [id, null])) })
      const fresh = { ...member, role }
      const now = readView(fresh)
      for (const [id, t] of Object.entries(topics)) {
        if (!t) continue
        const again = detailOf(fresh, now, id, false, null)?.detail
        topics[id] = again ? recordTopicOf(again) : null
      }
      return ok({ topics })
    },

  }
}

export type RecordService = ReturnType<typeof createRecordService>
