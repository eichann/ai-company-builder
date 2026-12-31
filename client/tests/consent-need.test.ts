/**
 * The chat's consent card, from the server's refusal to the press. Guards: a refused draft's answer says which consent it
 * needs; only the app's record tools are believed; main starts a consent only for a service and a permission on its list.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { consentProvider, registerConsentIpc } from '../electron/features/consent/ipc'
import { consentNeedsOf } from '../shared/consent-need'
import type { TypeDefinition } from '../../shared/core/record-types'

const REASON = '返事を送る許可が要ります。何も送っていません。'

/** The AI's answer to a draft the server refused with these fields. */
async function refusedDraft(fields: Record<string, unknown>): Promise<string> {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  const fetch = (async (url: string) => {
    if (url.endsWith('/me/record-tokens')) return json(201, { success: true, data: { token: 'acb_rec_co.' + 'a'.repeat(64), tokenId: 't', scope: 'act', expiresAt: 'x' } })
    if (url.endsWith('/records-ai/types')) return json(200, { success: true, data: { types: [{ definition: { name: 'outbound_message', storage: 'server', actions: {}, fields: {} } as unknown as TypeDefinition }] } })
    if (url.endsWith('/records-ai/plugins')) return json(200, { success: true, data: { plugins: [] } })
    return json(409, { error: REASON, code: 'CONSENT_NEEDED', ...fields })
  }) as unknown as typeof globalThis.fetch
  const access = await createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch }).openTurn('co', { conversationId: 'c', agent: 'claude-code', scope: 'act' })
  const tools = await createRecordTools(access!, undefined, { companyId: 'co', conversationId: 'c' })
  return tools!.execute('colleague_message_draft', { toMember: 'm-tanaka', taskId: 'task-0123456789abcdef', body: '確認をお願いします。' })
}

const part = (output: unknown, toolName = 'mcp__acb_records__colleague_message_draft') => ({ type: 'dynamic-tool', toolName, output })

test('a refused draft names the consent it needs, and the chat reads it once from any shape of the answer', async () => {
  const answer = await refusedDraft({ needsSlackConsent: 'reply' })
  const need = { provider: 'slack', feature: 'reply', reason: REASON }
  for (const output of [answer, JSON.parse(answer), { content: [{ type: 'text', text: answer }] }]) {
    assert.deepEqual(consentNeedsOf([part(output), part(output)]), [need])
  }
  assert.deepEqual(consentNeedsOf([part(await refusedDraft({ needsGoogleConsent: 'inbox' }))]), [{ provider: 'google', feature: 'inbox', reason: REASON }])
  assert.deepEqual(consentNeedsOf([part(await refusedDraft({ feature: 'reply' }))]), [], 'turned off by the company: nothing to allow')
  // Another tool's answer, or words in the reply, offer nothing.
  assert.deepEqual(consentNeedsOf([part(answer, 'mcp__my_crm__find_customer'), part(answer, 'Bash'), { type: 'text' }]), [])
})

test('main starts a consent only for a service and a permission on its list', async () => {
  const started: unknown[] = []
  let handler: ((event: unknown, ...args: unknown[]) => Promise<{ success: boolean }>) | undefined
  registerConsentIpc({ handle: (_: string, h: never) => { handler = h } } as never, {
    chat: consentProvider(['reply'], async (companyId, features) => { started.push([companyId, features]); return { success: true } }),
  })
  for (const args of [['co', 'chat', 'read'], ['co', 'mail', 'reply'], ['co', 'constructor', 'reply'], ['co', 'toString', 'reply'], ['', 'chat', 'reply']]) {
    assert.equal((await handler!({}, ...args)).success, false, args.join())
  }
  assert.deepEqual(started, [])
  assert.equal((await handler!({}, 'co', 'chat', 'reply')).success, true)
  assert.deepEqual(started, [['co', ['reply']]])
})
