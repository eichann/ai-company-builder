import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentInteractions } from '../electron/agent-interactions'
import { createToolApprovals } from '../electron/features/agent-interactions/ipc'
import { describePermissions, readQuestions } from '../electron/agents/codex-interactions'
import type { AgentInteractionRequest } from '../shared/agent-interaction'
const questions = readQuestions([{ id: 'format', header: '形式', question: '保存形式は？', options: [{ label: 'Markdown', description: '編集可能' }], isOther: true, isSecret: false }])
test('requests are scoped by renderer and conversation, validate answers, close once', async () => {
  const events: string[] = []
  const broker = new AgentInteractions((_owner, event) => events.push(event))
  const p = broker.request(1, 'chat-a', { kind: 'questions', questions }, new AbortController().signal)
  const request = broker.list(1)[0]
  assert.equal(broker.list(2).length, 0); assert.equal(request.appSessionId, 'chat-a')
  assert.equal(broker.respond(2, request.id, { answers: { format: 'Markdown' } }), false)
  assert.equal(broker.respond(1, request.id, { answers: {} }), false)
  assert.equal(broker.respond(1, request.id, { answers: { format: '独自形式' } }), true)
  assert.deepEqual(JSON.parse(JSON.stringify(await p)), { answers: { format: '独自形式' } })
  assert.equal(broker.respond(1, request.id, { cancelled: true }), false)
  assert.deepEqual(events, ['request', 'closed'])
})
test('abort, renderer closure and timeout settle pending requests and remove cards', async () => {
  const broker = new AgentInteractions(() => {}, 10)
  const abort = new AbortController()
  const p = broker.request(1, 'a', { kind: 'questions', questions }, abort.signal)
  abort.abort(); assert.deepEqual(await p, { cancelled: true, reason: 'aborted' })
  const q = broker.request(1, 'b', { kind: 'questions', questions }, new AbortController().signal)
  broker.closeOwner(1); assert.deepEqual(await q, { cancelled: true, reason: 'aborted' })
  assert.deepEqual(await broker.request(1, 'c', { kind: 'questions', questions }, new AbortController().signal), { cancelled: true, reason: 'timeout' })
  assert.deepEqual(broker.list(1), [])
})
test('permission UI only enables known, completely displayed grants', async () => {
  const description = describePermissions({ network: { enabled: true }, fileSystem: { read: ['/tmp/a'], write: ['/tmp/b'], entries: [{ path: { type: 'path', path: '/tmp/c' }, access: 'write' }] } }, '出力を保存', '/tmp')
  assert.equal(description.supported, true); assert.equal(description.entries.length, 3); assert.equal(description.network, true)
  for (const permissions of [{ fileSystem: { entries: [{ path: { type: 'special', value: 'root' }, access: 'write' }] } }, { network: { enabled: true, extra: 'unknown' } }, { fileSystem: { write: ['relative'] } }, { futurePermission: true }]) {
    const d = describePermissions(permissions, '', '')
    assert.equal(d.supported, false)
    let request!: AgentInteractionRequest
    const broker = new AgentInteractions((_owner, event, r) => { if (event === 'request') request = r })
    const p = broker.request(1, 'a', d, new AbortController().signal)
    assert.equal(broker.respond(1, request.id, { approved: true }), false)
    broker.respond(1, request.id, { approved: false }); assert.deepEqual(await p, { approved: false })
  }
})
test('invalid/duplicate questions fail explicitly instead of silently sending empty answers', () => {
  assert.throws(() => readQuestions([]))
  assert.throws(() => readQuestions([{ ...questions[0], id: '__proto__' }]))
  assert.throws(() => readQuestions([questions[0], questions[0]]))
})

test("a run's screen answers a conversation's one open choice prompt as its card would: checked the same, first answer only", async () => {
  const interactions = new AgentInteractions(() => {})
  const question = { question: 'どの案？', header: '案', multiSelect: false, options: [{ label: 'A', description: '' }, { label: 'B', description: '' }] }
  const asked = interactions.request(7, 'conv-1', { kind: 'choices', agent: 'claude', questions: [question] }, new AbortController().signal)
  assert.equal(interactions.answerChoices('conv-2', [{ selected: ['A'] }]), false, 'another conversation')
  assert.equal(interactions.answerChoices('conv-1', [{ selected: ['C'] }]), false, 'not one of its choices')
  assert.equal(interactions.answerChoices('conv-1', [{ selected: ['A', 'B'] }]), false, 'one pick only')
  assert.equal(interactions.answerChoices('conv-1', [{ selected: ['B'] }]), true)
  assert.deepEqual(await asked, { choices: [{ selected: ['B'] }] })
  assert.equal(interactions.answerChoices('conv-1', [{ selected: ['A'] }]), false, 'answered already')
})

test('where nobody watches, a command that deletes is refused at once and no banner is shown; every other question is still the person\'s', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const shown: string[] = []
  const approvals = createToolApprovals(r => { shown.push(r.toolUseId) }, id => id === 'alone')
  assert.deepEqual(await approvals.request('Bash', { command: 'rm -f old.html' }, 'u1', 'alone'), { approved: false })
  assert.deepEqual(await approvals.request('Bash', { command: ['bash', '-lc', 'rm old.html'] }, 'u2', 'alone'), { approved: false })
  assert.deepEqual(shown, [])
  // Asked as ever: watched, a private folder's question, another tool, a command that is not one of those.
  const asked = [
    approvals.request('Bash', { command: 'rm -f old.html' }, 'u3', 'watched'),
    approvals.request('Bash', { command: 'rm -f old.html' }, 'u4', 'alone', '限られた人だけのフォルダを読みますか？'),
    approvals.request('Write', { file_path: 'a.md' }, 'u5', 'alone'),
    approvals.request('Bash', { command: 'ls' }, 'u6', 'alone'),
  ]
  assert.deepEqual(shown, ['u3', 'u4', 'u5', 'u6'])
  for (const id of shown) approvals.respond(id, true)
  assert.deepEqual(await Promise.all(asked), asked.map(() => ({ approved: true })))
})
