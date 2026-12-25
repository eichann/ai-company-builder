/**
 * What a newer version of a plugin breaks for the people already using the older one, read from the two packages
 * alone (`acb-kit upgrade-test` runs it before any server starts).
 *
 * The types are compared by the core's own rule (`compareTypeDefinitions`: what the server refuses at the version
 * change). It does not look inside an action that stays, so that part is compared here, each finding naming the
 * action: an argument removed or a required one added (going back to the old version does not take the type back, so the
 * old way of calling stops working on both versions), a call that would now give nothing, a note that became required, a
 * plugin operation removed. An argument that may no longer be left out is the core's to name.
 *
 * Narrowed `who` / `from` / `via`, or another `to`, may be meant: said (`notes`), never a stop. So is a state that
 * becomes the AI's turn (one action only the AI may do, starting there, is enough): the records the company already has
 * in it are the AI's at the change, and those of a request type (`work`) leave the 「あなたの番」 they were on. So is a
 * rule of a type (`rules`) that is gone or asks for less; and fewer who may make a record (`create_who`), or a
 * `unique` key added or changed (the server then refuses the version while the company's records share one).
 */
import { aiTurnStates, compareTypeDefinitions, givesNothing, implementsInterface, loosenedRules, mayLeaveOut, viaOf, type ActionDef, type ActionVia, type PluginManifest, type TypeDefinition } from './contract'

export interface VersionPackage { manifest: PluginManifest; types: Record<string, TypeDefinition> }
export interface VersionComparison {
  /** Stops the change: people or screens of the old version could no longer do what they did. */
  breaking: string[]
  /** Someone can do less, or lands elsewhere, than before: for the FDE to confirm it is meant. */
  notes: string[]
}

const missing = (before: readonly string[], after: readonly string[]) => before.filter(x => !after.includes(x))

function narrowed(where: string, before: { who: string[]; via?: ActionVia[] }, after: { who: string[]; via?: ActionVia[] }): string[] {
  const who = missing(before.who, after.who)
  const via = missing(viaOf(before), viaOf(after))
  return [
    ...(who.length ? [`${where}: できる人から ${who.join('、')} が外れます`] : []),
    ...(via.length ? [`${where}: 呼べる所から ${via.join('、')} が外れます`] : []),
  ]
}

function compareAction(where: string, before: ActionDef, after: ActionDef): VersionComparison {
  const breaking: string[] = []
  for (const arg of missing(Object.keys(before.args), Object.keys(after.args))) {
    breaking.push(`${where}: 引数「${arg}」を消しています。前の画面や AI はこの引数を渡してきます`)
  }
  for (const link of missing(before.links ?? [], after.links ?? [])) {
    breaking.push(`${where}: 決められるつながりから「${link}」を消しています。前の画面や AI はこのつながりを渡してきます`)
  }
  for (const arg of missing(Object.keys(after.args), Object.keys(before.args))) {
    if (mayLeaveOut(after, arg)) continue
    breaking.push(`${where}: 必須の引数「${arg}」を足しています。前からのやり方では断られます（前の版に戻しても型は戻りません）。optional に書いて省けるようにするか、新しい操作を別に作ってください`)
  }
  // The least the old version's callers give: its required arguments. Too little once the action no longer moves the record.
  const least = Object.fromEntries(Object.keys(before.args).filter(a => !mayLeaveOut(before, a)).map(a => [a, true]))
  if (givesNothing(after, least) && !givesNothing(before, least)) {
    breaking.push(`${where}: 引数を渡さない呼び方が断られるようになります（状態を変えず、省ける引数だけの操作は、1つは渡すことが要ります）。新しい操作を別に作ってください`)
  }
  if (after.note === 'required' && before.note !== 'required') {
    breaking.push(`${where}: メモ（note）を必須にしています。前からのやり方（メモなし）では断られます`)
  }
  const notes = narrowed(where, before, after)
  // `from: null` is any state.
  const from = after.from === null ? [] : before.from === null ? ['（どの状態からでも）'] : missing(before.from, after.from)
  if (from.length) notes.push(`${where}: 始められる状態から ${from.join('、')} が外れます`)
  if (before.to !== after.to) notes.push(`${where}: 行き先の状態が ${before.to ?? '（変わらない）'} から ${after.to ?? '（変わらない）'} に変わります`)
  return { breaking, notes }
}

/** States of the old version where a person's turn was waiting and, in the new one, the AI's is (the core's own reading). */
function newAiTurns(name: string, before: TypeDefinition, after: TypeDefinition): string[] {
  const noTurn = new Set([...before.final, ...(before.proposalStates ?? []), ...aiTurnStates(before)])
  // Only a request type's records are on somebody's 「あなたの番」 (the server's `waitingFor`).
  const leaves = implementsInterface(before, 'work') ? '。いまその状態で、だれかの「あなたの番」に出ている記録は、入れ替えた時にそこから消えます' : ''
  const labelled = (s: string) => (before.stateLabels?.[s] ? `${s}（${before.stateLabels[s]}）` : s)
  return [...aiTurnStates(after)].filter(s => before.states.includes(s) && !noTurn.has(s)).map(s => {
    const by = Object.entries(after.actions).filter(([, a]) => aiTurnStates({ ...after, actions: { only: a } }).has(s)).map(([n]) => n)
    return `型「${name}」の状態「${labelled(s)}」が、新しく「AI の番」になります（AI だけの操作 ${by.join('、')} が、そこから始められるため）${leaves}`
  })
}

/** `create_who` narrowed and `unique` keys added or changed (shared/core/type-create.ts): may be meant, said. */
function createAndUnique(name: string, before: TypeDefinition, after: TypeDefinition): string[] {
  const out: string[] = []
  if (after.createWho) {
    const was = before.createWho ?? null
    const gone = was === null ? null : missing(was, after.createWho)
    if (gone === null) out.push(`型「${name}」: 作れる人を ${after.createWho.join('、')} だけにします（前はその記録を見られる人ならだれでも作れました）`)
    else if (gone.length) out.push(`型「${name}」: 作れる人から ${gone.join('、')} が外れます`)
  }
  for (const [key, k] of Object.entries(after.unique ?? {})) {
    const was = before.unique?.[key]
    if (was && JSON.stringify(was.fields) === JSON.stringify(k.fields)) continue
    out.push(`型「${name}」: 「${k.fields.join('×')}」が同じ記録は1つだけ（${key}）${was ? 'に変わります' : 'になります'}。会社の記録に重なりがあると、サーバーはこの版を断ります（運用担当の rule-check で確かめられます）`)
  }
  return out
}

/** The same but for what it says: when it passes and who is told stay as they were. */
const sameButWords = (a: object, b: object) => JSON.stringify({ ...a, say: '' }) === JSON.stringify({ ...b, say: '' })

/** `waits` added, changed or dropped (shared/core/type-waits.ts): nothing breaks, but who is told changes at once. */
function waitsChanged(name: string, before: TypeDefinition, after: TypeDefinition): string[] {
  const was = before.waits ?? {}
  const now = after.waits ?? {}
  return [
    ...missing(Object.keys(was), Object.keys(now)).map(w => `型「${name}」: 待ち「${w}」がなくなります。いま待っている記録も、時間がたっても知らせません`),
    ...Object.keys(now).filter(w => !was[w] || !sameButWords(was[w], now[w]))
      .map(w => `型「${name}」: 待ち「${w}」${was[w] ? 'が変わります' : 'が増えます'}。いまその状態の記録も数えます。入れた時点でもう時間が過ぎている物は、1件ずつでなく、何件あるかを1人に1回だけ知らせます`),
  ]
}

export function compareVersions(before: VersionPackage, after: VersionPackage): VersionComparison {
  const out: VersionComparison = { breaking: [], notes: [] }
  const add = (c: VersionComparison) => { out.breaking.push(...c.breaking); out.notes.push(...c.notes) }
  for (const [name, type] of Object.entries(before.types)) {
    const next = after.types[name]
    if (!next) { out.breaking.push(`型「${name}」がなくなっています`); continue }
    const change = compareTypeDefinitions(type, next)
    out.breaking.push(...change.breaking.map(b => `型「${name}」: ${b}`))
    if (change.versionProblem) out.breaking.push(`型「${name}」: ${change.versionProblem}`)
    out.notes.push(...newAiTurns(name, type, next))
    for (const l of loosenedRules(type, next)) {
      out.notes.push(`型「${name}」の決まり「${l.rule}」${l.gone ? 'がなくなり、守りが弱くなります（前は断られた物が通ります）' : 'が変わり、守りが弱くなることがあります（前は断られた物が通らないか、確かめてください）'}`)
    }
    out.notes.push(...createAndUnique(name, type, next), ...waitsChanged(name, type, next))
    for (const [action, def] of Object.entries(type.actions)) {
      const same = next.actions[action]
      if (same) add(compareAction(`型「${name}」の操作「${action}」`, def, same))
    }
  }
  const nextOperations = after.manifest.uses?.operations ?? {}
  for (const [name, use] of Object.entries(before.manifest.uses?.operations ?? {})) {
    const next = nextOperations[name]
    const where = `つなぎ先への操作「${name}」`
    if (!next) { out.breaking.push(`${where}がなくなっています`); continue }
    if (next.note === 'required' && use.note !== 'required') out.breaking.push(`${where}: メモ（note）を必須にしています。前からのやり方（メモなし）では断られます`)
    out.notes.push(...narrowed(where, use, next))
  }
  for (const role of missing(Object.keys(before.manifest.roles), Object.keys(after.manifest.roles))) out.breaking.push(`役割「${role}」がなくなっています`)
  return out
}
