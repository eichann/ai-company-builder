/**
 * The test company's fixture: the plugin's sample company (`<id>.sample.json`: people, roles, records) plus its
 * `real` section, what a real server needs beyond the fake bridge:
 *
 * ```json
 * "real": {
 *   "connector": "connectors/sample-hub@0.1.0",            // the connector's package folder, from the fixture's folder
 *   "audience": ["u-tamura", "u-ogawa"],                    // 「見られる人」: who sees the plugin's records (absent: everyone)
 *   "outsidePeople": { "owners": { "75123001": "u-tamura" } }, // the mapping's people tables: outside id → person
 *   "mapping": "company-mapping.yaml"                       // the company's own 読み替え表, from the fixture's folder (absent: the plugin's recommended one)
 * }
 * ```
 *
 * The outside service starts with the sample's records written back through the plugin's recommended mapping
 * (`mapping.yaml`), so the records are made by the server's own import, as in a company. One source of the data:
 * the records in the sample; the outside copy is derived from them. A record of a type no outside object is bound to
 * (`objects` in plugin.yaml) is made in ACB, after them.
 *
 * A plugin whose records live in ACB only (no `uses`, no connector) needs no `real` section at all: there is no outside
 * service, and its records are made through the server's own create route, as a person makes them (world.ts).
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseYamlLite, type FieldKind, type PluginManifest, type TypeDefinition } from '../contract'
import { loadSampleData, type SampleData, type SampleRecord } from '../sample-data'

export interface RealSection {
  /** Absent for a plugin whose records live in ACB only. */
  connector?: string
  audience?: string[]
  /** The company's own mapping, a file beside the fixture. */
  mapping?: string
  outsidePeople?: Record<string, Record<string, string>>
}

export interface Fixture {
  data: SampleData & { real: RealSection }
  /** The connector's package folder (absolute); null when the fixture names none (a plugin in ACB only). */
  connectorDir: string | null
  /** The company's own mapping (`real.mapping`); null: it uses the plugin's recommended one. */
  mappingText: string | null
}

/**
 * The mark of a company's starting values: what the sample says, in its order (which of two rows comes
 * first can decide a value), and the company's own mapping
 * beside it. Null when either cannot be read.
 */
export function startMark(path: string): string | null {
  try {
    const sample = JSON.parse(readFileSync(path, 'utf8')) as { real?: { mapping?: string } }
    const mapping = sample.real?.mapping === undefined ? null : readFileSync(join(dirname(path), sample.real.mapping), 'utf8')
    return `sha256:${createHash('sha256').update(JSON.stringify({ sample, mapping }), 'utf8').digest('hex')}`
  } catch { return null }
}
/** The sample companies a folder of cases names: the files beside it (`acceptance/` and `<id>.sample.json`). */
export const startsBeside = (casesDir: string) => (sample: string): string | null => startMark(join(dirname(resolve(casesDir)), sample))

export function loadFixture(path: string): Fixture {
  const data = loadSampleData(path) as SampleData & { real?: RealSection }
  const real: RealSection = data.real ?? {}
  const problems: string[] = []
  if (typeof real !== 'object' || real === null || Array.isArray(real)) throw new Error(`${path}: "real" の欄は { … } です`)
  if (real.connector !== undefined && (typeof real.connector !== 'string' || !/^(?:[A-Za-z0-9_.-]+\/)*[a-z][a-z0-9-]*@\d+\.\d+\.\d+$/.test(real.connector) || real.connector.split('/').includes('..'))) {
    problems.push('real.connector は見本データのフォルダから見たつなぎ先の版のフォルダ（例: connectors/sample-hub@0.1.0）です')
  }
  const people = new Set(data.people.map(p => p.id))
  if (real.audience !== undefined && (!Array.isArray(real.audience) || real.audience.length === 0)) problems.push('real.audience は人の id の並び（1人以上）です')
  for (const r of real.audience ?? []) if (!people.has(r)) problems.push(`real.audience の「${r}」は people にいません`)
  for (const [table, rows] of Object.entries(real.outsidePeople ?? {})) {
    for (const [outside, person] of Object.entries(rows)) {
      if (!/^\d{1,20}$/.test(outside)) problems.push(`real.outsidePeople.${table} の「${outside}」は外の id（数字）です`)
      if (!people.has(person)) problems.push(`real.outsidePeople.${table} の「${person}」は people にいません`)
    }
  }
  const connectorDir = typeof real.connector === 'string' ? resolve(dirname(path), real.connector) : null
  if (connectorDir && !existsSync(join(connectorDir, 'plugin.yaml'))) problems.push(`つなぎ先の包み ${real.connector} がありません`)
  let mappingText: string | null = null
  if (real.mapping !== undefined) {
    if (typeof real.mapping !== 'string' || !/^[A-Za-z0-9_.-]+\.yaml$/.test(real.mapping) || !existsSync(join(dirname(path), real.mapping))) problems.push('real.mapping は、見本データの隣に置いた読み替え表のファイル名（例: company-mapping.yaml）です')
    else mappingText = readFileSync(join(dirname(path), real.mapping), 'utf8')
  }
  if (problems.length) throw new Error([`${path}:`, ...problems.map(p => `- ${p}`)].join('\n'))
  return { data: { ...data, real } as Fixture['data'], connectorDir, mappingText }
}

/** The record types the plugin binds to an outside object: their records come in by the import, the others are made in ACB. */
export const importedTypesOf = (manifest: PluginManifest): Set<string> =>
  new Set(Object.values(manifest.uses?.objects ?? {}).flatMap(o => (o.recordType ? [o.recordType] : [])))

/**
 * The import's records are found again by type and title: two of one type with one title could not be told apart.
 * (A record made in ACB is made one by one and keeps its id, so two may share a title.)
 */
export function importedTitleProblems(fixture: Fixture, imported: Set<string>): string[] {
  const problems: string[] = []
  const titles = new Set<string>()
  for (const r of fixture.data.records.filter(x => imported.has(x.type))) {
    const key = `${r.type}\u0000${r.title}`
    if (titles.has(key)) problems.push(`${r.id}: 型「${r.type}」に同じ名前「${r.title}」の記録がもう一つあります（テスト会社では名前で見分けます）`)
    titles.add(key)
  }
  return problems
}

type Section = Record<string, unknown>
const isMap = (v: unknown): v is Section => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The practice HubSpot's starting data (its `Seed`), from the sample's records and the plugin's mapping. */
export interface SinkSeed {
  owners: Array<{ id: string; email: string; firstName: string; lastName: string; userId: number }>
  companies: Array<{ id: string; properties: Record<string, string> }>
  deals: Array<{ id: string; properties: Record<string, string>; companyIds: string[] }>
  contacts: []
  /** What the company's own outside service has beyond the default one: what the mapping names (`askedOf`). */
  company: { deals: { properties: AskedProperty[]; pipelines: string[] } }
}

type AskedProperty = { name: string; type: 'string' | 'number' | 'datetime' | 'date' | 'enumeration' | 'bool'; options?: string[] }
/** A field's kind → what holds it outside; a kind not here (a link…) is a text there. */
const OUTSIDE_TYPE: Partial<Record<FieldKind, AskedProperty['type']>> = { number: 'number', date: 'date', datetime: 'datetime', choice: 'enumeration', person: 'enumeration', boolean: 'bool' }

/**
 * The properties, choices and pipelines the mapping names, so the practice service has what the company's own has and no
 * mapping is written for practice alone. The choices are the mapping's words (`values`), a choice without them the type's own:
 * nothing else is taken there. The practice service decides which it can make (its own names stay as they are).
 */
function askedOf(section: Section | null, type: TypeDefinition | undefined, tables: Record<string, Record<string, string>>): SinkSeed['company']['deals'] {
  const asked = new Map<string, AskedProperty>()
  for (const [field, rule] of Object.entries(isMap(section?.fields) ? section.fields : {})) {
    if (!isMap(rule) || typeof rule.from !== 'string') continue
    const def = type?.fields[field]
    const options = isMap(rule.values) ? Object.keys(rule.values)
      : typeof rule.people === 'string' ? Object.keys(tables[rule.people] ?? {})
        : def?.kind === 'choice' ? [...(def.options ?? [])] : undefined
    const before = asked.get(rule.from)
    asked.set(rule.from, {
      name: rule.from, type: options || before?.options ? 'enumeration' : (def && OUTSIDE_TYPE[def.kind]) ?? 'string',
      ...(options || before?.options ? { options: [...new Set([...(before?.options ?? []), ...(options ?? [])])] } : {}),
    })
  }
  const lanes = isMap(section?.import) && Array.isArray(section.import.pipelines) ? section.import.pipelines : []
  return { properties: [...asked.values()], pipelines: lanes.map(String) }
}

/** Outside id of each sample record that went out (record id → outside id), and the seed. */
export function sinkSeed(fixture: Fixture, mappingText: string, objects: Record<string, string>, types: Record<string, TypeDefinition>): { seed: SinkSeed; outsideIds: Record<string, string> } {
  const parsed = parseYamlLite(mappingText)
  if (!parsed.ok) throw new Error(`mapping.yaml を読めません（${parsed.line} 行目）: ${parsed.error}`)
  const mapping = parsed.value as Section
  const { data } = fixture
  const tables = fixture.data.real.outsidePeople ?? {}
  const outsideIds: Record<string, string> = {}
  const name = (id: string) => data.people.find(p => p.id === id)?.name ?? id

  const owners: SinkSeed['owners'] = []
  for (const rows of Object.values(tables)) {
    for (const [outside, person] of Object.entries(rows)) {
      if (!owners.some(o => o.id === outside)) owners.push({ id: outside, email: `${person.toLowerCase()}@example.invalid`, firstName: name(person), lastName: '', userId: 9_000_000 + owners.length })
    }
  }

  /** ACB value → the outside property's value, through the field's rule (values, people) — the import's inverse. */
  const outsideValue = (rule: Section, v: unknown): string | null => {
    if (v === null || v === undefined) return null
    if (isMap(rule.values)) {
      const hit = Object.entries(rule.values).find(([, acb]) => acb === v)
      return hit ? hit[0] : null
    }
    if (typeof rule.people === 'string') {
      const hit = Object.entries(tables[rule.people] ?? {}).find(([, person]) => person === v)
      return hit ? hit[0] : null
    }
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return `${v}T00:00:00.000Z`
    return String(v)
  }
  const propertiesOf = (rec: SampleRecord, section: Section): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [field, rule] of Object.entries(isMap(section.fields) ? section.fields : {})) {
      if (!isMap(rule) || typeof rule.from !== 'string') continue
      const v = field === 'title' ? rec.title : rec.fields?.[field]
      const o = outsideValue(rule, v)
      if (o !== null) out[rule.from] = o
    }
    return out
  }

  // Only the objects the practice HubSpot knows: companies first (deals link to them).
  const recordsOf = (object: string) => {
    const type = objects[object]
    return type ? data.records.filter(r => r.type === type) : []
  }
  const companies: SinkSeed['companies'] = []
  const companySection = isMap(mapping.company) ? mapping.company : null
  if (companySection) {
    recordsOf('company').forEach((rec, i) => {
      const id = String(2_000_000_001 + i)
      outsideIds[rec.id] = id
      companies.push({ id, properties: propertiesOf(rec, companySection) })
    })
  }
  const deals: SinkSeed['deals'] = []
  const dealSection = isMap(mapping.deal) ? mapping.deal : null
  const asked = askedOf(dealSection, types[objects.deal ?? ''], tables)
  // A record that says no stage stands at the first one there is.
  const start = { pipeline: asked.pipelines[0] ?? 'default', dealstage: asked.properties.find(p => p.name === 'dealstage')?.options?.[0] ?? 'appointmentscheduled' }
  if (dealSection) {
    recordsOf('deal').forEach((rec, i) => {
      const id = String(1_000_000_001 + i)
      outsideIds[rec.id] = id
      const companyIds: string[] = []
      for (const [link, rule] of Object.entries(isMap(dealSection.links) ? dealSection.links : {})) {
        if (!isMap(rule) || rule.from_association !== 'companies') continue
        const target = rec.links?.[link]
        for (const t of target === undefined ? [] : Array.isArray(target) ? target : [target]) if (outsideIds[t]) companyIds.push(outsideIds[t])
      }
      deals.push({ id, properties: { ...start, ...propertiesOf(rec, dealSection) }, companyIds })
    })
  }
  return { seed: { owners, companies, deals, contacts: [], company: { deals: asked } }, outsideIds }
}

/** What the practice service had to make, as the note its runner reads (an older core's service says nothing of it). */
export function madeNotes(answer: unknown): string[] {
  const made = isMap(answer) && Array.isArray(answer.made) ? answer.made.map(String) : []
  return made.length === 0 ? [] : [`練習用のつなぎ先に、読み替え表に書いてある物を用意しました: ${made.join('、')}。会社のつなぎ先に同じ名前と選択肢があるかは、ここでは分かりません（名前の打ち間違いも通ります）。使い始める前に、管理者が管理画面の「確かめる」で見てください`]
}

/** The mapping text with the fixture's people tables, people named by their member ids in this company. */
export function mappingWithPeople(text: string, tables: Record<string, Record<string, string>>, userIdOf: (person: string) => string): string {
  if (Object.keys(tables).length === 0) return text
  if (/^people:/m.test(text)) throw new Error('mapping.yaml に people: があります。会社の人は見本データの real.outsidePeople に書いてください')
  const lines = ['people:']
  for (const [table, rows] of Object.entries(tables)) {
    lines.push(`  ${table}:`)
    for (const [outside, person] of Object.entries(rows)) lines.push(`    "${outside}": ${userIdOf(person)}`)
  }
  return `${text.replace(/\n*$/, '\n')}${lines.join('\n')}\n`
}

export const mappingOf = (pluginDir: string): string | null => {
  const p = join(pluginDir, 'mapping.yaml')
  return existsSync(p) ? readFileSync(p, 'utf8') : null
}
