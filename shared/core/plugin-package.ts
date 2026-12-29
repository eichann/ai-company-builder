/**
 * A whole package (`validatePluginPackage`: the declaration with its type
 * files and the place of its mapping) and what runs for a business plugin
 * (`combineUse`: its use of one connector version, combined).
 */
import { BROWSER_RESULT_LABELS } from './browser-result'
import { coreTypeDefinitions } from './core-types'
import {
  PLUGIN_ACTORS, PLUGIN_CONTRACT_V2, automaticForPerson, comparePluginVersions, isOutsideStep, isReplyStep, isSettledStep, priorFieldWriters, roleOfWho, STEP_MOVING_RESULTS,
  type OperationUse, type PluginCall, type PluginEvent, type PluginWork, type PluginManifest, type PluginStatePoint, type PluginStepOnResult, type PluginStepOpening, type PluginObject, type PluginOperation, type PluginPackage, type PluginParsed,
  type ReplyStep, type SettledStep, type SimilarRule,
} from './plugin-declaration'
import { MEETING_TYPE } from './minutes'
import { computeProblems } from './plugin-compute-declaration'
import { programProblems, programToolName } from './plugin-program-declaration'
import { sheetsProblems } from './plugin-sheets-declaration'
import { documentsProblems } from './plugin-documents-declaration'
import { handedTypes, handsProblems } from './plugin-hands-declaration'
import { parsePluginManifest } from './plugin-manifest'
import { MAPPING_SECTIONS, moneyPropertyProblems } from './plugin-mapping'
import { workContextProblems } from './plugin-work-context'
import type { PluginStepOutsideWhen } from './triggers'
import { answerBreaches, implementsInterface, isMoneyField, parseTypeFile, reaches, type TypeDefinition } from './record-types'
import { readOkBy } from './type-rules'
import { isYamlMap, parseYamlLite } from './yaml-lite'

/**
 * A whole package as found on the shelf: the declaration and the type files
 * it lists (exactly those; a business plugin only). A business plugin's
 * recommended mapping (`mapping.yaml`) is checked against the connector it is
 * used with (`combineUse`, then `parsePluginMapping`), so here only its place
 * is: a connector has none, nor does a business plugin without `connector`.
 */
export function validatePluginPackage(input: {
  manifest: string
  types: Record<string, string>
  mapping?: string | null
  /** Contract 2: `steps/<file>.md` → its text. */
  steps?: Record<string, string>
  /** Contract 2: the paths of the files under `ui/` (`ui/index.html`, `ui/app.js`…). */
  ui?: readonly string[]
  /** Contract 2: `functions/<file>.js` → its text (the 業務の関数 `compute` names). */
  functions?: Record<string, string>
  /** `programs/<file>.js` → its text (plugin-program-declaration.ts). */
  programs?: Record<string, string>
  /** The text of the `ui/` pages (`ui/quote.html` → its text), for the ones `documents` fills. */
  pages?: Record<string, string>
  /** Whether the reader holds a type's `rules` (`TypeParseOptions`); without it a type with rules is refused. */
  typeRules?: boolean
}): PluginParsed<PluginPackage> {
  const m = parsePluginManifest(input.manifest)
  if (!m.ok) return m
  const manifest = m.value
  const errors: string[] = []
  const stepFiles = Object.keys(input.steps ?? {})
  const uiFiles = input.ui ?? []
  if (manifest.contract < PLUGIN_CONTRACT_V2 || manifest.role === 'connector') {
    const why = manifest.role === 'connector' ? 'つなぎ先のプラグインには' : `contract: ${manifest.contract} の包みには`
    if (stepFiles.length > 0) errors.push(`${why}手順書（steps/）は置けません`)
    if (uiFiles.length > 0) errors.push(`${why}画面（ui/）は置けません`)
    if (Object.keys(input.functions ?? {}).length > 0) errors.push(`${why}業務の関数（functions/）は置けません`)
    if (Object.keys(input.programs ?? {}).length > 0) errors.push(`${why}プログラム（programs/）は置けません`)
  }
  if (manifest.role === 'connector') {
    if (Object.keys(input.types).length > 0) errors.push('つなぎ先のプラグインは型（types/）を持ちません。型は業務のプラグインが持ちます')
    if (input.mapping != null) errors.push('つなぎ先のプラグインに読み替え表（mapping.yaml）は置けません。読み替えは、つなぎ先を使う業務のプラグインが持ちます')
    return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { manifest, types: {} } }
  }
  const owned: Record<string, TypeDefinition> = {}
  for (const name of Object.keys(input.types)) {
    if (!manifest.types.includes(name)) errors.push(`types/${name}.md は宣言の types にありません`)
  }
  for (const name of manifest.types) {
    const text = input.types[name]
    if (text === undefined) { errors.push(`型「${name}」のファイル types/${name}.md がありません`); continue }
    const t = parseTypeFile(name, text, { rules: input.typeRules })
    if (!t.ok) errors.push(...t.errors.map(e => `types/${name}.md: ${e}`))
    else if (t.definition.storage !== 'server') errors.push(`型「${name}」: 取り込んだ記録はファイルを作らないため、storage は server です`)
    else owned[name] = t.definition
  }
  if (input.mapping != null && !manifest.uses) errors.push('つなぎ先を使わない業務のプラグイン（connector のないもの）に読み替え表（mapping.yaml）は置けません')
  if (errors.length === 0) {
    const allFields = new Set(Object.values(owned).flatMap(t => Object.keys(t.fields)))
    for (const [f, p] of Object.entries(manifest.fieldPolicyDefaults)) {
      if (!allFields.has(f)) errors.push(`field_policy_defaults の「${f}」は、どの型の欄でもありません`)
      // A money field asks first whichever operation writes it (plugins.md "Money"): `auto` cannot be written.
      else if (automaticForPerson(p) && Object.values(owned).some(t => isMoneyField(t, f))) errors.push(`field_policy_defaults の「${f}」: お金の欄（money: true）は「自動」にできません（書くときは必ず承認のお願いになります）`)
    }
    for (const [opname, use] of Object.entries(manifest.uses?.operations ?? {})) {
      const persons = new Set(Object.values(owned).flatMap(t => Object.entries(t.fields).filter(([, f]) => f.kind === 'person').map(([n]) => n)))
      for (const w of use.who) {
        if (!persons.has(w) && !(PLUGIN_ACTORS as readonly string[]).includes(w) && !declaredRole(manifest, w)) errors.push(`操作「${opname}」の who「${w}」は人の欄でも ${PLUGIN_ACTORS.join(' / ')} でもありません`)
      }
    }
    // A type's `role:<name>` (plan C3) names a role this plugin declares (contract 2 only: contract 1 declares none).
    for (const [tname, t] of Object.entries(owned)) {
      for (const [aname, a] of Object.entries(t.actions)) {
        for (const w of a.who) {
          if (roleOfWho(w) !== null && !declaredRole(manifest, w)) errors.push(`型「${tname}」の操作「${aname}」の who「${w}」は、このプラグインの roles にない役割です`)
        }
      }
      for (const w of t.createWho ?? []) {
        if (roleOfWho(w) !== null && !declaredRole(manifest, w)) errors.push(`型「${tname}」の create_who「${w}」は、このプラグインの roles にない役割です`)
      }
      for (const a of t.audience ?? []) {
        if (a.type === 'role' && !declaredRole(manifest, `role:${a.id}`)) errors.push(`型「${tname}」の audience の役割「${a.id}」は、このプラグインの roles にない役割です`)
      }
      for (const [rname, r] of Object.entries(t.rules ?? {})) {
        const okWho = r.okBy === undefined ? undefined : readOkBy(r.okBy).who
        if (okWho?.startsWith('role:') && !declaredRole(manifest, okWho)) errors.push(`型「${tname}」の決まり「${rname}」の ok_by「${r.okBy}」は、このプラグインの roles にない役割です`)
      }
    }
    errors.push(...flowProblems(manifest, owned, stepFiles, uiFiles), ...useProblems(manifest, owned), ...handsProblems(manifest.hands, owned, manifest.uses))
    // The types a 業務の関数 reads are those handed to the screens (every type of the plugin when `hands.bridge` is not written).
    const bridgeTypes = manifest.hands?.bridge !== undefined ? new Set(handedTypes(manifest, 'bridge').keys()) : null
    errors.push(...computeProblems(manifest.compute, manifest.ui?.bridge ?? null, manifest.types, bridgeTypes, input.functions ?? {}))
    errors.push(...programProblems(manifest.programs, input.programs ?? {}))
    for (const name of Object.keys(manifest.programs ?? {})) if (programToolName(manifest.id, name) === null) errors.push(`プログラム「${name}」: プラグインの id と合わせて長すぎて、AI の道具にできません（短くしてください）`)
    errors.push(...sheetsProblems(manifest.sheets, owned))
    errors.push(...documentsProblems(manifest.documents, manifest.ui?.bridge ?? null, owned, handedTypes(manifest, 'bridge'), manifest.compute ?? {}, input.pages ?? {}))
    if (input.mapping != null) errors.push(...mappingMoneyProblems(manifest, owned, input.mapping))
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { manifest, types: owned, ...(Object.keys(input.functions ?? {}).length > 0 ? { functions: { ...input.functions } } : {}), ...(manifest.documents ? { templates: Object.fromEntries(Object.values(manifest.documents).map(d => [d.template, input.pages![d.template]])) } : {}) } }
}

/**
 * The one mapping rule a package can be checked against without its connector (#1268): no field that is not money
 * on the outside property a money field reads (`moneyPropertyProblems`). The whole mapping is checked
 * against the combined use (`parsePluginMapping`); one that does not read is left to that check.
 */
function mappingMoneyProblems(manifest: PluginManifest, owned: Record<string, TypeDefinition>, text: string): string[] {
  const yaml = parseYamlLite(text)
  if (!yaml.ok || !isYamlMap(yaml.value)) return []
  const errors: string[] = []
  for (const [oname, o] of Object.entries(yaml.value)) {
    const recordType = MAPPING_SECTIONS.includes(oname) ? null : manifest.uses?.objects[oname]?.recordType ?? null
    const type = recordType !== null && Object.prototype.hasOwnProperty.call(owned, recordType) ? owned[recordType] : undefined
    if (!type || !isYamlMap(o) || !isYamlMap(o.fields)) continue
    const fields = Object.fromEntries(Object.entries(o.fields).flatMap(([f, r]) => isYamlMap(r) && typeof r.from === 'string' ? [[f, { from: r.from }]] : []))
    errors.push(...moneyPropertyProblems(oname, type, fields))
  }
  return errors
}

/** `role:<name>` naming a role the business plugin declares (contract 2). */
function declaredRole(manifest: Pick<PluginManifest, 'roles'>, who: string): boolean {
  const role = roleOfWho(who)
  return role !== null && Object.prototype.hasOwnProperty.call(manifest.roles, role)
}

/**
 * Contract 3's checks of a business plugin's use that need its roles and types:
 * a call's `role:<name>` is declared; an event's `type` is the plugin's or a
 * core type, `match` one of its fields and `action` one of its actions.
 */
function useProblems(manifest: PluginManifest, owned: Record<string, TypeDefinition>): string[] {
  const errors: string[] = []
  for (const [name, use] of Object.entries(manifest.uses?.calls ?? {})) {
    for (const w of use.who) if (roleOfWho(w) !== null && !declaredRole(manifest, w)) errors.push(`呼び出し「${name}」の who「${w}」は、このプラグインの roles にない役割です`)
  }
  const core = Object.fromEntries(coreTypeDefinitions().map(t => [t.name, t]))
  for (const [name, use] of Object.entries(manifest.uses?.events ?? {})) {
    const t = Object.prototype.hasOwnProperty.call(owned, use.type) ? owned[use.type] : Object.prototype.hasOwnProperty.call(core, use.type) ? core[use.type] : undefined
    if (!t) { errors.push(`知らせ「${name}」: 型「${use.type}」は、このプラグインの types にも本体の型にもありません`); continue }
    if (!Object.prototype.hasOwnProperty.call(t.fields, use.match)) errors.push(`知らせ「${name}」の match「${use.match}」は型「${use.type}」の欄ではありません`)
    if (!Object.prototype.hasOwnProperty.call(t.actions, use.action)) errors.push(`知らせ「${name}」の action「${use.action}」は型「${use.type}」の操作ではありません`)
  }
  return errors
}

/**
 * A step's `opens_on`: the record the server makes is the plugin's own, starts at the step's state, is somebody's
 * (`assignee`) and names its meeting in the field given. A meeting is seen by its own people only, so the type says who
 * reads its records and names them by their fields alone (`audience`): never a role or everyone who reads the folder.
 */
function openingProblems(name: string, at: PluginStatePoint, opens: PluginStepOpening, owned: Record<string, TypeDefinition>): string[] {
  const where = `手順「${name}」の opens_on`
  const t = Object.prototype.hasOwnProperty.call(owned, at.type) ? owned[at.type] : undefined
  if (!t) return [`${where}: 型「${at.type}」は、このプラグインの types の型ではありません`]
  const errors: string[] = []
  const f = Object.prototype.hasOwnProperty.call(t.fields, opens.field) ? t.fields[opens.field] : undefined
  if (!f || f.kind !== 'record' || f.target !== MEETING_TYPE || f.source !== 'server' || f.onCreate) errors.push(`${where}: 型「${at.type}」に、会議を入れる欄「${opens.field}」（kind: record, target: meeting, source: server）がありません`)
  if (t.initial !== at.state) errors.push(`${where}: 記録は型の始まりの状態で作られます。for の state は initial（${t.initial ?? 'なし'}）にしてください`)
  if (t.fields.assignee?.kind !== 'person' || t.fields.assignee.onCreate) errors.push(`${where}: 型「${at.type}」に担当（assignee）の欄がないので、だれの AI の番にもなりません`)
  if (!t.audience?.length || t.audience.some(s => s.type !== 'field')) errors.push(`${where}: 型「${at.type}」の audience（見られる人）に、人の欄だけを書いてください（例：- field: assignee）。会議に出ていない人に、その会議のことを見せないためです`)
  return errors
}

/**
 * An action the server takes for a person when something ended (`on_sent`, `on_result`): one they could press then and there
 * with nothing to fill in — of the plugin's own type (a core やること is finished by the core), from the step's state to
 * another, on a screen, by a person, with no words, value or approval asked, and not their decision.
 */
function movingActionProblems(where: string, at: PluginStatePoint, actionName: string, owned: Record<string, TypeDefinition>): string[] {
  const t = own(owned, at.type)
  if (!t) return [`${where}: 型「${at.type}」は、このプラグインの types の型ではありません`]
  const a = own(t.actions, actionName)
  if (!a) return [`${where}: 型「${at.type}」にない操作です`]
  const errors: string[] = []
  if (a.from && !a.from.includes(at.state)) errors.push(`${where}: 状態「${at.state}」から押せる操作ではありません（from に「${at.state}」がありません）`)
  if (a.to === null || a.to === at.state) errors.push(`${where}: 記録を次の状態へ動かす操作（to のある操作）にしてください`)
  if (!reaches(a, { from: 'core', by: 'person' })) errors.push(`${where}: 記録の画面から押せない操作です（via に screen がありません）。進まなかった時に、人が押せる必要があります`)
  if (!a.who.some(w => w !== 'ai' && w !== 'system')) errors.push(`${where}: 人が押せる操作ではありません（who に人がいません）`)
  if (a.note === 'required' || Object.keys(a.args).length > 0) errors.push(`${where}: ひとことのメモや値が要る操作は書けません。人が画面で押す操作のままにしてください`)
  if (a.approval === 'prior') errors.push(`${where}: 承認が要る操作は書けません`)
  if (a.decision) errors.push(`${where}: 人が決めた事として残る操作（decision: true）は書けません。人が画面で押す操作のままにしてください`)
  return errors
}

/** `on_sent`: such an action, and the step's AI may move the record nowhere itself: "sent" would stand there before anything went. */
function onSentProblems(name: string, at: PluginStatePoint, actionName: string, aiActions: readonly string[] | undefined, owned: Record<string, TypeDefinition>): string[] {
  const where = `手順「${name}」の on_sent「${actionName}」`
  const errors = movingActionProblems(where, at, actionName, owned)
  const mine = Object.entries(own(owned, at.type)?.actions ?? {}).filter(([n]) => !aiActions || aiActions.includes(`${at.type}.${n}`))
  const moves = mine.filter(([, x]) => x.to !== null && x.who.includes('ai') && reaches(x, { from: 'run', by: 'ai' })).map(([n]) => n)
  if (moves.length > 0) errors.push(`${where}: この手順の AI が、送る前に自分で記録を動かせます（${moves.join('・')}）。actions に、それ以外の操作だけを書いてください（無ければ []）`)
  return errors
}

/**
 * `on_result`: such an action for each result. All but `done` lead to a state where a person looks next: not one an AI's step
 * begins from by itself, and not an end nobody would open again. (Automatic work a company set up on a state may still begin
 * there, as after a person's own press: it is not in the package.)
 */
function onResultProblems(name: string, at: PluginStatePoint, onResult: PluginStepOnResult, steps: PluginManifest['steps'], owned: Record<string, TypeDefinition>): string[] {
  const t = own(owned, at.type)
  return STEP_MOVING_RESULTS.flatMap(result => {
    const actionName = onResult[result]
    if (actionName === undefined) return []
    const where = `手順「${name}」の on_result「${result}: ${actionName}」`
    const errors = movingActionProblems(where, at, actionName, owned)
    const to = t && own(t.actions, actionName)?.to
    if (result === 'done' || !t || !to) return errors
    if (t.final.includes(to)) errors.push(`${where}: 「${BROWSER_RESULT_LABELS[result]}」の時は、終わりの状態「${to}」へは進められません。人が確かめる状態へ進めてください`)
    const next = Object.entries(steps).find(([, s]) => (s.start === 'ai_turn' && s.for?.type === at.type && s.for.state === to)
      || (isSettledStep(s) && s.when.about === at.type && s.when.state === to))
    if (next) errors.push(`${where}: 「${BROWSER_RESULT_LABELS[result]}」の時に進めた先「${to}」で、AI の手順「${next[0]}」が自動で始まります。人が確かめる状態へ進めてください`)
    return errors
  })
}

/**
 * A step started by an outside signal: its record is somebody's (`assignee`, whose AI runs it) and keeps the outside's
 * number in a short text field, which the signal's value is compared with letter for letter.
 */
function outsideProblems(name: string, when: PluginStepOutsideWhen, owned: Record<string, TypeDefinition>, uses: boolean): string[] {
  const where = `手順「${name}」の when の outside`
  const errors: string[] = []
  if (!uses) errors.push(`${where}: 合図はつなぎ先から届きます。宣言に connector を書いてください`)
  const t = own(owned, when.about)
  if (!t) return [...errors, `${where}: 型「${when.about}」は、このプラグインの types の型ではありません`]
  if (t.fields.assignee?.kind !== 'person') errors.push(`${where}: 型「${when.about}」に担当（assignee）の欄がないので、だれの AI の番にもなりません`)
  const field = own(t.fields, when.match)
  if (field?.kind !== 'text' || field.source !== 'server') errors.push(`${where}: 型「${when.about}」に、相手の番号を入れておく文字の欄「${when.match}」（kind: text, source: server）がありません`)
  return errors
}

/**
 * A step started once all that belongs to a record is over: which record each belongs to is said by one field, which no
 * action of its type changes afterwards (one that could leave for another record would leave unseen what the AI already
 * read of it), and what the AI makes of them goes into fields of the record alone.
 */
function settledProblems(name: string, step: SettledStep, owned: Record<string, TypeDefinition>): string[] {
  const { of, by, about, state } = step.when
  const where = `手順「${name}」の when の all_settled`
  const child = own(owned, of)
  const parent = own(owned, about)
  if (!child || !parent) return [`${where}: 型「${!child ? of : about}」は、このプラグインの types の型ではありません`]
  const errors: string[] = []
  const field = own(child.fields, by)
  if (field?.kind !== 'record' || field.target !== about || field.source !== 'server') errors.push(`${where}: 型「${of}」に、親を指す欄「${by}」（kind: record, target: ${about}, source: server）がありません`)
  const moved = Object.entries(child.actions).filter(([, a]) => Object.prototype.hasOwnProperty.call(a.args, by)).map(([n]) => `${of}.${n}`)
  if (moved.length > 0) errors.push(`${where}: 親を指す欄「${by}」は、作る時にだけ決めてください。後から変える操作があります（${moved.join('、')}）`)
  if (child.final.length === 0) errors.push(`${where}: 型「${of}」に終わりの状態（final）がないので、いつまでも「全部済んだ」になりません`)
  if (!parent.states.includes(state)) errors.push(`${where}: 状態「${state}」は型「${about}」の states にありません`)
  else if (parent.final.includes(state)) errors.push(`${where}: 状態「${state}」は型「${about}」の終わりの状態です。待っている状態を書いてください`)
  if (parent.fields.assignee?.kind !== 'person') errors.push(`${where}: 型「${about}」に担当（assignee）の欄がないので、だれの AI の番にもなりません`)
  const actions = step.actions ?? []
  if (!step.tools.includes('records') || actions.length === 0) errors.push(`${where}: まとめた結果を親の記録に残す操作を、actions に書いてください（tools に records も要ります）`)
  const elsewhere = actions.filter(a => !a.startsWith(`${about}.`))
  if (elsewhere.length > 0) errors.push(`${where}: この手順が書けるのは親の記録（${about}）だけです。actions から外してください：${elsewhere.join('、')}`)
  if ((step.creates ?? []).length > 0) errors.push(`${where}: この手順は新しい記録を作れません。creates は [] にして、結果は親の記録の欄に残してください`)
  const more = step.tools.filter(t => t !== 'records')
  if (more.length > 0) errors.push(`${where}: この手順の tools は records だけです。外してください：${more.join('、')}`)
  return errors
}

/**
 * A step started by an answer to a mail: anyone may write anything in an answer, so what it leads to is two things only —
 * words in the record's own fields, and a draft its person reads before it goes. It moves no record, makes none, and
 * reaches nothing else; the record is a まとまり, the one thing a mail is about.
 */
function replyProblems(name: string, step: ReplyStep, owned: Record<string, TypeDefinition>): string[] {
  const { about } = step.when
  const where = `手順「${name}」の when の mail_reply`
  const t = own(owned, about)
  if (!t) return [`${where}: 型「${about}」は、このプラグインの types の型ではありません`]
  const errors: string[] = []
  if (!implementsInterface(t, 'bundle')) errors.push(`${where}: 型「${about}」はメールをつなげる型（implements: [bundle]）ではありません。どの記録のメールかを、送る時のつながりで決めるためです`)
  if (t.fields.assignee?.kind !== 'person') errors.push(`${where}: 型「${about}」に担当（assignee）の欄がないので、だれの AI の番にもなりません`)
  const more = step.tools.filter(x => x !== 'records' && x !== 'outbound_draft')
  if (more.length > 0) errors.push(`${where}: この手順の tools は records と outbound_draft だけです。外してください：${more.join('、')}`)
  if (!step.tools.includes('records')) errors.push(`${where}: tools に records を書いてください（はじまりの記録を読みます）`)
  if ((step.creates ?? []).length > 0) errors.push(`${where}: この手順は新しい記録を作れません。creates は [] にしてください`)
  for (const a of step.actions ?? []) {
    const [type, action] = a.split('.')
    if (type !== about) { errors.push(`${where}: この手順が書けるのは、はじまりの記録（${about}）だけです。actions から外してください：${a}`); continue }
    const def = own(t.actions, action)
    if (!def) continue
    const does = answerBreaches(t, def)
    if (!does) continue
    if (does.state) errors.push(`${where}: 「${a}」は記録の状態を動かします。返信の中身だけで状態を動かさないでください（動かすのは人です）`)
    if (does.fields.length > 0) errors.push(`${where}: 「${a}」が書く欄「${does.fields.join('・')}」は、この手順では書けません（書けるのは、文字・数・日付・選ぶ欄・はい/いいえ だけです。人・ほかの記録・お金の欄は書けません）`)
    if (does.links) errors.push(`${where}: 「${a}」は記録どうしのつながりを変えます。返信の中身だけでつながりを変えないでください（変えるのは人です）`)
    if (does.more) errors.push(`${where}: 「${a}」は、番を渡す・決めた事として残す・承認が要る・知らせを送る・ファイルを添える・経緯に書く、のどれかをする操作です。この手順では、欄を書くだけの操作にしてください`)
  }
  return errors
}

/**
 * Contract 2's checks that need the types and the files: a step's (or an
 * upgrade point's) type is the plugin's own or a core type and its state a
 * non-final state of it; each step's default procedure is in `steps/` and
 * `steps/` holds exactly the files the steps name; each frame's entry is a
 * file under `ui/`, and `ui/` exists only with a `ui` declaration.
 */
function flowProblems(manifest: PluginManifest, owned: Record<string, TypeDefinition>, stepFiles: string[], uiFiles: readonly string[]): string[] {
  const errors: string[] = []
  const core = Object.fromEntries(coreTypeDefinitions().map(t => [t.name, t]))
  const typeOf = (name: string): TypeDefinition | undefined =>
    Object.prototype.hasOwnProperty.call(owned, name) ? owned[name] : Object.prototype.hasOwnProperty.call(core, name) ? core[name] : undefined
  const point = (where: string, p: PluginStatePoint) => {
    const t = typeOf(p.type)
    if (!t) errors.push(`${where}: 型「${p.type}」は、このプラグインの types にも本体の型にもありません`)
    else if (!t.states.includes(p.state)) errors.push(`${where}: 状態「${p.state}」は型「${p.type}」の states にありません`)
    else if (t.final.includes(p.state)) errors.push(`${where}: 状態「${p.state}」は終わりの状態です`)
  }
  const named = new Set<string>()
  // What an `opens_on` record's steps make is one person's alone until they press; a file put in a folder is read there at once.
  const opened = new Set(Object.values(manifest.steps).flatMap(s => (s.opensOn && s.for ? [s.for.type] : [])))
  for (const [name, step] of Object.entries(manifest.steps)) {
    if (step.for && opened.has(step.for.type) && step.tools?.includes('files_write')) {
      errors.push(`手順「${name}」: 型「${step.for.type}」の記録は opens_on で自動で作られ、本人が押すまで本人だけのものです。フォルダに置いたファイルは先にほかの人に見えるので、tools に files_write は書けません`)
    }
    if (step.for) point(`手順「${name}」`, step.for)
    if (step.for && step.opensOn) errors.push(...openingProblems(name, step.for, step.opensOn, owned))
    if (step.for && step.onSent) errors.push(...onSentProblems(name, step.for, step.onSent, step.actions, owned))
    if (step.for && step.onResult) errors.push(...onResultProblems(name, step.for, step.onResult, manifest.steps, owned))
    if (isOutsideStep(step)) errors.push(...outsideProblems(name, step.when, owned, !!manifest.uses))
    if (isSettledStep(step)) errors.push(...settledProblems(name, step, owned))
    if (isReplyStep(step)) errors.push(...replyProblems(name, step, owned))
    for (const a of step.actions ?? []) {
      const [type, action] = a.split('.')
      const t = typeOf(type)
      if (!t || !Object.prototype.hasOwnProperty.call(t.actions, action)) errors.push(`手順「${name}」の actions「${a}」は、このプラグインの types にも本体の型にもない操作です`)
    }
    // A person's step running by itself hands over what it made as one やること, and only then counts as done.
    if (step.creates && step.start === 'person' && step.tools.includes('records') && !step.creates.includes('task')) errors.push(`手順「${name}」の creates に task も書いてください（自動で進んだ時は、用意した物を「やること」にまとめて渡します）`)
    for (const c of step.creates ?? []) if (!typeOf(c)) errors.push(`手順「${name}」の creates「${c}」は、このプラグインの types にも本体の型にもありません`)
    for (const c of step.computes ?? []) if (!Object.prototype.hasOwnProperty.call(manifest.compute ?? {}, c)) errors.push(`手順「${name}」の computes「${c}」は、compute にない業務の関数です`)
    if (step.programs?.length && step.start === 'ai_turn' && !(step.tools.includes('files_read') && step.tools.includes('files_write'))) errors.push(`手順「${name}」の programs は、AI が始める手順では tools に files_read と files_write が要ります`)
    if (step.programs?.length && !step.tools.includes('records')) errors.push(`手順「${name}」の programs は、tools に records が要ります`)
    for (const c of step.programs ?? []) if (!Object.prototype.hasOwnProperty.call(manifest.programs ?? {}, c)) errors.push(`手順「${name}」の programs「${c}」は、programs にないプログラムです`)
    // The plugin's own procedure is always there, also when a company may use its Skill instead.
    if (!stepFiles.includes(step.procedure.default)) errors.push(`手順「${name}」の手順書 ${step.procedure.default} が包みにありません`)
    named.add(step.procedure.default)
    if (step.tools.includes('plugin_operations') && !manifest.uses) errors.push(`手順「${name}」: plugin_operations は、つなぎ先を使う業務のプラグイン（connector のあるもの）だけの道具です`)
  }
  // A kind of work's procedure (outside-works.md "The procedure") is a step file of the package too.
  for (const [name, work] of Object.entries(manifest.uses?.works ?? {})) {
    if (work.procedure === undefined) continue
    if (!stepFiles.includes(work.procedure)) errors.push(`仕事「${name}」の手順書 ${work.procedure} が包みにありません`)
    named.add(work.procedure)
  }
  for (const f of stepFiles) if (!named.has(f)) errors.push(`${f} はどの手順（steps）からも使われていません`)
  for (const [i, p] of (manifest.upgrade?.at ?? []).entries()) point(`upgrade の at の ${i + 1} 番目`, p)
  const ui = manifest.ui
  if (!ui && uiFiles.length > 0) errors.push('画面（ui/）を置くときは、宣言に ui を書いてください')
  if (ui) {
    const entries = [...(ui.tab ? [ui.tab.entry] : []), ...ui.recordSections.map(s => s.entry), ...ui.fileActions.map(a => a.entry)]
    for (const e of entries) if (e && !uiFiles.includes(e)) errors.push(`画面のファイル ${e} が包みにありません`)
    for (const s of ui.recordSections) if (!typeOf(s.type)) errors.push(`ui の record_sections: 型「${s.type}」は、このプラグインの types にも本体の型にもありません`)
  }
  return errors
}

/**
 * A business plugin's use of one connector version, combined (owner decision
 * 2026-11-01): the connector's facts (service, destination, calls, account
 * check, each operation's shape) with the business plugin's choices (which
 * objects become which of its types, which operations it uses, who may run
 * them, its field policy defaults). The result is what runs for that business
 * plugin: its `id` and `version` are the business plugin's, its `label` the
 * connector's (the outside system's name), and **only the operations and
 * objects the business plugin declared are in it** — another business plugin
 * using the same connector gets its own combination, never this one's.
 * Refused when the connector is another one, too old, or lacks what is used.
 */
export function combineUse(business: PluginPackage, connector: PluginManifest): PluginParsed<PluginPackage> {
  const b = business.manifest
  const uses = b.uses
  const errors: string[] = []
  if (b.role !== 'business' || !uses) return { ok: false, errors: [`「${b.label}」は、つなぎ先を使いません`] }
  if (connector.role !== 'connector' || connector.id !== uses.connector.id) return { ok: false, errors: [`「${b.label}」が使うつなぎ先は ${uses.connector.id} です`] }
  // A browser connector is a contract only so far: no business plugin uses one (plugins.md "Browser connectors").
  if (connector.browser) return { ok: false, errors: [`「${connector.label}」はブラウザのつなぎ先です。業務のプラグインからはまだ使えません`] }
  if (comparePluginVersions(connector.version, uses.connector.minVersion) < 0) {
    return { ok: false, errors: [`「${b.label}」には「${connector.label}」${uses.connector.minVersion} 以上が要ります（いまは ${connector.version}）`] }
  }
  const types = business.types
  const objects: Record<string, PluginObject> = {}
  const useObject = (name: string): PluginObject | null => {
    const o = connector.objects[name]
    if (!o) return null
    objects[name] ??= { ...o, recordType: uses.objects[name]?.recordType ?? null }
    return objects[name]
  }
  for (const name of Object.keys(uses.objects)) {
    if (!useObject(name)) errors.push(`対象「${name}」は「${connector.label}」${connector.version} にありません`)
  }
  const operations: Record<string, PluginOperation> = {}
  for (const [opname, use] of Object.entries(uses.operations)) {
    const where = `操作「${opname}」`
    const op = connector.operations[opname]
    if (!op && connector.searches?.[opname]) { errors.push(`${where}は探す操作です。operations ではなく、記録を作る操作の similar の search に書きます`); continue }
    if (!op && own(connector.calls, opname)) { errors.push(`${where}は呼び出しです。operations ではなく calls に書きます`); continue }
    if (!op) { errors.push(`${where}は「${connector.label}」${connector.version} にありません`); continue }
    const obj = useObject(op.object)!
    const target = op.attachTo ? useObject(op.attachTo) : null
    const recordObject = op.kind === 'create' && op.attachTo ? target : obj
    if (!recordObject?.recordType) {
      errors.push(`${where}: 対象「${op.kind === 'create' && op.attachTo ? op.attachTo : op.object}」を objects でこの業務の型（record_type）にしてください`)
      continue
    }
    const type = types[recordObject.recordType]
    const persons = new Set(Object.entries(type?.fields ?? {}).filter(([, f]) => f.kind === 'person').map(([n]) => n))
    for (const w of use.who) {
      if (!persons.has(w) && !(PLUGIN_ACTORS as readonly string[]).includes(w) && !declaredRole(b, w)) errors.push(`${where}の who「${w}」は型「${recordObject.recordType}」の人の欄でも ${PLUGIN_ACTORS.join(' / ')} でもありません`)
    }
    if (use.decision && op.kind === 'read') errors.push(`${where}: 読む操作は decision にできません`)
    if (use.policy !== null && op.kind !== 'create') errors.push(`${where}: policy は作る操作だけに書けます（書き換えの決まりは欄ごと：field_policy_defaults と読み替え表）`)
    // Moving money asks first like reaching outside: its default is `prior`, and `auto` is refused.
    const policy = use.policy ?? (use.movesMoney && op.policy === 'auto' ? 'prior' : op.policy)
    if (op.reaches === 'external' && policy === 'auto') errors.push(`${where}: 社外の人に届く操作は「自動」にできません`)
    if (use.movesMoney && op.kind === 'read') errors.push(`${where}: 読む操作はお金を動かしません（moves_money は書く操作だけです）`)
    if (use.movesMoney && policy === 'auto') errors.push(`${where}: お金が動く操作は「自動」にできません`)
    if (op.createsRecord && policy === 'auto') errors.push(`${where}: 記録を新しく作る操作は「自動」にできません（必ず人が承認します）`)
    const similar = use.similar ? similarRule(where, use.similar, op, recordObject.recordType, connector, uses, types, useObject, errors) : null
    operations[opname] = {
      ...op, who: [...use.who], decision: use.decision, note: use.note, policy, movesMoney: use.movesMoney,
      ...(use.via ? { via: [...use.via] } : {}), ...(similar ? { similar } : {}),
    }
  }
  // Contract 3: only what the business plugin declared, as for operations; a call never becomes an operation.
  const calls: Record<string, PluginCall> = {}
  for (const [name, use] of Object.entries(uses.calls ?? {})) {
    const call = own(connector.calls, name)
    if (!call) { errors.push(`呼び出し「${name}」は「${connector.label}」${connector.version} にありません`); continue }
    if (use.decision && call.kind !== 'act') errors.push(`呼び出し「${name}」: 読む呼び出しは decision にできません`)
    calls[name] = { ...call, who: [...use.who], decision: use.decision }
  }
  const events: Record<string, PluginEvent> = {}
  for (const [name, use] of Object.entries(uses.events ?? {})) {
    const event = own(connector.events, name)
    if (!event) { errors.push(`知らせ「${name}」は「${connector.label}」${connector.version} にありません`); continue }
    if (!Object.prototype.hasOwnProperty.call(event.fields, use.match)) errors.push(`知らせ「${name}」の match「${use.match}」は「${connector.label}」の知らせの項目にありません`)
    events[name] = { ...event, use: { ...use } }
  }
  // A step started by an outside signal: the connector says it, always with the number it is matched by.
  for (const [name, step] of Object.entries(b.steps)) {
    if (!isOutsideStep(step)) continue
    const { event, match } = step.when
    const field = own(own(connector.events, event)?.fields, match)
    if (!own(connector.events, event)) errors.push(`手順「${name}」の when の outside: 知らせ「${event}」は「${connector.label}」${connector.version} にありません`)
    else if (field?.kind !== 'id' || field.required !== true) errors.push(`手順「${name}」の when の outside: 知らせ「${event}」は、「${match}」を必須の番号の項目（kind: id, required: true）として持つ知らせではありません`)
  }
  // A kind of work: its read and write are calls this plugin uses; the subject, the version and the lookup fit them.
  const works: Record<string, PluginWork> = {}
  for (const [name, w] of Object.entries(uses.works ?? {})) {
    const where = `仕事「${name}」`
    const read = own(calls, w.read)
    const write = own(calls, w.write)
    if (!read || read.kind !== 'read' || !own(read.inputs, 'id')) { errors.push(`${where}の read は、この業務が使う「{id} のある読む呼び出し」です`); continue }
    const version = own(read.returns, w.version)
    if (!version || 'each' in version || version.dataClass !== 'normal' || version.keep !== 'pointer') { errors.push(`${where}の version は、read が返す1つの値（class: normal, keep: pointer）です`); continue }
    if (!write || write.kind !== 'act') { errors.push(`${where}の write は、この業務が使う「書く呼び出し（act）」です`); continue }
    // A work writes a draft: nothing that reaches people, moves money or cannot be undone, and no decision to give.
    if (write.nature !== 'internal' || write.decision) { errors.push(`${where}の write は、外の人に届かない書き込み（nature: internal、decision なし）だけです`); continue }
    if (write.path.includes('{id}')) { errors.push(`${where}の write の道に {id} は書けません（対象は subject で渡します）`); continue }
    const subject = own(write.inputs, w.subject)
    const versionInput = own(write.inputs, w.versionInput)
    if (!subject || subject.kind !== 'id' || !subject.required || subject.dataClass !== 'normal') { errors.push(`${where}の subject は、write の必須の入力（kind: id, class: normal）です`); continue }
    if (!versionInput || versionInput.kind !== 'id' || !versionInput.required || w.versionInput === w.subject) { errors.push(`${where}の version_input は、write の必須の入力（kind: id）です`); continue }
    // Every id the write takes is pinned by the server: no other id input could point the draft elsewhere.
    const freeIds = Object.entries(write.inputs).filter(([n, i]) => i.kind === 'id' && n !== w.subject && n !== w.versionInput).map(([n]) => n)
    if (freeIds.length > 0) { errors.push(`${where}の write に、subject と version_input のほかの番号の入力（${freeIds.join(', ')}）は書けません`); continue }
    if (!connector.calling?.result) { errors.push(`${where}: 書き込みの結果を番号で確かめる道（つなぎ先の result）が要ります`); continue }
    // Each event that starts one carries the subject: a required plain id of the same name.
    const badStart = w.startOn.filter(e => {
      const field = own(connector.events, e)?.fields[w.subject]
      return !field || field.kind !== 'id' || field.required !== true
    })
    if (badStart.length > 0) { errors.push(`${where}の start_on の知らせ（${badStart.join(', ')}）は、「${w.subject}」を必須の番号の項目（kind: id, required: true）として持つ知らせです`); continue }
    // The reads around it (memo 「外から届いた仕事に相手を固定した読む道具」 §4): each fits the calls it names, or the package is not used.
    const around = workContextProblems(where, w, calls, uses.works ?? {})
    if (around.length > 0) { errors.push(...around); continue }
    works[name] = {
      ...w, stale: { regenerate: [...w.stale.regenerate], stop: [...w.stale.stop] }, startOn: [...w.startOn],
      ...(w.limits ? { limits: { ...w.limits } } : {}),
      ...(w.context ? { context: Object.fromEntries(Object.entries(w.context).map(([n, c]) => [n, c.kind === 'from' ? { ...c, idFrom: c.idFrom.map(f => ({ ...f })) } : { ...c }])) } : {}),
    }
  }
  if (errors.length === 0) {
    for (const [f, p] of Object.entries(b.fieldPolicyDefaults)) {
      if (automaticForPerson(p) && priorFieldWriters({ operations }).length > 0) errors.push(`欄「${f}」: 社外の人に届くか、お金が動く書き換えの操作があるため、欄の決まりを「自動」にできません`)
    }
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      types,
      manifest: {
        ...b,
        label: connector.label,
        service: connector.service,
        baseUrl: connector.baseUrl,
        scopes: connector.scopes,
        operationScopes: Object.fromEntries(Object.entries(connector.operationScopes).filter(([n]) => n in operations)),
        objects,
        operations,
        accountInfo: connector.accountInfo,
        ...(connector.calling ? { calling: connector.calling } : {}),
        ...(Object.keys(calls).length > 0 ? { calls } : {}),
        ...(Object.keys(works).length > 0 ? { works } : {}),
        ...(Object.keys(events).length > 0 ? { events, ...(connector.polls ? { polls: connector.polls } : {}) } : {}),
        ...(connector.pages ? { pages: { host: connector.pages.host, objects: Object.fromEntries(Object.entries(connector.pages.objects).filter(([o]) => o in objects)) } } : {}),
      },
    },
  }
}

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined =>
  map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined

/**
 * A create of a record's `similar`, checked against the connector and the
 * types and resolved (plugins.md "Similar records"): only on a create of a
 * record; `status` a choice field of its type; `search` a search of the
 * connector on the same object — asked by 相手 only when the search says how
 * (`counterpart`) and that object is one of the business plugin's types.
 */
function similarRule(
  where: string, use: NonNullable<OperationUse['similar']>, op: PluginOperation, recordType: string, connector: PluginManifest,
  uses: NonNullable<PluginManifest['uses']>, types: PluginPackage['types'], useObject: (name: string) => PluginObject | null, errors: string[],
): SimilarRule | null {
  if (!op.createsRecord) { errors.push(`${where}: similar は記録を新しく作る操作だけに書けます`); return null }
  if (use.status !== null) {
    const f = types[recordType]?.fields[use.status]
    if (!f || f.kind !== 'choice') { errors.push(`${where}の similar の status「${use.status}」は型「${recordType}」の選ぶ欄（choice）ではありません`); return null }
  }
  let search: SimilarRule['search'] = null
  if (use.search !== null) {
    const s = Object.prototype.hasOwnProperty.call(connector.searches ?? {}, use.search) ? connector.searches![use.search] : undefined
    if (!s) { errors.push(`${where}の similar の search「${use.search}」は「${connector.label}」${connector.version} の探す操作（kind: search）にありません`); return null }
    if (s.object !== op.object) { errors.push(`${where}の similar の search「${use.search}」は対象「${op.object}」を探すものではありません`); return null }
    if (use.by.includes('counterpart') && s.counterpart) {
      if (!uses.objects[s.counterpart.object]?.recordType) { errors.push(`${where}の similar: 相手で探すには、対象「${s.counterpart.object}」を objects でこの業務の型（record_type）にしてください`); return null }
      useObject(s.counterpart.object)
    }
    if (!use.by.includes('name') && !(use.by.includes('counterpart') && s.counterpart)) { errors.push(`${where}の similar の search「${use.search}」は by のどれでも探せません（相手で探すには、探す操作に counterpart が要ります）`); return null }
    search = { operation: use.search, ...s }
  }
  return { by: [...use.by], status: use.status, search }
}
