/**
 * 気づき, the watch, in the app's main process (orchestrator design 2026-11-28 §3-4, stage 1 PR 1-1;
 * `.claude/rules/notifications.md` "気づき in the app").
 *
 * Guards (each mutation-checked):
 * - the member's switch off (`available: false`), an older server (404): after that one answer nothing more is asked —
 *   not by the review window, the focus, a change the title bar found or the panel — until the switch is turned on;
 * - `POST …/insights-review` only when the answer says one is due and something waits for it; the review's answer
 *   is what is kept;
 * - a company switch, a sign-out or new cookies while a read is on its way: its answer is never kept or told;
 * - an answer not of the contract's shape is dropped (the last one stays); a malformed item alone is dropped;
 * - off line: the last answer stays, said to be unreached since its check;
 * - the moments: the review window only inside working hours; the focus only when the answer is older than 5
 *   minutes; the title bar's changes at most once a minute (a later one at the end of the gap);
 * - marks forwarded with the session, closed input checked before any request, 後回し / 要らない read again;
 * - the title bar's watcher tells 気づき the company on screen and its changes — never its first look.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInsightsWatch, INSIGHTS_TIMING, insightsAnswerOf } from '../electron/features/insights/watch'
import { createNotificationsWatcher } from '../electron/features/notifications/watcher'
import { createWorkSwitchesApi } from '../electron/features/work-switches/ipc'
import { insightsUncheckedLines, NO_INSIGHTS } from '../shared/insights'
import { companyNow, DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'

const quiet = { warn: () => {} }
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(r => setImmediate(r)) }
/** Monday 2026-11-30 10:00 in Tokyo (a business day, working hours). */
const MONDAY_10 = Date.parse('2026-11-30T01:00:00Z')
/** The same Monday at 20:00 in Tokyo. */
const MONDAY_20 = Date.parse('2026-11-30T11:00:00Z')

const KEY = 'reply_overdue:task-abc123:v2'
function item(over: Record<string, unknown> = {}) {
  return {
    key: KEY, kind: 'reply_overdue', recordId: 'task-abc123', recordType: 'task', since: '2026-11-25T09:00', head: true,
    evidence: { waitUntil: '2026-11-25', overAt: '2026-11-25T09:00', businessDays: 3 },
    words: { line: '佐藤さんから、まだ返事が来ていません', evidence: '11/20 に送りました' },
    ...over,
  }
}
function answer(over: Record<string, unknown> = {}) {
  return { available: true, checkedAt: '2026-11-30T10:00', coverage: [], items: [item()], pending: 0, review: { due: false, fresh: [], desktop: false }, mutedKinds: [], ...over }
}

type Reply = { status?: number; json?: unknown } | 'offline' | Promise<{ status?: number; json?: unknown }>

function world(options: { now?: number } = {}) {
  const calls: Array<{ method: string; path: string; body: unknown; cookie: string }> = []
  const routes = new Map<string, () => Reply>()
  const timers: Array<{ fn: () => void; at: number; done: boolean }> = []
  let clock = options.now ?? MONDAY_10
  // The server's company time agrees with this PC's clock unless a test says otherwise.
  const checkedAt = companyNow(clock, DEFAULT_COMPANY_TIME_ZONE)
  routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ checkedAt }) } }))
  let cookies = ['s=1']
  const changed: string[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = url.replace(/^https:\/\/acb\.example\.jp\/api\/companies\/[^/]+/, '')
    calls.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined, cookie: (init.headers as Record<string, string>).Cookie })
    const route = routes.get(`${init.method} ${path}`) ?? (() => ({ status: 404, json: { error: 'Not found' } }))
    const r = await route()
    if (r === 'offline') throw new TypeError('fetch failed')
    return Response.json(r.json ?? {}, { status: r.status ?? 200 })
  }) as unknown as typeof fetch
  const watch = createInsightsWatch({
    baseUrl: () => 'https://acb.example.jp', cookies: () => cookies, onChanged: id => changed.push(id),
    fetch: fetchImpl, log: quiet, now: () => clock, random: () => 0,
    setTimeout: (fn, ms) => { const t = { fn, at: clock + ms, done: false }; timers.push(t); return t },
    clearTimeout: t => { (t as { done: boolean }).done = true },
  })
  return {
    watch, calls, routes, changed,
    setCookies(c: string[]) { cookies = c },
    /** Moves the clock and runs the timers that fall due. */
    async pass(ms: number) {
      const until = clock + ms
      for (;;) {
        const next = timers.filter(t => !t.done && t.at <= until).sort((a, b) => a.at - b.at)[0]
        if (!next) break
        clock = next.at
        next.done = true
        next.fn()
        await tick()
      }
      clock = until
      await tick()
    },
    reads: () => calls.filter(c => c.path === '/me/insights').length,
    reviews: () => calls.filter(c => c.path === '/me/insights-review').length,
  }
}

test('the switch off: one answer, then nothing is asked — review window, focus, the title bar\'s changes, the panel — until it is turned on', async () => {
  const w = world()
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: { available: false, checkedAt: '', coverage: [], items: [], pending: 0, review: { due: false, fresh: [], desktop: false }, mutedKinds: [] } } }))
  w.watch.watch('co')
  await tick()
  assert.equal(w.calls.length, 1)
  await w.pass(3 * INSIGHTS_TIMING.reviewEveryMs)
  w.watch.focus()
  w.watch.noticesChanged('co')
  assert.deepEqual(await w.watch.refreshNow('co'), NO_INSIGHTS)
  await w.pass(INSIGHTS_TIMING.signalGapMs)
  assert.equal(w.calls.length, 1, 'nothing more is read while the switch is off')
  assert.deepEqual(w.watch.state('co'), NO_INSIGHTS)

  // Turned on in this app (the work-switches answer): read now, and the review window again.
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer() } }))
  w.watch.memberSwitch('co', true)
  await tick()
  assert.equal(w.reads(), 2)
  assert.equal(w.watch.state('co').items.length, 1)
  // …and off again: what was read is dropped at once and nothing more is asked.
  w.watch.memberSwitch('co', false)
  assert.deepEqual(w.watch.state('co'), NO_INSIGHTS)
  await w.pass(2 * INSIGHTS_TIMING.reviewEveryMs)
  assert.equal(w.reads(), 2)
})

test('an older server (404) or no membership (403): nothing more is asked', async () => {
  for (const status of [404, 403]) {
    const w = world()
    w.routes.set('GET /me/insights', () => ({ status, json: { error: 'x' } }))
    w.watch.watch('co')
    await tick()
    await w.pass(2 * INSIGHTS_TIMING.reviewEveryMs)
    w.watch.focus()
    assert.equal(w.calls.length, 1, `status ${status}`)
  }
})

test('the review only when one is due and something waits; its answer is kept', async () => {
  const w = world()
  w.routes.set('POST /me/insights-review', () => ({ json: { success: true, data: answer({ items: [item(), item({ key: 'asked_overdue:task-def456:d20261126', kind: 'asked_overdue', recordId: 'task-def456' })], review: { due: false, fresh: ['asked_overdue:task-def456:d20261126'], desktop: true } }) } }))
  // Not due.
  w.watch.watch('co')
  await tick()
  assert.equal(w.reviews(), 0)
  // Due, nothing waiting.
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ review: { due: true, fresh: [], desktop: false }, pending: 0 }) } }))
  await w.watch.refreshNow('co').then(() => w.pass(INSIGHTS_TIMING.panelFreshMs))
  await w.watch.refreshNow('co')
  assert.equal(w.reviews(), 0)
  // Due, two waiting: one review, and the panel shows its answer.
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ review: { due: true, fresh: [], desktop: false }, pending: 2 }) } }))
  await w.pass(INSIGHTS_TIMING.panelFreshMs)
  const state = await w.watch.refreshNow('co')
  assert.equal(w.reviews(), 1)
  assert.equal(state.items.length, 2)
  assert.equal(w.calls.find(c => c.path === '/me/insights-review')!.method, 'POST')
})

test('the review fails: GET\'s answer stands; off line: the last answer stays, unreached since its check', async () => {
  const w = world()
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ review: { due: true, fresh: [], desktop: false }, pending: 1 }) } }))
  w.routes.set('POST /me/insights-review', () => 'offline')
  w.watch.watch('co')
  await tick()
  assert.equal(w.watch.state('co').items.length, 1)
  assert.equal(w.watch.state('co').unreached, false)

  w.routes.set('GET /me/insights', () => 'offline')
  await w.pass(INSIGHTS_TIMING.panelFreshMs)
  const shown = await w.watch.refreshNow('co')
  assert.equal(shown.items.length, 1, 'what was shown stays')
  assert.equal(shown.unreached, true)
  assert.deepEqual(insightsUncheckedLines(shown, '2026-11-30'), ['10:00 からサーバーにつながっていません。それより後のことは確かめられていません'])
  assert.deepEqual(insightsUncheckedLines({ ...shown, coverage: ['record_cap'] }, '2026-12-01')[0], '11/30 10:00 からサーバーにつながっていません。それより後のことは確かめられていません')

  // A failing server is the same; back on line it is confirmed again.
  w.routes.set('GET /me/insights', () => ({ status: 503, json: {} }))
  await w.pass(INSIGHTS_TIMING.panelFreshMs)
  assert.equal((await w.watch.refreshNow('co')).unreached, true)
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer() } }))
  await w.pass(INSIGHTS_TIMING.panelFreshMs)
  assert.equal((await w.watch.refreshNow('co')).unreached, false)
})

test('a company switch, a sign-out or new cookies while a read is on its way: its answer is never kept or told', async () => {
  for (const change of ['company', 'stop', 'cookies'] as const) {
    const w = world()
    let release!: () => void
    w.routes.set('GET /me/insights', () => new Promise(resolve => { release = () => resolve({ json: { success: true, data: answer() } }) }))
    w.watch.watch('co')
    await tick()
    if (change === 'company') w.watch.watch('other')
    if (change === 'stop') w.watch.stop()
    if (change === 'cookies') w.setCookies(['s=2'])
    w.routes.set('GET /me/insights', () => ({ json: { success: true, data: { available: false } } }))
    release()
    await tick()
    assert.deepEqual(w.watch.state('co'), NO_INSIGHTS, change)
    assert.ok(!w.changed.includes('co'), `${change}: nothing told`)
  }
  // What was kept belongs to the session it was read with: another sign-in sees nothing of it.
  const w = world()
  w.watch.watch('co')
  await tick()
  assert.equal(w.watch.state('co').items.length, 1)
  w.setCookies(['s=other'])
  assert.deepEqual(w.watch.state('co'), NO_INSIGHTS)
  // Another company asked about: nothing.
  w.setCookies(['s=1'])
  assert.deepEqual(w.watch.state('elsewhere'), NO_INSIGHTS)
  assert.deepEqual(await w.watch.refreshNow('elsewhere'), NO_INSIGHTS)
})

test('an answer not of the contract\'s shape is dropped and the last one stays; a malformed item alone is dropped', async () => {
  const w = world()
  w.watch.watch('co')
  await tick()
  const before = w.watch.state('co')
  for (const bad of [null, 'text', { available: 'yes' }, { ...answer(), checkedAt: 'yesterday' }, { ...answer(), items: 'x' }, { ...answer(), review: null }, { ...answer(), pending: -1 }]) {
    w.routes.set('GET /me/insights', () => ({ json: { success: true, data: bad } }))
    await w.pass(INSIGHTS_TIMING.panelFreshMs)
    assert.deepEqual(await w.watch.refreshNow('co'), before, JSON.stringify(bad))
  }

  const parsed = insightsAnswerOf(answer({
    items: [
      item(),
      item({ key: KEY }), // the same key twice
      item({ key: 'reply_overdue:task-abc123:v2; DROP' }),
      item({ key: 'asked_overdue:task-xyz789:d20261126', kind: 'reply_overdue', recordId: 'task-xyz789' }), // kind ≠ the key's
      item({ key: 'reply_overdue:task-qqq111:v3', recordId: 'task-other1' }), // record ≠ the key's
      item({ key: 'reply_overdue:task-www222:v3', recordId: 'task-www222', words: { line: '' } }),
      item({ key: 'reply_overdue:task-eee333:v3', recordId: 'task-eee333', head: 'yes' }),
      item({ key: 'reply_overdue:task-rrr444:v3', recordId: 'task-rrr444', evidence: { draftId: '../x', assignee: 'u 1', due: 'soon', note: '指示', businessDays: 2, days: 15, waitingSince: '2026-11-20T10:00' }, words: { line: 'あ'.repeat(400), evidence: 'b' } }),
    ],
    coverage: ['record_cap', 'everything'],
    mutedKinds: ['reply_overdue', 'future_kind'],
  }))!
  assert.deepEqual(parsed.state.items.map(i => i.key), [KEY, 'reply_overdue:task-rrr444:v3'])
  assert.deepEqual(parsed.state.items[1].evidence, { businessDays: 2, days: 15, waitingSince: '2026-11-20T10:00' })
  assert.equal(parsed.state.items[1].words.line.length, 300)
  assert.deepEqual(parsed.state.coverage, ['record_cap'])
  assert.deepEqual(parsed.state.mutedKinds, ['reply_overdue'])
})

test('the review window reads only inside working hours; the first falls within the spread', async () => {
  const day = world()
  day.watch.watch('co')
  await tick()
  assert.equal(day.reads(), 1)
  await day.pass(INSIGHTS_TIMING.firstReviewSpreadMs)
  assert.equal(day.reads(), 2, 'the first review window')
  await day.pass(INSIGHTS_TIMING.reviewEveryMs)
  assert.equal(day.reads(), 3)

  const night = world({ now: MONDAY_20 })
  night.watch.watch('co')
  await tick()
  await night.pass(4 * INSIGHTS_TIMING.reviewEveryMs)
  assert.equal(night.reads(), 1, 'only the company coming on screen')
})

test('the focus reads only an answer older than 5 minutes; the title bar\'s changes at most once a minute', async () => {
  // In the evening: the review window reads nothing, so only these moments read.
  const w = world({ now: MONDAY_20 })
  w.watch.watch('co')
  await tick()
  w.watch.focus()
  await tick()
  assert.equal(w.reads(), 1)
  await w.pass(INSIGHTS_TIMING.focusFreshMs - 1000)
  w.watch.focus()
  await tick()
  assert.equal(w.reads(), 1)
  await w.pass(1000)
  w.watch.focus()
  await tick()
  assert.equal(w.reads(), 2)

  // Three changes within the gap: one read at its end.
  w.watch.noticesChanged('co')
  w.watch.noticesChanged('co')
  w.watch.noticesChanged('co')
  w.watch.noticesChanged('other')
  await tick()
  assert.equal(w.reads(), 2)
  await w.pass(INSIGHTS_TIMING.signalGapMs)
  assert.equal(w.reads(), 3)
  // After the gap a change reads at once.
  await w.pass(INSIGHTS_TIMING.signalGapMs)
  const before = w.reads()
  w.watch.noticesChanged('co')
  await tick()
  assert.equal(w.reads(), before + 1)
})

test('marks: the closed input checked before any request, forwarded with the session; 後回し / 要らない read again, acted not', async () => {
  const w = world()
  w.watch.watch('co')
  await tick()
  const marked = () => w.calls.filter(c => c.path.startsWith('/me/insights/'))
  for (const [company, key, input] of [
    ['co', 'not-a-key', { mark: 'snooze', until: 'tomorrow' }],
    ['co', `${KEY}/../x`, { mark: 'snooze', until: 'tomorrow' }],
    ['co', KEY, { mark: 'snooze', until: 'someday' }],
    ['co', KEY, { mark: 'dismiss', reason: 'because' }],
    ['co', KEY, { mark: 'acted', action: 'approve' }],
    ['co', KEY, { mark: 'complete' }],
    ['co', KEY, null],
    ['../co', KEY, { mark: 'acted', action: 'openRecord' }],
  ] as const) {
    const r = await w.watch.mark(company, key, input)
    assert.equal(r.success, false, JSON.stringify([company, key, input]))
  }
  assert.equal(marked().length, 0, 'nothing sent for a bad press')

  w.routes.set(`POST /me/insights/${encodeURIComponent(KEY)}/snooze`, () => ({ json: { success: true, data: { key: KEY, state: 'snoozed', snoozeUntil: '2026-12-01T00:00:00.000Z' } } }))
  w.routes.set(`POST /me/insights/${encodeURIComponent(KEY)}/dismiss`, () => ({ json: { success: true, data: { key: KEY, state: 'dismissed', snoozeUntil: null } } }))
  w.routes.set(`POST /me/insights/${encodeURIComponent(KEY)}/acted`, () => ({ json: { success: true, data: { key: KEY, state: 'acted', snoozeUntil: null } } }))
  w.routes.set(`POST /me/insights/${encodeURIComponent(KEY)}/checked`, () => ({ json: { success: true, data: { key: KEY, state: 'dismissed', snoozeUntil: null } } }))
  const reads = w.reads()
  assert.equal((await w.watch.mark('co', KEY, { mark: 'acted', action: 'openRecord' })).success, true)
  assert.equal(w.reads(), reads, 'acted changes nothing shown')
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ items: [] }) } }))
  const r = await w.watch.mark('co', KEY, { mark: 'snooze', until: 'next_week' })
  assert.equal(r.success && r.state.items.length, 0, 'the card is gone at once')
  await w.watch.mark('co', KEY, { mark: 'dismiss' })
  await w.watch.mark('co', KEY, { mark: 'dismiss', reason: 'not_mine' })
  await w.watch.mark('co', KEY, { mark: 'checked' })
  assert.deepEqual(marked().map(c => [c.path.split('/').pop(), c.body, c.cookie]), [
    ['acted', { action: 'openRecord' }, 's=1'],
    ['snooze', { until: 'next_week' }, 's=1'],
    ['dismiss', {}, 's=1'],
    ['dismiss', { reason: 'not_mine' }, 's=1'],
    ['checked', {}, 's=1'],
  ])

  // The server says the switch is off: its words, and nothing more is read.
  w.routes.set(`POST /me/insights/${encodeURIComponent(KEY)}/dismiss`, () => ({ status: 409, json: { error: '気づきはいまオフになっています。設定でオンにすると使えます。', code: 'INSIGHTS_OFF' } }))
  const off = await w.watch.mark('co', KEY, { mark: 'dismiss' })
  assert.deepEqual(off, { success: false, code: 'INSIGHTS_OFF', error: '気づきはいまオフになっています。設定でオンにすると使えます。' })
  const after = w.calls.length
  await w.pass(2 * INSIGHTS_TIMING.reviewEveryMs)
  assert.equal(w.calls.length, after)
  // Off line.
  w.routes.set(`POST /me/insights/${encodeURIComponent(KEY)}/acted`, () => 'offline')
  assert.equal((await w.watch.mark('co', KEY, { mark: 'acted', action: 'openRecord' })).success, false)
})

test('the title bar\'s watcher tells 気づき the company on screen and the changes its later looks found — never its first look', async () => {
  let notices: unknown[] = []
  const watched: Array<string | null> = []
  const found: string[] = []
  const watcher = createNotificationsWatcher({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {},
    fetch: (async (url: string) => url.endsWith('/records/my-turn')
      ? Response.json({ success: true, data: { total: 0, records: [] } })
      : Response.json({ success: true, data: { available: true, unread: notices.length, items: notices } })) as unknown as typeof fetch,
    onWatch: id => watched.push(id), onChangeFound: id => found.push(id),
    setInterval: () => 0, clearInterval: () => {}, log: quiet,
  })
  await watcher.watch('co')
  assert.deepEqual(watched, ['co'])
  assert.deepEqual(found, [], 'the first look is announced by onWatch alone')
  watcher.signal('co')
  await tick()
  assert.deepEqual(found, [], 'nothing changed')
  notices = [{ id: 'n1', kind: 'asked', recordId: 'task-abc123', text: '頼まれました', read: false, createdAt: '2026-11-30T01:00:00Z' }]
  watcher.signal('co')
  await tick()
  assert.deepEqual(found, ['co'])
  await watcher.watch(null)
  assert.deepEqual(watched, ['co', null])
})

test('the work switches\' answers tell who follows them; a failed one tells nothing', async () => {
  const heard: Array<[string, boolean | undefined]> = []
  let status = 200
  const api = createWorkSwitchesApi({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], log: quiet,
    fetch: (async () => Response.json(status === 200 ? { success: true, data: { insights: { on: true, allowed: true } } } : { error: 'x' }, { status })) as unknown as typeof fetch,
    onSwitches: (id, s) => heard.push([id, s.insights?.on]),
  })
  await api.get('co')
  await api.set('co', 'insights', true)
  status = 500
  await api.get('co')
  assert.deepEqual(heard, [['co', true], ['co', true]])
})

test('the session ends on the review (401): nothing of GET\'s answer is kept', async () => {
  const w = world()
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ review: { due: true, fresh: [], desktop: false }, pending: 1 }) } }))
  w.routes.set('POST /me/insights-review', () => ({ status: 401, json: { error: 'Unauthorized' } }))
  w.watch.watch('co')
  await tick()
  assert.equal(w.reviews(), 1)
  assert.deepEqual(w.watch.state('co'), NO_INSIGHTS)
})

test('the review window follows the server\'s clock, not a PC clock that is off', async () => {
  // This PC says 20:00; the server answered 10:00 (its company time): the review windows read.
  const w = world({ now: MONDAY_20 })
  w.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ checkedAt: '2026-11-30T10:00' }) } }))
  w.watch.watch('co')
  await tick()
  await w.pass(2 * INSIGHTS_TIMING.reviewEveryMs)
  assert.ok(w.reads() >= 3, `read ${w.reads()} times`)
  // And the other way: the PC says 10:00, the server 20:00 → no review window reads.
  const night = world()
  night.routes.set('GET /me/insights', () => ({ json: { success: true, data: answer({ checkedAt: '2026-11-30T20:00' }) } }))
  night.watch.watch('co')
  await tick()
  await night.pass(2 * INSIGHTS_TIMING.reviewEveryMs)
  assert.equal(night.reads(), 1)
})

test('a press answered after a sign-in and company switch changes nothing of the new watch', async () => {
  const w = world()
  w.watch.watch('co')
  await tick()
  let release!: () => void
  w.routes.set(`POST /me/insights/${encodeURIComponent(KEY)}/dismiss`, () => new Promise(resolve => { release = () => resolve({ status: 409, json: { error: 'off', code: 'INSIGHTS_OFF' } }) }))
  const pressed = w.watch.mark('co', KEY, { mark: 'dismiss' })
  await tick()
  w.setCookies(['s=2'])
  w.watch.watch('other')
  w.watch.watch('co')
  await tick()
  release()
  await pressed
  const reads = w.reads()
  await w.pass(INSIGHTS_TIMING.focusFreshMs)
  w.watch.focus()
  await tick()
  assert.ok(w.reads() > reads, 'the new watch still reads')
  assert.equal(w.watch.state('co').items.length, 1)
})

test('the work switches tell only the newest answer of the session that asked', async () => {
  const heard: Array<boolean | undefined> = []
  let cookies = ['s=1']
  const pending: Array<(on: boolean) => void> = []
  const api = createWorkSwitchesApi({
    baseUrl: () => 'https://acb.example.jp', cookies: () => cookies, log: quiet,
    fetch: (() => new Promise(resolve => pending.push(on => resolve(Response.json({ success: true, data: { insights: { on, allowed: true } } }))))) as unknown as typeof fetch,
    onSwitches: (_id, s) => heard.push(s.insights?.on),
  })
  // A read for one account answers after another signed in: not told.
  const old = api.get('co')
  await tick()
  cookies = ['s=2']
  pending.shift()!(false)
  await old
  assert.deepEqual(heard, [])
  // An older read answering after a newer change: only the change is told.
  const read = api.get('co')
  const change = api.set('co', 'insights', true)
  await tick()
  const answerRead = pending.shift()!
  const answerChange = pending.shift()!
  answerChange(true)
  await change
  answerRead(false)
  await read
  assert.deepEqual(heard, [true])
})
