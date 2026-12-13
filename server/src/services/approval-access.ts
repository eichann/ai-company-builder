/**
 * Who reads an approval request (承認のお願い) — the one copy of the rule (approvals.md "Reading"; security review
 * 2026-12-13 #1, #2). Its own API (`services/approvals.ts`) and every other road to a record (`recordReader` with
 * `concernedReading`: search, counts, a record, the hub, history, back links, 決めること, notices, the AI's tools, a
 * card's precedents) ask this, so a request is never shown wider through one road than through another.
 *
 * Who: whoever reads its folder (`recordReader`, asked by the caller) **and** is its requester, the person asked,
 * someone who qualifies to approve it (themselves or as the delegate of an absent member), an owner / admin — or,
 * for reading only, whoever reads the source of a create of a record (its basis meeting): the people a merged
 * request is told of.
 */
import { isSkillSharePayload, mayApprove, type ApprovalPayload, type ApproverSpec, type PluginApprovalPayload } from '../../shared/core/approvals'
import { isSameOrAncestorPath } from '../../shared/core/paths'
import { FULL_ACCESS_ROLES, isHiddenFrom } from '../../shared/core/permissions'
import type { LedgerValue } from '../../shared/core/record-ledger'
import { resolveSource, sourceRecordId, type Source } from '../../shared/core/source-slots'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { RecordAccessRow, RecordLinkRow, RecordStateRow } from '../ports/records'
import type { Member } from './access'
import type { FixedPayloadRow } from '../ports/fixed-payloads'
import type { FixedPayloadService } from './fixed-payloads'
import { recordReader, type ConcernedCheck, type ConcernedReading } from './record-access'

export const APPROVAL_TYPE = 'approval'

/** Who holds a business role (plan C3), bound once by composition/plugins.ts through `useRoles`. */
export interface ApprovalRoleHolders {
  holders(companyId: string, pluginId: string, role: string, bundleId: string | null): string[]
  label(companyId: string, pluginId: string, role: string): string | null
}

/** What the rule reads of a request: its stored fields and links, nothing of its content but the source. */
export interface ApprovalFacts {
  folder: string | null
  fields: Record<string, LedgerValue>
  /** `role:<name>` for `approver_rule: role` (approval version 5, plan C3); anything unreadable is the strictest (admin). */
  rule: ApproverSpec
  requestedBy: string
  /** The business plugin whose operation it is (from `operation`: `<plugin>.<operation>`). */
  pluginId: string
  /** The まとまり of the work (its `bundle` link), for a role's override. */
  bundle: string | null
}

export interface ApprovalAccessDeps {
  companyData: CompanyDataSource
  fixed: Pick<FixedPayloadService, 'current' | 'currentOf'>
  managedFolders: (companyId: string, userId: string) => string[]
  /** The absent members this member covers today (services/absences.ts); none without it. */
  actsFor?: (companyId: string, userId: string) => string[]
}

/** Rows read in one go when a page of candidates is primed (well under SQLite's bound on parameters). */
const PRIME_CHUNK = 500

const str = (v: LedgerValue | undefined): string | null => (typeof v === 'string' ? v : null)
export const roleOfSpec = (s: ApproverSpec): string | null => (s.startsWith('role:') ? s.slice('role:'.length) : null)

/**
 * The source of a create of a record (plugins.md "Creates": `create_deal`) — its meeting (the
 * basis), by the one order of `shared/core/source-slots.ts` — or null: an update, or a create
 * from nothing, has none (each request stands alone, as before).
 */
export function createSourceOf(payload: PluginApprovalPayload): Source | null {
  if (!payload.create || payload.record !== null) return null
  return resolveSource({ meeting: payload.basis?.meetingId ?? null })
}

export function createApprovalAccess(deps: ApprovalAccessDeps) {
  let roles: ApprovalRoleHolders | null = null

  const holdsRole = (companyId: string, a: Pick<ApprovalFacts, 'rule' | 'pluginId' | 'bundle'>, userId: string): boolean => {
    const role = roleOfSpec(a.rule)
    return role !== null && roles !== null && roles.holders(companyId, a.pluginId, role, a.bundle).includes(userId)
  }
  /**
   * Whether `userId` manages the department the request's folder is in — never through a gate (a private folder, a
   * read-restricted place) at or above it they do not read (`isHiddenFrom`, owner decision 2026-12-13, private-folders.md
   * "Names never leak"): managing a department does not reach into such a place. `role`: an absentee's is not known
   * here, so a delegate is judged as a member (never wider).
   */
  const managesFolder = (companyId: string, userId: string, role: string, folder: string | null) => {
    if (folder === null || folder === '') return false
    const key = folder.normalize('NFC')
    if (!deps.managedFolders(companyId, userId).some(f => isSameOrAncestorPath(f, key))) return false
    return !isHiddenFrom(deps.companyData.forCompany(companyId).scopes.listWithRules(), key, userId, role)
  }
  /** Only the rules that ask it (`self`, `dept_manager`) look the department up. */
  const asksManager = (a: ApprovalFacts) => a.rule === 'self' || a.rule === 'dept_manager'

  /** The request's current fixed content, when it is a plugin operation's (a Skill asked to be shared has no source). */
  function pluginPayloadOf(companyId: string, id: string): PluginApprovalPayload | null {
    return pluginPayloadIn(deps.fixed.current(companyId, 'approval', id))
  }
  function pluginPayloadIn(row: FixedPayloadRow | null | undefined): PluginApprovalPayload | null {
    if (!row || row.canonical === null) return null
    try {
      const p = JSON.parse(row.canonical) as ApprovalPayload
      return isSkillSharePayload(p) ? null : p
    } catch { return null }
  }

  /** The facts of a request (null: no state or unreadable fields — read by nobody). */
  function factsOf(handle: CompanyData, row: Pick<RecordAccessRow, 'id' | 'folder'>): ApprovalFacts | null {
    return factsFrom(row, handle.records.states([row.id])[0], handle.records.linksFrom([row.id]))
  }
  function factsFrom(row: Pick<RecordAccessRow, 'id' | 'folder'>, s: RecordStateRow | undefined, links: readonly RecordLinkRow[]): ApprovalFacts | null {
    if (!s) return null
    let fields: Record<string, LedgerValue> = {}
    try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { return null }
    const roleName = fields.approver_rule === 'role' ? str(fields.approver_role) : null
    const rule: ApproverSpec = roleName ? `role:${roleName}` : (['self', 'dept_manager', 'admin'] as const).find(r => r === fields.approver_rule) ?? 'admin'
    const operation = str(fields.operation) ?? ''
    return {
      folder: row.folder, fields, rule, requestedBy: str(fields.requested_by) ?? '',
      pluginId: operation.includes('.') ? operation.slice(0, operation.indexOf('.')) : '',
      bundle: links.find(l => l.name === 'bundle')?.targetId ?? null,
    }
  }

  /**
   * Whether `member` qualifies to approve this request, by the server's own
   * data — themselves, or as the delegate of an absent member who would
   * (records.md "Absence and the delegate"; `actsFor` is the one resolution
   * point): the absentee's request (`self`), their department (`dept_manager`)
   * or a request asked of them; never the absentee's admin role. `onBehalfOf`
   * names that absentee (the ledger's 「代わりに承認（本来は X）」).
   */
  function standing(member: Member, a: ApprovalFacts): { ok: boolean; onBehalfOf: string | null } {
    const own = mayApprove(a.rule, {
      isRequester: a.requestedBy === member.userId,
      isDeptManager: asksManager(a) && managesFolder(member.companyId, member.userId, member.role, a.folder),
      isAdmin: FULL_ACCESS_ROLES.has(member.role),
      holdsRole: holdsRole(member.companyId, a, member.userId),
    })
    if (own) return { ok: true, onBehalfOf: null }
    for (const absentee of deps.actsFor?.(member.companyId, member.userId) ?? []) {
      const asThem = a.fields.assignee === absentee || mayApprove(a.rule, {
        isRequester: a.requestedBy === absentee,
        isDeptManager: asksManager(a) && managesFolder(member.companyId, absentee, 'member', a.folder),
        isAdmin: false,
        // A delegate stands in for an absent role holder too (plan C3).
        holdsRole: holdsRole(member.companyId, a, absentee),
      })
      if (asThem) return { ok: true, onBehalfOf: absentee }
    }
    return { ok: false, onBehalfOf: null }
  }

  /** Whether the member reads the source's own record (a meeting: never a concerned type, so the plain reader). */
  function readsSource(member: Member, handle: CompanyData, source: Source): boolean {
    const row = handle.records.byIds([sourceRecordId(source)])[0]
    return !!row && row.removedAt === null && recordReader(member, handle.scopes.listWithRules()).record(row)
  }

  /** Requester, the person asked, an owner / admin, or someone who qualifies — what the request's own fields say. */
  const involvedIn = (member: Member, a: ApprovalFacts): boolean =>
    a.requestedBy === member.userId || a.fields.assignee === member.userId || FULL_ACCESS_ROLES.has(member.role) || standing(member, a).ok

  /**
   * Whether `member` is among the request's people — the place is the caller's to ask (`recordReader`). `reading`:
   * looking at it (a card, a read, every other road) — then also whoever reads the source of a create of a record.
   */
  function involves(member: Member, handle: CompanyData, id: string, a: ApprovalFacts, reading: boolean): boolean {
    if (involvedIn(member, a)) return true
    if (!reading) return false
    const payload = pluginPayloadOf(member.companyId, id)
    const source = payload ? createSourceOf(payload) : null
    return !!source && readsSource(member, handle, source)
  }

  /**
   * The rule for `recordReader` (`ConcernedReading`, approval rows only): reading, once per record per reader. `prime`
   * decides a page of candidates with a few queries per 500 rows (states, links, then — for those the fields do not
   * settle — fixed contents and source records), not a few per row; a row not primed is decided alone.
   */
  const reading = (member: Member): ConcernedCheck => {
    const handle = deps.companyData.forCompany(member.companyId)
    const seen = new Map<string, boolean>()
    const decide = (rows: readonly RecordAccessRow[]): void => {
      const todo = [...new Map(rows.filter(r => !seen.has(r.id)).map(r => [r.id, r])).values()]
      for (let i = 0; i < todo.length; i += PRIME_CHUNK) {
        const chunk = todo.slice(i, i + PRIME_CHUNK)
        const ids = chunk.map(r => r.id)
        const states = new Map(handle.records.states(ids).map(st => [st.recordId, st]))
        const linksOf = new Map<string, RecordLinkRow[]>()
        for (const l of handle.records.linksFrom(ids)) linksOf.set(l.sourceId, [...(linksOf.get(l.sourceId) ?? []), l])
        const open: string[] = []
        for (const r of chunk) {
          const a = factsFrom(r, states.get(r.id), linksOf.get(r.id) ?? [])
          if (!a) seen.set(r.id, false)
          else if (involvedIn(member, a)) seen.set(r.id, true)
          else open.push(r.id)
        }
        if (open.length === 0) continue
        // Not among its people by its fields: read only through the source of a create (its basis meeting).
        const sources = new Map<string, string>()
        for (const f of deps.fixed.currentOf(member.companyId, 'approval', open)) {
          const payload = pluginPayloadIn(f)
          const source = payload ? createSourceOf(payload) : null
          if (source) sources.set(f.ownerId, sourceRecordId(source))
        }
        const sourceRows = new Map(handle.records.byIds([...new Set(sources.values())]).map(r => [r.id, r]))
        const reader = sourceRows.size > 0 ? recordReader(member, handle.scopes.listWithRules()) : null
        for (const id of open) {
          const src = sources.has(id) ? sourceRows.get(sources.get(id)!) : undefined
          seen.set(id, !!src && src.removedAt === null && !!reader && reader.record(src))
        }
      }
    }
    return {
      reads: row => {
        if (!seen.has(row.id)) decide([row])
        return seen.get(row.id) === true
      },
      prime: decide,
    }
  }

  return {
    /** Bound once by the plugins lane (composition/plugins.ts): who holds a business role (plan C3). */
    useRoles(r: ApprovalRoleHolders): void { roles = r },
    /** The business roles' holders once bound (null until then: a role falls back to owners / admins). */
    roles: (): ApprovalRoleHolders | null => roles,
    holdsRole,
    factsOf,
    standing,
    involves,
    reading,
  }
}

export type ApprovalAccess = ReturnType<typeof createApprovalAccess>

/**
 * The rule `recordReader` takes for every concerned type (`CONCERNED_TYPES`): an approval request by
 * `approval.reading`, an outbound draft by its author alone (outbound-mail.md "Drafts and versions": 「Only the author
 * sees … a draft」; review #7 — its subject was readable to everyone at its place). Once a send of it started
 * (`sending`, `sent`, `unknown` in the send ledger — even while its record still says `draft`, or after an unknown
 * send's draft was discarded) or its record left `draft` / `discarded`, it is read at its place as before:
 * 「すでに〇〇さんが送りました」 / 「送ろうとしました」 judge from those same sends, and their ［開く］ relies on it.
 */
export function concernedReadingOf(companyData: CompanyDataSource, approval: Pick<ApprovalAccess, 'reading'>): ConcernedReading {
  return member => {
    const approvals = approval.reading(member)
    const handle = companyData.forCompany(member.companyId)
    const records = handle.records
    const drafts = new Map<string, boolean>()
    const decideDrafts = (ids: string[]): void => {
      for (let i = 0; i < ids.length; i += PRIME_CHUNK) {
        const chunk = ids.slice(i, i + PRIME_CHUNK)
        for (const id of chunk) drafts.set(id, false)
        // A send that started (sent, sending, unknown) makes it a mail at its place, whatever its record's state says —
        // the sends 「すでに〇〇さんが送りました」/「送ろうとしました」 name, so that notice's ［開く］ always opens.
        const started = new Set(handle.outbound.withStartedSend(chunk))
        for (const f of records.stateFields(chunk, ['requested_by'])) {
          drafts.set(f.recordId, started.has(f.recordId) || (f.state !== 'draft' && f.state !== 'discarded') || f.values.requested_by === member.userId)
        }
      }
    }
    return {
      reads: row => {
        if (row.type === APPROVAL_TYPE) return approvals.reads(row)
        if (row.type === 'outbound_message') {
          if (!drafts.has(row.id)) decideDrafts([row.id])
          return drafts.get(row.id) === true
        }
        return false
      },
      prime: rows => {
        approvals.prime(rows.filter(r => r.type === APPROVAL_TYPE))
        decideDrafts([...new Set(rows.filter(r => r.type === 'outbound_message' && !drafts.has(r.id)).map(r => r.id))])
      },
    }
  }
}
