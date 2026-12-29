/**
 * The checker: what an FDE's plugin would get wrong before it reaches a company, made visible before
 * merge (design 12-17 §6 ③ 「確かめる道具」). Every rule says what it found in plain Japanese and where.
 *
 * - `package`           the core's own rules (validatePluginPackage, with the mapping's money rule: no field that is
 *                       not money writes back the outside amount a money field reads) and the shelf's folder rules — the
 *                       same code the server runs, so a pass here is a pass on the shelf.
 * - `dead-end`          a state that is not final but no action leaves (work would stop there for good); a step begun once
 *                       all that belongs to a record is over that no person can have done again, or do themselves (warning);
 *                       a state nothing reaches (warning).
 * - `ai-turn-no-human`  a state where the AI holds the turn with no action a person may take there
 *                       (nobody could take the work back from the AI); an `ai_turn` step on a state that
 *                       is never the AI's turn (it would never start).
 * - `not-written-back` a step's AI changing, by a type's action, a field the mapping writes back, with no way to write it
 *                       back (no `plugin_operations`, or a `when:` step): ACB and the outside service then disagree (info;
 *                       written-back.ts).
 * - `step-name`         a step whose run name (`<plugin id>__<step>`) is too long (shared/core `stepRunNameProblems`): ACB refuses the version.
 * - `reply-words` a step an answer starts, with an action that writes a sentence: the server refuses it where others read the record;
 * - `outside-no-approvals` a step the AI runs by itself, without `approvals`, whose AI may use an operation of the
 *                       connector: one that moves money always asks, and the run cannot use it (warning); what else
 *                       asks depends on the connector and the company's mapping (info). A step that uses none: nothing.
 * - `step-records`      a step that uses records but does not say what it may do to them when it runs by itself
 *                       (a notice only); an action it says that the AI of such a run cannot take.
 * - `same-turn`         two steps the AI starts by itself at one type's one state: the record is at both at once, so the one
 *                       that moves it on ends the other, and the other's question to a person with it (warning).
 * - `role-unassigned`   a role the flow uses that nobody in the sample company holds (approvals and turns
 *                       would wait for nobody); a declared role nothing uses (warning).
 * - `setting-unread`    a declared setting: the core does not apply settings yet (a core gap), and one that
 *                       no step procedure or screen even mentions is dead weight (warning).
 * - `ui-op`             a screen calling an op the bridge does not have, an action of the plugin's types
 *                       that is not `via: [… plugin …]`, or an operation whose use is not `via: plugin`
 *                       (every such call is refused by the server's gate).
 * - `ui-file`           a page loading a file of its own package (`./acb-bridge.js`, a style) that is not there: the
 *                       screen would stay blank, without a word.
 * - `ui-names`          a page's script making a name the window or the page's scripts before it have already: that
 *                       script does not run at all (ui-names.ts).
 * - `ui-network`        what the frame's CSP and sandbox refuse at run time: network calls, outside URLs,
 *                       inline scripts and handlers, eval, storage.
 * - `ui-look`           a red button whose words delete nothing (info; screen-look.ts, with what the screen test sees).
 * - `ui-silent`         what the frame's sandbox ignores without a word to the person: printing, saving a file, the
 *                       browser's own dialogs. In a library the plugin carries, only mentioned (info).
 * - `procedure-tool`    a step's procedure naming a tool, action or function its AI does not have (procedure-tools.ts).
 * - `waits-unannounced` an action into a state another role must move on, handing the turn to nobody (warning);
 * - `prior-on-action`   `approval: prior` on a type's action: no approval request comes of it (warning; waiting-states.ts).
 * - `asked-ai-judges`   `ai_on_request` on an action a person should press: a decision, `approval: prior`, or one that
 *                       hands or tells another person (warning; asked-ai.ts).
 * - `asked-ai-left-out` an action with none of those reasons and no `ai_on_request` (info; asked-ai.ts).
 * - `open-create`       a field only a role (or a manager) may set by an action, which anyone may give when making the
 *                       record, and a state only they may move it to, in `create_states`: `who` guards changes, not
 *                       creates (warning).
 * - `ai-make-range`     a type the AI may make (`create_who` with `ai`, or a step's `creates`), and when it is still refused (info; ai-make-range.ts).
 * - `parent-audience`   a type following a parent whose type says who reads it: the server links nothing to it (server-refusals.ts).
 * - `ui-class`          a class or a token a built screen names and nothing defines (warning; ui-build.ts).
 * - `sheet-words`       a choice copied into a company spreadsheet whose word on screen is another option's word or code:
 *                       the sheet's formulas cannot tell the two apart (warning).
 * - `seen-number`       `seen_on_site` without `key_heading`: a person looks at every one of them (info).
 * - `type-rule`         a rule of a type asking for a field no action sets (warning).
 * - `left-out-choice`   an option or state added since the version beside it, which a 業務の関数 or a table names the
 *                       others of but not this one (left-out-choices.ts): a table certain to send it to `otherwise`
 *                       (warning), anything else to look at (info). Said, too, when that earlier version cannot be read.
 * - `compute-record`    a 業務の関数 answering with a record's id of a type it does not read: every such answer is refused when it
 *                       runs. Certain when it reads nothing (error); told by the name of the value otherwise (warning).
 * - `connector-use`     an object, operation or call the connector beside it (`real.connector`) does not declare, or one used in a
 *                       way it does not allow: the shelf refuses to put the two together (connector-use.ts).
 * - `sample-data`       the sample company itself (unknown people, roles, settings, states).
 */
import {
  APP_UI_VERSION, PRESS_NEEDS_UI_APP, isReplyStep, isSettledStep, holdsWords, BRIDGE_OPS, TYPE_LAYER_WORDS, carriesPluginId, stepRunNameProblems, aiTurnStates, bridgeVersionOf, roleOfWho, sheetCell, validatePluginPackage, reaches, handedTypes,
  type ActionDef, type PluginManifest, type TypeDefinition,
  readOkBy,
} from './contract'
import { basename, posix } from 'node:path'
import { aiMakeFindings } from './ai-make-range'
import { askedAiFindings } from './asked-ai'
import { connectorFindings } from './connector-use'
import { leftOutChoices, versionBefore } from './left-out-choices'
import { fingerprintOf, readPackageFolder, type PackageFiles } from './package-files'
import { procedureFindings } from './procedure-tools'
import { carriedByHand, redPresses } from './screen-look'
import { loadSampleData, sampleDataProblems, typesWithCore, type SampleData } from './sample-data'
import { serverRefusalFindings } from './server-refusals'
import { emptyGuards, unreachableNeeds } from './type-rules'
import { nameClashes, type NameClash } from './ui-names'
import { waitingFindings } from './waiting-states'
import { writtenBackFindings } from './written-back'

export type Severity = 'error' | 'warning' | 'info'
export type RuleId = 'package' | 'dead-end' | 'step-records' | 'not-written-back' | 'ai-turn-no-human' | 'same-turn' | 'role-unassigned' | 'setting-unread' | 'ui-app' | 'ui-op' | 'ui-network' | 'ui-silent' | 'ui-chat' | 'ui-look' | 'ui-names' | 'sample-data' | 'open-create' | 'ai-make-range'
  | 'sheet-words' | 'seen-number' | 'procedure-tool' | 'ui-build' | 'ui-file' | 'step-name' | 'waits-unannounced' | 'prior-on-action' | 'asked-ai-judges' | 'type-rule' | 'unique' | 'left-out-choice'
  | 'outside-no-approvals' | 'parent-audience' | 'asked-ai-left-out' | 'ui-class' | 'by-hand' | 'reply-words'
  /** The demo script plays what today's app does not do yet (info; demo/not-yet-said.ts, by `check` itself). */
  | 'demo-not-yet'
  /** A problem of the plugin repository's waiver file (waivers.ts). */
  | 'waiver'
  /** Something the connector beside it does not declare (connector-use.ts). */
  | 'connector-use'
  /** A 業務の関数 answering with a record it does not read. */
  | 'compute-record'

export interface Finding {
  rule: RuleId
  severity: Severity
  /** Where: a file, a type and state, a role… */
  where: string
  message: string
}

export interface CheckResult {
  findings: Finding[]
  /** Null when the package does not parse. */
  manifest: PluginManifest | null
  types: Record<string, TypeDefinition>
  fingerprint: string | null
  pkg: PackageFiles
}

/** Check a version folder, with its sample company when given. */
export function checkFolder(dir: string, samplePath?: string | null): CheckResult {
  const pkg = readPackageFolder(dir)
  let data: SampleData | null = null
  const findings: Finding[] = []
  if (samplePath) {
    try { data = loadSampleData(samplePath) } catch (e) {
      findings.push({ rule: 'sample-data', severity: 'error', where: samplePath, message: `見本データを読めません: ${(e as Error).message}` })
    }
  }
  const result = checkPackage(pkg, data)
  return { ...result, findings: [...findings, ...result.findings, ...leftOutFindings(dir, result), ...connectorFindings(result, samplePath ?? null)] }
}

/** Against the version just before this one in the same repository (none: a first version, nothing to say). */
function leftOutFindings(dir: string, now: CheckResult): Finding[] {
  if (!now.manifest || !now.manifest.compute) return []
  const earlierDir = versionBefore(dir)
  if (!earlierDir) return []
  const name = basename(earlierDir)
  let earlier: PackageFiles | null = null
  try { earlier = readPackageFolder(earlierDir) } catch { /* said below, like a package that does not parse */ }
  const parsed = !earlier || earlier.manifest === null ? null
    : validatePluginPackage({ manifest: earlier.manifest, types: earlier.types, mapping: earlier.mapping, steps: earlier.steps, ui: earlier.ui, functions: earlier.functions, programs: earlier.programs, pages: earlier.pages, typeRules: true })
  if (!parsed?.ok) {
    return [{ rule: 'left-out-choice', severity: 'info', where: name, message: '前の版を読めないので、新しく足した選択肢や状態が計算から抜けていないかは確かめていません' }]
  }
  return leftOutChoices(parsed.value, { manifest: now.manifest, types: now.types, functions: now.pkg.functions })
    .map((l): Finding => ({ rule: 'left-out-choice', severity: l.certain ? 'warning' : 'info', where: l.where, message: `${name} から: ${l.message}` }))
}

export function checkPackage(pkg: PackageFiles, data: SampleData | null): CheckResult {
  const findings: Finding[] = []
  const add = (rule: RuleId, severity: Severity, where: string, message: string) => findings.push({ rule, severity, where, message })
  for (const p of pkg.layoutProblems) add('package', 'error', pkg.folderName, p)
  if (pkg.manifest === null) return { findings, manifest: null, types: {}, fingerprint: null, pkg }
  const parsed = validatePluginPackage({ manifest: pkg.manifest, types: pkg.types, mapping: pkg.mapping, steps: pkg.steps, ui: pkg.ui, functions: pkg.functions, programs: pkg.programs, pages: pkg.pages, typeRules: true })
  if (!parsed.ok) {
    for (const e of parsed.errors) add('package', 'error', 'plugin.yaml', e + typeNameMatch(e, pkg.manifest))
    return { findings, manifest: null, types: {}, fingerprint: fingerprintOf(pkg), pkg }
  }
  const { manifest, types } = parsed.value
  if (manifest.role !== 'business') add('package', 'error', 'plugin.yaml', 'この道具は業務のプラグイン用です（service のある宣言はつなぎ先です）')
  if (`${manifest.id}@${manifest.version}` !== pkg.folderName) add('package', 'error', pkg.folderName, `フォルダ名は宣言の id と version に合わせて「${manifest.id}@${manifest.version}」にしてください`)
  if (manifest.contract < 2) add('package', 'warning', 'plugin.yaml', 'contract: 2 にすると手順・役割・画面が書けます')

  findings.push(...flowFindings(manifest, types))
  findings.push(...waitingFindings(manifest, types))
  findings.push(...aiMakeFindings(types, manifest.steps), ...askedAiFindings(types))
  findings.push(...procedureFindings(manifest, types, pkg.steps))
  findings.push(...writtenBackFindings(manifest, types, pkg.mapping))
  findings.push(...createFindings(types))
  findings.push(...serverRefusalFindings(manifest, types))
  findings.push(...sheetWordFindings(manifest, types))
  findings.push(...seenNumberFindings(types))
  findings.push(...ruleFindings(manifest, types))
  findings.push(...computeRecordFindings(manifest))
  findings.push(...roleFindings(manifest, types, data))
  findings.push(...settingFindings(manifest, pkg))
  findings.push(...uiFindings(manifest, types, pkg))
  if (data) for (const p of sampleDataProblems(data, manifest, typesWithCore(types))) add('sample-data', 'error', 'sample', p)
  return { findings, manifest, types, fingerprint: fingerprintOf(pkg), pkg }
}

/** The core refuses an answer naming a record the function was not given (`computeAnswerProblem`), and the declaration does not say of which type a `record` is. */
export function computeRecordFindings(manifest: PluginManifest): Finding[] {
  return Object.entries(manifest.compute ?? {}).flatMap(([name, c]) => Object.entries(c.output).flatMap(([list, o]): Finding[] => {
    const records = o.kind === 'list' ? Object.entries(o.of).filter(([, kind]) => kind === 'record').map(([k]) => k) : []
    const where = `plugin.yaml: compute.${name}.output.${list}`
    if (records.length > 0 && c.reads.length === 0) {
      return [{ rule: 'compute-record', severity: 'error', where, message: `関数「${c.label}」は記録の id（${records.join('・')}）を答えますが、読む型がありません。答えられるのは reads に書いた型の記録だけなので、動かすと必ず断られます。reads にその型を足してください` }]
    }
    // `order` for the type `sales_order` is how such a value is usually named.
    const named = (types: readonly string[], k: string) => types.find(t => t === k || t.endsWith(`_${k}`))
    return records.flatMap((k): Finding[] => {
      const type = named(c.reads, k) ? undefined : named(manifest.types, k)
      return type === undefined ? [] : [{ rule: 'compute-record', severity: 'warning', where: `${where}.${k}`, message: `関数「${c.label}」の答え「${k}」は、型「${type}」の記録の id のようですが、reads に「${type}」がありません。答えられるのは reads に書いた型の記録だけで、ほかの型の id は動かすと断られます。reads に足すか、id でなく文字で渡すなら text にしてください` }]
    })
  }))
}

/**
 * For the core's refusal of a type name (typeNameLayerProblem), which part of the name it matched: the core says
 * only that the name carries the plugin's name or a layer word, and `cost_entry` in `fde-cost` left the FDE guessing.
 * Asks the core's own judgement (`carriesPluginId`); empty for any other message.
 */
export function typeNameMatch(message: string, manifestText: string): string {
  const name = /^型の名前「([^」]+)」に(プラグインの名前|置き場所)/.exec(message)
  if (!name) return ''
  const words = name[1].split('_').filter(Boolean)
  if (name[2] === 'プラグインの名前') {
    const id = /^id:\s*([a-z0-9-]+)\s*$/m.exec(manifestText)?.[1] ?? ''
    if (name[1] === id.replace(/-/g, '_')) return `（当たったところ: 型の名前がプラグインの id「${id}」と同じです）`
    return id && carriesPluginId(name[1], id) ? `（当たったところ: プラグインの id「${id}」がそのまま入っています。単語が1つ同じなだけなら使えます）` : ''
  }
  const hit = words.filter(w => TYPE_LAYER_WORDS.includes(w))
  return hit.length ? `（当たったところ: 「${hit.join('」「')}」は置き場所を表す言葉です。この言葉を外してください）` : ''
}

export function ruleFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>): Finding[] {
  return [...typeRuleFindings(manifest, types), ...emptyGuardFindings(types), ...createAndUniqueFindings(types)]
}

/** What `unique` does, said once per key (shared/core/type-create.ts); a `create_who` role is the package check's. */
function createAndUniqueFindings(types: Record<string, TypeDefinition>): Finding[] {
  return Object.entries(types).flatMap(([name, t]) => Object.entries(t.unique ?? {}).map(([key, k]): Finding => ({
    rule: 'unique', severity: 'info', where: `types/${name}.md: unique.${key}`,
    message: `${k.fields.map(f => `「${t.fields[f].label}」`).join('×')}が同じ記録は、サーバーが1つだけにします（画面・AI・取り込みのどれからでも。取り込みでは2つ目を飛ばします）。どれかが空の記録は数えません`,
  })))
}

/** A `who_unless` that may hold nothing back where the action is pressed (told only: an empty field may be meant to). */
function emptyGuardFindings(types: Record<string, TypeDefinition>): Finding[] {
  return Object.entries(types).flatMap(([name, t]) => emptyGuards(t).map((g): Finding => ({
    rule: 'type-rule', severity: 'info', where: `types/${name}.md: actions.${g.action}.who_unless`,
    message: `「${t.fields[g.field].label}」（${g.field}）は、${g.states.map(s => `「${t.stateLabels?.[s] ?? s}」`).join('・')} でまだ空のことがあります。空の間は、who_unless は操作「${t.actions[g.action].label}」を止めません。空なら押せてよい時は、このままで構いません。止めたい時は、その状態に入る操作の args に、省けない引数としてこの欄を足してください`,
  })))
}

function typeRuleFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>): Finding[] {
  return Object.entries(types).filter(([, t]) => t.rules).flatMap(([name, t]): Finding[] => {
    const where = `types/${name}.md: rules`
    return [
      ...unreachableNeeds(manifest, t).map((u): Finding => ({
        rule: 'type-rule', severity: 'warning', where: `${where}.${u.rule}`,
        message: `決まり「${u.rule}」が求める欄 ${u.fields.map(f => `「${t.fields[f].label}」（${f}）`).join('・')} を、後から入れる操作がありません。足りないと断られた人が直せないので、その欄を args に持つ操作を足してください`,
      })),
    ]
  })
}

/** The bridge script's helpers for the AI's runs and the consultation (ui-parts/acb-bridge.js). */
const BRIDGE_HELPERS: readonly string[] = ['runs.start', 'runs.list', 'runs.watch', 'runs.answer', 'runs.stop', 'runs.confirm', 'screen.context', 'consult.watch']
/** Words of a chat with the AI drawn by the screen itself (its own input, log or panel). */
const CHAT_RE = /AI\s*に(?:相談|聞く|質問|話しかけ)|チャット|\b(?:chat|consult)[-_ ]?(?:panel|box|input|log|messages?|send)\b|相談(?:する|欄|の欄)/i
/** A person on a plugin's screen: the call its bridge makes. */
const ON_SCREEN = { from: 'plugin', by: 'person' } as const

export const fromStates = (t: TypeDefinition, from: string[] | null): string[] => from ?? t.states.filter(s => !t.final.includes(s))
/** A person may run it: `who` names someone other than the AI or the system, and a person's screen may call it. */
export const byAPerson = (a: ActionDef): boolean => a.who.some(w => w !== 'ai' && w !== 'system') && (reaches(a, { from: 'core', by: 'person' }) || reaches(a, ON_SCREEN))
/** The fields through which a record is someone's turn (plugin-steps.ts: an `ai_turn` step runs for its assignee or next actor). */
const TURN_FIELDS = ['assignee', 'next_actor']

/** What is open in a type's flow, state by state: said by the check here, and by the flow picture (flow.ts) in a client's words. */
export interface StateProblem { kind: 'no-way-out' | 'not-reached' | 'ai-no-human'; state: string }

export function stateProblems(t: TypeDefinition): StateProblem[] {
  const actions = Object.values(t.actions)
  // A type without actions (a 相手, a reference list) is not a flow: nothing waits on it.
  if (actions.length === 0) return []
  const out: StateProblem[] = []
  const leaves = (s: string) => actions.some(a => fromStates(t, a.from).includes(s) && a.to !== null && a.to !== s)
  // Reachable: walked from where records start (a loop of states nothing enters is not reached).
  const reached = new Set<string>([...(t.initial ? [t.initial] : []), ...(t.createStates ?? [])])
  for (let grew = true; grew;) {
    grew = false
    for (const a of actions) {
      if (a.to && !reached.has(a.to) && fromStates(t, a.from).some(s => reached.has(s))) { reached.add(a.to); grew = true }
    }
  }
  for (const state of t.states) {
    if (!t.final.includes(state) && !leaves(state)) out.push({ kind: 'no-way-out', state })
    if (!reached.has(state) && t.initial !== null) out.push({ kind: 'not-reached', state })
  }
  for (const state of aiTurnStates(t)) {
    // A person takes the work back: an action they can run from a screen that moves the record out of the AI's state.
    if (!actions.some(a => fromStates(t, a.from).includes(state) && byAPerson(a) && a.to !== null && a.to !== state)) out.push({ kind: 'ai-no-human', state })
  }
  return out
}

const STATE_FINDINGS: Record<StateProblem['kind'], { rule: RuleId; severity: Severity; say: (state: string) => string }> = {
  'no-way-out': { rule: 'dead-end', severity: 'error', say: s => `状態「${s}」は終わりの状態ではないのに、ここから動く操作がありません。仕事がここで止まったままになります（final に入れるか、出ていく操作を足してください）` },
  'not-reached': { rule: 'dead-end', severity: 'warning', say: s => `状態「${s}」にはどの操作でもたどり着きません` },
  'ai-no-human': { rule: 'ai-turn-no-human', severity: 'error', say: s => `状態「${s}」は AI の番ですが、人がこの状態から先へ動かす操作がありません。AI が止まったとき、人が引き取れません（who に担当などの人を入れ、via に screen か plugin を含み、to で別の状態へ移る操作を足してください）` },
}

/** Dead ends, unreachable states, AI turns nobody can take back, steps that never start. */
export function flowFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>): Finding[] {
  const out: Finding[] = []
  for (const [name, t] of Object.entries(types)) {
    for (const p of stateProblems(t)) {
      const { rule, severity, say } = STATE_FINDINGS[p.kind]
      out.push({ rule, severity, where: `types/${name}.md: ${p.state}`, message: say(p.state) })
    }
  }
  const all = typesWithCore(types)
  const turns = Object.entries(manifest.steps).flatMap(([name, s]) => (s.start === 'ai_turn' && s.for ? [{ name, label: s.label, ...s.for }] : []))
  for (const [i, { type, state }] of turns.entries()) {
    const steps = turns.filter(x => x.type === type && x.state === state)
    if (steps.length < 2 || steps[0] !== turns[i]) continue
    const label = types[type]?.stateLabels?.[state] ?? state
    out.push({
      rule: 'same-turn', severity: 'warning', where: `plugin.yaml: steps.${steps.map(s => s.name).join(', ')}`,
      message: `手順${steps.map(s => `「${s.label}」`).join('と')}は、同じ記録の同じ状態「${label}」で始まります。片方が記録を動かすと、もう片方は途中で終わり、人への質問も取り消されます。`
        + '並べて進めるなら、子の記録に分けてください。順に進めるなら、状態を分けてください（README「人の答えを待つ間も、ほかを進める」）',
    })
  }
  for (const [sname, step] of Object.entries(manifest.steps)) {
    const where = `plugin.yaml: steps.${sname}`
    const parent = isSettledStep(step) ? types[step.when.about] : undefined
    if (isSettledStep(step) && parent) {
      const { about, state } = step.when
      const label = parent.stateLabels?.[state] ?? state
      // It starts once each time an action brings the record there: with none, what stopped halfway is never done again.
      if (!Object.values(parent.actions).some(a => byAPerson(a) && a.to === state && fromStates(parent, a.from).some(s => s !== state))) {
        out.push({ rule: 'dead-end', severity: 'warning', where, message: `手順「${step.label}」は、「${parent.label}」が「${label}」になるたびに1回だけ始まりますが、人が「${label}」に戻す操作がないので、やり直せません。ほかの状態から to: ${state} で戻す操作を、types/${about}.md に足してください` })
      }
      // Its assignee's AI may not come (turned off, a PC that is not opened): they are told that they can go on themselves.
      if (!(step.actions ?? []).some(n => { const a = parent.actions[n.slice(about.length + 1)]; return a && byAPerson(a) })) {
        out.push({ rule: 'dead-end', severity: 'warning', where, message: `手順「${step.label}」の結果を書く操作は AI だけのものなので、AI が始められない時（自動を切っている・PC を開かない）に、担当が自分で進められません。actions の操作の who に assignee を足してください` })
      }
    }
    // Only the record tells who reads it, so the server decides at the write; here its maker hears of it before anything runs.
    if (isReplyStep(step)) {
      const def = types[step.when.about]
      for (const n of step.actions ?? []) {
        const a = def?.actions[n.slice(step.when.about.length + 1)]
        if (!a) continue
        const words = [...Object.entries(a.args).filter(([, kind]) => holdsWords(kind)).map(([f]) => def.fields[f]?.label ?? f), ...(a.note === 'required' ? ['メモ'] : [])]
        if (words.length > 0) {
          out.push({ rule: 'reply-words', severity: 'warning', where, message: `手順「${step.label}」の操作「${a.label}」は「${words.join('・')}」に文を書きます。返信は送った本人だけに届いた物なので、ほかの人も読む記録には、この手順の AI は文を書けません（書こうとすると断られます）。日付・数・選ぶ欄・はい/いいえ にして、文は返事の下書きに書かせてください。本人だけの記録で使うなら、文の欄を optional にしてください` })
        }
      }
    }
    // The core's one rule: the server refuses such a version at install, and the app would skip the step.
    for (const said of stepRunNameProblems({ id: manifest.id, steps: { [sname]: null } })) {
      out.push({ rule: 'step-name', severity: 'error', where, message: `${said}。ACB はこの版を入れられません。手順の名前（steps の見出し）を短くしてください` })
    }
    // A run with nobody there, without `approvals`: a write automatic for a person is prepared for that person to
    // check; what always asks is not its to use. The plugin alone knows only money for sure (the rest is the connector's
    // and the company's mapping's).
    if (step.start === 'ai_turn' && step.tools.includes('plugin_operations') && !step.tools.includes('approvals')) {
      const used = Object.entries(manifest.uses?.operations ?? {}).filter(([, u]) => u.who.includes('ai'))
      const money = used.filter(([, u]) => u.movesMoney).map(([n]) => n)
      if (money.length > 0) {
        out.push({ rule: 'outside-no-approvals', severity: 'warning', where, message: `手順「${step.label}」は人がいない回に進みますが、tools に approvals がないので、お金の動く操作（${money.join('、')}）を使えません。使うなら tools に approvals を足してください` })
      } else if (used.length > 0) {
        out.push({ rule: 'outside-no-approvals', severity: 'info', where, message: `手順「${step.label}」が人がいない回に書き込むものは、人が確かめて押すまでの準備になります。いつも承認が要る操作（新しく作る・社外の人に届くなど）と、会社の設定で承認が要る欄は、tools に approvals がないこの手順では使えません` })
      }
    }
    const unsaid = step.tools.includes('records') ? (['actions', 'creates'] as const).filter(k => step[k] === undefined) : []
    if (unsaid.length > 0) {
      out.push({ rule: 'step-records', severity: 'info', where, message: `手順「${step.label}」が自動で進む時に、AI が使える操作（actions）と作ってよい型（creates）のうち、${unsaid.join(' と ')} が書かれていません。書くと、AI はその分だけに限られます（画面 ui のあるプラグインは、README の注意を見てください）` })
    }
    for (const name of step.actions ?? []) {
      const [type, action] = name.split('.')
      const a = all.get(type)?.actions[action]
      if (a && (!a.who.includes('ai') || !reaches(a, { from: 'run', by: 'ai' }))) {
        out.push({ rule: 'step-records', severity: 'error', where, message: `手順「${step.label}」の actions「${name}」は、自動で進む AI には動かせません（型の who に ai、via があれば run を足すか、actions から外してください）` })
      }
    }
    // A step started by `when` runs for its one responsible person, chosen once the plugin is in: no record's person to find.
    if (step.start !== 'ai_turn' || !step.for) continue
    const t = Object.prototype.hasOwnProperty.call(types, step.for.type) ? types[step.for.type] : null
    if (t && !TURN_FIELDS.some(f => t.fields[f]?.kind === 'person')) {
      out.push({ rule: 'ai-turn-no-human', severity: 'error', where: `plugin.yaml: steps.${sname}`, message: `手順「${step.label}」は AI の番で始まりますが、型「${step.for.type}」に担当（assignee）も次に動く人（next_actor）の欄もありません。だれの PC の AI も始めません` })
    }
  }
  return out
}

/** A `who` entry that names people the company chose: a business role, a department's manager, an admin (`system`: nobody). */
const isChosen = (w: string): boolean => roleOfWho(w) !== null || w === 'dept_manager' || w === 'admin' || w === 'system'

/** A copied choice's cell says its word on screen (`sheetCell`): two options that read the same are one in the sheet. */
export function sheetWordFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>): Finding[] {
  const out: Finding[] = []
  const copied = new Set(Object.values(manifest.sheets ?? {}).flatMap(s => s.fields.map(f => `${s.type}\n${f}`)))
  for (const key of copied) {
    const [type, name] = key.split('\n')
    const field = types[type]?.fields[name]
    if (field?.kind !== 'choice') continue
    const options = field.options ?? []
    const word = (o: string) => { const cell = sheetCell(o, field); return 'text' in cell ? cell.text : o }
    const alike = options.flatMap((o, i) => options.slice(i + 1).filter(p => word(o) === word(p)).map(p => `「${o}」と「${p}」`))
    if (alike.length > 0) out.push({ rule: 'sheet-words', severity: 'warning', where: `types/${type}.md: fields.${name}`, message: `欄「${field.label}」の選択肢 ${alike.join('・')} は、画面での言葉（option_labels。無ければ値そのもの）が同じです。会社の表にはこの言葉が写るので、表の式で見分けられません。違う言葉にしてください` })
  }
  return out
}

/** Without the number's heading the app cannot say by itself whose page it read, so nothing is kept without a press. */
export function seenNumberFindings(types: Record<string, TypeDefinition>): Finding[] {
  return Object.entries(types).flatMap(([type, t]) => Object.entries(t.fields).flatMap(([name, f]): Finding[] => (f.seenOnSite && !f.seenOnSite.keyHeading
    ? [{ rule: 'seen-number', severity: 'info', where: `types/${type}.md: fields.${name}`, message: `欄「${f.label}」は、サイトで見るたびに人が確かめます。seen_on_site に key_heading（サイトで番号の横や上に書いてある見出し）を書くと、2件目から押さずに済みます` }]
    : [])))
}

/** What only chosen people may set or reach by an action, but anyone who makes a record may give at once. */
export function createFindings(types: Record<string, TypeDefinition>): Finding[] {
  const out: Finding[] = []
  for (const [name, t] of Object.entries(types)) {
    // Records that are files are never made through the server's create.
    if (t.storage === 'file') continue
    const actions = Object.values(t.actions)
    // Whoever else may do it (`ok_from`, `who_fallback`) counts too.
    const whoOf = (a: ActionDef) => [...a.who, ...(a.okFrom ?? []), ...(a.whoFallback ?? [])]
    // `create_who` narrowed to people who may give it later anyway: making the record gives no one anything new.
    const creatorsMay = (some: ActionDef[]) => t.createWho !== undefined && t.createWho.every(c => some.some(a => whoOf(a).includes(c)))
    const onlyChosen = (some: ActionDef[]) => some.length > 0 && some.every(a => whoOf(a).every(isChosen)) && !creatorsMay(some)
    const fields = Object.entries(t.fields).filter(([f, d]) => d.source === 'server' && !d.money && !d.onCreate
      && onlyChosen(actions.filter(a => Object.prototype.hasOwnProperty.call(a.args, f)))).map(([f]) => f)
    if (fields.length > 0) {
      out.push({ rule: 'open-create', severity: 'warning', where: `types/${name}.md: fields`, message: `欄 ${fields.map(f => `「${t.fields[f].label}」（${f}）`).join('・')} は、決められた役割の人だけが操作で入れる欄ですが、記録を作る時はだれでも入れられます（who が守るのは、作った後の変更だけです）。作る時に入れさせない欄には on_create: refuse を書いてください` })
    }
    const states = (t.createStates ?? []).filter(s => s !== t.initial && onlyChosen(actions.filter(a => a.to === s)))
    if (states.length > 0) {
      out.push({ rule: 'open-create', severity: 'warning', where: `types/${name}.md: create_states`, message: `状態 ${states.map(s => `「${s}」`).join('・')} は、決められた役割の人だけが操作で進める状態ですが、create_states にあるので、だれでも最初からこの状態で記録を作れます。create_states から外してください` })
    }
  }
  return out
}

/** Every `who` entry the flow uses, with where. */
function whoUses(manifest: PluginManifest, types: Record<string, TypeDefinition>): Array<{ who: string; where: string }> {
  const out: Array<{ who: string; where: string }> = []
  for (const [tn, t] of Object.entries(types)) for (const [an, a] of Object.entries(t.actions)) for (const w of a.who) out.push({ who: w, where: `types/${tn}.md: ${an}` })
  for (const [tn, t] of Object.entries(types)) for (const [rn, rule] of Object.entries(t.rules ?? {})) if (rule.okBy) out.push({ who: readOkBy(rule.okBy).who, where: `types/${tn}.md: rules.${rn}` })
  for (const [on, use] of Object.entries(manifest.uses?.operations ?? {})) for (const w of use.who) out.push({ who: w, where: `plugin.yaml: operations.${on}` })
  for (const [sn, s] of Object.entries(manifest.settings)) if (s.kind === 'role') out.push({ who: `role:${s.default}`, where: `plugin.yaml: settings.${sn}` })
  return out
}

export function roleFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>, data: SampleData | null): Finding[] {
  const out: Finding[] = []
  const uses = whoUses(manifest, types)
  const used = new Set(uses.map(u => roleOfWho(u.who)).filter((r): r is string => r !== null))
  for (const role of Object.keys(manifest.roles)) {
    if (!used.has(role)) out.push({ rule: 'role-unassigned', severity: 'warning', where: `plugin.yaml: roles.${role}`, message: `役割「${manifest.roles[role].label}」（${role}）はどの操作・設定でも使われていません` })
  }
  for (const role of used) {
    if (!Object.prototype.hasOwnProperty.call(manifest.roles, role)) continue // the core's validation already said so
    const where = uses.filter(u => roleOfWho(u.who) === role).map(u => u.where).join('、')
    if (!data) {
      out.push({ rule: 'role-unassigned', severity: 'warning', where, message: `役割「${role}」を持つ人を見本データで確かめられません（--data で見本の会社を渡してください）` })
      continue
    }
    const held = data.roles?.[role]
    const holders = (Array.isArray(held) ? held : []).filter(h => data.people.some(p => p.id === h))
    if (holders.length === 0) {
      out.push({ rule: 'role-unassigned', severity: 'error', where, message: `役割「${manifest.roles[role].label}」（${role}）を見本の会社で持つ人がいません。この役割の承認や番は誰にも届きません（見本データの roles に人を入れてください。本番では会社の管理画面で割り当てます）` })
    }
  }
  if (data) {
    for (const u of uses) {
      if (u.who === 'dept_manager' && !data.people.some(p => p.deptManager)) {
        out.push({ rule: 'role-unassigned', severity: 'warning', where: u.where, message: '部署の管理役（dept_manager）が見本の会社にいません' })
      }
    }
  }
  return out
}

export function settingFindings(manifest: PluginManifest, pkg: PackageFiles): Finding[] {
  const out: Finding[] = []
  const texts = [...Object.values(pkg.steps), ...pkg.files.filter(f => /\.(?:html|js|mjs|json)$/.test(f.path)).map(f => Buffer.from(f.bytes).toString('utf8'))]
  for (const [name, s] of Object.entries(manifest.settings)) {
    const mentioned = texts.some(t => new RegExp(`\\b${name}\\b`).test(t))
    // Nowhere mentioned: dead weight the FDE can act on (warning). Mentioned: only the core's gap (info).
    out.push({
      rule: 'setting-unread',
      severity: mentioned ? 'info' : 'warning',
      where: `plugin.yaml: settings.${name}`,
      message: mentioned
        ? `設定「${s.label}」: いまの本体は会社の設定値をまだ読みません（手順書・画面が言及していても、値は届きません）`
        : `設定「${s.label}」: いまの本体は会社の設定値をまだ読まず、手順書・画面のどこにも出てきません。宣言だけで何にも効きません`,
    })
  }
  return out
}

/** A `call('op', {...})` in a screen's code: the op and the text of its arguments. */
interface UiCall { file: string; line: number; op: string | null; args: string }

const CALL_RE = /\bcall\s*(?:\?\.\s*)?\(\s*/g
/** The calls a screen's scripts make through `acb.call` (or any `.call(`/`call(` whose first argument is a quoted op). */
export function uiCalls(file: string, text: string): UiCall[] {
  const out: UiCall[] = []
  for (const m of text.matchAll(CALL_RE)) {
    const start = (m.index ?? 0) + m[0].length
    const rest = text.slice(start, start + 2000)
    const q = /^(['"`])([^'"`]*)\1/.exec(rest)
    // `fn.call(this, …)` (Function.prototype.call) is not a bridge call; nor is `x.call(…)` on any receiver but `acb`
    // with no quoted op (`Object.prototype.hasOwnProperty.call(TABLE, key)` in a screen that looks values up).
    if (!q && /^(this|null|undefined)\b/.test(rest)) continue
    const receiver = /(?:([A-Za-z_$][\w$]*)|\S)\s*\.\s*$/.exec(text.slice(Math.max(0, (m.index ?? 0) - 80), m.index))
    if (!q && receiver && receiver[1] !== 'acb') continue
    let depth = 0
    let end = rest.length
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i]
      if (c === '(' || c === '{' || c === '[') depth++
      else if (c === ')' || c === '}' || c === ']') { if (depth === 0) { end = i; break } depth-- }
    }
    // `call(op, args) {` defines a method (the bridge part itself): not a call.
    if (!q && /^\s*\{/.test(rest.slice(end + 1))) continue
    out.push({ file, line: text.slice(0, m.index).split('\n').length, op: q ? q[2] : null, args: rest.slice(q ? q[0].length : 0, end) })
  }
  return out
}

/**
 * A screen that picks the op from a table (`acb.call(OPS[kind], …)`) declares the ops it may pick, in a comment
 * anywhere in the file: `// acb-kit ops: records.query, records.act`. The declared ops are checked against the
 * bridge instead of each call; without one, the calls the checker cannot read are mentioned once for the file.
 */
export const OPS_DECLARATION_RE = /acb-kit ops:\s*([a-z._]+(?:\s*,\s*[a-z._]+)*)/

/** An op newer than the screen's bridge version (`ui.bridge`): an app that shows the screen may not know it. */
export function newerOpProblem(op: string, bridge: number): string | null {
  // Null: an op the app answers itself (`ui.open`), or one no version has, which the op check names.
  const since = bridgeVersionOf(op)
  return since !== null && since > bridge ? `「${op}」は ui の bridge: ${since} の画面だけで使えます（この画面は bridge: ${bridge}。古いアプリが画面を出し、呼び出しで断られます）` : null
}

function unnamedOpFindings(file: string, text: string, lines: number[], bridge: number): Finding[] {
  const all = [...text.matchAll(new RegExp(OPS_DECLARATION_RE.source, 'g'))]
  if (all.length > 0) return all.flatMap(declared => {
    const line = text.slice(0, declared.index).split('\n').length
    const ops = declared[1].split(',').map(o => o.trim())
    return [
      ...ops.filter(o => !BRIDGE_OPS.includes(o))
        .map(o => ({ rule: 'ui-op' as const, severity: 'error' as const, where: `${file}:${line}`, message: `宣言した「${o}」は橋にない操作です。使えるのは ${BRIDGE_OPS.join(' / ')} だけです` })),
      ...ops.filter(o => BRIDGE_OPS.includes(o)).flatMap(o => {
        const problem = newerOpProblem(o, bridge)
        return problem ? [{ rule: 'ui-op' as const, severity: 'error' as const, where: `${file}:${line}`, message: problem }] : []
      }),
    ]
  })
  if (lines.length === 0) return []
  return [{
    rule: 'ui-op', severity: 'info', where: `${file}:${lines[0]}`,
    message: `操作名が文字で書かれていない呼び出しが ${lines.length} か所あり（${lines.join('・')} 行目）、ここでは確かめられません（acb-kit test-ui で実際に呼んで確かめます）。表から引いているときは、ファイルに「// acb-kit ops: records.query, records.act」のように使う操作を書くと、その操作を確かめてこの案内は出なくなります`,
  }]
}

const NETWORK_PATTERNS: Array<{ re: RegExp; what: string }> = [
  { re: /\bfetch\s*\(/, what: 'fetch（画面からは外にも本体にもつながりません。橋の acb.call を使います）' },
  { re: /\bXMLHttpRequest\b/, what: 'XMLHttpRequest（画面からは通信できません）' },
  { re: /\bnew\s+WebSocket\b|\bEventSource\b/, what: 'WebSocket / EventSource（画面からは通信できません）' },
  { re: /\bsendBeacon\b/, what: 'sendBeacon（画面からは通信できません）' },
  { re: /\b(?:localStorage|sessionStorage|indexedDB)\b|document\.cookie/, what: '保存（localStorage など）: 画面は何も保存できません' },
  { re: /\beval\s*\(|\bnew\s+Function\s*\(/, what: 'eval / new Function（画面の決まりで止められます）' },
  { re: /\bimport\s*\(\s*['"`]https?:/, what: '外の場所からの読み込み' },
]

/**
 * What the frame (`sandbox="allow-scripts"` only) ignores: no error the screen can catch, nothing on the screen.
 * `re` finds it named as the window's (called, or handed on: `addEventListener('click', window.print)`); `bare`, called by its name alone.
 */
const SILENT_PATTERNS: Array<{ re: RegExp; bare?: RegExp; name?: string; what: string }> = [
  ...([
    ['print', '印刷（print）は、画面の中では何も起きません。印刷の窓を開く橋の操作はまだありません。印刷のボタンは置かず、画面で読める形に出してください'],
    ['alert', 'alert は、画面の中では何も出ません。知らせる文は、画面の中の文字か <dialog> の showModal() で出してください'],
    ['confirm', 'confirm は、画面の中では何も出ず、いつも「いいえ」（false）になります。確かめる窓は <dialog> の showModal() で作ってください'],
    ['prompt', 'prompt は、画面の中では何も出ず、いつも空（null）になります。入力の欄は、画面の中か <dialog> の showModal() に作ってください'],
  ] as const).map(([name, what]) => ({
    name, what,
    re: new RegExp(`\\b(?:window|globalThis|self)\\s*(?:\\?\\.|\\.)\\s*${name}\\b(?!\\s*=(?!=))`, 'g'),
    // Not a member (`x.confirm(`), and not a definition (`confirm() {`).
    bare: new RegExp(`(?<![\\w$.]|\\bfunction\\s+)${name}\\s*\\((?![^()]*\\)\\s*\\{)`, 'g'),
  })),
  {
    re: /\.download\s*=(?!=)|\bsetAttribute\s*\(\s*['"`]download['"`]|<a\b[^>]*\sdownload(?=[\s=>])|\bcreateObjectURL\s*\(|\bshowSaveFilePicker\s*\(/g,
    what: 'ファイルの保存（download・Blob の URL）は、画面の中では何も起きません。ファイルを保存する橋の操作はまだありません。画面には表や文字で出して選んでコピーできる形にし、ファイルが要る時は手順（AI の仕事）で作ってください',
  },
]

/** A library the plugin carries, not the FDE's own code: by its place, its name or the licence note it starts with. */
const isLibrary = (path: string, text: string): boolean =>
  /(?:^|\/)(?:vendors?|third[-_]party)\/|[.-]min\.m?js$/.test(path) || /^\s*\/(?:\*!|\*[^]{0,400}?@license|\/!)/.test(text)
/** A line nobody writes by hand: minified code, a library's too (without its name saying so). */
const MINIFIED_LINE = 1000

/** Quoted text blanked (same length): a word in a sentence is not a call. */
const withoutStrings = (code: string): string => code.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, q => ' '.repeat(q.length))

/** The scripts of a page share their top level: a function of this name made there is the one called everywhere. */
const definedForAll = (code: string, name: string): boolean =>
  new RegExp(`^(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\b|^(?:export\\s+)?(?:const|let|var)\\s+(?:${name}\\b|\\{[^}]*\\b${name}\\b[^}]*\\})|^import\\b[^;'"]*\\b${name}\\b`, 'm').test(code)
/** The name is also made inside a function, or handed to one: which of the two a call means is not read here. */
const definedInside = (code: string, name: string): boolean =>
  new RegExp(`\\bfunction\\s+${name}\\b|\\b(?:const|let|var)\\s+(?:${name}\\b|\\{[^}]*\\b${name}\\b[^}]*\\})|\\([^()]*\\b${name}\\b[^()]*\\)\\s*(?:=>|\\{)|\\b${name}\\s*=>`).test(code)

function silentFindings(path: string, text: string, isScript: boolean, own: Set<string>): Finding[] {
  const code = isScript ? withoutComments(text) : text.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '))
  const calls = isScript ? withoutStrings(code) : ''
  const texts = code.split('\n')
  const library = isScript && isLibrary(path, text)
  return SILENT_PATTERNS.flatMap(p => {
    const lineOf = (m: RegExpMatchArray) => code.slice(0, m.index).split('\n').length
    const named = [...(p.name ? calls : code).matchAll(p.re)].map(lineOf)
    const bare = p.bare && !own.has(p.name!) ? [...calls.matchAll(p.bare)].map(lineOf) : []
    const unsure = p.name !== undefined && definedInside(calls, p.name)
    const carried = (l: number) => library || (isScript && texts[l - 1].length > MINIFIED_LINE)
    const say = (severity: Severity, found: number[], before = ''): Finding[] => {
      const lines = [...new Set(found)].sort((a, b) => a - b)
      const all = lines.length > 1 ? `（${lines.slice(0, 10).join('・')} 行目${lines.length > 10 ? ' ほか' : ''}）` : ''
      return lines.length ? [{ rule: 'ui-silent', severity, where: `${path}:${lines[0]}`, message: `${before}${p.what}${all}` }] : []
    }
    const written = bare.filter(l => !carried(l))
    return [
      ...say('error', [...named.filter(l => !carried(l)), ...(unsure ? [] : written)]),
      ...say('info', unsure ? written : [], `自分で作った ${p.name} を呼んでいるなら、そのままで構いません。`),
      ...say('info', [...named, ...bare].filter(carried), '同梱のライブラリの中にあります。この画面で使っていなければ、そのままで構いません。'),
    ]
  })
}

/** A script with its comments blanked (line numbers kept), so a comment's `fetch()` or example call is not read as code. */
export function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/gm, (m, pre: string) => pre + ' '.repeat(m.length - pre.length))
}

/** What a screen of `PRESS_NEEDS_UI_APP` on must do, told with its ui-app note (README 「変える操作は、人が押したときだけ」). */
const PRESS_NOTE = '。また、この画面では、記録を変える操作と開く操作は、人が画面のボタンを押したその場で呼んだ時だけ通ります。開いた時・タイマーで保存する書き方は断られます（NOT_PRESSED）。入力欄を離れた時・ドラッグや選択を変えた時の保存は、通る時と断られる時があるので頼らないでください'

export function uiFindings(manifest: PluginManifest, types: Record<string, TypeDefinition>, pkg: PackageFiles): Finding[] {
  const out: Finding[] = []
  const pluginActionsViaPlugin = new Map<string, boolean>()
  for (const t of Object.values(types)) for (const [an, a] of Object.entries(t.actions)) {
    pluginActionsViaPlugin.set(an, (pluginActionsViaPlugin.get(an) ?? false) || (reaches(a, ON_SCREEN) && a.approval !== 'prior'))
  }
  const opUses = manifest.uses?.operations ?? {}
  const screenBridge = manifest.ui?.bridge ?? 1
  // The app's own part a screen needs (`ui.app`): up to the app's number (the one copy, client/shared/plugin-bridge-ops.ts),
  // which the app reads to show the screen (screens.ts) and the server's runs.* ask for (RUNS_NEED_UI_APP). A later number
  // is shown by no app; any number is not shown by an app from before it, so it is told until every member has a new one.
  if (manifest.ui && manifest.ui.app !== null) {
    const app = manifest.ui.app
    out.push(app > APP_UI_VERSION
      ? { rule: 'ui-app', severity: 'error', where: 'plugin.yaml: ui.app', message: `ui の app は ${APP_UI_VERSION} までです。${app} の画面を出せるアプリはまだありません` }
      : app === 1
        // 1 is what an unwritten app means, but an app from before `ui.app` shows no screen that writes it.
        ? { rule: 'ui-app', severity: 'warning', where: 'plugin.yaml: ui.app', message: 'ui の app: 1 は書かないのと同じです。書くと、古いアプリの人には画面が出ません。消してください' }
        : { rule: 'ui-app', severity: 'warning', where: 'plugin.yaml: ui.app', message: `ui の app: ${app} の画面は、その版を持つ新しいアプリにだけ出ます。古いアプリの人には画面が出ません。使う人全員のアプリが新しくなったことを確かめてください${app >= PRESS_NEEDS_UI_APP ? PRESS_NOTE : ''}` })
  }
  const scripts = pkg.files.filter(f => /^ui\/.*\.m?js$/.test(f.path)).map(f => ({ path: f.path, text: Buffer.from(f.bytes).toString('utf8') }))
  const ownNames = new Set(SILENT_PATTERNS.flatMap(p => (p.name && scripts.some(s => !isLibrary(s.path, s.text) && definedForAll(withoutComments(s.text), p.name!)) ? [p.name] : [])))
  const creatable = new Set([...handedTypes(manifest, 'bridge')].flatMap(([type, h]) => (h.create ? [type] : [])))
  /** Once each, however many pages load the script. */
  const clashes = new Map<string, NameClash>()
  const byHand: Array<{ where: string; words: string }> = []
  for (const f of pkg.files) {
    if (!f.path.startsWith('ui/')) continue
    const isScript = /\.(?:js|mjs)$/.test(f.path)
    const isHtml = f.path.endsWith('.html')
    if (!isScript && !isHtml && !f.path.endsWith('.css')) continue
    const text = Buffer.from(f.bytes).toString('utf8')
    const lineOf = (idx: number) => text.slice(0, idx).split('\n').length
    // Outside addresses: the frame may load only its own package's files.
    for (const m of text.matchAll(/(?:src|href|action)\s*=\s*["']\s*(?:https?:)?\/\/[^"']+|url\(\s*["']?(?:https?:)?\/\/[^)]+\)|@import\s+["']?(?:https?:)?\/\//gi)) {
      out.push({ rule: 'ui-network', severity: 'error', where: `${f.path}:${lineOf(m.index ?? 0)}`, message: `外の場所を読み込もうとしています（${m[0].slice(0, 80)}）。画面は自分の包みのファイルしか読めません` })
    }
    if (!f.path.startsWith('ui/acb/') && f.path !== 'ui/acb-bridge.js' && !f.path.endsWith('.css')) {
      for (const h of carriedByHand(isScript ? withoutComments(text) : text.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' ')), isScript)) byHand.push({ where: `${f.path}:${lineOf(h.at)}`, words: h.words })
    }
    // Consulting the AI is ACB's own chat (とまり, the consultation panel), never a panel of the screen (owner 12/21).
    if (f.path !== 'ui/acb-bridge.js') {
      const chat = CHAT_RE.exec(isScript ? withoutComments(text) : text)
      if (chat) out.push({ rule: 'ui-chat', severity: 'warning', where: `${f.path}:${lineOf(chat.index)}`, message: `画面の中に AI と話す場所を作っているようです（「${chat[0]}」）。AI への相談は ACB の「とまり」と右の「AIへの相談」でします。画面は acb.screen.context で「いま見せている物」を ACB に伝え、相談の AI が出した物は acb.consult.watch で受け取って描きます` })
    }
    if (isHtml) {
      for (const m of text.matchAll(/<(?:script|link|img)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"'#?]+)/gi)) {
        const ref = m[1].trim()
        if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(ref)) continue
        const target = posix.normalize(posix.join(posix.dirname(f.path), ref))
        if (!pkg.files.some(g => g.path === target)) {
          out.push({ rule: 'ui-file', severity: 'error', where: `${f.path}:${lineOf(m.index ?? 0)}`, message: `画面が読む「${ref}」が包みにありません。画面は何も出ないまま止まります。部品なら acb-kit sync-parts で置いてください` })
        }
      }
      const classic = [...text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b([^>]*)>/gi)].filter(m => !/\btype\s*=\s*["']?module\b/i.test(m[1])).flatMap(m => {
        const src = /\bsrc\s*=\s*["']?([^"'\s#?]+)/i.exec(m[1])?.[1]
        const at = src === undefined ? undefined : posix.normalize(posix.join(posix.dirname(f.path), src))
        return scripts.filter(s => s.path === at)
      })
      for (const c of nameClashes(classic)) clashes.set(`${c.path}:${c.line} ${c.name}`, c)
      for (const m of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (!/\bsrc\s*=/.test(m[1]) && m[2].trim() !== '') out.push({ rule: 'ui-network', severity: 'error', where: `${f.path}:${lineOf(m.index ?? 0)}`, message: 'html の中に直接書いたスクリプトは動きません（画面の決まり）。.js のファイルに分けてください' })
      }
      for (const m of text.matchAll(/<[a-z][^>]*\s(on[a-z]+)\s*=/gi)) {
        out.push({ rule: 'ui-network', severity: 'error', where: `${f.path}:${lineOf(m.index ?? 0)}`, message: `${m[1]}= は動きません（画面の決まり）。.js の中で addEventListener を使ってください` })
      }
      for (const m of text.matchAll(/<(?:iframe|object|embed|form)\b/gi)) {
        out.push({ rule: 'ui-network', severity: 'error', where: `${f.path}:${lineOf(m.index ?? 0)}`, message: `${m[0]}> は画面の中では使えません` })
      }
    }
    if (isScript || isHtml) out.push(...silentFindings(f.path, text, isScript, ownNames))
    if (!isScript) continue
    const code = withoutComments(text)
    if (!f.path.startsWith('ui/acb/')) for (const r of redPresses(code)) {
      out.push({ rule: 'ui-look', severity: 'info', where: `${f.path}:${lineOf(r.at)}`, message: `消す以外のボタンが赤です（［${r.words}］）。赤は消す時だけ、送る・申請する・承認するは青にします` })
    }
    for (const p of NETWORK_PATTERNS) {
      const m = p.re.exec(code)
      if (m) out.push({ rule: 'ui-network', severity: 'error', where: `${f.path}:${lineOf(m.index)}`, message: p.what })
    }
    // The kit's own bridge part defines `call`; it makes no call of its own.
    if (f.path === 'ui/acb-bridge.js') continue
    const unnamed: number[] = []
    // A note, not an error: the same letters may stand in a text the screen shows.
    for (const m of code.matchAll(/\bacb\.(runs|screen|consult)\.([a-z]+)\s*\(/g)) {
      if (!BRIDGE_HELPERS.includes(`${m[1]}.${m[2]}`)) out.push({ rule: 'ui-op', severity: 'info', where: `${f.path}:${lineOf(m.index ?? 0)}`, message: `「acb.${m[1]}.${m[2]}」はありません。使えるのは ${BRIDGE_HELPERS.map(h => `acb.${h}`).join(' / ')} だけです` })
    }
    for (const c of uiCalls(f.path, code)) {
      const where = `${c.file}:${c.line}`
      if (c.op === null) { unnamed.push(c.line); continue }
      if (!BRIDGE_OPS.includes(c.op)) {
        out.push({ rule: 'ui-op', severity: 'error', where, message: `「${c.op}」は橋にない操作です。使えるのは ${BRIDGE_OPS.join(' / ')} だけです` })
        continue
      }
      const newer = newerOpProblem(c.op, screenBridge)
      if (newer) out.push({ rule: 'ui-op', severity: 'error', where, message: newer })
      // `key: 'x'`, `'key': 'x'` and `"key":"x"` alike.
      const lit = (key: string) => new RegExp(`(?:^|[\\s{,])['"]?${key}['"]?\\s*:\\s*['"\`]([A-Za-z0-9_]+)['"\`]`).exec(c.args)?.[1] ?? null
      if (c.op === 'records.query') {
        const type = lit('type')
        const extra = /(?:^|[\s{,])['"]?(implements|linkedToFile|contains|finishedSince|files)['"]?\s*:/.exec(c.args)?.[1]
        if (extra) out.push({ rule: 'ui-op', severity: 'error', where, message: `records.query の「${extra}」は画面からは使えません（使えるのは type / state / fields / linkedTo / link / sort / text / limit / offset / countOnly）` })
        if (type !== null && !Object.prototype.hasOwnProperty.call(types, type)) out.push({ rule: 'ui-op', severity: 'error', where, message: `型「${type}」はこのプラグインの型ではありません。画面から探せるのは ${Object.keys(types).join(' / ')} だけです` })
      }
      if (c.op === 'records.create') {
        const type = lit('type')
        if (type === null ? creatable.size === 0 : !creatable.has(type)) out.push({ rule: 'ui-op', severity: 'error', where, message: `画面から${type === null ? '記録' : `「${type}」`}を作るには、plugin.yaml の hands.bridge.<型>.create に、入れる欄（fields）と置き場所（place）を書いてください。書くまで、作る呼び出しはいつも断られます。hands.bridge を書くと、書いていない型と欄は画面に渡らなくなります（見せる型も全部書く）` })
      }
      if (c.op === 'records.act') {
        const action = lit('action')
        if (action !== null && !pluginActionsViaPlugin.get(action)) {
          out.push({ rule: 'ui-op', severity: 'error', where, message: pluginActionsViaPlugin.has(action)
            ? `操作「${action}」は画面から呼べません（型の操作に via: [screen, plugin] を書き、承認が先に要る操作にしないでください）`
            : `操作「${action}」はこのプラグインの型にありません` })
        }
      }
      if (c.op === 'approvals.request') {
        const op = lit('operation')
        if (op !== null) {
          const use = Object.prototype.hasOwnProperty.call(opUses, op) ? opUses[op] : undefined
          if (!use) out.push({ rule: 'ui-op', severity: 'error', where, message: `つなぎ先の操作「${op}」は plugin.yaml の operations にありません` })
          else if (!reaches(use, ON_SCREEN)) out.push({ rule: 'ui-op', severity: 'error', where, message: `つなぎ先の操作「${op}」は画面から頼めません（operations.${op} に via: [screen, plugin, run] のように plugin を入れてください）` })
        }
      }
    }
    out.push(...unnamedOpFindings(f.path, text, unnamed, screenBridge))
  }
  for (const c of clashes.values()) {
    const whose = c.with === 'window' ? 'ブラウザが使っている決まった名前なので、画面の一番外側では作れません' : '同じページが先に読むファイルが、一番外側でもう作っています'
    out.push({ rule: 'ui-names', severity: 'error', where: `${c.path}:${c.line}`, message: `「${c.name}」は、${whose}。このファイルは1行も動かず、画面は白いままになります。別の名前にしてください（関数の中で作るのは構いません）` })
  }
  if (byHand.length > 0) {
    const more = byHand.length > 1 ? ` ほか${byHand.length - 1}か所` : ''
    out.push({ rule: 'by-hand', severity: 'info', where: byHand[0].where, message: `人が写すだけの手が残っているようです（「${byHand[0].words.slice(0, 40)}」${more}）。AI が読む・記録から渡す形にできないかを見てください（README の「人の押しを減らす形」）。できない時は、残す理由を報告に1行書きます` })
  }
  return out
}
