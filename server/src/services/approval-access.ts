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
import { askersOf } from '../../shared/core/ok-askers'
import { APPROVER_RULES, isPluginOperationPayload, isRecordActionPayload, mayApprove, notAskersOk, SKILL_SHARE_OPERATION, type ApprovalPayload, type ApproverSpec, type PluginApprovalPayload } from '../../shared/core/approvals'
import { isSameOrAncestorPath } from '../../shared/core/paths'
import { FULL_ACCESS_ROLES, isHiddenFrom } from '../../shared/core/permissions'
import type { LedgerValue } from '../../shared/core/record-ledger'
import { notAskers, readOkBy } from '../../shared/core/type-rules'
import { resolveSource, sourceRecordId, type Source } from '../../shared/core/source-slots'
import type { CompanyData, CompanyDataSource } from '../ports/company-data'
import type { RecordAccessRow, RecordRepository, RecordLinkRow, RecordStateRow } from '../ports/records'
import type { Member } from './access'
import type { FixedPayloadRow } from '../ports/fixed-payloads'
import type { FixedPayloadService } from './fixed-payloads'
import { BY_PLACE, inAudience, recordReader, type ConcernedCheck, type ConcernedReading } from './record-access'
import { mailReadingOf, NARROWEST_MAIL_READING, type MailReadingDeps } from './mail'

export const APPROVAL_TYPE = 'approval'

/** Who holds a business role (plan C3), bound once by composition/plugins.ts through `useRoles`. */
export interface ApprovalRoleHolders {
  holders(companyId: string, pluginId: string, role: string, bundleId: string | null): string[]
  label(companyId: string, pluginId: string, role: string): string | null
}

/** What the rule reads of a request: its stored fields and links, nothing of its content but the source. */
export interface ApprovalFacts {
  id: string
  folder: string | null
  fields: Record<string, LedgerValue>
  /**
   * `role:<name>` for `approver_rule: role` (approval version 5, plan C3); anything unreadable is the strictest (admin).
   * Stored with `other:` before it (`storedApprover`), read here without: whose OK it is not is the request's rules' to say.
   */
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

/** Whether someone may approve a request; `asker`: they would, but it is their own (`other:`). */
export interface Standing { ok: boolean; onBehalfOf: string | null; asker?: true }

/** The rule a request's fields hold (`storedApprover` wrote them), read without `other:`. */
function approverStored(fields: Readonly<Record<string, LedgerValue>>): ApproverSpec {
  if (fields.approver_rule !== 'role') return APPROVER_RULES.find(r => r === fields.approver_rule) ?? 'admin'
  const stored = str(fields.approver_role)
  if (!stored) return 'admin'
  const { who, notAsker } = readOkBy(stored)
  if (!notAsker) return `role:${who}`
  return who.startsWith('role:') ? who as ApproverSpec : APPROVER_RULES.find(r => r === who) ?? 'admin'
}

/**
 * The rule as a request keeps it. With `notAsker` the whole of it stays in `approver_role`, `other:` included: a server
 * of before `other:` finds nobody holding such a role, so no asker approves there either (owners / admins only).
 */
export function storedApprover(rule: ApproverSpec, notAsker: boolean): { approver_rule: string; approver_role: string | null } {
  if (notAsker) return { approver_rule: 'role', approver_role: notAskers(rule) }
  const role = roleOfSpec(rule)
  return role === null ? { approver_rule: rule, approver_role: null } : { approver_rule: 'role', approver_role: role }
}

/** The askers of what a request's content writes, asked by `askedBy`. */
export function askersOfPayload(records: Pick<RecordRepository, 'ledger'>, p: ApprovalPayload, askedBy: readonly (string | null)[]): ReadonlySet<string> | null {
  if (!isRecordActionPayload(p) && !isPluginOperationPayload(p)) return null
  const after = Object.fromEntries(p.changes.map(c => [c.field, c.after]))
  const id = p.record?.id
  return askersOf(id == null ? null : () => records.ledger(id), { after, moves: p.changes.some(c => c.field === 'state'), askedBy: [...askedBy, ...(isPluginOperationPayload(p) ? p.askers ?? [] : [])] })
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
      return isPluginOperationPayload(p) ? p : null
    } catch { return null }
  }

  /**
   * Those whose OK a request does not take (`other:` on one of its rules, read per rule from its fixed content): its
   * requester and whom they stood in for, and the record's askers (`askersOf`). `anyone`: no rule says so, and no history
   * is read. null: it cannot be told, so nobody's press counts.
   */
  function askersOfRequest(companyId: string, id: string): ReadonlySet<string> | null | 'anyone' {
    const row = deps.fixed.current(companyId, 'approval', id)
    if (!row || row.canonical === null) return 'anyone'
    let p: ApprovalPayload
    try { p = JSON.parse(row.canonical) as ApprovalPayload } catch { return null }
    if (!notAskersOk(p)) return 'anyone'
    const records = deps.companyData.forCompany(companyId).records
    const first = records.ledger(id).find(e => e.version === 1)
    return first ? askersOfPayload(records, p, [first.actorId, first.onBehalfOf ?? null]) : null
  }

  /** The facts of a request (null: no state or unreadable fields — read by nobody). */
  function factsOf(handle: CompanyData, row: Pick<RecordAccessRow, 'id' | 'folder'>): ApprovalFacts | null {
    return factsFrom(row, handle.records.states([row.id])[0], handle.records.linksFrom([row.id]))
  }
  function factsFrom(row: Pick<RecordAccessRow, 'id' | 'folder'>, s: RecordStateRow | undefined, links: readonly RecordLinkRow[]): ApprovalFacts | null {
    if (!s) return null
    let fields: Record<string, LedgerValue> = {}
    try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { return null }
    const rule = approverStored(fields)
    const operation = str(fields.operation) ?? ''
    return {
      id: row.id, folder: row.folder, fields, rule, requestedBy: str(fields.requested_by) ?? '',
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
  function standing(member: Member, a: ApprovalFacts): Standing {
    const byRule = standingByRule(member, a, () => false)
    if (!byRule.ok) return byRule
    // Whose OK it is not (`other:`): neither who presses nor whom they stand in for. Read only for one who else may.
    const askers = askersOfRequest(member.companyId, a.id)
    if (askers === 'anyone') return byRule
    if (askers === null || askers.has(member.userId)) return { ok: false, onBehalfOf: null, asker: true }
    return standingByRule(member, a, absentee => askers.has(absentee))
  }

  /** `standing` by the request's rule alone; `skip`: absent members nobody stands in for here. */
  function standingByRule(member: Member, a: ApprovalFacts, skip: (absentee: string) => boolean): Standing {
    const own = mayApprove(a.rule, {
      isRequester: a.requestedBy === member.userId,
      isDeptManager: asksManager(a) && managesFolder(member.companyId, member.userId, member.role, a.folder),
      isAdmin: FULL_ACCESS_ROLES.has(member.role),
      holdsRole: holdsRole(member.companyId, a, member.userId),
    })
    if (own) return { ok: true, onBehalfOf: null }
    for (const absentee of deps.actsFor?.(member.companyId, member.userId) ?? []) {
      if (skip(absentee)) continue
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

  /**
   * Whether the member reads the source's own record — a place question (a meeting, or a 連絡 that may be a sent mail's
   * 「やりとり」, whose content the rule decides only where it is shown): BY_PLACE.
   */
  function readsSource(member: Member, handle: CompanyData, source: Source): boolean {
    const row = handle.records.byIds([sourceRecordId(source)])[0]
    return !!row && row.removedAt === null && recordReader(member, handle.scopes.listWithRules(), BY_PLACE).record(row)
  }

  /**
   * The requests (of `ids`) about a record whose type says who reads it (`typeAudience`: its 担当, its roles) that the
   * member is not among: such a request is never read wider than its record — not even by someone who would qualify to
   * approve it, nor by its requester once out (owners and admins are always in it, `inAudience`). A Skill asked to be
   * shared names no record. A few queries for a page of requests: their fixed contents, then their records.
   */
  function outsideItsRecord(member: Member, handle: CompanyData, ids: string[]): Set<string> {
    if (ids.length === 0 || FULL_ACCESS_ROLES.has(member.role)) return new Set()
    const targets = new Map<string, string>()
    for (const f of deps.fixed.currentOf(member.companyId, 'approval', ids)) {
      if (f.canonical === null) continue
      try {
        const p = JSON.parse(f.canonical) as ApprovalPayload
        const id = isPluginOperationPayload(p) || isRecordActionPayload(p) ? p.record?.id : undefined
        if (typeof id === 'string') targets.set(f.ownerId, id)
      } catch { /* unreadable content: judged by the rest of the rule (it shows no values) */ }
    }
    const rows = new Map(handle.records.byIds([...new Set(targets.values())]).map(r => [r.id, r]))
    return new Set([...targets].filter(([, t]) => { const r = rows.get(t); return !!r && r.typeAudience != null && !inAudience({ subjects: r.typeAudience }, member) }).map(([a]) => a))
  }
  const namesRecord = (a: ApprovalFacts) => a.fields.operation !== SKILL_SHARE_OPERATION

  /** Requester, the person asked, an owner / admin, or someone who qualifies — what the request's own fields say. */
  const involvedIn = (member: Member, a: ApprovalFacts): boolean =>
    a.requestedBy === member.userId || a.fields.assignee === member.userId || FULL_ACCESS_ROLES.has(member.role) || standingByRule(member, a, () => false).ok

  /**
   * Whether `member` is among the request's people — the place is the caller's to ask (`recordReader`). `reading`:
   * looking at it (a card, a read, every other road) — then also whoever reads the source of a create of a record.
   */
  function involves(member: Member, handle: CompanyData, id: string, a: ApprovalFacts, reading: boolean): boolean {
    if (namesRecord(a) && outsideItsRecord(member, handle, [id]).size > 0) return false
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
        const facts = new Map(chunk.map(r => [r.id, factsFrom(r, states.get(r.id), linksOf.get(r.id) ?? [])]))
        const outside = outsideItsRecord(member, handle, chunk.filter(r => { const a = facts.get(r.id); return !!a && namesRecord(a) }).map(r => r.id))
        const open: string[] = []
        for (const r of chunk) {
          const a = facts.get(r.id)
          if (!a || outside.has(r.id)) seen.set(r.id, false)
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
        const reader = sourceRows.size > 0 ? recordReader(member, handle.scopes.listWithRules(), BY_PLACE) : null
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
 * The rule `recordReader` takes for every concerned type (`CONCERNED_TYPES`) and a sent mail's receipt
 * (`MAIL_RECEIPT_TYPE`), the one copy: an approval request by `approval.reading`; every mail row (an outbound draft or
 * sent mail, a 「やりとり」, a 返事のお願い made from one) by the mail area's own judgement (`mail-reading.ts`
 * `mailReadingOf`) — this file only hands it on; any other row as before (true).
 */
export function concernedReadingOf(companyData: CompanyDataSource, approval: Pick<ApprovalAccess, 'reading'>, mail: MailReadingDeps = NARROWEST_MAIL_READING): ConcernedReading {
  const mails = mailReadingOf(companyData, mail)
  return member => {
    // Each made when a row of its kind is first asked: it opens the company's data, and a check of many people's reading
    // makes one per person, most of them for ordinary records that ask neither.
    let approvals: ConcernedCheck | null = null
    let mailCheck: ReturnType<typeof mails> | null = null
    const approvalOf = () => (approvals ??= approval.reading(member))
    const mailOf = () => (mailCheck ??= mails(member))
    return {
      reads: row => {
        if (row.type === APPROVAL_TYPE) return approvalOf().reads(row)
        const r = mailOf().readingOf(row)
        return r === 'full' || r === 'other'
      },
      stub: row => row.type !== APPROVAL_TYPE && mailOf().readingOf(row) === 'stub',
      prime: rows => {
        const asked = rows.filter(r => r.type === APPROVAL_TYPE)
        if (asked.length > 0) approvalOf().prime(asked)
        if (asked.length < rows.length) mailOf().prime(rows)
      },
    }
  }
}

