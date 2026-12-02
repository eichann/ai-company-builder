import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brokerNoKeyMessage } from '../../../../shared/core/key-broker'
import { brokerKeyNeedsOf, googleGrantNeedsOf } from './relayNeeds'
import { googleGrantMessage } from '../../../../shared/core/google-relay'

test('a "no key" answer in a tool\'s output or the AI\'s text offers 「自分の鍵」 for that service, and only the service name is taken', () => {
  const relay = JSON.stringify({ type: 'error', error: { code: 'ACB_NO_KEY', message: brokerNoKeyMessage('Google Gemini', 'gemini') } })
  const parts = [
    { type: 'dynamic-tool', output: `Traceback …\ngoogle.genai.errors.ClientError: 403 ${relay}` },
    { type: 'tool-Bash', errorText: `Error code: 403 - {'error': {'message': '${brokerNoKeyMessage('OpenAI', 'openai')}'}}` },
    { type: 'text', text: `鍵がないようです。${brokerNoKeyMessage('Google Gemini', 'gemini')}` },
    // The member's own words and reasoning are not where the relay's answer arrives.
    { type: 'reasoning', text: brokerNoKeyMessage('Anthropic', 'anthropic') },
  ]
  assert.deepEqual(brokerKeyNeedsOf(parts), ['gemini', 'openai'])
  // Look-alikes that are not the marker (a key, a token, a bad name) give nothing.
  assert.deepEqual(brokerKeyNeedsOf([{ type: 'text', text: 'ACB_NO_KEY gemini [ACB_NO_KEY:GEMINI] [ACB_NO_KEY:acb_tok_x y]' }]), [])
})

test('a missing Google permission offers Settings → Google for that service; the code alone or a look-alike gives nothing', () => {
  const relay = JSON.stringify({ error: { code: 'ACB_GOOGLE_NOT_ALLOWED', message: googleGrantMessage('この作業には、あなたの Google の許可が必要です。', 'sheets') } })
  assert.deepEqual(googleGrantNeedsOf([
    { type: 'tool-Bash', output: `RuntimeError: 中継が断りました 403 ${relay}` },
    { type: 'reasoning', text: '[ACB_GOOGLE_GRANT:docs]' },
  ]), ['sheets'])
  // A Skill's notes naming the code, another service, another case: none.
  assert.deepEqual(googleGrantNeedsOf([{ type: 'tool-Read', output: '| ACB_GOOGLE_NOT_ALLOWED | 本人が許可していない | [ACB_GOOGLE_GRANT:drive] [acb_google_grant:sheets]' }]), [])
})
