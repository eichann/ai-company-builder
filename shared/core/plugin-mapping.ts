/**
 * The mapping (読み替え表): per company and business plugin, versioned on the
 * server (P4). Its shape, `parsePluginMapping` against the combined use it
 * configures, and the check against the outside system's real property list
 * (「HubSpot に聞いて確かめる」, `checkMappingAgainstProperties`).
 */
import { APPROVER_RULES, type ApproverRule, type ApproverSpec } from './approvals'
import { roleRefName } from './plugin-roles'
import { CLOSING_FIELDS, FIELD_POLICIES, asksFirst, moneyField, priorFieldWriters, type FieldPolicy, type PluginManifest, type PluginParsed } from './plugin-declaration'
import { EXTERNAL_NAME_RE, strList, unknownKeys } from './plugin-declaration-rules'
import { normalizeRepoPath } from './paths'
import { ONTOLOGY_NAME_RE, isMoneyField, type FieldDef, type TypeDefinition } from './record-types'
import { isYamlMap, parseYamlLite } from './yaml-lite'

export interface MappingField {
  /** The outside property. */
  from: string
  /** The connector may write this field back. */
  write: boolean
  /** Outside value → ACB value (a choice field's options). */
  values: Record<string, string> | null
  /** For a person field: the name of the `people` table translating outside ids to member ids. */
  people: string | null
}

export interface MappingObject {
  /** Records are readable by members who can read this folder; null = everyone. Not a private folder (checked by the server). */
  visibleToFolder: string | null
  /**
   * Whether the mapping wrote `visible_to_folder` at all — a folder, or `null` for the whole company on
   * purpose (records.md "全社 is a choice"). A mapping saved from now on must (`mappingPlaceProblems`);
   * one saved before without it keeps meaning the whole company.
   */
  visibleToSaid: boolean
  import: { pipelines: string[]; updatedWithinDays: number | null; max: number }
  fields: Record<string, MappingField>
  /** Links of the record's type, filled from the outside system's associations. Never a link to an interface (below). */
  links: Record<string, { fromAssociation: string }>
  /**
   * Links to an interface the mapping names (records.md "Interface names"): an interface is no object's record type, so
   * an import cannot fill one. Kept out of `links` — a mapping in force with one keeps working and asks nothing outside
   * for it — and refused when a mapping is saved or checked (`newMappingProblems`). Absent when there is none.
   */
  interfaceLinks?: string[]
}

export interface PluginMapping {
  objects: Record<string, MappingObject>
  /**
   * Outside person id → ACB member id, per table (names never, ids only: 13.10). Null: the row's person is not in the
   * company any more (`withoutLeavers`; never what a text says) — read as nobody, and nothing is written with the row.
   */
  people: Record<string, Record<string, string | null>>
  /**
   * The company's field policies (only where they differ from the
   * declaration's defaults); a create operation's name sets that operation's
   * policy (`log_meeting: auto`).
   */
  policy: Record<string, FieldPolicy>
  /**
   * Who approves a `prior` field or create operation (design 節目4 §3-4, §9 q3):
   * `self` (the member the request is for), `dept_manager`, `admin`, or
   * `role:<name>` — a role the business plugin declares (plan C3). Absent:
   * `DEFAULT_APPROVERS`, else `dept_manager`.
   */
  approvalBy: Record<string, ApproverSpec>
  /**
   * ACB values of `stage` that close the work (won / lost; `CLOSING_FIELDS`): moving there — or away
   * from there — always asks first, at least a department manager. Empty: `stage` is never `auto`.
   */
  closingStages: string[]
  /**
   * What an unattended run (an AI run with nobody there: `runId`) may write outside (design 「確かめて1回押す」 §6, owner
   * 2026-12-23): absent — the default, `unattended: prepare` — it only prepares (an automatic field asks first, like a
   * `prior` one, and the person's one press sends it); `auto-fields` (`unattended: auto_fields`) — the automatic fields
   * are written as in a person's turn; a list (`unattended: [confidence, next_step]`) — only those fields are, every other
   * one is prepared (a create operation too). Never wider than `policy`: a field that asks first still does.
   */
  unattended?: 'auto-fields' | readonly string[]
}

/** The recommended approvers (design §9 q3): 確度・段階 the member, 受注失注・金額 the department manager. */
export const DEFAULT_APPROVERS: Readonly<Record<string, ApproverRule>> = { stage: 'self', confidence: 'self', amount: 'dept_manager', closed: 'dept_manager' }

export const MAPPING_IMPORT_MAX = 10_000
const MEMBER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/

/** Fields a mapping may name: the type's server fields, and the record's title / summary. */
export function mappableField(type: TypeDefinition, name: string): FieldDef | null {
  const f = type.fields[name]
  if (f && (f.source === 'server' || name === 'title' || name === 'summary')) return f
  if (!f && (name === 'title' || name === 'summary')) return { label: name, kind: 'text', source: 'file' }
  return null
}

/**
 * The outside properties of one object that hold money (#1268): those a money field (`money: true` on its type) reads.
 * What any ACB field writes into one leaves ACB as money — judged by the mapping and the type, never by a name.
 */
export function moneyProperties(type: Pick<TypeDefinition, 'fields'> | undefined, fields: Readonly<Record<string, Pick<MappingField, 'from'>>>): Set<string> {
  return new Set(Object.entries(fields).filter(([f]) => isMoneyField(type, f)).map(([, r]) => r.from))
}

/**
 * A field that is not money on an outside money property (`moneyProperties`): what it writes would leave ACB as an
 * amount without being money in ACB (a fraction, text) — written back, or sent as a new record's title whatever its
 * `write` says. Refused when a mapping is saved or checked and when a package is checked (`validatePluginPackage`).
 */
export function moneyPropertyProblems(objectName: string, type: Pick<TypeDefinition, 'fields'> | undefined, fields: Readonly<Record<string, Pick<MappingField, 'from'>>>): string[] {
  const reader = new Map(Object.entries(fields).filter(([f]) => isMoneyField(type, f)).map(([f, r]) => [r.from, f]))
  return Object.entries(fields)
    .filter(([f, r]) => !isMoneyField(type, f) && reader.has(r.from))
    .map(([f, r]) => `「${objectName}」の欄「${f}」: 外の項目「${r.from}」は、お金の欄「${reader.get(r.from)}」の金額です。お金ではない欄には読み替えられません（別の項目にしてください）`)
}

/** Parse and validate a company's mapping against the package it configures. */
/** `role:<name>` of a role the business plugin declares (plan C3). */
const isDeclaredRole = (roles: Record<string, unknown>, who: unknown): boolean => {
  const name = typeof who === 'string' ? roleRefName(who) : null
  return name !== null && Object.prototype.hasOwnProperty.call(roles, name)
}

export function parsePluginMapping(text: string, pkg: { manifest: PluginManifest; types: Record<string, TypeDefinition> }): PluginParsed<PluginMapping> {
  const yaml = parseYamlLite(text)
  if (!yaml.ok) return { ok: false, errors: [`${yaml.line} 行目: ${yaml.error}`] }
  const raw = yaml.value
  if (!isYamlMap(raw)) return { ok: false, errors: ['読み替え表は「項目名: 値」の形で書いてください'] }
  const { manifest, types } = pkg
  const errors: string[] = []
  const err = (m: string) => { if (errors.length < 50) errors.push(m) }

  const people: Record<string, Record<string, string>> = {}
  const rawPeople = raw.people ?? {}
  if (!isYamlMap(rawPeople)) err('people は「表の名前: { 外の番号: メンバーの id }」の形で書いてください')
  else for (const [table, rows] of Object.entries(rawPeople)) {
    if (!ONTOLOGY_NAME_RE.test(table) || !isYamlMap(rows)) { err(`people の「${table}」は { 外の番号: メンバーの id } の形で書いてください`); continue }
    const out: Record<string, string> = {}
    for (const [ext, member] of Object.entries(rows)) {
      if (!EXTERNAL_NAME_RE.test(ext) || typeof member !== 'string' || !MEMBER_ID_RE.test(member)) err(`people の「${table}」の「${ext}」はメンバーの id で書いてください（名前は書きません）`)
      else out[ext] = member
    }
    const members = Object.values(out)
    if (new Set(members).size !== members.length) err(`people の「${table}」で、同じメンバーが2回書かれています（書き戻すときに外の番号が決まりません）`)
    people[table] = out
  }

  const objects: Record<string, MappingObject> = {}
  for (const [oname, o] of Object.entries(raw)) {
    if (MAPPING_SECTIONS.includes(oname)) continue
    const obj = manifest.objects[oname]
    const type = obj?.recordType ? types[obj.recordType] : undefined
    if (!obj || !type) { err(`「${oname}」は、このプラグインの取り込む対象ではありません`); continue }
    if (!isYamlMap(o)) { err(`「${oname}」は { … } の形で書いてください`); continue }
    unknownKeys(`「${oname}」: `, o, ['visible_to_folder', 'import', 'fields', 'links'], err)
    const writable = Object.values(manifest.operations).some(op => op.kind === 'update' && op.object === oname)

    let visibleToFolder: string | null = null
    if (o.visible_to_folder !== undefined && o.visible_to_folder !== null) {
      const p = typeof o.visible_to_folder === 'string' ? normalizeRepoPath(o.visible_to_folder) : null
      if (!p || p.startsWith('.')) err(`「${oname}」の visible_to_folder は会社のフォルダの道で書いてください`)
      else visibleToFolder = p
    }

    const imp = o.import ?? {}
    const importRule = { pipelines: [] as string[], updatedWithinDays: null as number | null, max: 500 }
    if (!isYamlMap(imp)) err(`「${oname}」の import は { pipelines, updated_within_days, max } の形で書いてください`)
    else {
      unknownKeys(`「${oname}」の import: `, imp, ['pipelines', 'updated_within_days', 'max'], err)
      const pipelines = strList(imp.pipelines)
      if (!pipelines || !pipelines.every(p => EXTERNAL_NAME_RE.test(p))) err(`「${oname}」の import.pipelines は名前の並びです`)
      else importRule.pipelines = pipelines
      const days = imp.updated_within_days
      if (days !== undefined && days !== null && (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 3650)) err(`「${oname}」の import.updated_within_days は 1〜3650 の整数です`)
      else if (typeof days === 'number') importRule.updatedWithinDays = days
      const max = imp.max
      if (max !== undefined && (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > MAPPING_IMPORT_MAX)) err(`「${oname}」の import.max は 1〜${MAPPING_IMPORT_MAX} の整数です`)
      else if (typeof max === 'number') importRule.max = max
    }

    const fields: Record<string, MappingField> = {}
    const rawFields = o.fields ?? {}
    if (!isYamlMap(rawFields)) err(`「${oname}」の fields は「欄の名前: { from, write }」の形で書いてください`)
    else for (const [fname, f] of Object.entries(rawFields)) {
      const where = `「${oname}」の欄「${fname}」`
      const def = mappableField(type, fname)
      if (!def) { err(`${where}は、型「${type.name}」のサーバーの欄ではありません`); continue }
      if (!isYamlMap(f)) { err(`${where}は { from, write } の形で書いてください`); continue }
      // A list of tags has no outside counterpart in the mapping yet (no translation either way).
      if (def.kind === 'tags') { err(`${where}: タグの欄はまだ外の項目と読み替えられません`); continue }
      unknownKeys(`${where}: `, f, ['from', 'write', 'values', 'people'], err)
      if (typeof f.from !== 'string' || !EXTERNAL_NAME_RE.test(f.from)) { err(`${where}の from は外の項目名です`); continue }
      const write = f.write ?? false
      if (typeof write !== 'boolean') { err(`${where}の write は true か false です`); continue }
      if (write && !writable) err(`${where}: このプラグインには「${oname}」を書き換える操作がないため、write: true にできません`)
      if (write && def.source === 'file') err(`${where}: 件名・要約は書き戻せません`)
      let values: Record<string, string> | null = null
      if (f.values !== undefined) {
        if (def.kind !== 'choice') err(`${where}: values は選択肢の欄だけに書けます`)
        else if (!isYamlMap(f.values)) err(`${where}の values は { 外の値: ACB の値 } の形で書いてください`)
        else {
          values = {}
          for (const [ext, acb] of Object.entries(f.values)) {
            if (!EXTERNAL_NAME_RE.test(ext)) err(`${where}の values の「${ext}」は外の値として書けません`)
            else if (typeof acb !== 'string' || !def.options?.includes(acb)) err(`${where}の values の「${ext}」の右側は ${def.options?.join(' / ')} のどれかです`)
            else values[ext] = acb
          }
          const acbValues = Object.values(values)
          if (write && new Set(acbValues).size !== acbValues.length) err(`${where}: 2つの外の値が同じ ACB の値になっているため、書き戻せません（write: false にするか、1対1にしてください）`)
        }
      } else if (def.kind === 'choice') err(`${where}: 選択肢の欄には values（外の値 → ACB の値）が要ります`)
      let peopleTable: string | null = null
      if (f.people !== undefined) {
        if (def.kind !== 'person') err(`${where}: people は人の欄だけに書けます`)
        else if (typeof f.people !== 'string' || !(f.people in people)) err(`${where}の people は people にある表の名前です`)
        else peopleTable = f.people
      } else if (def.kind === 'person') err(`${where}: 人の欄には people（外の番号 → メンバーの id の表）が要ります`)
      fields[fname] = { from: f.from, write, values, people: peopleTable }
    }
    const writtenFrom = Object.values(fields).filter(f => f.write).map(f => f.from)
    if (new Set(writtenFrom).size !== writtenFrom.length) err(`「${oname}」: 同じ外の項目に2つの欄から書き戻すことはできません`)
    for (const m of moneyPropertyProblems(oname, type, fields)) err(m)

    const links: Record<string, { fromAssociation: string }> = {}
    const interfaceLinks: string[] = []
    const rawLinks = o.links ?? {}
    if (!isYamlMap(rawLinks)) err(`「${oname}」の links は「つながりの名前: { from_association }」の形で書いてください`)
    else for (const [lname, l] of Object.entries(rawLinks)) {
      if (!type.links[lname]) { err(`「${oname}」の links の「${lname}」は型「${type.name}」のつながりではありません`); continue }
      if (!isYamlMap(l) || typeof l.from_association !== 'string' || !EXTERNAL_NAME_RE.test(l.from_association) || Object.keys(l).length !== 1) {
        err(`「${oname}」の links の「${lname}」は { from_association: 外の結びつきの名前 } の形で書いてください`)
        continue
      }
      if (type.links[lname].targetIsInterface === true) { interfaceLinks.push(lname); continue }
      links[lname] = { fromAssociation: l.from_association }
    }
    objects[oname] = {
      visibleToFolder, visibleToSaid: Object.prototype.hasOwnProperty.call(o, 'visible_to_folder'), import: importRule, fields, links,
      ...(interfaceLinks.length > 0 ? { interfaceLinks } : {}),
    }
  }

  const closingStages: string[] = []
  if (raw.closing_stages !== undefined) {
    const list = strList(raw.closing_stages)
    const stageOptions = new Set(Object.values(types).flatMap(t => t.fields.stage?.options ?? []))
    if (!list || !list.every(v => stageOptions.has(v))) err(`closing_stages は段階（stage）の選択肢の並びです（受注・失注になる段階）`)
    else closingStages.push(...list)
  }

  const createOps = Object.entries(manifest.operations).filter(([, op]) => op.kind === 'create')
  const policy: Record<string, FieldPolicy> = {}
  const rawPolicy = raw.policy ?? {}
  if (!isYamlMap(rawPolicy)) err('policy は「欄の名前: auto / prior / off」の形で書いてください')
  else for (const [f, p] of Object.entries(rawPolicy)) {
    if (!FIELD_POLICIES.includes(p as FieldPolicy)) { err(`policy の「${f}」は auto / prior / off です`); continue }
    const createOp = createOps.find(([n]) => n === f)?.[1]
    if (createOp) {
      if (p === 'auto' && asksFirst(createOp)) { err(`policy の「${f}」: この操作は「自動」にできません（必ず人が承認します）`); continue }
      policy[f] = p as FieldPolicy
      continue
    }
    // A closing field (stage) may be automatic only where the mapping says which of its values close the work.
    if (p === 'auto' && CLOSING_FIELDS.includes(f) && closingStages.length === 0) {
      err(`policy の「${f}」: 受注・失注になる段階（closing_stages）を書くまで、この欄は承認なし（auto）にできません`)
      continue
    }
    if (!Object.values(objects).some(o => o.fields[f])) { err(`policy の「${f}」は読み替え表にない欄です`); continue }
    if (p === 'auto' && Object.entries(objects).some(([on, o]) => o.fields[f] && moneyField(pkg, on, f))) {
      err(`policy の「${f}」: お金の欄（money: true）は「自動」にできません（書くときは必ず承認のお願いになります）`)
      continue
    }
    if (p === 'auto' && Object.entries(objects).some(([on, o]) => o.fields[f]?.write && priorFieldWriters(manifest, on).length > 0)) {
      err(`policy の「${f}」: 社外の人に届く操作やお金が動く操作で書かれる欄は「自動」にできません`)
      continue
    }
    policy[f] = p as FieldPolicy
  }

  const approvalBy: Record<string, ApproverSpec> = {}
  const rawApprovalBy = raw.approval_by ?? {}
  if (!isYamlMap(rawApprovalBy)) err(`approval_by は「欄の名前: ${APPROVER_RULES.join(' / ')}」の形で書いてください`)
  else for (const [f, who] of Object.entries(rawApprovalBy)) {
    if (!(APPROVER_RULES as readonly string[]).includes(who as string) && !isDeclaredRole(manifest.roles, who)) {
      err(`approval_by の「${f}」は ${APPROVER_RULES.join(' / ')} か、このプラグインの役割（role:<名前>）です`)
      continue
    }
    if (!createOps.some(([n]) => n === f) && !Object.values(objects).some(o => o.fields[f]?.write)) { err(`approval_by の「${f}」は、書き戻す欄か作る操作の名前です`); continue }
    approvalBy[f] = who as ApproverSpec
  }

  let unattended: PluginMapping['unattended']
  const rawUnattended = raw.unattended
  const unattendedFields = Array.isArray(rawUnattended) ? strList(rawUnattended) : null
  if (unattendedFields) {
    for (const f of unattendedFields) if (!Object.values(objects).some(o => Object.prototype.hasOwnProperty.call(o.fields, f))) err(`unattended の「${f}」は読み替え表にない欄です`)
    unattended = unattendedFields
  } else if (rawUnattended === 'auto_fields') unattended = 'auto-fields'
  else if (rawUnattended !== undefined && rawUnattended !== 'prepare') {
    err('unattended は prepare（人がいない回は準備まで。既定）か auto_fields（自動の欄は人がいない回も書く）か、人がいない回も書く欄の並び（[欄の名前, …]）です')
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: { objects, people, policy, approvalBy, closingStages, ...(unattended !== undefined ? { unattended } : {}) } }
}

/**
 * `mapping` as it is used while `isMember` says who is in the company now: a row naming anyone else stands for nobody.
 * The row stays (null) rather than going: a record the outside gives to someone who left is then in nobody's charge,
 * instead of staying with whoever had it before.
 */
export function withoutLeavers(mapping: PluginMapping, isMember: (id: string) => boolean): PluginMapping {
  return {
    ...mapping,
    people: Object.fromEntries(Object.entries(mapping.people).map(([table, rows]) =>
      [table, Object.fromEntries(Object.entries(rows).map(([ext, member]) => [ext, member !== null && isMember(member) ? member : null]))])),
  }
}

/** Top-level mapping keys that are not objects. */
export const MAPPING_SECTIONS: readonly string[] = ['people', 'policy', 'approval_by', 'closing_stages', 'unattended']

/** One outside property as its system lists it (HubSpot `GET …/properties/deals`). */
export interface ExternalPropertyInfo {
  name: string
  /** The system will not take a written value (read-only or computed). */
  readOnly: boolean
  /** Allowed values of an enumeration; null for free values. */
  options: string[] | null
}

/**
 * The mapping against the outside system's real property list (「HubSpot に
 * 聞いて確かめる」): unknown properties and values are errors, writing a
 * read-only property is an error, writing one the system sets by itself is a
 * warning.
 */
export function checkMappingAgainstProperties(
  manifest: PluginManifest,
  mapping: PluginMapping,
  objectName: string,
  properties: readonly ExternalPropertyInfo[],
): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const byName = new Map(properties.map(p => [p.name, p]))
  const auto = new Set(manifest.objects[objectName]?.autoProperties ?? [])
  for (const [field, rule] of Object.entries(mapping.objects[objectName]?.fields ?? {})) {
    const p = byName.get(rule.from)
    if (!p) { errors.push(`欄「${field}」の項目「${rule.from}」は、つなぎ先にありません`); continue }
    if (rule.write && p.readOnly) errors.push(`欄「${field}」の項目「${rule.from}」は、つなぎ先で書き換えられない項目です（write: false にしてください）`)
    if (rule.write && auto.has(rule.from)) warnings.push(`欄「${field}」の項目「${rule.from}」は、つなぎ先が自動で決める項目です。書き込むと、その件だけ自動で決まらなくなります`)
    if (rule.values && p.options) {
      for (const ext of Object.keys(rule.values)) if (!p.options.includes(ext)) errors.push(`欄「${field}」の値「${ext}」は、つなぎ先の選択肢にありません`)
    }
  }
  return { errors, warnings }
}

/**
 * 全社 is a choice (records.md "全社 is a choice"): a mapping saved from now on names who sees each
 * object's records — `visible_to_folder: <folder>`, or `visible_to_folder: null` for the whole company,
 * written out. Left out it would quietly mean the whole company. Asked when a new mapping is saved only:
 * a mapping in force without it keeps working (and an older server reads `null` the same way).
 */
export function mappingPlaceProblems(mapping: Pick<PluginMapping, 'objects'>): string[] {
  return Object.entries(mapping.objects)
    .filter(([, o]) => !o.visibleToSaid)
    .map(([name]) => `「${name}」の visible_to_folder を書いてください（見せる部署のフォルダ。会社のみんなに見せるときは null と書きます）`)
}

/**
 * A link to an interface in a mapping (`interfaceLinks`): nothing fills it — the outside system's object is one type,
 * never "any type implementing it" — so a new mapping may not name one. One mapping in force keeps working (the link
 * is skipped; owner decision 2026-12-14).
 */
export function mappingInterfaceLinkProblems(mapping: Pick<PluginMapping, 'objects'>): string[] {
  return Object.entries(mapping.objects).flatMap(([name, o]) => (o.interfaceLinks ?? []).map(l =>
    `「${name}」の links の「${l}」は共通の型へのつながりです。取り込みでは埋められないので、外してください`))
}

/** Everything a mapping being saved or checked must say that one in force may lack (who sees its records, no link to an interface). */
export function newMappingProblems(mapping: Pick<PluginMapping, 'objects'>): string[] {
  return [...mappingPlaceProblems(mapping), ...mappingInterfaceLinkProblems(mapping)]
}
