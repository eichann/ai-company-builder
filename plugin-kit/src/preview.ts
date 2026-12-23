/**
 * 「AI が次に誰に聞くか」の下見 (design 12-17 §6 ⑤): for every record of the sample company, whose turn it is,
 * what starts by itself, whom the AI hands the work to when it stops, who may do what, and what asks for an
 * approval — in the words a person reads. Computed from the declaration and the sample's people, so it shows
 * what the FDE wrote, not what a company will choose; the lines that depend on the core's later work say so.
 */
import { aiTurnStates, isMoneyField, type TypeDefinition } from './contract'
import { unmetLines } from './type-rules'
import { holdersOf, nameOf, type World } from './world'

const stateWord = (t: TypeDefinition, s: string) => (t.stateLabels?.[s] ? `${t.stateLabels[s]}（${s}）` : s)
const fromStates = (t: TypeDefinition, from: string[] | null): string[] => from ?? t.states.filter(s => !t.final.includes(s))

export function renderPreview(world: World): string {
  const { manifest, data } = world
  const lines: string[] = []
  const names = (ids: string[]) => (ids.length === 0 ? '（だれもいません）' : [...new Set(ids)].map(id => nameOf(data, id)).join('・'))
  // Each person once, however many entries name them (a role holder who is also an admin is one person).
  const whoWords = (who: string[], rec: Parameters<typeof holdersOf>[1]) => {
    const people = who.filter(w => w !== 'ai').flatMap(w => holdersOf(w, rec, data))
    const words = [...(people.length > 0 || !who.includes('ai') ? [names(people)] : []), ...(who.includes('ai') ? ['AI'] : [])]
    return words.join(' / ')
  }

  lines.push(`# ${manifest.label}（${manifest.id}@${manifest.version}）の下見`, '')
  lines.push(`見ている人: ${nameOf(data, data.viewer)}`)
  for (const [role, r] of Object.entries(manifest.roles)) lines.push(`役割「${r.label}」: ${names(data.roles?.[role] ?? [])}`)
  if (Object.keys(manifest.settings).length > 0) {
    lines.push('', '設定（会社の値。いまの本体はまだ読みません — 宣言どおりに効くのは本体の対応後です）:')
    for (const [name, s] of Object.entries(manifest.settings)) lines.push(`- ${s.label}: ${JSON.stringify(world.setting(name))}`)
  }
  const unmet = unmetLines(Object.fromEntries([...world.types].filter(([n]) => manifest.types.includes(n))), data)
  if (unmet) lines.push('', ...unmet)
  for (const rec of data.records) {
    const t = world.types.get(rec.type)
    if (!t || !manifest.types.includes(rec.type)) continue
    lines.push('', `## ${t.label}「${rec.title}」 — ${stateWord(t, rec.state)}`)
    if (Object.keys(t.actions).length === 0) { lines.push('流れのない型です（だれの番にもなりません）。'); continue }
    if (t.final.includes(rec.state)) {
      // Done, but not frozen: what may still change it (reopen, a correction allowed in the final state) and who may.
      const fixes = Object.values(t.actions).filter(a => (a.from ?? []).includes(rec.state) && a.who.some(w => w !== 'ai'))
      if (fixes.length === 0) { lines.push('終わっています。だれの番でもなく、ここから動かす・直す操作もありません。'); continue }
      lines.push('終わっています。だれの番でもありませんが、次の操作で動かす・直すことができます:')
      for (const a of fixes) {
        const what = a.to && a.to !== rec.state ? `→ ${stateWord(t, a.to)}` : '（状態は変わりません）'
        lines.push(`- 「${a.label}」${what}${a.note === 'required' ? '（ひとことメモが要ります）' : ''}${a.via?.includes('plugin') ? '' : '（本体の画面から）'}: ${whoWords(a.who, rec)}`)
      }
      continue
    }
    const here = Object.entries(t.actions).filter(([, a]) => fromStates(t, a.from).includes(rec.state))
    const steps = Object.values(manifest.steps).filter(s => s.for?.type === rec.type && s.for.state === rec.state)
    if (aiTurnStates(t).has(rec.state)) {
      const auto = steps.filter(s => s.start === 'ai_turn')
      lines.push(auto.length > 0
        ? `AI の番です。会社の PC の AI が自動で始めます: ${auto.map(s => `「${s.label}」（道具: ${s.tools.join(', ')}）`).join('、')}`
        : 'AI の番ですが、自動で始まる手順がありません（だれも動かしません）。')
      const toPeople = here.filter(([, a]) => a.who.some(w => w !== 'ai'))
      lines.push(toPeople.length > 0
        ? `AI が止まったとき・人に渡すとき: ${toPeople.map(([, a]) => `「${a.label}」→ ${whoWords(a.who.filter(w => w !== 'ai'), rec)}`).join('、')}`
        : 'AI が止まっても、人が引き取る操作がありません。')
    } else {
      const people = here.filter(([, a]) => a.who.some(w => w !== 'ai'))
      lines.push(people.length > 0 ? '次に動ける人:' : 'ここで人ができる操作はありません。')
      for (const [, a] of people) {
        const ask = a.note === 'required' ? '（ひとことメモが要ります）' : ''
        const screen = a.via?.includes('plugin') ? '' : '（本体の画面から）'
        lines.push(`- 「${a.label}」${ask}${screen}: ${whoWords(a.who, rec)}`)
      }
      for (const s of steps.filter(x => x.start === 'person')) lines.push(`- 人が始める手順「${s.label}」: AI と相談しながら進めます（道具: ${s.tools.join(', ')}）`)
    }
    const money = Object.keys(t.fields).filter(f => isMoneyField(t, f))
    for (const [op, use] of Object.entries(manifest.uses?.operations ?? {})) {
      const asks = money.length > 0 || use.movesMoney
      lines.push(`- つなぎ先の操作「${op}」: ${whoWords(use.who, rec)}${asks ? `。${money.length > 0 ? `お金の欄（${money.join(', ')}）を書くときは` : ''}承認のお願いになります（承認する人は会社の読み替え表の approval_by。既定は部署の管理役: ${names(holdersOf('dept_manager', rec, data))}）` : ''}${use.via?.includes('plugin') ? '' : '。画面からは頼めません'}`)
    }
  }
  return lines.join('\n')
}
