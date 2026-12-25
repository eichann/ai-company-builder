/**
 * 「やってみせてください」 in the consultation (browser show/ module: shared/browser-show/example-card.ts,
 * electron/features/browser/show/example.ts, the recorder's `settled`, the `ask_example` action of `browser_skill_draft`).
 * The site is fictional.
 *
 * Guards (each mutation-checked): the card is drawn only for one of the member's own sites, with what the server says is
 * still missing; the AI's call waits for the member and is answered with the member's own draft once the example was
 * sent — dropped, or not yet after the wait, it says so; one wait per company at a time; the presses are taken only from
 * the window showing that consultation; the AI's ask needs the test-category answer.
 */
import test from 'node:test'
import type { BrowserReadinessView } from '../../shared/types/browser-readiness'
import assert from 'node:assert/strict'
import { createBrowserRecordings, type BrowserRecordingSendAnswer } from '../electron/features/browser/recording'
import { createShowExample, registerShowExampleIpc, SHOW_EXAMPLE_AI_WORDS as AI } from '../electron/features/browser/show/example'
import { createBrowserSkillDraftTool, type BrowserSkillDraftPlans } from '../electron/browser-request/skill-draft-tool'
import { browserInspectForTurn } from '../electron/browser-request/inspect-tool'
import { BROWSER_SKILL_DRAFT_AI_WORDS, browserSkillDraftInput } from '../shared/browser-skill-drafts'
import { SHOW_EXAMPLE_PART_TYPE, SHOW_EXAMPLE_WORDS as W, readShowExampleCard } from '../shared/browser-show/example-card'
import type { BrowserRecordingObserver, BrowserRecordSurface } from '../shared/browser-recorder'
import type { IpcInvokeEvent, IpcRegistrar } from '../electron/ipc/registrar'

const CO = 'co-1'
const HOST = 'shop.example.test'
const DRAFT = `bd_${'a'.repeat(32)}`

function world(opts: { readiness?: unknown; waitMs?: number; sendAnswer?: BrowserRecordingSendAnswer; sendGate?: Promise<void>; askAnswer?: { ok: boolean; message: string } | 'throws' } = {}) {
  let observer: BrowserRecordingObserver | null = null
  const opened: string[] = []
  const surface: BrowserRecordSurface = {
    async start(o) { observer = o; return true },
    async stop() { observer = null },
    active: () => observer !== null,
  }
  let show: ReturnType<typeof createShowExample> | null = null
  const recordings = createBrowserRecordings({
    windows: { open: () => { opened.push('ordinary'); return { ok: true } }, recordWindow: (_c, host) => (host === HOST ? surface : null), openHeld: () => { opened.push('held'); return { ok: true, surface: { ...surface, needsLogin: async () => false } } } },
    userId: () => 'u-1',
    mayRecord: () => true,
    api: { send: async () => (await opts.sendGate, opts.sendAnswer ?? { kind: 'ok', draft: { made: true, note: null, draftId: DRAFT } }) },
    changed: () => {},
    settled: (companyId, outcome, startedBy) => show?.settled(companyId, outcome, startedBy),
  })
  let cards_n = 0
  const seen: Array<[string, string]> = []
  const asks: Array<[string, string]> = []
  const cards: Array<{ type: string; data: unknown }> = []
  show = createShowExample({
    readiness: async (companyId, host) => { seen.push([companyId, host]); return (opts.readiness ?? { ready: true, checkedAt: 'x' }) as BrowserReadinessView },
    askAdmins: async (companyId, host) => {
      asks.push([companyId, host])
      if (opts.askAnswer === 'throws') throw new Error('offline')
      return opts.askAnswer ?? { ok: true, message: '管理者にお願いしました。使えるようになったら、もう一度頼んでください。' }
    },
    sites: () => [HOST], recordings, newId: () => `card-${++cards_n}`, now: () => '2026-12-23T01:00:00.000Z', waitMs: opts.waitMs ?? 60_000,
  })
  const ask = (host = HOST, test: 'yes' | 'none' = 'none', signal?: AbortSignal) => show!.offer({ companyId: CO, conversationId: 'conv-1', host, test, onAppCard: p => cards.push(p as never), ...(signal ? { signal } : {}) })
  const typed = () => observer?.observe({ kind: 'action', payload: JSON.stringify({ type: 'change', inputType: 'text', label: '件名', name: 'title', value: '試験' }) })
  const sent = (id: string, method = 'POST') => observer?.observe({ kind: 'request', id, method, url: `https://${HOST}/requests`, resourceType: 'Fetch', hasBody: false })
  return { show, recordings, opened, ask, cards, seen, asks, typed, sent, close: () => observer?.ended('closed') }
}

const tick = () => new Promise(res => setTimeout(res, 5))

test('the AI\'s call waits for the member and is answered with the draft made from what they sent', async () => {
  const w = world({ readiness: { ready: false, next: { condition: 'person-read-only', who: 'admin', words: '管理者に付けてもらってください。' }, checkedAt: 'x' } })
  const answer = w.ask()
  await tick()
  // The card: the site, the test answer, what is still missing (the PC module's read of the server's answer).
  assert.equal(w.cards.length, 1)
  assert.equal(w.cards[0].type, SHOW_EXAMPLE_PART_TYPE)
  assert.deepEqual(readShowExampleCard(w.cards[0].data), {
    id: 'card-1', companyId: CO, conversationId: 'conv-1', host: HOST, test: 'none',
    lines: [{ who: 'admin', words: '管理者に付けてもらってください。' }],
    asked: '管理者にお願いしました。使えるようになったら、もう一度頼んでください。', at: '2026-12-23T01:00:00.000Z',
  })
  assert.deepEqual(w.seen, [[CO, HOST]])
  // The member shows the work from the card and sends it: the AI goes on with the draft.
  assert.equal((await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' })).ok, true)
  w.typed()
  assert.equal((await w.show.press(CO, { kind: 'stop', cardId: 'card-1' })).ok, true)
  assert.equal((await w.show.press(CO, { kind: 'send', cardId: 'card-1' })).ok, true)
  assert.equal(await answer, AI.sent(DRAFT))
})

test('dropped (the window closed), or not yet after the wait: the AI is told so; one wait at a time', async () => {
  const w = world()
  const answer = w.ask()
  await tick()
  assert.equal(await w.ask(), AI.busy)
  await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' })
  w.close()
  assert.equal(await answer, AI.dropped(0))
  // ［やめる］ before showing: answered at once.
  const no = world()
  const noAnswer = no.ask()
  await tick()
  await no.show.press(CO, { kind: 'decline', cardId: 'card-old' })
  await tick()
  assert.equal(await Promise.race([noAnswer, Promise.resolve('still waiting')]), 'still waiting')
  await no.show.press(CO, { kind: 'decline', cardId: 'card-1' })
  assert.equal(await noAnswer, AI.declined)
  // A send without a draft says so.
  const nod = world({ sendAnswer: { kind: 'ok', draft: { made: false, note: '短すぎます', draftId: null } } })
  const nodAnswer = nod.ask()
  await tick()
  await nod.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' }); nod.typed()
  await nod.show.press(CO, { kind: 'stop', cardId: 'card-1' }); await nod.show.press(CO, { kind: 'send', cardId: 'card-1' })
  assert.equal(await nodAnswer, AI.sentNoDraft)
  // Nothing within the wait: the card stays; the next ask is possible again.
  const slow = world({ waitMs: 10 })
  assert.equal(await slow.ask(), AI.waiting)
  const again = slow.ask()
  await tick()
  assert.equal(slow.cards.length, 2)
  void again
})

test('a second ask while the first reads what is missing is busy; a send of a recording no longer there never says sent', async () => {
  const w = world()
  const first = w.ask()
  assert.equal(await w.ask(), AI.busy)
  await tick()
  assert.equal(w.cards.length, 1)
  await w.show.press(CO, { kind: 'decline', cardId: 'card-1' })
  assert.equal(await first, AI.declined)
  // A card left in review after its recording was thrown away in Settings.
  await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' }); w.typed()
  await w.show.press(CO, { kind: 'stop', cardId: 'card-1' })
  await w.recordings.discard(CO)
  assert.deepEqual(await w.show.press(CO, { kind: 'send', cardId: 'card-1' }), { ok: false, message: W.gone })
})

test('stopping or closing the consultation ends its wait at once: the next ask is not busy', async () => {
  const w = world()
  const stop = new AbortController()
  const answer = w.ask(HOST, 'none', stop.signal)
  await tick()
  stop.abort()
  // At once, not after the wait's 10 minutes.
  assert.equal(await Promise.race([answer, tick().then(() => 'still waiting')]), AI.waiting)
  const next = w.ask()
  await tick()
  assert.equal(w.cards.length, 2)
  await w.show.press(CO, { kind: 'decline', cardId: 'card-2' })
  assert.equal(await next, AI.declined)
})

test('a left-over card\'s recording never answers a newer ask (only the card that started it)', async () => {
  const w = world()
  const stop1 = new AbortController()
  const first = w.ask(HOST, 'none', stop1.signal)
  await tick()
  // The first ask's consultation stopped; its card (card-1) is still on screen. A new ask draws card-2.
  stop1.abort()
  assert.equal(await first, AI.waiting)
  const stop = new AbortController()
  const second = w.ask(HOST, 'none', stop.signal)
  await tick()
  // The member uses the old card: start, show, send.
  await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' }); w.typed()
  await w.show.press(CO, { kind: 'stop', cardId: 'card-1' })
  assert.equal((await w.show.press(CO, { kind: 'send', cardId: 'card-1' })).ok, true)
  await tick()
  assert.equal(await Promise.race([second, Promise.resolve('still waiting')]), 'still waiting')
  stop.abort()
  assert.equal(await second, AI.waiting)
})

test('a card acts only on the recording it started: one from another consultation or from Settings is only said, untouched', async () => {
  for (const start of ['card-B', 'Settings']) {
    const w = world()
    if (start === 'card-B') await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-B' })
    else await w.recordings.start(CO, HOST)
    w.typed()
    const untouched = async (state: string) => {
      const before = w.recordings.view(CO)
      assert.equal(before.state, state)
      const change = { kind: 'line' as const, id: 1 }
      for (const call of [{ kind: 'stop' }, { kind: 'edit', change }, { kind: 'send' }, { kind: 'discard' }, { kind: 'start', host: HOST }]) {
        assert.deepEqual(await w.show.press(CO, { ...call, cardId: 'card-A' }), { ok: false, message: W.elsewhere }, `${start} ${state} ${call.kind}`)
      }
      // Nothing of the other's recording (its site, its lines) is shown on this card either.
      assert.deepEqual(await w.show.press(CO, { kind: 'get', cardId: 'card-A' }), { ok: true, view: { state: 'none', message: W.elsewhere, notes: [] } })
      assert.deepEqual(w.recordings.view(CO), before)
    }
    await untouched('recording')
    await w.recordings.stop(CO)
    await untouched('review')
  }
  // The card that started it goes on as before.
  const mine = world()
  await mine.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-B' }); mine.typed()
  assert.equal((await mine.show.press(CO, { kind: 'stop', cardId: 'card-B' })).ok, true)
  const sent = await mine.show.press(CO, { kind: 'send', cardId: 'card-B' })
  assert.ok(sent.ok && sent.view.state === 'none')
})

test('［やめる］ while a recording is under way ends nothing and says so; with nothing recorded it ends its own wait', async () => {
  const w = world()
  const answer = w.ask()
  await tick()
  await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' })
  assert.deepEqual(await w.show.press(CO, { kind: 'decline', cardId: 'card-1' }), { ok: false, message: W.stillRecording })
  assert.equal(w.recordings.view(CO).state, 'recording')
  assert.equal(await Promise.race([answer, tick().then(() => 'still waiting')]), 'still waiting')
  await w.show.press(CO, { kind: 'discard', cardId: 'card-1' })
  assert.equal(await answer, AI.dropped(0))
})

test('dropped after the member sent something on the site: neither the AI nor the screen says nothing was sent', async () => {
  // Trial of 2026-12-24: the shown request had reached the site, and both said 「何も送っていません」.
  const w = world()
  const answer = w.ask()
  await tick()
  await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' }); w.typed()
  w.sent('r1', 'GET'); w.sent('r2', 'OPTIONS'); w.sent('r3'); w.sent('r3') // the same request, redirected
  await w.show.press(CO, { kind: 'stop', cardId: 'card-1' })
  // A line the member deletes from the list was still sent.
  const review = w.recordings.view(CO)
  assert.ok(review.state === 'review')
  await w.show.press(CO, { kind: 'edit', cardId: 'card-1', change: { kind: 'line', id: review.lines.at(-1)!.id } })
  const r = await w.show.press(CO, { kind: 'discard', cardId: 'card-1' })
  assert.ok(r.ok && r.view.state === 'none')
  assert.deepEqual(r.view.dropped, { writes: 1 })
  assert.equal(r.view.message, '記録を捨てました。サイトでの操作は取り消されません。送る操作が1回ありました。サイトの一覧で確かめてください。')
  assert.equal(await answer, AI.dropped(1))
  for (const words of [AI.dropped(1), W.dropped(1)]) assert.match(words, /送る操作が1回ありました/)
  for (const words of [AI.dropped(0), AI.dropped(1), AI.declined, W.dropped(0), W.dropped(1), W.declined]) assert.doesNotMatch(words, /何も送(って|られて)いません|申請済み/)
})

test('discarded while its send is on the way: the screen is not told it was dropped', async () => {
  let release: () => void = () => {}
  const w = world({ sendGate: new Promise<void>(r => { release = r }) })
  await w.recordings.start(CO, HOST); w.typed()
  await w.recordings.stop(CO)
  const sending = w.recordings.send(CO)
  const r = await w.recordings.discard(CO)
  assert.ok(r.ok && r.view.state === 'none')
  assert.equal(r.view.dropped, undefined)
  release()
  await sending
})

test('thrown away while its send is in flight: the AI is told what the server answered (sent), not dropped', async () => {
  let release: () => void = () => {}
  const w = world({ sendGate: new Promise<void>(r => { release = r }) })
  const answer = w.ask()
  await tick()
  await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1' }); w.typed()
  await w.show.press(CO, { kind: 'stop', cardId: 'card-1' })
  const sending = w.show.press(CO, { kind: 'send', cardId: 'card-1' })
  await tick()
  await w.recordings.discard(CO)
  release()
  await sending
  assert.equal(await answer, AI.sent(DRAFT))
})

test('what is missing is the admins\' part: they are asked before the card is drawn, and the card says so (only a confirmed ask)', async () => {
  const admins = { ready: false, next: { condition: 'person-read-only', who: 'admin', words: '管理者に付けてもらってください。' }, checkedAt: 'x' }
  const w = world({ readiness: admins })
  void w.ask(); await tick()
  assert.deepEqual(w.asks, [[CO, HOST]])
  assert.equal(readShowExampleCard(w.cards[0].data)?.asked, '管理者にお願いしました。使えるようになったら、もう一度頼んでください。')
  // The member's own part, or one the member may do themselves (an admin): nobody is asked.
  for (const readiness of [{ ...admins, next: { ...admins.next, who: 'you' } }, { ...admins, next: { ...admins.next, canAct: true } }, { ready: true, checkedAt: 'x' }]) {
    const other = world({ readiness })
    void other.ask(); await tick()
    assert.deepEqual(other.asks, [], JSON.stringify(readiness))
    assert.equal(readShowExampleCard(other.cards[0].data)?.asked, undefined)
  }
  // Refused or no answer: the card still says who does it, and nothing claims an ask.
  for (const askAnswer of [{ ok: false, message: 'お願いできる管理者がいません。' }, 'throws' as const]) {
    const failed = world({ readiness: admins, askAnswer })
    void failed.ask(); await tick()
    const card = readShowExampleCard(failed.cards[0].data)!
    assert.equal(card.asked, undefined)
    assert.deepEqual(card.lines, [{ who: 'admin', words: '管理者に付けてもらってください。' }])
  }
})

test('only one of the member\'s own sites gets a card', async () => {
  const w = world()
  assert.equal(await w.ask('other.example.test'), AI.notASite('other.example.test'))
  assert.equal(w.cards.length, 0)
  assert.equal(w.seen.length, 0)
})

test('the presses are taken only from the window showing that consultation (or the main window)', async () => {
  const handlers = new Map<string, (event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>>()
  const ipc = { handle: (c: string, h: (event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>) => { handlers.set(c, h) }, on() {} } as unknown as IpcRegistrar
  const calls: unknown[] = []
  const mine = { sender: { id: 1 } } as unknown as IpcInvokeEvent
  registerShowExampleIpc(ipc, {
    showExample: { press: async (companyId, call) => { calls.push([companyId, call]); return { ok: true, view: { state: 'none', message: null, notes: [] } } } },
    showsConsultation: (event, companyId, conversationId) => event === mine && companyId === CO && conversationId === 'conv-1',
  })
  const press = handlers.get('browserShow:example')!
  const refused = { ok: false, message: W.failed }
  assert.deepEqual(await press({ sender: { id: 2 } } as unknown as IpcInvokeEvent, CO, 'conv-1', { kind: 'start', host: HOST, cardId: 'card-1' }), refused)
  assert.deepEqual(await press(mine, CO, 'conv-2', { kind: 'start', host: HOST, cardId: 'card-1' }), refused)
  assert.equal(calls.length, 0)
  assert.equal((await press(mine, CO, 'conv-1', { kind: 'start', host: HOST, cardId: 'card-1' }) as { ok: boolean }).ok, true)
  assert.deepEqual(calls, [[CO, { kind: 'start', host: HOST, cardId: 'card-1' }]])
  // A malformed call reaches nothing of the recording.
  const w = world()
  assert.deepEqual(await w.show.press(CO, { kind: 'start', host: '../x' }), refused)
  assert.deepEqual(await w.show.press(CO, { kind: 'start', host: HOST }), refused)
  assert.equal(w.recordings.view(CO).state, 'none')
})

test('the AI\'s ask needs the site and the test-category answer; it goes to main with the turn\'s conversation', async () => {
  assert.equal(browserSkillDraftInput({ action: 'ask_example', host: HOST }), null)
  assert.equal(browserSkillDraftInput({ action: 'ask_example', host: HOST, test: 'maybe' }), null)
  assert.deepEqual(browserSkillDraftInput({ action: 'ask_example', host: HOST, test: 'yes' }), { action: 'ask_example', host: HOST, test: 'yes' })
  const got: unknown[] = []
  const sink = () => {}
  const plans = { available: () => true, askExample: async (input: unknown) => { got.push(input); return 'ok' } } as unknown as BrowserSkillDraftPlans
  assert.equal(await createBrowserSkillDraftTool(plans, CO, { conversationId: 'conv-1', onAppCard: sink }).execute({ action: 'ask_example', host: HOST, test: 'none' }), 'ok')
  assert.deepEqual(got, [{ companyId: CO, conversationId: 'conv-1', host: HOST, test: 'none', onAppCard: sink }])
  // The consultation turn's signal reaches the wait (stopping the consultation ends it): through the turn's tools.
  const turnStop = new AbortController()
  const tools = browserInspectForTurn(
    { inspectAvailable: () => true, inspect: async () => ({ kind: 'refused', words: '' }) },
    { companyId: CO, conversationId: 'conv-1', signal: turnStop.signal, onCard: () => {}, onAppCard: sink },
    undefined,
    { available: () => true, domains: () => [HOST], browse: async () => ({ kind: 'card', runId: 'r', words: '' }) },
    { available: () => true, work: async () => ({ words: '' }) },
    plans,
  )!
  got.length = 0
  await tools.draft!.execute({ action: 'ask_example', host: HOST, test: 'yes' })
  assert.equal((got[0] as { signal?: AbortSignal }).signal, turnStop.signal)
  assert.equal(await createBrowserSkillDraftTool(plans, CO, { conversationId: 'conv-1' }).execute({ action: 'ask_example', host: HOST, test: 'none' }), BROWSER_SKILL_DRAFT_AI_WORDS.noExample)
})

test('a stored card is read back only when well-formed', () => {
  const good = { id: 'c', companyId: CO, conversationId: null, host: HOST, test: 'yes', lines: [], at: 'x' }
  assert.ok(readShowExampleCard(good))
  assert.equal(readShowExampleCard({ ...good, test: 'maybe' }), undefined)
  assert.equal(readShowExampleCard({ ...good, host: 'a/b' }), undefined)
  assert.equal(readShowExampleCard({ ...good, lines: [{ who: 'ai', words: 'x' }] }), undefined)
  // The ask's sentence is kept when it is one; an over-long or odd one is left out (the card still reads).
  assert.equal(readShowExampleCard({ ...good, asked: '管理者にお願いしました。' })?.asked, '管理者にお願いしました。')
  assert.equal(readShowExampleCard({ ...good, asked: 'x'.repeat(301) })?.asked, undefined)
  assert.equal(readShowExampleCard({ ...good, asked: 3 })?.asked, undefined)
})

test('the card offers to stop every send only when the server says it reads such a recording, and that is asked again at the press', async () => {
  const older = world()
  void older.ask()
  await tick()
  assert.equal(readShowExampleCard(older.cards[0].data)?.hold, undefined)
  const readiness: { ready: boolean; checkedAt: string; recordingFormat?: number } = { ready: true, checkedAt: 'x', recordingFormat: 3 }
  const w = world({ readiness })
  void w.ask()
  await tick()
  assert.equal(readShowExampleCard(w.cards[0].data)?.hold, true)
  // A server put back since the card was drawn: refused, and no window at all — the ordinary one would really send.
  readiness.recordingFormat = undefined
  assert.deepEqual(await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1', hold: true }), { ok: false, message: W.holdNotNow })
  assert.deepEqual(w.opened, [])
  readiness.recordingFormat = 2
  assert.equal((await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1', hold: true })).ok, false)
  assert.deepEqual(w.opened, [])
  // The newest one it takes: a later server takes this one too.
  readiness.recordingFormat = 4
  const r = await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1', hold: true })
  assert.ok(r.ok && r.view.state === 'recording' && r.view.held === true)
  assert.deepEqual(w.opened, ['held'])
  for (const kind of ['begin', 'front']) assert.deepEqual(await w.show.press(CO, { kind, cardId: 'card-2' }), { ok: false, message: W.elsewhere })
  assert.equal(await w.show.press(CO, { kind: 'start', host: HOST, cardId: 'card-1', hold: 'yes' }).then(x => x.ok), false)
})

test('a window that showed the card is told when the recording changes by itself: its own company\'s only, and none that is gone', async () => {
  const handlers: Array<(event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>> = []
  const ipc = { handle: (_c: string, h: (event: IpcInvokeEvent, ...args: unknown[]) => Promise<unknown>) => { handlers.push(h) }, on() {} } as unknown as IpcRegistrar
  const told: string[] = []
  const sender = (name: string, gone = false) => ({ sender: { id: 1, isDestroyed: () => gone, send: (channel: string, change: { companyId: string }) => told.push(`${name} ${channel} ${change.companyId}`) } }) as unknown as IpcInvokeEvent
  const cards = registerShowExampleIpc(ipc, {
    showExample: { press: async () => ({ ok: true, view: { state: 'none', message: null, notes: [] } }) },
    showsConsultation: (_e, _c, conversationId) => conversationId !== 'conv-x',
  })
  const get = { kind: 'get', cardId: 'card-1' }
  await handlers[0](sender('own'), CO, 'conv-1', get)
  await handlers[0](sender('closed', true), CO, 'conv-2', get)
  await handlers[0](sender('elsewhere'), 'co-2', 'conv-3', get)
  await handlers[0](sender('refused'), CO, 'conv-x', get)
  cards.changed(CO)
  assert.deepEqual(told, [`own browser:changed ${CO}`])
})
