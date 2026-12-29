// 「裏で働くAIのモデル」: the member's one choice, and the redo on the registry's fallback when this account cannot use
// it — once, never silently, never forever. No program is started here, so every PR runs it; the same through the agent
// registry and a fake CLI is tests/helper-model-spawn.test.ts (a Mac).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AGENTS, claudeCliModel, helperModelChoices, isClaudeHelperModel, normalizeClaudeHelperModel } from '../shared/agents/registry'
import { helperModelOf, operatorWithFallback, redoOnFallback, redoStepOnFallback } from '../electron/agents/helper-model'
import type { BrowserOperatorStepJob, BrowserOperatorStepResult } from '../electron/agents/claude-browser-operator'
import { browserOperatorOf } from '../electron/agents/registry'
import { WebReaderError } from '../electron/agents/web-reader'
import { createWebResearchBudget, createWebResearchTools } from '../electron/web-research/tools'

const claude = AGENTS['claude-code']
const SONNET = claudeCliModel('sonnet-5-6')
const OPUS = claudeCliModel(claude.fallbackModel)
const OPUS_56 = 'claude-opus-5-6[1m]'

/** An account that cannot use `refused`, as a throwing job and as an operator step; `asked` is what was tried. */
function account(refused: string[]) {
  const asked: string[] = []
  return {
    asked,
    job: async ({ model }: { model: string }) => {
      asked.push(model)
      if (refused.includes(model)) throw new WebReaderError('model-unavailable', 'reader model unavailable')
      return `answered by ${model}`
    },
    step: async ({ model }: BrowserOperatorStepJob): Promise<BrowserOperatorStepResult> => {
      asked.push(model)
      return refused.includes(model) ? { ok: false, code: 'model-unavailable' } : { ok: true, text: `answered by ${model}` }
    },
  }
}
const stepOn = (model: string) => ({ model }) as BrowserOperatorStepJob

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
  assert.equal(helperModelOf('claude-code', 'browserOperator', 'opus-5-6'), OPUS_56)
  assert.ok(claude.models.some(m => m.id === 'opus-5-6'), 'the chat\'s model menu')
  assert.equal(claude.defaultHelperModel, 'sonnet-5-6')
  assert.equal(OPUS, 'claude-opus-5-5[1m]')
  const cli = account([OPUS_56])
  assert.equal(await redoOnFallback({ model: OPUS_56 }, cli.job), `answered by ${OPUS}`)
  assert.deepEqual(cli.asked, [OPUS_56, OPUS])
})

test('refused on the fallback too: the job fails once, in words naming the setting — never again and again', async () => {
  const cli = account([SONNET, OPUS])
  const tools = createWebResearchTools({ budget: createWebResearchBudget(), conversationId: 'c1', run: () => redoOnFallback({ model: SONNET }, cli.job) as never, log: () => {} })
  assert.match(await tools.execute({ question: 'q' }), /裏で働くAIのモデル/)
  assert.deepEqual(cli.asked, [SONNET, OPUS])
  assert.deepEqual(await redoStepOnFallback(stepOn(SONNET), cli.step), { ok: false, code: 'model-unavailable' })
  assert.deepEqual(cli.asked.slice(2), [SONNET, OPUS])
})

test('a job already on the fallback, and any other failure, is not redone', async () => {
  const cli = account([OPUS])
  await assert.rejects(redoOnFallback({ model: OPUS }, cli.job), { code: 'model-unavailable' })
  assert.deepEqual(cli.asked, [OPUS])
  let runs = 0
  await assert.rejects(redoOnFallback({ model: SONNET }, async () => { runs++; throw new WebReaderError('timeout', 't') }), { code: 'timeout' })
  assert.equal(runs, 1)
})

test('a piece of browser work asks the refused model only once', async () => {
  const cli = account([SONNET])
  const session = operatorWithFallback({ step: cli.step, close: async () => {} })
  for (let i = 0; i < 2; i++) assert.equal((await session.step(stepOn(SONNET))).ok, true)
  assert.deepEqual(cli.asked, [SONNET, OPUS, OPUS])
})
