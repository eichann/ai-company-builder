/**
 * A person's OK that reaches nobody: an action into a state only a role can move on, handing the turn to no one (a role
 * alone puts the record on nobody's 「あなたの番」), and `approval: prior` on a type's action, which makes no approval request.
 */
import type { Finding } from './checker'
import { roleOfWho, type ActionDef, type PluginManifest, type TypeDefinition } from './contract'

const starts = (t: TypeDefinition, a: ActionDef): string[] => a.from ?? t.states.filter(s => !t.final.includes(s))

/**
 * Does `into` leave the work waiting for someone else's role? Those who run it can, from there, only go where they
 * could have gone without it (take it back, stop it), and another role's action goes further (even to where a smaller case goes without an OK).
 */
export function waitsForRole(t: TypeDefinition, into: ActionDef): string | null {
  const state = into.to
  if (state === null || t.final.includes(state)) return null
  const actions = Object.values(t.actions)
  const others = (a: ActionDef) => a.who.some(w => roleOfWho(w) !== null) && a.who.every(w => (roleOfWho(w) !== null || w === 'admin') && !into.who.includes(w))
  const before = starts(t, into).filter(s => s !== state)
  const already = new Set([state, ...before, ...actions.filter(a => a !== into && a.to !== null && !others(a) && starts(t, a).some(s => before.includes(s))).map(a => a.to as string)])
  const here = actions.filter(a => a.to !== null && a.to !== state && starts(t, a).includes(state))
  if (here.some(a => !others(a) && !already.has(a.to as string))) return null
  const byRole = here.find(a => others(a) && !before.includes(a.to as string))
  if (!byRole) return null
  return byRole.who.map(roleOfWho).find(r => r !== null) ?? null
}

export function waitingFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>): Finding[] {
  const out: Finding[] = []
  for (const [tn, t] of Object.entries(types)) {
    for (const [an, a] of Object.entries(t.actions)) {
      const role = a.handTo ? null : waitsForRole(t, a)
      if (role) {
        const label = Object.prototype.hasOwnProperty.call(manifest.roles, role) ? manifest.roles[role].label : role
        out.push({
          rule: 'waits-unannounced', severity: 'warning', where: `types/${tn}.md: ${an}`,
          message: `操作「${a.label}」のあと、役割「${label}」の人が動かすまで仕事は待ちますが、その人の「あなたの番」に出ません。`
            + `その人を入れる欄（kind: person）を作り、この操作に hand_to でその欄を書いてください${t.implements.includes('work') ? '' : '（型に implements: [work] と next_actor の欄も要ります）'}`,
        })
      }
      if (a.approval === 'prior') {
        out.push({
          rule: 'prior-on-action', severity: 'warning', where: `types/${tn}.md: ${an}`,
          message: `操作「${a.label}」の approval: prior では、承認のお願いは出ません。人の OK が要るなら、OK を待つ状態と、役割の人だけが押せる操作で作ってください`,
        })
      }
    }
  }
  return out
}
