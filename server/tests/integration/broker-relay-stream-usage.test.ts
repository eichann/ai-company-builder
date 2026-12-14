/**
 * Integration Test: a streamed OpenAI call through the relay counts its tokens (audit 2026-12-05 中7,
 * owner decision 2026-12-14 #2). OpenAI's Chat Completions sends the usage in a stream only when the
 * request asks (`stream_options.include_usage`), so the relay asks — the rest of the body unchanged —
 * and a body it cannot read on such a path is refused, never forwarded uncounted. Before, a streamed
 * call counted 0 tokens and a token cap never stopped it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { gzipSync } from 'zlib'
import type { UpstreamClient } from '../../src/ports/upstream'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const FAKE = 'fake-test-key-NOT-REAL-streamusage-0123456789'
const CO = 'su-co'
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, db: any, services: any
let kekDir: string
let keyId: string
const owner = { companyId: CO, userId: 'su-owner', role: 'owner' }
const member = { companyId: CO, userId: 'su-member', role: 'member' }

/** What reached the fake OpenAI: the body as sent and its declared length. */
let sent: Array<{ path: string; body: string; contentLength: string | undefined }> = []

/** Answers like OpenAI: a Chat Completions stream ends with a usage chunk only when the request asked for it. */
const fakeOpenAI: UpstreamClient = {
  async send(req) {
    const chunks: Uint8Array[] = []
    if (req.body) for await (const chunk of req.body) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString('utf8')
    sent.push({ path: req.path, body, contentLength: req.headers['content-length'] })
    const parsed = JSON.parse(body)
    const events = req.path.startsWith('/v1/responses')
      ? ['event: response.completed\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":20,"output_tokens":7,"total_tokens":27}}}\n\n']
      : [
          'data: {"id":"c1","choices":[{"index":0,"delta":{"content":"こんにちは"}}],"usage":null}\n\n',
          ...(parsed.stream_options?.include_usage === true
            ? ['data: {"id":"c1","choices":[],"usage":{"prompt_tokens":40,"completion_tokens":25,"total_tokens":65}}\n\n']
            : []),
          'data: [DONE]\n\n',
        ]
    return {
      ok: true,
      response: {
        status: 200, headers: [['content-type', 'text/event-stream']], viaPrivateAddress: false,
        body: (async function* () { for (const e of events) yield new TextEncoder().encode(e) })(),
      },
    }
  },
}

const tokenFor = () =>
  services.brokerTokens.issue(member, { conversationId: 'conv-su', services: ['openai'], department: null }).value.token as string

async function call(token: string, body: string | Uint8Array, path = '/v1/chat/completions', headers: Record<string, string> = { 'content-type': 'application/json' }) {
  const res = await app.request(`http://acb.test/api/broker/openai${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, ...headers }, body,
  })
  const text = await res.text()
  let json: Json = null
  try { json = JSON.parse(text) } catch { /* a stream */ }
  return { status: res.status, json, text }
}

const lastEvent = () => {
  const row = db.prepare('SELECT * FROM agent_events WHERE company_id = ? ORDER BY seq DESC LIMIT 1').get(CO)
  return { ...row, target: JSON.parse(row.target) }
}
const usedToday = () => services.keyBroker.get(owner).value.keys.find((k: Json) => k.id === keyId).usageToday

beforeAll(async () => {
  kekDir = makeTempDir('acb-su-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'su-owner', ts(), ts())
  for (const [u, r] of [['su-owner', 'owner'], ['su-member', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  const { createServices } = await import('../../src/composition')
  services = createServices(db, undefined, { upstream: fakeOpenAI })
  const { Hono } = await import('hono')
  const { brokerRelayRoutes } = await import('../../src/routes/broker-relay')
  app = new Hono().route('/api/broker', brokerRelayRoutes(services.brokerRelay))
  // No model list: the usage is asked for whatever the key's destinations say.
  const created = await services.keyBroker.create(owner, {
    service: 'openai', displayName: 'OpenAI', secret: FAKE,
    destinations: { hosts: ['api.openai.com'], pathPrefixes: [], models: [] },
    audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] },
    caps: { tokensPerMemberPerDay: 100 },
  })
  keyId = created.value.keys[0].id
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  delete process.env.BROKER_KEK_FILE
})

describe('a streamed OpenAI call counts its tokens', () => {
  it('asks for the usage (the rest of the body as sent), records and counts it, and the token cap then stops the member', async () => {
    const token = tokenFor()
    const original = '{"model":"gpt-5-mini", "stream": true, "messages":[{"role":"user","content":"やあ"}]}'
    const r = await call(token, original)
    expect(r.status).toBe(200)
    // The script sees the usage chunk too (an extra last chunk with no choices: the SDKs read it).
    expect(r.text).toContain('"prompt_tokens":40')
    expect(sent).toHaveLength(1)
    expect(sent[0].body).toBe('{"stream_options":{"include_usage":true},"model":"gpt-5-mini", "stream": true, "messages":[{"role":"user","content":"やあ"}]}')
    expect(sent[0].contentLength).toBe(String(Buffer.byteLength(sent[0].body)))
    expect(lastEvent().target).toMatchObject({ service: 'openai', model: 'gpt-5-mini', tokensIn: 40, tokensOut: 25 })
    expect(usedToday()).toEqual({ requests: 1, tokens: 65 })
    // 65 → 130 of the member's 100: the next call is refused before it is sent.
    expect((await call(token, original)).status).toBe(200)
    const over = await call(token, original)
    expect([over.status, over.json.error.code]).toEqual([429, 'ACB_OVER_CAP'])
    expect(sent).toHaveLength(2)
    services.keyBroker.update(owner, keyId, { caps: { tokensPerMemberPerDay: null } })
  })

  it('asked whatever the type says, on Completions too, an int64 seed kept; a non-streamed or already-asking body goes as it was', async () => {
    services.keyBroker.update(owner, keyId, { caps: { tokensPerMemberPerDay: null } })
    sent = []
    const token = tokenFor()
    // Also when the type does not say JSON: the path decides that the relay reads it.
    await call(token, '{"model":"gpt-5-mini","stream":true,"messages":[]}', '/v1/chat/completions', { 'content-type': 'text/plain' })
    expect(sent[0].body).toBe('{"stream_options":{"include_usage":true},"model":"gpt-5-mini","stream":true,"messages":[]}')
    const plain = '{"model":"gpt-5-mini",  "messages":[]}'
    await call(token, plain)
    expect(sent[1]).toMatchObject({ body: plain })
    const asking = '{"model":"gpt-5-mini","stream":true,"stream_options":{"include_usage":true,"include_obfuscation":false},"messages":[]}'
    await call(token, asking)
    expect(sent[2]).toMatchObject({ body: asking })
    // The legacy Completions API is asked the same way.
    await call(token, '{"model":"gpt-3.5-turbo-instruct","stream":true,"prompt":"やあ"}', '/v1/completions')
    expect(sent[3]).toMatchObject({ path: '/v1/completions', body: '{"stream_options":{"include_usage":true},"model":"gpt-3.5-turbo-instruct","stream":true,"prompt":"やあ"}' })
    // An int64 seed keeps its digits: inserted as text, never rounded through a number.
    const seeded = '{"model":"gpt-5-mini","stream":true,"seed":9223372036854775807,"messages":[]}'
    await call(token, seeded)
    expect(sent[4].body).toBe(`{"stream_options":{"include_usage":true},${seeded.slice(1)}`)
  })

  it('a stream whose own options do not ask for the usage is refused, never written again', async () => {
    sent = []
    const token = tokenFor()
    for (const options of ['{"include_usage":false}', '{"include_obfuscation":false}', 'null']) {
      const r = await call(token, `{"model":"gpt-5-mini","stream":true,"stream_options":${options},"seed":9223372036854775807,"messages":[]}`)
      expect([r.status, r.json.error.code], options).toEqual([403, 'ACB_DESTINATION_NOT_ALLOWED'])
      expect(r.json.error.message).toContain('include_usage を true に')
    }
    expect(sent).toHaveLength(0)
  })

  it('a body the relay cannot read on such a path is refused, nothing sent', async () => {
    sent = []
    const token = tokenFor()
    const zipped = await call(token, gzipSync(Buffer.from('{"model":"gpt-5-mini","stream":true,"messages":[]}')), '/v1/chat/completions',
      { 'content-type': 'application/json', 'content-encoding': 'gzip' })
    expect([zipped.status, zipped.json.error.code]).toEqual([403, 'ACB_DESTINATION_NOT_ALLOWED'])
    expect(zipped.json.error.message).toContain('使った量を数えられません')
    const broken = await call(token, '{"model":"gpt-5-mini","stream":true,', '/v1/chat/completions', { 'content-type': 'text/plain' })
    expect(broken.status).toBe(403)
    expect(sent).toHaveLength(0)
  })

  it('the Responses API is not asked (it reports its usage unasked) and its tokens are counted', async () => {
    sent = []
    const token = tokenFor()
    const body = '{"model":"gpt-5-mini","stream":true,"input":"やあ"}'
    expect((await call(token, body, '/v1/responses')).status).toBe(200)
    expect(sent[0].body).toBe(body)
    expect(lastEvent().target).toMatchObject({ tokensIn: 20, tokensOut: 7 })
  })
})
