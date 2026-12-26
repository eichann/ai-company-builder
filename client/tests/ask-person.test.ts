// `ask_person` on this PC (electron/features/ai-turns/ask-person.ts): from the question on, every tool of the turn is refused.
// The asking itself, against the server's own rules: server/tests/integration/ask-person.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { z } from 'zod'
import type { claudeCode } from 'ai-sdk-provider-claude-code'
import { createAskPerson } from '../electron/features/ai-turns/ask-person'
import { createClaudeConnection } from '../electron/agents/claude'
import { createChatTurns } from '../electron/chat-turns'
import { RUN_SO_FAR_MAX } from '../../shared/core/run-questions'
import { trustingChatPlace } from './chat-place-trusting.ts'

const ASKED = { to: null, question: '前回は何が問題でしたか？', looked: '前回の記録', done: '内容の整理' }

test('while the question is on its way nothing else is asked, and what was on its way then never reaches a later turn', async () => {
  const sent: unknown[] = []
  let answer: (r: { status: number }) => void = () => {}
  const stopped: string[] = []
  const asking = createAskPerson({
    session: (_c, _m, _p, body) => { sent.push(body); return new Promise(resolve => { answer = resolve }) },
    runNow: async () => null, stopTurn: (c, why) => { stopped.push(`${c} ${why}`) },
  })
  const base = { allowsRecordTool: (n: string) => n === 'records_get', builtinTools: [] }
  const run = { companyId: 'c', runId: 'r', generation: 1 }
  const access = asking.starts('conv-1', run, base)
  assert.deepEqual(['records_get', 'ask_person', 'records_create'].map(access.allowsRecordTool), [true, true, false])
  assert.equal(access.over?.(), null)
  const tools = asking.toolsOf('conv-1')!
  const first = tools.execute('ask_person', ASKED)
  assert.ok(access.over?.())
  await new Promise(resolve => setImmediate(resolve))
  assert.match(await tools.execute('ask_person', ASKED), /もう何もしないで/)
  assert.equal(sent.length, 1)
  answer({ status: 201 })
  await first
  assert.deepEqual(stopped, ['conv-1 asked-person'])
  assert.ok(access.over?.())
  assert.equal(asking.toolsOf('conv-1'), null)
  assert.equal(asking.toolsOf('conv-2'), null)
})

test('asked before it made anything: told once to do first what it can; asked again, it goes', async () => {
  for (const [wrote, sent] of [[false, [0, 1]], [true, [1]]] as const) {
    let asked = 0
    const asking = createAskPerson({ session: async () => { asked++; return { status: 201 } }, runNow: async () => ({ waits: false, running: 1, wrote }), stopTurn: () => {} })
    asking.starts('conv-1', { companyId: 'c', runId: 'r', generation: 1 }, { allowsRecordTool: () => false, builtinTools: [] })
    const tools = asking.toolsOf('conv-1')!
    for (const n of sent) { await tools.execute('ask_person', ASKED); assert.equal(asked, n) }
  }
})

test('a run taken from this app meanwhile is stopped, not told to go on', async () => {
  const stopped: string[] = []
  const asking = createAskPerson({ session: async () => ({ status: 409, code: 'RUN_SUPERSEDED' }), runNow: async () => ({ waits: false, running: 2, wrote: true }), stopTurn: (_c, why) => { stopped.push(why) } })
  const access = asking.starts('conv-1', { companyId: 'c', runId: 'r', generation: 1 }, { allowsRecordTool: () => false, builtinTools: [] })
  await asking.toolsOf('conv-1')!.execute('ask_person', ASKED)
  assert.deepEqual([stopped, access.over?.() !== null], [['job-ended'], true])
})

test('its request\'s answer lost: it goes on only while the run is still this claim\'s — not when it was answered already, or is another PC\'s', async () => {
  for (const [now, ends] of [
    [{ waits: false, running: 1, wrote: true }, null], [{ waits: true, running: null, wrote: true }, 'asked-person'],
    [{ waits: false, running: null, wrote: true }, 'job-ended'], [{ waits: false, running: 2, wrote: true }, 'job-ended'], [null, 'job-ended'],
  ] as const) {
    const stopped: string[] = []
    const asking = createAskPerson({ session: async () => null, runNow: async () => now, stopTurn: (_c, why) => { stopped.push(why) } })
    const access = asking.starts('conv-1', { companyId: 'c', runId: 'r', generation: 1 }, { allowsRecordTool: () => false, builtinTools: [] })
    const said = JSON.parse(await asking.toolsOf('conv-1')!.execute('ask_person', ASKED))
    assert.deepEqual([stopped, access.over?.() === null, 'error' in said], [ends ? [ends] : [], ends === null, ends === null], JSON.stringify(now))
  }
})

test('Claude: once the run is over, a file, a record and the question itself are refused before they run', async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let options: any
  const factory = ((_m: string, o: unknown) => { options = o; return {} as ReturnType<typeof claudeCode> }) as typeof claudeCode
  let over: string | null = null
  createClaudeConnection({ getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', getShellEnv: () => ({}) }, factory).createChatModel({
    workingDirectory: '/co', unattended: { builtinTools: ['Read', 'Write'], over: () => over },
    records: { specs: [{ name: 'ask_person', description: '', schema: z.object({}), readOnly: false }], execute: async () => '{}', close: async () => {}, instructions: '' } as never,
  })
  const verdict = async (tool_name: string) => (await options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input: { file_path: '/co/a.md' }, tool_use_id: tool_name })).hookSpecificOutput
  const tools = ['Write', 'Read', 'mcp__acb_records__ask_person']
  for (const t of tools) assert.notEqual((await verdict(t))?.permissionDecision, 'deny', t)
  over = '質問を書いています。'
  for (const t of tools) assert.deepEqual([(await verdict(t)).permissionDecision, (await verdict(t)).permissionDecisionReason], ['deny', over], t)
})

test('the chat server hands the run\'s end to its agent', async () => {
  const { startChatServer } = await import('../electron/chat-server')
  const over = () => null
  let given: { unattended?: { over?: unknown } } | undefined
  const server = await startChatServer({
    chatPlace: trustingChatPlace, getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }), createRecordTools: async () => null,
    pluginStepTools: () => ({ allowsRecordTool: () => true, builtinTools: [], over }), stepWriteArea: async () => 'sales/.personal/visit-1',
    createConnection: (_id: string, host: never) => ({ ...createClaudeConnection(host), readMetadata: () => ({}), createChatModel: (r: typeof given) => { given = r; throw new Error('enough') } }),
  } as never)
  try {
    await (await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'x' }] }], companyId: 'co', companyRootPath: os.tmpdir(), workingDirectory: os.tmpdir(), appSessionId: 'conv-over-01', aiTurnStep: 'sample-visits__look' }),
    })).text()
  } finally { server.server.close() }
  assert.equal(given?.unattended?.over, over)
})

test('the reply says why it ended there', () => {
  const said: string[] = []
  const turns = createChatTurns()
  const turn = turns.track({ appSessionId: 'c' }, new AbortController().signal, { push: (p: { delta?: string }) => { if (p.delta) said.push(p.delta) } } as never)
  turns.abort(() => true, 'asked-person')
  turn.end()
  assert.match(said.join(), /質問を書いて止まりました/)
})

test('back to its person with words longer than are kept: the end of them, where it says what is left, and what was done before', async () => {
  const sent: Array<{ to: unknown; soFar: string }> = []
  const asking = createAskPerson({ session: async (_c, _m, _p, body) => { sent.push(body as never); return { status: 201 } }, runNow: async () => null, stopTurn: () => {} })
  assert.equal(await asking.goesBack({ companyId: 'c', runId: 'r', generation: 2 }, { since: '', said: `${'あ'.repeat(5000)}人数を聞いてください`, before: `教材を作った${'い'.repeat(1900)}` }), true)
  const [{ to, soFar }] = sent
  assert.equal(to, null)
  assert.ok(soFar.length <= RUN_SO_FAR_MAX && soFar.includes('人数を聞いてください') && soFar.includes('教材を作った'), String(soFar.length))
})
