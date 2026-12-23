/**
 * An action that sets a field the mapping writes back (rule `not-written-back`). Such a field's truth is the outside
 * service (HubSpot…): the core never changes it in ACB alone (shared/core/outside-fields.ts, design 「確かめて1回押す」
 * §0) and refuses the action in a member's or the AI's hands. It is changed through the plugin's update operation
 * (`<plugin>__<operation>`, a step's AI with `plugin_operations`; on a screen, a save through the operation), and an
 * action only moves the state. Seen in a trial (2026-12-23): the AI set the deal's next step, ACB showed it, the
 * outside service kept the old value, and nothing said so.
 *
 * An error, so an FDE and the AI meet it while building and not a member at work; a warning for a version already in
 * use (`inUse`, `acb-kit check --in-use`): the running version must keep passing, and its next version fixes it.
 *
 * Only a field the mapping writes back (`write: true`) is named: a field ACB alone keeps is not a gap. Without a mapping
 * nothing is said (the company's own copy decides; the kit cannot see it).
 */
import type { Finding } from './checker'
import { parseYamlLite, type PluginManifest, type TypeDefinition } from './contract'

export function writtenBackFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>, mappingText: string | null, inUse = false): Finding[] {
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
  for (const [type, written] of writes) {
    const def = types[type]
    if (!def) continue
    for (const [action, a] of Object.entries(def.actions)) {
      const lost = Object.keys(a.args ?? {}).filter(f => written.has(f))
      if (lost.length === 0) continue
      const labels = lost.map(f => `「${def.fields[f]?.label ?? f}」`).join('・')
      out.push({
        rule: 'not-written-back', severity: inUse ? 'warning' : 'error', where: `types/${type}.md: actions.${action}`,
        message: `「${a.label}」は${labels}を変えますが、この欄はつなぎ先が正で、ACB だけでは変えられません（本体が断ります）。`
          + 'action の args からこの欄を外して状態を動かすだけにし、欄はつなぎ先の更新の操作で変えてください'
          + '（手順の AI は tools に plugin_operations、画面は操作を通した保存）。'
          + (inUse ? '使っている版なのでいまは確かめるだけです。次の版で直してください。' : ''),
      })
    }
  }
  return out
}
