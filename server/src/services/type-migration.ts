/**
 * The operator's type migration (型の移行 段C 順6; design 「ACB 最初の型の移行」 2026-12-12 §3–§5; records.md "Moving
 * records to new types"): 試す (trial) · 切り替える (apply) · 照合する (verify) · 戻す (rollback). Only the operator's
 * command (`cli/type-migration.ts`) builds it; no route, screen, AI or plugin reaches it. It never starts a server:
 * nothing here has a clock job, a notice, a push or an outside send.
 *
 * - **試す** reads only. It hands the old records to the conversion (stage C step 5: given as a `MigrationConversion`)
 *   and checks its plan — every old id has a destination for every role, nothing new is wider than the old records it
 *   comes from, a group made by an earlier run is reused unchanged — and makes the **approval package**: the old ids,
 *   a digest of each old record (values, title, links, every layer of who sees it, its version and ledger length), the
 *   type versions, the people's answers, the conversion's name and a digest of its plan, and the fingerprint of all of
 *   it. The package holds no record text: apply reads the records again and runs the conversion again.
 * - **切り替える** reads the package again and writes only when its fingerprint is the live data's: one old record
 *   changed (a title or a link alone included), a type version, the answers or the plan → nothing is written. Then
 *   the migration writer: start (the old type 「見るだけ」 from here on), 人物 → 契約 → 在籍 in the plan's role order,
 *   the left-out ones, 照合, 済み. Stopped anywhere, the same command resumes the switching run: a group's record is
 *   made once per company (`record_migration_made`), so nothing is made twice.
 * - **照合する**: every old id has a destination for every role, every destination's record is there, and no new record
 *   is read by anyone who does not read every old record it comes from.
 * - **戻す**: only while no new record was changed (no entry after the move's first, no other change of its row, no link
 *   from another record onto it) and the new types hold no record the move did not make (closing them would freeze
 *   it) — then, in one transaction, the run becomes 戻した: the old type opens, the new types
 *   become 「見るだけ」. Nothing is deleted. Changed → nothing is done, and the changed records are named.
 *   **Moving again after a rollback** reuses the records the rolled-back run made (same group keys): a plan must reuse
 *   every one of them with the same contents, or apply stops before writing (a record of the earlier run left out would
 *   open with the new types; one with other contents would not be what the owner approved).
 *
 * Reports name records by opaque ids, roles and type names, and groups by a keyed handle (never a group key, which
 * may be a name). A viewer's report holds only the old records that member reads; no total, no count of what they
 * cannot read, no group size unless they read the whole group.
 */
import { canonicalJson } from '../../shared/core/fixed-content'
import type { LedgerValue } from '../../shared/core/record-ledger'
import { normalizeRecordTitle, type TypeDefinition } from '../../shared/core/record-types'
import { hashCanonical } from '../lib/content-hash'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { MigrationRunRow } from '../ports/record-migrations'
import type { RecordRow } from '../ports/records'
import type { Transactions } from '../ports/transactions'
import { recordReaders } from './record-access'
import { createMigrationRecordWriter, migrationMadeShapeDiffers, placeWithinOld, type MigrationRefusal, type Place } from './record-engine/migration-writer'
import { checkValue } from './record-engine/values'
import { currentTypes } from './record-index'
import { createTypeRetirement, recordedMigrationRuns } from './type-retirement'

// ------------------------------------------------------------------ the conversion's contract (stage C step 5)

/** One old record as the conversion sees it. */
export interface MigrationSourceRecord {
  id: string
  title: string
  summary: string
  state: string | null
  /** Server fields (stored values). */
  fields: Readonly<Record<string, LedgerValue>>
  /** Record links: name → target record ids, in order (file links are left out). */
  links: Readonly<Record<string, readonly string[]>>
  /**
   * Who sees it, as an opaque key: two old records with the same key are seen under the same rule (every layer:
   * folder, owner-only, members-only list, audience). What a conversion compares to keep apart what is seen apart.
   */
  placeKey: string
  /** Its ledger, oldest first: what was done and when (an entry's values are not here). */
  history: ReadonlyArray<{ version: number; action: string; at: string; reversesVersion: number | null }>
}

/** A planned record's link to another planned record (made earlier: its role comes first in `roles`). */
export interface MigrationLinkTarget { role: string; groupKey: string }

/** One new record the plan makes, for the old records of one group. */
export interface MigrationPlannedRecord {
  role: string
  /** The group the people approved (「田中さん」「法人Bの講座X」): one record per (role, group) per company. */
  groupKey: string
  type: string
  oldIds: string[]
  /** Whose place the new record takes (default the first old id); it must be within every other's. */
  placeFrom?: string
  title: string
  state: string | null
  fields: Record<string, LedgerValue>
  links: Record<string, MigrationLinkTarget[]>
}

/** An old record not moved for a role, with why (要確認 / 対象外). */
export interface MigrationLeftOut { oldId: string; role: string; result: 'needs_review' | 'excluded'; reason: string }

/**
 * A line of the report about one old record: what is still unknown (未確認), what a person answered that the new records
 * have no place for (確認済み), or what is not carried over (移さなかった情報).
 */
export interface MigrationNote { oldId: string; kind: 'unconfirmed' | 'confirmed' | 'not_carried'; text: string }

/**
 * 分からない所: one thing a person answers in the answers file (by `id`). For the operator's list: ids, kinds, the
 * choices and whether it is answered — the conversion's own words, never a record's text.
 */
export interface MigrationQuestion { id: string; kind: string; oldIds: string[]; choices: string[]; blocking: boolean; answered: boolean }

export interface MigrationPlan {
  /** The roles in the order they are written (人物 → 契約 → 在籍): a link points only to an earlier role. */
  roles: string[]
  records: MigrationPlannedRecord[]
  left: MigrationLeftOut[]
  notes: MigrationNote[]
  /** 分からない所 (absent: the conversion has none). */
  questions?: MigrationQuestion[]
  /** What the conversion could not take (an answer to no question, a choice not offered…): the plan is not packaged. */
  problems?: string[]
}

/**
 * The conversion of one old type (stage C step 5). Pure and deterministic: apply runs it again on the live records with
 * the approved answers and writes only when the plan is the approved one.
 */
export interface MigrationConversion {
  /** Its name and version: part of the fingerprint, so a changed conversion needs a new approval. */
  id: string
  oldType: string
  newTypes: readonly string[]
  /** `types`: the definitions in force of the old type and every new one (option labels, states). */
  convert(input: { records: readonly MigrationSourceRecord[]; answers: unknown; types: Readonly<Record<string, TypeDefinition>> }): MigrationPlan
}

// ------------------------------------------------------------------ the approval package

export const MIGRATION_PACKAGE_FORMAT = 'acb-type-migration-package/1'

/** What the owner approves (design §3 ⑤). No record text: digests, ids, versions, the answers. */
export interface MigrationPackage {
  format: typeof MIGRATION_PACKAGE_FORMAT
  companyId: string
  oldType: string
  newTypes: string[]
  conversion: string
  roles: string[]
  /** Type name → the version in force (the old type and every new one). */
  typeVersions: Record<string, number>
  /** Old record id → the digest of everything about it the move depends on. */
  records: Record<string, string>
  answers: unknown
  /** The digest of the conversion's plan. */
  plan: string
  /** The digest of all of the above. */
  fingerprint: string
}

export function packageFingerprint(pkg: Omit<MigrationPackage, 'fingerprint'> & { fingerprint?: string }): string {
  const rest: Record<string, unknown> = { ...pkg }
  delete rest.fingerprint
  return hashCanonical(canonicalJson(rest))
}

/** A package read from a file: its shape and its own fingerprint, or null. */
export function readPackage(input: unknown): MigrationPackage | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const p = input as Partial<MigrationPackage>
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
  const map = (v: unknown, of: 'string' | 'number') => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every(x => typeof x === of)
  if (p.format !== MIGRATION_PACKAGE_FORMAT || typeof p.companyId !== 'string' || typeof p.oldType !== 'string' || !strings(p.newTypes)
    || typeof p.conversion !== 'string' || !strings(p.roles) || !map(p.typeVersions, 'number') || !map(p.records, 'string')
    || typeof p.plan !== 'string' || typeof p.fingerprint !== 'string' || !('answers' in p)) return null
  try {
    return packageFingerprint(p as MigrationPackage) === p.fingerprint ? p as MigrationPackage : null
  } catch {
    return null
  }
}

// ------------------------------------------------------------------ the service

export interface TypeMigrationDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  memberships: Pick<MembershipRepository, 'roleOf' | 'listByCompany'>
}

/** What the live data says, for one old type. */
interface Live {
  rows: Map<string, RecordRow>
  sources: MigrationSourceRecord[]
  digests: Record<string, string>
  typeVersions: Record<string, number>
  /** The definitions in force (the conversion's `types`). */
  definitions: Record<string, TypeDefinition>
}

/** A trial's or an apply's look at a plan. `problems` name ids, roles, types and handles only. */
export interface PlanCheck {
  problems: string[]
  /** role → records to make / to reuse (made by an earlier run or earlier in this one). */
  counts: Record<string, { make: number; reuse: number }>
  needsReview: number
  excluded: number
  unconfirmed: number
  confirmed: number
  notCarried: number
}

export type TrialResult =
  | { ok: true; package: MigrationPackage; check: PlanCheck; oldRecords: number; plan: MigrationPlan }
  | { ok: false; reason: 'unknown-company-or-type' | 'conversion-differs' | 'plan-problems'; check?: PlanCheck; plan?: MigrationPlan; detail?: string }

export type ApplyRefusal =
  | 'package-damaged' | 'conversion-differs' | 'approver-not-owner' | 'package-stale' | 'another-run-switching'
  | 'plan-problems' | 'not-verified' | MigrationRefusal

export type ApplyResult =
  | { ok: true; runId: string; resumed: boolean; alreadyDone: boolean; made: Record<string, { created: number; reused: number }>; left: number; signal: 'not-sent' }
  | { ok: false; reason: ApplyRefusal; runId?: string; detail?: string[] }

export interface VerifyResult { ok: boolean; problems: string[]; oldRecords: number; destinations: number; newRecords: number }

export type RollbackResult =
  | { ok: true; runId: string; newRecords: number }
  | { ok: false; reason: 'run-not-found' | 'run-not-open' | 'not-latest-run' | 'changed'; changed?: Array<{ id: string; what: string[] }> }

const PAGE = 500

/** A viewer's report: the words for a row whose question also involves a record the viewer does not read. */
const VAGUE_WORDS = 'ほかの記録とあわせて確かめることがあります（詳しくは管理する人が確かめます）'

/** Thrown inside apply's first transaction to roll the run's start back and answer this instead. */
class ApplyStop extends Error {
  constructor(readonly result: Extract<ApplyResult, { ok: false }>) { super('apply stopped') }
}

/** As JSON would carry it (an absent optional key, not `undefined`): what a package file holds and is compared with. */
const asJson = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)))

export function createTypeMigration(deps: TypeMigrationDeps) {
  const retirement = createTypeRetirement({ runsOf: recordedMigrationRuns(deps.companyData) })
  const roleOf = (companyId: string, userId: string) => deps.memberships.roleOf(companyId, userId)
  const writer = createMigrationRecordWriter({
    companyData: deps.companyData, transactions: deps.transactions, clock: deps.clock, ids: deps.ids,
    roleOf, isMember: (companyId, userId) => roleOf(companyId, userId) !== null,
    retirement: (companyId, type) => retirement.reasonOf(companyId, type),
  })
  const recordsOf = (companyId: string) => deps.companyData.forCompany(companyId).records
  const bookOf = (companyId: string) => deps.companyData.forCompany(companyId).recordMigrations
  const isMember = (companyId: string) => (id: string) => roleOf(companyId, id) !== null

  /** Every layer of who sees a record, as stored (lists sorted: their order means nothing). */
  function placeOf(r: RecordRow) {
    return {
      scopeId: r.scopeId, path: r.path, folder: r.folder, personalOwner: r.personalOwner,
      members: r.members === null ? null : [...r.members].sort(),
      memberSets: (r.memberSets ?? []).map(s => `${s.type}:${s.id}`).sort(),
      audience: r.audience ? { id: r.audience.id, subjects: r.audience.subjects.map(s => `${s.type}:${s.id}`).sort() } : null,
    }
  }

  /** The live old records of a type and what they digest to; null when the company or a type is not there. */
  function readLive(companyId: string, oldType: string, newTypes: readonly string[]): Live | null {
    const records = recordsOf(companyId)
    const types = currentTypes(records)
    const typeVersions: Record<string, number> = {}
    const definitions: Record<string, TypeDefinition> = {}
    for (const t of [oldType, ...newTypes]) {
      const current = types.get(t)
      if (!current) return null
      typeVersions[t] = current.version
      definitions[t] = current.definition
    }
    const ids: string[] = []
    for (let after: string | null = null; ;) {
      const page = records.candidatePage({ types: [oldType] }, after, PAGE)
      ids.push(...page.map(r => r.id))
      if (page.length < PAGE) break
      after = page[page.length - 1].id
    }
    const rows = new Map(records.byIds(ids).map(r => [r.id, r]))
    const states = new Map(records.states(ids).map(s => [s.recordId, s]))
    const links = new Map<string, Array<{ name: string; position: number; targetId: string | null; targetPath: string | null }>>()
    for (const l of records.linksFrom(ids)) links.set(l.sourceId, [...(links.get(l.sourceId) ?? []), { name: l.name, position: l.position, targetId: l.targetId, targetPath: l.targetPath }])
    const sources: MigrationSourceRecord[] = []
    const digests: Record<string, string> = {}
    for (const id of [...ids].sort()) {
      const r = rows.get(id) as RecordRow
      const st = states.get(id)
      const out = (links.get(id) ?? []).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.position - b.position))
      const fields = st ? JSON.parse(st.fields) as Record<string, LedgerValue> : {}
      const place = placeOf(r)
      const recordLinks: Record<string, string[]> = {}
      for (const l of out) if (l.targetId !== null) recordLinks[l.name] = [...(recordLinks[l.name] ?? []), l.targetId]
      const ledger = records.ledger(id)
      sources.push({
        id, title: r.title, summary: r.summary, state: st?.state ?? null, fields, links: recordLinks, placeKey: hashCanonical(canonicalJson(place)).slice(7, 23),
        history: ledger.map(e => ({ version: e.version, action: e.action, at: e.at, reversesVersion: e.reversesVersion })),
      })
      digests[id] = hashCanonical(canonicalJson({
        id, type: r.type, typeVersion: r.typeVersion, title: r.title, summary: r.summary, createdAt: r.createdAt, updatedAt: r.updatedAt,
        removedAt: r.removedAt, state: st?.state ?? null, version: st?.version ?? 0, stateUpdatedAt: st?.updatedAt ?? null, fields,
        links: out, place, ledger: ledger.length,
      }))
    }
    return { rows, sources, digests, typeVersions, definitions }
  }

  /** A group's handle in reports: keyed by the package's fingerprint, never the key itself, never a sequence. */
  const handleOf = (secret: string, role: string, groupKey: string) => `${role}:${hashCanonical(canonicalJson([secret, role, groupKey])).slice(7, 13)}`

  /** The fields of a planned record as the writer would store them (null where a value is refused). */
  function storedFields(companyId: string, type: string, fields: Record<string, LedgerValue>): Record<string, LedgerValue> | null {
    const def = currentTypes(recordsOf(companyId)).get(type)?.definition
    if (!def) return null
    const out: Record<string, LedgerValue> = {}
    for (const [name, value] of Object.entries(fields)) {
      const f = Object.prototype.hasOwnProperty.call(def.fields, name) ? def.fields[name] : undefined
      if (!f) return null
      const v = checkValue(f.kind, value, f.options, isMember(companyId))
      if (v !== null && typeof v === 'object') return null
      if (v !== null) out[name] = v
    }
    return out
  }

  /** Does a record made earlier hold what the plan would make (title, state, fields, links)? */
  function sameAsPlanned(companyId: string, oldType: string, recordId: string, p: MigrationPlannedRecord): boolean {
    const records = recordsOf(companyId)
    const book = bookOf(companyId)
    const row = records.byIds([recordId])[0]
    const st = records.states([recordId])[0]
    if (!row || !st || row.removedAt !== null || row.type !== p.type) return false
    const title = normalizeRecordTitle(p.title)
    if ('error' in title || title.title !== row.title || st.state !== p.state) return false
    const fields = storedFields(companyId, p.type, p.fields)
    const stored = Object.fromEntries(Object.entries(JSON.parse(st.fields) as Record<string, LedgerValue>).filter(([, v]) => v !== null))
    if (!fields || canonicalJson(fields) !== canonicalJson(stored)) return false
    const want: Record<string, string[]> = {}
    for (const [name, targets] of Object.entries(p.links)) {
      const ids = [...new Set(targets.map(t => book.made(oldType, t.role, t.groupKey)?.recordId ?? ''))]
      if (ids.length > 0) want[name] = ids
    }
    const have: Record<string, string[]> = {}
    for (const l of records.linksFrom([recordId]).sort((a, b) => a.position - b.position)) {
      if (l.targetId !== null) have[l.name] = [...(have[l.name] ?? []), l.targetId]
    }
    return canonicalJson(want) === canonicalJson(have)
  }

  /** Everything checked before anything is written (試す and 切り替える share it). */
  function checkPlan(companyId: string, oldType: string, newTypes: readonly string[], live: Live, plan: MigrationPlan, secret: string): PlanCheck {
    const problems: string[] = []
    const book = bookOf(companyId)
    const handle = (role: string, key: string) => handleOf(secret, role, key)
    const oldIds = new Set(live.rows.keys())
    const roleIndex = new Map(plan.roles.map((r, i) => [r, i]))
    if (roleIndex.size !== plan.roles.length || plan.roles.length === 0) problems.push('roles: empty or repeated')
    const counts: PlanCheck['counts'] = Object.fromEntries(plan.roles.map(r => [r, { make: 0, reuse: 0 }]))
    const groups = new Map<string, MigrationPlannedRecord>()
    const covered = new Map<string, string>()
    const cover = (oldId: string, role: string, what: string) => {
      const k = `${oldId}|${role}`
      if (covered.has(k)) problems.push(`${oldId} ${role}: two destinations`)
      covered.set(k, what)
    }
    for (const p of plan.records) {
      const h = handle(p.role, p.groupKey)
      if (!roleIndex.has(p.role)) { problems.push(`${h}: role not in roles`); continue }
      if (!newTypes.includes(p.type)) problems.push(`${h}: type ${p.type} not a new type`)
      const k = `${p.role}|${p.groupKey}`
      if (groups.has(k)) problems.push(`${h}: the group is planned twice`)
      groups.set(k, p)
      const ids = [...new Set(p.oldIds)]
      if (ids.length === 0 || ids.some(id => !oldIds.has(id))) problems.push(`${h}: an old id that is not a live record of ${oldType}`)
      for (const id of ids) cover(id, p.role, `migrated:${p.groupKey}`)
      const placeFrom = p.placeFrom ?? ids[0]
      if (!ids.includes(placeFrom)) problems.push(`${h}: placeFrom is not one of its old ids`)
      if (storedFields(companyId, p.type, p.fields) === null) problems.push(`${h}: a field the type does not take`)
      const made = book.made(oldType, p.role, p.groupKey)
      if (made) {
        counts[p.role].reuse++
        if (!sameAsPlanned(companyId, oldType, made.recordId, p)) problems.push(`${h}: made earlier as ${made.recordId} with other contents`)
      } else {
        counts[p.role].make++
      }
      // New ⊆ old for every old record it comes from (the writer checks it again when it writes).
      const from = live.rows.get(placeFrom)
      const existing = made ? recordsOf(companyId).byIds([made.recordId])[0] : undefined
      const place: Place | undefined = existing ?? (from ? { ...from, id: 'planned', type: p.type, path: null } : undefined)
      if (place && ids.some(id => live.rows.has(id) && !placeWithinOld({ companyData: deps.companyData, roleOf }, companyId, place, live.rows.get(id) as RecordRow))) {
        problems.push(`${h}: would be read by someone who does not read every old record it comes from`)
      }
    }
    for (const p of plan.records) {
      for (const [name, targets] of Object.entries(p.links)) {
        for (const t of targets) {
          const target = groups.get(`${t.role}|${t.groupKey}`)
          if (!target || (roleIndex.get(t.role) ?? Infinity) >= (roleIndex.get(p.role) ?? -1)) problems.push(`${handle(p.role, p.groupKey)}: link ${name} to a group not planned before it`)
        }
      }
    }
    for (const l of plan.left) {
      if (!oldIds.has(l.oldId) || !roleIndex.has(l.role)) { problems.push(`${l.oldId} ${l.role}: left out, but not an old id or a role`); continue }
      cover(l.oldId, l.role, `${l.result}:${l.reason}`)
    }
    // 漏れゼロ: every old record, every role.
    for (const id of oldIds) for (const role of plan.roles) if (!covered.has(`${id}|${role}`)) problems.push(`${id} ${role}: no destination`)
    // What an earlier run wrote stays: a destination is never changed, and a group made earlier is reused.
    for (const d of book.destinations(oldType)) {
      const want = covered.get(`${d.oldId}|${d.role}`)
      const was = d.result === 'migrated' ? `migrated:${d.groupKey}` : `${d.result}:${d.reason}`
      if (want !== undefined && want !== was) problems.push(`${d.oldId} ${d.role}: an earlier run sent it elsewhere`)
      if (want === undefined) problems.push(`${d.oldId} ${d.role}: an earlier run's destination is not in the plan`)
    }
    for (const m of book.madeFor(oldType)) {
      if (!groups.has(`${m.role}|${m.groupKey}`)) problems.push(`${handle(m.role, m.groupKey)}: made by an earlier run (${m.recordId}) and not reused`)
    }
    for (const p of plan.problems ?? []) problems.push(`conversion: ${p}`)
    const notes = (kind: MigrationNote['kind']) => plan.notes.filter(n => n.kind === kind && oldIds.has(n.oldId)).length
    return {
      problems, counts,
      needsReview: new Set(plan.left.filter(l => l.result === 'needs_review').map(l => l.oldId)).size,
      excluded: new Set(plan.left.filter(l => l.result === 'excluded').map(l => l.oldId)).size,
      unconfirmed: notes('unconfirmed'), confirmed: notes('confirmed'), notCarried: notes('not_carried'),
    }
  }

  /** The package of the live data, the answers and the plan (no fingerprint check: it computes one). */
  function packageOf(companyId: string, conversion: MigrationConversion, live: Live, answers: unknown, plan: MigrationPlan): MigrationPackage {
    const body: Omit<MigrationPackage, 'fingerprint'> = {
      format: MIGRATION_PACKAGE_FORMAT, companyId, oldType: conversion.oldType, newTypes: [...conversion.newTypes], conversion: conversion.id,
      roles: [...plan.roles], typeVersions: live.typeVersions, records: live.digests, answers: asJson(answers), plan: hashCanonical(canonicalJson(asJson(plan))),
    }
    return { ...body, fingerprint: packageFingerprint(body) }
  }

  /** The handles' key: stable for the same company, type, conversion and answers (trial and apply print the same). */
  const secretOf = (companyId: string, conversion: MigrationConversion, answers: unknown) => hashCanonical(canonicalJson([companyId, conversion.id, asJson(answers)]))

  function latestRun(companyId: string, oldType: string): MigrationRunRow | null {
    const runs = bookOf(companyId).runs().filter(r => r.oldType === oldType)
    return runs.length > 0 ? runs[runs.length - 1] : null
  }

  function verifyRun(companyId: string, run: MigrationRunRow, roles: readonly string[]): VerifyResult {
    const records = recordsOf(companyId)
    const book = bookOf(companyId)
    const problems: string[] = []
    const olds = new Map(records.byIds(run.oldIds).map(r => [r.id, r]))
    const made = new Set<string>()
    let destinations = 0
    for (const oldId of run.oldIds) {
      const old = olds.get(oldId)
      if (!old || old.removedAt !== null) { problems.push(`${oldId}: the old record is gone`); continue }
      for (const role of roles) {
        const d = book.destination(run.oldType, oldId, role)
        if (!d) { problems.push(`${oldId} ${role}: no destination`); continue }
        destinations++
        if (d.result !== 'migrated') continue
        const m = book.made(run.oldType, role, d.groupKey as string)
        const row = m ? records.byIds([m.recordId])[0] : undefined
        if (!m || !row || row.removedAt !== null || !run.newTypes.includes(row.type)) { problems.push(`${oldId} ${role}: its new record is not there`); continue }
        made.add(row.id)
        if (!placeWithinOld({ companyData: deps.companyData, roleOf }, companyId, row, old)) problems.push(`${row.id}: read by someone who does not read ${oldId}`)
      }
    }
    return { ok: problems.length === 0, problems, oldRecords: run.oldIds.length, destinations, newRecords: made.size }
  }

  /** The new records a run's old records went to (made by it or reused from an earlier run). */
  function newRecordsOf(companyId: string, run: MigrationRunRow): string[] {
    const book = bookOf(companyId)
    const ids = new Set<string>()
    for (const d of book.destinations(run.oldType)) {
      if (d.result !== 'migrated' || !run.oldIds.includes(d.oldId)) continue
      const m = book.made(run.oldType, d.role, d.groupKey as string)
      if (m) ids.add(m.recordId)
    }
    return [...ids].sort()
  }

  return {
    /** 試す: read only. The plan's check, and the package when there is no problem. */
    trial(companyId: string, conversion: MigrationConversion, answers: unknown): TrialResult {
      const live = readLive(companyId, conversion.oldType, conversion.newTypes)
      if (!live) return { ok: false, reason: 'unknown-company-or-type' }
      const plan = conversion.convert({ records: live.sources, answers, types: live.definitions })
      const check = checkPlan(companyId, conversion.oldType, conversion.newTypes, live, plan, secretOf(companyId, conversion, answers))
      if (check.problems.length > 0) return { ok: false, reason: 'plan-problems', check, plan }
      return { ok: true, package: packageOf(companyId, conversion, live, answers, plan), check, oldRecords: live.rows.size, plan }
    },

    /**
     * A viewer's report of a trial: one line per old record **that member reads**, in id order, never a total.
     * A group's size is shown only when the member reads every old record of it; the last line is always there.
     */
    viewerReport(companyId: string, userId: string, conversion: MigrationConversion, answers: unknown, plan: MigrationPlan): string[] | null {
      const role = roleOf(companyId, userId)
      const live = readLive(companyId, conversion.oldType, conversion.newTypes)
      if (role === null || !live) return null
      const scopes = deps.companyData.forCompany(companyId).scopes.listWithRules()
      const members = deps.memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, role: m.role }))
      const readersOf = (row: Place) => new Set(recordReaders(companyId, row, members, scopes))
      const reads = (row: RecordRow) => readersOf(row).has(userId)
      const secret = secretOf(companyId, conversion, answers)
      const header = ['旧記録', '結果', ...plan.roles, '未確認のこと', '確認したこと', '移さなかった情報', '見える人の変化']
      const lines = [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`]
      const cell = (s: string) => s.replace(/[|\r\n]/g, ' ')
      // A question about several old records draws its words (a reason to wait, a note) from all of them (Codex review
      // 2026-12-13): on a row that shares one with a record this member does not read, those words are one fixed line
      // — nothing about the other record, not even how many there are.
      const hidden = new Set([...live.rows].filter(([, r]) => !reads(r)).map(([id]) => id))
      const touched = new Set((plan.questions ?? []).filter(q => q.oldIds.some(o => hidden.has(o))).flatMap(q => q.oldIds))
      for (const id of [...live.rows.keys()].sort()) {
        const old = live.rows.get(id) as RecordRow
        if (!reads(old)) continue
        const vague = touched.has(id)
        const mine = plan.records.filter(p => p.oldIds.includes(id))
        const left = plan.left.filter(l => l.oldId === id)
        const result = mine.length === 0 && left.length > 0 ? (left.some(l => l.result === 'needs_review') ? '要確認' : '対象外')
          : left.length > 0 ? `一部 要確認（${left.map(l => l.role).join('・')}）` : '移す'
        const groups = plan.roles.map(r => {
          const p = mine.find(x => x.role === r)
          if (!p) { const l = left.find(x => x.role === r); return l ? (vague ? VAGUE_WORDS : l.reason) : '—' }
          const all = p.oldIds.every(o => live.rows.has(o) && reads(live.rows.get(o) as RecordRow))
          return `${handleOf(secret, p.role, p.groupKey)}${all && p.oldIds.length > 1 ? `（旧記録${p.oldIds.length}件から）` : ''}`
        })
        const change = mine.length === 0 ? '—' : (() => {
          const before = readersOf(old)
          let narrower = false
          for (const p of mine) {
            const from = live.rows.get(p.placeFrom ?? p.oldIds[0])
            if (!from) return '—'
            const after = readersOf(from)
            if ([...after].some(u => !before.has(u))) return '広くなる（このままでは移せません）'
            if (after.size < before.size) narrower = true
          }
          return narrower ? '狭くなる' : '変わらない'
        })()
        const notes = (kind: MigrationNote['kind']) => (vague && kind !== 'not_carried' ? VAGUE_WORDS
          : plan.notes.filter(n => n.oldId === id && n.kind === kind).map(n => n.text).join('／') || '—')
        lines.push(`| ${[id, result, ...groups, notes('unconfirmed'), notes('confirmed'), notes('not_carried'), change].map(cell).join(' | ')} |`)
      }
      lines.push('', 'あなたが見られない記録があれば、見られる人に別の表を渡します。')
      return lines
    },

    /** 切り替える: only the approved package, resumable, then 照合 and 済み. */
    apply(companyId: string, conversion: MigrationConversion, input: unknown, approvedBy: string): ApplyResult {
      const pkg = readPackage(input)
      if (!pkg || pkg.companyId !== companyId) return { ok: false, reason: 'package-damaged' }
      if (pkg.conversion !== conversion.id || pkg.oldType !== conversion.oldType) return { ok: false, reason: 'conversion-differs' }
      if (roleOf(companyId, approvedBy) !== 'owner') return { ok: false, reason: 'approver-not-owner' }
      // Close first, then look (Codex review 2026-12-13): the run starts (the old type 「見るだけ」 from here on) and the
      // live data is read and checked against the package **in the same transaction**. A change committed before it is
      // seen (→ stale, the start rolled back: no run, the type open as before); none can come after it, since every
      // writer checks the type again inside its own write's transaction. Never a moment where the package was checked
      // and the old type is still open.
      const begun = (() => {
        try {
          return deps.transactions.run(() => {
            const latest = latestRun(companyId, pkg.oldType)
            if (latest?.state === 'done' && latest.packageFingerprint === pkg.fingerprint) {
              return { done: true as const, runId: latest.id }
            }
            const switching = bookOf(companyId).switchingRun(pkg.oldType)
            if (switching && switching.packageFingerprint !== pkg.fingerprint) throw new ApplyStop({ ok: false, reason: 'another-run-switching', runId: switching.id })
            let run = switching
            if (!run) {
              const started = writer.start(companyId, {
                oldType: pkg.oldType, newTypes: pkg.newTypes, packageFingerprint: pkg.fingerprint, oldIds: Object.keys(pkg.records).sort(),
                approvedBy, approvedAt: deps.clock.now(),
              })
              if (!started.ok) throw new ApplyStop({ ok: false, reason: started.reason })
              run = started.run
            }
            const live = readLive(companyId, pkg.oldType, pkg.newTypes)
            if (!live) throw new ApplyStop({ ok: false, reason: 'package-stale', detail: ['types'] })
            const plan = conversion.convert({ records: live.sources, answers: pkg.answers, types: live.definitions })
            const now = packageOf(companyId, conversion, live, pkg.answers, plan)
            if (now.fingerprint !== pkg.fingerprint) {
              const ids = new Set([...Object.keys(pkg.records), ...Object.keys(now.records)])
              const detail = [...ids].filter(id => pkg.records[id] !== now.records[id]).sort()
              if (canonicalJson(pkg.typeVersions) !== canonicalJson(now.typeVersions)) detail.push('types')
              if (pkg.plan !== now.plan) detail.push('plan')
              throw new ApplyStop({ ok: false, reason: 'package-stale', detail })
            }
            const check = checkPlan(companyId, pkg.oldType, pkg.newTypes, live, plan, secretOf(companyId, conversion, pkg.answers))
            if (check.problems.length > 0) throw new ApplyStop({ ok: false, reason: 'plan-problems', detail: check.problems })
            return { done: false as const, run, plan, resumed: switching !== null }
          })
        } catch (error) {
          if (error instanceof ApplyStop) return error.result
          throw error
        }
      })()
      if ('ok' in begun) return begun
      if (begun.done) return { ok: true, runId: begun.runId, resumed: false, alreadyDone: true, made: {}, left: 0, signal: 'not-sent' }
      const { run, plan } = begun
      const switching = begun.resumed
      const book = bookOf(companyId)
      const made: Record<string, { created: number; reused: number }> = Object.fromEntries(plan.roles.map(r => [r, { created: 0, reused: 0 }]))
      // 人物 → 契約 → 在籍: a link points only to a role made before.
      for (const role of plan.roles) {
        for (const p of plan.records.filter(x => x.role === role)) {
          const links: Record<string, string[]> = {}
          for (const [name, targets] of Object.entries(p.links)) {
            links[name] = targets.map(t => book.made(pkg.oldType, t.role, t.groupKey)?.recordId ?? '')
          }
          const r = writer.make(companyId, run.id, {
            oldIds: p.oldIds, ...(p.placeFrom ? { placeFrom: p.placeFrom } : {}), role: p.role, groupKey: p.groupKey, type: p.type,
            title: p.title, state: p.state, fields: p.fields, links,
          })
          if (!r.ok) return { ok: false, reason: r.reason, runId: run.id, detail: [handleOf(secretOf(companyId, conversion, pkg.answers), p.role, p.groupKey)] }
          made[role][r.created ? 'created' : 'reused']++
        }
      }
      for (const l of plan.left) {
        const r = writer.leave(companyId, run.id, { oldId: l.oldId, role: l.role, result: l.result, reason: l.reason })
        if (!r.ok) return { ok: false, reason: r.reason, runId: run.id, detail: [`${l.oldId} ${l.role}`] }
      }
      const verified = verifyRun(companyId, run, plan.roles)
      if (!verified.ok) return { ok: false, reason: 'not-verified', runId: run.id, detail: verified.problems }
      const ended = writer.end(companyId, run.id, 'done')
      if (!ended.ok) return { ok: false, reason: ended.reason, runId: run.id }
      return { ok: true, runId: run.id, resumed: switching, alreadyDone: false, made, left: plan.left.length, signal: 'not-sent' }
    },

    /** 照合する: the run of this package (the latest with its fingerprint). */
    verify(companyId: string, input: unknown): VerifyResult | null {
      const pkg = readPackage(input)
      if (!pkg || pkg.companyId !== companyId) return null
      const run = bookOf(companyId).runs().filter(r => r.oldType === pkg.oldType && r.packageFingerprint === pkg.fingerprint).pop()
      return run ? verifyRun(companyId, run, pkg.roles) : null
    },

    /** 戻す: only the latest run of its old type, only while no new record was changed. Nothing is deleted. */
    rollback(companyId: string, runId: string): RollbackResult {
      const book = bookOf(companyId)
      const records = recordsOf(companyId)
      return deps.transactions.run((): RollbackResult => {
        const run = book.run(runId)
        if (!run) return { ok: false, reason: 'run-not-found' }
        if (run.state === 'rolled_back') return { ok: false, reason: 'run-not-open' }
        if (latestRun(companyId, run.oldType)?.id !== run.id) return { ok: false, reason: 'not-latest-run' }
        const ids = newRecordsOf(companyId, run)
        const ours = new Set(book.madeFor(run.oldType).map(m => m.recordId))
        const rows = new Map(records.byIds(ids).map(r => [r.id, r]))
        const states = new Map(records.states(ids).map(s => [s.recordId, s]))
        const linkedFrom = new Set(records.linksTo(ids).filter(l => !ours.has(l.sourceId)).map(l => l.targetId))
        const changed: Array<{ id: string; what: string[] }> = []
        for (const id of ids) {
          const row = rows.get(id)
          const what: string[] = []
          if (!row || row.removedAt !== null || row.updatedAt !== row.createdAt) what.push('row')
          if (states.get(id)?.version !== 1) what.push('state')
          const ledger = records.ledger(id)
          if (ledger.length !== 1) what.push('ledger')
          // Links and audience against what the move wrote: a path that writes no entry (an import's link update) too.
          else if (migrationMadeShapeDiffers(ledger[0], records.linksFrom([id]), row?.audience?.id ?? null)) what.push('links-or-audience')
          if (linkedFrom.has(id)) what.push('linked')
          if (what.length > 0) changed.push({ id, what })
        }
        // Rolling back closes the new types whole: a record of them the move did not make (a person's, the AI's, an
        // import's, made once 済み opened them) would be frozen with them. Then nothing is rolled back; they are named.
        for (let after: string | null = null; ;) {
          const page = records.candidatePage({ types: run.newTypes }, after, PAGE)
          for (const r of page) if (!ours.has(r.id)) changed.push({ id: r.id, what: ['not-made-by-the-move'] })
          if (page.length < PAGE) break
          after = page[page.length - 1].id
        }
        if (changed.length > 0) return { ok: false, reason: 'changed', changed }
        const ended = writer.end(companyId, run.id, 'rolled_back')
        if (!ended.ok) return { ok: false, reason: 'run-not-open' }
        return { ok: true, runId: run.id, newRecords: ids.length }
      })
    },

    /** The runs of a company (the operator's list: ids, types, states, times). */
    runs(companyId: string): MigrationRunRow[] {
      return bookOf(companyId).runs()
    },
  }
}

export type TypeMigration = ReturnType<typeof createTypeMigration>
