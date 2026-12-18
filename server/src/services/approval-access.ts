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
import { BY_PLACE, MAIL_DERIVED_TYPES, MAIL_RECEIPT_TYPE, recordReader, type ConcernedCheck, type ConcernedReading } from './record-access'
import { mailReading, receiptReading, type MailReading, type MailVisibility } from '../../shared/core/mail-visibility'
import { normalizeEmail } from '../../shared/core/mail'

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

  /**
   * Whether the member reads the source's own record — a place question (a meeting, or a 連絡 that may be a sent mail's
   * 「やりとり」, whose content the rule decides only where it is shown): BY_PLACE.
   */
  function readsSource(member: Member, handle: CompanyData, source: Source): boolean {
    const row = handle.records.byIds([sourceRecordId(source)])[0]
    return !!row && row.removedAt === null && recordReader(member, handle.scopes.listWithRules(), BY_PLACE).record(row)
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

/** What the rule needs to read a sent mail (outbound-mail.md "Who reads a sent mail"). */
export interface MailReadingDeps {
  /** The company's setting now (no row: `MAIL_VISIBILITY_DEFAULT`). */
  visibility(companyId: string): MailVisibility
  /** The member's ACB email (how a member in To / CC is recognised), null when not known. */
  emailOf(userId: string): string | null
}

/** Without the setting's reader (a service built alone): the narrowest reading — a sent mail is its sender's alone. */
const NARROWEST: MailReadingDeps = { visibility: () => 'parties', emailOf: () => null }

/**
 * The rule `recordReader` takes for every concerned type (`CONCERNED_TYPES`) and a sent mail's receipt
 * (`MAIL_RECEIPT_TYPE`), the one copy:
 *
 * - an approval request by `approval.reading`;
 * - an outbound draft by its author alone (outbound-mail.md "Drafts and versions": 「Only the author sees … a draft」;
 *   review #7). Once a send of it started (`sending`, `sent`, `unknown` in the send ledger — even while its record still
 *   says `draft`, or after an unknown send's draft was discarded) or its record left `draft` / `discarded`, it is a
 *   **sent mail**, read by the company's setting (`shared/core/mail-visibility.ts` `mailReading`, at read time — a
 *   change applies to every mail already sent): its parties — the sender (`requested_by`) and every member whose ACB
 *   email is in To / CC of a version whose send started — read all of it; the others at its place all of it (A), only
 *   that it was sent (B, `stub`) or nothing (C);
 * - a sent mail's 「やりとり」 (`outbound_mails.receipt_id`) by `receiptReading`: exactly as its mail until their reply is
 *   on it (`inbox.receivedOn`); from then on in full only by a member a received message on it reached (`inbox.reachedOf`),
 *   and at most as a stub by everyone else — received mail is its recipients' alone; any other interaction as before (true);
 * - a 返事のお願い (`MAIL_DERIVED_TYPES`) made from a 「やりとり」 (its `interaction` link) exactly as that 「やりとり」; any
 *   other as before (true).
 */
export function concernedReadingOf(companyData: CompanyDataSource, approval: Pick<ApprovalAccess, 'reading'>, mail: MailReadingDeps = NARROWEST): ConcernedReading {
  return member => {
    const approvals = approval.reading(member)
    const handle = companyData.forCompany(member.companyId)
    const records = handle.records
    const level = mail.visibility(member.companyId)
    let myEmail: string | null | undefined
    const emailOfMe = () => (myEmail === undefined ? (myEmail = normalizeEmail(mail.emailOf(member.userId))) : myEmail)
    /** Per mail: all of it, only that it was sent, or nothing. */
    const mails = new Map<string, MailReading>()
    /** Per interaction: the mail it is the receipt of, or null (not a receipt). */
    const receipts = new Map<string, string | null>()
    const decideMails = (ids: string[]): void => {
      for (let i = 0; i < ids.length; i += PRIME_CHUNK) {
        const chunk = ids.slice(i, i + PRIME_CHUNK)
        for (const id of chunk) mails.set(id, null)
        // A send that started (sent, sending, unknown) makes it a sent mail, whatever its record's state says — the
        // sends 「すでに〇〇さんが送りました」/「送ろうとしました」 name.
        const started = new Set(handle.outbound.withStartedSend(chunk))
        const sent: Array<{ id: string; by: unknown }> = []
        for (const f of records.stateFields(chunk, ['requested_by'])) {
          const isSent = started.has(f.recordId) || (f.state !== 'draft' && f.state !== 'discarded')
          if (!isSent) mails.set(f.recordId, f.values.requested_by === member.userId ? 'full' : null)
          else sent.push({ id: f.recordId, by: f.values.requested_by })
        }
        if (sent.length === 0) continue
        const me = emailOfMe()
        const inTo = new Set(me === null ? [] : handle.outbound.startedSendRecipients(sent.map(x => x.id))
          .filter(r => r.emails.some(e => normalizeEmail(e) === me)).map(r => r.messageId))
        for (const x of sent) mails.set(x.id, mailReading(level, x.by === member.userId || inTo.has(x.id)))
      }
    }
    /** Receipts a received message on them reached this member on: read in full whatever the setting. */
    const reached = new Set<string>()
    /** Receipts holding a received message: the AI wrote its title / reason from their words — at most a stub for others. */
    const received = new Set<string>()
    const decideReceipts = (ids: string[]): void => {
      for (let i = 0; i < ids.length; i += PRIME_CHUNK) {
        const chunk = ids.slice(i, i + PRIME_CHUNK)
        for (const id of chunk) receipts.set(id, null)
        const of = handle.outbound.receiptsOf(chunk)
        for (const r of of) receipts.set(r.receiptId, r.messageId)
        if (of.length > 0) {
          for (const id of handle.inbox.reachedOf(of.map(r => r.receiptId), member.userId)) reached.add(id)
          for (const id of handle.inbox.receivedOn(of.map(r => r.receiptId))) received.add(id)
        }
      }
      const of = [...new Set(ids.map(id => receipts.get(id)).filter((m): m is string => !!m && !mails.has(m)))]
      if (of.length > 0) decideMails(of)
    }
    /** `ownWork`: a 返事のお願い of this member's (its assignee) — theirs to finish, read as its mail whatever came in. */
    const readingOfReceipt = (id: string, ownWork = false): MailReading | 'other' => {
      if (!receipts.has(id)) decideReceipts([id])
      const of = receipts.get(id)
      if (!of) return 'other'
      return receiptReading(mails.get(of) ?? null, reached.has(id), received.has(id) && !ownWork)
    }
    /** Per 返事のお願い: the 「やりとり」 it was made from (its `interaction` link), or null. */
    const derivedFrom = new Map<string, string | null>()
    /** The 返事のお願い this member is the assignee of. */
    const ownDerived = new Set<string>()
    const decideDerived = (ids: string[]): void => {
      for (let i = 0; i < ids.length; i += PRIME_CHUNK) {
        const chunk = ids.slice(i, i + PRIME_CHUNK)
        for (const id of chunk) derivedFrom.set(id, null)
        for (const l of records.linksFrom(chunk)) if (l.name === MAIL_RECEIPT_TYPE && l.targetId && !derivedFrom.get(l.sourceId)) derivedFrom.set(l.sourceId, l.targetId)
        for (const f of records.stateFields(chunk, ['assignee'])) if (f.values.assignee === member.userId) ownDerived.add(f.recordId)
      }
      const from = [...new Set(ids.map(id => derivedFrom.get(id)).filter((m): m is string => !!m && !receipts.has(m)))]
      if (from.length > 0) decideReceipts(from)
    }
    const readingOf = (row: RecordAccessRow): MailReading | 'other' => {
      if (row.type === 'outbound_message') {
        if (!mails.has(row.id)) decideMails([row.id])
        return mails.get(row.id) ?? null
      }
      if (row.type === MAIL_RECEIPT_TYPE) return readingOfReceipt(row.id)
      if (MAIL_DERIVED_TYPES.includes(row.type)) {
        if (!derivedFrom.has(row.id)) decideDerived([row.id])
        const from = derivedFrom.get(row.id)
        // Its assignee (the sender, whose 返事待ち it is) keeps it: their own AI reads the thread only with their own
        // mailbox, so nothing of a reply that did not reach them is written on it (Codex review of F01).
        return from ? readingOfReceipt(from, ownDerived.has(row.id)) : 'other'
      }
      return 'other'
    }
    return {
      reads: row => {
        if (row.type === APPROVAL_TYPE) return approvals.reads(row)
        const r = readingOf(row)
        return r === 'full' || r === 'other'
      },
      stub: row => readingOf(row) === 'stub',
      prime: rows => {
        approvals.prime(rows.filter(r => r.type === APPROVAL_TYPE))
        decideMails([...new Set(rows.filter(r => r.type === 'outbound_message' && !mails.has(r.id)).map(r => r.id))])
        decideReceipts([...new Set(rows.filter(r => r.type === MAIL_RECEIPT_TYPE && !receipts.has(r.id)).map(r => r.id))])
        decideDerived([...new Set(rows.filter(r => MAIL_DERIVED_TYPES.includes(r.type) && !derivedFrom.has(r.id)).map(r => r.id))])
      },
    }
  }
}
