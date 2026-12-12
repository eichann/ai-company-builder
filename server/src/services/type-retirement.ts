/**
 * Types a migration keeps 「見るだけ」 (stage C of the type migration; `.claude/rules/records.md` "Retired types").
 * The server's one answer to "does a migration keep this type 「見るだけ」 in this company now, and why?": every
 * writer (the engine, the service writer, the import writer, sharing), the record lists, the notices and the types'
 * answer ask it through composition.ts — nothing else decides it. The rule itself (which run states close which
 * types) is `shared/core/type-retirement.ts` `typeRetirementsOf`. The migration's own writer (stage C ④) writes the
 * new types while they are `moving` and never an old record: it asks `reasonOf` too.
 *
 * Read on every ask (no cache): a run that enters 切替中 closes the types at once, for writes already on their way too.
 */
import { retirementOf, typeRetirementsOf, type TypeMigrationRunShape, type TypeRetirementReason, type TypeRetirements } from '../../shared/core/type-retirement'

export interface TypeRetirementDeps {
  /**
   * The company's migration runs (the run table of stage C ④). Until that table exists composition.ts gives none:
   * nothing is closed.
   */
  runsOf(companyId: string): readonly TypeMigrationRunShape[]
}

export function createTypeRetirement(deps: TypeRetirementDeps) {
  /** Every type a migration keeps 「見るだけ」 in the company now, and why (what `GET /records/types` tells the app). */
  function retirements(companyId: string): TypeRetirements {
    return typeRetirementsOf(deps.runsOf(companyId))
  }
  return {
    retirements,
    /** Why records of `type` are 「見るだけ」 because of a migration now, or null. */
    reasonOf(companyId: string, type: string): TypeRetirementReason | null {
      return retirementOf(type, retirements(companyId))
    },
  }
}

export type TypeRetirement = ReturnType<typeof createTypeRetirement>
