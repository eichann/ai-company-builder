// Stays in client/tests/: it names model ids, which agent-registry.test.ts allows nowhere in src/.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_AI_EFFORT, DEFAULT_AI_MODEL, MODEL_EFFORT_OPTIONS, resolveSavedEffort, resolveSavedModel } from '../src/shared/lib/aiModels'

test('defaults: Sonnet 5.6 + medium for members who never chose; saved choices win', () => {
  assert.equal(DEFAULT_AI_MODEL, 'sonnet-5-6')
  assert.equal(DEFAULT_AI_EFFORT, 'medium')
  assert.ok(MODEL_EFFORT_OPTIONS[DEFAULT_AI_MODEL].includes(DEFAULT_AI_EFFORT))
  assert.equal(resolveSavedModel(null), 'sonnet-5-6')
  assert.equal(resolveSavedModel('opus'), 'sonnet-5-6')
  assert.equal(resolveSavedModel('toString'), 'sonnet-5-6')
  assert.equal(resolveSavedModel('opus-5-5'), 'opus-5-5')
  assert.equal(resolveSavedModel('sonnet-5-6'), 'sonnet-5-6')
  assert.equal(resolveSavedModel('sonnet'), 'sonnet')
  assert.equal(resolveSavedModel('fable-5'), 'fable-5')
  assert.equal(resolveSavedEffort(null), 'medium')
  assert.equal(resolveSavedEffort('bogus'), 'medium')
  assert.equal(resolveSavedEffort('max'), 'max')
  assert.equal(resolveSavedEffort('low'), 'low')
})
