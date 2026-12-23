// A screen's `documents.make`: main asks the server for the page filled from the record (`compute.document`, never a
// screen's to ask) as the frame's plugin, and keeps exactly that page through the app's page saver (reply-pages/ipc.ts,
// ipc-reply-pages.test.ts: only the member's own 今日のフォルダ, nothing replaced). A refusal keeps nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPluginBridgeApi } from '../electron/features/plugins/bridge-ipc'

const PLUGIN = { id: 'planning', version: '0.1.0' }
const ARGS = { recordId: 'deal-abc123', document: 'quote' }
const PLACE = ['/会社', '営業部/.personal/inbox/日付別/2026/20261224'] as const
const PAGE = { html: '<html><head></head><body><b>12,000</b></body></html>', name: '見積書_見本の案件', from: { recordId: 'deal-abc123', version: 1, pluginVersion: '0.1.0', compute: 'quote_total' } }

function main(status: number, body: unknown, saved: { success: true; path: string; name: string } | { success: false; error: string } = { success: true, path: '/会社/x.html', name: 'x.html' }) {
  const sent: unknown[] = []
  const kept: unknown[] = []
  const api = createPluginBridgeApi({
    baseUrl: () => 'https://acb.example', cookies: () => ['session=s1'], isMainWindow: () => true,
    keeps: (id, version, companyId) => id === 'planning' && version === '0.1.0' && companyId === 'c1',
    log: { warn: () => {} },
    fetch: (async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response(JSON.stringify(body), { status }) }) as unknown as typeof fetch,
    savePage: async (...args) => { kept.push(args); return saved },
  })
  return { api, sent, kept }
}

test('the page the server filled is kept as it came, under its name, and the app is told where', async () => {
  const m = main(200, { success: true, data: PAGE })
  assert.deepEqual(await m.api.makeDocument('c1', PLUGIN, ARGS, ...PLACE), { ok: true, data: { path: '/会社/x.html', name: 'x.html' } })
  assert.deepEqual(m.sent, [{ pluginId: 'planning', version: '0.1.0', op: 'compute.document', args: ARGS }])
  assert.deepEqual(m.kept, [[...PLACE, PAGE.name, PAGE.html]])
})

test('a refusal, an answer that is no page, or a file not kept: said as it is, and nothing is told as made', async () => {
  const empty = main(409, { error: '「席数」が空なので、見積書を作れません。', code: 'DOCUMENT_EMPTY' })
  assert.deepEqual(await empty.api.makeDocument('c1', PLUGIN, ARGS, ...PLACE), { ok: false, error: { code: 'DOCUMENT_EMPTY', message: '「席数」が空なので、見積書を作れません。' } })
  const noPage = main(200, { success: true, data: { html: 1 } })
  assert.equal((await noPage.api.makeDocument('c1', PLUGIN, ARGS, ...PLACE)).ok, false)
  assert.deepEqual([empty.kept, noPage.kept], [[], []])
  const notKept = main(200, { success: true, data: PAGE }, { success: false, error: 'ページを保存できませんでした。' })
  assert.deepEqual(await notKept.api.makeDocument('c1', PLUGIN, ARGS, ...PLACE), { ok: false, error: { code: 'FAILED', message: 'ページを保存できませんでした。' } })
})

test('a value handed along, or a package the app does not keep, is refused before the server is asked', async () => {
  const m = main(200, { success: true, data: PAGE })
  assert.equal((await m.api.makeDocument('c1', PLUGIN, { ...ARGS, total: 1 }, ...PLACE)).ok, false)
  assert.equal((await m.api.makeDocument('c2', PLUGIN, ARGS, ...PLACE)).ok, false)
  assert.equal((await m.api.call('c1', PLUGIN, 'compute.document', ARGS)).ok, false)
  assert.deepEqual([m.sent, m.kept], [[], []])
})
