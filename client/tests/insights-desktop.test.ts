/**
 * 気づき's Mac notification (orchestrator design 2026-11-28 §2-5 D3 / D4, §5-2; stage 1 PR 1-3;
 * `.claude/rules/notifications.md` "気づき in the app").
 *
 * Guards (each mutation-checked):
 * - the lock screen: the words never carry a record's title, a person's or customer's name, an id or a key;
 * - at most 2 a company day on this PC, the day being the server's (`checkedAt`), a new day starts again;
 * - one insight once per PC, also after a restart (the record on disk), and per company;
 * - nothing outside 9:00–18:00 of the server's answer, nothing the server did not allow (`review.desktop`);
 * - nothing for a muted kind or a key the answer does not show at the head;
 * - not remembered → not shown;
 * - the watch tells only a review's kept answer — never a GET's.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createInsightsDesktop, fileInsightsNotifiedStore, INSIGHTS_DESKTOP_PER_DAY, notifiedOf, type InsightsNotified, type InsightsReviewed } from '../electron/features/insights/desktop'
import { createInsightsWatch } from '../electron/features/insights/watch'
import type { InsightItem } from '../shared/insights'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { readOnly } from '../../shared/testing/read-only'

const quiet = { warn: () => {} }

const CUSTOMER = '山田商事'
const PERSON = '佐藤'
const TITLE = '見積もりの確認'

function item(n: number, over: Partial<InsightItem> = {}): InsightItem {
  const recordId = `task-abc${String(n).padStart(3, '0')}`
  return {
    key: `reply_overdue:${recordId}:v${n}`, kind: 'reply_overdue', recordId, recordType: 'task', since: '2026-11-25T09:00', head: true,
    evidence: { waitUntil: '2026-11-25', businessDays: 3 },
    words: { line: `${CUSTOMER}の${PERSON}さんから、まだ返事が来ていません`, evidence: `11/20 に『${TITLE}』を送りました` },
    ...over,
  }
}

function reviewed(items: InsightItem[], over: { checkedAt?: string; fresh?: string[]; desktop?: boolean; mutedKinds?: InsightItem['kind'][] } = {}): InsightsReviewed {
  return {
    state: { available: true, checkedAt: over.checkedAt ?? '2026-11-30T10:00', coverage: [], items, pending: 0, mutedKinds: over.mutedKinds ?? [], unreached: false },
    fresh: over.fresh ?? items.map(i => i.key),
    desktop: over.desktop ?? true,
  }
}

function memoryStore(initial: unknown = null) {
  let saved: unknown = initial
  return { load: () => saved, save: (r: InsightsNotified) => { saved = JSON.parse(JSON.stringify(r)) }, peek: () => saved }
}

function desktop(store = memoryStore()) {
  const shown: Array<{ title: string; body: string; companyId: string }> = []
  const d = createInsightsDesktop({ notify: (title, body, companyId) => shown.push({ title, body, companyId }), store, log: quiet })
  return { d, shown, store }
}

test('the lock screen: a notification names no title, person, customer, id or key — only how many and where to look', () => {
  const { d, shown } = desktop()
  const items = [item(1), item(2, { kind: 'asked_overdue', key: 'asked_overdue:task-abc002:d20261126' })]
  d.reviewed('co', reviewed(items))
  assert.equal(shown.length, 1)
  const text = `${shown[0].title}\n${shown[0].body}`
  for (const secret of [CUSTOMER, PERSON, TITLE, 'task-abc001', 'task-abc002', items[0].key, items[1].key, 'co', 'reply_overdue', items[0].words.line]) {
    assert.ok(!text.includes(secret), `the notification carries 「${secret}」`)
  }
  assert.equal(shown[0].title, '気になることが 2 件あります')
  assert.equal(shown[0].body, '受け箱のいちばん上の「気づき」で確かめられます')
})

test('at most 2 a day on this PC (the server\'s company day); the next day starts again', () => {
  const { d, shown } = desktop()
  for (let n = 1; n <= 4; n++) d.reviewed('co', reviewed([item(n)], { checkedAt: `2026-11-30T1${n}:00` }))
  assert.equal(shown.length, INSIGHTS_DESKTOP_PER_DAY)
  // Another company the same day shares this PC's two.
  d.reviewed('other', reviewed([item(9)], { checkedAt: '2026-11-30T15:30' }))
  assert.equal(shown.length, 2)
  // Tuesday, the server says (whatever this PC's clock reads).
  d.reviewed('co', reviewed([item(5)], { checkedAt: '2026-12-01T09:00' }))
  assert.equal(shown.length, 3)
  // An answer of the day before (another company's zone, a server clock set back) never starts the count again.
  d.reviewed('other', reviewed([item(6)], { checkedAt: '2026-11-30T17:00' }))
  d.reviewed('co', reviewed([item(7)], { checkedAt: '2026-12-01T10:00' }))
  assert.equal(shown.length, 4)
  d.reviewed('co', reviewed([item(8)], { checkedAt: '2026-12-01T11:00' }))
  assert.equal(shown.length, 4, 'Tuesday\'s two were used')
})

test('a record read back is kept within its bounds: a broken day or count, too many keys', () => {
  assert.deepEqual(notifiedOf({ day: 'yesterday', count: 5, keys: ['co/k'] }), { day: '', count: 0, keys: ['co/k'] })
  assert.deepEqual(notifiedOf({ day: '2026-11-30', count: -1, keys: 'x' }), { day: '2026-11-30', count: 0, keys: [] })
  assert.equal(notifiedOf({ day: '2026-11-30', count: 1, keys: Array.from({ length: 600 }, (_, n) => `co/k${n}`) }).keys.length, 500)
  assert.deepEqual(notifiedOf(null), { day: '', count: 0, keys: [] })
})

test('one insight once per PC, also after a restart; the same key in another company is another insight', () => {
  const dir = makeTempDir('acb-insights-desktop-')
  try {
    const file = path.join(dir, 'insights-notified.json')
    const first = desktop(fileInsightsNotifiedStore(file) as ReturnType<typeof memoryStore>)
    first.d.reviewed('co', reviewed([item(1)], { checkedAt: '2026-11-30T10:00' }))
    assert.equal(first.shown.length, 1)
    // The app starts again: the same insight (put at the head again after a 後回し) is not shown again.
    const again = desktop(fileInsightsNotifiedStore(file) as ReturnType<typeof memoryStore>)
    again.d.reviewed('co', reviewed([item(1)], { checkedAt: '2026-12-01T10:00' }))
    assert.equal(again.shown.length, 0)
    // With a new one beside it: counted as one new.
    again.d.reviewed('co', reviewed([item(1), item(2)], { checkedAt: '2026-12-01T11:00' }))
    assert.deepEqual(again.shown.map(s => s.title), ['気になることが 1 件あります'])
    again.d.reviewed('other', reviewed([item(1)], { checkedAt: '2026-12-02T10:00' }))
    assert.equal(again.shown.length, 2)
    // Only ids and counts are on disk.
    const onDisk = fs.readFileSync(file, 'utf8')
    for (const secret of [CUSTOMER, PERSON, TITLE]) assert.ok(!onDisk.includes(secret))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed write keeps the record on disk: a restart still knows what was shown', () => {
  const dir = makeTempDir('acb-insights-desktop-')
  try {
    const file = path.join(dir, 'insights-notified.json')
    const store = fileInsightsNotifiedStore(file)
    const kept = { day: '2026-11-30', count: 1, keys: ['co/reply_overdue:task-abc001:v1'] }
    store.save(kept)
    // The next write cannot finish (the folder became read-only): the earlier record is still whole.
    const writable = readOnly(dir)
    try {
      assert.throws(() => store.save({ day: '2026-11-30', count: 2, keys: [] }))
    } finally {
      writable()
    }
    assert.deepEqual(store.load(), kept)
    assert.deepEqual(fs.readdirSync(dir), ['insights-notified.json'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('quiet hours: nothing before 9:00, from 18:00, on a weekend — by the server\'s answer, not this PC', () => {
  for (const at of ['2026-11-30T08:59', '2026-11-30T18:00', '2026-11-30T23:10', '2026-11-28T10:00', '2026-11-29T12:00']) {
    const { d, shown } = desktop()
    d.reviewed('co', reviewed([item(1)], { checkedAt: at }))
    assert.equal(shown.length, 0, at)
  }
  for (const at of ['2026-11-30T09:00', '2026-11-30T17:59']) {
    const { d, shown } = desktop()
    d.reviewed('co', reviewed([item(1)], { checkedAt: at }))
    assert.equal(shown.length, 1, at)
  }
})

test('only what the server allowed, at the head, of a kind not muted; the watch off or unreached → nothing', () => {
  const cases: Array<[string, InsightsReviewed]> = [
    ['the server says no (its day\'s two, absent)', reviewed([item(1)], { desktop: false })],
    ['nothing new', reviewed([item(1)], { fresh: [] })],
    ['a key the answer does not show', reviewed([item(1)], { fresh: ['reply_overdue:task-zzz999:v1'] })],
    ['not at the head', reviewed([item(1, { head: false })])],
    ['a muted kind', reviewed([item(1)], { mutedKinds: ['reply_overdue'] })],
    ['the watch off', { ...reviewed([item(1)]), state: { ...reviewed([item(1)]).state, available: false } }],
    ['unreached', { ...reviewed([item(1)]), state: { ...reviewed([item(1)]).state, unreached: true } }],
  ]
  for (const [name, r] of cases) {
    const { d, shown, store } = desktop()
    d.reviewed('co', r)
    assert.equal(shown.length, 0, name)
    assert.equal(store.peek(), null, `${name}: nothing counted`)
  }
})

test('this PC cannot remember it: nothing is shown (never twice after a restart)', () => {
  const shown: string[] = []
  const d = createInsightsDesktop({
    notify: title => shown.push(title), log: quiet,
    store: { load: () => null, save: () => { throw new Error('disk full') } },
  })
  d.reviewed('co', reviewed([item(1)]))
  assert.equal(shown.length, 0)
})

test('the watch tells a review\'s kept answer only — not a GET that lists fresh keys', async () => {
  const MONDAY_10 = Date.parse('2026-11-30T01:00:00Z')
  const told: Array<{ fresh: string[]; desktop: boolean }> = []
  const answer = (over: Record<string, unknown>) => ({
    available: true, checkedAt: '2026-11-30T10:00', coverage: [], items: [item(1)], pending: 1,
    review: { due: true, fresh: [item(1).key], desktop: true }, mutedKinds: [], ...over,
  })
  let review = () => Response.json({ success: true, data: answer({ pending: 0, review: { due: false, fresh: [item(1).key, 'reply_overdue:task-zzz999:v1'], desktop: true } }) })
  const watch = createInsightsWatch({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {}, log: quiet,
    now: () => MONDAY_10, random: () => 0, setTimeout: () => 0, clearTimeout: () => {},
    onReviewed: (_c, r) => told.push({ fresh: r.fresh, desktop: r.desktop }),
    fetch: (async (url: string, init: RequestInit) => (init.method === 'POST' && url.endsWith('/me/insights-review')
      ? review()
      : Response.json({ success: true, data: answer({}) }))) as unknown as typeof fetch,
  })
  watch.watch('co')
  await watch.refreshNow('co')
  // The review's answer: its fresh keys, those among its items only.
  assert.deepEqual(told, [{ fresh: [item(1).key], desktop: true }])
  // A failed review: GET's answer stands, nothing is told.
  review = () => Response.json({ error: 'x' }, { status: 500 })
  watch.focus()
  watch.stop()
  watch.watch('co')
  await watch.refreshNow('co')
  assert.equal(told.length, 1)
})

test('the member\'s own day limit for the company replaces the 2 (0: none at all; 3: a third one)', () => {
  const run = (perDay: number | undefined) => {
    const shown: string[] = []
    const d = createInsightsDesktop({ notify: (_t, _b, companyId) => shown.push(companyId), store: memoryStore(), log: quiet, perDay: () => perDay })
    for (let n = 1; n <= 4; n++) d.reviewed('co', reviewed([item(n)], { checkedAt: `2026-11-30T1${n}:00` }))
    return shown.length
  }
  assert.equal(run(undefined), 2)
  assert.equal(run(0), 0)
  assert.equal(run(3), 3)
})
