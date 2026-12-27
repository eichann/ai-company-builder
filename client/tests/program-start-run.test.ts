/**
 * A program that was found is really started: one that never ran is said as that, with what to do next, and why one
 * failed is told by how it ended. Runs on a Mac (client-tests.mjs): on Linux the start itself ends with 127 whatever the
 * program is, so these would pass or fail without the code they guard.
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createClaudeCode } from 'ai-sdk-provider-claude-code'
import { onInputRefused, startHostProcess } from '../electron/host-process'
import { runClaudeOneShot } from '../electron/claude-oneshot'
import { CodexRpc } from '../electron/agents/codex-rpc'
import { checkInstalledCodex } from '../electron/agents/codex-version'
import { runClaudeWebReader } from '../electron/agents/claude-web-reader'
import { runClaudeSecondOpinion } from '../electron/agents/claude-second-opinion'
import { resolveClaudeBrowserOperatorCli } from '../electron/agents/claude-browser-operator'
import { polishVoice, VOICE_MESSAGES } from '../electron/voice-polisher'
import { writeClaudeHandoff } from '../electron/handoff/claude'
import { withModelUnavailableWords } from '../electron/agents/model-unavailable'
import { spawnAgentProcess } from '../electron/agents/process'
import type { AgentConnection } from '../electron/agents/connection'
import { CODEX_NOT_STARTED_WORDS } from '../shared/agent'
import { CLAUDE_NOT_STARTED_WORDS } from '../shared/claude-sign-in'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const mac = { skip: process.platform === 'darwin' ? false : 'starts programs as on a Mac' }
let dir: string
/** npm's own shape on a computer whose `node` is gone: found, may be executed, and only starting it tells. */
let broken: string
const file = (name: string, text: string, mode = 0o755) => {
  const at = path.join(dir, name)
  fs.mkdirSync(path.dirname(at), { recursive: true })
  fs.writeFileSync(at, text, { mode })
  return at
}
before(() => {
  dir = makeTempDir('acb-program-start-')
  broken = file('broken/claude', '#!/usr/bin/env no-such-node\n')
  file('broken/codex', '#!/usr/bin/env no-such-node\n')
})
after(() => fs.rmSync(dir, { recursive: true, force: true }))
const signal = () => new AbortController().signal
const host = () => ({ getCli: () => broken, env: { PATH: '/usr/bin:/bin' } })

test('found and did not run: each use says so, never as an answer that failed', { ...mac, timeout: 60_000 }, async t => {
  const reader = { host: host(), signal: signal(), cwd: dir, timeoutMs: 20_000, model: 'm' }
  await t.test('the Web reader', () => assert.rejects(runClaudeWebReader({ ...reader, input: { question: 'q', depth: 'normal' } } as never), { code: 'unavailable' }))
  await t.test('the second opinion', () => assert.rejects(runClaudeSecondOpinion({ ...reader, material: {} } as never), { code: 'unavailable' }))
  await t.test('the voice input', () => assert.rejects(polishVoice(broken, dir, 'x', signal(), host().env), { message: VOICE_MESSAGES.spawnFailed }))
  await t.test('the hand-off memo', () => assert.rejects(
    writeClaudeHandoff({ cli: broken, cwd: dir, env: host().env, signal: signal(), save() {}, input: { messages: [] } }), { message: CLAUDE_NOT_STARTED_WORDS }))
  await t.test('Codex', () => {
    const rpc = new CodexRpc({ PATH: path.dirname(broken) })
    return new Promise<void>((resolve, reject) => {
      rpc.onFailure = error => { try { assert.equal(error.message, CODEX_NOT_STARTED_WORDS); resolve() } catch (e) { reject(e) } }
    })
  })
  await t.test('Codex, asked its version first', async () =>
    assert.deepEqual(await checkInstalledCodex({ PATH: `${path.dirname(broken)}:/usr/bin:/bin` }), { ok: false, message: CODEX_NOT_STARTED_WORDS }))
  await t.test('the consultation', async () => {
    const native = createClaudeCode()('haiku', { pathToClaudeCodeExecutable: broken, cwd: dir, env: host().env, spawnClaudeCodeProcess: spawnAgentProcess })
    const model = withModelUnavailableWords({ createChatModel: () => native } as unknown as AgentConnection).createChatModel({} as never)
    if (typeof model === 'string' || model.specificationVersion !== 'v3') throw new Error('model')
    const errors: string[] = []
    try {
      const { stream } = await model.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'x' }] }] })
      for await (const part of stream) if (part.type === 'error') errors.push((part.error as Error).message)
    } catch (error) { errors.push((error as Error).message) }
    assert.deepEqual(errors, [CLAUDE_NOT_STARTED_WORDS])
  })
  await t.test('the browser operator: installed in a way it cannot use, not "too old"', async () => {
    const cli = file('operator/claude', '#!/bin/sh\nexit 126\n')
    assert.deepEqual(await resolveClaudeBrowserOperatorCli(cli, '2.1.0', { PATH: '/usr/bin:/bin' }), { ok: false, code: 'cli-unusable' })
  })
})

// More than a pipe holds, to a program that closes its input first and ends a moment later: the failed write always comes first.
const MORE_THAN_A_PIPE = 'x'.repeat(2_000_000)
const refusesInput = (name: string, then: string) => file(name, `#!/bin/sh\nexec 0<&-\n/bin/sleep 0.4\n${then}\n`)

test('a write that fails before the program has ended decides nothing: its end does', { ...mac, timeout: 60_000 }, async t => {
  await t.test('(self-test) the write fails while the program is still there', async t => {
    const told = path.join(dir, 'told')
    const child = startHostProcess({ command: file('order/claude', `#!/bin/sh\nexec 0<&-\nuntil [ -e '${told}' ]; do sleep 0.1; done\nexit 127\n`), args: [], env: host().env })
    t.after(() => child.kill('SIGKILL'))
    child.stdin.on('error', () => fs.writeFileSync(told, ''))
    child.stdin.end(MORE_THAN_A_PIPE)
    assert.equal(await new Promise(resolve => child.on('exit', resolve)), 127)
  })
  const say = (cli: string) => runClaudeOneShot({ cli, cwd: dir, model: 'm', systemPrompt: 's', input: MORE_THAN_A_PIPE, signal: signal(), env: host().env, timeoutMs: 20_000, messages: VOICE_MESSAGES })
  const neverRuns = refusesInput('never/claude', 'exit 127')
  await t.test('one-shots: never ran, ended with an error, answered all the same', async () => {
    await assert.rejects(say(neverRuns), { message: VOICE_MESSAGES.spawnFailed })
    await assert.rejects(say(refusesInput('failed/claude', 'exit 1')), { message: VOICE_MESSAGES.exitFailed })
    assert.equal(await say(refusesInput('answered/claude', `echo '{"result":"はい"}'`)), 'はい')
  })
  await t.test('Codex', async () => {
    refusesInput('never/codex', 'exit 127')
    const rpc = new CodexRpc({ PATH: path.dirname(neverRuns) })
    const failure = new Promise<Error>(resolve => { rpc.onFailure = resolve })
    void rpc.request('x', { more: MORE_THAN_A_PIPE }).catch(() => {})
    assert.equal((await failure).message, CODEX_NOT_STARTED_WORDS)
  })
  const job = { host: { getCli: () => refusesInput('gone/claude', 'exit 1'), env: host().env }, signal: signal(), cwd: dir, timeoutMs: 20_000, model: 'm' }
  await t.test('the Web reader and the second opinion: it ran and failed, not "cannot be used"', async () => {
    await assert.rejects(runClaudeWebReader({ ...job, input: { question: MORE_THAN_A_PIPE, depth: 'normal' } } as never), { code: 'failed' })
    await assert.rejects(runClaudeSecondOpinion({ ...job, material: { more: MORE_THAN_A_PIPE } } as never), { code: 'failed' })
  })
})

test('a program that takes no more input and goes on is a failure after a short wait, told once', async () => {
  // Played: that the write does fail while the program is there is the self-test above.
  const start = () => Object.assign(new EventEmitter(), { stdin: new EventEmitter(), exitCode: null, signalCode: null }) as unknown as ChildProcess
  const [goesOn, ends] = [start(), start()]
  const told: string[] = []
  onInputRefused(goesOn, () => told.push('goes on'), 100)
  onInputRefused(ends, () => told.push('ended'), 100)
  for (const child of [goesOn, goesOn, ends]) child.stdin!.emit('error', new Error('EPIPE'))
  ends.emit('exit', 1)
  assert.deepEqual(told, [])
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.deepEqual(told, ['goes on'])
})
