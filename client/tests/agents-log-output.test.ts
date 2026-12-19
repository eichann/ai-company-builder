// What the agents' tagged loggers print (#1278, the app's half): a second opinion that fails and one that answers,
// and an AI process's environment, are driven with a prompt, a file's contents, a private folder's name and a token
// planted in what they handle; the lines that reached stdout / stderr carry none of them (electron/app-log.ts SafeLog).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSecondOpinionBudget, createSecondOpinionTools } from '../electron/agents/second-opinion'
import { agentEnv, configureAgentEnv, resetAgentEnvForTests } from '../electron/agents/agent-env'
import type { ConversationMessage } from '../shared/agents/second-opinion'

const TOKEN = 'planted-session-token-7f3a'
const PROMPT = '来期の人員削減の対象者リストを作って'
const CONTENTS = '給与テーブル: 田中 1,200万円'
const PRIVATE_FOLDER = '人事_非公開_評価'
const PLANTED = [TOKEN, PROMPT, CONTENTS, PRIVATE_FOLDER]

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

test('a second opinion that fails or answers logs counts and codes, never the question, the files or the answer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-agents-log-'))
  try {
    fs.mkdirSync(path.join(root, PRIVATE_FOLDER))
    fs.writeFileSync(path.join(root, PRIVATE_FOLDER, 'a.md'), CONTENTS)
    const messages: ConversationMessage[] = [{ role: 'user', parts: [{ type: 'text', text: `Codex はどう言ってる？ ${PROMPT}` }] }]
    const make = (run: () => Promise<{ answer: string }>) => createSecondOpinionTools({
      asker: 'claude-code', targets: ['codex'], conversationId: 'c1', messages, root, notDownloaded: () => [],
      budget: createSecondOpinionBudget(), signal: new AbortController().signal, run,
    })!
    const failed = Object.assign(new Error(`${PROMPT} ${CONTENTS} ${root}/${PRIVATE_FOLDER} ${TOKEN}`), { code: 'timeout' })
    const text = await printed(async () => {
      await make(() => Promise.reject(failed)).execute('ask_codex', { question: PROMPT, files: [`${PRIVATE_FOLDER}/a.md`] })
      await make(async () => ({ answer: `${CONTENTS} ${TOKEN}` })).execute('ask_codex', { question: PROMPT, files: [`${PRIVATE_FOLDER}/a.md`] })
    })
    assert.match(text, /\[second-opinion\] failed agent=codex ms=\d+ error=timeout/)
    assert.match(text, /\[second-opinion\] answered agent=codex ms=\d+ files=1 messages=1 chars=\d+/)
    assertNothingPlanted(text)
    assert.ok(!text.includes(root), text)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('an AI process\'s environment logs how many variables it dropped, never their names or values', async () => {
  resetAgentEnvForTests()
  try {
    const text = await printed(() => {
      configureAgentEnv({ passthroughNames: () => [] })
      agentEnv({ PATH: '/bin', GITHUB_TOKEN: TOKEN, [`X ${PRIVATE_FOLDER}`]: CONTENTS })
    })
    assert.match(text, /\[agent-env\] variables not passed to AI processes variables=2/)
    assert.ok(!text.includes('GITHUB_TOKEN'), text)
    assertNothingPlanted(text)
  } finally {
    resetAgentEnvForTests()
  }
})
