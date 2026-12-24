/**
 * 見られる人 for many records and files at once (`POST …/viewers`, for the
 * lists: plan「新しい画面のデモ」K サーバー乙 ②; `.claude/rules/records.md`
 * "Who can see it"). The phrase is shared/core/viewers.ts; who reads what is
 * exactly `recordReader` (services/record-access.ts), evaluated for every
 * member of the company.
 *
 * No leaks (owner decision B, records.md "No leaks"):
 * - a record the caller cannot read is left out of the answer (as if it did
 *   not exist), so a private folder's name only ever reaches its readers;
 * - `cannotOpen` (who reads a record but not a file linked to it) is a count
 *   only, for a record and paths the caller reads;
 * - files are judged over the folders the caller can see: a private folder
 *   or a read-restricted place they cannot read is treated as not there
 *   (scopesKnownTo, as company-files does), so a
 *   path inside one is answered exactly like a path that does not exist —
 *   asking cannot tell that a folder is private, nor name it.
 *
 * A members-only record (records.md "Members-only records") is judged by its own list, outside
 * the per-place cache (every such record has folder null: the cache would mix them up).
 *
 * Cost: the members' readers are built once per request, and the readers of
 * an item are computed once per set of folders above it (items in the same
 * place share one answer), so a list of 200 rows costs a few evaluations.
 */
import { findPrivateScope, FULL_ACCESS_ROLES, isSameOrAncestorPath, normalizeScopePath, scopesKnownTo, type ScopeWithRules } from '../../shared/core/permissions'
import { pathKey } from '../../shared/core/paths'
import { VIEWERS_LIMITS, viewersLabel, type ViewersLabel } from '../../shared/core/viewers'
import type { CanOpenAnswer, ViewersAnswer } from '../../shared/types/viewers'
import { fileLinkPath, isPersonalPath } from '../../shared/core/records'
import type { AccountDirectory } from '../ports/accounts'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordRow } from '../ports/records'
import type { MembershipRepository } from '../ports/memberships'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { asksRule, recordReader, recordReaders, type RecordReader, type ConcernedReading } from './record-access'
import { currentTypes } from './record-index'
import { implementsInterface } from '../../shared/core/record-types'

export interface ViewersDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  companyData: CompanyDataSource
  memberships: MembershipRepository
  accounts: AccountDirectory
  /** A plugin role's words on a type (「法務」), for a type that says who reads it; absent or null = its name. */
  roleLabel?: (companyId: string, type: string, role: string) => string | null
  /** Whether the company has the shared folder (server.md "Companies without a shared folder"); absent = it has. */
  hasCompanyFolder?: (companyId: string) => boolean
}

/** The one answer for every path that is not answered (owner decision B: nothing tells them apart). */
const NOBODY: CanOpenAnswer = Object.freeze({ canOpen: [], linkable: false }) as CanOpenAnswer

/**
 * The folders a member can see: a private folder they cannot read (and every rule inside it) is not there, so a path
 * inside one is judged exactly like a path that does not exist — asking cannot tell it is private, nor name it.
 */
function visibleScopes(member: Member, all: ScopeWithRules[]): ScopeWithRules[] {
  // Every gate the member cannot read — a private folder, or a read-restricted place of a company without the shared
  // folder — with everything inside it (shared/core isHiddenFrom: one rule for every path that must not tell a place exists).
  return scopesKnownTo(all, member.userId, member.role)
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const stringList = (v: unknown, max: number): string[] | null | 'too-many' => {
  if (v === undefined) return []
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x.length > 0 && x.length <= 1000)) return null
  const unique = [...new Set(v as string[])]
  return unique.length > max ? 'too-many' : unique
}

export function createViewersService(deps: ViewersDeps) {
  /** The phrases for `rows` and `files` as `member` is told them; what they cannot read is left out. */
  function answer(member: Member, rows: readonly RecordRow[], files: readonly string[], linked: { record: string; paths: string[] } | null): ViewersAnswer {
    const handle = deps.companyData.forCompany(member.companyId)
    const all = handle.scopes.listWithRules()
    // The folders the caller can see: an unreadable private folder (and every rule inside it) is not there.
    const scopes = visibleScopes(member, all)

    const members = deps.memberships.listByCompany(member.companyId)
    const readers: Array<{ userId: string; reader: RecordReader }> = members.map(m => ({
      userId: m.user_id, reader: recordReader({ companyId: member.companyId, userId: m.user_id, role: m.role }, scopes, deps.concerned),
    }))
    const caller = recordReader(member, scopes, deps.concerned)
    // Records are judged over every folder: a server record may now sit in a private folder (a 非公開
    // 案件・プロジェクト and its tasks, records.md "Private 案件・プロジェクト"), which `scopes` leaves out for a
    // non-reader — read through it, the record would look like everyone's.
    const callerOverAll = recordReader(member, all, deps.concerned)
    // Someone who joins next, named nowhere: a place they could not read was opened to some people only.
    const newcomer = recordReader({ companyId: member.companyId, userId: '', role: 'member' }, scopes, deps.concerned)
    const fullAccess = new Set(members.filter(m => FULL_ACCESS_ROLES.has(m.role)).map(m => m.user_id))
    const departments = handle.departments.list().map(d => ({ id: d.id, name: d.name, key: pathKey(d.folder) }))
    const departmentMembers = new Map<string, string[]>()
    const names = new Map<string, string>()
    const nameOf = (userId: string) => {
      if (!names.has(userId)) {
        const a = deps.accounts.byIds([userId]).get(userId)
        names.set(userId, a?.name?.trim() || a?.email?.split('@')[0] || 'メンバー')
      }
      return names.get(userId)!
    }

    /** The folders above a path (what decides who reads it), as a cache key. */
    const placeOf = (path: string): string => {
      const normalized = normalizeScopePath(path) ?? path
      return scopes.filter(s => isSameOrAncestorPath(s.path, normalized) || isSameOrAncestorPath(s.path, path)).map(s => s.id).sort().join(',')
    }
    const departmentOf = (path: string) => {
      const top = pathKey(path.split('/').find(p => p !== '') ?? '')
      const d = top ? departments.find(x => x.key === top) : undefined
      if (!d) return null
      if (!departmentMembers.has(d.id)) departmentMembers.set(d.id, handle.tasks.departmentMemberIds(d.id))
      return { name: d.name, memberIds: departmentMembers.get(d.id)! }
    }
    const cache = new Map<string, ViewersLabel>()
    const label = (key: string, path: string, privateFolder: ScopeWithRules | null, canRead: (r: RecordReader) => boolean): ViewersLabel => {
      const known = cache.get(key)
      if (known) return known
      const value = viewersLabel({
        viewerId: member.userId,
        readers: readers.filter(r => canRead(r.reader)).map(r => r.userId),
        ownerOnly: false,
        narrowed: !canRead(newcomer),
        companyMembers: members.length,
        privateFolder: privateFolder?.path ?? null,
        department: departmentOf(path),
        fullAccess,
        nameOf,
      })
      cache.set(key, value)
      return value
    }

    const types = currentTypes(handle.records)
    const bundleTypes = new Set([...types.values()].filter(t => implementsInterface(t.definition, 'bundle')).map(t => t.definition.name))
    const out: ViewersAnswer = { records: {}, files: {} }
    for (const row of rows) {
      if (!callerOverAll.record(row)) continue
      if (row.personalOwner !== null) {
        out.records[row.id] = viewersLabel({
          viewerId: member.userId, readers: [member.userId], ownerOnly: true, companyMembers: members.length,
          privateFolder: null, department: null, fullAccess, nameOf,
        })
        continue
      }
      // Members-only (records.md "Members-only records"): its own list decides, never the place —
      // before the per-place cache, which would hand one record's readers to another.
      // One with an audience (records.md "Audiences") likewise: its readers are the place's and the audience's.
      // A record of a concerned type (an approval request, an outbound draft: record-access.ts `asksRule`) too —
      // read by its people, not its place — so a mixed batch never labels it with a task's readers or the other way.
      // A type that says who reads it (`typeAudience`: its 担当, its roles): its own people, in the type's words.
      if (row.members !== null || row.audience !== null || row.typeAudience !== null || asksRule(row.type)) {
        const def = row.typeAudience !== null ? types.get(row.type)?.definition : undefined
        const named = row.typeAudience?.map(s => (s.type === 'field' ? def?.fields[s.id]?.label : deps.roleLabel?.(member.companyId, row.type, s.id)) ?? s.id)
        out.records[row.id] = viewersLabel({
          viewerId: member.userId, readers: readers.filter(r => r.reader.record(row)).map(r => r.userId), ownerOnly: false,
          companyMembers: members.length, privateFolder: null, department: null, fullAccess, nameOf, ...(named ? { named } : {}),
          narrowed: row.members !== null || asksRule(row.type) || !row.audience?.subjects.some(s => s.type === 'everyone'),
        })
        continue
      }
      const path = row.path ?? row.folder ?? ''
      const key = `record|${row.path === null ? 'server' : 'file'}|${row.scopeId ?? ''}|${placeOf(path)}`
      const priv = row.scopeId !== null ? scopes.find(s => s.id === row.scopeId) ?? null : findPrivateScope(scopes, path)
      // A 非公開 案件・プロジェクト in its own private folder: 「『<title>』の参加者（N人）」 (records.md "Private
      // 案件・プロジェクト"), outside the per-place cache (its tasks there keep the folder's phrase).
      if (priv && row.path === null && row.folder !== null && pathKey(priv.path) === pathKey(row.folder) && bundleTypes.has(row.type)) {
        out.records[row.id] = viewersLabel({
          viewerId: member.userId, readers: readers.filter(r => r.reader.record(row)).map(r => r.userId), ownerOnly: false,
          companyMembers: members.length, privateFolder: priv.path, privateProject: row.title, department: null, fullAccess, nameOf,
        })
        continue
      }
      out.records[row.id] = label(key, path, priv, r => r.record(row))
    }
    for (const path of files) {
      if (!caller.file(path)) continue
      out.files[path] = label(`file|${placeOf(path)}`, path, findPrivateScope(scopes, path), r => r.file(path))
    }
    // 「〇人はこのファイルを開けません」: who reads the record but not a path linked to it — a number only,
    // for a record the caller reads and paths the caller reads (anything else is left out).
    if (linked) {
      const row = handle.records.byIds([linked.record])[0]
      if (row && callerOverAll.record(row)) {
        const recordReaders = row.personalOwner !== null ? [] : readers.filter(r => r.reader.record(row))
        const cannotOpen: Record<string, number> = {}
        for (const path of linked.paths) {
          if (!caller.file(path)) continue
          const n = recordReaders.filter(r => !r.reader.file(path)).length
          if (n > 0) cannotOpen[path] = n
        }
        out.cannotOpen = cannotOpen
      }
    }
    return out
  }

  return {
    /**
     * POST …/viewers { records?: string[], files?: string[] } (any member) → the phrase per record
     * id and per file path the caller can see; anything else is left out.
     */
    labels(member: Member, body: unknown): Outcome<ViewersAnswer> {
      if (!isObject(body)) return refuse('bad-request', 'Body must be { records?: string[], files?: string[], linked?: { record, paths } }')
      const recordIds = stringList(body.records, VIEWERS_LIMITS.records)
      const files = stringList(body.files, VIEWERS_LIMITS.files)
      if (recordIds === null || files === null) return refuse('bad-request', 'records and files must be lists of strings')
      if (recordIds === 'too-many' || files === 'too-many') {
        return refuse('bad-request', `At most ${VIEWERS_LIMITS.records} records and ${VIEWERS_LIMITS.files} files at once`)
      }
      let linked: { record: string; paths: string[] } | null = null
      if (body.linked !== undefined) {
        const l = body.linked
        const paths = isObject(l) ? stringList(l.paths, VIEWERS_LIMITS.files) : null
        if (!isObject(l) || typeof l.record !== 'string' || l.record.length === 0 || l.record.length > 200 || paths === null) {
          return refuse('bad-request', 'linked must be { record: string, paths: string[] }')
        }
        if (paths === 'too-many') return refuse('bad-request', `At most ${VIEWERS_LIMITS.files} linked paths at once`)
        linked = { record: l.record, paths }
      }
      return ok(answer(member, deps.companyData.forCompany(member.companyId).records.byIds(recordIds), files, linked))
    },

    /**
     * Who reads one record — also one not made yet, by the row it would have (services/create-join.ts): the phrase and
     * the member ids (for the server's own comparison, never answered). Null when `member` does not read it.
     */
    ofRow(member: Member, row: RecordRow): { label: ViewersLabel; readers: string[] } | null {
      const label = answer(member, [row], [], null).records[row.id]
      if (!label) return null
      const scopes = deps.companyData.forCompany(member.companyId).scopes.listWithRules()
      const members = deps.memberships.listByCompany(member.companyId).map(m => ({ userId: m.user_id, role: m.role }))
      return { label, readers: recordReaders(member.companyId, row, members, scopes, deps.concerned) }
    },

    /**
     * POST …/viewers/can-open { path, userIds } (とまり design N19, piece U5: 「人に見てもらう」): which of the asked members
     * could open a file the caller reads — told to the caller alone, ids only (names come from the member list the caller
     * already has). Judged, like `labels`' files, **over the folders the caller can see** (`visibleScopes`): a path inside
     * a private folder the caller does not read is answered exactly as the same path would be if that folder did not
     * exist — the place around it decides — so neither `canOpen` nor `linkable` tells it is private (Codex review: judged
     * over every folder, a hidden one answered nobody while a missing path beside it answered its department).
     * A path the caller does not read otherwise (a place denied: as `labels` leaves it out), a `.personal/` one (on the
     * caller's Mac only) and a company without the shared folder (a path on one PC) answer `NOBODY`.
     * `linkable`: a やること may link it (never a file inside a private folder: records.md "Linking files later").
     */
    canOpen(member: Member, body: unknown): Outcome<CanOpenAnswer> {
      if (!isObject(body) || typeof body.path !== 'string' || body.path.length === 0 || body.path.length > 1000) {
        return refuse('bad-request', 'Body must be { path: string, userIds: string[] }')
      }
      const userIds = stringList(body.userIds, VIEWERS_LIMITS.people)
      if (userIds === null) return refuse('bad-request', 'Body must be { path: string, userIds: string[] }')
      if (userIds === 'too-many') return refuse('bad-request', `At most ${VIEWERS_LIMITS.people} people at once`)
      const path = fileLinkPath(body.path)
      if (path === null || isPersonalPath(path)) return ok(NOBODY)
      if (deps.hasCompanyFolder && !deps.hasCompanyFolder(member.companyId)) return ok(NOBODY)
      const scopes = visibleScopes(member, deps.companyData.forCompany(member.companyId).scopes.listWithRules())
      if (!recordReader(member, scopes, deps.concerned).file(path)) return ok(NOBODY)
      const roles = new Map(deps.memberships.listByCompany(member.companyId).map(m => [m.user_id, m.role]))
      const canOpen = userIds.filter(userId => {
        const role = roles.get(userId)
        return role !== undefined && recordReader({ companyId: member.companyId, userId, role }, scopes, deps.concerned).file(path)
      })
      return ok({ canOpen, linkable: findPrivateScope(scopes, path) === null })
    },
  }
}

export type ViewersService = ReturnType<typeof createViewersService>
