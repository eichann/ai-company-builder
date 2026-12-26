/**
 * What one company's HubSpot has beyond the default one: the properties, choices, pipelines and stages its mapping names
 * (`Seed.company`; the plugin kit's test company writes it). Only what a company can really make there: a name HubSpot
 * keeps for itself (`hs_…`) or would not take stays unknown, and is refused as before. What is asked replaces the
 * default choices rather than adding to them, so a choice the company did not name is refused, as in its own HubSpot.
 */

/** Built-in deal properties (HubSpot's defaults the plugin uses) plus div's custom 受注確度. */
export interface PropertyDef {
  name: string
  label: string
  type: 'string' | 'number' | 'datetime' | 'date' | 'enumeration' | 'bool'
  fieldType: string
  groupName: string
  description: string
  options?: { label: string; value: string }[]
  calculated: boolean
  readOnlyValue: boolean
  hubspotDefined: boolean
  /** "Unique value" custom property (hasUniqueValue): one object per value, usable as idProperty. */
  unique?: boolean
}
export interface Stage { id: string; label: string; probability: string; isClosed: boolean }
export interface Pipeline { id: string; label: string; stages: readonly Stage[] }

/** Asked in the outside service's terms, by whoever read the mapping. `options`: the values it takes, when it takes only some. */
export interface AskedProperty { name: string; type: PropertyDef['type']; options?: string[] }
export interface AskedDeals { properties: AskedProperty[]; pipelines: string[] }

const FIELD_TYPE: Record<PropertyDef['type'], string> = { string: 'text', number: 'number', datetime: 'date', date: 'date', enumeration: 'select', bool: 'booleancheckbox' }
const BOOLS = [{ label: 'True', value: 'true' }, { label: 'False', value: 'false' }]
/** An internal name HubSpot lets a company give a property of its own. */
const OWN_NAME_RE = /^(?!hs_|hubspot_)[a-z][a-z0-9_]{0,99}$/

/** `made`: what was made or changed for this company, to be told to whoever runs it. */
export function companyDeals(defaults: { properties: readonly PropertyDef[]; pipeline: Pipeline }, asked: AskedDeals | undefined): { properties: PropertyDef[]; pipelines: Pipeline[]; made: string[] } {
  const made: string[] = []
  const properties = new Map(defaults.properties.map(p => [p.name, p]))
  let pipelines: Pipeline[] = [defaults.pipeline]
  if (!asked) return { properties: [...properties.values()], pipelines, made }

  for (const a of asked.properties) {
    if (a.name === 'dealstage' || a.name === 'pipeline') continue
    const known = properties.get(a.name)
    const options = a.type === 'bool' ? BOOLS : a.options?.map(value => ({ label: value, value }))
    // HubSpot's own, and one that takes all of what is asked, stay as they are.
    if (known && (known.hubspotDefined || known.type !== 'enumeration' || !options || options.every(o => known.options?.some(k => k.value === o.value)))) continue
    if (!known && !OWN_NAME_RE.test(a.name)) continue
    properties.set(a.name, { name: a.name, label: known?.label ?? a.name, type: a.type, fieldType: FIELD_TYPE[a.type], groupName: 'dealinformation', description: '', calculated: false, readOnlyValue: false, hubspotDefined: false, ...(options ? { options } : {}) })
    made.push(a.options ? `${a.name}（${a.options.join('・')}）` : a.name)
  }

  const stages = asked.properties.find(p => p.name === 'dealstage')?.options ?? []
  const has = (p: Pipeline) => stages.every(id => p.stages.some(s => s.id === id))
  // Nor does it say which pipeline a stage is of: with several, each has them all.
  // Which stage is won or lost the mapping does not say: a stage it names is an open one, except HubSpot's own two.
  const own = (id: string): Pipeline => ({
    id, label: id, stages: stages.length === 0 ? defaults.pipeline.stages : stages.map(s => defaults.pipeline.stages.find(d => d.id === s) ?? { id: s, label: s, probability: '0.5', isClosed: false }),
  })
  const names = asked.pipelines.length > 0 ? asked.pipelines : [defaults.pipeline.id]
  for (const id of names) {
    if (id === defaults.pipeline.id ? has(defaults.pipeline) : pipelines.some(p => p.id === id)) continue
    pipelines = [...pipelines.filter(p => p.id !== id), own(id)]
    made.push(`流れ ${id}${stages.length > 0 ? `（段階: ${stages.join('・')}）` : ''}`)
  }
  const all = pipelines.flatMap(p => p.stages)
  properties.set('dealstage', { ...properties.get('dealstage')!, options: [...new Map(all.map(s => [s.id, { label: s.label, value: s.id }])).values()] })
  properties.set('pipeline', { ...properties.get('pipeline')!, options: pipelines.map(p => ({ label: p.label, value: p.id })) })
  return { properties: [...properties.values()], pipelines, made }
}

/** A day is midnight UTC (epoch milliseconds, or ISO 8601), a time any instant: what HubSpot takes for the two. */
export function dateRefused(type: 'date' | 'datetime', value: string): boolean {
  const t = /^-?\d+$/.test(value) ? Number(value) : /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2}))?$/.test(value) ? Date.parse(value) : NaN
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  // A day there is not (February 30th) would be read as the one after.
  if (day && new Date(Date.UTC(+day[1], +day[2] - 1, +day[3])).getUTCDate() !== +day[3]) return true
  return Number.isNaN(t) || (type === 'date' && t % 86_400_000 !== 0)
}
