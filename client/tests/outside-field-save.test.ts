/**
 * ［<service>に保存］ on a record's field its connected service owns (design 「確かめて1回押す」 §0, owner 2026-12-23).
 *
 * Guards:
 * - the card offers a service-owned field: writable ones in place (also while empty), read-only ones with words only;
 *   a server's `outside` of another shape offers nothing;
 * - the save goes with the person's session to the plugin's update operation of that record, with the fixed note,
 *   never a record token; a bad id is refused before sending;
 * - what the field says is only what is known: saved only when the service took it; a refusal, a failure or a lost
 *   answer keeps the typed text and says ACB did not change; an approval request says neither changed yet;
 * - what the person typed is sent as the field's kind (numbers with full-width digits and commas, a choice only from
 *   its options, empty → cleared).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPluginOperationsApi, SAVED_ON_RECORD_NOTE } from '../electron/features/plugin-operations/ipc'
import { saveResultView } from '../shared/plugin-operations'
import { cardFields, outsideInputValue, outsideOf } from '../shared/record-views'
import type { TypeDefinition } from '../../shared/core/record-types'
import type { RecordSummary } from '../../shared/types/records'
import type { PluginOperationRecordView } from '../../shared/types/plugins'

const SESSION = 'better-auth.session_token=SECRET.sig'
const OUTSIDE = { pluginId: 'sales', service: 'つなぎ先', update: 'update_deal', fields: { amount: 'writable', next_step: 'writable', owner: 'read-only' }, links: [] }

test('the card offers the service-owned fields: writable ones in place, read-only ones by words', () => {
  const def = { fields: {
    amount: { label: '金額', kind: 'number' }, next_step: { label: '次のアクション', kind: 'text' }, owner: { label: '担当', kind: 'person' }, memo: { label: 'メモ', kind: 'text' },
  } } as unknown as TypeDefinition
  const r = { fields: { amount: 1200, owner: 'u-1', memo: 'ACB だけの' } } as unknown as RecordSummary
  const fields = cardFields(r, def, { 'u-1': '山田' }, outsideOf(OUTSIDE))
  assert.deepEqual(fields.map(f => [f.label, f.value, f.outside?.rule ?? null]), [
    ['金額', '1200', 'writable'], ['次のアクション', '', 'writable'], ['担当', '山田', 'read-only'], ['メモ', 'ACB だけの', null],
  ])
  // Without the server's `outside` (an older server), nothing is offered and an empty field is not listed.
  assert.deepEqual(cardFields(r, def, { 'u-1': '山田' }).map(f => f.outside ?? null), [null, null, null])
  for (const bad of [null, 'x', { ...OUTSIDE, service: 3 }, { ...OUTSIDE, links: 'x' }, { ...OUTSIDE, update: 5 }]) assert.equal(outsideOf(bad), undefined)
})

interface Seen { url: string; headers: Record<string, string>; body: string }
function server(answer: () => { status: number; body: unknown } | 'lost') {
  const seen: Seen[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string>, body: init.body as string })
    const a = answer()
    if (a === 'lost') throw new TypeError('fetch failed')
    return new Response(JSON.stringify(a.body), { status: a.status })
  }) as unknown as typeof globalThis.fetch
  return { seen, api: createPluginOperationsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => [SESSION], fetch, log: { warn: () => {} } }) }
}
const op = (state: PluginOperationRecordView['state']) => ({ id: 'op-1', state }) as unknown as PluginOperationRecordView

test('the save goes with the person\'s session to the record\'s update operation, with the fixed note', async () => {
  const { seen, api } = server(() => ({ status: 200, body: { success: true, data: { operation: op('applied') } } }))
  const r = await api.save('co', 'sales', 'deal-8f3a2c01', 'update_deal', 7, { amount: 1500 })
  assert.equal(r.success && r.outcome, 'written')
  assert.equal(seen[0].url, 'https://acb.example.jp/api/companies/co/plugins/sales/records/deal-8f3a2c01/operations/update_deal')
  assert.equal(seen[0].headers.Cookie, SESSION)
  assert.ok(!('Authorization' in seen[0].headers))
  assert.deepEqual(JSON.parse(seen[0].body), { expectedVersion: 7, fields: { amount: 1500 }, note: SAVED_ON_RECORD_NOTE })
  // Not an id or a field name the server could take as a path or a property: refused before sending.
  assert.equal((await api.save('co', 'sales', '../x', 'update_deal', 7, { amount: 1 })).success, false)
  assert.equal((await api.save('co', 'sales', 'deal-1', 'update_deal', 7, { 'a.b': 1 })).success, false)
  assert.equal((await api.save('co', 'sales', 'deal-1', 'update_deal', 7, {})).success, false)
  assert.equal(seen.length, 1)
})

test('only a write the service took is called saved; anything else keeps the text and says ACB did not change', async () => {
  const say = async (answer: () => { status: number; body: unknown } | 'lost') => saveResultView('つなぎ先', await server(answer).api.save('co', 'sales', 'deal-1', 'update_deal', 1, { amount: 1 }))
  assert.deepEqual(await say(() => ({ status: 200, body: { success: true, data: { operation: op('applied') } } })), { keep: false, tone: 'ok', message: 'つなぎ先に保存しました。' })
  const failed = await say(() => ({ status: 200, body: { success: true, data: { operation: op('failed') } } }))
  assert.deepEqual([failed.keep, failed.tone], [true, 'error'])
  assert.match(failed.message, /ACB も変えていません/)
  const unknown = await say(() => ({ status: 200, body: { success: true, data: { operation: op('sent-unknown') } } }))
  assert.deepEqual([unknown.keep, unknown.tone], [true, 'warn'])
  assert.doesNotMatch(unknown.message, /保存しました/)
  const lost = await say(() => 'lost')
  assert.equal(lost.keep, true)
  assert.doesNotMatch(lost.message, /保存しました/)
  const refused = await say(() => ({ status: 409, body: { success: false, code: 'VERSION_CONFLICT', error: 'ほかの人が先に変えました' } }))
  assert.deepEqual(refused, { keep: true, tone: 'error', message: 'ほかの人が先に変えました' })
  const asked = await say(() => ({ status: 202, body: { success: true, data: { outcome: 'approval-requested', approval: { state: 'pending' } } } }))
  assert.equal(asked.keep, false)
  assert.match(asked.message, /まだどちらも変えていません/)
})

test('what the person typed is sent as the field\'s kind', () => {
  assert.deepEqual(outsideInputValue({ kind: 'number' }, ' １２,０００ '), { ok: true, value: 12000 })
  assert.equal(outsideInputValue({ kind: 'number' }, '十万').ok, false)
  assert.deepEqual(outsideInputValue({ kind: 'text' }, ''), { ok: true, value: null })
  const choice = { kind: 'choice' as const, options: [{ value: 'a', label: 'A（高）' }] }
  assert.deepEqual(outsideInputValue(choice, 'a'), { ok: true, value: 'a' })
  assert.equal(outsideInputValue(choice, 'A（高）').ok, false)
  assert.equal(outsideInputValue({ kind: 'date' }, '2026/12/30').ok, false)
  assert.equal(outsideInputValue({ kind: 'other' }, 'x').ok, false)
})
