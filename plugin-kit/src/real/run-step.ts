/**
 * `acb-kit run-step <step> --record <id>`: one step the AI does, run once on a test company as the member's app runs it.
 *
 * The first message and the names of the tools are the app's own functions (contract.ts). The AI is the FDE's own,
 * started once with those tools only; what it did is read from the server and the practice outside service, never from
 * its words. Only machine-seen facts decide the result: it ran to its end, the record left the step's state (when the
 * app counts the step as done), nothing was written outside by a step that declares no outside operation. Whether the
 * AI's text is good is a person's to read.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkFolder } from '../checker'
import {
  parseProcedurePin, parsePluginStepTurns, parsePluginStepsOn, pluginStepFirstMessage, pluginStepToolAccess, type PluginAiTools, type TypeDefinition,
} from '../contract'
import { must } from './api'
import { writesOut } from './run-cases'
import { extraTools, openToolDoor, type StepAi, type StepAnswer } from './step-ai'
import { NOT_HANDED, inputProblem, requestKey, stepTools } from './step-tools'
import { changes, factsOf, type Say } from './company-use'
import { loadFixture } from './fixture'
import { meetingsNotSeen } from './meetings'
import { startRealWorld, type RealWorld } from './world'

export interface RunStepOptions {
  pluginDir: string
  fixturePath: string
  step: string
  /** The sample's record id. */
  record: string
  /** Null: stop before the AI (what it would be given is shown). */
  ai: StepAi | null
  model?: string
  minutes: number
  say: Say
}

/** Kept from an answer this long: the app cuts a tool's text too. */
const MAX_ANSWER = 60_000
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s)

/** Whose AI has this record at this step now; an error naming the records that do wait there. */
async function turnOf(w: RealWorld, step: string, record: string) {
  const waiting: string[] = []
  for (const person of Object.keys(w.userIds)) {
    const turns = parsePluginStepTurns(must(await w.as(person)('GET', `/api/companies/${w.companyId}/me/plugin-step-turns`), 'AI の番の一覧')) ?? []
    for (const t of turns.filter(x => x.pluginId === w.pluginId && x.step === step)) {
      if (t.recordId === w.recordIds[record]) return { person, turn: t }
      waiting.push(Object.entries(w.recordIds).find(([, id]) => id === t.recordId)?.[0] ?? t.recordId)
    }
  }
  throw new Error(`記録「${record}」は、いま手順「${step}」を AI がする番ではありません。番になっている見本の記録: ${waiting.join('、') || 'なし（手順の for の状態で、担当のいる記録を見本に足してください）'}`)
}

/** The records that changed, one line each; a new one with who sees it. The count and the time of a change say nothing more. */
function changedRecords(before: Map<string, string>, after: Map<string, string>): string[] {
  const seen = (m: Map<string, string>) => new Map([...m].flatMap(([k, v]) => {
    const at = / に見える /.exec(k)
    return at ? (JSON.parse(v) as string[]).map((id): [string, string] => [`${id}\u0000${k.slice(0, at.index)}`, id]) : []
  }))
  const [was, now] = [seen(before), seen(after)]
  const old = new Set(was.values())
  const made = [...new Set(now.values())].filter(id => !old.has(id))
  return [
    ...made.map(id => `新しい記録 ${id}（見られる人: ${[...now].filter(([, x]) => x === id).map(([k]) => k.split('\u0000')[1]).filter(p => p !== 'kit-owner').join('、') || 'このプラグインの会社の人にはいません'}）`),
    ...changes(before, after).filter(l => !/ に見える /.test(l) && !/^[^:]* の(?:変更の回数|最後に変わった日時): /.test(l)),
  ]
}

/** What a machine can say of a run, each with what is wrong (nothing: it holds). */
export function verdicts(v: {
  answer: StepAnswer; handed: string[]; declared: readonly string[]; from: string; to: string
  /** Writes the practice outside service received. */
  sent: number
  refusedOutside: string[]
}): Array<{ name: string; problems: string[] }> {
  const extra = extraTools(v.answer.had, v.handed)
  const mayWrite = v.declared.includes('plugin_operations')
  return [
    { name: 'AI が最後まで動いた', problems: v.answer.stopped ? [v.answer.stopped] : [] },
    { name: '渡した道具のほかは持っていない', problems: v.answer.had === null ? ['AI が持っていた道具の一覧を読めませんでした'] : extra.length ? [extra.join('、')] : [] },
    { name: `記録が「${v.from}」から動いた（アプリはこれで手順が済んだとみなします）`, problems: v.to !== v.from ? [] : ['動いていません。このままだと、アプリはあとでもう一度やり直します'] },
    { name: `外への書き込み ${v.sent} 件${mayWrite ? '（つなぎ先の操作を使うと宣言した手順です）' : ''}`, problems: v.sent && !mayWrite ? ['この手順は、つなぎ先の操作を使うと宣言していません'] : [] },
    { name: 'テスト会社のサーバーが、この PC の外へつなごうとしていない', problems: v.refusedOutside },
  ]
}

/** Runs the step once; true when it ran to its end and did nothing it did not declare. */
export async function runStep(o: RunStepOptions): Promise<boolean> {
  const { say } = o
  const declared = checkFolder(o.pluginDir, o.fixturePath).manifest?.steps ?? {}
  if (!Object.hasOwn(declared, o.step)) throw new Error(`手順「${o.step}」はありません。ある手順: ${Object.keys(declared).join('、') || 'なし'}`)
  if (declared[o.step].start !== 'ai_turn') throw new Error(`手順「${o.step}」は人が始める手順（start: person）です。run-step で動かせるのは、AI の番で始まる手順（start: ai_turn）だけです`)

  // Before a company is made: a meeting is seen by those who attended only, so the AI would not find it.
  const notSeen = meetingsNotSeen(loadFixture(o.fixturePath).data, o.record)
  if (notSeen.length) throw new Error(notSeen.join('\n'))

  // The practice Google stays: a mail's recipients are the meeting's guests, read from the calendar when they are asked for.
  const w = await startRealWorld({ pluginDir: o.pluginDir, fixturePath: o.fixturePath, keepGoogle: true })
  try {
    if (!w.recordIds[o.record]) throw new Error(`記録「${o.record}」は見本にありません。ある記録: ${Object.keys(w.recordIds).join('、')}`)
    const api = `/api/companies/${w.companyId}`
    const { person, turn } = await turnOf(w, o.step, o.record)
    const me = w.as(person)
    const conversationId = 'acb-kit-run-step'

    // As the member's app claims it (client/electron/features/ai-turns/claims.ts).
    const { run } = must(await me('POST', `${api}/ai-run-claims`, { recordId: turn.recordId, step: turn.runStep, deviceId: 'acb-kit-run-step', conversationId }), 'AI の番の引き受け') as { run: { id: string; generation: number; procedure?: { pin?: unknown } } }
    const pin = parseProcedurePin(run.procedure?.pin)
    const step = parsePluginStepsOn(must(await me('GET', `${api}/me/plugin-steps/records/${turn.recordId}`), '手順の道具'))?.find(s => s.pluginId === w.pluginId && s.step === o.step)
    if (!pin || !step) throw new Error('サーバーの答えから手順を読めません')
    const record = async () => must(await me('GET', `${api}/records/item/${turn.recordId}`), '記録').record as { type: string; state: string; version: number }
    const start = await record()
    const token = must(await me('POST', `${api}/me/record-tokens`, { conversationId, agent: 'claude-code', scope: 'act', run: { id: run.id, generation: run.generation } }), 'AI の合鍵').token as string
    const send = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${w.base}/api/records-ai${path}`, {
        method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'idempotency-key': requestKey({ method, path, body }) } : {}) },
      })
      const json = await r.json().catch(() => null) as { data?: unknown; error?: string; code?: string } | null
      return { status: r.status, data: json?.data ?? json, error: json?.error, code: json?.code }
    }
    const typesAnswer = (await send('GET', '/types')).data as { types: Array<{ definition: TypeDefinition }> }
    const access = pluginStepToolAccess(step, start.type)
    const tools = stepTools(typesAnswer, (await send('GET', '/plugins')).data as PluginAiTools, access)
    const message = pluginStepFirstMessage({
      label: step.label, recordId: turn.recordId, version: start.version, source: pin.source, deliverableFolder: step.deliverableFolder,
      procedure: readFileSync(join(o.pluginDir, step.procedure), 'utf8'),
    })

    // What the sample could not be given, or the core changed while it was made (a meeting moves its 案件 on).
    for (const n of w.notes) say('note', n)
    say('head', `「${step.label}」を ${o.record}（${start.type}、${start.state}）で、${person} の AI がする`)
    say('note', ['アプリが渡す最初の文（アプリと同じ関数で作ったもの）', ...message.split('\n').map(l => `    | ${l}`)].join('\n'))
    say('note', [`渡した道具 ${tools.length} 個（名前はアプリと同じ決まり。説明と引数の書き方はこのキットのもので、アプリとは文が違います）`, ...tools.map(t => `    ${t.name}${t.personOnly ? '（見えるが、AI には実行できない）' : ''}`)].join('\n'))
    const missing = [...NOT_HANDED.filter(n => access.allowsRecordTool(n)), ...access.builtinTools]
    if (missing.length) say('note', `アプリでは渡るのに、ここでは渡していない道具: ${missing.join('、')}。これを使うところは確かめられません`)
    say('note', 'アプリはこのほかに、記録の道具の使い方の説明を AI に渡します。ここでは渡していません')
    if (!o.ai) return true

    const types = typesAnswer.types.map(t => t.definition.name)
    const before = await factsOf(w, types, [])
    const writes = await writesOut(w)
    const calls: string[] = []
    const drafts = new Set<string>()
    const door = await openToolDoor(tools, async (name, input) => {
      const t = tools.find(x => x.name === name)
      const refused = t ? inputProblem(t, input) : 'この道具はこの手順にはありません'
      const asked = `${name} ${cut(JSON.stringify(input), 300)}`
      if (!t || refused) { calls.push(`✗ ${asked}\n        → ${refused}`); return { text: refused ?? '', failed: true } }
      const { method, path, body } = t.request(input as Record<string, unknown>)
      const r = await send(method, path, body)
      const failed = r.status >= 400
      const drafted = (r.data as { draft?: { id?: unknown } } | null)?.draft?.id
      if (!failed && method !== 'GET' && typeof drafted === 'string') drafts.add(drafted)
      calls.push(`${failed ? '✗' : '○'} ${asked}${failed ? `\n        → HTTP ${r.status} ${r.code ?? ''} ${r.error ?? ''}` : ''}`)
      const said = () => (t.refusal ? JSON.stringify(t.refusal(r.code ?? '', r.error ?? '断られました')) : `${r.error ?? '断られました'}${r.code ? `（${r.code}）` : ''}`)
      return { text: failed ? said() : cut(JSON.stringify(t.answer ? t.answer(r.data, input as Record<string, unknown>) : r.data), MAX_ANSWER), failed }
    })
    // The claim's lease is the app's to keep while the AI works.
    const renew = setInterval(() => { void me('POST', `${api}/ai-runs/${run.id}/renew`, { generation: run.generation }).catch(() => {}) }, 30_000)
    let answer: StepAnswer
    try {
      answer = await o.ai({ message, url: door.url, token: door.token, tools: tools.map(t => t.name), model: o.model, timeoutMs: o.minutes * 60_000 })
    } finally { clearInterval(renew); await door.close() }

    const end = await record()
    must(await me('POST', `${api}/ai-runs/${run.id}/finish`, {
      generation: run.generation, ...(end.state !== start.state ? { outcome: 'done' } : { outcome: 'failed', failure: { class: 'temporary', code: 'STEP_NOT_DONE' } }),
    }), 'AI の番の終わり')

    say('head', `AI がしたこと${answer.model ? `（${answer.model}）` : ''}`)
    say('note', [`使った道具 ${calls.length} 回（○ 通った / ✗ 断られた）`, ...calls.map(c => `    ${c}`)].join('\n'))
    const changed = changedRecords(before, await factsOf(w, types, []))
    say('note', [`変わった記録${changed.length ? '' : ': なし'}`, ...changed.map(c => `    ${cut(c, 500)}`)].join('\n'))
    for (const id of drafts) {
      const { draft } = must(await me('GET', `${api}/outbound/${id}`), 'メールの下書き') as { draft: { to: Array<{ email: string }>; cc: Array<{ email: string }>; subject: string; body: string | null } }
      const to = (list: Array<{ email: string }>) => list.map(r => r.email).join('、') || 'なし'
      say('note', ['AI が用意したメールの下書き（送っていません。よし悪しは人が読んで決めます）', `    宛先: ${to(draft.to)} / CC: ${to(draft.cc)}`, `    件名: ${draft.subject}`, ...(draft.body ?? '').split('\n').map(l => `    | ${l}`)].join('\n'))
    }
    if (answer.said) say('note', ['AI の最後の答え（よし悪しは人が読んで決めます）', ...answer.said.split('\n').map(l => `    | ${l}`)].join('\n'))

    say('head', '機械で見られる事実')
    const facts = verdicts({ answer, handed: tools.map(t => t.name), declared: step.tools, from: start.state, to: end.state, sent: await writesOut(w) - writes, refusedOutside: w.refusedOutside() })
    for (const { name, problems } of facts) say(problems.length ? 'bad' : 'ok', [name, ...problems.map(p => `    ${p}`)].join('\n'))
    return facts.every(f => f.problems.length === 0)
  } finally { await w.close() }
}
