/**
 * Record types a type migration keeps 「見るだけ」 (stage C of the type migration, design memo
 * 「ACB 最初の型の移行」 §2-2, §4; `.claude/rules/records.md` "Retired types"): their records stay
 * readable and nothing writes to them — no person, AI, import, plugin or tool; only the migration's
 * own writer, which never goes through these checks.
 *
 * Kept apart from 「使う機能」 (`features.ts` `typeIsViewOnly`): the reason and the words differ (a
 * feature an owner turns off and on again, against a type the company is moving to a new shape), and
 * a migration never touches a feature switch. The two are combined only where a caller asks "may
 * anything change records of this type now?" (`recordTypeViewOnly`).
 *
 * Which types, and why, is decided here from the company's migration runs (owner direction: fully
 * reversible until the new records are changed):
 * - 切替中 (`switching`): the old type is `retired`, the new types are `moving` (closed until the run is
 *   done, so a rollback never loses a person's edit);
 * - 済み (`done`): the old type is `retired`, the new types open;
 * - 戻した (`rolled_back`): the old type opens again, the new types are `withdrawn`.
 * A later run (by `startedAt`) decides over an earlier one (rolled back, then the same move run again).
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
 * Why a type is 「見るだけ」 now: `retired` — moved to a new shape (切替中 or 済み); `moving` — a new type while
 * its run is still switching; `withdrawn` — a new type of a run rolled back.
 */
export type TypeRetirementReason = 'retired' | 'moving' | 'withdrawn'

/** Type name → why it is 「見るだけ」, for every type a migration keeps so now (others are absent). */
export type TypeRetirements = Readonly<Record<string, TypeRetirementReason>>

const REASONS: readonly TypeRetirementReason[] = ['retired', 'moving', 'withdrawn']

/**
 * The types a company's migration runs keep 「見るだけ」 now, and why. The one rule: the server asks it
 * through `services/type-retirement.ts`, nothing else decides it.
 */
export function typeRetirementsOf(runs: readonly TypeMigrationRunShape[]): TypeRetirements {
  const ordered = [...runs].sort((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0))
  const now = new Map<string, TypeRetirementReason | null>()
  for (const run of ordered) {
    const forNew: TypeRetirementReason | null = run.state === 'switching' ? 'moving' : run.state === 'rolled_back' ? 'withdrawn' : null
    for (const t of run.newTypes) if (t !== run.oldType) now.set(t, forNew)
    now.set(run.oldType, run.state === 'rolled_back' ? null : 'retired')
  }
  const out: Record<string, TypeRetirementReason> = {}
  for (const [t, r] of [...now].sort(([a], [b]) => (a < b ? -1 : 1))) if (r !== null) out[t] = r
  return out
}

/** Why `type` is 「見るだけ」 by a migration, or null. */
export function retirementOf(type: string, retirements: TypeRetirements): TypeRetirementReason | null {
  return Object.prototype.hasOwnProperty.call(retirements, type) ? retirements[type] : null
}

/**
 * Records of `type` are 「見るだけ」 now, for either reason: its feature is off, or a migration keeps the
 * type so. What every writer and every screen asks before offering or making a change.
 */
export function recordTypeViewOnly(type: string, features: CompanyFeatures, retirements: TypeRetirements): boolean {
  return retirementOf(type, retirements) !== null || typeIsViewOnly(type, features)
}

/**
 * The retirements from a server's answer (`GET /records/types` `retiredTypes`). Lenient: an older server
 * sends none (nothing retired); an entry that is not a known reason is dropped.
 */
export function typeRetirementsFrom(input: unknown): TypeRetirements {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return {}
  const out: Record<string, TypeRetirementReason> = {}
  for (const [t, r] of Object.entries(input as Record<string, unknown>)) {
    if (t.length > 0 && (REASONS as readonly unknown[]).includes(r)) out[t] = r as TypeRetirementReason
  }
  return out
}

/** The words of each reason: the card's line and what it means, the refusal of a change, the refusal of a nudge. */
export const TYPE_RETIREMENT_WORDS: Readonly<Record<TypeRetirementReason, {
  note: string; detail: string; refusal: { code: string; error: string }; nudge: string
}>> = Object.freeze({
  retired: Object.freeze({
    note: '新しい形に移しました',
    detail: 'これまでの記録として見られます。ここからは何も変えられません。',
    refusal: Object.freeze({ code: 'TYPE_RETIRED', error: 'この種類の記録は新しい形に移しました。これまでの記録として見られますが、ここからは変えられません。' }),
    nudge: '新しい形に移したので、この記録は見るだけです',
  }),
  moving: Object.freeze({
    note: 'いま新しい形に移している途中です',
    detail: '移し終わるまで、見ることはできますが変えられません。',
    refusal: Object.freeze({ code: 'TYPE_MIGRATING', error: 'いま新しい形に移している途中です。移し終わってから、もう一度お試しください。' }),
    nudge: 'いま新しい形に移している途中なので、この記録は見るだけです',
  }),
  withdrawn: Object.freeze({
    note: '移すのを取りやめました',
    detail: 'もとの形に戻しました。この記録は見るだけで、ここからは変えられません。',
    refusal: Object.freeze({ code: 'TYPE_MIGRATION_WITHDRAWN', error: '新しい形に移すのを取りやめたため、この種類の記録は変えられません。もとの形の記録を使ってください。' }),
    nudge: '移すのを取りやめたので、この記録は見るだけです',
  }),
})
