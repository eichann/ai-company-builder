/**
 * What a step's AI changes in ACB that never reaches the outside service (rule `not-written-back`, info: the sample `acb-kit create` starts from has it too). A type's
 * action changes the record in ACB only; a field goes back to the outside service (HubSpot…) only through the plugin's
 * update operation (`<plugin>__<operation>`), which a step's AI has only with `plugin_operations` in its tools — and never
 * a step started by `when:` (no person is there, so it uses no key). Seen in a trial (2026-12-23): the AI set the deal's
 * next step, ACB showed it, the outside service kept the old value, and nothing said so.
 *
 * Only a field the mapping writes back (`write: true`) is named: a field ACB alone keeps is not a gap. Without a mapping
 * nothing is said (the company's own copy decides; the kit cannot see it).
 */
import type { Finding } from './checker'
import { parseYamlLite, reaches, type PluginManifest, type TypeDefinition } from './contract'

export function writtenBackFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>, mappingText: string | null): Finding[] {
  if (mappingText === null || !manifest.uses) return []
  // Read as written (the full check of the mapping needs the connector, which the kit does not hold here): only
  // `<object>: { fields: { <field>: { write: true } } }` matters.
  const yaml = parseYamlLite(mappingText)
  if (!yaml.ok || typeof yaml.value !== 'object' || yaml.value === null) return []
  const map = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null)
  // Record type → its fields the mapping writes back.
  const writes = new Map<string, Set<string>>()
  for (const [oname, o] of Object.entries(yaml.value as Record<string, unknown>)) {
    const type = manifest.uses.objects[oname]?.recordType
    const fields = map(map(o)?.fields)
    if (!type || !fields) continue
    const set = writes.get(type) ?? new Set<string>()
    for (const [f, m] of Object.entries(fields)) if (map(m)?.write === true) set.add(f)
    writes.set(type, set)
  }
  const out: Finding[] = []
  for (const [sname, step] of Object.entries(manifest.steps)) {
    if (step.start !== 'ai_turn' || !step.tools.includes('records')) continue
    const byWhen = step.for === undefined || step.for === null
    if (!byWhen && step.tools.includes('plugin_operations')) continue
    const pressed = step.actions ?? (step.for ? Object.keys(types[step.for.type]?.actions ?? {}).map(a => `${step.for!.type}.${a}`) : [])
    for (const a of pressed) {
      const [type, action] = a.split('.')
      const def = types[type]?.actions[action]
      // Only what this step's AI can press when no person is there (who: ai, via: run).
      if (!def || !def.who.includes('ai') || !reaches(def, { from: 'run', by: 'ai' })) continue
      const args = def.args ?? {}
      const lost = Object.keys(args).filter(f => writes.get(type)?.has(f))
      if (lost.length === 0) continue
      const labels = lost.map(f => `「${types[type].fields[f]?.label ?? f}」`).join('・')
      const label = types[type].actions[action].label
      out.push({
        rule: 'not-written-back', severity: 'info', where: `plugin.yaml: steps.${sname}`,
        message: `手順「${step.label}」の AI が「${label}」で変える${labels}は ACB の中だけで変わり、つなぎ先には書き戻されません（書き戻すのはつなぎ先の操作だけです）。`
          + (byWhen ? 'きっかけで動く手順は、つなぎ先の操作を使えません。書き戻しは、人が始める手順か画面で行ってください'
            : 'tools に plugin_operations を足し、手順書でつなぎ先の操作を使うように書いてください'),
      })
    }
  }
  return out
}
