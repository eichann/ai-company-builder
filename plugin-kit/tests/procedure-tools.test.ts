/** What check says about a step's procedure and about waiting for someone's OK (procedure-tools.ts, waiting-states.ts). */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ACB_TOOL_DISPLAYS } from '../../client/shared/acb-tool-displays'
import { validatePluginPackage } from '../src/contract'
import { procedureFindings } from '../src/procedure-tools'
import { CONSULTATION_TOOLS, STEP_TOOL_MEANINGS } from '../src/reference-meanings'
import { waitingFindings } from '../src/waiting-states'

interface Make { procedure?: string; tools?: string; start?: string; actions?: string; work?: boolean; says?: string }
const ASK = 'ask_ok: { label: OK をお願いする, from: [draft], to: waiting, who: [assignee], hand_to: approver }'

/** A purchase waiting for a manager's OK, and an AI step that writes the order's text. */
function plugin({ procedure = '記録を読む', tools = 'records', start = 'ai_turn', actions = ASK, work = true, says = '' }: Make = {}) {
  const r = validatePluginPackage({
    manifest: `id: sample-buying
label: 見本
version: 0.1.0
kind: official
contract: 2
types: [purchase, shop]
roles: { manager: { label: 承認者 } }
compute:
  amount_check:
    label: OK が要るか
    input: { yen: { kind: number } }
    output: { level: { kind: text } }
    reads: [purchase]
    function: functions/amount-check.js
steps:
  draft_order: { label: 注文の文を書く, for: { type: purchase, state: writing }, start: ${start}, procedure: { default: steps/draft-order.md, overridable: true }, tools: [${tools}]${says} }
ui: { bridge: 3, tab: { label: 購入, icon: Users, entry: ui/index.html } }
`,
    types: {
      'purchase': `---
label: 購入
version: 1
storage: server
${work ? 'implements: [work]' : ''}
fields:
  title: { label: 件名, kind: text, source: file }
  requested_by: { label: 頼んだ人, kind: person, source: server }
  assignee: { label: 担当, kind: person, source: server }
  next_actor: { label: 次に動く人, kind: person, source: server }
  waiting_on: { label: 待っている相手, kind: text, source: server }
  due: { label: 期限, kind: date, source: server }
  approver: { label: 承認者, kind: person, source: server }
  job_step: { label: 段, kind: text, source: server }
states: [draft, waiting, writing, done, stopped]
initial: draft
final: [done, stopped]
actions:
  ${actions}
  approve: { label: OK を出す, from: [waiting], to: writing, who: ["role:manager"] }
  send_back: { label: 戻す, from: [waiting], to: draft, who: ["role:manager"] }
  stop: { label: やめる, from: [draft, waiting], to: stopped, who: [assignee] }
  save_text: { label: 残す, from: [writing], to: done, who: [ai] }
  write_myself: { label: 自分で書く, from: [writing], to: done, who: [assignee] }
---
# 購入
`,
      'shop': `---
label: 店
version: 1
storage: server
fields: { title: { label: 名前, kind: text, source: file } }
states: [open, closed]
initial: open
final: [closed]
actions: { close: { label: 閉じる, from: [open], to: closed, who: [ai, anyone] } }
---
# 店
`,
    },
    mapping: null, steps: { 'steps/draft-order.md': procedure }, ui: ['ui/index.html'], functions: { 'functions/amount-check.js': 'function compute() { return { level: "x" } }' },
  } as never)
  if (!r.ok) throw new Error(r.errors.join('\n'))
  return r.value
}
const refused = (procedure: string, more: Make = {}) => {
  const p = plugin({ ...more, procedure })
  return procedureFindings(p.manifest, p.types, { 'steps/draft-order.md': procedure }).map(f => `${f.severity} ${f.where} ${f.message}`)
}
const warned = (more: Make) => {
  const p = plugin(more)
  return waitingFindings(p.manifest, p.types).map(f => `${f.rule} ${f.severity} ${f.where}`)
}

test('手順書に、その手順の AI が持たない物を書くと断る（どの行かも言う）', () => {
  const wrong: Record<string, RegExp> = {
    '読む\n`amount_check` で計算する': /^error steps\/draft-order\.md:2 手順「注文の文を書く」の AI は業務の関数「amount_check」を呼べません/,
    '`records.act` を呼ぶ': /画面の操作/,
    '`mail_draft_create` で下書きする': /outbound_draft/,
    '`mcp__acb_records__records_undo` で戻す': /「records_undo」を持っていません/,
    '`WebSearch({ query })` で調べる': /web_research/,
    '`purchase__approve` を押す': /「approve」は AI が押せません/,
    '`purchase__finish` を押す': /操作「finish」はありません/,
    '`shop__close` を押す': /型「purchase」の操作だけ/,
    '`sample-buying__send` で送る': /plugin_operations が要ります/,
  }
  for (const [text, says] of Object.entries(wrong)) {
    const got = refused(text)
    assert.equal(got.length, 1, `${text}: ${got.join(' / ')}`)
    assert.match(got[0], says)
  }
})

test('手順の computes に書いた業務の関数は、手順書に書ける（関数の名前でも、道具の名前でも）', () => {
  const says = ', computes: [amount_check]'
  const named = '`amount_check` か `sample-buying__calc-amount_check(yen)` を呼び、答えのとおりに書く'
  for (const start of ['ai_turn', 'person']) assert.deepEqual(refused(named, { says, start }), [], start)
  // Not named by the step, a person's or not: neither name; a function the plugin has not: said so.
  for (const start of ['ai_turn', 'person']) assert.equal(refused(named, { start }).length, 2, start)
  assert.match(refused('`sample-buying__calc-gone`', { says })[0], /業務の関数「gone」は plugin\.yaml の compute にありません/)
})

test('手順の道具・欄の名前・ふつうの文・文例の中の言葉は断らない', () => {
  const fine = [
    '`records_get` で読み、`purchase__save_text` で残す', '`mcp__acb_records__records_query({ type })`',
    '欄 `job_step` を写す（同じ名前の道具があっても、欄の名前）', '`due` が空なら `null` と書かない', '`applied` と返ったら終わり。`__save_text` を使う',
    'amount_check と mail_draft_create はここでは使わない', '```\n`mail_draft_create`\n```',
  ]
  for (const text of fine) assert.deepEqual(refused(text), [], text)
  assert.deepEqual(refused('`mail_draft_create` と `web_research`', { tools: 'records, outbound_draft, web_research' }), [])
})

test('手順の actions・creates に書いた操作と型は断らず、書いていない物を断る', () => {
  const says = ', actions: [shop.close], creates: [task]'
  assert.deepEqual(refused('`shop__close` を押し、`records_create` で作る', { says }), [])
  assert.match(refused('`purchase__save_text` で残す', { says }).join(), /actions に「purchase\.save_text」がありません/)
  assert.match(refused('`decisions_record` で残す', { says }).join(), /creates では、道具「decisions_record」/)
  assert.match(refused('`records_create` で作る', { says: ', creates: []' }).join(), /creates では、道具「records_create」/)
})

test('人が始める手順はその人の相談として動くので、相談の道具は断らず、だれの AI にもない物だけ断る', () => {
  const person = { start: 'person' }
  assert.deepEqual(refused('`ask_user` で聞き、`shop__close` を押し、`mail_draft_create` を使う', person), [])
  assert.equal(refused('`amount_check` と `records.act` と `shop__open`', person).length, 3)
})

test('相談の道具の一覧は、アプリの道具の表と同じ', () => {
  const inSteps = new Set(Object.values(STEP_TOOL_MEANINGS).flatMap(m => m.tools))
  const app = Object.keys(ACB_TOOL_DISPLAYS).map(id => id.split('__').slice(2).join('__')).filter(n => !inSteps.has(n) && !/^(?:ask|second)_opinion|^ask_(?:codex|claude)/.test(n))
  assert.deepEqual([...CONSULTATION_TOOLS].sort(), [...new Set(app)].sort())
})

test('別の役割の人だけが進められる状態へ、だれにも番を渡さずに進む操作を案内する', () => {
  const noHand = ASK.replace(', hand_to: approver', '')
  assert.deepEqual(warned({ actions: noHand }), ['waits-unannounced warning types/purchase.md: ask_ok'])
  assert.deepEqual(warned({ actions: noHand, work: false }), ['waits-unannounced warning types/purchase.md: ask_ok'])
  // The usual shape: a small one goes on without the OK, to the same state the OK leads to.
  assert.deepEqual(warned({ actions: `${noHand}\n  proceed: { label: 進める, from: [draft], to: writing, who: [assignee] }` }), ['waits-unannounced warning types/purchase.md: ask_ok'])
  assert.deepEqual(warned({}), [], 'handed on')
  // The same role goes on by itself; a state its own people can move on, where a role may only stop it.
  assert.deepEqual(warned({ actions: noHand.replace('who: [assignee]', 'who: ["role:manager"]') }), [])
  assert.deepEqual(warned({ actions: `${ASK}\n  go_on: { label: 進める, from: [waiting], to: done, who: [assignee] }`.replace(', hand_to: approver', '') }), [])
})

test('型の操作の approval: prior は、承認のお願いが出ないことを案内する', () => {
  assert.deepEqual(warned({ actions: ASK.replace('hand_to', 'approval: prior, hand_to') }), ['prior-on-action warning types/purchase.md: ask_ok'])
})
