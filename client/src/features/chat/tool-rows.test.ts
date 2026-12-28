import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import {
  GROUP_PAGE_SIZE,
  RUN_COLLAPSE_THRESHOLD,
  RUN_VISIBLE_TAIL,
  planParts,
  signaturePropsEqual,
  toolRowOf,
  toolRowPropsEqual,
  visibleRunItems,
  parallelSubagents,
  type AgentItem,
  type PlanItem,
  type RunItem,
  type SameItem,
} from './toolRows'
import { manyLine } from '../../../shared/tool-display'

type Part = UIMessage['parts'][number]

function tool(id: string, name: string, state: string, opts: { parent?: string; input?: unknown; output?: unknown; errorText?: string } = {}): Part {
  return {
    type: 'dynamic-tool',
    toolCallId: id,
    toolName: name,
    state,
    input: opts.input ?? {},
    ...(state === 'output-available' ? { output: opts.output ?? 'ok' } : {}),
    ...(state === 'output-error' ? { errorText: opts.errorText ?? 'failed' } : {}),
    ...(opts.parent !== undefined ? { callProviderMetadata: { 'claude-code': { parentToolCallId: opts.parent } } } : {}),
  } as Part
}
const text = (t: string): Part => ({ type: 'text', text: t })

/** The failing turn's shape: 9 subagents with 902 inner calls, 78 main-thread calls. */
function bookTurn(running = 1): Part[] {
  const parts: Part[] = [{ type: 'step-start' }, text('始めます')]
  for (let a = 0; a < 9; a++) parts.push(tool(`agent-${a}`, 'Agent', a < 8 ? 'output-available' : 'input-available', { parent: null as unknown as string, input: { description: `${a + 1}章を精読`, prompt: '...' } }))
  for (let i = 0; i < 902; i++) {
    const state = i >= 902 - running ? 'input-available' : 'output-available'
    parts.push(tool(`inner-${i}`, i % 10 === 0 ? 'Write' : 'Read', state, { parent: `agent-${i % 9}`, input: { file_path: `/book/p${i}.jpg` }, output: ['[image: image/jpeg, 390KB]'] }))
  }
  for (let i = 0; i < 69; i++) {
    if (i % 23 === 0) parts.push(text(`途中経過 ${i}`), text(''))
    // Alternating tools, so the calls do not merge into one 「… {n} 回」 row.
    parts.push(tool(`main-${i}`, i % 2 ? 'Bash' : 'Grep', 'output-available', { input: { command: `ls ${i}` } }))
  }
  return parts
}

const runs = (plan: PlanItem[]) => plan.filter((p): p is RunItem => p.kind === 'run')
/** Top-level tool/agent items, in order. */
const topLevel = (plan: PlanItem[]) => runs(plan).flatMap(r => r.items)
const agentsOf = (plan: PlanItem[]) => topLevel(plan).filter((i): i is AgentItem => i.kind === 'agent')

test('subagent calls nest under their Agent row with recursive counts', () => {
  const plan = planParts(bookTurn())
  const agents = agentsOf(plan)
  assert.equal(agents.length, 9)
  assert.equal(agents.reduce((n, a) => n + a.toolCount, 0), 902)
  assert.equal(agents[0].description, '1章を精読')
  assert.equal(agents[0].toolCount, 101)
  // The single running inner call (index 901 → agent-1) is counted on its parent.
  assert.equal(agents[1].runningCount, 1)
  assert.equal(agents.filter(a => a.runningCount > 0).length, 1)
  // No inner call is rendered at top level.
  const topLevelIds = topLevel(plan).map(i => i.row.toolCallId)
  assert.equal(topLevelIds.some(id => id.startsWith('inner-')), false)
})

test('a 1,000-tool message renders a bounded number of rows by default', () => {
  const parts = bookTurn()
  assert.equal(parts.filter(p => p.type === 'dynamic-tool').length, 980)
  const plan = planParts(parts)
  // Rows mounted when nothing is expanded: top-level tools, plus the visible
  // tail of each collapsed run. Inner calls of collapsed groups mount nothing.
  let rows = 0
  for (const run of runs(plan)) rows += run.collapsible ? 1 + visibleRunItems(run.items).length : run.items.length
  assert.ok(rows <= 40, `rendered rows: ${rows}`)
  assert.ok(runs(plan).some(r => r.collapsible))
  // Every subagent group stays visible even inside a collapsed run.
  assert.equal(runs(plan).flatMap(r => r.collapsible ? visibleRunItems(r.items) : r.items).filter(i => i.kind === 'agent').length, 9)
})

test('runs collapse only above the threshold and keep the tail and running rows visible', () => {
  // Alternating tools: consecutive calls of one tool would share a row (tested below).
  const short = Array.from({ length: RUN_COLLAPSE_THRESHOLD }, (_, i) => tool(`t${i}`, i % 2 ? 'Bash' : 'Read', 'output-available'))
  const shortPlan = planParts(short)
  assert.equal(shortPlan.length, 1)
  assert.equal((shortPlan[0] as RunItem).collapsible, false)
  assert.equal((shortPlan[0] as RunItem).items.length, RUN_COLLAPSE_THRESHOLD)

  const long = Array.from({ length: 40 }, (_, i) => tool(`t${i}`, i % 2 ? 'Bash' : 'Read', i === 5 ? 'input-available' : 'output-available'))
  const plan = planParts(long)
  assert.equal(plan.length, 1)
  const run = plan[0] as RunItem
  assert.equal(run.collapsible, true)
  assert.equal(run.key, (shortPlan[0] as RunItem).key, 'a run keeps its key as it grows past the threshold')
  assert.equal(run.items.length, 40)
  assert.equal(run.runningCount, 1)
  const visible = visibleRunItems(run.items).map(i => i.row.toolCallId)
  assert.deepEqual(visible, ['t5', ...Array.from({ length: RUN_VISIBLE_TAIL }, (_, i) => `t${40 - RUN_VISIBLE_TAIL + i}`)])

  // Visible text splits runs; empty text parts do not.
  const split = planParts([...long.slice(0, 20), text(''), ...long.slice(20, 30), text('区切り'), ...long.slice(30)])
  assert.deepEqual(split.map(p => p.kind), ['run', 'part', 'run'])
  assert.equal((split[0] as RunItem).items.length, 30)
})

// Thinking sent `omitted` comes as reasoning parts with no words between calls: live they split the calls into separate
// rows, which the restored history (no empty thinking kept) then grouped differently (Codex review).
test('thinking with no words does not split a run of calls, but stays as the last part (「考えています…」)', () => {
  const reasoning = (t: string): Part => ({ type: 'reasoning', text: t })
  const read = (id: string) => tool(id, 'Read', 'output-available', { input: { file_path: `/x/${id}.md` } })
  const plan = planParts([read('r1'), reasoning(''), read('r2'), reasoning(' \n'), read('r3'), text('答え')])
  assert.deepEqual(plan.map(p => p.kind), ['run', 'part'])
  const items = (plan[0] as RunItem).items
  assert.deepEqual(items.map(i => i.kind), ['same'], 'grouped as the restored history groups them')
  assert.deepEqual(planParts([read('r1'), reasoning('単価を比べる'), read('r2')]).map(p => p.kind), ['run', 'part', 'run'])
  const thinkingNow = planParts([read('r1'), reasoning('')])
  assert.deepEqual(thinkingNow.map(p => p.kind), ['run', 'part'])
})

test('Codex / api-key messages without parent metadata stay flat and in order', () => {
  const parts: Part[] = [text('a'), tool('c1', 'Bash', 'output-available', { input: { command: 'ls' } }), tool('c2', 'Write', 'output-error'), text('b')]
  const plan = planParts(parts)
  assert.deepEqual(plan.map(p => p.kind), ['part', 'run', 'part'])
  const run = plan[1] as RunItem
  assert.equal(run.collapsible, false)
  assert.deepEqual(run.items.map(i => [i.kind, i.row.toolCallId]), [['tool', 'c1'], ['tool', 'c2']])
  assert.equal(run.items[0].row.line.label, 'コマンドを実行しました')
  assert.equal(run.items[0].row.line.detail, undefined, 'never the command text')
  // Static tool parts (api-key mode) keep their name from the part type.
  const row = toolRowOf({ type: 'tool-readFile', toolCallId: 'x', state: 'input-available', input: { path: 'a.md' } } as Part)
  assert.equal(row?.toolName, 'readFile')
  assert.equal(row?.line.detail, 'a.md')
})

test('a run of only subagent groups never collapses (nothing would be hidden)', () => {
  const plan = planParts(Array.from({ length: 12 }, (_, i) => tool(`a${i}`, 'Agent', 'output-available', { input: { description: `d${i}` } })))
  assert.equal((plan[0] as RunItem).collapsible, false)
})

test('orphans whose parent is not in the message stay visible at top level', () => {
  const plan = planParts([tool('x', 'Read', 'output-available', { parent: 'missing-agent' })])
  assert.deepEqual(topLevel(plan).map(i => [i.kind, i.row.toolCallId]), [['tool', 'x']])
})

test('nested subagents nest recursively', () => {
  const plan = planParts([
    tool('a', 'Agent', 'input-available'),
    tool('b', 'Agent', 'input-available', { parent: 'a' }),
    tool('c', 'Read', 'input-available', { parent: 'b' }),
  ])
  assert.equal(topLevel(plan).length, 1)
  const outer = topLevel(plan)[0] as AgentItem
  assert.equal(outer.toolCount, 2)
  assert.equal(outer.runningCount, 2)
  assert.equal((outer.children[0] as AgentItem).children[0].row.toolCallId, 'c')
})

test('memo equality: finished rows are equal across fresh clones; changes that show are not', () => {
  const done = toolRowOf(tool('r', 'Read', 'output-available', { input: { path: 'a' } }))!
  const clone = structuredClone(done)
  assert.notEqual(done, clone)
  assert.equal(toolRowPropsEqual({ row: done }, { row: clone }), true)
  const streaming = toolRowOf(tool('r', 'Read', 'input-streaming', { input: { path: 'a' } }))!
  assert.equal(toolRowPropsEqual({ row: streaming }, { row: structuredClone(streaming) }), true)
  assert.equal(toolRowPropsEqual({ row: streaming }, { row: { ...streaming, line: { ...streaming.line, detail: 'ab' } } }), false)
  assert.equal(toolRowPropsEqual({ row: streaming }, { row: done }), false)
  assert.equal(toolRowPropsEqual({ row: done }, { row: { ...clone, toolCallId: 'other' } }), false)
})

test('group signatures ignore re-cloning but change when the group changes', () => {
  const parts = bookTurn()
  const before = planParts(parts)
  const after = planParts(structuredClone(parts))
  runs(before).forEach((run, i) => assert.equal(signaturePropsEqual({ item: run }, { item: runs(after)[i] }), true))
  agentsOf(before).forEach((agent, i) => assert.equal(signaturePropsEqual({ item: agent }, { item: agentsOf(after)[i] }), true))
  // Finishing the running inner call changes exactly its parent's signature.
  const finished = structuredClone(parts).map(p => (p.type === 'dynamic-tool' && p.toolCallId === 'inner-901') ? { ...p, state: 'output-available', output: 'ok' } as Part : p)
  const next = planParts(finished)
  const changed = agentsOf(before).filter((a, i) => !signaturePropsEqual({ item: a }, { item: agentsOf(next)[i] })).map(a => a.key)
  assert.deepEqual(changed, ['agent-1'])
  // A new inner call changes its parent's signature too.
  const grown = planParts([...parts, tool('inner-new', 'Read', 'input-streaming', { parent: 'agent-3' })])
  assert.equal(signaturePropsEqual({ item: agentsOf(before)[3] }, { item: agentsOf(grown)[3] }), false)
  assert.ok(GROUP_PAGE_SIZE >= 10)
})

test('the subagent parent is read from whichever provider reports it (agent-agnostic)', () => {
  const part = (meta: unknown) => ({ type: 'dynamic-tool', toolCallId: 'c', toolName: 'Read', state: 'input-available', input: {}, callProviderMetadata: meta } as unknown as Part)
  assert.equal(toolRowOf(part({ 'claude-code': { parentToolCallId: 'agent-1' } }))?.parentToolCallId, 'agent-1')
  assert.equal(toolRowOf(part({ other: { parentToolCallId: 'agent-2' } }))?.parentToolCallId, 'agent-2')
  assert.equal(toolRowOf(part({ 'claude-code': { parentToolCallId: null } }))?.parentToolCallId, undefined)
  assert.equal(toolRowOf(part({ 'claude-code': { parentToolCallId: '' } }))?.parentToolCallId, undefined)
  assert.equal(toolRowOf(part({ x: null, y: 'str' }))?.parentToolCallId, undefined)
  assert.equal(toolRowOf(part(undefined))?.parentToolCallId, undefined)
})

test('consecutive finished calls of one tool share a row that counts them; running and refused calls keep their own', () => {
  const decision = (id: string, state = 'output-available', output: unknown = 'ok') => ({
    type: 'dynamic-tool', toolCallId: id, toolName: 'mcp__acb_records__decisions_record', state, input: {},
    callProviderMetadata: { acb: { display: { label: '決めたことを残しました', running: '決めたことを残しています', many: '決めたことを {n} 件残しました' } } },
    ...(state === 'output-available' ? { output } : {}),
  } as unknown as Part)
  const plan = planParts([decision('d1'), decision('d2'), tool('r1', 'Read', 'output-available'), decision('d3'), decision('d4', 'input-available')])
  const items = runs(plan)[0].items
  assert.deepEqual(items.map(i => i.kind), ['same', 'tool', 'tool', 'tool'])
  const same = items[0] as SameItem
  assert.deepEqual(same.rows.map(r => r.toolCallId), ['d1', 'd2'])
  assert.equal(manyLine(same.row.line, same.rows.length), '決めたことを 2 件残しました')
  assert.equal(runs(plan)[0].key, 'run:d1', 'the run keeps the key of its first call')

  // A refusal (the app's `{ error }` answer) is never folded into the successes, and says why in the app's words.
  const refused = decision('d6', 'output-available', [{ type: 'text', text: JSON.stringify({ error: 'この部署には書けません。', code: 'FORBIDDEN' }) }])
  const plan2 = planParts([decision('d5'), refused])
  assert.deepEqual(runs(plan2)[0].items.map(i => i.kind), ['tool', 'tool'])
  assert.deepEqual(runs(plan2)[0].items[1].row.failure, { reason: 'この部署には書けません。' })
})

test('a row never shows a raw tool id: the stream\'s line, else the built-in one, else the muted 「道具を使いました」', () => {
  const live = toolRowOf({
    type: 'dynamic-tool', toolCallId: 'a', toolName: 'mcp__acb_records__records_create', state: 'output-available', input: {}, output: 'ok',
    callProviderMetadata: { acb: { display: { label: '記録を作りました', running: '記録を作っています', many: '記録を {n} 件作りました', detail: 'タスク「修正見積」' } } },
  } as unknown as Part)!
  assert.equal(live.line.label, '記録を作りました')
  assert.equal(live.line.detail, 'タスク「修正見積」')
  const own = toolRowOf(tool('b', 'mcp__my_crm__find_customer', 'output-available'))!
  assert.equal(own.line.label, 'ほかの道具を使いました')
  assert.equal(own.line.technical, 'my_crm・find_customer', 'the technical name only for the expanded row')
  assert.equal(own.line.muted, true)
  assert.equal(toolRowOf(tool('s', 'Skill', 'output-available', { input: { skill: 'proposal' } }))!.line.detail, 'proposal')
  const errored = toolRowOf(tool('c', 'Read', 'output-error', { errorText: 'ENOENT: no such file /Users/x/.ssh/id_rsa' }))!
  assert.deepEqual(errored.failure, { reason: undefined }, 'a raw English error is never shown as the reason')
})

// Sub-agents side by side (chat-and-agents.md "Sub-agents"): one line says how many and how many still work, so a
// split read stays one glance; a single sub-agent's own row says it already.
test('sub-agents side by side in one run are counted with those still working; one alone is not', () => {
  const run = (parts: Part[]) => (planParts(parts).find(i => i.kind === 'run') as RunItem).items
  const three = run([
    tool('a1', 'Agent', 'output-available', { input: { description: 'A' } }),
    tool('a2', 'Task', 'input-available', { input: { description: 'B' } }),
    tool('a3', 'Agent', 'input-available', { input: { description: 'C' } }),
    tool('r1', 'Read', 'output-available', { parent: 'a2' }),
  ])
  assert.deepEqual(parallelSubagents(three), { total: 3, running: 2 })
  assert.equal(parallelSubagents(run([tool('a1', 'Agent', 'input-available'), tool('g', 'Grep', 'output-available')])), null)
})


test('a card declared afterReply is planned under the reply even when its tool ran before the words', () => {
  const offer = { type: 'data-work-story-offer', id: 'work-story-offer-one', data: { id: 'one', companyId: 'co', conversationId: 'conv', at: '2027-01-02T01:00:00.000Z' } } as Part
  const calendar = { type: 'data-calendar-entry', id: 'calendar-entry-one', data: {} } as Part
  const plan = planParts([calendar, offer, text('返事の本文')])
  assert.deepEqual(plan.map(item => item.kind === 'part' ? item.part.type : item.kind), ['data-calendar-entry', 'text', 'data-work-story-offer'])
})
