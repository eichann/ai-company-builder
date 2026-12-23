/**
 * A type's `rules` as the kit shows them: which records of the sample company do not meet one today (said before a
 * rule is added: nothing is refused for them, until someone changes what the rule speaks of), and a rule no action
 * lets anyone meet.
 */
import { unmetRules, type PluginManifest, type TypeDefinition } from './contract'
import type { SampleData } from './sample-data'

export interface UnmetRecord { id: string; title: string; type: string; rule: string; missing: string[] }

/** The sample's records that do not meet a rule of `types`, one line per rule. */
export function unmetRecords(types: Record<string, TypeDefinition>, data: Pick<SampleData, 'records'>): UnmetRecord[] {
  return data.records.flatMap(r => {
    const t = Object.prototype.hasOwnProperty.call(types, r.type) ? types[r.type] : undefined
    if (!t) return []
    return unmetRules(t, r.fields ?? {}).map(b => ({ id: r.id, title: r.title, type: r.type, rule: b.rule, missing: b.missing.map(m => m.label) }))
  })
}

const SHOWN = 20
/** 「合っていない今の記録 N件」 and which they are; null when no type has rules. */
export function unmetLines(types: Record<string, TypeDefinition>, data: Pick<SampleData, 'records'>): string[] | null {
  if (!Object.values(types).some(t => t.rules)) return null
  const unmet = unmetRecords(types, data)
  const count = new Set(unmet.map(u => u.id)).size
  return [
    `決まり（rules）に合っていない今の記録 ${count}件（見本の会社で）${count > 0 ? '。このままでは断られません。決まりに関わる欄を変える時は、足りない欄があると断られることがあります' : ''}`,
    ...unmet.slice(0, SHOWN).map(u => `- 「${u.title}」（${u.id}）: 決まり「${u.rule}」に ${u.missing.join('・')} が足りません`),
    ...(unmet.length > SHOWN ? [`- ほか ${unmet.length - SHOWN} 件`] : []),
  ]
}

/** Fields a rule asks for that no action of the type sets: a person told to fill them would have no way to. */
export function unreachableNeeds(manifest: Pick<PluginManifest, 'uses'>, t: TypeDefinition): Array<{ rule: string; fields: string[] }> {
  // What an outside tool brings into this type may fill any field.
  if (Object.values(manifest.uses?.objects ?? {}).some(o => o.recordType === t.name)) return []
  const settable = new Set(Object.values(t.actions).flatMap(a => Object.keys(a.args)))
  return Object.entries(t.rules ?? {}).flatMap(([rule, r]) => {
    const fields = [...new Set(r.need.map(n => n.field))].filter(f => !settable.has(f))
    return fields.length > 0 ? [{ rule, fields }] : []
  })
}
