/**
 * The bookkeeping of moving a company's records from one type to new ones (型の移行 段C, records.md "Moving records
 * to new types"): the run, the new records made (once per group key), and where each old record went. Reached only
 * through a company handle (ports/company-data.ts): no method takes a company. Written only by the migration writer
 * (services/record-engine/migration-writer.ts), inside its transactions; the old records themselves are never here.
 */

import type { TypeMigrationState } from '../../shared/core/type-retirement'

/**
 * A run's state: `switching` (切替中: the old type is read-only, writing in progress), `done` (済み), `rolled_back`
 * (戻した). Nothing else. The same states the retirement rule reads (`shared/core/type-retirement.ts`): a run row is
 * what decides which types are 「見るだけ」.
 */
export type MigrationRunState = TypeMigrationState

/** What became of one old record for one role: moved, left for a person to look at, or out of the move. */
export const MIGRATION_RESULTS = ['migrated', 'needs_review', 'excluded'] as const
export type MigrationResult = typeof MIGRATION_RESULTS[number]

export interface MigrationRunRow {
  id: string
  oldType: string
  newTypes: string[]
  state: MigrationRunState
  /**
   * The fingerprint of what the owner approved (the old ids, their values, titles, links and places, the type
   * versions, the answers, the result of the conversion). Only the fingerprint is kept: the contents would copy
   * record texts outside the content store, where erasing a record could not reach them.
   */
  packageFingerprint: string
  /** The old record ids the approval covers: nothing else of the old type is written for. */
  oldIds: string[]
  approvedBy: string
  approvedAt: string
  startedAt: string
  updatedAt: string
}

/** A new record made by a migration, by the group the people approved (「田中さん」「法人Bの講座X」). */
export interface MigrationMadeRow {
  oldType: string
  role: string
  groupKey: string
  recordId: string
  runId: string
  createdAt: string
}

/** Where one old record went for one role. */
export interface MigrationDestinationRow {
  oldType: string
  oldId: string
  role: string
  /** The group key of the new record (`migrated` only; null otherwise). */
  groupKey: string | null
  result: MigrationResult
  reason: string
  runId: string
  createdAt: string
}

export interface RecordMigrationRepository {
  /** Insert a run in `switching`; false when another run of the same old type is switching (one at a time). */
  startRun(row: MigrationRunRow): boolean
  run(id: string): MigrationRunRow | null
  /** The run of this old type now switching, if any. */
  switchingRun(oldType: string): MigrationRunRow | null
  /** Every run of the company, oldest first (what the retirement judgement reads: services/type-retirement.ts). */
  runs(): MigrationRunRow[]
  /** Compare-and-set of a run's state; false when it was not `from`. */
  setRunState(id: string, from: MigrationRunState, to: MigrationRunState, at: string): boolean
  /** The new record made for this group, in any run (a group is made once per company). */
  made(oldType: string, role: string, groupKey: string): MigrationMadeRow | null
  /** Every new record made for an old type, in any run (a later run must reuse each one: services/type-migration.ts). */
  madeFor(oldType: string): MigrationMadeRow[]
  /** Record a new record of a group; throws when the group already has one (the caller looked first, in its transaction). */
  insertMade(row: MigrationMadeRow): void
  destination(oldType: string, oldId: string, role: string): MigrationDestinationRow | null
  /** Record where an old record went for a role; throws when there already is a row (the caller looked first). */
  insertDestination(row: MigrationDestinationRow): void
  /** Every destination of an old type (the check that no old id was left out reads it). */
  destinations(oldType: string): MigrationDestinationRow[]
}
