/**
 * A type's `rules`: what must hold of a record's own values, written once for the type, whichever action or door
 * writes them.
 *
 * ```yaml
 * rules:
 *   checked_first:
 *     when: { probability: { in: [p70, p80, p90] } }
 *     need: { budget_known: true, next_step: { filled: true } }
 *     say: 70%以上にするには、予算と次の一歩を確かめてください
 *   high_needs_ok:
 *     when: { confidence: a }
 *     ok_by: role:sales_manager
 *     say: 確度を A にするには、営業の責任者の OK が要ります
 * ```
 *
 * - `when` and `need` compare the record's server fields with values written here (comparisons.ts), all of which must
 *   hold; `need` may also ask only that a field is not empty (`filled: true`).
 * - An empty field of `when` while another of its fields matches leaves the rule undecided: that counts as not met, and
 *   the empty field is what is missing. With every field of `when` empty, or one that does not match, the rule does not
 *   speak.
 * - `ok_by` (who must say OK: a role the plugin declares `role:<name>`, `dept_manager` or `admin`): a write that changes
 *   a field of `when` so that all of `when` holds needs that OK, whatever `need` says (a rule may have `ok_by` without
 *   `need`). Leaving the values as they were, or changing other fields, needs none.
 * - `skippable` (with `ok_by` only; design 「承認から自動へ」 12/23): the outermost range in which the company may let the
 *   OK be skipped (`up_to`: `lte` / `lt` on a number or date field, `in` on a choice field) and the most writes a day
 *   (`per_day`). Writing it changes nothing by itself: a person who gives this OK chooses a range inside it
 *   (server/src/services/ok-waivers.ts). With it, a write that changes a field of `up_to` while all of `when` holds
 *   after it needs the OK too — a value approved (or let through) inside the range cannot be moved out of it later.
 * - A write is refused for what it breaks, never for what was already so: a record of before the rule can still have
 *   its other fields changed, and be put right one field at a time. Choosing a value of `when` again, or filling the
 *   last one that kept the rule undecided, is judged whole.
 *
 * Pure: the caller gives the values before and after, and is where refusing happens.
 */
import { holds, isScalar, parseComparisons, type Comparison, type Scalar } from './comparisons'
import type { FieldDef } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'

export type RuleNeed = { field: string } & (Comparison | { op: 'filled'; value: true })
export interface RuleWhen extends Comparison { field: string }
export interface TypeRule {
  when: RuleWhen[]
  need: RuleNeed[]
  /** What the person reads when the rule is not met: what to do, in the company's words. */
  say: string
  /** Who must say OK to a write into `when` (`role:<name>`, `dept_manager`, `admin`, each also with `other:` before it); absent: no OK. */
  okBy?: string
  /** `skippable`: the outermost range the company may skip this OK in, and the most a day (only with `okBy`). */
  skippable?: RuleSkippable
}

/** A rule's `skippable` as written: the range's comparisons (all hold) and the most writes a day. */
export interface RuleSkippable { upTo: RuleWhen[]; perDay: number }
/** The most a `per_day` may say. */
export const SKIPPABLE_PER_DAY_MAX = 1000
/** The comparisons a range may use, by the field's kind: an upper bound on a number or a date, a list on a choice. */
const RANGE_OPS: Partial<Record<FieldDef['kind'], readonly string[]>> = { number: ['lte', 'lt'], date: ['lte', 'lt'], choice: ['in'] }

export const TYPE_RULES_MAX = 20
export const RULE_SAY_MAX = 200

/** A value a rule is not met without. */
export interface RuleGap {
  field: string
  label: string
  kind: FieldDef['kind']
  options?: string[]
  /** `undecided`: empty, and the rule cannot be judged without it. `need`: the rule asks for it. */
  why: 'undecided' | 'need'
  /** What the field must meet (for `undecided`: any value; the rule is judged again with it). */
  want: Array<Omit<RuleNeed, 'field'>>
}
export interface BrokenRule {
  rule: string
  say: string
  missing: RuleGap[]
  /** The OK this write needs (`ok_by`), not given. */
  ok?: string
}

/** What `ok_by` may name: a role the plugin declares, or one of the core's; `other:` before it: never the asker themselves. */
export const OK_BY_RE = /^(other:)?(role:[a-z][a-z0-9_]{0,39}|dept_manager|admin)$/

const OTHER = 'other:'
/** `ok_by` read: who gives the OK, and whether the asker's own does not count (`other:`, ok-askers.ts). */
export const readOkBy = (by: string): { who: string; notAsker: boolean } => (by.startsWith(OTHER) ? { who: by.slice(OTHER.length), notAsker: true } : { who: by, notAsker: false })
/** `who` as `ok_by` says it when the asker's own OK does not count. */
export const notAskers = (who: string): string => `${OTHER}${who}`

const CORE_OK_LABELS: Record<string, string> = { dept_manager: '部署の管理役', admin: '管理者' }
/** Who `ok_by` names, as the company reads it: a role by the label its plugin declares (`roleLabel`), else 「担当の役割」. */
export function okByLabel(by: string, roleLabel: (role: string) => string | null): string {
  const { who, notAsker } = readOkBy(by)
  if (notAsker) return `${okByLabel(who, roleLabel)}（頼んだ本人のほか）`
  if (own(CORE_OK_LABELS, by)) return CORE_OK_LABELS[by]
  return (by.startsWith('role:') ? roleLabel(by.slice('role:'.length)) : null) ?? '担当の役割'
}

type Values = Readonly<Record<string, unknown>>
type RuledType = { fields: Record<string, FieldDef>; rules?: Record<string, TypeRule> }

const RULE_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/
/** Kinds whose value can be written in a declaration; the others can only be asked to be filled. */
const COMPARABLE: readonly FieldDef['kind'][] = ['number', 'boolean', 'choice', 'date', 'text']
const own = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const unique = (l: string[]) => [...new Set(l)]
// eslint-disable-next-line no-control-regex
const ONE_LINE = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]+$/

/** Whether a record could hold `v` in the field at all: a value it never can would make a rule nobody can meet. */
function valueFits(f: FieldDef, v: Scalar, isDate: (v: unknown) => boolean): boolean {
  switch (f.kind) {
    case 'number': return typeof v === 'number' && (!f.money || Number.isInteger(v))
    case 'date': return isDate(v)
    case 'boolean': return typeof v === 'boolean'
    case 'choice': return typeof v === 'string' && (f.options ?? []).includes(v)
    default: return typeof v === 'string' && v.trim() !== ''
  }
}

function parseSide(where: string, side: 'when' | 'need' | 'up_to', v: YamlValue | undefined, fields: Record<string, FieldDef>, isDate: (v: unknown) => boolean, err: (m: string) => void): RuleNeed[] {
  if (!isYamlMap(v) || Object.keys(v).length === 0) { err(`${where}の ${side} は「欄の名前: 値」の形で、1つは書いてください`); return [] }
  const out: RuleNeed[] = []
  for (const [field, written] of Object.entries(v)) {
    const f = own(fields, field)
    if (!f || f.source !== 'server') { err(`${where}の ${side} の「${field}」は、この型の欄（source: server）ではありません`); continue }
    if (HIDDEN_FROM_SOME.includes(field)) { err(`${where}の ${side} に「${field}」は書けません（元の記録を読める人にだけ見せる欄です）`); continue }
    if (isYamlMap(written) && 'filled' in written) {
      if (side !== 'need') err(`${where}の ${side} の「${field}」に filled は書けません（空かどうかで分けるのではなく、値で書いてください）`)
      else if (written.filled !== true || Object.keys(written).length !== 1) err(`${where}の need の「${field}」の filled は { filled: true } とだけ書きます`)
      else out.push({ field, op: 'filled', value: true })
      continue
    }
    if (!COMPARABLE.includes(f.kind)) { err(`${where}の ${side} の「${field}」（${f.kind}）は値と比べられません${side === 'need' ? '。書けるのは { filled: true }（入っていること）だけです' : ''}`); continue }
    for (const c of parseComparisons(`${where}の ${side} `, field, written, err)) {
      const values = Array.isArray(c.value) ? c.value : [c.value]
      if (!values.every(x => valueFits(f, x, isDate))) err(`${where}の ${side} の「${field}」の値が、欄の種類（${f.kind === 'choice' ? (f.options ?? []).join(' / ') : f.kind}）と合いません`)
      else if (!['eq', 'ne', 'in'].includes(c.op) && f.kind !== 'number' && f.kind !== 'date') err(`${where}の ${side} の「${field}」（${f.kind}）は大きさで比べられません（eq / ne / in で書いてください）`)
      else out.push({ field, ...c })
    }
  }
  return out
}

/** The rules as written, or undefined when the type has none. Problems are said to `err`; `isDate` is a date field's own check. */
export function parseTypeRules(raw: YamlValue | undefined, fields: Record<string, FieldDef>, isDate: (v: unknown) => boolean, err: (m: string) => void): Record<string, TypeRule> | undefined {
  if (raw === undefined) return undefined
  if (!isYamlMap(raw) || Object.keys(raw).length === 0) { err('rules は「決まりの名前: { when, need, say }」の形で、1つは書いてください（決まりがないなら rules ごと書きません）'); return undefined }
  const names = Object.keys(raw)
  if (names.length > TYPE_RULES_MAX) err(`rules は ${TYPE_RULES_MAX} 個までです`)
  const out: Record<string, TypeRule> = {}
  for (const name of names) {
    const r = raw[name]
    const where = `決まり「${name}」`
    if (!RULE_NAME_RE.test(name)) { err(`${where}の名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(r)) { err(`${where}は { when, need, say } の形で書いてください`); continue }
    const keys = ['when', 'need', 'say', 'ok_by', 'skippable']
    for (const k of Object.keys(r)) if (!keys.includes(k)) err(`${where}に知らない項目「${k}」があります`)
    const when = parseSide(where, 'when', r.when, fields, isDate, err) as RuleWhen[]
    const okBy = r.ok_by === undefined ? undefined : typeof r.ok_by === 'string' && OK_BY_RE.test(r.ok_by) ? r.ok_by : null
    if (okBy === null) err(`${where}の ok_by は role:<役割の名前>・dept_manager・admin のどれかで書いてください（頼んだ本人の OK を認めないときは、頭に other: を付けます）`)
    // With `ok_by`, `need` may be left out (an OK alone).
    const need = okBy && r.need === undefined ? [] : parseSide(where, 'need', r.need, fields, isDate, err)
    const both = unique(need.map(n => n.field)).filter(f => when.some(w => w.field === f))
    if (both.length > 0) err(`${where}: 「${both.join('」「')}」が when と need の両方にあります。どちらか一方に書いてください`)
    const say = typeof r.say === 'string' ? r.say.trim() : ''
    if (say === '' || say.length > RULE_SAY_MAX || !ONE_LINE.test(say)) err(`${where}に say（どうすればよいか。1行、${RULE_SAY_MAX} 文字まで）を書いてください`)
    let skippable: RuleSkippable | undefined
    if (r.skippable !== undefined) {
      if (!okBy) err(`${where}の skippable は ok_by と一緒に書きます（OK が要らない決まりには、省く OK がありません）`)
      else skippable = parseSkippable(where, r.skippable, fields, isDate, err)
    }
    out[name] = { when, need, say, ...(okBy ? { okBy } : {}), ...(skippable ? { skippable } : {}) }
  }
  return out
}

function parseSkippable(where: string, raw: YamlValue, fields: Record<string, FieldDef>, isDate: (v: unknown) => boolean, err: (m: string) => void): RuleSkippable | undefined {
  if (!isYamlMap(raw)) { err(`${where}の skippable は { up_to: { 欄: { lte: 値 } }, per_day: 数 } の形で書いてください`); return undefined }
  for (const k of Object.keys(raw)) if (k !== 'up_to' && k !== 'per_day') err(`${where}の skippable に知らない項目「${k}」があります`)
  const before = { n: 0 }
  const count = (m: string) => { before.n++; err(m) }
  const upTo = parseSide(`${where}の skippable`, 'up_to', raw.up_to, fields, isDate, count) as RuleWhen[]
  for (const c of upTo) {
    const allowed = RANGE_OPS[fields[c.field]?.kind] ?? []
    if (!allowed.includes(c.op)) count(`${where}の skippable の「${c.field}」は ${allowed.length > 0 ? allowed.join(' / ') : '範囲にできない欄'}で書いてください（上の限りだけを書きます）`)
  }
  const perDay = raw.per_day
  if (typeof perDay !== 'number' || !Number.isInteger(perDay) || perDay < 1 || perDay > SKIPPABLE_PER_DAY_MAX) count(`${where}の skippable の per_day は 1〜${SKIPPABLE_PER_DAY_MAX} の整数です`)
  return before.n === 0 && upTo.length > 0 ? { upTo, perDay: perDay as number } : undefined
}

/** The value as compared: nothing, blank text and an unreadable value are all empty. */
const valueOf = (values: Values, field: string): Scalar => {
  const v = own(values, field)
  return !isScalar(v) || (typeof v === 'string' && v.trim() === '') ? null : v
}

const needMet = (n: RuleNeed, v: Scalar): boolean => (n.op === 'filled' ? v !== null : holds(n, v))

function gapsOf(type: RuledType, rule: TypeRule, values: Values): RuleGap[] {
  const gap = (field: string, why: RuleGap['why'], want: RuleGap['want']): RuleGap => {
    const f = own(type.fields, field)
    return { field, label: f?.label ?? field, kind: f?.kind ?? 'text', ...(f?.options ? { options: f.options } : {}), why, want }
  }
  const whenFields = unique(rule.when.map(w => w.field))
  const empty = whenFields.filter(f => valueOf(values, f) === null)
  if (empty.length === whenFields.length) return []
  if (rule.when.some(w => !empty.includes(w.field) && !holds(w, valueOf(values, w.field)))) return []
  const missing = unique(rule.need.map(n => n.field)).flatMap(field => {
    const wanted = rule.need.filter(n => n.field === field)
    return wanted.every(n => needMet(n, valueOf(values, field))) ? [] : [gap(field, 'need', wanted.map(({ op, value }) => ({ op, value }) as RuleGap['want'][number]))]
  })
  return [...empty.map(f => gap(f, 'undecided', [])), ...missing]
}

/** Every rule a record with these values does not meet, with everything missing of each. */
export function unmetRules(type: RuledType, values: Values): BrokenRule[] {
  return Object.entries(type.rules ?? {}).flatMap(([rule, r]) => {
    const missing = gapsOf(type, r, values)
    return missing.length > 0 ? [{ rule, say: r.say, missing }] : []
  })
}

/** What of `need` these values do not meet, comparison by comparison. */
const unmetNeeds = (rule: TypeRule, values: Values): string[] => rule.need.filter(n => !needMet(n, valueOf(values, n.field))).map(n => JSON.stringify(n))

/** Whether the write breaks a rule its record does not meet after it, or only leaves (or mends a part of) what was so before. */
function breaks(type: RuledType, rule: TypeRule, before: Values, after: Values): boolean {
  if (gapsOf(type, rule, before).length === 0) return true
  const chosen = rule.when.map(w => w.field).filter(f => valueOf(before, f) !== valueOf(after, f))
  const undecided = rule.when.some(w => valueOf(after, w.field) === null)
  if (chosen.some(f => !undecided || valueOf(before, f) !== null)) return true
  const already = new Set(unmetNeeds(rule, before))
  return unmetNeeds(rule, after).some(n => !already.has(n))
}

/** The rules this write breaks (`before` null: the record is being made): those not met after it, but for what was already so. */
export function rulesBrokenBy(type: RuledType, before: Values | null, after: Values): BrokenRule[] {
  return unmetRules(type, after).filter(b => before === null || breaks(type, (type.rules as Record<string, TypeRule>)[b.rule], before, after))
}

/**
 * The rules whose `ok_by` this write needs: it changes a field of `when` (or makes the record) and every comparison of
 * `when` holds after it. A field of `when` left empty keeps the rule undecided (`gapsOf` says so), never an OK.
 */
export function okNeededBy(type: RuledType, before: Values | null, after: Values): Array<{ rule: string; by: string }> {
  return Object.entries(type.rules ?? {}).flatMap(([rule, r]) => {
    if (!r.okBy) return []
    if (!r.when.every(w => holds(w, valueOf(after, w.field)))) return []
    // With `skippable`, a field of its range changed counts too: the range is part of what the OK was for.
    const watched = [...r.when, ...(r.skippable?.upTo ?? [])]
    if (before !== null && watched.every(w => valueOf(before, w.field) === valueOf(after, w.field))) return []
    return [{ rule, by: r.okBy }]
  })
}

/** What this write breaks or needs an OK for that it was not given (`okGiven`: the rules whose OK it carries). */
export function rulesUnmetBy(type: RuledType, before: Values | null, after: Values, okGiven: ReadonlySet<string> = new Set()): BrokenRule[] {
  const broken = new Map(rulesBrokenBy(type, before, after).map(b => [b.rule, b]))
  for (const { rule, by } of okNeededBy(type, before, after)) {
    if (okGiven.has(rule)) continue
    const r = (type.rules as Record<string, TypeRule>)[rule]
    broken.set(rule, { ...(broken.get(rule) ?? { rule, say: r.say, missing: [] }), ok: by })
  }
  return [...broken.values()]
}

const asList = (c: Omit<RuleNeed, 'field'>) => (c.op === 'eq' ? [c.value] : c.op === 'in' ? (c.value as Scalar[]) : null)
/** Whether everything `a` lets through, `b` lets through too (false when it cannot be told). */
function within(a: RuleNeed, b: RuleNeed): boolean {
  if (a.field !== b.field) return false
  if (b.op === 'filled') return true
  const [x, y] = [asList(a), asList(b)]
  if (x && y) return x.every(v => (y as unknown[]).includes(v))
  return JSON.stringify([a.op, a.value]) === JSON.stringify([b.op, b.value])
}

/** The rules of `prev` that may stop less in `next`: gone, asking for less, or speaking in fewer cases. */
export function loosenedRules(prev: Pick<RuledType, 'rules'>, next: Pick<RuledType, 'rules'>): Array<{ rule: string; gone: boolean }> {
  return Object.entries(prev.rules ?? {}).flatMap(([rule, before]): Array<{ rule: string; gone: boolean }> => {
    const after = own(next.rules ?? {}, rule)
    if (!after) return [{ rule, gone: true }]
    // A field of `when` gone too: empty, it kept the rule undecided, and so refused.
    const same = (before.okBy === undefined || before.okBy === after.okBy || after.okBy === notAskers(before.okBy)) && before.need.every(n => after.need.some(m => within(m, n))) && after.when.every(w => before.when.some(b => within(b, w)))
      && before.when.every(b => after.when.some(w => w.field === b.field))
      // A range field dropped from `skippable`: a change of it no longer asks the OK again.
      && (before.skippable?.upTo ?? []).every(b => (after.skippable?.upTo ?? []).some(w => w.field === b.field))
    return same ? [] : [{ rule, gone: false }]
  })
}

/**
 * Fields shown only to who may read where their value came from (server/src/services/source-fields.ts; a test compares
 * the two): no rule is about them, since a refusal would tell the others.
 */
export const HIDDEN_FROM_SOME: readonly string[] = ['basis', 'similar_to', 'source_key']

export const RULE_NOT_MET = 'RULE_NOT_MET'

/** A refusal passed on by a screen that may give only `fields`: no other is offered to be filled in there. */
export function offeringOnly<B extends Record<string, unknown>>(body: B, fields: readonly string[]): B {
  const { unmet } = body
  if (!Array.isArray(unmet)) return body
  return { ...body, unmet: (unmet as UnmetRule[]).map(u => ({ ...u, missing: u.missing.map(m => ({ ...m, here: m.here && fields.includes(m.field) })) })) }
}

/** One thing missing as a refusal says it: a screen can ask for it, and send the same call again with it when `here`. */
export interface UnmetField extends RuleGap {
  /** The refused call itself may carry this field. */
  here: boolean
  /** The type's actions that set it. */
  actions: string[]
}
export interface UnmetRule extends Omit<BrokenRule, 'missing' | 'ok'> {
  missing: UnmetField[]
  /** The OK still needed: who (`ok_by`) and their name as the company reads it. */
  ok?: { by: string; label: string }
}
export interface RuleRefusal { error: string; code: typeof RULE_NOT_MET; unmet: UnmetRule[] }

/**
 * What the one refused is told: every rule broken in its own words with the fields missing, as text and by name.
 * `gives` is what the refused call may carry; to an AI it also says not to make the values up. In the order of the names:
 * a stored type does not keep the file's order.
 */
export function ruleRefusal(
  type: RuledType & { actions: Record<string, { args: Record<string, unknown> }> }, broken: BrokenRule[],
  said: { gives: (field: string) => boolean; ai: boolean; okLabel?: (by: string) => string },
): RuleRefusal {
  const unmet = broken.map(({ ok, ...b }) => ({
    ...b,
    ...(ok ? { ok: { by: ok, label: said.okLabel?.(ok) ?? ok } } : {}),
    missing: b.missing.map(m => ({ ...m, here: said.gives(m.field), actions: Object.entries(type.actions).filter(([, a]) => own(a.args, m.field) !== undefined).map(([n]) => n).sort() })),
  })).sort((a, b) => (a.rule < b.rule ? -1 : 1))
  const forAi = said.ai ? [
    ...(unmet.some(b => b.missing.length > 0) ? ['分からない欄は推測で入れず、本人に確かめてください。'] : []),
    ...(unmet.some(b => b.ok) ? ['OK は、決められた人が ACB の画面で出します。'] : []),
  ] : []
  return {
    error: [...unmet.map(ruleWords), ...forAi].join('\n'),
    code: RULE_NOT_MET, unmet,
  }
}

const ruleWords = (b: UnmetRule) => `${b.say}（${[
  ...(b.missing.length > 0 ? [`足りない欄: ${b.missing.map(m => m.label).join('・')}`] : []),
  // No way to ask for it from here yet: the person it names makes the change themselves (their own write is their OK).
  ...(b.ok ? [`${b.ok.label}の OK が要ります。いまはこの画面から頼めないので、${b.ok.label}の人に直してもらってください`] : []),
].join('。')}）`

/** Said in place of the rules a screen may not be told about: that the type has some, and where the person can see them. */
export const RULES_NOT_SHOWN = 'この画面に出ていない欄にも決まりがあります。当たっていないか、ACB でこの仕事を開いて確かめてください。'

/**
 * A rule refusal passed on to a screen that is shown only some fields (`shows`): a rule is told only when every field
 * it reads (`when` and `need`) is shown there. Any other would tell what the hidden fields hold — which one is empty,
 * that one is not what the rule wants, that the record matches the rule's `when`, or, by what it leaves out, that a
 * hidden need is met. Those rules are left out, their own words too; so is every rule when the type's rules are not
 * known (`rules` undefined). One line says the type has such rules, on every rule refusal of the type, broken or not:
 * said only when one of them broke, it would tell that one's `when` matched. A screen's refusal is never an AI's.
 * `shows` null: every field is shown, and the body is handed back as it is, as is a body that is not a rule refusal.
 */
export function shownRulesOnly<B extends Record<string, unknown>>(body: B, rules: Readonly<Record<string, TypeRule>> | undefined, shows: ((field: string) => boolean) | null): B {
  if (shows === null || body.code !== RULE_NOT_MET || !Array.isArray(body.unmet)) return body
  const shown = (rule: TypeRule | undefined) => rule !== undefined && [...rule.when, ...rule.need].every(c => shows(c.field))
  const hidden = rules === undefined || Object.values(rules).some(rule => !shown(rule))
  if (!hidden) return body
  const told = (body.unmet as UnmetRule[]).filter(u => rules !== undefined && shown(own(rules, u.rule)))
  return { ...body, unmet: told, error: [...told.map(ruleWords), RULES_NOT_SHOWN].join('\n') }
}
