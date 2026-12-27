// An AI works for the person who asked it: once they sign out, or another person signs in, it writes no more into the
// company's folder, and main sees to that itself (the page that asked may still be open). Through the real main.ts and
// chat server, with a stand-in for the Claude Code command (ipc-harness/fake-claude.mjs) that writes until it is stopped.
// Runs on macOS and Windows; ipc-sign-out-turns.test.ts guards on every system that main stops the turns.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { writeFakeProgram } from './fake-program'
import { loadMain, type MainHarness } from './ipc-harness/main-harness.ts'

let h: MainHarness
let chat: { port: number; authToken: string }
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-fake-home-'))
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))

before(async () => {
  const bin = path.join(home, '.local', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  writeFakeProgram(bin, 'claude', `import(${JSON.stringify(new URL('./ipc-harness/fake-claude.mjs', import.meta.url).href)})\n`)
  // Where the app looks for it: a Mac's home, and Windows'.
  process.env.HOME = home
  process.env.USERPROFILE = home
  h = await loadMain({ config: { authMode: 'claude-code' } })
  await h.startApp()
  chat = await h.invoke('chat-server:getInfo')
})
const asked: Array<() => void> = []
after(async () => { asked.forEach(leave => leave()); await h.shutdown(); fs.rmSync(home, { recursive: true, force: true }) })

let opened = 0
async function open(who: string, companyId: string): Promise<string> {
  h.server.on('GET', `/api/companies/${companyId}`, { json: { success: true, data: { id: companyId, name: companyId, folderKind: 'none' } } })
  h.server.on('GET', `/api/companies/${companyId}/departments`, { json: { success: true, data: [] } })
  await h.signInAs(who, [companyId])
  const parent = h.companyDir(`${who}-${companyId}-${++opened}`)
  await h.allowRoot(parent)
  const folder = path.join(parent, '会社')
  assert.deepEqual(await h.invoke('companySetup:openWorkingFolder', folder, companyId), { success: true })
  return folder
}
/** One turn of a consultation, as the chat's page asks for it; `leave` is the page going away. */
function ask(folder: string, companyId: string, id: string): { leave(): void; body: () => string; ended: Promise<void> } {
  let body = ''
  let end!: () => void
  const ended = new Promise<void>(r => { end = r })
  const req = http.request({ host: '127.0.0.1', port: chat.port, path: '/api/chat', method: 'POST', headers: { Authorization: `Bearer ${chat.authToken}`, 'Content-Type': 'application/json' } }, res => {
    res.on('data', d => { body += d }); res.on('close', end); res.on('error', () => {})
  })
  req.on('error', () => end())
  req.end(JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: '見積書を作って' }] }], companyId, companyRootPath: folder, workingDirectory: folder, appSessionId: id }))
  asked.push(() => req.destroy())
  return { leave: () => req.destroy(), body: () => body, ended }
}
const files = (folder: string) => fs.readdirSync(folder).filter(f => f.startsWith('ai-'))
const written = (folder: string) => files(folder).reduce((n, f) => n + fs.statSync(path.join(folder, f)).size, 0)
async function works(folder: string, count: number, turns: Array<{ body(): string }>) {
  for (let i = 0; i < 800; i++) { if (files(folder).length === count) return; await wait(50) }
  assert.fail(`the AI never wrote: ${turns.map(t => t.body()).join('\n')}`)
}
/** The command has 2 s to end by itself: the Agent SDK's on a Mac, host-process.ts `endOnceStopped` on Windows. */
async function stops(folder: string) {
  await wait(3500)
  const at = written(folder)
  await wait(600)
  assert.equal(written(folder), at, 'the AI still writes')
}

/** Two turns of one person at once: every kind of consultation (とまり, a work step, an automatic one) is such a turn. */
async function twoAtWork(): Promise<{ folder: string; turns: Array<ReturnType<typeof ask>> }> {
  h.server.reset()
  const folder = await open('a', 'co-a')
  const turns = [ask(folder, 'co-a', 'conv-1'), ask(folder, 'co-a', 'conv-2')]
  await works(folder, 2, turns)
  return { folder, turns }
}
const who = (id: string) => h.server.on('GET', '/api/me', { json: { success: true, data: { id, email: `${id}@example.com`, name: id } } })

test('signing out stops every AI at work, though the page that asked stays open, and the reply says why', async () => {
  const { folder, turns } = await twoAtWork()
  await h.invoke('auth:signOut')
  // Before the AI has ended: neither may ask for another tool (fake-claude.mjs).
  assert.equal(fs.readdirSync(folder).filter(f => f.startsWith('closed-')).length, 2)
  await stops(folder)
  for (const turn of turns) { await turn.ended; assert.match(turn.body(), /ログアウトしたか、ログインする人が変わったため、AI を止めました/) }
})

test('a server that does not answer the sign-out does not keep the AI at work meanwhile', async () => {
  const { folder } = await twoAtWork()
  let answered!: () => void
  const held = new Promise<void>(r => { answered = r })
  h.server.on('POST', '/api/auth/sign-out', async () => { await held; return { json: { success: true } } })
  let over = false
  const leaving = h.invoke('auth:signOut').then(() => { over = true })
  await stops(folder)
  assert.equal(over, false)
  answered()
  await leaving
})

test('a reply stopped by the sign-out is saved with the words that say why, and is there when the same person comes back', async () => {
  h.server.reset()
  const folder = await open('a', 'co-a')
  const turn = ask(folder, 'co-a', 'conv-kept')
  await works(folder, 1, [turn])
  // The page ends the reply at main's word and saves it (ui/chat-panel.spec.ts "a reply main stopped is over and saved").
  const told = async () => { while (!turn.body().includes('data-turn-stopped')) await wait(5) }
  const saved = told().then(() => h.invoke('chatHistory:saveSession', 'co-a', {
    id: 'conv-kept', companyId: 'co-a', title: '見積', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), writerId: 'w', writeSequence: 1, revision: 0,
    messages: [{ id: 'm', role: 'user', content: '見積書を作って', timestamp: new Date().toISOString() }, { id: 'r', role: 'assistant', content: turn.body(), timestamp: new Date().toISOString() }],
  }))
  await h.invoke('auth:signOut')
  await saved
  await h.signInAs('a', ['co-a'])
  assert.match(JSON.stringify(await h.invoke('chatHistory:getSession', 'co-a', 'conv-kept')), /AI を止めました/)
})

test('another person signed in without a sign-out first: the AI of the person before stops', async () => {
  const { folder } = await twoAtWork()
  who('c')
  await h.invoke('auth:getSession')
  await stops(folder)
})

test('a request still being prepared when its person signs out never runs', async () => {
  h.server.reset()
  const folder = await open('a', 'co-a')
  let asked!: () => void
  let answer!: () => void
  const preparing = new Promise<void>(r => { asked = r })
  const held = new Promise<void>(r => { answer = r })
  h.server.on('GET', '/api/companies/co-a/me/agent-policy', async () => { asked(); await held; return { status: 503, json: {} } })
  const turn = ask(folder, 'co-a', 'conv-3')
  await preparing
  await h.invoke('auth:signOut')
  answer()
  await turn.ended
  await wait(500)
  assert.equal(written(folder), 0, turn.body())
})

test('the same person\'s AI works on: their sign-in is confirmed again, the server ended it, or the server is not reached', async () => {
  const { folder, turns } = await twoAtWork()
  await h.invoke('auth:getSession')
  h.server.on('GET', '/api/me', { status: 401, json: {} })
  await h.invoke('auth:getSession')
  who('a')
  await h.invoke('auth:getSession')
  h.server.offline = true
  await h.invoke('auth:getSession')
  // Past the 2 s a stopped one has to end.
  await wait(3500)
  const at = written(folder)
  await wait(600)
  assert.ok(written(folder) > at, 'the AI was stopped')
  turns.forEach(turn => turn.leave())
  await stops(folder)
})

test('the page is gone (closed, reloaded or crashed: its connection ends): its AI stops', async () => {
  const { folder, turns } = await twoAtWork()
  turns.forEach(turn => turn.leave())
  await stops(folder)
})
