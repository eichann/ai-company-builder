/**
 * The type migration's reading of the live data and its plan check (records.md "Moving records to new types"):
 * what 試す and 切り替える both run before anything is written. Reads only.
 */
import { canonicalJson } from '../../shared/core/fixed-content'
import type { LedgerValue } from '../../shared/core/record-ledger'
import { normalizeRecordTitle, type TypeDefinition } from '../../shared/core/record-types'
import { hashCanonical } from '../lib/content-hash'
import type { CompanyDataSource } from '../ports/company-data'
import type { RecordRow } from '../ports/records'
import { placeWithinOld, type Place } from './record-engine/migration-writer'
import { checkValue } from './record-engine/values'
import { currentTypes } from './record-index'
import { handleOf, type Live, type MigrationNote, type MigrationPlan, type MigrationPlannedRecord, type MigrationSourceRecord } from './type-migration-package'
import type { Role } from '../../shared/core/roles'

export const PAGE = 500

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

export function createMigrationReading(deps: { companyData: CompanyDataSource; roleOf: (companyId: string, userId: string) => Role | null }) {
  const { roleOf } = deps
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

  return { readLive, checkPlan }
}
