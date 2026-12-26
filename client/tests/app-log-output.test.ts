// What the main process prints (#1278, the app's half): real failures are driven through the app's code with
// a session token, a prompt, a file's contents and a private folder's name planted in what failed, and the
// lines that reached stdout / stderr are checked to carry none of them (electron/app-log.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SimpleGit } from 'simple-git'
import { appLog, logError, logWarn, logId, logCode } from '../electron/app-log'
import { configureOrigin } from '../electron/sync/remote'
import { createClaudeSteer } from '../electron/agents/steering'
import { createPluginBridgeApi } from '../electron/features/plugins/bridge-ipc'
import { createCommitMessageGenerator } from '../electron/commit-message'

const TOKEN = 'better-auth.session_token=planted-session-token-7f3a'
const PROMPT = '来期の人員削減の対象者リストを作って'
const CONTENTS = '給与テーブル: 田中 1,200万円'
const PRIVATE_FOLDER = '人事_非公開_評価'
const COMMIT_MESSAGE = '人事評価の見直し案を追加'
const PLANTED = [TOKEN, 'planted-session-token', PROMPT, CONTENTS, PRIVATE_FOLDER, COMMIT_MESSAGE]

/** Every console method, captured (and kept off the test's own output) while `run` runs. */
async function printed(run: () => Promise<unknown> | unknown): Promise<string> {
  const lines: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
  const saved = methods.map(m => console[m])
  for (const m of methods) console[m] = (...args: unknown[]) => { lines.push(args.map(a => (typeof a === 'string' ? a : String(a))).join(' ')) }
  try { await run() } finally { methods.forEach((m, i) => { console[m] = saved[i] }) }
  return lines.join('\n')
}

function assertNothingPlanted(text: string) {
  for (const p of PLANTED) assert.ok(!text.includes(p), `the log carries planted text "${p}":\n${text}`)
}

/** An error whose message, code-like fields and stack carry everything planted (git's stderr, a provider's echo). */
function plantedError(): Error {
  const error = new Error(`fatal: could not lock '/Users/m/会社/${PRIVATE_FOLDER}/.git/config' (${TOKEN}) prompt: ${PROMPT} / ${CONTENTS}`)
  Object.assign(error, { code: 'ELOCKED', stderr: CONTENTS })
  return error
}

test('a sync failure (the promisor repair of origin) logs the error\'s kind, never its git text, path or token', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-app-log-'))
  try {
    fs.writeFileSync(path.join(dir, 'pack-1.promisor'), '')
    const url = 'https://acb.example/git/c1.git'
    // A partial clone that lost its promisor config, whose config cannot be written.
    const git = {
      raw: async (args: string[]) => {
        if (args[0] === 'rev-parse') return dir
        if (args.join(' ') === 'config --get remote.origin.url') return url
        if (args[0] === 'config' && args[1] === 'remote.origin.promisor') throw plantedError()
        throw new Error('not set')
      },
    } as unknown as SimpleGit
    const text = await printed(() => configureOrigin(git, url))
    assert.match(text, /Git setup: promisor config check failed error=Error,code=ELOCKED/)
    assertNothingPlanted(text)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('an agent failure (steering the running turn) logs the error\'s name, never the member\'s instruction', async () => {
  const text = await printed(async () => {
    const steer = createClaudeSteer({ streamInput: () => Promise.reject(plantedError()) })
    void steer.target.send(PROMPT, () => {})
    await new Promise(resolve => setImmediate(resolve))
  })
  assert.match(text, /\[steer\] streamInput failed error=Error/)
  assertNothingPlanted(text)
})

test('a plugin frame\'s failed call logs the status and code, never its op (any word of the screen\'s), its arguments, the server\'s words or the session', async () => {
  const base = { baseUrl: () => 'https://acb.example', cookies: () => [TOKEN], keeps: () => true, isMainWindow: () => true }
  const call = (fetch: typeof globalThis.fetch) => createPluginBridgeApi({ ...base, fetch })
    .call('c1', { id: 'cost-sheet', version: '1.0.0' }, 'records.act', { recordId: 'program_plan-abc123', action: 'choose', expectedVersion: 1, args: { note_text: `${PROMPT} ${CONTENTS}` } })
  const text = await printed(async () => {
    await call(async () => { throw plantedError() })
    await call(async () => new Response(JSON.stringify({ error: `${CONTENTS} in ${PRIVATE_FOLDER}`, code: 'NOT_ALLOWED' }), { status: 500 }))
  })
  assert.match(text, /\[plugins\] bridge: the server could not be reached/)
  assert.match(text, /\[plugins\] bridge: answered status=500 code=NOT_ALLOWED/)
  assert.doesNotMatch(text, /records\.act/)
  assertNothingPlanted(text)
})

test('a failed AI commit message logs the provider and the error\'s kind, never the answer, the changes or the key', async () => {
  const text = await printed(() => createCommitMessageGenerator({
    readStaged: async () => ({ nameStatus: `M\t${PRIVATE_FOLDER}/評価.md\n`, stat: ` ${PRIVATE_FOLDER}/評価.md | 2 +-\n` }),
    settings: () => ({ authMode: 'api-key', apiKey: TOKEN }), claudeInstalled: () => true,
    getCli: () => '', getEnv: () => ({}), getCwd: () => os.tmpdir(),
    // The provider's error quotes what it was given and what it answered.
    adapter: async (_agent, request) => { throw new Error(`bad answer "${COMMIT_MESSAGE}" for ${request.input} ${TOKEN}`) },
  })('/repo'))
  assert.match(text, /\[commit-message\] api-key failed: Error/)
  assertNothingPlanted(text)
})

test('the logger itself: an error prints as its kind and code locations; fields only as checked values', async () => {
  const text = await printed(() => {
    logError('quit', 'a quit hook failed', plantedError(), { company: logId('c1'), folder: logId(PRIVATE_FOLDER), state: logCode(PROMPT) })
    logWarn('fs', 'refused a write', { company: logId(`c1 ${TOKEN}`) })
    // A console-shaped `log` dep (the tagged loggers): an Error argument as its kind, an object as its numbers and code words.
    appLog.warn('Git sync: Could not write .git/info/exclude:', plantedError(), { ms: 12, path: `/${PRIVATE_FOLDER}/a.md`, outcome: 'exited', session: 'planted-session-token-7f3a' })
  })
  assert.match(text, /\[quit\] a quit hook failed: Error code=ELOCKED company=c1 folder=\(not-an-id\) state=\(not-a-code\)\n {4}at /)
  assert.match(text, /\[fs\] refused a write company=\(not-an-id\)/)
  assert.match(text, /Git sync: Could not write \.git\/info\/exclude: Error code=ELOCKED \{ ms=12 path=\(…\) outcome=\(…\) session=\(…\) \}/)
  assertNothingPlanted(text)
})
