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
import { inRange, rangeWithin, waiverRuleSource, type OkRange } from '../../../shared/core/ok-waivers'
import { companyDayOf } from '../../../shared/core/company-day'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import { hashCanonical } from '../../lib/content-hash'
import type { TypeDefinition } from '../../../shared/core/record-types'
import type { OkWaiverRepository, OkWaiverRow } from '../../ports/ok-waivers'
import type { RecordAccessRow } from '../../ports/records'
import { memberNow, type Member } from '../access'

/** A waiver a write goes through, with the company day it counts against (read once, in the write's transaction). */
export interface WaiverUse { waiver: OkWaiverRow; day: string }
import type { EngineContext } from './context'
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
  /** The waiver that lets this write skip the rule's OK (`okWaiverFor`) and the company day it counts on, or null; absent: none ever does. */
  waiverFor?: (rule: string, by: string, after: Readonly<Record<string, LedgerValue>>) => WaiverUse | null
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
export function writerOk(ctx: Pick<EngineContext, 'deps' | 'roles'>, member: { companyId: string; userId: string; role: string }, actor: { kind: string; via?: unknown }, onBehalfOf: string | null,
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
  return rulesJudged(records, w).refusal
}

/**
 * `rulesRefusal`, with the OKs a waiver let the write skip (「OK を省く」): those the write's own OK, an approved request or
 * its writer's own press did not already give. The caller records each with the write (`recordWaiverUses`), in its
 * transaction.
 */
export function rulesJudged(records: RecordRepository, w: RuledWrite): { refusal: ReturnType<typeof conflict> | null; skipped: Array<{ rule: string } & WaiverUse> } {
  const def = currentTypes(records).get(w.type)?.definition
  if (def?.unique) { const dup = uniqueRefusal(records, w); if (dup) return { refusal: dup, skipped: [] } }
  if (!def?.rules) return { refusal: null, skipped: [] }
  const needed = okNeededBy(def, w.before, w.after)
  const given = new Set([...(w.okGiven ?? []), ...needed.filter(o => w.writerOks?.(o.by)).map(o => o.rule)])
  const skipped: Array<{ rule: string } & WaiverUse> = []
  for (const o of needed) {
    if (given.has(o.rule)) continue
    const use = w.waiverFor?.(o.rule, o.by, w.after) ?? null
    if (use) { given.add(o.rule); skipped.push({ rule: o.rule, ...use }) }
  }
  const broken = rulesUnmetBy(def, w.before, w.after, given)
  if (broken.length === 0) return { refusal: null, skipped }
  const { error, code, unmet } = ruleRefusal(def, broken, { gives: w.gives, ai: w.by.kind === 'ai', okLabel: by => okByLabel(by, w.roleLabel ?? (() => null)) })
  return { refusal: conflict(error, code, { unmet }), skipped: [] }
}

/** The hash a waiver is bound to: the rule and its fields as they are now (`waiverRuleSource`); null when the rule is gone. */
export function waiverRuleHash(def: Pick<TypeDefinition, 'rules' | 'fields'> | undefined, rule: string): string | null {
  const r = def?.rules && Object.prototype.hasOwnProperty.call(def.rules, rule) ? def.rules[rule] : undefined
  return r ? hashCanonical(waiverRuleSource(r, def?.fields ?? {})) : null
}

/** A waiver's range as stored, or null when it cannot be read (then it lets nothing through). */
export function waiverRange(w: Pick<OkWaiverRow, 'bounds'>): OkRange | null {
  try {
    const v: unknown = JSON.parse(w.bounds)
    return Array.isArray(v) && v.every(c => typeof c === 'object' && c !== null && typeof (c as { field?: unknown }).field === 'string') ? v as OkRange : null
  } catch { return null }
}

/**
 * `waiverFor` of a write on an existing record (「OK を省く」, design 12/23 §5): a waiver in force for the rule lets the
 * write through when — all judged now, in the write's transaction —
 * - the record is neither owner-only nor members-only (no OK can be asked there either);
 * - the waiver is bound to the rule and its fields as they are now, and its range is inside the rule's `skippable` now;
 * - the values written are inside its range;
 * - its giver still reads the record and gives this OK on it (`writerOk` for them as a person on ACB's own screen: their
 *   role and read access now — an approver must read what they approve);
 * - fewer than its `per_day` writes went through the giver's waivers of the rule on this company day.
 * Several givers: the first that fits.
 */
export function okWaiverFor(ctx: Pick<EngineContext, 'deps' | 'roles' | 'clock' | 'canRead'>, records: RecordRepository, waivers: OkWaiverRepository, companyId: string,
  row: RecordAccessRow & { type: string; id: string }): RuledWrite['waiverFor'] {
  if (row.personalOwner !== null || (row.members ?? null) !== null) return undefined
  const place = row.path ?? row.folder ?? ''
  return (rule, by, after) => {
    const live = waivers.live(row.type, rule)
    if (live.length === 0) return null
    // The type as in force now (the same read as `rulesJudged`'s).
    const def = currentTypes(records).get(row.type)?.definition
    const ruleDef = def?.rules?.[rule]
    const hash = waiverRuleHash(def, rule)
    if (!ruleDef || ruleDef.okBy !== by || !hash) return null
    const day = companyDayOf(ctx.clock.now(), ctx.deps.timeZoneOf?.(companyId) ?? DEFAULT_COMPANY_TIME_ZONE) ?? ''
    for (const w of live) {
      const range = waiverRange(w)
      if (w.ruleHash !== hash || !range || !rangeWithin(range, ruleDef) || !inRange(range, after)) continue
      // The giver as their membership is now (none: no longer a member).
      const giver = memberNow(ctx.deps.roleOf, companyId, w.grantedBy)
      if (giver === null) continue
      if (!ctx.canRead(companyId, giver.userId, row)) continue
      const gives = writerOk(ctx, giver, { kind: 'human' }, null, { type: row.type, id: row.id, place })
      if (!gives(by)) continue
      if (waivers.usedOn(row.type, rule, w.grantedBy, day) >= Math.min(w.perDay, ruleDef.skippable?.perDay ?? 0)) continue
      return { waiver: w, day }
    }
    return null
  }
}

/** Record the writes that went through a waiver, in the write's transaction (after its ledger entry). */
export function recordWaiverUses(waivers: OkWaiverRepository, w: { type: string; recordId: string; version: number; at: string }, skipped: Array<{ rule: string } & WaiverUse>): void {
  // Counted on the day the waiver was judged on (the same transaction), never on the write's earlier `at`.
  for (const s of skipped) {
    waivers.recordUse({ waiverId: s.waiver.id, type: w.type, rule: s.rule, grantedBy: s.waiver.grantedBy, recordId: w.recordId, recordVersion: w.version, day: s.day, at: w.at })
  }
}

/**
 * For 「OK を省く」 (services/ok-waivers.ts): whether `member` reads this record and gives a rule's OK on it (`by`) as a
 * person on ACB's own screen, with their role now. Records gone, owner-only or members-only: no.
 */
export function okGiving(ctx: Pick<EngineContext, 'deps' | 'roles' | 'open'>) {
  return {
    givesOkOn(member: Member, recordId: string, by: string): boolean {
      // Their membership as it is now (none: no longer a member), then the engine's one read (records switched off: null).
      const now = memberNow(ctx.deps.roleOf, member.companyId, member.userId)
      const opened = now ? ctx.open(now) : null
      if (!now || !opened) return false
      // The record gone or not read by them now: no.
      const row = opened.records.byIds([recordId])[0]
      if (!row || row.removedAt !== null || !opened.reader.record(row)) return false
      if (row.personalOwner !== null || row.members !== null) return false
      return writerOk(ctx, now, { kind: 'human' }, null, { type: row.type, id: row.id, place: row.path ?? row.folder ?? '' })(by)
    },
  }
}
