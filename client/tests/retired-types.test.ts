/**
 * Retired types in the app (records.md "Retired types"): a type a migration retired is 「見るだけ」 like a
 * feature that is off, told by `GET /records/types` (`retiredTypes`; an older server sends none).
 *
 * Guards:
 * - a record's card of a retired type is 「見るだけ」 and says it was retired (`retired`); a feature that is off
 *   still says only `featureOff`; nothing retired → neither;
 * - the AI's record tools offer no action and no create of a retired type; the other types keep theirs.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordViewsApi } from '../electron/features/record-views/ipc'
import { createRecordsApi } from '../electron/records/api'
import { createRecordTools } from '../electron/records/tools'
import { recordToolProviders } from '../electron/records/tool-providers'
import { coreTypeDefinitions } from '../../shared/core/core-types'

test('a card of a retired type is 「見るだけ」 and says it was retired', async () => {
  const card = async (extra: Record<string, unknown>) => {
    const api = createRecordViewsApi({
      baseUrl: () => 'https://acb.test', cookies: () => ['session=abc'], log: { warn: () => {} },
      fetch: (async (url: string) => {
        const path = new URL(url).pathname
        if (path.endsWith('/records/item/decision-abc123')) {
          return new Response(JSON.stringify({ data: { record: { id: 'decision-abc123', type: 'decision', title: '窓口は3つ', summary: '', state: 'unconfirmed', version: 2, fields: {}, path: null }, links: [] } }), { status: 200 })
        }
        if (path.endsWith('/records/types')) return new Response(JSON.stringify({ data: { types: [], ...extra } }), { status: 200 })
        return new Response(JSON.stringify({ data: { entries: [], runs: [] } }), { status: 200 })
      }) as unknown as typeof fetch,
    })
    const r = await api.card('co1', 'decision-abc123')
    assert.ok(r.success)
    return { off: r.card.featureOff === true, retired: r.card.retired === true }
  }
  assert.deepEqual(await card({ retiredTypes: ['decision'] }), { off: true, retired: true })
  assert.deepEqual(await card({ retiredTypes: ['meeting'] }), { off: false, retired: false })
  assert.deepEqual(await card({ features: { decisions: false } }), { off: true, retired: false })
  assert.deepEqual(await card({}), { off: false, retired: false })
})

test('the AI is offered no action or create of a retired type', async () => {
  const types = coreTypeDefinitions()
  const toolsWith = async (retiredTypes: unknown) => {
    const fetch = (async (url: string) => {
      const json = (status: number, data: unknown) => new Response(JSON.stringify({ success: true, data }), { status })
      if (url.endsWith('/me/record-tokens')) return json(201, { token: 'acb_rec_co.' + 'a'.repeat(64), tokenId: 'tok-1', scope: 'act', expiresAt: 'x' })
      if (url.endsWith('/api/records-ai/types')) return json(200, { types: types.map(definition => ({ definition, source: 'core', versions: [1] })), ...(retiredTypes === undefined ? {} : { retiredTypes }) })
      return json(200, { ok: true })
    }) as unknown as typeof globalThis.fetch
    const api = createRecordsApi({ baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], fetch })
    const access = (await api.openTurn('co', { conversationId: 'c', agent: 'claude-code', scope: 'act' }))!
    const toolProviders = recordToolProviders({ privateFolders: { readable: () => [] } } as never, { companyId: 'co', companyRoot: null })
    const t = (await createRecordTools(access, undefined, { toolProviders, companyId: 'co', onAppCard: () => {} }))!
    const create = t.specs.find(s => s.name === 'records_create')!
    return { names: t.specs.map(s => s.name), creates: (type: string) => create.schema.safeParse({ type, title: 'x' }).success }
  }
  const before = await toolsWith(undefined)
  assert.ok(before.names.some(n => n.startsWith('project__')))
  assert.ok(before.creates('project'))
  const after = await toolsWith(['project'])
  assert.deepEqual(after.names.filter(n => n.startsWith('project__')), [])
  assert.equal(after.creates('project'), false)
  assert.ok(after.creates('task') && after.names.includes('task__complete') && after.names.includes('records_get'))
})
