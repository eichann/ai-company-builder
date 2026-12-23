// Owner request 2026-12-23: Opus 5.6 is the default, but an organisation that keeps no data gets a 400 for it, and a new
// model may not have reached an account. The member reads which model to choose, never the provider's English.
// The error texts are what CLI 2.1.347 / 2.1.357 handed on (a local fake API answering 400 and 404).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { modelUnavailableWords, withModelUnavailableWords } from '../electron/agents/claude-model-unavailable'
import { AGENTS } from '../shared/agents/registry'
import type { AgentConnection } from '../electron/agents/connection'

const RETENTION = 'API Error: 400 In order to access this model, your organization or workspace must have data retention enabled.'
const NO_MODEL = "There's an issue with the selected model (claude-opus-5-6[1m]). It may not exist or you may not have access to it. Run --model to pick a different model."

async function run(chunks: unknown[], modelId?: string) {
  const inner = { createChatModel: () => new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: chunks as never }) }) }) }
  const model = withModelUnavailableWords(inner as unknown as AgentConnection).createChatModel({ modelId } as never)
  if (typeof model === 'string' || model.specificationVersion !== 'v3') throw new Error('model')
  const { stream } = await model.doStream({ prompt: [] })
  const out = { text: '', error: undefined as string | undefined, types: [] as string[] }
  const reader = stream.getReader()
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    out.types.push(next.value.type)
    if (next.value.type === 'text-delta') out.text += next.value.delta
    if (next.value.type === 'error') out.error = (next.value.error as Error).message
  }
  return out
}
const text = (...deltas: string[]) => [{ type: 'text-start', id: 't' }, ...deltas.map(delta => ({ type: 'text-delta', id: 't', delta })), { type: 'text-end', id: 't' }]

test('an account that cannot use the default model is told to choose the one every account has', async () => {
  for (const chunks of [[{ type: 'error', error: new Error(RETENTION) }], [...text(NO_MODEL), { type: 'error', error: new Error(`${NO_MODEL}. The requested model was not found.`) }]]) {
    const out = await run(chunks)
    assert.equal(out.error, modelUnavailableWords(undefined))
    assert.equal(out.text, '', 'the CLI\'s English is not the reply')
    assert.match(out.error!, /「Opus 5\.6」を使えません.*「Opus 5\.5」を選んで/)
  }
})

test('the model told to choose is a listed one, and never the one that just failed', () => {
  const { models, fallbackModel, defaultModel } = AGENTS['claude-code']
  assert.ok(models.some(m => m.id === fallbackModel))
  assert.notEqual(fallbackModel, defaultModel)
  assert.match(modelUnavailableWords(fallbackModel), /「Opus 5\.5」を使えません.*ほかのモデルを選んで/)
})

test('another failure and an ordinary reply pass as they were', async () => {
  const overloaded = 'API Error: 529 Overloaded'
  assert.equal((await run([{ type: 'error', error: new Error(overloaded) }])).error, overloaded)
  assert.equal((await run([{ type: 'error', error: new Error('API Error: 400 prompt is too long') }])).error, 'API Error: 400 prompt is too long')
  assert.equal((await run(text('There', "'s an apple.", ' Red.'))).text, "There's an apple. Red.")
  assert.deepEqual((await run(text('There'))).types, ['text-start', 'text-delta', 'text-end'])
  // Cut off before its block ended (a stop): nothing said is lost.
  assert.equal((await run([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'There' }])).text, 'There')
})
