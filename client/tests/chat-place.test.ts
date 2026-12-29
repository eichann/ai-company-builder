// Where a consultation's AI works is main's decision (electron/features/chat/place.ts; security review 2026-12-14,
// after audit 2026-12-05 #2). The chat server took the working folder, the company folder and the company from the
// page's request as they were: a script in the page could start a turn in any folder of the computer (the home
// folder), or name no company so that 「AI の囲い」 never applied. Now a request only picks among the places main knows.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs.ts'
import { AllowedRoots } from '../electron/allowed-roots.ts'
import { createChatPlaces } from '../electron/features/chat/place.ts'
import { CHAT_PLACE_REFUSED_CODE } from '../electron/chat-server.ts'

const base = makeTempDir('acb-chat-place-')
after(() => removeTempDir(base))
const company = path.join(base, 'company')
const sales = path.join(company, '営業')
const other = path.join(base, 'other-company')
const outside = path.join(base, 'home')
for (const dir of [sales, other, outside]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(sales, 'memo.md'), 'm')
fs.symlinkSync(outside, path.join(company, 'link-out'))
fs.symlinkSync(other, path.join(company, 'link-other'))

function world(refusal: (companyId: string, folder: string) => string | null = (id, folder) => (id === 'co' && folder === company ? null : 'not yours')) {
  const paths = new AllowedRoots()
  paths.add(company)
  paths.add(other)
  const asked: string[] = []
  let generation = 1
  const decide = createChatPlaces({
    paths,
    companyFolderRefusal: async (companyId, folder) => { asked.push(`${companyId} ${folder}`); return refusal(companyId, folder) },
    generation: () => generation,
  })
  return { decide, asked, signIn: () => { generation++ } }
}

test('a turn works only in a registered company folder of that company, in that folder or below', async () => {
  const { decide } = world()
  assert.deepEqual(await decide({ companyId: 'co', companyRootPath: company, workingDirectory: sales }), { companyId: 'co', companyRoot: company, workingDirectory: sales })
  assert.deepEqual(await decide({ companyId: 'co', companyRootPath: company, workingDirectory: company }), { companyId: 'co', companyRoot: company, workingDirectory: company })
  const refused: Array<[string, Record<string, unknown>]> = [
    ['the working folder outside every company folder', { companyId: 'co', companyRootPath: company, workingDirectory: outside }],
    ['the working folder through a link out of the company', { companyId: 'co', companyRootPath: company, workingDirectory: path.join(company, 'link-out') }],
    ['the working folder through a link into another registered folder', { companyId: 'co', companyRootPath: company, workingDirectory: path.join(company, 'link-other') }],
    ['the working folder in another registered folder', { companyId: 'co', companyRootPath: company, workingDirectory: other }],
    ['a company folder that is not a registered one', { companyId: 'co', companyRootPath: outside, workingDirectory: outside }],
    ['a folder inside the company named as the company folder', { companyId: 'co', companyRootPath: sales, workingDirectory: sales }],
    ['another company named for this folder', { companyId: 'other', companyRootPath: company, workingDirectory: sales }],
    ['a registered folder that is not this company\'s', { companyId: 'co', companyRootPath: other, workingDirectory: other }],
    ['a file as the working folder', { companyId: 'co', companyRootPath: company, workingDirectory: path.join(sales, 'memo.md') }],
    ['a folder not made yet', { companyId: 'co', companyRootPath: company, workingDirectory: path.join(sales, 'new') }],
    ['no company', { companyRootPath: company, workingDirectory: sales }],
    ['no company folder', { companyId: 'co', workingDirectory: sales }],
    ['no working folder', { companyId: 'co', companyRootPath: company }],
    ['not strings', { companyId: 'co', companyRootPath: [company], workingDirectory: { path: sales } }],
  ]
  for (const [what, request] of refused) assert.equal(await decide(request), null, what)
})

test('the company folder is confirmed once per sign-in, and asked again after another sign-in', async () => {
  let mine = true
  const { decide, asked, signIn } = world(() => (mine ? null : 'not yours'))
  const request = { companyId: 'co', companyRootPath: company, workingDirectory: sales }
  assert.ok(await decide(request))
  assert.ok(await decide(request))
  assert.equal(asked.length, 1)
  mine = false
  signIn()
  assert.equal(await decide(request), null)
})

// --- the chat server: nothing of the turn starts before main decided its place ---------------------------------------

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }

async function post(config: Record<string, unknown>, body: Record<string, unknown>) {
  const { startChatServer } = await import('../electron/chat-server')
  const started: Array<{ workingDirectory?: string }> = []
  const sandboxAsked: string[] = []
  const server = await startChatServer({
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getAgentSandbox: async (companyId: string, root: string) => { sandboxAsked.push(`${companyId} ${root}`); return undefined },
    createConnection: () => ({
      id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
      createTitleModel: () => { throw new Error('no title') },
      createChatModel: (req: { workingDirectory?: string }) => {
        started.push(req)
        return new MockLanguageModelV3({
          doStream: async () => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }),
        })
      },
    }),
    ...config,
  } as never)
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'hi' }] }], appSessionId: 'conv-place-0001', ...body }),
    })
    const text = await res.text()
    return { status: res.status, text, started, sandboxAsked }
  } finally { server.server.close() }
}

test('the chat server starts no agent in a place main does not know, and none at all without main\'s decision', async () => {
  const { decide } = world()
  const home = await post({ chatPlace: decide }, { companyId: 'co', companyRootPath: company, workingDirectory: outside })
  assert.equal(home.status, 403)
  assert.match(home.text, new RegExp(CHAT_PLACE_REFUSED_CODE))
  assert.deepEqual(home.started, [], 'no agent started in the home folder')
  // No company named: before, the turn ran with no sandbox looked up at all.
  const noCompany = await post({ chatPlace: decide }, { workingDirectory: sales })
  assert.equal(noCompany.status, 403)
  assert.deepEqual(noCompany.started, [])
  // A chat server without the decider refuses every turn (fail closed).
  const none = await post({}, { companyId: 'co', companyRootPath: company, workingDirectory: sales })
  assert.equal(none.status, 403)
  assert.deepEqual(none.started, [])
  // The company's own folder: the agent starts there, and the sandbox is looked up for that company.
  const ok = await post({ chatPlace: decide }, { companyId: 'co', companyRootPath: company, workingDirectory: sales })
  assert.equal(ok.status, 200)
  assert.equal(ok.started[0]?.workingDirectory, sales)
  assert.deepEqual(ok.sandboxAsked, [`co ${company}`])
  // Only main's answer is used afterwards, never the request's own words.
  const decided = await post({ chatPlace: async () => ({ companyId: 'co', companyRoot: company, workingDirectory: sales }) }, { companyId: 'other', companyRootPath: other, workingDirectory: other })
  assert.equal(decided.started[0]?.workingDirectory, sales)
  assert.deepEqual(decided.sandboxAsked, [`co ${company}`])
})

// The inventory: every way the app starts an agent or a model for a consultation. A new one must decide its place
// through main (place.ts) or be listed here with why it touches no folder.
test('every place that starts an agent for a turn is known: the chat turn behind main\'s place, the rest without a folder', () => {
  const electron = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'electron')
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name.endsWith('.ts')) files.push(p)
    }
  }
  walk(electron)
  // Each start (file × call) with why its folder is main's: a new one fails until it is listed here.
  const KNOWN: Record<string, string> = {
    'chat-server.ts .createChatModel(': '/api/chat: chatTurn asks config.chatPlace first; the model works in the folder main decided',
    'chat-server.ts recoverSessionModel(': 'the same turn, its lost agent session recovered: the same connection and request, after the place',
    'chat-server.ts createAgentConnection(': '/api/generate-title: a title model with no tools and no folder',
    'chat-server.ts runSecondOpinion(': '「もう一方の AI に聞く」: the factory runs it in a new empty temp folder (agents/registry.ts inEmptyFolder)',
    'features/chat/server-config.ts createAgentConnection(': 'the factory chatTurn calls (createConnection), after the place is decided',
    'features/chat/server-config.ts runWebReader(': '「Web で調べる」: a new empty temp folder (inEmptyFolder)',
    'features/chat/server-config.ts runSecondOpinion(': 'the same second opinion: a new empty temp folder',
    'features/chat/narrowed-turn.ts .createChatModel(': 'narrows the requests of a connection chatTurn made; starts nothing of its own',
    'features/chat-history/wire.ts writeAgentHandoff(': 'the hand-off memo writer: <userData>/handoff-worker, never a folder the page names',
    'main.ts browserOperatorOf(': '「ブラウザ操作」\'s operator: its own browser window, no company folder (a plan, a reading, a write task, the entrusted reminders\' look, which choice a table\'s words mean: a closed start without tools)',
  }
  // How many of each: another start of the same kind in the same file fails too. The registry's one-shot texts (commit
  // messages, voice, writing style, とまり's memo) reach `runOneShotText` through ports main.ts hands them, in a neutral
  // folder of the app's (agents/registry.ts): no call site here names a folder.
  const COUNT: Record<string, number> = { 'main.ts browserOperatorOf(': 5, 'features/chat/narrowed-turn.ts .createChatModel(': 3 }
  const START = /\b(createAgentConnection|runOneShotText|writeAgentHandoff|runWebReader|runSecondOpinion|browserOperatorOf|recoverSessionModel)\(|(\.createChatModel)\(/g
  const found: Record<string, number> = {}
  for (const file of files) {
    const rel = path.relative(electron, file).split(path.sep).join('/')
    if (rel.startsWith('agents/')) continue // the agents themselves: started only through these
    for (const m of fs.readFileSync(file, 'utf-8').matchAll(START)) {
      const key = `${rel} ${m[1] ?? m[2]}(`
      found[key] = (found[key] ?? 0) + 1
    }
  }
  const expected = Object.fromEntries(Object.keys(KNOWN).map(key => [key, COUNT[key] ?? 1]))
  assert.deepEqual(found, expected, 'a new agent start: decide its place through main (features/chat/place.ts) and list it here with why')
})
