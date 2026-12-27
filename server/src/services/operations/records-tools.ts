// これを外すと起きる事故：取り消した後の記録・渡していない記録やつながり・承認の要る操作の実行を、画面の操作が通してしまう（#455・#1210・#1211）
/**
 * The records tools of the operations' one door (door.ts), and the plugin's 業務の関数 on the same grant. The door says
 * who called, as what, and what is granted (`RecordsScope`); what may be read, changed or asked for within that grant is
 * kept here, once for every entrance.
 */
import { OUTSIDE_PAGE_NEEDS_UI_APP } from '../../../shared/types/plugin-bridge'
import type { OutsideListRead, RecordDetail, RecordQueryResult, RecordSummary } from '../../../shared/types/records'
import { callOf, implementsInterface, isMoneyField, reaches, type Call, type TypeDefinition } from '../../../shared/core/record-types'
import type { HandedCreate } from '../../../shared/core/plugin-hands-declaration'
import type { PluginManifest } from '../../../shared/core/plugins'
import { documentEmptyText, documentInput, fillDocument } from '../../../shared/core/plugin-documents-declaration'
import { canonicalJson } from '../../../shared/core/fixed-content'
import { countRows, sumRows } from '../../../shared/core/record-aggregates'
import { offeringOnly, shownRulesOnly } from '../../../shared/core/type-rules'
import { shownUniqueOnly } from '../../../shared/core/type-create'
import { newRecordId } from '../../../shared/core/records'
import { storedWriteOutcome, unsettledWrite } from '../../../shared/core/send-outcome'
import { sha256Hex } from '../../lib/content-hash'
import type { LedgerCause, LedgerChange, LedgerEntry } from '../../../shared/core/record-ledger'
import type { ApprovalRequested, ApprovalView } from '../../../shared/types/approvals'
import type { OutboundMailView } from '../../../shared/types/outbound-mail'
import type { ScreenMail } from '../../../shared/types/screen-mails'
import type { Member } from '../access'
import type { HeldInWrite } from '../../ports/transactions'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import type { ActorInput } from '../record-engine'
import { createComputeTools, type ComputeDeps } from './compute-tools'
import { createRunsTools, type RunsDeps } from './runs-tools'
import { handedLink, handedRecord, isHanded, type HandedFields, type HandedRecord } from './handed'
import { refused, type ApprovalReadTools, type ApprovalRequestTools, type ApprovalStatusLine, type DeclaredActionTools, type LinkedHeading, type OutsideWriteAnswer, type OutsideWriteTools, type ReadTools, type RecordHistoryEntry, type RecordSheetStatus, type RecordTrailEntry, type ToolsOf, type WriteResult } from './operation'
import type { PluginOperationRow } from '../../ports/plugins'

/** The field names an operation asked for (its stored JSON object); null when it does not read as one. */
function namesOf(fields: string): string[] | null {
  try {
    const v: unknown = JSON.parse(fields)
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : null
  } catch {
    return null
  }
}

/** One version of a record's 経緯 as a reader is shown it: its reason, its changes, the records it named as its source. */
export interface ShownEntry {
  note: string; changes: LedgerChange[]; from: readonly string[]
  /** A decision's own reason when it is not the note (an approval: the approver's words, the note the request's reason). */
  decisionReason: string | null
  /** Who made it and when, and with which action (as the 経緯 keeps them): `records.trail` tells of these. */
  at: string; action: string; actorId: string; cause: LedgerCause
  /** Nothing of its changes was left out for this reader (a hidden link target, a source value): its reason may be passed on. */
  whole: boolean
}

/** How many of a record's writes a screen is told of (the newest it may see). */
const HISTORY_SHOWN = 50
/** How many changes of a record's own 経緯 a screen is told of (the newest it may see; `more` says there were others). */
const TRAIL_SHOWN = 50

/**
 * Where one write stands, at the outside system and in ACB's record (a write goes outside first, then to ACB): the
 * stored word read through the one reading of it (send-outcome.ts), never compared here.
 */
function resultsOf(o: PluginOperationRow): [WriteResult, WriteResult] {
  const outside = storedWriteOutcome('plugin-write', o.state).state
  if (outside === 'not-sent') return ['failed', 'skipped']
  const open = unsettledWrite(o.state)
  // Taken outside, ACB's record still behind: on its way, or not copied (a reason says why).
  if (open === 'accepted') return ['done', o.reason !== null ? 'failed' : 'waiting']
  const acb: WriteResult = open !== null ? 'waiting' : o.recordVersion !== null ? 'done' : 'unknown'
  return [outside === 'sent' ? 'done' : 'unknown', acb]
}
import type { TextSealer } from '../../ports/sealed-text'

/** About how many changed records one `changes.since` answer holds (a step of the read may add some more). */
export const CHANGES_PAGE = 200
/** The delivery number inside a cursor this server sealed (decimal digits). */
const seqOf = (text: string | null): number | null => (text !== null && /^(0|[1-9]\d{0,14})$/.test(text) ? Number(text) : null)

export interface RecordsToolsDeps extends ComputeDeps, RunsDeps<Member> {
  /**
   * Seals `changes.since`'s cursor (ports/sealed-text.ts): the ledger's numbers count every change of the company,
   * the hidden ones too, so a screen never sees one nor makes one up; and a cursor given to one member, plugin and
   * type does not open for another.
   */
  cursors: TextSealer
  /** The same list's answer for one version now, with no await (plugin-distribution.ts `listedNow`). */
  listedNow: (companyId: string, pluginId: string, version: string, fingerprint: string) => boolean
  records: {
    query(member: Member, body: unknown): Outcome<RecordQueryResult>
    /**
     * The record and its record links, read with no await between the read check and the answer (records.ts
     * `detailNow`, second authorization review #3): a frame never gets what was read before a revocation.
     */
    get(member: Member, recordId: string): Outcome<RecordDetail>
    /** Which records of a type the member reads changed after a delivery number (records.ts `changesAfter`). */
    changesAfter(member: Member, type: string, afterSeq: number | null, want: number): Outcome<{ records: RecordSummary[]; cursor: number; more: boolean }>
    /** Every record of a query the member reads now, not a page, for a count or a sum (records.ts `queryAll`). */
    all(member: Member, body: unknown): Outcome<{ records: RecordSummary[]; complete: boolean }>
    /** A type's definition now in the member's company (records.ts `typeOf`): its field kinds and money. */
    typeOf(member: Member, type: string): TypeDefinition | null
  }
  /** Where a type's outside copy stands for the member, a read started when due (plugins/plugin-list-read.ts `listOnUse`). */
  listOutside(member: Member, type: string, opts: { start: boolean; reads: boolean }): OutsideListRead | null
  /**
   * The outside page of a record the plugin brought in (services/plugins/plugin-pages.ts `outsidePage`); null: none to
   * open. `still()`: what it was built from holds now (no await).
   */
  outsidePage(companyId: string, pluginId: string, recordId: string): Promise<{ url: string; still: () => boolean } | null>
  /** What a plugin's step made for a record, as the member reads it now (plugins/plugin-steps.ts `madeFiles`). */
  madeFiles(member: Member, recordId: string, pluginId: string): { taskId: string; files: Array<{ path: string }> } | null
  /** The display names of the company's members among `ids` (services/people-names.ts `namesIn`). */
  names(member: Member, ids: string[]): Record<string, string>
  /** Who holds a role of `pluginId` for a まとまり (its override) or the company (services/plugins/plugin-roles.ts `holders`). */
  roleHolders(companyId: string, pluginId: string, role: string, bundleId: string | null): string[]
  /** Whether the member holds a role of `pluginId` by the company's assignment (services/plugins/plugin-roles.ts `holders`). */
  holdsRole(companyId: string, pluginId: string, role: string, userId: string): boolean
  /** The core's place check before a create (record-engine/create.ts `checkPlace`: a folder that is there and placeable). */
  checkPlace(member: Member, body: unknown): Promise<Outcome<null>>
  /** The core's create as `member`, with the id chosen here (record-engine/create.ts `create`). */
  create(member: Member, actor: ActorInput, body: unknown, chosen: { id: string }, held?: HeldInWrite<Refusal>): Outcome<{ record: RecordSummary }>
  /** The membership now (null = no longer a member): read again after the grant's await (second authorization review #3). */
  memberNow: (companyId: string, userId: string) => Member | null
  /** `held`: checked right before the action's write and kept right after it, in its own transaction (ports/transactions.ts). */
  act(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown, held?: HeldInWrite<Refusal>): Promise<Outcome<{ record: RecordSummary; entry: LedgerEntry | null }>>
  /** The screen's ［元に戻す］ for each change, whole and per field: the core's undo rule itself (plugin-operation-undo.ts `undoableOn`). */
  undoableOn(member: Member, pluginId: string, recordId: string, ops: readonly PluginOperationRow[], call: Call, handed: (field: string) => boolean): Promise<Map<string, { undoable: boolean; fields: string[] }>>
  /** A plugin's writes to the outside system on a record the member reads now, and the outside's name (plugin-operations.ts `operationsOn`). */
  operationsOn(member: Member, pluginId: string, recordId: string): Outcome<{ operations: PluginOperationRow[]; outside: string }>
  /**
   * The record's 経緯 as the member is shown it now (record-engine/history.ts `history`: links, evidence and source values
   * by their current read rules), by version; null: none.
   */
  shownEntries(member: Member, recordId: string): ReadonlyMap<number, ShownEntry> | null
  /** The plugin's company spreadsheets the record is copied into, and whether its newest version is there (services/sheet-copies.ts `statusOf`). */
  sheetStatus(companyId: string, pluginId: string, recordId: string): RecordSheetStatus[]
  /** The labels of the sheets the record is not copied into because only some may see it. */
  sheetsLeftOut(companyId: string, pluginId: string, recordId: string): string[]
  /** Make (never run) an approval request for a plugin operation (services/approvals.ts `request`). */
  requestApproval(member: Member, actor: ActorInput, pluginId: string, recordId: string | null, operation: string, body: unknown, held?: HeldInWrite<Refusal>): Promise<Outcome<ApprovalRequested>>
  /** The core's typed operation, updates only (services/plugins/plugin-operations.ts `run` with `only: 'update'`). */
  runUpdate(member: Member, actor: ActorInput, pluginId: string, recordId: string, operation: string, body: unknown): Promise<Outcome<OutsideWriteRun>>
  /** The core's undo of one operation reachable from `call`, while its own fields did not move on (plugin-operation-undo.ts). */
  undoLast(member: Member, pluginId: string, operationId: string, last: { recordId: string; call: Call; via: { plugin: string; version: string }; handed: (field: string) => boolean; fields?: readonly string[] }): Promise<Outcome<OutsideWriteRun>>
  /** An approval request's card as `member` sees it now (services/approvals.ts `get`): the card answered after a request. */
  approvalCard(member: Member, approvalId: string): Promise<Outcome<{ approval: ApprovalView }>>
  /** Make (never run) an OK request for an action on a record (services/approvals.ts `requestAction`). */
  requestActionApproval(member: Member, actor: ActorInput, pluginId: string, recordId: string, action: string, body: unknown): Promise<Outcome<ApprovalRequested>>
  /** What an action would write and the OKs it needs, nothing written (the engine's `planAct`). */
  planAction(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown): Promise<Outcome<{ okNeeded: Array<{ rule: string; label: string; say: string }> }>>
  /** The member's own mails about a まとまり they read (services/mail/outbound-mail.ts `ownMailsAbout`): drafts and sent, never thrown away. */
  mailsAbout(member: Member, recordId: string): OutboundMailView[]
  /** The requests of these operations of the plugin about one record that `member` may read now (services/approvals.ts `onRecord`; no await). */
  approvalsOn(member: Member, pluginId: string, operations: readonly string[], recordId: string): ApprovalOnRecord[]
}

/** What the core's typed operation answers (shared/types/plugins.ts `PluginOperationRecordView`, the part a screen gets). */
export interface OutsideWriteRun {
  operation: { id: string; state: string; undoable: boolean } | null
  record: { id: string; version: number } | null
}

/** One approval request about a record as the approvals service tells it (member ids; the door names them). */
export interface ApprovalOnRecord {
  id: string
  operation: string
  state: string
  askedAt: string
  asked: ReadonlyArray<{ field: string; after: string | number | boolean | null }>
  waitingFor: readonly string[]
  outdated?: true
  outcome: { by: string; at: string; note: string | null } | null
}

/** What a plugin is granted: its package's declarations, and the types and fields it hands this entrance. */
export interface RecordsGrant {
  id: string
  version: string
  fingerprint: string
  manifest: PluginManifest
  functions: Record<string, string>
  templates: Record<string, string>
  types: ReadonlySet<string>
  /** The fields handed of each type handed (null: every field). */
  fields: ReadonlyMap<string, HandedFields>
  /** The creates the plugin declares for its screen, by type. */
  creates: ReadonlyMap<string, HandedCreate>
  /** `hands.bridge` written: the screen is held to it in full (links and approval cards too). */
  narrowed: boolean
}

/** What the door hands in for one call. */
export interface RecordsScope {
  /** Who the entrance said came. */
  asked: Member
  /** `unattended`: the AI's, in a run nobody is there for. */
  who: { kind: 'human' } | { kind: 'ai'; unattended: boolean }
  /** That membership as the scope read it. */
  member: Member
  /** The one who asked, read again as the entrance reads them (an AI: its token, with what its run is kept to); null: no more. */
  memberAgain: () => Member | null
  plugin: RecordsGrant
  /** The same grant asked again from the start; null: no longer given. The door's own promise, with no await added between it and what is asked after it. */
  grantedAgain: () => Promise<RecordsGrant | null>
}

const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
/**
 * A mail as a screen gets it (v3 段15), field by field: what showing it needs, never what sending needs (the content's
 * hash, the From, the addresses) nor what the AI looked up. A field added to the mail's view is not handed on by itself.
 */
const screenMail = (m: OutboundMailView): ScreenMail => ({
  id: m.id, state: m.state, channel: m.channel, subject: m.subject, body: m.body,
  to: m.to.map(r => ({ name: r.name })), ccCount: m.cc.length,
  attachments: (m.attachments ?? []).map(a => ({ name: a.name, size: a.size, bytesDeleted: a.bytesDeleted })),
  // Who wrote its words (a version that only attached files or kept a basis is not theirs): what a step decides by.
  sentAt: m.sentAt, updatedAt: m.updatedAt, lastChangedBy: m.wordsBy ?? m.lastChangedBy,
})
/** Ids asked per query when looking for names (the records query's `in` takes 50). */
const NAMES_PER_QUERY = 50

/**
 * The records tools, and the plugin's 業務の関数 on what the same grant hands it, written once: every tool keeps to the grant's scope itself (an operation cannot reach past it
 * by leaving a check out), and after any await asks the grant, the membership and the record again (`stillNow` /
 * `holdsNow`). `asked`: who the entrance said came; `member`: that membership as the scope read it.
 */
export function createRecordsTools(deps: RecordsToolsDeps, { asked, who, member, plugin, memberAgain, grantedAgain }: RecordsScope): Pick<ToolsOf, 'records' | 'compute' | 'approvals'> & { runs: ToolsOf['runs'] | null } {
  const caller: { member: Member; actor: ActorInput } = { member, actor: { kind: who.kind, via: { plugin: plugin.id, version: plugin.version } } }
  /** A record of the plugin's types the person can read, else null (one answer for all the rest). */
  const recordOf = (recordId: unknown, as: Member = caller.member) => {
    if (typeof recordId !== 'string') return null
    const got = deps.records.get(as, recordId)
    return got.ok && plugin.types.has(got.value.record.type) ? got.value : null
  }
  type Held = { member: Member; record: RecordDetail['record'] | null }
  /**
   * After a write's await (the engine, an approval request): the grant, the membership and the record asked again
   * before anything is answered (authorization review follow-up) — the plugin stopped, turned off or moved on, the
   * person removed, or the record taken from them meanwhile → the one refusal, nothing of it handed out.
   */
  const stillNow = async (recordId: string | null): Promise<Held | null> => {
    if (!(await grantedAgain())) return null
    return holdsNow(recordId)
  }
  /**
   * The synchronous part of `stillNow` (no await): the grant as listed now, the membership (with `role`, unchanged
   * since it was read) and the record. Asked last, after any await that builds what is answered (authorization review
   * follow-up round 3: the card of a request, built after `stillNow`).
   */
  const holdsNow = (recordId: string | null, role?: string): Held | null => {
    if (!deps.listedNow(asked.companyId, plugin.id, plugin.version, plugin.fingerprint)) return null
    const now = memberAgain()
    if (now === null || (role !== undefined && now.role !== role)) return null
    if (recordId === null) return { member: now, record: null }
    const fresh = recordOf(recordId, now)
    return fresh ? { member: now, record: fresh.record } : null
  }
  /** A ledger line of record links (`links.*`, ids comma-joined) only when every record it names is one the screen may read now. */
  const linksShown = (value: unknown, as: Member): boolean => {
    if (value === null || value === undefined || value === '') return true
    if (typeof value !== 'string') return false
    return value.split(',').every(id => recordOf(id, as) !== null)
  }
  /** The handed fields of a type of the scope (null: every field). */
  const fieldsOf = (type: string): HandedFields => {
    const f = plugin.fields.get(type)
    return f === undefined ? new Set() : f
  }
  /** Whether a refusal may tell of a field of the type (null: of every field, as without `hands`). */
  const showsOf = (type: string): ((field: string) => boolean) | null => {
    const fields = fieldsOf(type)
    return fields === null ? null : f => fields.has(f)
  }
  /**
   * A query names only handed fields: to filter by, or to sort by (else its matches or their order would tell). With
   * `hands.bridge` written, it starts only from a record the screen may read (`linkedTo`, `link`), one step away:
   * whether another kind of record is there, or reaches further, is not the screen's to learn.
   */
  const asksHandedOnly = (body: Record<string, unknown>): boolean => {
    if (plugin.narrowed) {
      const from = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as { id?: unknown }).id : undefined)
      if (body.linkedTo !== undefined && (recordOf(from(body.linkedTo)) === null || ![undefined, 1].includes((body.linkedTo as { hops?: unknown }).hops as number))) return false
      if (body.link !== undefined && recordOf(from(body.link)) === null) return false
    }
    const fields = fieldsOf(String(body.type))
    if (fields === null) return true
    const named = [
      ...(body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? Object.keys(body.fields) : []),
      ...(body.sort && typeof body.sort === 'object' && typeof (body.sort as { field?: unknown }).field === 'string' ? [(body.sort as { field: string }).field] : []),
    ]
    return named.every(n => isHanded(fields, n))
  }
  /**
   * The records of one handed type the caller reads now, as handed — for a count, a sum or names. Every field it
   * filters or groups by (`also`) is a handed one; `complete` false when not all could be read.
   */
  const handedRows = (body: { type: string; state?: unknown; fields?: unknown }, also: readonly string[], as: Member = caller.member): Outcome<{ rows: HandedRecord[]; complete: boolean }> => {
    if (!plugin.types.has(body.type) || !asksHandedOnly(body) || !also.every(n => isHanded(fieldsOf(body.type), n))) return refused()
    const r = deps.records.all(as, { type: body.type, ...(body.state !== undefined ? { state: body.state } : {}), ...(body.fields !== undefined ? { fields: body.fields } : {}) })
    if (!r.ok) return r
    const fields = fieldsOf(body.type)
    return ok({ rows: r.value.records.map(x => handedRecord(x, fields)), complete: r.value.complete })
  }
  /** The handed fields of a type of the scope that hold people (`kind: person`), by its definition now. */
  const personFields = (type: string): string[] => {
    const def = deps.records.typeOf(caller.member, type)
    return def ? Object.entries(def.fields).filter(([n, f]) => f.kind === 'person' && f.source === 'server' && isHanded(fieldsOf(type), n)).map(([n]) => n) : []
  }
  /** The plugin's 業務の関数 on what this grant reads (compute-tools.ts). */
  const compute = createComputeTools(deps, {
    member: caller.member,
    asker: who.kind === 'ai' ? 'ai' : 'person',
    unattended: who.kind === 'ai' && who.unattended,
    plugin: { id: plugin.id, version: plugin.version, compute: plugin.manifest.compute ?? {}, functions: plugin.functions },
    rowsOf: (type, as) => handedRows({ type }, [], as),
    stillNow: () => stillNow(null),
    holdsNow: () => holdsNow(null),
    memberNow: memberAgain,
    versionOf: recordId => { const r = deps.records.get(caller.member, recordId); return r.ok ? r.value.record.version : null },
  })
  /**
   * A document of the plugin from one record: its handed fields, and the plugin's function on the fields declared as its
   * input. After the await, the grant, the membership and the record again: another record now → nothing is handed out.
   */
  const document: ToolsOf['compute']['compute']['document'] = async ({ recordId, document: name }) => {
    const d = own(plugin.manifest.documents ?? {}, name)
    const page = d && own(plugin.templates, d.template)
    const c = d && own(plugin.manifest.compute ?? {}, d.compute)
    const def = d && deps.records.typeOf(caller.member, d.type)
    const got = recordOf(recordId)?.record
    if (!d || page === undefined || !c || !def || got?.type !== d.type) return refused()
    const emptyIn = (names: string[]) => refuse('conflict', documentEmptyText(d.label, names), { code: 'DOCUMENT_EMPTY' })
    const record = handedRecord(got, fieldsOf(d.type))
    const given = documentInput(d, def, record.fields ?? {})
    if ('empty' in given) return emptyIn(given.empty)
    const ran = await compute.now(d.compute, given.input)
    if (!ran.ok) return ran
    const held = await stillNow(record.id)
    if (!held?.record) return refused()
    if (canonicalJson(handedRecord(held.record, fieldsOf(d.type))) !== canonicalJson(record)) return refuse('conflict', '作っている間に記録が変わりました。もう一度押してください。', { code: 'DOCUMENT_CHANGED' })
    const filled = fillDocument(page, def, c, record.fields ?? {}, ran.value.answer)
    if ('empty' in filled) return emptyIn(filled.empty)
    return ok({ html: filled.html, name: `${d.label}_${record.title}`, from: { recordId: record.id, version: record.version, pluginVersion: plugin.version, compute: d.compute } })
  }
  // Every tool keeps to the call's scope itself: an operation cannot reach past it by leaving a check out.
  /**
   * The answer of a list, a count or a total, with where its outside copy stands (plugins/plugin-list-read.ts): a screen
   * showing one is someone opening it, so what changed outside is read behind the answer.
   */
  const withOutside = <T extends object>(type: string, reads: boolean, value: T): Outcome<T & { outside?: OutsideListRead }> => {
    const outside = deps.listOutside(caller.member, type, { start: who.kind === 'human' || !who.unattended, reads })
    return ok(outside ? { ...value, outside } : value)
  }
  const read: ReadTools = {
    query(body) {
      if (!plugin.types.has(body.type) || !asksHandedOnly(body)) return refused()
      const r = deps.records.query(caller.member, body)
      if (!r.ok) return r
      const fields = fieldsOf(body.type)
      return withOutside(body.type, r.value.total > 0, { ...r.value, records: r.value.records.map(x => handedRecord(x, fields)) })
    },
    // Only what the screen's scope covers: links to records of the handed types (no files), each as handed.
    record(recordId) {
      const detail = recordOf(recordId)
      if (!detail) return null
      const links = detail.links.flatMap(l => (l.record !== undefined && plugin.types.has(l.record.type)
        ? [handedLink({ ...l, record: l.record }, fieldsOf(l.record.type))] : []))
      return { record: handedRecord(detail.record, fieldsOf(detail.record.type)), links }
    },
    count(body) {
      const rows = handedRows(body, body.by !== undefined ? [body.by] : [])
      return rows.ok ? withOutside(body.type, rows.value.rows.length > 0, countRows(rows.value.rows, rows.value.complete, body.by)) : rows
    },
    sum(body) {
      const rows = handedRows(body, [body.field, ...(body.by !== undefined ? [body.by] : [])])
      if (!rows.ok) return rows
      // Only a number field of the type (a money one adds whole yen): another kind has no total.
      const def = deps.records.typeOf(caller.member, body.type)
      const f = def && Object.prototype.hasOwnProperty.call(def.fields, body.field) ? def.fields[body.field] : undefined
      if (!def || !f || f.kind !== 'number' || f.source !== 'server') return refused()
      return withOutside(body.type, rows.value.rows.length > 0, sumRows(rows.value.rows, rows.value.complete, body.field, isMoneyField(def, body.field), body.by))
    },
    // Names only for ids found in a handed person field of a record the caller reads now: never a member list.
    names(ids) {
      const wanted = [...new Set(ids)]
      const found = new Set<string>()
      for (const type of plugin.types) {
        for (const field of personFields(type)) {
          for (let i = 0; i < wanted.length; i += NAMES_PER_QUERY) {
            const rows = handedRows({ type, fields: { [field]: { in: wanted.slice(i, i + NAMES_PER_QUERY) } } }, [field])
            if (!rows.ok) continue
            for (const r of rows.value.rows) {
              const v = r.fields[field]
              if (typeof v === 'string') found.add(v)
            }
          }
        }
      }
      // Found by the query's `in` on the ids asked: only those, and only members of the company get a name.
      return ok({ people: deps.names(caller.member, [...found]) })
    },
    roles() {
      const { companyId, userId } = caller.member
      return ok({ roles: Object.keys(plugin.manifest.roles).filter(r => deps.holdsRole(companyId, plugin.id, r, userId)) })
    },
    // The plugin's own writes on the record, as the core keeps them: only the handed fields (names, values before and
    // after), a version the record's 経緯 hides from this reader left out, and a name only of someone who reads the record now.
    async history(recordId) {
      const first = recordOf(recordId)
      if (!first) return refused()
      // The undo's rule reads the plugin as active now (an await): everything this answer tells is read after it.
      const listed = deps.operationsOn(caller.member, plugin.id, first.record.id)
      const goes = await deps.undoableOn(caller.member, plugin.id, first.record.id, listed.ok ? listed.value.operations : [],
        callOf(caller.actor), f => isHanded(fieldsOf(first.record.type), f))
      // After that await: the grant, then the membership and the record asked again with no await before anything is read.
      if (!(await grantedAgain())) return refused()
      const held = holdsNow(first.record.id)
      if (!held?.record) return refused()
      const me = held.member
      const detail = recordOf(recordId, me)
      if (!detail) return refused()
      const id = detail.record.id
      const on = deps.operationsOn(me, plugin.id, id)
      const shown = deps.shownEntries(me, id)
      if (!on.ok || shown === null) return refused()
      const handed = fieldsOf(detail.record.type)
      // A field's own value only (never a link, a place or the title line, which name other records, folders or members), handed.
      const valueShown = (field: string) => /^[a-z][a-z0-9_]*$/.test(field) && isHanded(handed, field)
      // Left out first, counted after: what this reader may not see never takes one of the places.
      const kept = on.value.operations.flatMap(o => {
        if (o.recordVersion !== null && !shown.has(o.recordVersion)) return []
        const asked = namesOf(o.fields)
        if (asked === null) return []
        const fields = asked.filter(f => isHanded(handed, f))
        return asked.length > 0 && fields.length === 0 ? [] : [{ o, fields }]
      }).slice(0, HISTORY_SHOWN)
      const readers = [...new Set(kept.flatMap(k => (k.o.approvedBy ? [k.o.actorId, k.o.approvedBy] : [k.o.actorId])))].filter(userId => {
        const as = deps.memberNow(me.companyId, userId)
        return as !== null && recordOf(id, as) !== null
      })
      const names = deps.names(me, readers)
      const nameOf = (userId: string) => (readers.includes(userId) && Object.prototype.hasOwnProperty.call(names, userId) ? names[userId] : null)
      const leftOut = deps.sheetsLeftOut(me.companyId, plugin.id, id)
      return ok({
        entries: kept.map(({ o, fields }): RecordHistoryEntry => {
          const [outside, acb] = resultsOf(o)
          const entry = o.recordVersion !== null ? shown.get(o.recordVersion) ?? null : null
          // Free text may speak of any field it changed: only when every field it changed (or asked) is handed.
          const textShown = entry !== null && entry.whole && entry.changes.every(c => valueShown(c.field)) && fields.length === namesOf(o.fields)?.length
          return {
            id: o.id, at: o.createdAt, operation: o.operation, by: o.actorKind === 'ai' ? 'ai' : 'person',
            byName: nameOf(o.actorId),
            fields,
            // Of the handed fields only, both values as the 経緯 shows them to this reader.
            changes: entry ? entry.changes.filter(c => valueShown(c.field)).map(c => ({ field: c.field, before: c.before, after: c.after })) : [],
            note: textShown ? entry.note : null,
            // Approved: who approved (named while they read the record) and their words, beside the change's own reason.
            ...(o.approvedBy ? { approved: { byName: nameOf(o.approvedBy), note: textShown ? entry.decisionReason : null } } : {}),
            // A source record only when this screen may open it too (its types, read now).
            from: entry ? entry.from.filter(r => recordOf(r, me) !== null) : [],
            targets: [{ place: 'outside', label: on.value.outside, result: outside }, { place: 'acb', result: acb }],
            // The undo's own check, read now (changed since, approval, who, …); only the outside value is left for the press,
            // where every check runs again.
            undoable: goes.get(o.id)?.undoable ?? false,
            undoableFields: (goes.get(o.id)?.fields ?? []).filter(f => fields.includes(f)),
          }
        }),
        // A record the caller reads now (checked above): its sheets' labels and where each copy stands, nothing else.
        sheets: deps.sheetStatus(me.companyId, plugin.id, id),
        ...(leftOut.length > 0 ? { sheetsLeftOut: leftOut } : {}),
      })
    },
    // The record's own 経緯 for a plugin in ACB alone: the handed fields' and the state's changes only (never a link, a
    // place or the title line, which name other records, folders or members), a version the 経緯 hides from this reader
    // left out, the reason only when all it changed is shown, a name only of someone who reads the record now.
    trail(recordId) {
      const detail = recordOf(recordId)
      if (!detail) return refused()
      const id = detail.record.id
      const shown = deps.shownEntries(caller.member, id)
      if (shown === null) return refused()
      const handed = fieldsOf(detail.record.type)
      const valueShown = (field: string) => field === 'state' || (/^[a-z][a-z0-9_]*$/.test(field) && isHanded(handed, field))
      // Left out first, counted after: what this reader may not see never takes one of the places nor counts as more.
      const told = [...shown.entries()].sort(([a], [b]) => b - a).flatMap(([version, e]) => {
        const changes = e.changes.filter(c => valueShown(c.field))
        return changes.length > 0 ? [{ version, e, changes }] : []
      })
      const kept = told.slice(0, TRAIL_SHOWN)
      const people = [...new Set(kept.flatMap(k => (k.e.cause === 'system' || k.e.cause === 'outside' ? [] : [k.e.actorId])))].filter(userId => {
        const as = deps.memberNow(caller.member.companyId, userId)
        return as !== null && recordOf(id, as) !== null
      })
      const names = deps.names(caller.member, people)
      return ok({
        entries: kept.map(({ version, e, changes }): RecordTrailEntry => ({
          version, at: e.at, action: e.action, by: e.cause,
          byName: people.includes(e.actorId) && Object.prototype.hasOwnProperty.call(names, e.actorId) ? names[e.actorId] : null,
          changes: changes.map(c => ({ field: c.field, before: c.before, after: c.after })),
          note: e.whole && changes.length === e.changes.length ? e.note : null,
          from: e.from.filter(r => recordOf(r) !== null),
        })),
        more: told.length > kept.length,
      })
    },
    // What changed after the cursor, ids and versions only: the screen reads again what it needs (records.get). The
    // cursor is the ledger's delivery number, given in the order changes are written: one written later is never
    // numbered before one already told, whatever its time.
    changes(body) {
      if (!plugin.types.has(body.type)) return refused()
      const context = `${caller.member.companyId}\n${plugin.id}\n${caller.member.userId}\n${body.type}`
      const after = body.cursor === undefined ? null : seqOf(deps.cursors.open(body.cursor, context))
      if (body.cursor !== undefined && after === null) return refused()
      const r = deps.records.changesAfter(caller.member, body.type, after, CHANGES_PAGE)
      if (!r.ok) return r
      const cursor = deps.cursors.seal(String(r.value.cursor), context)
      return ok({ changed: r.value.records.map(x => ({ id: x.id, type: x.type, version: x.version })), cursor, more: r.value.more })
    },
    // The OKs an action would need, from the type's rules as the write would meet them; only rules the screen may see.
    async okNeeded(recordId, action, input) {
      const detail = recordOf(recordId)
      if (!detail) return refused()
      const fields = fieldsOf(detail.record.type)
      const args = input.args
      if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args) || !Object.keys(args).every(f => isHanded(fields, f)))) return refused()
      const plan = await deps.planAction(caller.member, caller.actor, detail.record.id, action, { expectedVersion: detail.record.version, args: args ?? {} })
      const held = await stillNow(detail.record.id)
      if (!held) return refused()
      // Not a write it may make (its `who`, `via`, state), or nothing changes: the screen learns no rule from it.
      if (!plan.ok) return plan.body.code === 'NOTHING_CHANGES' ? ok({ oks: [], more: false }) : refused()
      const rules = deps.records.typeOf(held.member, detail.record.type)?.rules ?? {}
      const shows = showsOf(detail.record.type)
      const seen = (rule: string) => { const r = Object.prototype.hasOwnProperty.call(rules, rule) ? rules[rule] : undefined; return r !== undefined && (shows === null || [...r.when, ...r.need].every(c => shows(c.field))) }
      const oks = plan.value.okNeeded.filter(o => seen(o.rule)).map(({ rule, label, say }) => ({ rule, label, say }))
      return ok({ oks, more: oks.length < plan.value.okNeeded.length })
    },
    // Only a request the caller made from this plugin's screens, and only its state.
    async approvalState(approvalId) {
      const card = await deps.approvalCard(caller.member, approvalId)
      if (!card.ok || !holdsNow(null) || card.value.approval.requestedBy !== caller.member.userId || card.value.approval.pluginId !== plugin.id) return refused()
      return ok({ state: card.value.approval.state })
    },
    // The member's own mails about a record of the scope: only to a plugin one of whose steps drafts mail (`outbound_draft`),
    // reading back what such a step makes. Read with no await between the record's check and the answer.
    mails(recordId) {
      if (!Object.values(plugin.manifest.steps).some(s => s.tools.includes('outbound_draft'))) return refused()
      const detail = recordOf(recordId)
      if (!detail) return refused()
      return ok({ mails: deps.mailsAbout(caller.member, detail.record.id).map(screenMail) })
    },
    // The URL holds the outside id and account: built by the core from the record's link, given only while the
    // caller reads the record (asked after the build's await, with none before the answer), and never written to a log.
    async page(recordId) {
      if ((plugin.manifest.ui?.app ?? 1) < OUTSIDE_PAGE_NEEDS_UI_APP) return refused()
      const page = await deps.outsidePage(caller.member.companyId, plugin.id, recordId)
      if (page === null || !(await stillNow(recordId)) || !page.still()) return refused()
      return ok({ url: page.url })
    },
    // Only for a record of the screen's scope the caller reads now, and only what this plugin's own step made.
    madeFiles(recordId) {
      if (!recordOf(recordId)) return refused()
      const made = deps.madeFiles(caller.member, recordId, plugin.id)
      // No task id: a task is not a type the screen was handed (決まり1), so the screen gets the paths alone.
      return ok({ files: made?.files ?? [] })
    },
    // Headings only, of records the caller reads now as the core shows them (records.ts `detailNow`): no field, no file.
    linked(recordId) {
      const detail = recordOf(recordId)
      if (!detail) return refused()
      const seen = new Set<string>()
      const items: LinkedHeading[] = []
      for (const l of detail.links) {
        const r = l.record
        // Only the plugin's own types (owner 2026-12-22), and with `hands.bridge` written its handed ones.
        if (!r || seen.has(r.id) || !plugin.types.has(r.type)) continue
        seen.add(r.id)
        const def = deps.records.typeOf(caller.member, r.type)
        if (!def) continue
        items.push({ id: r.id, kind: r.type, kindLabel: def.label, title: r.title, at: r.updatedAt, state: r.state, stateLabel: r.state !== null ? own(def.stateLabels ?? {}, r.state) ?? null : null })
      }
      items.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))
      return ok({ items, more: detail.linksMore === true })
    },
  }
  // The plugin's own operations only, each request one the caller may read (the core's card rule); a name for each
  // person, never their id.
  const approvals: ApprovalReadTools = {
    onRecord(recordId) {
      const detail = recordOf(recordId)
      if (!detail) return refused()
      const lines = deps.approvalsOn(caller.member, plugin.id, Object.keys(plugin.manifest.uses?.operations ?? {}), detail.record.id)
      // Each declared role's holders for this record (a まとまり's own override), only those who read the record now.
      const { companyId } = caller.member
      const bundle = implementsInterface(deps.records.typeOf(caller.member, detail.record.type), 'bundle') ? detail.record.id : null
      const holders = Object.fromEntries(Object.keys(plugin.manifest.roles).map(role => [role, [...new Set(deps.roleHolders(companyId, plugin.id, role, bundle))].sort().filter(userId => {
        const as = deps.memberNow(companyId, userId)
        return as !== null && recordOf(detail.record.id, as) !== null
      })]))
      const names = deps.names(caller.member, [...new Set([...lines.flatMap(l => [...l.waitingFor, ...(l.outcome ? [l.outcome.by] : [])]), ...Object.values(holders).flat()])])
      const named = (ids: readonly string[]) => ids.flatMap(id => (own(names, id) !== undefined ? [names[id]] : []))
      return ok({
        approvers: Object.fromEntries(Object.entries(holders).map(([role, ids]) => [role, named(ids)])),
        approvals: lines.map((l): ApprovalStatusLine => ({
          id: l.id, operation: l.operation, state: l.state, askedAt: l.askedAt,
          // The card (values asked, the approver's words) is the core's to show once `hands.bridge` is written.
          input: plugin.narrowed ? null : { fields: Object.fromEntries(l.asked.map(c => [c.field, c.after])) },
          waitingFor: named(l.waitingFor),
          ...(l.outdated ? { outdated: true as const } : {}),
          ...(l.outcome ? { byName: own(names, l.outcome.by) ?? '', at: l.outcome.at, ...(!plugin.narrowed && l.outcome.note !== null ? { note: l.outcome.note } : {}) } : {}),
        })),
      })
    },
  }
  const act: DeclaredActionTools = {
    async act(recordId, action, withComputed) {
      const { computed, ...body } = withComputed
      // A 業務の関数's answer the screen showed: computed again now, and the same, or nothing is done.
      const confirmed = computed === undefined ? null : await compute.confirm(computed)
      if (confirmed !== null && !confirmed.ok) return confirmed
      // After that await, with none before the write: the grant as listed, the membership and the same role (the
      // engine's `who` reads it), as on a create.
      const now = holdsNow(null, caller.member.role)
      if (!now) return refused()
      const detail = recordOf(recordId, now.member)
      if (!detail) return refused()
      // The action's `via` is the engine's to check (one rule for every caller); its refusal is the one answer here.
      const r = await deps.act(now.member, caller.actor, detail.record.id, action, body, confirmed ? compute.heldFor(confirmed.value, 'act') : undefined)
      if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'ACTION_NOT_FOUND')) return refused()
      // Asked again after that await, then once more with no await before the answer is built from it (the links
      // checked below read records as this membership).
      const freshNow = (await stillNow(detail.record.id)) && holdsNow(detail.record.id)
      const freshRecord = freshNow?.record ?? null
      if (!freshNow || !freshRecord) return refused()
      // A rule or duplicate refusal tells of the record's own values: only of the fields the screen is handed.
      if (!r.ok) return { ...r, body: shownUniqueOnly(shownRulesOnly(r.body, deps.records.typeOf(freshNow.member, freshRecord.type)?.rules, showsOf(freshRecord.type)), showsOf(freshRecord.type)) }
      // The engine's answer was projected before that await: the record is the one read now, and an entry line of
      // a field the fresh record no longer shows (a source value whose source was taken away) is left out — and a
      // line of record links naming a record the person no longer reads (or one outside the screen's types, or a
      // file link: the bridge opens no files) likewise (authorization review follow-up round 3).
      const v = r.value
      const before = Object.keys(v.record.fields)
      const hidden = new Set(before.filter(k => !(k in (freshRecord.fields ?? {}))))
      // A field the plugin does not hand to the screen is left out of the answer too, before and after alike.
      const fields = fieldsOf(freshRecord.type)
      const shownLine = (ch: { field: string; before?: unknown; after?: unknown }) => !hidden.has(ch.field)
        && (ch.field.startsWith('links.')
          ? linksShown(ch.before, freshNow.member) && linksShown(ch.after, freshNow.member)
          : fields === null || ch.field === 'state' || ch.field === 'title' || fields.has(ch.field))
      const entry = v.entry && Array.isArray(v.entry.changes) ? { ...v.entry, changes: v.entry.changes.filter(shownLine) } : v.entry
      return ok({ ...v, record: handedRecord(freshRecord, fields), ...(entry !== undefined ? { entry } : {}) })
    },
    // The one way a screen makes a record: the create its plugin declares for the type, nothing more (a field, a link
    // or a place it does not declare is the one refusal), as the person, through the core's create.
    async create(withComputed) {
      const { computed, ...body } = withComputed
      const declared = plugin.creates.get(body.type)
      const def = deps.records.typeOf(caller.member, body.type)
      if (!declared || !def) return refused()
      const fields = body.fields ?? {}
      const links = body.links ?? {}
      if (!Object.keys(fields).every(f => declared.fields.includes(f)) || !Object.keys(links).every(l => declared.links.includes(l))) return refused()
      // Each link: records the screen may read, of the link's type, one for a link of one (the engine's rules for an action's links).
      for (const [name, v] of Object.entries(links)) {
        const l = Object.prototype.hasOwnProperty.call(def.links, name) ? def.links[name] : undefined
        const ids = v === null ? [] : Array.isArray(v) ? v : [v]
        if (!l || (l.cardinality === 'one' && ids.length > 1) || !ids.every(t => recordOf(t)?.record.type === l.target)) return refused()
      }
      const followed = def.placeFollows
      let place: Record<string, unknown>
      switch (declared.place) {
        case 'company': if (body.folder !== undefined) return refused(); place = { place: 'company' }; break
        case 'folder': if (body.folder === undefined) return refused(); place = { folder: body.folder }; break
        // Exactly one parent the screen reads: never none (the engine would fall back to another place).
        case 'parent': {
          const parent = followed ? links[followed] : undefined
          const one = Array.isArray(parent) ? (parent.length === 1 ? parent[0] : null) : parent
          if (body.folder !== undefined || typeof one !== 'string' || recordOf(one) === null) return refused()
          place = {}
          break
        }
      }
      // The record's id from the screen's request id: the same request again finds it instead of making another.
      const id = newRecordId(body.type, sha256Hex(new TextEncoder().encode([caller.member.companyId, caller.member.userId, plugin.id, body.type, body.requestId].join('\n'))).slice(0, 24))
      const before = recordOf(id)
      if (before) return ok({ record: handedRecord(before.record, fieldsOf(body.type)), reused: true as const })
      // The same request again found its record above, before anything is computed again (a retry stays a retry).
      const confirmed = computed === undefined ? null : await compute.confirm(computed)
      if (confirmed !== null && !confirmed.ok) return confirmed
      const engineBody = { type: body.type, title: body.title, fields, links, ...place, ...(declared.state !== null ? { state: declared.state } : {}) }
      // The core's place check, as the core's create route does (a folder that is there and may hold records).
      const placed = await deps.checkPlace(caller.member, engineBody)
      // That was awaited: the grant asked again, then — with no await before the write — the grant as listed, the
      // membership and the same role (the place check depended on it).
      if (!(await stillNow(null))) return refused()
      const held = holdsNow(null, caller.member.role)
      if (!held) return refused()
      if (!placed.ok) return placed
      const again = recordOf(id, held.member)
      if (again) return ok({ record: handedRecord(again.record, fieldsOf(body.type)), reused: true as const })
      const made = deps.create(held.member, caller.actor, engineBody, { id }, confirmed ? compute.heldFor(confirmed.value, 'create') : undefined)
      // Already there but not the screen's to read (or removed): nothing made, nothing told.
      if (!made.ok) return made.body.code === 'ID_TAKEN' ? refused() : { ...made, body: shownUniqueOnly(shownRulesOnly(offeringOnly(made.body, declared.fields), def.rules, showsOf(body.type)), showsOf(body.type)) }
      // Nothing was awaited since the grant and the membership were read again: the record as the person reads it now.
      const fresh = recordOf(id, held.member)
      if (!fresh) return refused()
      return ok({ record: handedRecord(fresh.record, fieldsOf(body.type)) })
    },
  }
  const ask: ApprovalRequestTools = {
    async request(recordId, operation, input, computed) {
      const confirmed = computed === undefined ? null : await compute.confirm(computed)
      if (confirmed !== null && !confirmed.ok) return confirmed
      // After that await, with none before the request: the grant as listed, the membership and the same role.
      const now = holdsNow(null, caller.member.role)
      if (!now) return refused()
      // The business plugin's use of the operation, in the version the frame runs: it must name `plugin` in `via`.
      const use = plugin.manifest.uses ? own(plugin.manifest.uses.operations, operation) : undefined
      if (!use || !reaches(use, callOf(caller.actor))) return refused()
      let target: string | null = null
      if (recordId !== null) {
        const detail = recordOf(recordId, now.member)
        if (!detail) return refused()
        target = detail.record.id
        // A change of a field the screen is not handed: its answers (the value there now, after a change outside) would tell it.
        const asked = input !== null && typeof input === 'object' && !Array.isArray(input) ? (input as { fields?: unknown }).fields : undefined
        const fields = fieldsOf(detail.record.type)
        if (asked !== null && typeof asked === 'object' && !Object.keys(asked).every(f => isHanded(fields, f))) return refused()
      }
      // Only ever a request: the checks there apply too (who, the installed version's `via`, the step gate, the policy must be prior).
      const r = await deps.requestApproval(now.member, caller.actor, plugin.id, target, operation, input, confirmed ? compute.heldFor(confirmed.value, 'approval') : undefined)
      if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'OPERATION_NOT_FOUND')) return refused()
      const held = await stillNow(target)
      if (!held) return refused()
      if (!r.ok) {
        // The rules of the record it is about, told as on an action (a record it would make: its type is the operation's,
        // not known here, so with `hands.bridge` written none is told, only that there are some).
        const about = target === null ? null : recordOf(target, held.member)?.record.type ?? null
        const shows = about !== null ? showsOf(about) : plugin.narrowed ? () => false : null
        return { ...r, body: shownUniqueOnly(shownRulesOnly(r.body, about !== null ? deps.records.typeOf(held.member, about)?.rules : undefined, shows), shows) }
      }
      // The card in the answer was built before that await: built again for the person as they are now, then the
      // grant, the membership (same role) and the record asked once more with no await (`holdsNow`).
      const made = r.value
      const card = await deps.approvalCard(held.member, made.approval.id)
      if (!card.ok || !holdsNow(target, held.member.role)) return refused()
      // With `hands.bridge` written, the card (the values before and after, precedents, similar records) is the core's
      // to show: the screen learns only that the request is there and its id.
      if (plugin.narrowed) return ok({ ...made, approval: { id: made.approval.id } })
      return ok({ ...made, approval: card.value.approval })
    },
    // An OK for an action on a record of the scope (its type's rule needs one): only arguments the screen is handed.
    async requestAction(recordId, action, input) {
      const detail = recordOf(recordId)
      if (!detail) return refused()
      const fields = fieldsOf(detail.record.type)
      const args = (input as { args?: unknown }).args
      if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args) || !Object.keys(args).every(f => isHanded(fields, f)))) return refused()
      const r = await deps.requestActionApproval(caller.member, caller.actor, plugin.id, detail.record.id, action, input)
      if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'ACTION_NOT_FOUND')) return refused()
      return asCard(r, detail.record.id)
    },
  }
  // An OK request answers as `request` does: the card built again for the person as they are now, or only its id.
  async function asCard(r: Outcome<ApprovalRequested>, target: string): Promise<Outcome<Omit<ApprovalRequested, 'approval'> & { approval: ApprovalView | { id: string } }>> {
    const held = await stillNow(target)
    if (!held) return refused()
    if (!r.ok) {
      const about = recordOf(target, held.member)?.record.type ?? null
      const shows = about !== null ? showsOf(about) : () => false
      return { ...r, body: shownUniqueOnly(shownRulesOnly(r.body, about !== null ? deps.records.typeOf(held.member, about)?.rules : undefined, shows), shows) }
    }
    const card = await deps.approvalCard(held.member, r.value.approval.id)
    if (!card.ok || !holdsNow(target, held.member.role)) return refused()
    if (plugin.narrowed) return ok({ ...r.value, approval: { id: r.value.approval.id } })
    return ok({ ...r.value, approval: card.value.approval })
  }
  /** A write's answer, after its await and `stillNow`: only the id, the state and the version (or the refusal as the screen may read it). */
  const answered = (recordId: string, r: Outcome<OutsideWriteRun>): Outcome<OutsideWriteAnswer> => {
    if (!r.ok && ['NOT_VIA', 'OPERATION_NOT_FOUND', 'OPERATION_RECORD_NOT_FOUND', 'RECORD_NOT_FOUND'].includes(String(r.body.code))) return refused()
    // The membership and the record once more with no await, then the type the refusal's rules are told from.
    const held = holdsNow(recordId)
    if (!held?.record) return refused()
    if (!r.ok) {
      const shows = showsOf(held.record.type)
      return { ...r, body: shownUniqueOnly(shownRulesOnly(r.body, deps.records.typeOf(held.member, held.record.type)?.rules, shows), shows) }
    }
    const o = r.value.operation
    return ok({ operation: o && { id: o.id, state: o.state, undoable: o.undoable }, record: r.value.record && { id: r.value.record.id, version: r.value.record.version } })
  }
  const outside: OutsideWriteTools = {
    async correct(recordId, operation, body) {
      // The operation's `via` (it must list `plugin`) is the core's to check, in the run (NOT_VIA: the one refusal).
      const detail = recordOf(recordId)
      if (!detail) return refused()
      // Only fields the screen is handed: the answers (the value now, after a change outside) would tell the others.
      if (!Object.keys(body.fields).every(f => isHanded(fieldsOf(detail.record.type), f))) return refused()
      const r = await deps.runUpdate(caller.member, caller.actor, plugin.id, detail.record.id, operation, body)
      if (!(await stillNow(detail.record.id))) return refused()
      return answered(detail.record.id, r)
    },
    async undo(recordId, operationId, fields) {
      const detail = recordOf(recordId)
      if (!detail) return refused()
      const handed = fieldsOf(detail.record.type)
      const r = await deps.undoLast(caller.member, plugin.id, operationId, { recordId: detail.record.id, call: callOf(caller.actor), via: { plugin: plugin.id, version: plugin.version }, handed: f => isHanded(handed, f), ...(fields ? { fields } : {}) })
      if (!(await stillNow(detail.record.id))) return refused()
      return answered(detail.record.id, r)
    },
  }
  // The plugin's person steps as runs its screen starts (runs-tools.ts), on the same grant.
  const runs = createRunsTools(deps, { member: caller.member, plugin, inScope: recordId => recordOf(recordId) !== null, stillNow })
  return { records: { read, 'declared-action': act, 'approval-request': ask, 'outside-write': outside }, compute: { compute: { run: compute.run, into: compute.into, document } }, approvals: { read: approvals }, runs }
}
