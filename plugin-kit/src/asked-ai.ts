/**
 * `ai_on_request` on an action that is a person's to press: the member's AI may run it when they ask, and that switch is
 * on for everyone unless they turn it off, so a judgement or a hand-over would go through without a press. Said
 * as a warning, never a rule: a type may mean it (waived in writing, waivers.ts).
 *
 * The other way round, an action with none of those reasons and no `ai_on_request` is mentioned (info, one line a type,
 * `asked-ai-left-out`): the member asks their AI for it and is told no. The first plugin an AI made left the key out by
 * itself (2026-12-27).
 *
 * Reads only what the type declares. A money field (`money: true`) needs nothing here: no action may take one (the type
 * check refuses it). An amount kept in a plain `number` field is not seen: a field's name proves nothing.
 */
import type { Finding } from './checker'
import { reaches, type ActionDef, type TypeDefinition } from './contract'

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

/** Actions a person field may press on ACB's own screens, which that person's AI may not, for no reason the type gives. */
function leftOut(t: TypeDefinition): string[] {
  return Object.values(t.actions).flatMap(a => {
    const own = a.who.filter(w => t.fields[w]?.kind === 'person')
    return own.length > 0 && !a.aiOnRequest && !a.who.includes('ai') && reaches(a, { from: 'core', by: 'ai' }) && reasons(t, a, own).length === 0 ? [a.label] : []
  })
}

export function askedAiFindings(types: Record<string, TypeDefinition>): Finding[] {
  const quiet = Object.entries(types).flatMap(([tn, t]): Finding[] => {
    const labels = leftOut(t)
    return labels.length === 0 ? [] : [{
      rule: 'asked-ai-left-out', severity: 'info', where: `types/${tn}.md: actions`,
      message: `操作 ${labels.map(l => `「${l}」`).join('・')} は、本人が相談で頼んでも AI は押せません（ai_on_request がありません）。付けないのは、人が決めた事として残る答え・外へ送る・お金・承認だけです。どれでもなければ、who にある人の欄で ai_on_request: [欄の名前] を書いてください`,
    }]
  })
  return [...quiet, ...Object.entries(types).flatMap(([tn, t]) => Object.entries(t.actions).flatMap(([an, a]): Finding[] => {
    const own = a.aiOnRequest ?? []
    const why = own.length > 0 ? reasons(t, a, own) : []
    return why.length === 0 ? [] : [{
      rule: 'asked-ai-judges', severity: 'warning', where: `types/${tn}.md: ${an}`,
      message: `操作「${a.label}」は、本人が相談で頼むと AI が代わりに押せます（ai_on_request）。${why.join('。')}。人が自分で押す操作なら、ai_on_request を外してください`,
    }]
  }))]
}
