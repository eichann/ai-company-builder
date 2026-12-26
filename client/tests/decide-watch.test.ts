// The new 受け箱's 「決めること」 in main (features/inbox/decide-watch.ts with the real shared reads, the real title-bar watcher
// and a fake server; notifications.md "The new 受け箱"). Guards:
// - nothing is asked while the switch is off, and the watcher's own moments (its first look, a push signal) read it only for
//   the company whose switch is on — no clock of its own;
// - another company, the switch off or a sign-out forgets what was read, and an answer asked before is never shown;
// - a set made ready to press after the first answer is told once (its record only, nothing of its words);
// - that set and its request new in あなたの番 are one notification, and a request no set spoke for keeps its own;
// - an older server (404 NOT_FOUND) is said as `unsupported` (today's 受け箱), a failure keeps the last answer with its time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createInFlightReads } from '../electron/services/in-flight-reads'
import { createDecideReads } from '../electron/services/decide-reads'
import { createToldOnce, SAME_NEWS_MS } from '../electron/features/notifications/told-once'
import { SET_READY_NOTICE } from '../shared/decide-inbox'
import { createDecideWatch } from '../electron/features/inbox/decide-watch'
import { registerDecideIpc } from '../electron/features/inbox/decide-ipc'
import { createNotificationsWatcher } from '../electron/features/notifications/watcher'

const BASE = 'https://acb.example.jp'
const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)) }
const quiet = { warn: () => {}, log: () => {} }
const answer = (title: string) => ({ available: true, items: [{ key: 'record:task-aaa111', kind: 'asked', recordId: 'task-aaa111', recordType: 'task', title, at: '2026-12-02T01:00:00.000Z', due: null }], total: 1, coverage: [], checkedAt: '2026-12-02T01:00:00.000Z' })

function world() {
  const asked: string[] = []
  const held: Array<() => void> = []
  let hold = false
  let turn: string[] = []
  let decide: { status: number; body: unknown } | 'offline' = { status: 200, body: { data: answer('見積を出すか') } }
  let cookies = ['s=1']
  const fetch = (async (input: string) => {
    const path = new URL(input).pathname.replace(/^\/api\/companies\/[^/]+/, '')
    const company = new URL(input).pathname.split('/')[3]
    asked.push(`${company}${path}${new URL(input).search}`)
    if (path === '/me/decide') {
      const now = decide
      if (hold) await new Promise<void>(r => held.push(r))
      if (now === 'offline') throw new Error('offline')
      return new Response(JSON.stringify(now.body), { status: now.status })
    }
    if (path === '/records/my-turn') return new Response(JSON.stringify({ data: { records: turn.map(id => ({ id, type: 'approval', title: '金額の変更', state: 'pending', fields: {} })), total: turn.length } }))
    if (path === '/me/notifications') return new Response(JSON.stringify({ data: { available: true, unread: 0, items: [] } }))
    return new Response('null', { status: 404 })
  }) as typeof globalThis.fetch
  const reads = createInFlightReads(() => `${BASE}\n${cookies.join('; ')}`)
  const changed: string[] = []
  const setsReady: string[] = []
  /** The Mac notifications, wired as main.ts does. */
  const told: string[] = []
  const toldOnce = createToldOnce()
  const decideWatch = createDecideWatch({ reads: createDecideReads({ baseUrl: () => BASE, cookies: () => cookies, reads, fetch }), onChanged: c => changed.push(c), onSetReady: (c, id, items) => { setsReady.push(`${c}/${id}`); if (toldOnce.claim('set', c, items)) told.push(SET_READY_NOTICE.title) }, now: () => new Date('2026-12-02T01:30:00.000Z') })
  const notices = createNotificationsWatcher({ baseUrl: () => BASE, cookies: () => cookies, onChanged: () => {}, onLook: c => decideWatch.look(c), mayTell: (c, id) => toldOnce.claim('turn', c, [id]), desktopNotify: title => told.push(title), fetch, log: quiet, setInterval: () => 0, clearInterval: () => {} })
  return {
    asked, changed, setsReady, told, turn: (ids: string[]) => { turn = ids }, decideWatch, notices, reads,
    decides: () => asked.filter(a => /\/me\/decide(\?|$)/.test(a)),
    set: (v: typeof decide) => { decide = v },
    hold: (on: boolean) => { hold = on; if (!on) held.splice(0).forEach(r => r()) },
    signOut: () => { cookies = []; decideWatch.stop() },
  }
}

test('nothing is asked while the switch is off; on, the watcher\'s own moments read it for that company only', async () => {
  const w = world()
  await w.notices.watch('co')
  await tick()
  assert.deepEqual(w.decides(), [], 'the switch off: the watcher\'s look never asks 決めること')
  await w.decideWatch.watch('co')
  assert.deepEqual(w.decides(), ['co/me/decide?sets=rows&corrections=rows&questions=rows'])
  assert.equal(w.decideWatch.state('co').status, 'ready')
  w.reads.changed('co')
  w.notices.signal('co')
  await tick()
  assert.deepEqual(w.decides(), ['co/me/decide?sets=rows&corrections=rows&questions=rows', 'co/me/decide?sets=rows&corrections=rows&questions=rows'], 'a push signal reads it again')
  w.notices.signal('other')
  await tick()
  assert.equal(w.decides().length, 2, 'another company\'s signal reads nothing')
  assert.equal(w.decideWatch.state('other').status, 'none', 'and another company is never answered')
})

test('another company or a sign-out forgets what was read, and an answer asked before it is never shown', async () => {
  const w = world()
  await w.decideWatch.watch('co')
  assert.equal(w.decideWatch.state('co').status, 'ready')
  // A read on its way when the member switches company: its answer is dropped.
  w.hold(true)
  const late = w.decideWatch.look('co')
  await tick()
  void w.decideWatch.watch('co2')
  w.set({ status: 200, body: { data: answer('別の会社の件') } })
  w.hold(false)
  await late
  await tick()
  assert.equal(w.decideWatch.state('co').status, 'none', 'co\'s answer is forgotten once co2 is watched')
  assert.equal(w.changed.filter(c => c === 'co').length, 1, 'and the late answer for co tells the window nothing')
  // A read on its way at sign-out: nothing is shown afterwards.
  w.hold(true)
  const atSignOut = w.decideWatch.look('co2')
  await tick()
  w.signOut()
  w.hold(false)
  await atSignOut
  await tick()
  assert.equal(w.decideWatch.state('co2').status, 'none')
})

test('an older server is unsupported (today\'s 受け箱); off line keeps the last answer with the time it was read', async () => {
  const w = world()
  await w.decideWatch.watch('co')
  const first = w.decideWatch.state('co')
  assert.equal(first.status, 'ready')
  w.set('offline')
  await w.decideWatch.look('co')
  const kept = w.decideWatch.state('co')
  assert.equal(kept.status, 'ready')
  assert.equal(kept.status === 'ready' && kept.failed, true)
  assert.equal(kept.status === 'ready' && first.status === 'ready' && kept.checkedAt === first.checkedAt, true)
  w.set({ status: 404, body: { error: 'Not found', code: 'NOT_FOUND' } })
  await w.decideWatch.look('co')
  assert.equal(w.decideWatch.state('co').status, 'unsupported')
  assert.ok(w.changed.length >= 2)
})

// 「AI が済ませたもの」 in main (features/inbox/decide-ipc.ts): read only for the company whose switch is on and whose 決めること
// has an answer; nothing at all is asked otherwise (the switch off, another company), and an older server's 404 is `none`.
test('「AI が済ませたもの」 is read only for the watched company with 決めること on; a server without it answers none', async () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const ipc = { handle: (c: string, h: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(c, h) }, on: () => {} }
  let aiDone: { status: number; body: unknown } = { status: 200, body: { data: { available: true, items: [], total: 0, days: 7, checkedAt: '2026-12-02T01:00:00.000Z' } } }
  const asked: string[] = []
  const fetch = (async (input: string) => {
    const path = new URL(input).pathname
    asked.push(path)
    if (path.endsWith('/me/decide/ai-done')) return new Response(JSON.stringify(aiDone.body), { status: aiDone.status })
    if (path.endsWith('/me/decide')) return new Response(JSON.stringify({ data: answer('見積を出すか') }))
    return new Response('null', { status: 404 })
  }) as typeof globalThis.fetch
  const reads = createDecideReads({ baseUrl: () => BASE, cookies: () => ['s=1'], reads: createInFlightReads(() => BASE), fetch })
  const watch = createDecideWatch({ reads, onChanged: () => {} })
  registerDecideIpc(ipc as never, watch, reads, { isMainWindow: id => id === 1 })
  const ask = (companyId: unknown) => handlers.get('inbox:decideAiDone')!({ sender: { id: 1 } }, companyId) as Promise<{ status: string }>

  assert.deepEqual(await ask('c1'), { status: 'none' })
  assert.equal(asked.length, 0, 'nothing asked while the switch is off')
  // The switch is the main window's: a consultation window (another sender) neither turns it on nor off.
  await handlers.get('inbox:decideWatch')!({ sender: { id: 2 } }, 'c1')
  assert.equal(watch.state('c1').status === 'ready', false)
  await handlers.get('inbox:decideWatch')!({ sender: { id: 1 } }, 'c1')
  assert.equal((await ask('c1')).status, 'ready')
  await handlers.get('inbox:decideWatch')!({ sender: { id: 2 } }, null)
  assert.equal((await ask('c1')).status, 'ready')
  asked.length = 0
  assert.deepEqual(await ask('c2'), { status: 'none' })
  assert.equal(asked.length, 0, 'never another company')
  aiDone = { status: 404, body: { code: 'NOT_FOUND' } }
  assert.deepEqual(await ask('c1'), { status: 'none' })
  await watch.watch(null)
  assert.deepEqual(await ask('c1'), { status: 'none' })
})

test('頼まれごと are asked only when the window asks for them (やること off), and the other question\'s answer never shows', async () => {
  const w = world()
  await w.decideWatch.watch('co')
  assert.deepEqual(w.decides(), ['co/me/decide?sets=rows&corrections=rows&questions=rows'], 'a member who chose nothing: the list as it always was')
  w.set({ status: 200, body: { data: { ...answer('頼まれた件'), handed: { total: 1 } } } })
  await w.decideWatch.watch('co', true)
  assert.deepEqual(w.decides(), ['co/me/decide?sets=rows&corrections=rows&questions=rows', 'co/me/decide?include=handed&sets=rows&corrections=rows&questions=rows'])
  const state = w.decideWatch.state('co')
  assert.equal(state.status === 'ready' && state.answer.handed?.total, 1)
  // Asked without 頼まれごと while one with them was on its way: that answer is dropped.
  w.hold(true)
  const late = w.decideWatch.look('co')
  await tick()
  w.set({ status: 200, body: { data: answer('頼まれた件') } })
  void w.decideWatch.watch('co', false)
  w.hold(false)
  await late
  await tick()
  const after = w.decideWatch.state('co')
  assert.equal(after.status === 'ready' && after.answer.handed, undefined)
})

test('a set ready to press is told once, with its record: not what waited at the first look, nor again while it stays, goes and comes back', async () => {
  const w = world()
  const withSets = (...sets: Array<[string, string]>) => w.set({ status: 200, body: { data: { ...answer(''), total: sets.length,
    items: sets.map(([key, deal], i) => ({ key: `record:approval-aaa11${i}`, kind: 'approval', recordId: `approval-aaa11${i}`, recordType: 'approval', title: '金額の変更', at: '2026-12-02T01:00:00.000Z', due: null, set: { key: `set:${key}`, recordId: deal, title: '架空商事 研修導入', count: 2 } })) } } })
  withSets(['run-1', 'deal-aaa111'])
  await w.decideWatch.watch('co')
  assert.deepEqual(w.setsReady, [])
  withSets(['run-1', 'deal-aaa111'], ['run-2', 'deal-bbb222'], ['run-2', 'deal-bbb222'])
  await w.decideWatch.look('co')
  assert.deepEqual(w.setsReady, ['co/deal-bbb222'], 'one set of two items: once')
  w.set('offline')
  await w.decideWatch.look('co')
  withSets()
  await w.decideWatch.look('co')
  withSets(['run-2', 'deal-bbb222'])
  await w.decideWatch.look('co')
  assert.equal(w.setsReady.length, 1)
  // Many at once (the PC opened in the morning): three are told, and the others are not told later one by one.
  const many = ['3', '4', '5', '6', '7'].map(n => [`run-${n}`, `deal-ccc${n}${n}${n}`] as [string, string])
  withSets(...many)
  await w.decideWatch.look('co')
  await w.decideWatch.look('co')
  assert.deepEqual(w.setsReady.slice(1), many.slice(0, 3).map(([, deal]) => `co/${deal}`))
  w.setsReady.splice(1)
  // Another watch starts from nothing: what waits there is not news.
  await w.decideWatch.watch('co2')
  assert.equal(w.setsReady.length, 1)
})

// One notification for one thing (features/notifications/told-once.ts): the set speaks for its request, and a request no set
// spoke for is told as it always was.
const REQUEST = '承認のお願いが来ました'
const setOf = (id: string, key: string) => ({ status: 200, body: { data: { ...answer(''), total: 1,
  items: [{ key: `record:${id}`, kind: 'approval', recordId: id, recordType: 'approval', title: '金額の変更', at: '2026-12-02T01:00:00.000Z', due: null, set: { key: `set:${key}`, recordId: 'deal-aaa111', title: '架空商事 研修導入', count: 1 } }] } } })
/** The app opened with nothing waiting, then one look with `ids` new in the turn and `decide` as 決めること's answer. */
async function told(decide: Parameters<ReturnType<typeof world>['set']>[0], ids = ['approval-aaa111'], on = true) {
  const w = world()
  await w.notices.watch('co')
  if (on) await w.decideWatch.watch('co')
  w.turn(ids)
  w.set(decide)
  w.reads.changed('co')
  w.notices.signal('co')
  await tick(12)
  return w
}

test('a set made ready is one notification, the set\'s, though its request is new in あなたの番 at the same look', async () => {
  const w = await told(setOf('approval-aaa111', 'run-1'))
  assert.deepEqual(w.told, [SET_READY_NOTICE.title])
  w.notices.signal('co')
  await tick(12)
  assert.equal(w.told.length, 1)
})

test('a request no set speaks for is told as before: in no set, 決めること unreadable or not used here, or beside another set', async () => {
  assert.deepEqual((await told({ status: 200, body: { data: answer('') } })).told, [REQUEST])
  assert.deepEqual((await told({ status: 404, body: { code: 'NOT_FOUND' } })).told, [REQUEST])
  assert.deepEqual((await told(setOf('approval-aaa111', 'run-1'), ['approval-aaa111'], false)).told, [REQUEST])
  assert.deepEqual((await told(setOf('approval-aaa111', 'run-1'), ['approval-aaa111', 'approval-bbb222'])).told, [SET_READY_NOTICE.title, REQUEST])
  // Its set found only at the next look: told already, not twice.
  const w = await told('offline')
  assert.deepEqual(w.told, [REQUEST])
  w.set(setOf('approval-aaa111', 'run-1'))
  await w.decideWatch.look('co')
  assert.deepEqual(w.told, [REQUEST])
})

test('a request that comes back is news again, and a sign-out before the answer tells nobody', async () => {
  const w = await told(setOf('approval-aaa111', 'run-1'))
  const look = async (ids: string[]) => { w.turn(ids); w.reads.changed('co'); w.notices.signal('co'); await tick(12) }
  await look([])
  await look(['approval-aaa111'])
  assert.deepEqual(w.told, [SET_READY_NOTICE.title, REQUEST])

  w.hold(true)
  await look(['approval-ccc333'])
  w.notices.stop()
  w.signOut()
  w.hold(false)
  await tick(12)
  assert.equal(w.told.length, 2)
})

test('told-once: one side is refused only for what the other told, once, for a while, in the same company', () => {
  let now = 0
  const once = createToldOnce(() => now)
  assert.equal(once.claim('set', 'co', ['a', 'b']), true)
  assert.equal(once.claim('turn', 'co2', ['a']), true)
  assert.equal(once.claim('turn', 'co', ['a']), false)
  assert.equal(once.claim('turn', 'co', ['a']), true)
  now = SAME_NEWS_MS + 1
  assert.equal(once.claim('turn', 'co', ['b']), true)
  once.forget()
  assert.equal(once.claim('set', 'co', ['b']), true)
})

// A Skill asked to be shared is in 決めること only for an app that shows its card (approvals.md "Skills asked to be
// shared"): this app says so on every read, so the server never hides it from it nor shows it to an older one.
test('決めること is asked with the approval cards this app shows (a Skill asked to be shared)', async () => {
  const headers: Headers[] = []
  const fetch = (async (_input: string, init?: RequestInit) => {
    headers.push(new Headers(init?.headers))
    return new Response(JSON.stringify({ data: answer('見積を出すか') }))
  }) as typeof globalThis.fetch
  const reads = createDecideReads({ baseUrl: () => BASE, cookies: () => ['s=1'], reads: createInFlightReads(() => BASE), fetch })
  await reads.decide('c1')
  assert.equal(headers.length, 1)
  assert.equal(headers[0].get('X-ACB-Approval-Kinds'), 'skill-share')
})
