/**
 * 「サイトを使えるようにする」 from the app (shared/browser-access.ts, electron/features/browser/access.ts,
 * electron/browser-request/site-ask-tool.ts). Two unlike fictional sites.
 *
 * Guards (each mutation-checked): the AI only draws a card, and draws none a server cannot answer for; what goes is what was
 * on the card — anything else changed sends nothing and registers no PC —; an answer that never came is looked for, never
 * sent again blindly; the asker's presses are answered only to a window showing that consultation, an owner / admin's only
 * to the main window.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserAccess, registerBrowserAccessIpc, type AskedCard } from '../electron/features/browser/access'
import { createBrowserDevice } from '../electron/features/browser/device'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { createBrowserSiteAskTool } from '../electron/browser-request/site-ask-tool'
import { accessAlerts, BROWSER_ACCESS_CARD, BROWSER_ACCESS_WORDS as W, mayAsk, readBrowserAccessCard, type BrowserAccessAskState } from '../shared/browser-access'
import { ACCESS_ID, accessPreview, accessRequest, accessSite, appliedBy, ASKS } from './ui/fixtures/browser-access'
import type { IpcInvokeEvent, IpcRegistrar } from '../electron/ipc/registrar'
import { BROWSER_ACCESS_STOPS, type BrowserAccessPreview } from '../../shared/types/browser-access-requests'

const CO = 'co-1'
const CONV = 'conv-1'
type Answer = { status: number; body: unknown } | 'none'
const ok = (data: unknown): Answer => ({ status: 200, body: { data } })
const no = (status: number, code: string, error: string): Answer => ({ status, body: { code, error } })

function world(over: { preview?: () => Answer; ask?: () => Answer; get?: () => Answer; list?: () => Answer; decide?: () => Answer; pc?: 'none' | 'enabled'; kept?: AskedCard[]; user?: () => string | null; onCall?: (path: string) => void } = {}) {
  const calls: string[] = []
  const bodies: unknown[] = []
  const kept: AskedCard[] = [...(over.kept ?? [])]
  let pc = over.pc ?? 'none'
  let usable = 0
  const keyed: string[] = []
  const server = (async (url: string, init: RequestInit) => {
    const path = `${init.method} ${new URL(url).pathname.replace(`/api/companies/${CO}`, '')}`
    calls.push(path)
    over.onCall?.(path)
    if (new Headers(init.headers).has(BROWSER_DEVICE_HEADER)) keyed.push(path)
    if (init.body) bodies.push(JSON.parse(init.body as string))
    const a = path.endsWith('-preview') ? (over.preview ?? (() => ok(accessPreview([0, 1], pc === 'enabled' ? { stops: [], pc: { label: '山田さんの MacBook', state: 'pending', stoppedBefore: null }, seen: 'seen-2' } : {}))))()
      : path === 'POST /browser-access-requests' ? (over.ask ?? (() => ok(accessRequest([0, 1], { mine: true }))))()
        : path === 'GET /browser-access-requests' ? (over.list ?? (() => ok({ requests: [] })))()
          : path.startsWith('GET') ? (over.get ?? (() => ok(accessRequest([0, 1], { mine: true }))))()
            : (over.decide ?? (() => ok(accessRequest([0, 1], appliedBy('佐藤 管理')))))()
    if (a === 'none') throw new Error('offline')
    return new Response(JSON.stringify(a.body), { status: a.status })
  }) as unknown as typeof fetch
  // The real PC module: it alone holds the key.
  const device = createBrowserDevice({
    key: { header: () => 'key', ensure: () => 'key', available: () => true },
    baseUrl: () => 'https://acb.example.test', cookies: () => ['s=1'], userId: () => 'u-hana', computerName: () => 'pc', fetch: server,
  })
  const access = createBrowserAccess({
    baseUrl: () => 'https://acb.example.test', cookies: () => ['s=1'], userId: over.user ?? (() => 'u-hana'), fetch: server,
    pc: {
      siteAccess: device.siteAccess,
      view: async () => ({ state: pc, label: null, suggestedLabel: '山田さんの MacBook' }) as never,
      register: async (_c, label, asking) => { assert.equal(asking, true); calls.push(`register ${label}`); over.onCall?.('register'); pc = 'enabled'; return { ok: true } as never },
    },
    usable: async () => { usable++ },
    kept: { all: () => kept, put: c => { const at = kept.findIndex(k => k.cardId === c.cardId); if (at >= 0) kept[at] = c; else kept.push(c) } },
    newId: () => 'card-1', now: () => '2026-12-26T01:00:00.000Z',
  })
  const read = () => access.mine(CO, CONV, { kind: 'read', cardId: 'card-1', asks: ASKS, hosts: ASKS.map(a => new URL(a.address).host) })
  const press = (seen: string, asks = ASKS) => access.mine(CO, CONV, { kind: 'ask', cardId: 'card-1', asks, seen })
  return { access, calls, keyed, bodies, kept, read, press, usable: () => usable }
}
const seenOf = (r: { state?: BrowserAccessAskState }) => (r.state?.kind === 'ask' ? r.state.preview.seen : '')

test('the AI\'s tool only draws a card of its own words, once a turn; nothing is asked by it', async () => {
  const w = world()
  const parts: Array<{ type: string; data?: unknown }> = []
  const tool = createBrowserSiteAskTool(i => w.access.offer(i), { companyId: CO, conversationId: CONV, onAppCard: p => parts.push(p as never) })
  assert.equal(await tool.execute({ sites: ASKS }), W.ai.shown)
  assert.equal(await tool.execute({ sites: ASKS }), W.ai.once)
  assert.equal(parts.length, 1)
  assert.equal(parts[0].type, BROWSER_ACCESS_CARD.partType)
  assert.deepEqual(readBrowserAccessCard(parts[0].data)?.asks, ASKS)
  assert.deepEqual(w.calls, ['POST /browser-access-preview'], 'read only: no request, no PC registered')
})

test('no card when it could not be pressed: a server without the door, no answer, an address it refuses, a site usable already', async () => {
  const say = async (preview: () => Answer) => {
    const parts: unknown[] = []
    const text = await createBrowserSiteAskTool(i => world({ preview }).access.offer(i), { companyId: CO, conversationId: CONV, onAppCard: p => parts.push(p) }).execute({ sites: ASKS })
    assert.equal(parts.length, 0)
    return text
  }
  assert.equal(await say(() => ({ status: 404, body: { error: 'Not found' } })), W.ai.noCard)
  // A server that does not say whether the press decides (before `decides`): never offered on a guess.
  assert.equal(await say(() => ok({ ...accessPreview([0]), decides: undefined })), W.ai.noCard)
  assert.equal(await say(() => 'none'), W.ai.noCard)
  assert.equal(await say(() => no(400, 'BROWSER_ACCESS_BAD', '住所が正しくありません')), W.ai.refused('住所が正しくありません'))
  assert.equal(await say(() => ok(accessPreview([0], { ready: true }))), W.ai.ready)
})

test('the tool refuses a request without a reason, a level or a site, and a reason that would read otherwise than it is', async () => {
  const w = world()
  const tool = createBrowserSiteAskTool(i => w.access.offer(i), { companyId: CO, conversationId: CONV, onAppCard: () => assert.fail('no card') })
  for (const sites of [undefined, [], [{ ...ASKS[0], purpose: ' ' }], [{ ...ASKS[0], level: 'all' }], [{ ...ASKS[0], purpose: '注文\u202eのため' }], [{ ...ASKS[0], purpose: 'あ'.repeat(121) }]]) {
    assert.equal(await tool.execute({ sites }), W.ai.badInput)
  }
  assert.deepEqual(w.calls, [])
})

test('one press registers this PC and sends the sites as read, with the person\'s own reason', async () => {
  const w = world()
  const shown = await w.read()
  assert.ok(shown.ok && shown.state.kind === 'ask' && shown.state.pcLabel === '山田さんの MacBook')
  const asks = [{ ...ASKS[0], purpose: '直した理由' }, ASKS[1]]
  const r = await w.press(seenOf(shown), asks)
  assert.ok(r.ok && r.state.kind === 'asked')
  assert.deepEqual(w.calls.slice(1), ['POST /browser-access-preview', 'register 山田さんの MacBook', 'POST /browser-access-preview', 'POST /browser-access-requests'])
  assert.deepEqual(w.bodies.at(-1), { sites: asks, seen: 'seen-2' })
  assert.equal(w.kept[0].requestId, ACCESS_ID)
  await w.read()
  assert.deepEqual([...new Set(w.keyed)], ['POST /browser-access-preview', 'POST /browser-access-requests'], 'the PC\'s key goes nowhere else')
  assert.equal(w.access.consultationOf(CO, ACCESS_ID), CONV)
})

test('anything else on the card changed meanwhile: nothing goes, no PC is registered, and the card is read again', async () => {
  const changes: Array<Partial<BrowserAccessPreview>> = [
    { decides: true },
    { sites: [accessSite(0, { alike: [{ host: 'supplies.midorl.example', registered: true }] }), accessSite(1)] },
    { sites: [accessSite(0, { personLevel: 'none' }), accessSite(1)] },
    { stops: [{ code: 'off', words: 'オフ' }] },
  ]
  for (const change of changes) {
    let now: Partial<BrowserAccessPreview> = {}
    const w = world({ preview: () => ok(accessPreview([0, 1], now)) })
    const seen = seenOf(await w.read())
    now = { ...change, seen: 'seen-9' }
    const r = await w.press(seen)
    assert.ok(!r.ok && r.said === W.changed && r.state?.kind === 'ask', JSON.stringify(change))
    assert.ok(!w.calls.some(c => c.startsWith('register') || c === 'POST /browser-access-requests'), JSON.stringify(change))
  }
  // Stopped by an admin since: registering it again was never on the card.
  let pcState: 'pending' | 'revoked' = 'pending'
  const stopped = world({ pc: 'enabled', preview: () => ok(accessPreview([0, 1], { stops: [], pc: { label: 'x', state: pcState, stoppedBefore: null } })) })
  const seen = seenOf(await stopped.read())
  pcState = 'revoked'
  assert.equal((await stopped.press(seen)).ok, false)
  assert.ok(!stopped.calls.some(c => c.startsWith('register')))
  const w = world()
  assert.equal((await w.press('never-shown')).ok, false)
  assert.ok(!w.calls.includes('POST /browser-access-requests'))
})

test('an answer that never came is looked for (the same exact sites, not over), not sent again: found, the card shows it; not there, it can be pressed again', async () => {
  let there = false
  const mine = accessRequest([0, 1], { mine: true })
  const list = () => ok({ requests: [{ ...mine, id: `bar_${'b'.repeat(32)}`, asks: [{ ...mine.asks[0], host: 'midori.example' }, mine.asks[1]] }, { ...mine, id: `bar_${'c'.repeat(32)}`, state: 'declined' }, ...(there ? [mine] : [])] })
  const w = world({ ask: () => 'none', list })
  const r = await w.press(seenOf(await w.read()))
  assert.ok(!r.ok && r.said === W.unsure && r.state?.kind === 'refused' && r.state.retry)
  const before = await w.read()
  assert.ok(before.ok && before.state.kind === 'ask')
  there = true
  const after = await w.read()
  assert.ok(after.ok && after.state.kind === 'asked' && after.state.request.id === ACCESS_ID)
  assert.equal(w.calls.filter(c => c === 'POST /browser-access-requests').length, 1)
})

test('decided: the company\'s sites are read again before the card says so; ［続きを頼む］ is kept as pressed', async () => {
  const kept: AskedCard[] = [{ cardId: 'card-1', companyId: CO, userId: 'u-hana', conversationId: CONV, requestId: ACCESS_ID, asks: ASKS, hosts: ASKS.map(a => new URL(a.address).host) }]
  const w = world({ kept, get: () => ok(accessRequest([0, 1], { mine: true, ...appliedBy('佐藤 管理') })) })
  const r = await w.read()
  assert.ok(r.ok && r.state.kind === 'asked' && !r.state.wentOn)
  assert.equal(w.usable(), 1)
  const on = await w.access.mine(CO, CONV, { kind: 'wentOn', cardId: 'card-1', asks: ASKS })
  assert.ok(on.ok && on.state.kind === 'asked' && on.state.wentOn)
  assert.equal(w.usable(), 1, 'asked once: later looks at an old card read nothing more')
})

test('usable already: ［続きを頼む］ is kept as pressed too, and a site that is not usable any more can be asked for again', async () => {
  let ready = true
  const w = world({ pc: 'enabled', preview: () => ok(accessPreview([0, 1], { ready, stops: [], pc: { label: 'x', state: 'enabled', stoppedBefore: null } })) })
  const first = await w.read()
  assert.ok(first.ok && first.state.kind === 'ask' && !first.state.wentOn)
  await w.access.mine(CO, CONV, { kind: 'wentOn', cardId: 'card-1', asks: ASKS })
  const again = await w.read()
  assert.ok(again.ok && again.state.kind === 'ask' && again.state.wentOn)
  assert.ok(!w.calls.includes('GET /browser-access-requests'), 'nothing was sent, so nothing is looked for')
  ready = false
  assert.ok((await w.press(seenOf(await w.read()))).ok)
  assert.equal(w.kept[0].wentOn, undefined)
})

test('settled another way while it waits: the company\'s sites are read again, as when it is decided', async () => {
  const mine = accessRequest([0, 1], { mine: true })
  const kept: AskedCard[] = [{ cardId: 'card-1', companyId: CO, userId: 'u-hana', conversationId: CONV, requestId: ACCESS_ID, asks: ASKS, hosts: mine.asks.map(a => a.host) }]
  const w = world({ kept, get: () => ok({ ...mine, card: { ...mine.card, ready: true } }) })
  assert.ok((await w.read()).ok)
  assert.equal(w.usable(), 1)
})

test('an answer that never came to a card another one already waits for: that request, though the reason differs', async () => {
  const mine = accessRequest([0, 1], { mine: true })
  const other: AskedCard = { cardId: 'card-0', companyId: CO, userId: 'u-hana', conversationId: 'conv-0', requestId: ACCESS_ID, asks: ASKS, hosts: mine.asks.map(a => a.host) }
  for (const [state, found] of [['pending', true], ['applied', false]] as const) {
    const w = world({ kept: [{ ...other }], ask: () => 'none', list: () => ok({ requests: [{ ...mine, state }] }) })
    await w.press(seenOf(await w.read()), [{ ...ASKS[0], purpose: '別の理由' }, ASKS[1]])
    const r = await w.read()
    assert.equal(r.ok && r.state.kind === 'asked', found, state)
  }
})

test('another member signed in on this PC sees nothing of the card\'s request', async () => {
  const w = world({ kept: [{ cardId: 'card-1', companyId: CO, userId: 'u-other', conversationId: CONV, requestId: ACCESS_ID, asks: ASKS, hosts: ASKS.map(a => new URL(a.address).host) }] })
  const r = await w.read()
  assert.ok(r.ok && r.state.kind === 'ask')
  assert.equal(w.access.consultationOf(CO, ACCESS_ID), null)
})

test('a press registers this PC and asks only under the name of the member who made it', async () => {
  for (const next of ['u-other', null]) {
    // During the first read again (nothing registered yet), then right after the registration.
    for (const [when, did] of [['POST /browser-access-preview', ['POST /browser-access-preview']], ['register', ['POST /browser-access-preview', 'register 山田さんの MacBook', 'POST /browser-access-preview']]] as const) {
      let user: string | null = 'u-hana'
      let pressed = false
      const w = world({ user: () => user, onCall: path => { if (pressed && path === when) user = next } })
      const seen = seenOf(await w.read())
      w.calls.length = 0
      pressed = true
      assert.deepEqual(await w.press(seen), { ok: false, said: W.signedOut }, when)
      assert.deepEqual(w.calls, did)
      assert.deepEqual(w.kept, [], 'nothing is kept as asked')
    }
  }
})

test('an owner / admin\'s press names what was read; refused or unanswered, the request is read as it is now', async () => {
  const w = world()
  assert.ok((await w.access.decide(CO, ACCESS_ID, { kind: 'approve', seen: 'card-1' })).ok)
  assert.deepEqual([w.calls, w.bodies], [[`POST /browser-access-requests/${ACCESS_ID}/approve`], [{ seen: 'card-1' }]])
  for (const decide of [() => no(409, 'BROWSER_ACCESS_CHANGED', '見ている間に変わりました'), () => 'none' as const]) {
    const r = await world({ decide }).access.decide(CO, ACCESS_ID, { kind: 'approve', seen: 'card-1' })
    assert.ok(!r.ok && r.request?.id === ACCESS_ID)
    assert.equal(r.said, decide() === 'none' ? W.failed : '見ている間に変わりました')
  }
})

test('the presses are answered only to the window showing that consultation, and a decision only to the main window', async () => {
  const handlers = new Map<string, (...a: unknown[]) => Promise<unknown>>()
  const reached: string[] = []
  const E = {} as IpcInvokeEvent
  let shows = false
  let main = false
  registerBrowserAccessIpc({ handle: (n: string, h: never) => { handlers.set(n, h) } } as unknown as IpcRegistrar<IpcInvokeEvent, never>, {
    access: {
      mine: async () => { reached.push('mine'); return { ok: false, said: '' } },
      decide: async () => { reached.push('decide'); return { ok: false, said: '' } },
      consultationOf: () => { reached.push('consultation'); return CONV },
    },
    showsConsultation: (_e, companyId, conversationId) => shows && companyId === CO && conversationId === CONV, fromMainWindow: () => main,
  })
  const all = async () => {
    await handlers.get('browserAccess:mine')!(E, CO, CONV, { kind: 'withdraw', cardId: 'card-1' })
    await handlers.get('browserAccess:decide')!(E, CO, ACCESS_ID, { kind: 'decline' })
    await handlers.get('browserAccess:consultation')!(E, CO, ACCESS_ID)
  }
  await all()
  assert.deepEqual(reached, [])
  shows = true
  await all()
  assert.deepEqual(reached, ['mine'], 'a consultation\'s own window never decides')
  main = true
  await handlers.get('browserAccess:decide')!(E, CO, '../approvals/x', { kind: 'decline' })
  await handlers.get('browserAccess:decide')!(E, CO, ACCESS_ID, { kind: 'approve' })
  assert.deepEqual(reached, ['mine'], 'not a request\'s id, or a press that names nothing read')
  await all()
  assert.deepEqual(reached, ['mine', 'mine', 'decide', 'consultation'])
})

test('what is out of the ordinary is said on both cards; what the press itself settles is not a stop to the asker', () => {
  const card = accessPreview([0], { sites: [accessSite(0, { personLevel: 'none', alike: [{ host: 'supplies.midorl.example', registered: true }], otherLetters: true })] })
  const own = accessAlerts(card, null)
  assert.equal(own.length, 4)
  assert.ok(own.some(a => a.includes('みんな')) && own.some(a => a.includes('midorl')) && own.some(a => a.startsWith('あなたは今')) && !own.some(a => a.includes('登録されていません')))
  assert.ok(accessAlerts(card, '山田').some(a => a.startsWith('山田さんは今')))
  assert.equal(mayAsk(card), true)
  // Why it waits, in the asker's words: nothing sends a member to the admin console; an admin's own card and the decider's say how.
  const stops = BROWSER_ACCESS_STOPS.map(code => ({ code, words: `管理画面の ${code}` }))
  const sendsToConsole = (alerts: string[]) => alerts.some(a => a.includes('管理画面'))
  assert.equal(sendsToConsole(accessAlerts({ ...card, stops }, null)), false)
  assert.equal(sendsToConsole(accessAlerts({ ...card, stops, decides: true }, null)), true)
  assert.equal(sendsToConsole(accessAlerts({ ...card, stops }, '山田')), true)
  const full = { ...card, stops: [{ code: 'site-limit' as const, words: '50件まで' }] }
  assert.deepEqual([mayAsk(full), mayAsk({ ...full, decides: true }), mayAsk({ ...card, stops: [{ code: 'off' as const, words: 'オフ' }] })], [true, false, false])
})
