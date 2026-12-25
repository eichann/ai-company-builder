/**
 * The record tools of a step's run (`acb-kit run-step`), made from what the server tells this AI (`/types`, `/plugins`).
 *
 * Which tool names a step may have is the app's own rule (`pluginStepToolAccess`), and what a type offers is
 * shared/core's. The descriptions and input schemas are the kit's: the app's are made inside its Electron part, which
 * the kit does not import. So the AI reads other words here than in the app; the names, the calls and the server's
 * answers are the same.
 */
import { createHash } from 'node:crypto'
import {
  SERVICE_OWNED_TYPES, SERVICE_STATE_TYPES, argDefaultOf, canonicalJson, computeAnswerForAi, computeInputNote, computeRefusalForAi, computeRequest, computeToolDescription, computeToolName, featuresFrom, isActorArg, isSystemOnly, mayLeaveOut, reaches, recordTypeViewOnly,
  toolAllowed, typeRetirementsFrom, type FieldKind, type PluginAiCompute, type PluginAiOperation, type PluginAiTools, type PluginStepToolAccess, type TypeDefinition,
} from '../contract'

type Schema = Record<string, unknown>
type Input = Record<string, unknown>
export interface StepTool {
  name: string
  description: string
  inputSchema: { type: 'object'; properties: Record<string, Schema>; required: string[]; additionalProperties: false }
  /** The type's action is shown to the AI, but only a person can run it (the app shows it so too). */
  personOnly?: boolean
  request(input: Input): { method: 'GET' | 'POST' | 'PUT'; path: string; body?: unknown }
  /** The server's answer as the AI reads it (default: as it is). */
  answer?(data: unknown, input: Input): unknown
  /** The server's refusal as the AI reads it (default: its words and code). */
  refusal?(code: string, message: string): unknown
}

/** Tools the app gives a step that declares them, and this command does not (each reaches files; the web ones are Claude Code's own). */
export const NOT_HANDED = ['records_link_file', 'records_unlink_file'] as const

const enc = encodeURIComponent
const text: Schema = { type: 'string' }
const version: Schema = { type: 'integer', description: 'records_get で見た version' }

function valueSchema(kind: FieldKind, options?: string[], description?: string): Schema {
  const said = description ? { description } : {}
  switch (kind) {
    case 'number': return { type: 'number', ...said }
    case 'boolean': return { type: 'boolean', ...said }
    case 'choice': return { type: 'string', ...(options?.length ? { enum: options } : {}), ...said }
    case 'tags': return { type: 'array', items: text, ...said }
    case 'date': return { type: 'string', description: [description, 'YYYY-MM-DD'].filter(Boolean).join('：') }
    default: return { type: 'string', ...said }
  }
}

const orNull = (s: Schema): Schema => ({ ...s, type: [s.type, 'null'] })

const tool = (name: string, description: string, properties: Record<string, Schema>, required: string[], request: StepTool['request'], more: Partial<StepTool> = {}): StepTool =>
  ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false }, request, ...more })

const without = (input: Input, ...keys: string[]) => Object.fromEntries(Object.entries(input).filter(([k]) => !keys.includes(k)))

function lookups(): StepTool[] {
  const byId = { id: { type: 'string', description: '記録の id' } }
  return [
    tool('records_get', '記録を1件、つながりと一緒に読む。', byId, ['id'], i => ({ method: 'GET', path: `/item/${enc(String(i.id))}` })),
    tool('records_query', '記録を型・状態・欄の値・つながり・件名の文字で探す。', {
      type: text, state: { type: 'array', items: text }, fields: { type: 'object' }, link: { type: 'object', description: '{ name, id }' },
      linkedTo: { type: 'object', description: '{ id, hops: 1 か 2 }' }, text, limit: { type: 'integer' }, offset: { type: 'integer' }, countOnly: { type: 'boolean' },
    }, [], i => ({ method: 'POST', path: '/query', body: i })),
    tool('records_history', '記録の台帳（誰が・いつ・何を・なぜ変えたか）。', byId, ['id'], i => ({ method: 'GET', path: `/item/${enc(String(i.id))}/history` })),
    tool('records_types', '記録の型の定義（欄・状態・操作）。', {}, [], () => ({ method: 'GET', path: '/types' })),
    tool('approvals_list', '承認のお願いの一覧。承認はできない。', { scope: { type: 'string', enum: ['to-me', 'mine'] }, state: { type: 'string', enum: ['pending', 'any'] } }, [],
      i => ({ method: 'GET', path: `/approvals?scope=${enc(String(i.scope ?? 'to-me'))}&state=${enc(String(i.state ?? 'pending'))}` })),
    tool('approvals_show', '承認のお願いを1件読む。', byId, ['id'], i => ({ method: 'GET', path: `/approvals/${enc(String(i.id))}` })),
    tool('decisions_record', '「決めたことの案」を記録として残す。', {
      folder: { type: 'string', description: '置く部署のフォルダ' }, title: text, why: text, source: { type: 'string', description: '元になった記録や議事録' },
      links: { type: 'object', description: '{ bundle, meeting, approval }' }, key: { type: 'string', description: '同じものを2回残さないための目印' },
    }, ['title', 'why', 'source'], i => ({ method: 'POST', path: '/decisions', body: i })),
  ]
}

/**
 * The drafting of a mail, as far as a person's ［確かめて送る］: there is no tool that sends, as in the app. Without the
 * app's `attachments` (PDFs of the member's company folder: a test company has none) and what only answers a 来た連絡.
 */
function mailTools(): StepTool[] {
  const refs = (description: string): Schema => ({ type: 'array', items: text, description })
  const about = { meetingId: { type: 'string', description: '会議の id' }, bundleId: { type: 'string', description: 'まとまり（案件など）の id' } }
  const content = {
    ccRefs: refs('CC にする人の ref'), subject: { type: 'string', description: '件名' }, body: { type: 'string', description: '本文（テキストだけ）' },
    expectsReply: { type: 'boolean', description: '相手の返事が要るメールなら true' },
  }
  return [
    tool('mail_recipients', 'メールの宛先の候補（会議の社外の参加者、案件の外の道具の連絡先、メンバー）を ref つきで読む。宛先はこの ref でしか選べない。', about, [],
      i => ({ method: 'POST', path: '/outbound-recipients', body: i })),
    tool('mail_draft_show', 'メールの下書きを1件、いまの中身と状態で読む。', { id: { type: 'string', description: '下書きの id' } }, ['id'],
      i => ({ method: 'GET', path: `/outbound/${enc(String(i.id))}` })),
    tool('mail_draft_create', 'メールの下書きを作る（送らない）。送るのは本人だけなので、「送りました」とは言わない。', { ...about, toRefs: refs('mail_recipients の ref'), ...content }, ['toRefs', 'subject', 'body'],
      i => ({ method: 'POST', path: '/outbound', body: i })),
    tool('mail_draft_update', 'メールの下書きを直す（送らない）。変える欄だけ渡す。', { id: { type: 'string', description: '下書きの id' }, expectedVersion: { type: 'integer', description: '下書きの version' }, toRefs: refs('mail_recipients の ref'), ...content }, ['id', 'expectedVersion'],
      i => ({ method: 'PUT', path: `/outbound/${enc(String(i.id))}`, body: without(i, 'id') })),
    tool('colleague_message_draft', '社内の1人へ直接送る文の下書きを作る（送らない）。相手は、読んだ記録に出ている人の id で選ぶ。1人に決められない時は推測しない。', {
      toMember: { type: 'string', description: '相手（会社のメンバー1人）の id。名前やアドレスは渡せない' }, taskId: { type: 'string', description: 'どのやることの件か' }, bundleId: about.bundleId,
      body: { type: 'string', description: '送る文（テキストだけ）' },
    }, ['toMember', 'body'], i => ({ method: 'POST', path: '/outbound', body: i })),
  ]
}

/** An argument's key in the tool's input, as the app writes it: a field named like one of the tool's own keys gets `_value`. */
const argKey = (arg: string) => (['id', 'expectedVersion', 'note', 'links'].includes(arg) ? `${arg}_value` : arg)

export function actionTools(t: TypeDefinition): StepTool[] {
  return Object.entries(t.actions).flatMap(([name, a]) => {
    if (isSystemOnly(a.who)) return []
    const args = Object.entries(a.args).filter(([arg]) => !isActorArg(t.name, name, arg))
    const links = a.links ?? []
    const personOnly = !a.who.includes('ai') || !reaches(a, { from: 'run', by: 'ai' })
    return [tool(`${t.name}__${name}`,
      `「${t.label}」の「${a.label}」（${a.from?.join(' / ') ?? 'どの状態からでも'} → ${a.to ?? '状態はそのまま'}）。${personOnly ? 'この操作は AI からはできない（本人が画面で行う）。' : ''}`,
      {
        id: { type: 'string', description: '記録の id' }, expectedVersion: version, note: { type: 'string', description: 'ひとことの理由' },
        ...Object.fromEntries(args.map(([arg, kind]) => [argKey(arg), valueSchema(kind, t.fields[arg]?.options, `${t.fields[arg]?.label ?? arg}${mayLeaveOut(a, arg) ? '（直すときだけ。省くと今のまま）' : ''}`)])),
        ...(links.length ? { links: { type: 'object', description: `この操作で決めるつながり: ${links.join(', ')}` } } : {}),
      },
      ['id', 'expectedVersion', ...(a.note === 'required' ? ['note'] : []), ...args.map(([arg]) => arg).filter(arg => !argDefaultOf(t.name, name, arg) && !mayLeaveOut(a, arg)).map(argKey)],
      i => ({
        method: 'POST', path: `/item/${enc(String(i.id))}/actions/${enc(name)}`,
        body: { ...Object.fromEntries(['expectedVersion', 'note', 'links'].filter(k => i[k] !== undefined).map(k => [k, i[k]])), args: Object.fromEntries(args.filter(([k]) => i[argKey(k)] !== undefined).map(([k]) => [k, i[argKey(k)]])) },
      }), { personOnly })]
  })
}

function operationTool(pluginId: string, system: string, op: PluginAiOperation): StepTool {
  const name = `${pluginId}__${op.name}`
  const id: Schema = { type: 'string', description: '記録の id' }
  const on = (i: Input) => `/plugins/${enc(pluginId)}/records/${enc(String(i.id))}/operations/${enc(op.name)}`
  const note = { note: { type: 'string', description: '理由と根拠' } }
  const must = op.decision ? ['note'] : []
  const fields: Schema = { type: 'object', properties: Object.fromEntries(op.fields.map(f => [f.name, valueSchema(f.kind as FieldKind, f.options, `${f.label}${f.policy === 'prior' ? '（承認が要る）' : ''}`)])), additionalProperties: false }
  if (op.kind === 'read') return tool(name, `${system} から最新の値を取り込む（読むだけ）。`, { id }, ['id'], i => ({ method: 'POST', path: on(i), body: {} }))
  if (op.kind === 'update') {
    return tool(name, `「${op.label}」：${system} の欄を書き換える。承認が要る欄が入ると、全体が承認のお願いになる。`, { id, expectedVersion: version, fields, ...note }, ['id', 'expectedVersion', 'fields', ...must],
      i => ({ method: 'POST', path: on(i), body: without(i, 'id') }))
  }
  if (op.createsRecord) {
    return tool(name, `「${op.label}」：${system} に新しく作る（必ず承認のお願いになる）。`, { title: text, fields, ...note }, ['title'],
      i => ({ method: 'POST', path: `/plugins/${enc(pluginId)}/create/${enc(op.name)}`, body: { ...i, fields: i.fields ?? {} } }))
  }
  return tool(name, `「${op.label}」：この記録に ${system} の記録を1件作る。`, { id, ...Object.fromEntries((op.content ?? []).map(slot => [slot, text])), ...note }, ['id', ...(op.content?.includes('title') ? ['title'] : []), ...must],
    i => ({ method: 'POST', path: on(i), body: without(i, 'id') }))
}

/** A 業務の関数, with the app's own name, words, call, answer and refusal (shared/core/plugin-compute-tools.ts). */
function computeTool(pluginId: string, system: string, c: PluginAiCompute): StepTool[] {
  const name = computeToolName(pluginId, c.name)
  return name === null ? [] : [tool(name, computeToolDescription(system, c), Object.fromEntries(c.inputs.map(i => [i.name, orNull(valueSchema(i.kind, undefined, computeInputNote(i)))])), c.inputs.map(i => i.name),
    i => computeRequest(pluginId, c.name, i), { answer: (data, input) => computeAnswerForAi(data, c, input), refusal: (code, message) => computeRefusalForAi(code, message, c.readsRecords) })]
}

/** What the app would hand this step's AI, of the tools this command can make. */
export function stepTools(typesAnswer: { types: Array<{ definition: TypeDefinition }>; features?: unknown; retiredTypes?: unknown }, plugins: PluginAiTools, access: Pick<PluginStepToolAccess, 'allowsRecordTool'>): StepTool[] {
  const features = featuresFrom(typesAnswer.features)
  const retired = typeRetirementsFrom(typesAnswer.retiredTypes)
  const live = typesAnswer.types.map(t => t.definition).filter(t => !recordTypeViewOnly(t.name, features, retired))
  const creatable = live.filter(t => t.storage !== 'file' && !SERVICE_OWNED_TYPES.includes(t.name))
  return [
    ...lookups(),
    ...(creatable.length ? [tool('records_create', `サーバーだけに置く記録を作る。型ごとのつながり: ${creatable.map(t => `${t.name}: ${Object.keys(t.links).join(', ') || 'なし'}`).join(' / ')}`, {
      type: { type: 'string', enum: creatable.map(t => t.name) }, title: text, summary: text, fields: { type: 'object' }, links: { type: 'object' },
      personal: { type: 'boolean', description: 'true = 本人だけが見る' }, folder: { type: 'string', description: '置く部署のフォルダ' }, state: { type: 'string', description: '始める状態。ふつうは省く' },
    }, ['type', 'title'], i => ({ method: 'POST', path: '/item', body: i }))] : []),
    ...live.filter(t => !SERVICE_STATE_TYPES.includes(t.name)).flatMap(actionTools),
    ...(live.some(t => t.name === 'outbound_message') ? mailTools() : []),
    ...plugins.plugins.flatMap(p => p.operations.map(op => operationTool(p.id, p.label, op))),
    ...plugins.plugins.flatMap(p => (p.computes ?? []).flatMap(c => computeTool(p.id, p.label, c))),
  ].filter(t => access.allowsRecordTool(t.name) && toolAllowed(t.name, features))
}

/** What is wrong with a call's input before it is sent (the app refuses these too, without asking the server). */
export function inputProblem(t: StepTool, input: unknown): string | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return '引数は { … } の形で渡してください'
  const unknown = Object.keys(input).filter(k => !(k in t.inputSchema.properties))
  const missing = t.inputSchema.required.filter(k => (input as Input)[k] === undefined)
  return unknown.length || missing.length ? [...unknown.map(k => `${k} という引数はありません`), ...missing.map(k => `${k} が要ります`)].join('、') : null
}

/** The same request has the same key, so a repeated call never writes twice (as in the app). */
export const requestKey = (r: { method: string; path: string; body?: unknown }): string =>
  `kit-${createHash('sha256').update(canonicalJson([r.method, r.path, r.body ?? null])).digest('hex').slice(0, 40)}`
