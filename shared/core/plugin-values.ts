/**
 * Translating values both ways through a mapping: outside properties → ACB
 * field values (`externalToAcb`, untranslatable values left out and named)
 * and ACB values → the outside properties to write (`acbToExternal`, all or
 * nothing).
 */
import type { PluginManifest } from './plugin-declaration'
import { mappableField, moneyProperties, type MappingField, type PluginMapping } from './plugin-mapping'
import type { FieldDef, TypeDefinition } from './record-types'
import { parseYen } from './money'

export type AcbValue = string | number | boolean | null

/** Outside values as the API returns them (HubSpot: strings). */
export type ExternalProperties = Record<string, unknown>

function toAcb(kind: FieldDef['kind'], raw: unknown): AcbValue | undefined {
  if (raw === null || raw === undefined || raw === '') return null
  const s = typeof raw === 'string' ? raw : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : undefined
  if (s === undefined) return undefined
  switch (kind) {
    // Blank is not 0 (`Number('  ')` is 0: a blank outside amount would read as 0 yen).
    case 'number': { const n = s.trim() === '' ? NaN : Number(s); return Number.isFinite(n) ? n : undefined }
    case 'boolean': return s === 'true' ? true : s === 'false' ? false : undefined
    case 'date': {
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
      if (/^\d{10,15}$/.test(s)) return new Date(Number(s)).toISOString().slice(0, 10)
      return undefined
    }
    default: return s
  }
}

function toExternal(value: AcbValue): string {
  if (value === null) return ''
  return typeof value === 'string' ? value : String(value)
}

/**
 * Outside properties → ACB field values through the mapping. Values the
 * mapping cannot translate are left out and reported (`problems`: field
 * names only, never the value).
 */
export function externalToAcb(
  pkg: { manifest: PluginManifest; types: Record<string, TypeDefinition> },
  mapping: PluginMapping,
  objectName: string,
  properties: ExternalProperties,
): { values: Record<string, AcbValue>; problems: string[] } {
  const obj = mapping.objects[objectName]
  const type = pkg.types[pkg.manifest.objects[objectName]?.recordType ?? '']
  const values: Record<string, AcbValue> = {}
  const problems: string[] = []
  if (!obj || !type) return { values, problems: [`「${objectName}」は読み替え表にありません`] }
  for (const [field, rule] of Object.entries(obj.fields)) {
    const def = mappableField(type, field)!
    const raw = properties[rule.from]
    if (raw === undefined) continue
    if (raw === null || raw === '') { values[field] = null; continue }
    if (rule.values) {
      const v = typeof raw === 'string' || typeof raw === 'number' ? rule.values[String(raw)] : undefined
      if (v === undefined) problems.push(`欄「${field}」: 読み替え表にない値です`)
      else values[field] = v
      continue
    }
    if (rule.people) {
      const member = typeof raw === 'string' || typeof raw === 'number' ? mapping.people[rule.people]?.[String(raw)] : undefined
      if (member === undefined) problems.push(`欄「${field}」: 担当者の対応表にない番号です`)
      else {
        values[field] = member
        // Known, but gone from the company (`withoutLeavers`): nobody's, and said so (two such people are never "the same value").
        if (member === null) problems.push(`欄「${field}」: 担当者が会社にいないため、担当者なしにしました`)
      }
      continue
    }
    const v = toAcb(def.kind, raw)
    if (v === undefined) problems.push(`欄「${field}」: 値を読めません`)
    else values[field] = v
  }
  return { values, problems }
}

/**
 * Of `fields`, those whose value outside now ACB has no word for: whoever changes one sees an older value, not the one they
 * would replace. Not one naming someone who left the company (known, and shown as nobody), nor one the answer does not hold.
 */
export function unreadableFields(
  pkg: { manifest: PluginManifest; types: Record<string, TypeDefinition> }, mapping: PluginMapping, objectName: string,
  properties: ExternalProperties, fields: readonly string[],
): string[] {
  const { values } = externalToAcb(pkg, mapping, objectName, properties)
  const rules = mapping.objects[objectName]?.fields ?? {}
  return fields.filter(f => rules[f] !== undefined && properties[rules[f].from] !== undefined && !Object.prototype.hasOwnProperty.call(values, f))
}

/**
 * The fields of `changes` writing money — a money field (`money: true`), or any field into an outside money property
 * (`moneyProperties`) — whose new value is not whole yen (#1268). An approval request made before this check, or kept
 * from an older server, is read again with it before anything is sent.
 */
export function moneyNotWholeYen(
  type: Pick<TypeDefinition, 'fields'> | undefined, fields: Readonly<Record<string, Pick<MappingField, 'from'>>>,
  changes: ReadonlyArray<{ field: string; property?: string; after: AcbValue }>,
): string[] {
  const money = moneyProperties(type, fields)
  // The property the request writes (kept with it), else the mapping's: a money field's own property is in `money` too.
  return changes.filter(c => money.has(c.property ?? fields[c.field]?.from ?? '') && c.after !== null && parseYen(c.after) === null).map(c => c.field)
}

/**
 * The last check before anything is sent outside (#1268): the outside properties about to be written that hold money
 * (`moneyProperties`) but are not whole yen in the outside system's text (digits, an optional minus; empty clears).
 * Whatever made them — a translation, a new record's title, a correlation value, a kept request, an undo — a value
 * named here is never sent.
 */
export function moneyPropertiesNotWholeYen(
  pkg: { manifest: Pick<PluginManifest, 'objects'>; types: Record<string, Pick<TypeDefinition, 'fields'>> }, mapping: PluginMapping,
  objectName: string, written: Readonly<Record<string, string>>,
): string[] {
  const type = pkg.types[pkg.manifest.objects[objectName]?.recordType ?? '']
  const money = moneyProperties(type, mapping.objects[objectName]?.fields ?? {})
  return Object.entries(written).filter(([p, v]) => money.has(p) && v !== '' && !(/^-?\d+$/.test(v) && parseYen(Number(v)) !== null)).map(([p]) => p)
}

/**
 * The person fields among the outside properties about to be written whose number stands for nobody in the company now
 * (their row's person left, or no row has it): what an approval request fixed while they were still a member.
 */
export function peopleGone(
  mapping: PluginMapping, objectName: string, written: Readonly<Record<string, unknown>>, isMember: (id: string) => boolean,
): string[] {
  return Object.entries(mapping.objects[objectName]?.fields ?? {}).filter(([, rule]) => {
    const raw = rule.people ? written[rule.from] : null
    if (raw === undefined || raw === null || raw === '') return false
    const member = mapping.people[rule.people as string]?.[String(raw)] ?? null
    return member === null || !isMember(member)
  }).map(([field]) => field)
}

/**
 * ACB field values → the outside properties to write. Only fields the
 * mapping writes; anything else is refused (no partial write).
 */
export function acbToExternal(
  pkg: { manifest: PluginManifest; types: Record<string, TypeDefinition> },
  mapping: PluginMapping,
  objectName: string,
  changes: Record<string, AcbValue>,
): { ok: true; properties: Record<string, string> } | { ok: false; errors: string[] } {
  const obj = mapping.objects[objectName]
  const type = pkg.types[pkg.manifest.objects[objectName]?.recordType ?? '']
  if (!obj || !type) return { ok: false, errors: [`「${objectName}」は読み替え表にありません`] }
  const properties: Record<string, string> = {}
  const errors: string[] = []
  // Money leaves ACB as whole yen only (#1268), judged by where it goes: a money field's own property, and any other
  // field written into a property a money field reads (a mapping saved before that pairing was refused).
  const money = moneyProperties(type, obj.fields)
  for (const [field, value] of Object.entries(changes)) {
    const rule = obj.fields[field]
    if (!rule?.write) { errors.push(`欄「${field}」は書き戻さない欄です`); continue }
    if (money.has(rule.from) && value !== null && parseYen(value) === null) { errors.push(`欄「${field}」: 金額は円の整数で書いてください（何も送っていません）`); continue }
    const def = mappableField(type, field)!
    if (rule.values) {
      const ext = Object.entries(rule.values).find(([, acb]) => acb === value)?.[0]
      if (ext === undefined) errors.push(`欄「${field}」: 読み替え表にない値です`)
      else properties[rule.from] = ext
      continue
    }
    if (rule.people) {
      // Nobody is no row: a row whose person left (null) is never what 「担当者なし」 is written as.
      const ext = value === null ? undefined : Object.entries(mapping.people[rule.people] ?? {}).find(([, m]) => m === value)?.[0]
      if (ext === undefined) errors.push(`欄「${field}」: 担当者の対応表にないメンバーです`)
      else properties[rule.from] = ext
      continue
    }
    const kindOk = value === null
      || (def.kind === 'number' ? typeof value === 'number' && Number.isFinite(value)
        : def.kind === 'boolean' ? typeof value === 'boolean'
          : def.kind === 'date' ? typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
            : typeof value === 'string')
    if (!kindOk) { errors.push(`欄「${field}」の値の種類が違います（${def.kind}）`); continue }
    properties[rule.from] = toExternal(value)
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, properties }
}

/**
 * The two views of a plugin write that its record type's rules judge (the send's check and the approval card read this
 * one copy, so the card never names fewer OKs than the send needs): the fields asked, and the record once what the outside
 * then holds is read back — every field read from the properties written (two fields can come from one property), one
 * ACB cannot read counted as empty, the asked fields over them.
 */
export function writeViews(
  pkg: { manifest: PluginManifest; types: Record<string, TypeDefinition> }, mapping: PluginMapping, objectName: string,
  asked: Record<string, AcbValue>, written: ExternalProperties,
): [Record<string, AcbValue>, Record<string, AcbValue>] {
  const mapped = mapping.objects[objectName]?.fields ?? {}
  const read = externalToAcb(pkg, mapping, objectName, written).values
  const unreadable = Object.keys(mapped).filter(f => Object.prototype.hasOwnProperty.call(written, mapped[f].from) && !(f in read))
  return [asked, { ...Object.fromEntries(unreadable.map(f => [f, null])), ...read, ...asked }]
}
