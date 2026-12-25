/**
 * `acb-kit run-step` (src/real/run-step.ts): a step the AI does, run once with the app's own first message and tool
 * names. No AI runs here: another `StepAi` calls the tools over the same door, as Claude Code would.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { checkFolder } from '../src/checker'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { runStep, verdicts } from '../src/real/run-step'
import { openToolDoor, readClaude, type StepAi, type StepAnswer, type StepJob } from '../src/real/step-ai'
import { actionTools, inputProblem, requestKey } from '../src/real/step-tools'

const made: string[] = []
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })

type Call = (name: string, args?: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>
const done: StepAnswer = { said: '反映しました', model: 'fake', had: [], stopped: null }

async function rpc(job: Pick<StepJob, 'url' | 'token'>, method: string, params: Record<string, unknown> = {}) {
  const r = await fetch(job.url, { method: 'POST', headers: { authorization: `Bearer ${job.token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
  return r.status === 200 ? (await r.json()).result : r.status
}
/** An AI that does what `work` says, with the tools it was handed. */
const acting = (work: (call: Call, job: StepJob) => Promise<void>): StepAi => async job => {
  await work(async (name, args = {}) => {
    const r = await rpc(job, 'tools/call', { name, arguments: args })
    return { text: r.content[0].text, isError: r.isError }
  }, job)
  return done
}
async function run(dir: string, ai: StepAi | null, record = 'deal-000002', step = 'reflect_meeting') {
  const lines: string[] = []
  const good = await runStep({ pluginDir: dir, fixturePath: SAMPLE_DATA, step, record, ai, minutes: 1, say: (mark, text) => lines.push(`${mark} ${text}`) })
  return { good, all: lines.join('\n'), bad: lines.filter(l => l.startsWith('bad ')).join('\n') }
}
const idIn = (message: string) => /記録 (deal-[0-9a-z]+) について/.exec(message)![1]

test('手順を1回動かすと、使った道具・変わった記録・外への書き込みが、サーバーの事実で出る', async () => {
  // The sample's step, declaring the plugin's outside operations too.
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-run-step-'))
  made.push(root)
  const dir = join(root, 'sample-corporate-sales@0.1.0')
  cpSync(SAMPLE_DIR, dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8')
  assert.ok(yaml.includes('    tools: [records]\n'))
  writeFileSync(join(dir, 'plugin.yaml'), yaml.replace('    tools: [records]\n', '    tools: [records, plugin_operations]\n    computes: [discount_approval]\n'))

  const r = await run(dir, acting(async (call, job) => {
    assert.match(job.message, /手順「打ち合わせの中身を案件に反映する」/)
    assert.ok(job.message.includes(readFileSync(join(SAMPLE_DIR, 'steps', 'reflect-meeting.md'), 'utf8').trim()), 'the procedure is in the first message')
    const id = idIn(job.message)
    const version = async () => JSON.parse((await call('records_get', { id })).text).record.version as number
    // The plugin's 業務の関数 its step names, answered by the server as in the app; one it does not name is not a tool.
    assert.deepEqual(job.tools.filter(n => n.includes('__calc-')), ['sample-corporate-sales__calc-discount_approval'])
    const judge = (input: Record<string, unknown>) => call('sample-corporate-sales__calc-discount_approval', input)
    assert.equal((await judge({ discount_rate: 12 })).isError, true, 'a value left out')
    // Nobody is there: a value the AI does not know gets no answer, with what to do next (a table would have said "no approval").
    const empty = await judge({ discount_rate: 12, amount: null })
    assert.deepEqual([empty.isError, JSON.parse(empty.text).code], [true, 'COMPUTE_INPUT_EMPTY'])
    assert.match(JSON.parse(empty.text).next, /書き残し/)
    const judged = await judge({ discount_rate: 16, amount: 100000 })
    assert.equal(judged.isError, false, judged.text)
    assert.equal(JSON.parse(judged.text).answer.needs_approval, true)
    const written = await call('sample-corporate-sales__update_deal', { id, expectedVersion: await version(), fields: { next_step: '見積もりを送る' }, note: '商談で決まった' })
    assert.equal(written.isError, false, written.text)
    const ended = await call('deal__finish_after_meeting', { id, expectedVersion: await version(), next_step: '見積もりを送る' })
    assert.equal(ended.isError, false, ended.text)
    const task = await call('records_create', { type: 'task', title: '見積もりを確かめる' })
    assert.equal(task.isError, false, task.text)
  }))
  assert.equal(r.bad, '')
  assert.equal(r.good, true)
  // Nobody is there: the automatic field is only prepared (an approval request the person checks themself), not written.
  assert.match(r.all, /外への書き込み 0 件/)
  assert.match(r.all, /approval-[0-9a-z]+ の欄「approver_rule」: なし → "self"/)
  assert.match(r.all, /deal-000002 の状態: "after_meeting" → "open"/)
  assert.match(r.all, /deal-000002 の欄「next_step」: なし → "見積もりを送る"/)
  assert.match(r.all, /新しい記録 task-[0-9a-z]+（見られる人: .*u-tamura/)
  assert.match(r.all, /使った道具 8 回/)
})

test('手順の道具のほかは断られ、記録が動かなければ「済んでいない」と落ちる', async () => {
  const r = await run(SAMPLE_DIR, acting(async (call, job) => {
    const names = (await rpc(job, 'tools/list')).tools.map((t: { name: string }) => t.name) as string[]
    assert.ok(names.includes('deal__finish_after_meeting') && !names.some(n => n.startsWith('sample-corporate-sales__')), names.join())
    // Another type's actions and the approvals are not this step's (`tools: [records]` on a deal).
    assert.deepEqual(names.filter(n => !n.startsWith('records_') && !n.startsWith('deal__')), ['decisions_record'])
    assert.deepEqual([...names].sort(), [...job.tools].sort())
    const id = idIn(job.message)
    assert.equal((await call('sample-corporate-sales__update_deal', { id, expectedVersion: 1, fields: { next_step: 'x' } })).isError, true)
    // Shown to the AI as in the app; the server refuses it.
    assert.match((await call('deal__take_back', { id, expectedVersion: 2 })).text, /（[A-Z_]+）/)
    assert.match((await call('deal__finish_after_meeting', { id, expectedVersion: 2 })).text, /next_step が要ります/)
  }))
  assert.equal(r.good, false)
  assert.match(r.bad, /記録が「after_meeting」から動いた.*\n.*動いていません/)
  assert.doesNotMatch(r.bad, /外への書き込み/)
  assert.match(r.all, /変わった記録: なし/)
  assert.match(r.all, /✗ sample-corporate-sales__update_deal .*\n.*この手順にはありません/)
  assert.match(r.all, /✗ deal__take_back .*\n.*HTTP 4\d\d/)
})

test('見本の手順は、材料がない時も「できない時の操作」で記録を動かして終わる（理由がなければ断られる）', async () => {
  const r = await run(SAMPLE_DIR, acting(async (call, job) => {
    assert.match(job.message, /反映できずに担当へ渡す/)
    const id = idIn(job.message)
    const { version } = JSON.parse((await call('records_get', { id })).text).record
    assert.equal((await call('deal__cannot_reflect', { id, expectedVersion: version })).isError, true)
    const handed = await call('deal__cannot_reflect', { id, expectedVersion: version, note: '会議の要約が無い' })
    assert.equal(handed.isError, false, handed.text)
  }))
  assert.equal(r.bad, '')
  assert.equal(r.good, true)
})

test('AI の番でない記録・人が始める手順・ない手順は、理由を言って AI を動かさない', async () => {
  const never: StepAi = async () => assert.fail('the AI was started')
  await assert.rejects(run(SAMPLE_DIR, never, 'deal-000001'), /AI がする番ではありません。番になっている見本の記録: deal-000002/)
  await assert.rejects(run(SAMPLE_DIR, never, 'deal-000001', 'prepare_proposal'), /人が始める手順/)
  await assert.rejects(run(SAMPLE_DIR, never, 'deal-000001', 'nothing'), /ある手順: reflect_meeting/)
})

test('判定は機械で見られる事実だけ: 途中で止まった・余計な道具・動かない記録・宣言のない外への書き込みを落とす', () => {
  const fine = { answer: done, handed: ['records_get'], declared: ['records'], from: 'a', to: 'b', sent: 0, refusedOutside: [] }
  const bad = (v: Partial<Parameters<typeof verdicts>[0]>) => verdicts({ ...fine, ...v }).filter(f => f.problems.length).map(f => f.name)
  assert.deepEqual(bad({}), [])
  assert.deepEqual(bad({ answer: { ...done, stopped: '止まった' } }), ['AI が最後まで動いた'])
  assert.deepEqual(bad({ answer: { ...done, had: ['mcp__acb_records__records_get'] } }), [])
  assert.deepEqual(bad({ answer: { ...done, had: ['Bash'] } }), ['渡した道具のほかは持っていない'])
  assert.deepEqual(bad({ answer: { ...done, had: null } }), ['渡した道具のほかは持っていない'])
  assert.equal(bad({ to: 'a' }).length, 1)
  assert.deepEqual(bad({ sent: 1 }), ['外への書き込み 1 件'])
  assert.deepEqual(bad({ sent: 1, declared: ['records', 'plugin_operations'] }), [])
  assert.equal(bad({ refusedOutside: ['example.com:443'] }).length, 1)
})

test('省いてよい引数は求めず、道具の引数と同じ名前の欄は別の名前で受ける（アプリと同じ）', () => {
  const deal = checkFolder(SAMPLE_DIR).types.deal
  const set = { ...deal.actions.set_next, args: { next_step: 'text' as const, note: 'text' as const }, optional: ['note'] }
  const t = actionTools({ ...deal, actions: { set_next: set } })[0]
  assert.deepEqual(t.inputSchema.required, ['id', 'expectedVersion', 'next_step'])
  assert.deepEqual(t.request({ id: 'deal-1', expectedVersion: 1, note: '理由', note_value: '欄', next_step: 'x' }).body, { expectedVersion: 1, note: '理由', args: { next_step: 'x', note: '欄' } })
})

test('Claude Code の出力から、持っていた道具・答え・止まったわけを読む', () => {
  const init = JSON.stringify({ type: 'system', subtype: 'init', model: 'm', tools: ['mcp__acb_records__records_get'] })
  assert.deepEqual(readClaude([init, 'not json', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'できました' })]),
    { said: 'できました', model: 'm', had: ['mcp__acb_records__records_get'], stopped: null })
  assert.match(readClaude([init]).stopped!, /最後まで/)
  assert.match(readClaude([init, JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: '上限です' })]).stopped!, /上限です/)
  assert.match(readClaude([init, JSON.stringify({ type: 'result', subtype: 'error_max_turns' })]).stopped!, /error_max_turns/)
})

test('道具の入口は合鍵がないと開かず、同じ頼みは同じ印になり、知らない引数は送る前に断る', async () => {
  const door = await openToolDoor([], async () => ({ text: '', failed: false }))
  try {
    assert.equal(await rpc({ url: door.url, token: 'x' }, 'tools/list'), 401)
    assert.deepEqual(await rpc(door, 'tools/list'), { tools: [] })
  } finally { await door.close() }
  assert.equal(requestKey({ method: 'POST', path: '/item', body: { a: 1, b: 2 } }), requestKey({ method: 'POST', path: '/item', body: { b: 2, a: 1 } }))
  assert.notEqual(requestKey({ method: 'POST', path: '/item', body: { a: 1 } }), requestKey({ method: 'POST', path: '/item', body: { a: 2 } }))
  const t = { name: 't', description: '', inputSchema: { type: 'object' as const, properties: { id: {} }, required: ['id'], additionalProperties: false as const }, request: () => ({ method: 'GET' as const, path: '/' }) }
  assert.equal(inputProblem(t, { id: 'x' }), null)
  assert.match(inputProblem(t, { other: 1 })!, /other という引数はありません、id が要ります/)
})
