/**
 * 気づき's tuning on this PC (owner decision 2026-12-15; notifications.md "気づき in the app" "The member's tuning"):
 * `electron/features/insights/tuning.ts` and the watch sending it.
 *
 * Guards (each mutation-checked):
 * - kept per account and company: another member or another company on this PC reads the defaults, never this one's;
 * - only what the one rule takes is kept (out of bounds → nothing kept, the last stays); nobody signed in → nothing
 *   read or written; a kept value broken by hand reads as the defaults;
 * - only what differs from the defaults is kept and sent; the defaults send nothing (today's requests unchanged);
 * - the watch sends it with the read (`?tuning=`) and the review (`{ tuning }`), read again at each request.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInsightTuning } from '../electron/features/insights/tuning'
import { createInsightsWatch } from '../electron/features/insights/watch'
import type { AppConfig, ConfigStore } from '../electron/services/config-store'
import { defaultInsightTuning, type InsightTuning, type InsightTuningInput } from '../../shared/core/insights'
import { companyNow, DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'

function memoryConfig(initial: AppConfig = {}): ConfigStore & { raw: () => AppConfig } {
  let config: AppConfig = JSON.parse(JSON.stringify(initial))
  return {
    load: () => config,
    save: (c: AppConfig) => { config = JSON.parse(JSON.stringify(c)) },
    authMode: () => 'claude-code',
    serverUrl: () => '',
    raw: () => config,
  } as unknown as ConfigStore & { raw: () => AppConfig }
}
const tuned = (change: (t: InsightTuning) => void): InsightTuning => { const t = defaultInsightTuning(); change(t); return t }

test('kept per account and company: another member or company on this PC reads the defaults', () => {
  const config = memoryConfig()
  let user: string | null = 'u-alice'
  const store = createInsightTuning({ config, userId: () => user })
  const mine = tuned(t => { t.kinds.reply_overdue.threshold = 3; t.desktopPerDay = 0 })
  assert.deepEqual(store.set('co-a', mine), mine)
  assert.deepEqual(store.get('co-a'), mine)
  assert.deepEqual(store.get('co-b'), defaultInsightTuning())
  user = 'u-bob'
  assert.deepEqual(store.get('co-a'), defaultInsightTuning())
  assert.equal(store.input('co-a'), null)
  user = null
  assert.equal(store.get('co-a'), null)
  assert.equal(store.set('co-a', mine), null)
  assert.equal(store.input('co-a'), null)
})

test('only what the one rule takes is kept; only what differs from the defaults; the defaults send nothing', () => {
  const config = memoryConfig()
  const store = createInsightTuning({ config, userId: () => 'u-alice' })
  assert.equal(store.input('co-a'), null)
  store.set('co-a', tuned(t => { t.kinds.asked_overdue.on = false }))
  assert.deepEqual(config.raw().insightTuning, { 'u-alice': { 'co-a': { kinds: { asked_overdue: { on: false } } } } })
  assert.deepEqual(store.input('co-a'), { kinds: { asked_overdue: { on: false } } })
  // Out of bounds, another key, not a tuning: refused, the last kept stays.
  assert.equal(store.set('co-a', tuned(t => { t.kinds.reply_overdue.threshold = 11 })), null)
  assert.equal(store.set('co-a', { ...defaultInsightTuning(), note: 'x' }), null)
  assert.equal(store.set('co-a', 'all'), null)
  assert.equal(store.set('../co', defaultInsightTuning()), null)
  assert.deepEqual(store.input('co-a'), { kinds: { asked_overdue: { on: false } } })
  // Back to the defaults: nothing is kept for the company.
  store.set('co-a', defaultInsightTuning())
  assert.deepEqual(config.raw().insightTuning, { 'u-alice': {} })
})

test('a kept value broken by hand reads as the defaults (and sends nothing)', () => {
  const config = memoryConfig({ insightTuning: { 'u-alice': { 'co-a': { freshPerDay: 999 } } } })
  const store = createInsightTuning({ config, userId: () => 'u-alice' })
  assert.deepEqual(store.get('co-a'), defaultInsightTuning())
  assert.equal(store.input('co-a'), null)
})

test('the watch sends the tuning with the read and the review, read again at each request', async () => {
  const calls: Array<{ method: string; path: string; body: unknown }> = []
  const checkedAt = companyNow(Date.parse('2026-11-30T01:00:00Z'), DEFAULT_COMPANY_TIME_ZONE)
  const data = { available: true, checkedAt, coverage: [], items: [], pending: 1, review: { due: true, fresh: [], desktop: false }, mutedKinds: [] }
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', path: url.replace(/^https:\/\/acb\.example\.jp\/api\/companies\/co/, ''), body: init.body ? JSON.parse(String(init.body)) : undefined })
    return Response.json({ success: true, data: init.method === 'POST' ? { ...data, pending: 0, review: { due: false, fresh: [], desktop: false } } : data })
  }) as unknown as typeof fetch
  let sent: InsightTuningInput | null = null
  const watch = createInsightsWatch({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {}, fetch: fetchImpl,
    log: { warn: () => {} }, now: () => Date.parse('2026-11-30T01:00:00Z'), random: () => 0,
    setTimeout: () => ({}), clearTimeout: () => {},
    tuningOf: () => sent,
  })
  watch.watch('co')
  await watch.refreshNow('co')
  assert.deepEqual(calls.map(c => `${c.method} ${c.path}`), ['GET /me/insights', 'POST /me/insights-review'])
  assert.equal(calls[1].body, undefined)
  calls.length = 0
  sent = { kinds: { asked_overdue: { on: false } }, freshPerDay: 3 }
  await watch.tuningChanged('co')
  assert.equal(calls[0].path, `/me/insights?tuning=${encodeURIComponent(JSON.stringify(sent))}`)
  assert.deepEqual(calls[1].body, { tuning: sent })
  watch.stop()
})

test('a tuning saved while a read is on its way: no review with the old one; the next read reviews with the new one', async () => {
  const posts: unknown[] = []
  const checkedAt = companyNow(Date.parse('2026-11-30T01:00:00Z'), DEFAULT_COMPANY_TIME_ZONE)
  const data = { available: true, checkedAt, coverage: [], items: [], pending: 1, review: { due: true, fresh: [], desktop: false }, mutedKinds: [] }
  let release: (() => void) | null = null
  let holdNext = true
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') { posts.push(JSON.parse(String(init.body ?? 'null'))); return Response.json({ success: true, data: { ...data, pending: 0, review: { due: false, fresh: [], desktop: false } } }) }
    if (holdNext) { holdNext = false; await new Promise<void>(r => { release = r }) }
    return Response.json({ success: true, data })
  }) as unknown as typeof fetch
  let sent: InsightTuningInput | null = { freshPerDay: 3 }
  const watch = createInsightsWatch({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {}, fetch: fetchImpl,
    log: { warn: () => {} }, now: () => Date.parse('2026-11-30T01:00:00Z'), random: () => 0,
    setTimeout: () => ({}), clearTimeout: () => {},
    tuningOf: () => sent,
  })
  watch.watch('co')
  const first = watch.refreshNow('co')
  while (!release) await new Promise(r => setImmediate(r))
  sent = { freshPerDay: 5 }
  const changed = watch.tuningChanged('co')
  ;(release as unknown as () => void)()
  await first
  await changed
  assert.deepEqual(posts, [{ tuning: { freshPerDay: 5 } }])
  watch.stop()
})

test('a save the disk refused leaves the kept tuning as it was', () => {
  const config = memoryConfig()
  const failing = { ...config, save: () => { throw new Error('disk full') } } as unknown as ConfigStore
  const store = createInsightTuning({ config: failing, userId: () => 'u-alice' })
  assert.throws(() => store.set('co-a', tuned(t => { t.freshPerDay = 1 })))
  assert.equal(store.input('co-a'), null)
})

test('the kinds the server looked for are kept; an older server that says none → the kinds on by default', async () => {
  const checkedAt = companyNow(Date.parse('2026-11-30T01:00:00Z'), DEFAULT_COMPANY_TIME_ZONE)
  let watching: unknown = ['asked_overdue', 'no_such_kind']
  const fetchImpl = (async () => Response.json({ success: true, data: {
    available: true, checkedAt, coverage: [], items: [], pending: 0, review: { due: false, fresh: [], desktop: false }, mutedKinds: [],
    ...(watching === undefined ? {} : { watching }),
  } })) as unknown as typeof fetch
  const watch = createInsightsWatch({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {}, fetch: fetchImpl,
    log: { warn: () => {} }, now: () => Date.parse('2026-11-30T01:00:00Z'), random: () => 0,
    setTimeout: () => ({}), clearTimeout: () => {},
  })
  watch.watch('co')
  await watch.refreshNow('co')
  assert.deepEqual(watch.state('co').watching, ['asked_overdue'])
  watching = undefined
  await watch.tuningChanged('co')
  assert.deepEqual(watch.state('co').watching, ['nudge_draft_waiting', 'reply_overdue', 'asked_overdue', 'asked_not_accepted'])
  watch.stop()
})

test('a tuning saved while the review is on its way: its answer is neither kept nor told; the new read is', async () => {
  const checkedAt = companyNow(Date.parse('2026-11-30T01:00:00Z'), DEFAULT_COMPANY_TIME_ZONE)
  const item = (n: number) => ({
    key: `asked_overdue:task-abc00${n}:d20261126`, kind: 'asked_overdue', recordId: `task-abc00${n}`, recordType: 'task', since: '2026-11-26T09:00',
    head: true, evidence: {}, words: { line: `件${n}`, evidence: '根拠' },
  })
  let release: (() => void) | null = null
  let posts = 0
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      posts += 1
      if (posts === 1) await new Promise<void>(r => { release = r })
      return Response.json({ success: true, data: { available: true, checkedAt, coverage: [], items: [item(posts)], pending: 0, review: { due: false, fresh: [item(posts).key], desktop: true }, mutedKinds: [] } })
    }
    return Response.json({ success: true, data: { available: true, checkedAt, coverage: [], items: [], pending: 1, review: { due: true, fresh: [], desktop: false }, mutedKinds: [] } })
  }) as unknown as typeof fetch
  let sent: InsightTuningInput | null = null
  const told: string[][] = []
  const watch = createInsightsWatch({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {}, fetch: fetchImpl,
    log: { warn: () => {} }, now: () => Date.parse('2026-11-30T01:00:00Z'), random: () => 0,
    setTimeout: () => ({}), clearTimeout: () => {},
    tuningOf: () => sent,
    onReviewed: (_co, r) => { told.push(r.fresh) },
  })
  watch.watch('co')
  const first = watch.refreshNow('co')
  while (!release) await new Promise(r => setImmediate(r))
  sent = { kinds: { asked_overdue: { on: false } } }
  const changed = watch.tuningChanged('co')
  ;(release as unknown as () => void)()
  await first
  await changed
  assert.deepEqual(told, [[item(2).key]])
  assert.deepEqual(watch.state('co').items.map(i => i.key), [item(2).key])
  watch.stop()
})
