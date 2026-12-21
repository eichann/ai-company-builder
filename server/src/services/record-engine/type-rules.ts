// これを外すと起きる事故：プラグインの型に書いた決まり（この値にするには、この欄が要る）を通らずに値が変わり、会社が止めたはずの記録が残る（#1440）
/**
 * A type's `rules` (shared/core/type-rules.ts) held where a record's values are written. The one place the server asks
 * them: every way a value is written asks here, or is listed with its reason in tests/unit/record-write-doors.test.ts
 * (what came from outside is a copy of what already happened there; moving, sharing and linking change no value).
 */
import type { LedgerValue } from '../../../shared/core/record-ledger'
import { ruleRefusal, rulesBrokenBy } from '../../../shared/core/type-rules'
import type { RecordRepository } from '../../ports/records'
import { currentTypes } from '../record-index'
import { conflict } from './refusals'

export interface RuledWrite {
  type: string
  /** The values now; null for a record being made. */
  before: Readonly<Record<string, LedgerValue>> | null
  after: Readonly<Record<string, LedgerValue>>
  by: { kind: string }
  /** Whether the call being judged may carry this field too (what its refusal offers to fill in right there). */
  gives: (field: string) => boolean
}

/** The refusal of a write that breaks a rule of its type, as the type is in force now; null when it breaks none. */
export function rulesRefusal(records: RecordRepository, w: RuledWrite): ReturnType<typeof conflict> | null {
  const def = currentTypes(records).get(w.type)?.definition
  if (!def?.rules) return null
  const broken = rulesBrokenBy(def, w.before, w.after)
  if (broken.length === 0) return null
  const { error, code, unmet } = ruleRefusal(def, broken, { gives: w.gives, ai: w.by.kind === 'ai' })
  return conflict(error, code, { unmet })
}
