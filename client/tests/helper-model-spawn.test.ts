// 「裏で働くAIのモデル」 through the agent registry to a fake CLI: each helper job really is redone on the fallback.
// Starts programs through host-process.ts, so it runs on a Mac only (.github/scripts/client-tests.mjs).
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { AGENTS, claudeCliModel } from '../shared/agents/registry'
import { browserOperatorOf, runSecondOpinion, runWebReader } from '../electron/agents/registry'

const claude = AGENTS['claude-code']
const SONNET = claudeCliModel('sonnet-5-6')
const OPUS = claudeCliModel(claude.fallbackModel)
const root = mkdtempSync(join(tmpdir(), 'acb-helper-model-'))
after(() => rmSync(root, { recursive: true, force: true }))

/** A CLI whose account cannot use `refused`: the measured 404 line for those, an answer otherwise. */
function account(name: string, refused: string[]) {
  const asked = join(root, `${name}.log`)
  const path = join(root, `${name}.js`)
  writeFileSync(asked, '')
  writeFileSync(path, `#!${process.execPath}
const fs = require('node:fs')
const model = process.argv[process.argv.indexOf('--model') + 1]
fs.appendFileSync(${JSON.stringify(asked)}, model + '\\n')
const refused = ${JSON.stringify(refused)}.includes(model)
const answer = () => {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], cwd: process.cwd(), permissionMode: 'dontAsk', model }))
  console.log(JSON.stringify(refused
    ? { type: 'result', subtype: 'success', is_error: true, result: "There's an issue with the selected model (" + model + "). It may not exist." }
    : { type: 'result', subtype: 'success', is_error: false, result: 'answered by ' + model }))
}
require('node:readline').createInterface({ input: process.stdin }).once('line', answer).on('close', () => {})
`, { mode: 0o755 })
  return { path, asked: () => readFileSync(asked, 'utf-8').split('\n').filter(Boolean) }
}

const signal = () => new AbortController().signal
const read = (cli: string, choice?: string) => runWebReader('claude-code', { input: { question: 'q', urls: [] }, signal: signal(), host: { getCli: () => cli, env: {} } }, choice)
const opinion = (cli: string, choice?: string) => runSecondOpinion('claude-code', { material: {}, signal: signal(), host: { getCli: () => cli, env: {} } }, choice)
const step = (cli: string, model: string, prompt?: 'work') => ({
  cli: { path: cli, pathDirs: [dirname(process.execPath)] }, model, material: {}, signal: signal(), timeoutMs: 20_000, parentEnv: {}, ...(prompt ? { prompt } : {}),
})

test('an account that cannot use the model has the reading and the second opinion redone on the fallback', async () => {
  const cli = account('redo', [SONNET])
  assert.equal((await read(cli.path)).answer, `answered by ${OPUS}`)
  assert.equal((await opinion(cli.path)).answer, `answered by ${OPUS}`)
  assert.deepEqual(cli.asked(), [SONNET, OPUS, SONNET, OPUS])
})

test('refused on both models, the second opinion and the reading fail after two starts each', async () => {
  const cli = account('both', [SONNET, OPUS])
  await assert.rejects(opinion(cli.path), { code: 'model-unavailable' })
  await assert.rejects(read(cli.path), { code: 'model-unavailable' })
  assert.deepEqual(cli.asked(), [SONNET, OPUS, SONNET, OPUS])
})

test('a member who chose the fallback itself is not redone on the same model', async () => {
  const cli = account('same', [OPUS])
  await assert.rejects(read(cli.path, claude.fallbackModel), { code: 'model-unavailable' })
  assert.deepEqual(cli.asked(), [OPUS])
})

test('the browser operator redoes a refused step, and a piece of work asks the refused model only once', async () => {
  const cli = account('operator', [SONNET])
  const operator = browserOperatorOf('claude-code', undefined)!
  assert.deepEqual(await operator.step(step(cli.path, operator.model)), { ok: true, text: `answered by ${OPUS}` })
  assert.deepEqual(cli.asked(), [SONNET, OPUS])
  const session = operator.open!()
  try {
    // A fresh start per step ('point'-like prompts) is what would ask the refused model again and again.
    for (let i = 0; i < 2; i++) assert.equal((await session.step(step(cli.path, operator.model))).ok, true)
  } finally { await session.close() }
  assert.deepEqual(cli.asked().slice(2), [SONNET, OPUS, OPUS])
})

test('the browser operator refused on both models answers the failure, after two starts', async () => {
  const cli = account('operator-both', [SONNET, OPUS])
  const operator = browserOperatorOf('claude-code', undefined)!
  assert.deepEqual(await operator.step(step(cli.path, operator.model)), { ok: false, code: 'model-unavailable' })
  assert.deepEqual(cli.asked(), [SONNET, OPUS])
})
