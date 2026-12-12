/**
 * Retired record types (stage C of the type migration; `.claude/rules/records.md` "Retired types").
 * The server's one answer to "has a migration retired this type in this company now?": every writer
 * (the engine, the service writer, the import writer, sharing), the record lists, the notices and the
 * types' answer ask it through composition.ts — nothing else decides it. The rule itself (which run
 * states retire which types) is `shared/core/type-retirement.ts` `retiredTypesOf`.
 *
 * Read on every ask (no cache): a run that enters 切替中 retires the old type at once, for writes
 * already on their way too.
 */
import { retiredTypesOf, type TypeMigrationRunShape } from '../../shared/core/type-retirement'

export interface TypeRetirementDeps {
  /**
   * The company's migration runs (the run table of stage C ④, `migration` writer). Until that table
   * exists composition.ts gives none: nothing is retired.
   */
  runsOf(companyId: string): readonly TypeMigrationRunShape[]
}

export function createTypeRetirement(deps: TypeRetirementDeps) {
  /** The types retired in the company now, sorted (what `GET /records/types` tells the app). */
  function retiredTypes(companyId: string): string[] {
    return retiredTypesOf(deps.runsOf(companyId))
  }
  return {
    retiredTypes,
    /** True when records of `type` are 「見るだけ」 because a migration retired the type. */
    isRetired(companyId: string, type: string): boolean {
      return retiredTypes(companyId).includes(type)
    },
  }
}

export type TypeRetirement = ReturnType<typeof createTypeRetirement>
