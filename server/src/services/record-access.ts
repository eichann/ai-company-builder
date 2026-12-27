/**
 * Who may read which record of the company map (`.claude/rules/records.md`
 * "No leaks"): exactly who may read its file — or, for a record that lives
 * on the server only, its folder (none = everyone in the company). A record
 * in a private folder the member cannot read is a record that does not exist:
 * left out of answers, counts, link lists and traversals alike.
 *
 * Links: a record outside a private folder never shows or reaches a record
 * inside one (a public → private link is ignored for everyone, 4-1); inside
 * the same private folder they work as usual.
 *
 * Owner-only records (「持ち主だけ」, records.md "Owner-only records", owner
 * decision 2026-11-01): a record with a `personalOwner` is readable by that
 * member alone — **not by owners or admins either** (the one exception to
 * "owner/admin see everything"), nor department managers or delegates. For
 * everyone else it is a record that does not exist, through every caller of
 * this check (answers, counts, links, traversals, 「あなたの番」, the AI, undo).
 *
 * Members-only records (「この人たちだけ」, records.md "Members-only records", owner decision
 * 2026-11-04): the same rule for a list — readable by those on its list alone (an empty list:
 * nobody), owners, admins and department managers included. The list is written in a place
 * rule's subjects (owner direction 2026-11-08): people (`members`), groups and departments
 * (`memberSets`, who is in them read with the row), matched by `listIncludes` — the core's
 * `applicableRules`, the very matching `resolveAccess` uses, so there is one copy of it. Two
 * layers, one function: the record's own exception first, then the place's rules.
 *
 * Audiences (範囲, records.md "Audiences", owner decision 2026-12-11): one more condition over both layers —
 * a record with one is read by whoever the above lets read it **and** who is in its audience (owners and
 * admins always are). It only narrows: no layer is replaced, so nothing is ever read wider for having one.
 * This file knows nothing of who makes audiences (a business plugin's settings do): layering.test.ts.
 */
import {
  canReadPrivateScope, findPrivateScope, FULL_ACCESS_ROLES, listIncludes, resolveAccess, type ListSubject, type PermissionRepository, type ScopeWithRules,
} from '../../shared/core/permissions'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { RecordAccessRow, RecordAudience, RecordRepository } from '../ports/records'

type ListedRow = Pick<RecordAccessRow, 'members' | 'memberSets'>

/** A members-only row's list as subjects (people first, then its groups and departments); [] when it is not one. */
export function listSubjectsOf(row: ListedRow): ListSubject[] {
  if (row.members == null) return []
  return [
    ...row.members.map(id => ({ type: 'user' as const, id })),
    ...(row.memberSets ?? []).map(s => ({ type: s.type, id: s.id, memberIds: s.memberIds })),
  ]
}

/** Is the user on a members-only row's list (as a person, or in a group / department on it)? */
export function onList(row: ListedRow, userId: string): boolean {
  return row.members != null && listIncludes(listSubjectsOf(row), userId)
}

/**
 * Everyone a members-only row's list includes now (its people, then who is in its groups and
 * departments), each once; [] when it is not one. Not filtered by membership of the company:
 * callers that answer with people pass them through `recordReaders` or their member list.
 */
export function listedUserIds(row: ListedRow): string[] {
  const subjects = listSubjectsOf(row)
  const candidates = new Set(subjects.flatMap(s => (s.type === 'user' ? [s.id] : [...(s.memberIds ?? [])])))
  return [...candidates].filter(id => listIncludes(subjects, id))
}
import type { Member } from './access'
import type { Role } from '../../shared/core/roles'
import { subjectsInclude, subjectUserIds, type ResolvedWhoSubject } from '../../shared/core/who-subjects'

/**
 * Is the member in this audience (null = no audience: everyone is)? Owners and admins always. An audience
 * with no subject left is nobody's but theirs. The one rule for both narrowings of a record: the audience a company
 * chose (`RecordAudience`) and its type's own (`RecordAccessRow.typeAudience`, asked as `{ subjects: typeAudience }`:
 * the people its person fields hold and its plugin's role holders, owner decision 2026-12-23 案B; a department manager
 * only when named). Owners and admins pass both, but 「持ち主だけ」「この人たちだけ」 still decide for them in `byPlace`.
 */
export function inAudience(audience: { readonly subjects: readonly ResolvedWhoSubject[] } | null | undefined, member: { userId: string; role: string }): boolean {
  // `== null`: a row built without the field has none (as with `members`); the type makes it required.
  if (audience == null || FULL_ACCESS_ROLES.has(member.role)) return true
  // The one matching rule of the "who" vocabulary (shared/core/who-subjects.ts).
  return subjectsInclude(audience.subjects, member.userId)
}

/** A record's type's own audience as an audience `inAudience` asks (null: the type declares none). */
const typeAudienceOf = (r: Pick<RecordAccessRow, 'typeAudience'>) => (r.typeAudience == null ? null : { subjects: r.typeAudience })

/** Both narrowings of a record: the company-chosen audience and its type's own. */
const withinAudiences = (r: RecordAccessRow, member: { userId: string; role: string }) => inAudience(r.audience, member) && inAudience(typeAudienceOf(r), member)

/** Everyone an audience names now (its people, its groups' and departments'), owners and admins not added. */
export function audienceUserIds(audience: RecordAudience | null | undefined): string[] {
  return subjectUserIds(audience?.subjects ?? [])
}

/**
 * Types whose records are read by the people they concern, not by everyone at their place (records.md "Records
 * read by the people they concern", security review 2026-12-13 #1): an approval request (its requester, approver,
 * whoever qualifies…: `services/approval-access.ts`) and an outbound draft (its author). Their own API always asked
 * that; every other road (search, counts, a record, the hub, history, back links, 決めること, notices, the AI's
 * tools) only asked the place. Now `recordReader` asks it too, **at the candidate stage**: without the rule a record
 * of such a type is one that does not exist (`recordReader`'s third argument).
 */
export const CONCERNED_TYPES: ReadonlySet<string> = new Set(['approval', 'outbound_message'])

/**
 * Whether the member is among the people a record of a `CONCERNED_TYPES` type concerns (asked only after its place).
 * `prime` reads what the rule needs for many rows at once (a page of candidates: a few queries, not a few per row);
 * `reads` of a row not primed reads it alone.
 */
export interface ConcernedCheck {
  /** All of it: the record as it is. */
  reads(row: RecordAccessRow): boolean
  /**
   * Only a reduced view of it (a sent mail's 「送ったことだけ」, outbound-mail.md "Who reads a sent mail"), for a row
   * `reads` refused. Absent = never.
   */
  stub?(row: RecordAccessRow): boolean
  prime(rows: readonly RecordAccessRow[]): void
}
export type ConcernedReading = (member: Member) => ConcernedCheck

/**
 * `recordReader`'s third argument for the few checks that ask about a **place** and nothing else — who may be handed
 * work at a place, whether an approver reads a request's folder — and for the concerned types' own services, which
 * ask the people afterwards. Never for an answer that shows a record.
 */
export const BY_PLACE = 'by-place' as const

/**
 * A sent mail's 「やりとり」 (its receipt) says what was sent, so it is read by the mail's rule — asked of the rule for
 * every `interaction` (a received message is not a receipt and the rule reads it by its place alone). Like
 * `CONCERNED_TYPES`, a road that hands in no rule reads no interaction at all: a new road that forgets the rule shows
 * too little, never a sent mail's subject (tests/unit/record-access-default-deny.test.ts).
 */
export const MAIL_RECEIPT_TYPE = 'interaction'

/**
 * What is made from a 「やりとり」 and copies its subject into its own title: a 返事のお願い (the 返事待ち of a mail sent
 * with 「返事を待つ」, or one made when their answer came). Made from a sent mail's receipt, it is read exactly as that
 * receipt, so it too is asked of the rule — and unreadable on a road without it. (A task made from a message is written
 * by its maker, not copied, and reads by its place.)
 */
export const MAIL_DERIVED_TYPES: readonly string[] = ['reply_request']

/** Whether a record of this type is asked of the rule (`ConcernedReading`) after its place: unreadable without it. */
export const asksRule = (type: string): boolean => CONCERNED_TYPES.has(type) || type === MAIL_RECEIPT_TYPE || MAIL_DERIVED_TYPES.includes(type)

export interface RecordReader {
  /** Whom it reads for (`readable-row.ts` checks a checked row is made for them). */
  readonly member: Member
  /** Built with `BY_PLACE`: it answers about a place, never about what may be shown (`readable-row.ts` refuses it). */
  readonly placeOnly: boolean
  record(row: RecordAccessRow): boolean
  /**
   * Readable only as a reduced view (`ConcernedCheck.stub`): `record` says false for it, so a road that does not ask
   * this shows nothing of it; a road that shows records (search, counts, the item, the hub, history) asks it and shows
   * the reduced view only (`services/records.ts` `recordSummaries`'s `reduced`).
   */
  stub(row: RecordAccessRow): boolean
  /** Before asking `record` of many rows (a page of candidates): reads the concerned types' facts in one go. Optional to call. */
  prime(rows: readonly RecordAccessRow[]): void
  /** A file of the company folder (a file link's target). */
  file(path: string): boolean
}

export function recordReader(member: Member, scopes: ScopeWithRules[], concerned?: ConcernedReading | typeof BY_PLACE): RecordReader {
  const perms: PermissionRepository = { getMemberRole: () => member.role, listScopes: () => scopes }
  const byId = new Map(scopes.map(s => [s.id, s]))
  const readable = (path: string) => resolveAccess(member.companyId, member.userId, path, perms).read
  const file = (path: string) => {
    const priv = findPrivateScope(scopes, path)
    if (priv && !canReadPrivateScope(priv, member.userId, member.role)) return false
    return readable(path)
  }
  /** By its place alone (owner-only, members-only, folder, private folder, file). */
  const byPlace = (r: RecordAccessRow): boolean => {
    // Before every role or folder rule: an owner-only record is its owner's alone.
    if (r.personalOwner !== null) return r.personalOwner === member.userId
    // …and a members-only record its listed members' (`!= null`: a row built without the field is not one).
    // One with an audience carries its folder's rule too (records.md "Audiences": a meeting's list and a 案件's folder).
    if (r.members != null) return onList(r, member.userId) && (r.audience == null || !r.folder || readable(r.folder))
    if (r.path === null) return r.scopeId === null && readable(r.folder ?? '')
    if (r.scopeId !== null) {
      const scope = byId.get(r.scopeId)
      // The folder is gone or no longer private: unreadable until the index catches up.
      if (!scope || scope.repoId === null) return false
      return canReadPrivateScope(scope, member.userId, member.role) && readable(r.path)
    }
    // A company-repository record is never inside a private folder (the path is reserved there).
    if (findPrivateScope(scopes, r.path)) return false
    return readable(r.path)
  }
  // Without the rule, a record of a concerned type is unreadable: a road that forgets it shows nothing too much.
  const concerns: ConcernedCheck | null = concerned === BY_PLACE ? null : concerned ? concerned(member) : { reads: () => false, prime: () => {} }
  // A 「やりとり」 may be a sent mail's (`MAIL_RECEIPT_TYPE`, outbound-mail.md "Who reads a sent mail"): asked of the
  // rule like the concerned types, so a road without it reads no interaction at all (default deny, not by place).
  const asks = (r: RecordAccessRow): boolean => asksRule(r.type)
  // No id: a place asked about, not a record.
  const near = (r: RecordAccessRow): boolean => member.recordsWithin === undefined || r.id === '' || member.recordsWithin.has(r.id)
  return {
    member: { companyId: member.companyId, userId: member.userId, role: member.role },
    placeOnly: concerned === BY_PLACE,
    record: r => near(r) && withinAudiences(r, member) && byPlace(r) && (concerns === null || !asks(r) || concerns.reads(r)),
    stub: r => near(r) && concerns !== null && !!concerns.stub && asks(r) && withinAudiences(r, member) && byPlace(r) && !concerns.reads(r) && concerns.stub(r),
    prime: rows => {
      if (concerns === null) return
      const of = rows.filter(asks)
      if (of.length > 0) concerns.prime(of)
    },
    file,
  }
}

/**
 * A read check that can be primed: `readableCandidates` (records.ts) hands it each page of candidates before asking it
 * row by row, so the concerned types' facts are read a page at a time (`RecordReader.prime`).
 */
export type KeepRow = ((r: RecordAccessRow) => boolean) & { prime?: (rows: readonly RecordAccessRow[]) => void }
export function keepPrimed(reader: RecordReader, keep: (r: RecordAccessRow) => boolean): KeepRow {
  return Object.assign((r: RecordAccessRow) => keep(r), { prime: reader.prime })
}

/** The rows, after `reader.prime` has read the concerned types' facts for all of them at once. */
export function primed<T extends RecordAccessRow>(reader: RecordReader, rows: T[]): T[] {
  reader.prime(rows)
  return rows
}

/**
 * Which of these members read the record now — `recordReader` per member, once
 * per call (an owner-only record: its owner alone, a members-only record: the listed among them,
 * without evaluating anyone).
 * For "who should hear of a change" (services/record-signal.ts).
 */
export function recordReaders(
  companyId: string, row: RecordAccessRow, members: Array<{ userId: string; role: Role }>, scopes: ScopeWithRules[],
  concerned?: ConcernedReading | typeof BY_PLACE,
): string[] {
  // With an audience or of a concerned type: asked one by one (owner-only and members-only keep their own rule there too).
  if (row.audience || row.typeAudience != null || (concerned !== BY_PLACE && asksRule(row.type))) return members.filter(m => recordReader({ companyId, userId: m.userId, role: m.role }, scopes, concerned).record(row)).map(m => m.userId)
  if (row.personalOwner !== null) return members.some(m => m.userId === row.personalOwner) ? [row.personalOwner] : []
  if (row.members != null) return members.filter(m => onList(row, m.userId)).map(m => m.userId)
  return members.filter(m => recordReader({ companyId, userId: m.userId, role: m.role }, scopes).record(row)).map(m => m.userId)
}

/**
 * Whether `member`, as their membership is **now**, reads record `recordId` now — for a service that awaited something
 * outside after its first check (second authorization review #3): the role is read again (`roleOf`; none = no longer a
 * member) and the record, its place and its list are read again; `recordReader` decides, as everywhere. A record
 * removed meanwhile is not read.
 */
export function readsRecordNow(
  handle: {
    records: { byIds(ids: string[]): Array<RecordAccessRow & { removedAt: string | null }>; settings(): { enabled: boolean } }
    scopes: { listWithRules(): ScopeWithRules[] }
  },
  member: Member, recordId: string, roleOf: (companyId: string, userId: string) => Role | null,
  concerned?: ConcernedReading,
): boolean {
  // The company's records switched off: nothing of a record is answered, as the record routes refuse (Codex round 2).
  if (!handle.records.settings().enabled) return false
  const role = roleOf(member.companyId, member.userId)
  if (role === null) return false
  const row = handle.records.byIds([recordId])[0]
  return !!row && row.removedAt === null && recordReader({ ...member, role }, handle.scopes.listWithRules(), concerned).record(row)
}

/**
 * The record `id` and those one step from it that `reader` is shown: linked either way, or pointed at by a field — its
 * own, or one of `types`' (a quote that names its deal holds no link). Read anew at each call: a link taken off, or a
 * record no longer readable, is out at the next one. Two steps away is never in.
 */
export function recordsOneStepFrom(
  records: Pick<RecordRepository, 'byIds' | 'linksFrom' | 'linksTo' | 'states' | 'candidates'>,
  reader: Pick<RecordReader, 'record' | 'stub'>, id: string, types: readonly TypeDefinition[],
): ReadonlySet<string> {
  const own = records.byIds([id])[0]
  if (!own || own.removedAt !== null || !reader.record(own)) return new Set()
  const pointing = (t: TypeDefinition) => Object.entries(t.fields).filter(([, f]) => f.kind === 'record').map(([name]) => name)
  const linkedFrom = records.linksFrom([id]).flatMap(l => (l.targetId === null ? [] : [l.targetId]))
  const ownType = types.find(t => t.name === own.type)
  const fields = ownType ? parsedFields(records.states([id])[0]?.fields) : {}
  const named = ownType ? pointing(ownType).map(name => fields[name]).filter((v): v is string => typeof v === 'string' && v !== '') : []
  const back = types.flatMap(t => pointing(t).flatMap(name => records.candidates({ types: [t.name], fields: [{ name, values: [id] }] }, POINTED_AT_MOST).map(r => r.id)))
  const near = records.byIds([...new Set([...linkedFrom, ...records.linksTo([id]).map(l => l.sourceId), ...named, ...back])])
  return new Set([id, ...near.filter(r => r.removedAt === null && (linkAllowed(own, r) || linkAllowed(r, own)) && (reader.record(r) || reader.stub(r))).map(r => r.id)])
}
const POINTED_AT_MOST = 2000
const parsedFields = (raw: string | undefined): Record<string, unknown> => { try { return raw ? JSON.parse(raw) as Record<string, unknown> : {} } catch { return {} } }

/** May a link from `source` to `target` be shown or followed at all (for anyone)? */
export function linkAllowed(source: { scopeId: string | null }, target: { scopeId: string | null }): boolean {
  return target.scopeId === null || target.scopeId === source.scopeId
}
