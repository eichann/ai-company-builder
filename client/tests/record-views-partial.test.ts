// 「続きあり」 from the server's scan budget (records.md "No leaks"): a query or 探す answered `more: true` reached
// only part of what may match, and the app must not present it as everything (a "not found" that is not). Guards:
// main carries `more` through `recordViews:find` and the list reads (`forFile`, `search`), absent when the server
// did not say it; 探す's runner keeps it for the panel's note (PARTIAL_RESULTS_NOTE).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordViewsApi } from '../electron/features/record-views/ipc'
import { createFindRunner, type FindState } from '../src/features/search/findRunner'

function api(more: boolean) {
  return createRecordViewsApi({
    baseUrl: () => 'https://acb.test',
    cookies: () => ['session=abc'],
    log: { warn: () => {} },
    fetch: (async (url: string) => {
      const path = new URL(url).pathname
      const tail = more ? { more: true } : {}
      if (path.endsWith('/records/find')) return new Response(JSON.stringify({ success: true, data: { total: 0, hits: [], hubs: [], ...tail } }), { status: 200 })
      if (path.endsWith('/records/query')) return new Response(JSON.stringify({ success: true, data: { total: 0, records: [], ...tail } }), { status: 200 })
      if (path.endsWith('/records/types')) return new Response(JSON.stringify({ data: { types: [] } }), { status: 200 })
      return new Response(JSON.stringify({ data: [] }), { status: 200 })
    }) as unknown as typeof fetch,
  })
}

test('main carries 「続きあり」 to the screen, and only when the server said it', async () => {
  for (const more of [true, false]) {
    const a = api(more)
    const found = await a.find('co1', '見積', '2026-12-13')
    assert.equal(found.success && found.more, more ? true : undefined)
    const linked = await a.forFile('co1', '営業/見積.md')
    assert.equal(linked.success && linked.more, more ? true : undefined)
    const searched = await a.search('co1', '見積')
    assert.equal(searched.success && searched.more, more ? true : undefined)
  }
})

test('探す keeps it for the panel', async () => {
  const states: Array<FindState | null> = []
  const runner = createFindRunner({
    findRecords: async () => ({ success: true, available: true, total: 0, hits: [], hubs: [], more: true }),
    grep: async () => ({ success: true, results: [] }),
    listFiles: async () => ({ success: true, files: [] }),
    fileTimes: async () => ({}),
  }, s => states.push(s))
  await runner.run('見積', '', '2026-12-13')
  assert.equal(states.at(-1)?.recordsMore, true)
})
