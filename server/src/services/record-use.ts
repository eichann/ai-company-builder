/**
 * 「使う機能」 › 画面に出す物: one kind's choice (最初から出す / 裏で読む / 最初は出さない / 使わない) as ONE operation
 * (rule: shared/core/record-use.ts). It is two stores — the kind's feature (services/features.ts) and the company's
 * 最初の値 (services/record-switches.ts) — written in one transaction, so a choice never lands half-way (the feature on
 * with the old 最初の値) and no screen has to know their order. Both stores keep their own endpoints (an older admin
 * console sends the two one after the other).
 */
import { parseRecordUseChange, recordUseWrites } from '../../shared/core/record-use'
import type { RecordUseView } from '../../shared/types/record-switches'
import type { Transactions } from '../ports/transactions'
import { requireFullAccess, type Member } from './access'
import type { FeatureService } from './features'
import { ok, refuse, type Outcome } from './outcome'
import type { RecordSwitches } from './record-switches'

export const RECORD_USE_FORBIDDEN = 'Only owners and admins can change the features'

export interface RecordUseDeps {
  transactions: Transactions
  features: Pick<FeatureService, 'of' | 'get' | 'set'>
  recordSwitches: Pick<RecordSwitches, 'defaults' | 'setDefault'>
}

export function createRecordUse(deps: RecordUseDeps) {
  const { transactions, features, recordSwitches } = deps

  /** A write checked before the transaction cannot be refused inside it; if one is, everything rolls back. */
  const must = (outcome: Outcome<unknown>): void => {
    if (!outcome.ok) throw new Error(`record use: a write was refused (${outcome.kind})`)
  }

  return {
    /** PUT …/record-use { switch, use } (owner / admin). Check order: who → body. Writes only what differs. */
    choose(member: Member, body: unknown): Outcome<RecordUseView> {
      const allowed = requireFullAccess(member, RECORD_USE_FORBIDDEN)
      if (!allowed.ok) return allowed
      const change = parseRecordUseChange(body)
      if ('error' in change) return refuse('bad-request', change.error)
      const { feature, on, value } = recordUseWrites(change.which, change.use)
      transactions.run(() => {
        if (features.of(member.companyId)[feature] !== on) must(features.set(member, { feature, on }))
        if (value !== null && recordSwitches.defaults(member).defaults[change.which] !== value) {
          must(recordSwitches.setDefault(member, { switch: change.which, value }))
        }
      })
      return ok({ features: features.get(member), defaults: recordSwitches.defaults(member) })
    },
  }
}

export type RecordUseService = ReturnType<typeof createRecordUse>
