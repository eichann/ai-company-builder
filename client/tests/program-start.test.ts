/**
 * The AI's own program on the member's computer: which file may be started (one rule for every use), and a program that
 * was found and did not run is said as that, with what to do next. Windows: host-process-windows.test.ts.
 */
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createClaudeCode } from 'ai-sdk-provider-claude-code'
import { isProgramFile, neverRan } from '../electron/host-process'
import { createClaudeCli } from '../electron/services/claude-cli'
import { CodexRpc, findCodex } from '../electron/agents/codex-rpc'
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

const posix = { skip: process.platform === 'win32' ? 'files a Mac would start' : false }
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

test('a program that may be started is a full path to a file that can be executed', posix, () => {
  const good = file('good', '#!/bin/sh\n')
  const link = path.join(dir, 'link')
  fs.symlinkSync(good, link)
  assert.deepEqual([good, link, file('plain', '#!/bin/sh\n', 0o644), dir, path.join(dir, 'missing'), path.relative(process.cwd(), good)].map(isProgramFile),
    [true, true, false, false, false, false])
})

test('Claude Code and Codex are looked for past what cannot be started', posix, t => {
  t.mock.method(os, 'homedir', () => dir)
  fs.mkdirSync(path.join(dir, '.nvm/versions/node/v24/bin/claude'), { recursive: true })
  file('.nvm/versions/node/v23/bin/claude', '#!/bin/sh\n', 0o644)
  const claude = file('.nvm/versions/node/v22/bin/claude', '#!/bin/sh\n')
  const found = createClaudeCli().status().cliPath
  // A machine with Claude Code in a common place finds that one first.
  assert.ok(found === claude || (found !== null && !found.startsWith(dir) && isProgramFile(found)), String(found))
  fs.mkdirSync(path.join(dir, 'folder/codex'), { recursive: true })
  file('off/codex', '#!/bin/sh\n', 0o644)
  const codex = file('on/codex', '#!/bin/sh\n')
  assert.equal(findCodex({ PATH: ['folder', 'off', 'on'].map(d => path.join(dir, d)).join(path.delimiter) }), codex)
})

test('an exit says "never ran" only as the shell says it, an error only when it is the start\'s', posix, () => {
  assert.deepEqual([126, 127, 0, 1, 130, null].map(neverRan), [true, true, false, false, false, false])
  const error = (syscall?: string) => Object.assign(new Error('x'), { code: 'ENOENT', syscall })
  assert.deepEqual([error('spawn /x'), error('open'), error()].map(neverRan), [true, false, false])
})

test('found and did not run: each use says so, never as an answer that failed', { ...posix, timeout: 60_000 }, async t => {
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
