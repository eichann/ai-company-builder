// The API key's own chat, through the real chat server and connection; only the call to Anthropic is answered here.
// Its model was retired on 2026-06-15 and every turn failed with 「model: claude-sonnet-4-…」 (found 2026-12-23).
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { trustingChatPlace } from './chat-place-trusting.ts'
import { API_MODEL_UNAVAILABLE_WORDS } from '../electron/agents/model-unavailable'

type Sent = { model: string; max_tokens: number; messages: { role: string; content: { type: string; signature?: string }[] }[] }
type Answer = (nth: number) => Response

const failure = (status: number, type: string, message: string): Answer => () =>
  new Response(JSON.stringify({ type: 'error', error: { type, message } }), { status, headers: { 'content-type': 'application/json' } })

/** A streamed reply that thinks, then uses a tool or says `はい`. */
function reply(tool?: { name: string; input: unknown }): Response {
  const events = [
    { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'this-turn' } },
    { type: 'content_block_stop', index: 0 },
    ...(tool ? [
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu', name: tool.name, input: {} } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) } },
    ] : [
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'はい' } },
    ]),
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]
  return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}

async function turn(answer: Answer): Promise<{ sent: Sent[]; body: string }> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-api-key-chat-')))
  fs.writeFileSync(path.join(root, 'memo.txt'), 'みかん')
  const real = globalThis.fetch
  const sent: Sent[] = []
  const fetching = mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith('https://api.anthropic.com/')) return real(input, init)
    sent.push(JSON.parse(String(init?.body)) as Sent)
    return answer(sent.length)
  })
  const { startChatServer } = await import('../electron/chat-server')
  const server = await startChatServer({
    chatPlace: trustingChatPlace, listenPort: 0,
    getAuthMode: () => 'api-key', getApiKey: () => 'not-a-key', buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => false, getClaudeCodeCliPath: () => '/test/claude',
    requestToolApproval: async () => ({ approved: true }), getWriteGuard: () => ({ root, getAccess: () => undefined }),
  } as never)
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        companyId: 'co', companyRootPath: root, workingDirectory: root, appSessionId: 'conv-api-key-01',
        messages: [
          { id: 'u1', role: 'user', parts: [{ type: 'text', text: '前の質問' }] },
          { id: 'a1', role: 'assistant', parts: [{ type: 'reasoning', text: '', state: 'done', providerMetadata: { anthropic: { signature: 'earlier-turn' } } }, { type: 'text', text: '前の返事' }] },
          { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'memo.txt を読んで' }] },
        ],
      }),
    })
    return { body: await response.text(), sent }
  } finally {
    server.server.close(); fetching.mock.restore(); fs.rmSync(root, { recursive: true, force: true })
  }
}

const signatures = (request: Sent) => request.messages.flatMap(m => m.content).filter(c => c.type === 'thinking').map(c => c.signature)

test('a turn runs on a current model with room for a long reply; earlier turns\' thinking is not sent again, this turn\'s is', async () => {
  const { sent, body } = await turn(nth => reply(nth === 1 ? { name: 'readFile', input: { path: 'memo.txt' } } : undefined))
  assert.equal(sent.length, 2, body)
  for (const request of sent) {
    assert.equal(request.model, 'claude-sonnet-5-6')
    assert.equal(request.max_tokens, 64_000)
  }
  assert.ok(sent[0].messages.some(m => m.role === 'assistant'), 'the earlier reply itself is still sent')
  assert.deepEqual(signatures(sent[0]), [])
  assert.deepEqual(signatures(sent[1]), ['this-turn'], 'a tool step carries its own thinking on')
  assert.match(body, /はい/)
})

test('a key that cannot use the model reads what to do, never the API\'s English; another failure passes', async () => {
  const retired = await turn(failure(404, 'not_found_error', 'model: claude-sonnet-5-6'))
  assert.ok(retired.body.includes(API_MODEL_UNAVAILABLE_WORDS), retired.body)
  assert.doesNotMatch(retired.body, /model: claude/)
  const retention = await turn(failure(400, 'invalid_request_error', 'In order to access this model, your organization or workspace must have data retention enabled.'))
  assert.ok(retention.body.includes(API_MODEL_UNAVAILABLE_WORDS), retention.body)
  const other = await turn(failure(400, 'invalid_request_error', 'prompt is too long'))
  assert.ok(!other.body.includes(API_MODEL_UNAVAILABLE_WORDS) && other.body.includes('prompt is too long'), other.body)
})
