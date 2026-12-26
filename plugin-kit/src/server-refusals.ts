/**
 * `parent-audience`: a declaration the server refuses every time, said at `check` instead of at the first record in a
 * test company (an FDE's first plugin met it there, 2026-12-27). A type following (`place_follows`) a parent whose type
 * says who reads it (`audience`): the server links no record to such a parent, whoever makes it and whatever audience
 * the child says.
 *
 * The server judges stored rows (record-engine/audience.ts), so its rule is said again here over the declarations;
 * tests/server-refusals.test.ts asks both and fails when they part. Not seen: a parent named by an interface
 * (`interface: bundle`): which type it is, is known only when it is linked.
 */
import type { Finding } from './checker'
import type { PluginManifest, TypeDefinition } from './contract'

export function serverRefusalFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>): Finding[] {
  // What an outside tool brings in is linked by the import, which does not ask this.
  const imported = new Set(Object.values(manifest.uses?.objects ?? {}).map(o => o.recordType))
  return Object.entries(types).flatMap(([name, t]): Finding[] => {
    const link = t.placeFollows === undefined ? undefined : t.links[t.placeFollows]
    const parent = link && !link.targetIsInterface && Object.prototype.hasOwnProperty.call(types, link.target) ? types[link.target] : undefined
    if (!link || !parent?.audience || imported.has(name)) return []
    return [{
      rule: 'parent-audience', severity: 'error', where: `types/${name}.md: place_follows`,
      message: `つながり「${link.label}」の相手「${parent.label}」には見られる人（audience）が書いてあるので、「${t.label}」はどれにもつなげません。両方に同じ audience を書いても、サーバーが断ります（WIDER_THAN_BUNDLE）。直し方は次のどちらかです。①「${parent.label}」の audience をやめ、見られる人は会社の設定（管理画面の「見られる人」）で決める ②place_follows をやめてふつうのつながりにし、「${t.label}」にも audience を書く`,
    }]
  })
}
