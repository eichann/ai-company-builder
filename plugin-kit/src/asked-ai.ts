/**
 * `ai_on_request` on an action that is a person's to press: the member's AI may run it when they ask, and that switch is
 * on for everyone unless they turn it off, so a judgement or a hand-over would go through without a press. Said
 * as a warning, never a rule: a type may mean it (waived in writing, waivers.ts).
 *
 * Reads only what the type declares. A money field (`money: true`) needs nothing here: no action may take one (the type
 * check refuses it). An amount kept in a plain `number` field is not seen: a field's name proves nothing.
 */
import type { Finding } from './checker'
import type { ActionDef, TypeDefinition } from './contract'

/** Why a person should press it, in words; empty = nothing to say. */
function reasons(t: TypeDefinition, a: ActionDef, own: readonly string[]): string[] {
  const label = (field: string) => `「${t.fields[field]?.label ?? field}」`
  // Someone else for at least one of those who may ask: two fields that may ask are two people.
  const other = (field: string) => own.some(o => o !== field)
  const told = a.notify.filter(other)
  return [
    ...(a.decision ? ['判断として残る操作です（decision）'] : []),
    ...(a.approval === 'prior' ? ['あとで元に戻せない印が付いています（approval: prior）'] : []),
    ...(a.handTo !== null && other(a.handTo) ? [`${label(a.handTo)}の人に番が移ります（hand_to。ほかの人に移る時は、頼まれた AI は断られます）`] : []),
    ...(told.length > 0 ? [`${told.map(label).join('・')}の人に知らせが届きます（notify）`] : []),
  ]
}

export function askedAiFindings(types: Record<string, TypeDefinition>): Finding[] {
  return Object.entries(types).flatMap(([tn, t]) => Object.entries(t.actions).flatMap(([an, a]): Finding[] => {
    const own = a.aiOnRequest ?? []
    const why = own.length > 0 ? reasons(t, a, own) : []
    return why.length === 0 ? [] : [{
      rule: 'asked-ai-judges', severity: 'warning', where: `types/${tn}.md: ${an}`,
      message: `操作「${a.label}」は、本人が相談で頼むと AI が代わりに押せます（ai_on_request）。${why.join('。')}。人が自分で押す操作なら、ai_on_request を外してください`,
    }]
  }))
}
