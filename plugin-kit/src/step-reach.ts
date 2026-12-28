/**
 * What each step's AI reads, writes and sends, said at the end of `acb-kit check` in the words of whoever decides whether to
 * use the plugin: what ACB refuses, what is up to the outside service, and what nothing refuses (only the procedure asks).
 *
 * No rule is written here. Every line is asked of the functions the server and the app decide with (shared/core), on what the
 * plugin declares. A line that says ACB refuses names the tests that show it (`proof`; its type has no other form), and
 * tests/step-reach.test.ts checks that they are there. What cannot be read here is 「未確認」, never 「仕組みは無い」.
 *
 * Told, never judged: it stops nothing and counts as nothing to fix. The same step twice can be compared by `id` and `items`.
 */
import type { CheckResult } from './checker'
import { useOfConnector } from './connector-use'
import {
  CONNECTOR_ROLES, asksFirst, automaticStepCeiling, callOf, connectorRoleOnlyReads, coreTypeDefinitions, deliverableFolderOf, isArrivalStep, isMoneyField, isReplyStep, isSettledStep, isTriggeredStep, jobStepCeiling,
  reaches, stepAllowsCall, stepAllowsOperation, stepRunMayWrite, type JobStepEvent, type PluginManifest, type PluginStep, type TypeDefinition,
} from './contract'

/** How the step's AI begins. `person_auto`: a person's step the company set to begin by itself. */
export type ReachStart = 'record' | 'person' | 'person_auto' | 'time' | 'event' | 'outside' | 'settled' | 'reply'

const RUN_GATE = 'server/tests/integration/plugin-run-gate.test.ts'
const STEPS = 'server/tests/integration/plugin-steps.test.ts'
const TIMED = 'server/tests/integration/step-job-runs.test.ts'
const EVENT = 'server/tests/integration/step-event-runs.test.ts'
const OUTSIDE = 'server/tests/integration/step-arrivals.test.ts'
const SETTLED = 'server/tests/integration/step-settled.test.ts'
const REPLY = 'server/tests/integration/step-reply.test.ts'
const UNATTENDED = 'client/tests/ai-turn-unattended.test.ts'
const STEP_TOOLS = 'client/tests/plugin-step-turns.test.ts'
/** The tests that show ACB refuses: the file and the test's (or the table row's) own title. */
export const PROOFS = {
  unreadable: { file: 'server/tests/integration/permission-paths.test.ts', title: '本人が読めない記録を読む' },
  ownActions: { file: RUN_GATE, title: "says nothing: its own type's actions, creates of any type; another type's action is refused, saying what to do" },
  saidOnly: { file: RUN_GATE, title: "says what: those actions and types only, another type's included; nothing of its own type left out" },
  noRecords: { file: RUN_GATE, title: 'no records tool: no write of records at all; what no step has a tool for is refused; mail drafts need their own' },
  noOperations: { file: RUN_GATE, title: 'a step without plugin_operations: refused over the run-bound token, nothing asked outside' },
  asksFirst: { file: RUN_GATE, title: "an operation that asks first needs the step's approvals, and then is only an approval request" },
  moneyInRun: { file: RUN_GATE, title: 'unattended as a list: a run writes the listed fields, the amount waits for its person, and a person writes the amount at once' },
  moneyAsked: { file: 'server/tests/integration/approvals.test.ts', title: "the AI's amount change becomes a request to the sales manager, with fixed content; nothing is sent; the same request is not made twice" },
  runRoles: { file: RUN_GATE, title: 'the declared role (or the bare role) only' },
  personStep: { file: STEPS, title: 'bound to a started person step: only its operations and roles, a company Skill never widens it, for good' },
  personAuto: { file: STEPS, title: "chosen: after a meeting it is the assignee's AI turn at its state, without anything that reaches outside, once per meeting" },
  timed: { file: TIMED, title: "uses only its tools' routes, and through the gate only what the person accepted of the step" },
  event: { file: EVENT, title: 'reads the minutes of its own meeting, never another she reads' },
  outsideReads: { file: OUTSIDE, title: 'starts the step for the assignee of the record holding the number, once, with what arrived as data' },
  outsideNear: { file: OUTSIDE, title: 'its record and those one step from it, by a link or a field either way; nothing two steps away, by any road' },
  outsideReaders: { file: OUTSIDE, title: 'only what everyone who reads its own record reads: what it writes there, they all read' },
  outsideWrites: { file: OUTSIDE, title: 'writes what its step declares on its own record, and nothing else' },
  outsideMakes: { file: OUTSIDE, title: 'what the run makes is read by nobody else, by whichever door, wherever the AI said to put it' },
  outsideTools: { file: 'client/tests/step-arrival-turns.test.ts', title: 'claimed through its own door; its AI reads what arrived and the records the server lets it, with what the step declares' },
  settledRun: { file: SETTLED, title: 'reads the record and what belongs to it, nothing else; writes on the record alone; makes nothing' },
  settledReaders: { file: SETTLED, title: 'one that not everyone who reads the record reads: it does not start, and only an assignee who reads them all is told' },
  settledTools: { file: 'client/tests/step-arrival-turns.test.ts', title: 'all that belongs to the record is over: under a key of its own, its AI told so, and nothing of what arrives from outside' },
  replyReads: { file: REPLY, title: "it reads nothing of the mailbox but that answer, and no more once the record is another's" },
  replyWrites: { file: REPLY, title: 'writes what its step declares on its own record, and nothing else' },
  replyDraft: { file: REPLY, title: "is the reply to that answer, to those the first mail went to; it is the person's turn then, and they send it" },
  replyTools: { file: 'client/tests/step-arrival-turns.test.ts', title: 'an answer to a mail: under a key of its own, its AI told so, and it may read that answer' },
  unattended: { file: UNATTENDED, title: "an unattended run loads none of the member's settings, MCP servers, hooks or plugins, and has no built-in shell / web / write tools" },
  toolCeiling: { file: STEP_TOOLS, title: 'the tool ceiling maps each declared tool and nothing else' },
  jobCeiling: { file: 'client/tests/job-step-runs.test.ts', title: "its ceiling: the server's routes for its tools, of the writes only what it declares, and job_report" },
  folder: { file: 'client/tests/step-deliverable-folder.test.ts', title: 'a step writes inside its deliverable folder; anywhere else is refused with the plain reason' },
  asksPerson: { file: 'server/tests/integration/permission-paths.test.ts', title: '人に聞く' },
  mailByPerson: { file: 'server/tests/integration/outbound-mail.test.ts', title: 'an AI token reaches no send path; nothing is sent' },
} as const satisfies Record<string, { file: string; title: string }>
export type Proof = keyof typeof PROOFS

interface Said {
  /** Never changes for the same matter, whatever the words. */
  id: string
  start: ReachStart
  about: '読む' | '書く' | '作る' | '保存' | 'つなぎ先' | 'サイト' | '送る' | '読む・書く' | '使える' | '使えない' | '人に聞く'
  text: string
  /** What the line is about, by its declared name (`purchase.save_text`, `update_deal`). */
  items?: string[]
  /** Of `items`, what waits for a person's approval (an operation, or `operation.field`). */
  approval?: string[]
  /** The only folder its files go to. */
  folder?: string
}
export type ReachRow =
  | Said & { mark: 'refused'; proof: readonly [Proof, ...Proof[]] }
  | Said & { mark: 'service' | 'asked' | 'unchecked' }
export interface StepReach { step: string; label: string; start: ReachStart; when: string; rows: ReachRow[] }

export const MARKS: Record<ReachRow['mark'], { sign: string; means: string }> = {
  refused: { sign: '◎', means: 'ACB が断る' },
  service: { sign: '△', means: 'つなぎ先のサービスしだい' },
  asked: { sign: '・', means: '断る仕組みは無い（手順書で頼むだけ）' },
  unchecked: { sign: '？', means: '未確認' },
}
const WHEN: Record<Exclude<ReachStart, 'event'>, string> = {
  record: '自動で始まる。人はいない', time: '時刻で始まる。人はいない', person: '人が始めて、その人と進める', person_auto: '会社が「自動で始める」にした時の違い',
  outside: '外のサービスから合図が届くと始まる。人はいない', settled: '属する記録が、登録した分は全部済むと始まる。人はいない',
  reply: '担当の人が ACB から送ったメールに、返信が届くと始まる。人はいない',
}
/** A new event is written here before the kit compiles: what its run reads may be its own rule. */
const EVENTS: Record<JobStepEvent, string> = { minutes_read: '会議の議事録が読まれると始まる。人はいない' }

/** The tests that show it, for a run with nobody there, by how it began. */
const BY_START: Record<Exclude<ReachStart, 'person'>, { said: readonly [Proof, ...Proof[]]; own: readonly [Proof, ...Proof[]]; none: readonly [Proof, ...Proof[]]; operations: Proof; roles: Proof; tools: Proof }> = {
  record: { said: ['saidOnly'], own: ['ownActions'], none: ['noRecords'], operations: 'noOperations', roles: 'runRoles', tools: 'toolCeiling' },
  person_auto: { said: ['personAuto', 'saidOnly'], own: ['personAuto', 'ownActions'], none: ['noRecords'], operations: 'noOperations', roles: 'personAuto', tools: 'toolCeiling' },
  time: { said: ['timed', 'jobCeiling'], own: ['timed', 'jobCeiling'], none: ['jobCeiling'], operations: 'timed', roles: 'timed', tools: 'jobCeiling' },
  event: { said: ['event', 'jobCeiling'], own: ['event', 'jobCeiling'], none: ['jobCeiling'], operations: 'event', roles: 'event', tools: 'jobCeiling' },
  outside: { said: ['outsideWrites'], own: ['outsideWrites'], none: ['outsideWrites'], operations: 'outsideTools', roles: 'outsideTools', tools: 'outsideTools' },
  settled: { said: ['settledRun'], own: ['settledRun'], none: ['settledRun'], operations: 'settledTools', roles: 'settledTools', tools: 'settledTools' },
  reply: { said: ['replyWrites'], own: ['replyWrites'], none: ['replyWrites'], operations: 'replyTools', roles: 'replyTools', tools: 'replyTools' },
}

const quoted = (labels: string[]) => {
  const all = [...new Set(labels)]
  return all.slice(0, 6).map(l => `「${l}」`).join('') + (all.length > 6 ? ` ほか ${all.length - 6} 個` : '')
}
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

interface World {
  manifest: PluginManifest
  /** The plugin's own types and the core's. */
  types: Record<string, TypeDefinition>
  /** With its connector's operations in it (`combineUse`); null: used, but not at hand. */
  joined: { manifest: PluginManifest; types: Record<string, TypeDefinition> } | null
}

const startOf = (step: PluginStep): ReachStart => (isSettledStep(step) ? 'settled' : isReplyStep(step) ? 'reply' : isArrivalStep(step) ? 'outside' : isTriggeredStep(step) ? (step.when.kind === 'time' ? 'time' : 'event') : step.start === 'person' ? 'person' : 'record')
const whenOf = (step: PluginStep, start: ReachStart) => (start !== 'event' ? WHEN[start] : isTriggeredStep(step) && step.when.kind === 'event' ? EVENTS[step.when.event] : '')

/** The step as the server holds a run of it that began so. */
function held(step: PluginStep, start: ReachStart): PluginStep {
  if (start === 'person_auto') return automaticStepCeiling(step)
  if (start !== 'time' && start !== 'event') return step
  // Accepted whole: the most it can be.
  return jobStepCeiling(step, { tools: step.tools, actions: step.actions ?? [], creates: step.creates ?? [], computes: step.computes ?? [], ...(step.siteReads ? { siteReads: step.siteReads } : {}) })
}

/** The connector's operations and reads this step's AI may ask, and what of them waits for an approval. */
function connectorRows(w: World, name: string, step: PluginStep, start: ReachStart): ReachRow[] {
  const said = { start, about: 'つなぎ先' as const }
  if (!w.manifest.uses || !step.tools.includes('plugin_operations')) return []
  if (!w.joined) return [{ ...said, id: 'connector.operations', mark: 'unchecked', text: '使える操作は確かめていません（連携プラグインがここにありません）' }]
  const { manifest, types } = w.joined
  const call = callOf({ kind: 'ai', runId: start === 'person' ? null : name })
  const operations = Object.entries(manifest.operations).filter(([n, op]) => op.who.includes('ai') && reaches(op, call) && stepAllowsOperation(step, manifest, n))
  const calls = Object.entries(manifest.calls ?? {}).filter(([n, c]) => c.who.includes('ai') && c.kind !== 'act' && stepAllowsCall(step, manifest, n))
  const proof = start === 'person' ? 'personStep' as const : BY_START[start].operations
  if (operations.length + calls.length === 0) return [{ ...said, id: 'connector.operations', mark: 'refused', text: 'このプラグインの操作で使える物はありません', items: [], proof: [proof] }]
  const first = operations.filter(([, op]) => asksFirst(op))
  const money = operations.filter(([, op]) => op.kind === 'update' && !asksFirst(op)).flatMap(([n, op]) => {
    const type = manifest.objects[op.object]?.recordType
    return type && has(types, type) ? Object.entries(types[type].fields).filter(([f]) => isMoneyField(types[type], f)).map(([f, d]) => ({ name: `${n}.${f}`, label: d.label })) : []
  })
  const rows: ReachRow[] = [{
    ...said, id: 'connector.operations', mark: 'refused',
    text: `${start === 'person' ? 'このプラグインの操作は' : ''}${quoted([...operations, ...calls].map(([, o]) => o.label))}だけ`
      + (first.length ? `。${quoted(first.map(([, o]) => o.label))}は、承認のお願いまでです` : '')
      + (money.length ? `。${quoted(money.map(f => f.label))}は、人が承認するまで書きません` : ''),
    items: [...operations, ...calls].map(([n]) => n),
    approval: [...first.map(([n]) => n), ...money.map(f => f.name)],
    proof: [proof, ...(first.length ? ['asksFirst' as const] : []), ...(money.length ? [start === 'person' ? 'moneyAsked' as const : 'moneyInRun' as const] : [])],
  }]
  if (start !== 'person' && operations.some(([, op]) => op.kind === 'update' && !asksFirst(op))) rows.push({ ...said, id: 'connector.automatic', mark: 'asked', text: '会社が「人がいなくても書いてよい」と選んだ時だけ、選んだ欄を人の押しなしで書きます' })
  if (operations.some(([, op]) => op.kind !== 'read')) rows.push({ ...said, id: 'connector.audience', mark: 'service', text: '書いた後にだれが見られるかは、つなぎ先の設定しだいです' })
  return rows
}

/** The core connectors' roles (mail, calendar…) the step may use. */
function roleRows(step: PluginStep, start: ReachStart): ReachRow[] {
  if (step.connectorRoles.length === 0) return []
  // The same word for each operation of one job, so that it is said once (`quoted`).
  const words = step.connectorRoles.map(r => r.split('.')[0]).map(n => (has(CONNECTOR_ROLES, n)
    ? CONNECTOR_ROLES[n as keyof typeof CONNECTOR_ROLES].label + (step.connectorRoles.filter(r => r.split('.')[0] === n).every(connectorRoleOnlyReads) ? '（読むだけ）' : '') : n))
  return [{ id: 'connector.roles', start, about: 'つなぎ先', mark: 'refused', text: `ACB のメールや予定などの道具は${quoted(words)}だけ`, items: step.connectorRoles, proof: [start === 'person' ? 'personStep' : BY_START[start].roles] }]
}

const folderOf = (name: string, step: PluginStep) => {
  const folder = deliverableFolderOf(name, step.label, null)
  return { id: 'files.write', about: '保存' as const, folder, said: `本人だけのフォルダ（初めの設定では「${folder}」）` }
}

function personRows(w: World, name: string, step: PluginStep): ReachRow[] {
  const start = 'person' as const
  const { said, ...folder } = folderOf(name, step)
  const skills = step.browserSkills ?? []
  return [
    { id: 'records.unreadable', start, about: '読む', mark: 'refused', text: '始めた人が見られない記録は、読めません', proof: ['unreadable'] },
    { id: 'records.other', start, about: '読む・書く', mark: 'asked', text: '記録も、PC にある会社のファイルも、この仕事の分だけには絞られません' },
    // When this may be said as refused: tests/step-reach.test.ts.
    { ...folder, start, mark: 'asked', text: `置き場所は${said}と頼みますが、必ず断る仕組みはありません` },
    { id: 'commands', start, about: '使える', mark: 'asked', text: 'PC のコマンドと、会社の鍵を使うスクリプトは使えます。この仕事の分だけには絞られません' },
    ...connectorRows(w, name, step, start),
    ...(w.manifest.uses && !step.tools.includes('plugin_operations') ? [{ id: 'none', start, about: '使えない', mark: 'refused', text: 'このプラグインからの、つなぎ先の操作は使えません', items: ['connector'], proof: ['personStep'] } satisfies ReachRow] : []),
    ...roleRows(step, start),
    ...(skills.length ? [{ id: 'sites', start, about: 'サイト', mark: 'service', text: `開くサイトは会社の Skill（${skills.join('、')}）で決まります。ここでは中身を見ていません`, items: skills } satisfies ReachRow] : []),
    { id: 'web', start, about: '送る', mark: 'asked', text: 'Web の検索と、サイトを開くことはできます' },
    { id: 'mail', start, about: '送る', mark: 'refused', text: 'ACB のメールの道具は下書きまでで、送るのは人です', proof: ['mailByPerson'] },
  ]
}

function unattendedRows(w: World, name: string, declared: PluginStep, start: Exclude<ReachStart, 'person'>): ReachRow[] {
  const step = held(declared, start)
  const { said, own, none, operations: noOperations, tools: ceiling } = BY_START[start]
  const records = step.tools.includes('records')
  const outside = start === 'outside'
  const settled = start === 'settled'
  const reply = start === 'reply'
  const inJob = start === 'time' || start === 'event' || outside || settled || reply
  const files = !inJob && (step.tools.includes('files_read') || step.tools.includes('files_write'))
  const rows: ReachRow[] = []
  // What a run reads: one place, so that a rule that narrows it in shared/core changes this line and nothing else.
  if (outside && records) rows.push({ id: 'records.other', start, about: '読む', mark: 'refused', text: '届いた合図、その番号を持つ記録とそれに直接つながった記録、この手順が前に作った物だけ。どれも、始まりの記録を見られる人の全員が見られる物に限ります（担当だけが見られる記録や、本人だけのメールは読めません）。ほかの記録は、探しても見つかりません', proof: ['outsideReads', 'outsideNear', 'outsideReaders'] })
  else if (settled && records) rows.push({ id: 'records.other', start, about: '読む', mark: 'refused', text: '始まりの記録と、それに属する記録だけ。属する記録のうち、始まりの記録を見られる人の全員が見られるわけではない物が1つでもあれば、始まりません。ほかの記録は、探しても見つかりません', proof: ['settledRun', 'settledReaders'] })
  else if (reply && records) rows.push({ id: 'records.other', start, about: '読む', mark: 'refused', text: '届いた返信1通と、それが答えているメール、始まりの記録とそれに直接つながった記録、この手順が前に作った物だけ。ほかのメールと記録は、探しても見つかりません', proof: ['replyReads'] }, { id: 'records.seen', start, about: '書く', mark: 'asked', text: '記録に書いた値は、その記録を見られる人の全員が読めます（日付・数・選ぶ欄・はい/いいえ だけ。文を書けるのは、本人だけが読む記録だけで、ほかは ACB が断ります）' })
  else if (records) {
    rows.push({ id: 'records.unreadable', start, about: '読む', mark: 'refused', text: '担当の人が見られない記録は、読めません', proof: ['unreadable'] })
    rows.push({ id: 'records.other', start, about: '読む', mark: 'asked', text: '担当の人が見られる記録は、ほかの仕事の物も読めます（この1件だけには絞られません）' })
  } else rows.push({ id: 'records.none', start, about: '読む', mark: 'refused', text: '記録を探して開く道具は持ちません', proof: [ceiling] })
  if (start === 'event') rows.push({ id: 'minutes', start, about: '読む', mark: 'refused', text: '議事録の本文は、きっかけになった会議の物だけ', proof: ['event'] })
  if (files) rows.push({ id: 'files.other', start, about: '読む', mark: 'asked', text: 'PC にある会社のファイルも読めます（この仕事の分だけには絞られません）' })

  const run = callOf({ kind: 'ai', runId: name })
  const actions = Object.entries(w.types).flatMap(([type, t]) => Object.entries(t.actions)
    .filter(([action, a]) => a.who.includes('ai') && reaches(a, run) && stepRunMayWrite(step, { kind: 'action', type, action }))
    .map(([action, a]) => ({ name: `${type}.${action}`, label: type === step.for?.type || w.manifest.types.includes(type) ? a.label : `${t.label}の${a.label}` })))
  rows.push({
    id: 'records.actions', start, about: '書く', mark: 'refused', items: actions.map(a => a.name), proof: !records ? none : step.actions ? said : own,
    text: actions.length ? `記録を動かす操作は${quoted(actions.map(a => a.label))}だけ` : '記録を動かす操作はできません',
  })
  // Asked with a type nobody declares: allowed means any is.
  if (stepRunMayWrite(step, { kind: 'create', type: '' })) rows.push({ id: 'records.creates', start, about: '作る', mark: 'asked', text: '新しい記録の種類は絞られません（creates で絞れます）' })
  else {
    const creates = (step.creates ?? []).filter(type => stepRunMayWrite(step, { kind: 'create', type }) && !(has(w.types, type) && w.types[type].createWho?.includes('ai') === false))
    rows.push({
      id: 'records.creates', start, about: '作る', mark: 'refused', items: creates, proof: records ? said : none,
      text: creates.length ? `新しく作れる記録は${quoted(creates.map(t => (has(w.types, t) ? w.types[t].label : t)))}だけ` : '新しい記録は作れません',
    })
  }
  if (!settled && !reply && stepRunMayWrite(step, { kind: 'files' })) rows.push({ id: 'records.files', start, about: '作る', mark: 'asked', text: '記録に付けるファイルは絞られません' })
  if (!inJob && step.tools.includes('files_write')) {
    const { said: where, ...folder } = folderOf(name, step)
    rows.push({ ...folder, start, mark: 'refused', text: `ファイルを作る・直す道具で書けるのは、${where}の中だけ`, proof: ['folder'] })
  }

  const connector = inJob ? [] : connectorRows(w, name, step, start)
  rows.push(...connector, ...roleRows(step, start))
  const web = !inJob && step.tools.includes('web_research')
  if (web) rows.push({ id: 'web', start, about: '送る', mark: 'asked', text: 'Web の検索はできます（検索の言葉は外に出ます）' })
  const drafts = !outside && !settled && stepRunMayWrite(step, { kind: 'mail-draft' })
  if (drafts) rows.push({ id: 'mail', start, about: '送る', mark: 'refused', text: reply ? 'メールは、届いた返信への返事の下書きまで。宛先は、はじめのメールを送った相手だけ。送るのは人です' : 'メールは下書きまでで、送るのは人です', proof: reply ? ['replyDraft', 'mailByPerson'] : ['mailByPerson'] })
  // A run a clock or a meeting started asks nobody (the same row of the table: refused).
  if (!inJob) rows.push({ id: 'question', start, about: '人に聞く', mark: 'refused', text: '同僚への質問を書けます（担当の人が押すまで届きません）', proof: ['asksPerson'] })
  const cannot = ([
    [drafts, 'mail', 'メールの下書きと送信', outside ? 'outsideMakes' : settled ? 'settledRun' : reply ? 'replyWrites' : inJob ? 'jobCeiling' : 'noRecords'],
    [connector.length > 0, 'connector', 'つなぎ先への書き込み', noOperations],
    [web, 'web', 'Web の検索', ceiling],
    [false, 'sites', 'サイトの操作', 'unattended'],
    [files, 'files', '会社のファイル', ceiling],
    [false, 'shell', 'PC のコマンド', 'unattended'],
  ] satisfies Array<[can: boolean, item: string, label: string, proof: Proof]>).filter(([can]) => !can).map(([, item, label, proof]) => ({ item, label, proof }))
  const proof = [...new Set(cannot.map(c => c.proof))]
  rows.push({ id: 'none', start, about: '使えない', mark: 'refused', text: `${cannot.map(c => c.label).join('、')}は使えません`, items: cannot.map(c => c.item), proof: [proof[0], ...proof.slice(1)] })
  return rows
}

/** Every step of the plugin; a person's step twice, the second as a run the company set to begin by itself. */
export function stepReach(r: Pick<CheckResult, 'manifest' | 'types'>, samplePath: string | null): StepReach[] {
  if (!r.manifest) return []
  const use = samplePath ? useOfConnector(r.manifest, r.types, samplePath) : null
  const joined = use?.used.ok ? use.used.value : null
  const world: World = { manifest: r.manifest, types: { ...Object.fromEntries(coreTypeDefinitions().map(t => [t.name, t])), ...r.types }, joined }
  return Object.entries(r.manifest.steps).flatMap(([name, step]): StepReach[] => {
    const start = startOf(step)
    const of = (s: ReachStart): StepReach => ({ step: name, label: step.label, start: s, when: whenOf(step, s), rows: s === 'person' ? personRows(world, name, step) : unattendedRows(world, name, step, s) })
    return start === 'person' ? [of('person'), of('person_auto')] : [of(start)]
  })
}

const same = (a: ReachRow, b: ReachRow) => a.id === b.id && a.mark === b.mark && JSON.stringify(a.items) === JSON.stringify(b.items)
const line = (r: ReachRow) => `  ${MARKS[r.mark].sign} ${r.about} ${r.text}`

export function reachLines(reach: StepReach[]): string[] {
  if (reach.length === 0) return []
  const out = [
    '', 'AI が読む物・書く物・送り先（読んだ中身は、会社で使っている AI のサービスにも渡ります）',
    `  ${Object.values(MARKS).map(m => `${m.sign} ${m.means}`).join('  ')}`,
  ]
  for (const s of reach) {
    if (s.start !== 'person_auto') { out.push('', `手順「${s.label}」 ${s.when}`, ...s.rows.map(line)); continue }
    // Only what is not already said of the person's own start (whose one line speaks of records and files alike).
    const before = reach.find(x => x.step === s.step && x.start === 'person')?.rows ?? []
    out.push(`  ${s.when}`, ...s.rows.filter(row => row.id !== 'files.other' && !before.some(b => same(b, row))).map(line))
  }
  return out
}
