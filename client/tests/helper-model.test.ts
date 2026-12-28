// 「裏で働くAIのモデル」: the member's one choice reaches every Claude helper job, and an account that cannot use it is
// moved to the registry's fallback once — never silently, never forever. A fake CLI plays the account.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { AGENTS, claudeCliModel, helperModelChoices, isClaudeHelperModel, normalizeClaudeHelperModel } from '../shared/agents/registry'
import { helperModelOf } from '../electron/agents/helper-model'
import { browserOperatorOf, runSecondOpinion, runWebReader } from '../electron/agents/registry'
import { createWebResearchBudget, createWebResearchTools } from '../electron/web-research/tools'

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

test('every helper job starts on Sonnet 5.6, takes the member\'s choice, and an agent with no choice keeps its own', () => {
  for (const job of ['webReader', 'secondOpinion', 'browserOperator'] as const) {
    assert.equal(helperModelOf('claude-code', job, undefined), SONNET)
    assert.equal(claude.tasks[job], claudeCliModel(claude.defaultHelperModel), 'the default is written once')
    assert.equal(helperModelOf('claude-code', job, 'fable-5'), claudeCliModel('fable-5'))
    assert.equal(helperModelOf('claude-code', job, 'retired-model'), SONNET)
    // A bare alias would be refused by the browser operator's start check, so it is not a choice.
    assert.equal(helperModelOf('claude-code', job, 'haiku'), SONNET)
    assert.equal(helperModelOf('codex', job, 'fable-5'), '')
  }
  assert.equal(browserOperatorOf('claude-code', 'opus-5-6')!.model, claudeCliModel('opus-5-6'))
})

test('the choices are Claude Code\'s exact models, and no other agent offers one', () => {
  assert.deepEqual(helperModelChoices(claude).map(m => m.id), claude.models.filter(m => m.id !== 'sonnet' && m.id !== 'haiku').map(m => m.id))
  assert.equal(isClaudeHelperModel('sonnet'), false)
  // A saved model this version no longer offers reads as the default.
  assert.equal(normalizeClaudeHelperModel('retired-model'), claude.defaultHelperModel)
  assert.equal(normalizeClaudeHelperModel('opus-5-5'), 'opus-5-5')
  assert.deepEqual([...helperModelChoices(AGENTS.codex), ...helperModelChoices(AGENTS['api-key'])], [])
})

test('Opus 5.6 can be chosen by its exact id, stays in the chat\'s menu, and is redone on Opus 5.5 when unusable', async () => {
  // The id the CLI reports back in `init` (checked headless 2026-12-28: `claude-opus-5-6`), which the operator compares.
  assert.equal(helperModelOf('claude-code', 'browserOperator', 'opus-5-6'), 'claude-opus-5-6[1m]')
  assert.ok(claude.models.some(m => m.id === 'opus-5-6'), 'the chat\'s model menu')
  assert.equal(claude.defaultHelperModel, 'sonnet-5-6')
  const cli = account('opus', ['claude-opus-5-6[1m]'])
  assert.equal((await read(cli.path, 'opus-5-6')).answer, `answered by ${OPUS}`)
  assert.equal(OPUS, 'claude-opus-5-5[1m]')
  assert.deepEqual(cli.asked(), ['claude-opus-5-6[1m]', OPUS])
})

test('an account that cannot use the model has the reading and the second opinion redone on the fallback', async () => {
  const cli = account('redo', [SONNET])
  assert.equal((await read(cli.path)).answer, `answered by ${OPUS}`)
  assert.equal((await opinion(cli.path)).answer, `answered by ${OPUS}`)
  assert.deepEqual(cli.asked(), [SONNET, OPUS, SONNET, OPUS])
})

test('refused on the fallback too: the job fails once, in words naming the setting — never again and again', async () => {
  const cli = account('both', [SONNET, OPUS])
  await assert.rejects(opinion(cli.path), { code: 'model-unavailable' })
  const tools = createWebResearchTools({ budget: createWebResearchBudget(), conversationId: 'c1', run: () => read(cli.path), log: () => {} })
  assert.match(await tools.execute({ question: 'q' }), /裏で働くAIのモデル/)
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
