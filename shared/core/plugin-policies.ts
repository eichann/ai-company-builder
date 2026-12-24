/**
 * Field and operation policies at run time (0.21; milestone 4 for approvers):
 * who approves a `prior` request (`approverFor`), the policy that applies to
 * a written field (`effectiveFieldPolicy`) and to a create
 * (`effectiveOperationPolicy`) — never `auto` where the declaration's rules
 * forbid it, whatever is stored — and the one rule that depends on the value
 * written: a move to or from a closing stage asks first (`closingMoveFields`,
 * `closingFieldsOf`); which fields of a write are not `auto` now (`notAuto`).
 */
import { stricterApprover, type ApproverSpec } from './approvals'
import { CLOSING_FIELDS, asksFirst, moneyField, writeAsksFirst, type FieldPolicy, type PluginManifest } from './plugin-declaration'
import type { TypeDefinition } from './record-types'
import { DEFAULT_APPROVERS, type PluginMapping } from './plugin-mapping'
import { acbToExternal, type AcbValue } from './plugin-values'

/**
 * Who approves a request to run `operationName` with these ACB values
 * (update: the fields asked; create: none) — the strictest of the fields'
 * approvers; a move to or from a closing stage (`closing`: the fields
 * `closingMoveFields` names, or `stage` asked to a closing value) needs at
 * least a department manager (design §9 q2/q3). Only asked for `prior`
 * fields / operations.
 */
export function approverFor(
  manifest: PluginManifest, mapping: PluginMapping, operationName: string, fields: Record<string, AcbValue>, closing: readonly string[] = [],
  prepared: readonly string[] = [],
): ApproverSpec {
  // `prepared`: the fields (or, for a create, the operation) that ask only because of who writes (`WriteWhen`): the
  // person themself checks them unless the company named someone. What asked before keeps its approver.
  const op = manifest.operations[operationName]
  if (op?.kind === 'create') return mapping.approvalBy[operationName] ?? (op.createsRecord || prepared.includes(operationName) ? 'self' : 'dept_manager')
  let rule: ApproverSpec | null = null
  for (const [field, value] of Object.entries(fields)) {
    let r: ApproverSpec = mapping.approvalBy[field] ?? (prepared.includes(field) ? 'self' : DEFAULT_APPROVERS[field] ?? 'dept_manager')
    const closes = closing.includes(field) || (CLOSING_FIELDS.includes(field) && typeof value === 'string' && mapping.closingStages.includes(value))
    if (closes) r = stricterApprover(r, 'dept_manager')
    rule = rule === null ? r : stricterApprover(rule, r)
  }
  return rule ?? 'dept_manager'
}

/**
 * The policy that applies when operation `operationName` writes `field`:
 * `off` unless the mapping writes it, else the company's choice, else the
 * declaration's default, else `prior` — and at least as strict as any other
 * field read from the same outside property; never `auto` for a closing
 * field (`CLOSING_FIELDS`) while the mapping names no `closing_stages`, for a write that asks first (`writeAsksFirst`: an
 * operation that reaches people outside the company or moves money, or a
 * money field — `money: true` on the type), whatever the settings say (0.21).
 */
export function effectiveFieldPolicy(
  pkg: { manifest: PluginManifest; types: Record<string, Pick<TypeDefinition, 'fields'>> }, mapping: PluginMapping, operationName: string, field: string,
  when: WriteWhen = {},
): FieldPolicy {
  return asUnattended(fieldPolicyNow(pkg, mapping, operationName, field, when), mapping, when, () => writtenUnattended(pkg.manifest, mapping, operationName, field))
}

/**
 * An unattended run only prepares unless the company chose otherwise (`unattended`): all the automatic fields, or the
 * listed ones (`listed`; a create is no field, so a list never holds one). Never wider than the policy.
 */
function asUnattended(p: FieldPolicy, mapping: Pick<PluginMapping, 'unattended'> | null | undefined, when: WriteWhen, listed: () => boolean = () => false): FieldPolicy {
  return when.unattended && p === 'auto' && mapping?.unattended !== 'auto-fields' && !listed() ? 'prior' : p
}

/** Listed, with every field read from the same outside property: the write changes that property for all of them (review §5.3). */
function writtenUnattended(manifest: PluginManifest, mapping: PluginMapping, operationName: string, field: string): boolean {
  const list = mapping.unattended
  if (!Array.isArray(list)) return false
  const fields = mapping.objects[manifest.operations[operationName]?.object ?? '']?.fields ?? {}
  return list.includes(field) && Object.entries(fields).every(([other, r]) => r.from !== fields[field]?.from || list.includes(other))
}

/**
 * Who writes (design 「確かめて1回押す」 §6): `unattended` — an AI run with nobody there (the AI's `runId`), which only
 * prepares unless the company's mapping says otherwise (`unattended`). A person's turn and a consultation are not.
 * `ai` — an AI writes, a person there or not: a field declared `ai_prior` asks first. Absent: a person writes.
 */
export interface WriteWhen { unattended?: boolean; ai?: boolean }

/**
 * A field's policy before the rules on what may never be automatic: the company's choice, else the declaration's. A field
 * declared `ai_prior` is automatic for a person, and at least `prior` for an AI whatever the company chose.
 */
function chosenPolicy(manifest: PluginManifest, mapping: PluginMapping, field: string, when: WriteWhen): FieldPolicy {
  const declared = manifest.fieldPolicyDefaults[field] ?? 'prior'
  const chosen = mapping.policy[field] ?? (declared === 'ai_prior' ? 'auto' : declared)
  return declared === 'ai_prior' && when.ai && chosen === 'auto' ? 'prior' : chosen
}

function fieldPolicyNow(
  pkg: { manifest: PluginManifest; types: Record<string, Pick<TypeDefinition, 'fields'>> }, mapping: PluginMapping, operationName: string, field: string, when: WriteWhen,
): FieldPolicy {
  const { manifest } = pkg
  const op = manifest.operations[operationName]
  if (!op || op.kind !== 'update') return 'off'
  const rule = mapping.objects[op.object]?.fields[field]
  if (!rule?.write) return 'off'
  // Judged on the outside property written, not only the ACB field (review §5.3): every field read
  // from the same property brings its own policy, and the strictest wins (a field another field
  // reads as `prior` cannot be reached through an `auto` one).
  let chosen = chosenPolicy(manifest, mapping, field, when)
  for (const [other, r] of Object.entries(mapping.objects[op.object]?.fields ?? {})) {
    if (other === field || r.from !== rule.from) continue
    let theirs = chosenPolicy(manifest, mapping, other, when)
    if ((closingUnknown(mapping, other) || moneyField(pkg, op.object, other)) && theirs === 'auto') theirs = 'prior'
    if (POLICY_STRICTNESS[theirs] > POLICY_STRICTNESS[chosen]) chosen = theirs
  }
  return (writeAsksFirst(pkg, operationName, field) || closingUnknown(mapping, field)) && chosen === 'auto' ? 'prior' : chosen
}

/** A closing field whose closing values the mapping does not name: it cannot be told apart, so it asks first. */
const closingUnknown = (mapping: Pick<PluginMapping, 'closingStages'>, field: string) => CLOSING_FIELDS.includes(field) && mapping.closingStages.length === 0

/**
 * The outside properties a write moves to or from a closing stage (owner decision 2026-11-06):
 * for every closing field (`CLOSING_FIELDS`, i.e. `stage`) the mapping reads on `objectName`, a
 * written property that is its outside property, when the value written stands for one of
 * `closing_stages` (through that field's `values`) or the record's current value of the field is
 * one. Judged on the outside property, so another field mapped to the same property (div's 確度 on
 * HubSpot's `dealstage`) cannot move a deal to won without asking. `outside`: the raw values to
 * write (property → value); `current`: the record's ACB values now.
 */
export function closingMoveProperties(
  mapping: PluginMapping, objectName: string, outside: Record<string, unknown>, current: Record<string, unknown>,
): string[] {
  if (mapping.closingStages.length === 0) return []
  const fields = mapping.objects[objectName]?.fields ?? {}
  const out = new Set<string>()
  for (const [name, rule] of Object.entries(fields)) {
    if (!CLOSING_FIELDS.includes(name) || !Object.prototype.hasOwnProperty.call(outside, rule.from)) continue
    const raw = outside[rule.from]
    const to = rule.values ? (typeof raw === 'string' || typeof raw === 'number' ? rule.values[String(raw)] : undefined) : raw
    const from = current[name]
    if ((typeof to === 'string' && mapping.closingStages.includes(to)) || (typeof from === 'string' && mapping.closingStages.includes(from))) out.add(rule.from)
  }
  return [...out]
}

/**
 * The asked fields of an update whose write moves to or from a closing stage
 * (`closingMoveProperties` over what each would write). A value with no
 * translation is left to the translation's own refusal.
 */
export function closingMoveFields(
  pkg: { manifest: PluginManifest; types: Record<string, TypeDefinition> }, mapping: PluginMapping, operationName: string,
  asked: Record<string, AcbValue>, current: Record<string, unknown>,
): string[] {
  const op = pkg.manifest.operations[operationName]
  if (!op || op.kind !== 'update' || mapping.closingStages.length === 0) return []
  const rules = mapping.objects[op.object]?.fields ?? {}
  const outside: Record<string, string> = {}
  for (const [field, value] of Object.entries(asked)) {
    const t = acbToExternal(pkg, mapping, op.object, { [field]: value })
    if (t.ok) Object.assign(outside, t.properties)
  }
  const props = closingMoveProperties(mapping, op.object, outside, current)
  return Object.keys(asked).filter(f => rules[f] && props.includes(rules[f].from))
}

/** A plugin as the policies read it: its declaration, its types and the company's mapping now. */
export interface PolicyPlugin { manifest: PluginManifest; types: Record<string, TypeDefinition>; mapping: PluginMapping }

/**
 * What a write would move, for the one value-dependent rule (a move to or from a closing stage asks
 * first, owner decision 2026-11-06): the ACB values asked (`asked`) or the raw outside values to
 * write (`raw`, an undo's stored previous values), and the record's values now.
 */
export type WriteValues = { asked: Record<string, AcbValue>; current: Record<string, unknown> } | { raw: Record<string, unknown>; current: Record<string, unknown> }

/** The fields of this write that move to or from a closing stage, under the plugin's mapping now. */
export function closingFieldsOf(plugin: PolicyPlugin, operation: string, fields: string[], values: WriteValues): string[] {
  if ('asked' in values) return closingMoveFields(plugin, plugin.mapping, operation, values.asked, values.current)
  const op = plugin.manifest.operations[operation]
  if (!op || op.kind !== 'update') return []
  const rules = plugin.mapping.objects[op.object]?.fields ?? {}
  const props = closingMoveProperties(plugin.mapping, op.object, values.raw, values.current)
  return fields.filter(f => rules[f] && props.includes(rules[f].from))
}

/**
 * Fields that are not `auto` now (prior / off), for this operation and mapping. With the write's
 * values, an `auto` field whose write moves to or from a closing stage is `prior` (at least a
 * department manager approves: `approverFor`).
 */
export function notAuto(plugin: PolicyPlugin, operation: string, fields: string[], values?: WriteValues, when: WriteWhen = {}): { prior: string[]; off: string[] } {
  const prior: string[] = []
  const off: string[] = []
  const closing = values ? closingFieldsOf(plugin, operation, fields, values) : []
  for (const f of fields) {
    const p = effectiveFieldPolicy(plugin, plugin.mapping, operation, f, when)
    if (p === 'prior' || (p === 'auto' && closing.includes(f))) prior.push(f)
    else if (p !== 'auto') off.push(f)
  }
  return { prior, off }
}

const POLICY_STRICTNESS: Record<FieldPolicy, number> = { auto: 0, prior: 1, off: 2 }

/**
 * An operation's own policy (create): the company's choice in the mapping,
 * else the declaration's; never `auto` when it reaches outside people, moves money or
 * creates a record (create_deal), whatever is stored.
 */
export function effectiveOperationPolicy(
  manifest: PluginManifest, operationName: string, mapping?: Pick<PluginMapping, 'policy' | 'unattended'> | null, when: WriteWhen = {},
): FieldPolicy {
  const op = manifest.operations[operationName]
  if (!op) return 'off'
  const chosen = (op.kind === 'create' ? mapping?.policy[operationName] : undefined) ?? op.policy
  return asUnattended(asksFirst(op) && chosen === 'auto' ? 'prior' : chosen, mapping, when)
}
