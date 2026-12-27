/**
 * A type's `rules` as the kit shows them: which records of the sample company do not meet one today (said before a
 * rule is added: nothing is refused for them, until someone changes what the rule speaks of), a rule no action
 * lets anyone meet, and a `who_unless` whose field may still be empty where the action is pressed.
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

/**
 * `who_unless` holds an action back only while its field has the value named: an empty field holds nothing back. The
 * fields that may still be empty in a state the action is pressed from, by the type's own actions: from where a record
 * may start (a value given as it is made is not counted on), a field stops being empty only past an action that asks for
 * it. Told, not stopped: 「返事が来た」 being empty may well mean that the action is free.
 */
export function emptyGuards(t: TypeDefinition): Array<{ action: string; field: string; states: string[] }> {
  const actions = Object.values(t.actions)
  const from = (a: { from: string[] | null }) => a.from ?? t.states.filter(s => !t.final.includes(s))
  const mayBeEmptyIn = (field: string): Set<string> => {
    const open = new Set([...(t.initial ? [t.initial] : []), ...(t.createStates ?? [])])
    for (let grew = true; grew;) {
      grew = false
      for (const a of actions) {
        const fills = Object.prototype.hasOwnProperty.call(a.args, field) && !a.optional?.includes(field)
        if (a.to && !fills && !open.has(a.to) && from(a).some(s => open.has(s))) { open.add(a.to); grew = true }
      }
    }
    return open
  }
  return Object.entries(t.actions).flatMap(([action, a]) => {
    const fields = [...new Set(Object.values(a.whoUnless ?? {}).flatMap(c => Object.keys(c)))]
    return fields.flatMap(field => {
      const open = mayBeEmptyIn(field)
      const states = from(a).filter(s => open.has(s))
      return states.length > 0 ? [{ action, field, states }] : []
    })
  })
}
