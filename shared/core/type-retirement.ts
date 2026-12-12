/**
 * A record type retired by a type migration (stage C of the type migration, design memo
 * 「ACB 最初の型の移行」 §2-2, §4; `.claude/rules/records.md` "Retired types"): its records stay
 * readable, 「見るだけ」, and nothing writes to them — no person, AI, import, plugin or tool —
 * from the moment the migration starts switching (切替中), not only once it is done.
 *
 * Kept apart from 「使う機能」 (`features.ts` `typeIsViewOnly`): the reason and the words differ (a
 * feature an owner turns off and on again, against a type the company moved to a new shape), and
 * a migration never touches a feature switch. The two are combined only where a caller asks
 * "may anything change records of this type now?" (`recordTypeViewOnly`).
 *
 * Which types a migration keeps 「見るだけ」 is decided here, from the company's migration runs:
 * - 切替中 (`switching`) and 済み (`done`): the old type;
 * - 戻した (`rolled_back`): the new types (the old type is writable again).
 * A later run decides over an earlier one (a run rolled back, then the same move run again).
 *
 * Pure: imports only `features.ts` (server/tests/unit/core-purity.test.ts).
 */
import { typeIsViewOnly, type CompanyFeatures } from './features'

/** A migration run's state (the run table's, stage C ④): only these three. */
export type TypeMigrationState = 'switching' | 'done' | 'rolled_back'

/** What the retirement rule reads of one migration run of a company. */
export interface TypeMigrationRunShape {
  /** The type the run moves records out of (受講生（旧）). */
  oldType: string
  /** The types it moves them into (人物・受講契約・在籍). */
  newTypes: readonly string[]
  state: TypeMigrationState
  /** When the run started (ISO time): orders the runs; a later run decides. */
  startedAt: string
}

/**
 * The type names a company's migration runs keep 「見るだけ」 now, sorted. The one rule of which
 * types are retired: the server asks it through `services/type-retirement.ts`, nothing else
 * decides it.
 */
export function retiredTypesOf(runs: readonly TypeMigrationRunShape[]): string[] {
  const ordered = [...runs].sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0))
  const retired = new Map<string, boolean>()
  for (const run of ordered) {
    const rolledBack = run.state === 'rolled_back'
    retired.set(run.oldType, !rolledBack)
    for (const t of run.newTypes) if (t !== run.oldType) retired.set(t, rolledBack)
  }
  return [...retired].filter(([, r]) => r).map(([t]) => t).sort()
}

/** True when `type` is among `retired` (a list from `retiredTypesOf` or the server's answer). */
export function typeIsRetired(type: string, retired: readonly string[]): boolean {
  return retired.includes(type)
}

/**
 * Records of `type` are 「見るだけ」 now, for either reason: its feature is off, or a migration
 * retired the type. What every writer and every screen asks before offering or making a change.
 */
export function recordTypeViewOnly(type: string, features: CompanyFeatures, retired: readonly string[]): boolean {
  return typeIsRetired(type, retired) || typeIsViewOnly(type, features)
}

/**
 * The retired types from a server's answer (`GET /records/types` `retiredTypes`). Lenient: an
 * older server sends none (nothing retired); anything not a list of names is dropped.
 */
export function retiredTypesFrom(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  return input.filter((t): t is string => typeof t === 'string' && t.length > 0)
}

/** The card's line on a record of a retired type (design memo §2-2). */
export const TYPE_RETIRED_NOTE = '新しい形に移しました'
/** Under it: what that means for the member. */
export const TYPE_RETIRED_DETAIL = 'これまでの記録として見られます。ここからは何も変えられません。'

/** The refusal of any change to a record of a retired type (`code`, API error body). */
export const TYPE_RETIRED = Object.freeze({
  code: 'TYPE_RETIRED',
  error: 'この種類の記録は新しい形に移しました。これまでの記録として見られますが、ここからは変えられません。',
})
