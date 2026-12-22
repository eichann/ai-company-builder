// これを外すと起きる事故：プラグインの型に書いた決まり（この値にするには、この欄が要る）を通らずに値が変わり、会社が止めたはずの記録が残る（#1440）
/**
 * A type's `rules` (shared/core/type-rules.ts) held where a record's values are written. The one place the server asks
 * them: every way a value is written asks here, or is listed with its reason in tests/unit/record-write-doors.test.ts
 * (what came from outside is a copy of what already happened there; moving, sharing and linking change no value).
 */
import type { LedgerValue } from '../../../shared/core/record-ledger'
import { FULL_ACCESS_ROLES } from '../../../shared/core/permissions'
import { isSameOrAncestorPath } from '../../../shared/core/paths'
import { okByLabel, okNeededBy, ruleRefusal, rulesUnmetBy } from '../../../shared/core/type-rules'
import { DUPLICATE_RECORD } from '../../../shared/core/type-create'
import type { EngineContext } from './context'
import type { RoleHolders } from './types'
import type { RecordRepository, RecordRow } from '../../ports/records'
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
  /** A role's label as the type's plugin declares it (who must say OK); absent: 「担当の役割」. */
  roleLabel?: (role: string) => string | null
  /** The rules whose OK this write carries (an approved request's); none otherwise. */
  okGiven?: ReadonlySet<string>
  /** Whether the one writing is someone `ok_by` names (`writerOk`): their own write is their OK. */
  writerOks?: (by: string) => boolean
  /** The record written; null for one being made (its type's `unique` keys are asked against the others). */
  recordId: string | null
  /** Whether the one asking reads a record: only then does a duplicate's refusal name the one already there. */
  readable?: (recordId: string) => boolean
}

/** `readable` for a write's refusal: the one asking reads that record (a live one). */
export const readsRecord = (records: RecordRepository, reader: { record(r: RecordRow): boolean }) =>
  (id: string): boolean => records.byIds([id]).some(r => r.removedAt === null && reader.record(r))


function uniqueRefusal(records: RecordRepository, w: RuledWrite): ReturnType<typeof conflict> | null {
  const clash = records.uniqueClash(w.type, w.recordId, w.after)
  if (!clash) return null
  return conflict(clash.say, DUPLICATE_RECORD, { key: clash.key, fields: clash.fields, ...(w.readable?.(clash.holder) ? { existing: clash.holder } : {}) })
}

/**
 * Whether the one writing is who `ok_by` names, so that their own write is their OK (owner decision B: the person, never
 * their AI, nor a business plugin's screen): a person acting as themselves on ACB's own screen (not as an absent member's delegate), an owner / admin for any, a manager of
 * the record's department for `dept_manager`, a holder of the role on this record for `role:<name>` (a record not made
 * yet: none).
 */
export function writerOk(ctx: { deps: Pick<EngineContext['deps'], 'managedFolders'>; roles(): Pick<RoleHolders, 'holdsOnRecord'> | null }, member: { companyId: string; userId: string; role: string }, actor: { kind: string; via?: unknown }, onBehalfOf: string | null,
  row: { type: string; id: string | null; place: string }): (by: string) => boolean {
  return by => {
    // Pressed on ACB's own screen only: a business plugin's screen (`via`) may write without a press of theirs.
    if (actor.kind !== 'human' || (actor.via !== undefined && actor.via !== null) || onBehalfOf !== null) return false
    if (FULL_ACCESS_ROLES.has(member.role)) return true
    if (by === 'dept_manager') return ctx.deps.managedFolders(member.companyId, member.userId).some(f => isSameOrAncestorPath(f, row.place))
    if (!by.startsWith('role:') || row.id === null) return false
    return ctx.roles()?.holdsOnRecord(member.companyId, row.type, row.id, by.slice('role:'.length), member.userId) === true
  }
}

/** The refusal of a write that breaks a rule of its type or needs an OK it does not carry, as the type is in force now; null otherwise. */
export function rulesRefusal(records: RecordRepository, w: RuledWrite): ReturnType<typeof conflict> | null {
  const def = currentTypes(records).get(w.type)?.definition
  if (def?.unique) { const dup = uniqueRefusal(records, w); if (dup) return dup }
  if (!def?.rules) return null
  const given = new Set([...(w.okGiven ?? []), ...okNeededBy(def, w.before, w.after).filter(o => w.writerOks?.(o.by)).map(o => o.rule)])
  const broken = rulesUnmetBy(def, w.before, w.after, given)
  if (broken.length === 0) return null
  const { error, code, unmet } = ruleRefusal(def, broken, { gives: w.gives, ai: w.by.kind === 'ai', okLabel: by => okByLabel(by, w.roleLabel ?? (() => null)) })
  return conflict(error, code, { unmet })
}
