/**
 * The type migration's pure parts (records.md "Moving records to new types"): the conversion's contract (what a
 * business type's conversion takes and gives), the approval package (its format, fingerprint and reading), and the
 * keyed handles reports name groups by. No storage, no clock: the service (`type-migration.ts`) reads the live data.
 */
import { canonicalJson } from '../../shared/core/fixed-content'
import type { LedgerValue } from '../../shared/core/record-ledger'
import type { TypeDefinition } from '../../shared/core/record-types'
import { hashCanonical } from '../lib/content-hash'
import type { RecordRow } from '../ports/records'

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

/** What the live data says, for one old type. */
export interface Live {
  rows: Map<string, RecordRow>
  sources: MigrationSourceRecord[]
  digests: Record<string, string>
  typeVersions: Record<string, number>
  /** The definitions in force (the conversion's `types`). */
  definitions: Record<string, TypeDefinition>
}

/** As JSON would carry it (an absent optional key, not `undefined`): what a package file holds and is compared with. */
export const asJson = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v)))

/** A group's handle in reports: keyed by the package's fingerprint, never the key itself, never a sequence. */
export const handleOf = (secret: string, role: string, groupKey: string) => `${role}:${hashCanonical(canonicalJson([secret, role, groupKey])).slice(7, 13)}`

/** The handles' key: stable for the same company, type, conversion and answers (trial and apply print the same). */
export const secretOf = (companyId: string, conversion: MigrationConversion, answers: unknown) => hashCanonical(canonicalJson([companyId, conversion.id, asJson(answers)]))

/** The package of the live data, the answers and the plan (no fingerprint check: it computes one). */
export function packageOf(companyId: string, conversion: MigrationConversion, live: Live, answers: unknown, plan: MigrationPlan): MigrationPackage {
  const body: Omit<MigrationPackage, 'fingerprint'> = {
    format: MIGRATION_PACKAGE_FORMAT, companyId, oldType: conversion.oldType, newTypes: [...conversion.newTypes], conversion: conversion.id,
    roles: [...plan.roles], typeVersions: live.typeVersions, records: live.digests, answers: asJson(answers), plan: hashCanonical(canonicalJson(asJson(plan))),
  }
  return { ...body, fingerprint: packageFingerprint(body) }
}
