// Main stops every turn at work when its person signs out, before the server is told, and when another person signs in;
// a request still being prepared never reaches the AI. Through the real main.ts and chat server with the API key's chat,
// which starts no program: Anthropic's answer never comes, so the turn is at work until main stops it. That the member's
// own Claude Code is ended by it too: ipc-sign-out-stops-ai.test.ts.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { loadMain, type MainHarness } from './ipc-harness/main-harness.ts'

const ANTHROPIC = 'https://api.anthropic.com'
let h: MainHarness
let chat: { port: number; authToken: string }
let nth = 0
const open: Array<() => void> = []

before(async () => {
  h = await loadMain({ config: { authMode: 'api-key' } })
  await h.startApp()
  await h.invoke('config:setApiKey', 'sk-ant-FAKE-0000')
  chat = await h.invoke('chat-server:getInfo')
})
after(async () => { open.forEach(leave => leave()); await h.shutdown() })

const until = async (what: string, ok: () => boolean) => {
  for (let i = 0; i < 2_000; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 10)) }
  assert.fail(`never: ${what}`)
}
const asked = () => h.server.requests.filter(r => r.origin === ANTHROPIC).length
const who = (id: string) => h.server.on('GET', '/api/me', { json: { success: true, data: { id, email: `${id}@example.com`, name: id } } })

/** a signed in, with the company open; `turn` sends one message and answers what came back so far. */
async function company(): Promise<{ turn(id: string): () => string }> {
  h.server.reset()
  h.server.otherOrigins.add(ANTHROPIC)
  h.server.on('POST', '/v1/messages', () => new Promise<never>(() => {}))
  h.server.on('GET', '/api/companies/co-a', { json: { success: true, data: { id: 'co-a', name: 'co-a', folderKind: 'none' } } })
  h.server.on('GET', '/api/companies/co-a/departments', { json: { success: true, data: [] } })
  await h.signInAs('a', ['co-a'])
  const parent = h.companyDir(`a-${++nth}`)
  await h.allowRoot(parent)
  const folder = path.join(parent, '会社')
  assert.deepEqual(await h.invoke('companySetup:openWorkingFolder', folder, 'co-a'), { success: true })
  return {
    turn(id) {
      let body = ''
      const req = http.request({ host: '127.0.0.1', port: chat.port, path: '/api/chat', method: 'POST', headers: { Authorization: `Bearer ${chat.authToken}`, 'Content-Type': 'application/json' } }, res => { res.on('data', d => { body += d }); res.on('error', () => {}) })
      req.on('error', () => {})
      req.end(JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: '見積書を作って' }] }], companyId: 'co-a', companyRootPath: folder, workingDirectory: folder, appSessionId: id }))
      open.push(() => req.destroy())
      return () => body
    },
  }
}
const stopped = (body: string) => body.includes('"reason":"signed-out"')

test('signing out stops every turn before the server answers the sign-out', async () => {
  const { turn } = await company()
  const turns = [turn('conv-1'), turn('conv-2')]
  await until('both at work', () => asked() === 2)
  let answer!: () => void
  const held = new Promise<void>(r => { answer = r })
  h.server.on('POST', '/api/auth/sign-out', async () => { await held; return { json: { success: true } } })
  let over = false
  const leaving = h.invoke('auth:signOut').then(() => { over = true })
  await until('both stopped', () => turns.every(body => stopped(body())))
  assert.equal(over, false)
  answer()
  await leaving
})

test('the same person confirmed again keeps their turn; another person signed in without a sign-out stops it', async () => {
  const { turn } = await company()
  const body = turn('conv-3')
  await until('at work', () => asked() === 1)
  await h.invoke('auth:getSession')
  await new Promise(r => setTimeout(r, 300))
  assert.equal(stopped(body()), false)
  who('c')
  await h.invoke('auth:getSession')
  await until('stopped', () => stopped(body()))
})

test('a request still being prepared when its person signs out never reaches the AI', async () => {
  const { turn } = await company()
  let answer!: () => void
  const held = new Promise<void>(r => { answer = r })
  h.server.on('GET', '/api/companies/co-a/me/agent-policy', async () => { await held; return { status: 503, json: {} } })
  const body = turn('conv-4')
  await until('being prepared', () => h.server.to(/agent-policy/).length > 0)
  await h.invoke('auth:signOut')
  answer()
  await until('answered', () => body() !== '')
  await new Promise(r => setTimeout(r, 300))
  assert.equal(asked(), 0)
})
