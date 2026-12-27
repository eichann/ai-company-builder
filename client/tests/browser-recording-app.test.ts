/**
 * 「記録する」 in the app (electron/features/browser/recording.ts; agent-browser.md "Recording"), with a stand-in window and
 * server. The site is fictional. Guards: a recording that cannot start, or whose window closes or loses its connection,
 * is discarded (nothing kept, nothing sent); one cannot start while the AI holds the window (its debugger owner says no)
 * or without this PC allowed or the site in the policy; nothing is sent before ［送る］ and only what the person kept;
 * this PC's key rides only on the send; sign-out discards.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_RECORDING_MAIN_WORDS as W, createBrowserRecordings, createBrowserRecordingsHttp, type BrowserRecordingSendAnswer } from '../electron/features/browser/recording'
import { browserRecordingLeftWords, type BrowserRecordingObserver, type BrowserRecordSurface } from '../shared/browser-recorder'
import { BROWSER_DEVICE_HEADER } from '../../shared/core/browser-device'
import { browserRecordingProblem } from '../../shared/core/browser-recording'

const CO = 'co-1'
const HOST = 'shop.example.test'

function world(opts: { startOk?: boolean; mayRecord?: (companyId: string) => boolean; sites?: string[]; signingIn?: boolean } = {}) {
  let observer: BrowserRecordingObserver | null = null
  let stopped = 0
  const surface: BrowserRecordSurface = {
    async start(o) { if (opts.startOk === false) return false; observer = o; return true },
    async stop() { stopped++; observer = null },
    active: () => observer !== null,
    signingIn: () => opts.signingIn === true,
  }
  const sent: Array<{ companyId: string; body: unknown }> = []
  let answer: 'ok' | 'refused' | 'none' = 'ok'
  let okAnswer: BrowserRecordingSendAnswer = { kind: 'ok', draft: null }
  const changed: string[] = []
  let user: string | null = 'u-1'
  const sites = opts.sites ?? [HOST]
  const recordings = createBrowserRecordings({
    windows: {
      open: (_c, host) => (sites.includes(host) ? { ok: true } : { ok: false, message: 'not allowed' }),
      recordWindow: (_c, host) => (sites.includes(host) ? surface : null),
    },
    userId: () => user,
    mayRecord: opts.mayRecord ?? (() => true),
    api: {
      async send(companyId, body) {
        sent.push({ companyId, body: JSON.parse(JSON.stringify(body)) })
        return answer === 'ok' ? okAnswer : answer === 'refused' ? { kind: 'refused', message: 'このサイトは、いまは記録できません。' } : { kind: 'no-answer' }
      },
    },
    changed: companyId => changed.push(companyId),
  })
  const observe = (o: Parameters<BrowserRecordingObserver['observe']>[0]) => observer?.observe(o)
  const typed = (value: string) => observe({ kind: 'action', payload: JSON.stringify({ type: 'change', inputType: 'text', label: '受付終了日', name: 'end_date', value }) })
  return {
    recordings, sent, changed, observe, typed,
    end: (reason: 'closed' | 'lost' | 'sign-in') => observer?.ended(reason),
    answer: (a: typeof answer) => { answer = a },
    okWith: (a: BrowserRecordingSendAnswer) => { okAnswer = a },
    signOut: () => { user = null },
    stopped: () => stopped,
  }
}

test('a recording that cannot start is discarded: nothing kept, nothing sent, and the next start is possible', async () => {
  const w = world({ startOk: false })
  const r = await w.recordings.start(CO, HOST)
  assert.deepEqual(r, { ok: false, message: W.cannotStart })
  assert.equal(w.recordings.view(CO).state, 'none')
  assert.deepEqual(w.sent, [])
})

test('closing the window (or losing its connection) while recording discards the recording and tells the screen', async () => {
  for (const reason of ['closed', 'lost'] as const) {
    const w = world()
    assert.equal((await w.recordings.start(CO, HOST)).ok, true)
    w.typed('2026-12-03')
    w.end(reason)
    assert.deepEqual(w.recordings.view(CO), { state: 'none', message: `${reason === 'closed' ? W.closed : W.lost}${browserRecordingLeftWords(0)}`, notes: [W.recordNote], dropped: { writes: 0 } })
    assert.deepEqual(w.changed, [CO])
    // Nothing of it can be stopped, reviewed or sent any more.
    await w.recordings.stop(CO)
    await w.recordings.send(CO)
    assert.deepEqual(w.sent, [])
  }
})

test('no recording without this PC allowed, for a site the policy does not list, or while another one runs', async () => {
  // Allowed in another company only: neither kind of recording starts in this one.
  const elsewhere = world({ mayRecord: c => c === 'co-2' })
  assert.deepEqual(await elsewhere.recordings.start(CO, HOST), { ok: false, message: W.noPc })
  assert.deepEqual(await elsewhere.recordings.startHeld(CO, HOST, null), { ok: false, message: W.noPc })
  assert.equal((await elsewhere.recordings.start('co-2', HOST)).ok, true)
  assert.equal((await world().recordings.start(CO, 'other.example.test')).ok, false)
  const w = world()
  await w.recordings.start(CO, HOST)
  assert.deepEqual(await w.recordings.start(CO, HOST), { ok: false, message: W.busy })
})

test('nothing is sent before ［送る］; the person\'s deleted lines never leave; a refusal keeps it for another try', async () => {
  const w = world()
  await w.recordings.start(CO, HOST)
  w.observe({ kind: 'page', url: `https://${HOST}/orders/48213` })
  w.typed('2026-12-03')
  w.observe({ kind: 'action', payload: JSON.stringify({ type: 'click', role: 'button', label: '保存' }) })
  const stopped = await w.recordings.stop(CO)
  assert.equal(w.stopped(), 1, 'the window is no longer observed once stopped')
  assert.ok(stopped.ok && stopped.view.state === 'review')
  const lines = stopped.ok && stopped.view.state === 'review' ? stopped.view.lines : []
  assert.deepEqual(lines.map(l => `${l.kind} ${l.text}`), ['ページ /orders/{n}', '入力した 「受付終了日」 (end_date) ＝ 値1', '押した 「保存」'])
  assert.deepEqual(w.sent, [])
  w.recordings.edit(CO, { kind: "line", id: lines[1].id })
  w.answer('refused')
  const refused = await w.recordings.send(CO)
  assert.ok(refused.ok && refused.view.state === 'review' && refused.view.message?.includes('記録できません'))
  w.answer('ok')
  const done = await w.recordings.send(CO)
  assert.deepEqual(done, { ok: true, view: { state: 'none', message: W.sent, notes: [W.recordNote] } })
  assert.equal(w.sent.length, 2)
  const body = w.sent[1].body as { domain: string; content: { steps: Array<{ kind: string }> } }
  assert.equal(body.domain, HOST)
  assert.deepEqual(body.content.steps.map(s => s.kind), ['page', 'click'])
  assert.equal(JSON.stringify(body).includes('2026-12-03'), false)
  assert.equal(browserRecordingProblem(body.content, HOST), null)
})

test('sign-out discards every recording', async () => {
  const w = world()
  await w.recordings.start(CO, HOST)
  w.recordings.clear()
  assert.equal(w.recordings.view(CO).state, 'none')
  assert.equal(w.stopped(), 1)
})

test('this PC\'s key rides only on the send, with the session; nothing goes without a session', async () => {
  const seen: Request[] = []
  const http = createBrowserRecordingsHttp({
    baseUrl: () => 'https://acb.example.test', cookies: () => ['s=1'], deviceKey: () => 'v1.key',
    fetch: (async (url: string, init: RequestInit) => { seen.push(new Request(url, init)); return new Response(JSON.stringify({ success: true, data: {} }), { status: 201 }) }) as typeof fetch,
  })
  const content = { format: 1 as const, domain: HOST, steps: [{ id: 1, kind: 'page' as const, address: '/' }], hosts: [] }
  assert.deepEqual(await http.send(CO, { domain: HOST, content }), { kind: 'ok', draft: null })
  assert.equal(seen[0].headers.get(BROWSER_DEVICE_HEADER), 'v1.key')
  assert.equal(seen[0].headers.get('cookie'), 's=1')
  assert.equal(new URL(seen[0].url).pathname, `/api/companies/${CO}/browser-recordings`)
  const none = createBrowserRecordingsHttp({ baseUrl: () => 'https://acb.example.test', cookies: () => [], deviceKey: () => 'v1.key', fetch: (async () => { throw new Error('asked') }) as typeof fetch })
  assert.deepEqual(await none.send(CO, { domain: HOST, content }), { kind: 'no-answer' })
})

test('the send\'s answer says whether a Skill draft was made (agent-browser.md "A Skill\'s draft from a recording"); an older server\'s answer reads as before', async () => {
  const content = { format: 2 as const, domain: HOST, steps: [{ id: 1, kind: 'page' as const, address: '/' }], hosts: [] }
  const answerOf = async (data: unknown) => createBrowserRecordingsHttp({
    baseUrl: () => 'https://acb.example.test', cookies: () => ['s=1'], deviceKey: () => 'v1.key',
    fetch: (async () => new Response(JSON.stringify({ success: true, data }), { status: 201 })) as typeof fetch,
  }).send(CO, { domain: HOST, content })
  assert.deepEqual(await answerOf({ id: 'br_1', draftId: `bd_${'a'.repeat(32)}`, draftNote: 'できました' }), { kind: 'ok', draft: { made: true, note: 'できました', draftId: `bd_${'a'.repeat(32)}` } })
  assert.deepEqual(await answerOf({ id: 'br_1', draftId: null, draftNote: 'なし' }), { kind: 'ok', draft: { made: false, note: 'なし', draftId: null } })
  assert.deepEqual(await answerOf({ id: 'br_1', draftId: null, draftNote: 'x'.repeat(201) }), { kind: 'ok', draft: { made: false, note: null, draftId: null } })
  assert.deepEqual(await answerOf({ id: 'br_1' }), { kind: 'ok', draft: null })

  const cases: Array<[BrowserRecordingSendAnswer, string]> = [
    [{ kind: 'ok', draft: { made: true, note: 'x', draftId: `bd_${'a'.repeat(32)}` } }, W.sentWithDraft],
    // No draft: the admins' path is still said, then why (review of #889).
    [{ kind: 'ok', draft: { made: false, note: '下書きは作りませんでした（…）', draftId: null } }, '記録を送りました。管理者に「記録を送りました」と伝えてください。下書きは作りませんでした（…）'],
    [{ kind: 'ok', draft: { made: false, note: null, draftId: null } }, W.sent],
    [{ kind: 'ok', draft: null }, W.sent],
  ]
  for (const [answer, said] of cases) {
    const w = world()
    w.okWith(answer)
    await w.recordings.start(CO, HOST)
    w.typed('2026-12-03')
    await w.recordings.stop(CO)
    await w.recordings.send(CO)
    assert.equal(w.sent.length, 1)
    assert.equal((w.recordings.view(CO) as { message: string | null }).message, said)
  }
})

test('discarded or stopped while it is still starting: the window is let go once the start finishes (never left held)', async () => {
  for (const press of ['discard', 'stop'] as const) {
    let release: (ok: boolean) => void = () => {}
    let held = false
    const surface: BrowserRecordSurface = {
      start: () => new Promise<boolean>(resolve => { release = ok => { held = ok; resolve(ok) } }),
      async stop() { held = false },
      active: () => held,
    }
    const recordings = createBrowserRecordings({
      windows: { open: () => ({ ok: true }), recordWindow: () => surface },
      userId: () => 'u-1', mayRecord: () => true, api: { send: async () => ({ kind: 'ok', draft: null }) }, changed: () => {},
    })
    const starting = recordings.start(CO, HOST)
    await (press === 'discard' ? recordings.discard(CO) : recordings.stop(CO))
    release(true)
    assert.equal((await starting).ok, false)
    assert.equal(held, false, `${press}: the window is no longer held by a recording`)
    assert.equal(recordings.view(CO).state, 'none')
  }
})


test('the review screen says names may appear and how to hide them; a word is hidden everywhere and a host removed before sending', async () => {
  const w = world()
  await w.recordings.start(CO, HOST)
  w.observe({ kind: 'page', url: `https://${HOST}/customers/tanaka` })
  w.observe({ kind: 'request', id: 'h', method: 'GET', url: 'https://cdn.example-assets.test/a.js', resourceType: 'Script', hasBody: false })
  const stopped = await w.recordings.stop(CO)
  assert.ok(stopped.ok && stopped.view.state === 'review')
  const view = stopped.ok && stopped.view.state === 'review' ? stopped.view : null
  assert.equal(view?.notes[0], W.namesWarning)
  assert.deepEqual(view?.words.map(x => x.word), ['customers', 'tanaka'])
  assert.deepEqual(view?.hosts, [{ host: 'cdn.example-assets.test', loaded: false }])
  w.recordings.edit(CO, { kind: 'word', word: 'tanaka' })
  w.recordings.edit(CO, { kind: 'host', host: 'cdn.example-assets.test' })
  await w.recordings.send(CO)
  const sent = JSON.stringify(w.sent[0].body)
  assert.equal(sent.includes('tanaka'), false)
  assert.equal(sent.includes('example-assets'), false)
})

test('a company account screen (「ログインの時に移る先」): no recording starts there, and one reaching it is discarded with words that say why', async () => {
  const on = world({ signingIn: true })
  assert.deepEqual(await on.recordings.start(CO, HOST), { ok: false, message: W.signingIn })
  assert.equal(on.recordings.view(CO).state, 'none')
  const w = world()
  assert.equal((await w.recordings.start(CO, HOST)).ok, true)
  w.typed('2026-12-03')
  w.end('sign-in')
  assert.deepEqual(w.recordings.view(CO), { state: 'none', message: `${W.signIn}${browserRecordingLeftWords(0)}`, notes: [W.recordNote], dropped: { writes: 0 } })
  await w.recordings.send(CO)
  assert.deepEqual(w.sent, [])
})

// ── 「送る前に止める」: a window that holds every send (electron/browser-send-hold.ts) ──

function heldWorld(opts: { login?: boolean; startOk?: boolean; lookFails?: boolean; notOpened?: boolean } = {}) {
  let observer: BrowserRecordingObserver | null = null
  let closed: () => void = () => {}
  const log: string[] = []
  const sent: unknown[] = []
  const changed: string[] = []
  const recordings = createBrowserRecordings({
    windows: {
      open: () => { log.push('ordinary window'); return { ok: true } }, recordWindow: () => null,
      openHeld: (_c, _h, onClosed) => {
        closed = onClosed
        return { ok: true, surface: {
          async start(o) { log.push('hold'); if (opts.startOk === false) return false; observer = o; return true },
          // The sends still waiting are stopped as it stops, and told then.
          async stop() { log.push('stop'); observer?.observe({ kind: 'held', method: 'POST', url: `https://${HOST}/requests`, nth: 1, stopped: true }); observer = null },
          active: () => observer !== null,
          async needsLogin() { if (opts.lookFails) throw new Error('gone'); return opts.login === true },
          front: () => log.push('front'),
          notOpened: () => opts.notOpened === true,
        } }
      },
    },
    userId: () => 'u-1', mayRecord: () => true, changed: c => changed.push(c),
    api: { send: async (_c, body) => { sent.push(JSON.parse(JSON.stringify(body))); return { kind: 'ok', draft: null } } },
  })
  return { recordings, log, sent, changed, end: (reason: 'closed' | 'lost' | 'sign-in') => observer?.ended(reason), observe: (o: Parameters<BrowserRecordingObserver['observe']>[0]) => observer?.observe(o), socketRefused: () => observer?.socketRefused?.(), close: () => closed() }
}

test('held: a page asking for a login waits for the person, saying nothing is stopped yet; one logged in is held at once', async () => {
  const w = heldWorld({ login: true })
  assert.deepEqual(await w.recordings.startHeld(CO, HOST, null), { ok: true, view: { state: 'opened', host: HOST, notes: [W.opened] } })
  assert.deepEqual(w.log, [])
  const begun = await w.recordings.begin(CO)
  assert.ok(begun.ok && begun.view.state === 'recording' && begun.view.held === true)
  assert.equal((await heldWorld({ lookFails: true }).recordings.startHeld(CO, HOST, null) as { view: { state: string } }).view.state, 'opened', 'not known is asked')
  const now = await heldWorld().recordings.startHeld(CO, HOST, null)
  assert.ok(now.ok && now.view.state === 'recording' && now.view.held === true)
})

test('held: when it cannot be shown to hold, nothing starts and the person is told; never the ordinary window instead', async () => {
  for (const login of [false, true]) {
    const w = heldWorld({ startOk: false, login })
    const r = login ? (await w.recordings.startHeld(CO, HOST, null), await w.recordings.begin(CO)) : await w.recordings.startHeld(CO, HOST, null)
    assert.deepEqual(r, { ok: false, message: W.cannotHold })
    assert.equal(w.recordings.view(CO).state, 'none')
    assert.deepEqual(w.log, ['hold', 'stop'])
  }
  // The page only did not open: said as that, not as a site this cannot be used on.
  assert.deepEqual(await heldWorld({ startOk: false, notOpened: true }).recordings.startHeld(CO, HOST, null), { ok: false, message: W.notOpened })
})

test('held: a send still waiting at ［見せ終わった］ is in the recording as stopped, and counts as nothing sent', async () => {
  const w = heldWorld()
  await w.recordings.startHeld(CO, HOST, null)
  w.observe({ kind: 'request', id: 'a', method: 'POST', url: `https://${HOST}/requests`, resourceType: 'Fetch', hasBody: false })
  await w.recordings.stop(CO)
  await w.recordings.send(CO)
  const content = (w.sent[0] as { content: { format: number; steps: Array<{ held?: boolean }> } }).content
  assert.equal(content.format, 3)
  assert.deepEqual(content.steps.map(s => s.held), [true])
  const dropped = heldWorld()
  await dropped.recordings.startHeld(CO, HOST, null)
  dropped.observe({ kind: 'request', id: 'a', method: 'POST', url: `https://${HOST}/requests`, resourceType: 'Fetch', hasBody: false })
  await dropped.recordings.stop(CO)
  const r = await dropped.recordings.discard(CO)
  assert.ok(r.ok && r.view.state === 'none' && r.view.dropped?.writes === 0)
})

test('held: the window closed before ［見せ始める］ ends it, and the late press says so', async () => {
  const w = heldWorld({ login: true })
  await w.recordings.startHeld(CO, HOST, null)
  w.close()
  assert.deepEqual(w.changed, [CO])
  for (const r of [await w.recordings.begin(CO), w.recordings.front(CO)]) assert.ok(!r.ok && r.message.startsWith(W.closed))
  assert.deepEqual(w.log, ['stop'])
})

test('held: however it ends — its window gone, the connection lost, stopped, dropped, signed out — the screens are told at once', async () => {
  const ends: Array<[string, (w: ReturnType<typeof heldWorld>) => unknown]> = [
    ['closed', w => w.end('closed')], ['lost', w => w.end('lost')], ['stopped', w => { w.observe({ kind: 'page', url: `https://${HOST}/` }); return w.recordings.stop(CO) }],
    ['dropped', w => w.recordings.discard(CO)], ['signed out', w => w.recordings.clear()],
  ]
  for (const [what, end] of ends) {
    const w = heldWorld()
    await w.recordings.startHeld(CO, HOST, null)
    await end(w)
    assert.deepEqual(w.changed, [CO], what)
    const v = w.recordings.view(CO)
    assert.equal(v.state === 'recording' && v.held, false, what)
  }
})

test('held: a page refused a connection kept open goes on being shown, and the card is told at once why it may stand still', async () => {
  const w = heldWorld()
  await w.recordings.startHeld(CO, HOST, null)
  assert.equal(w.recordings.view(CO).notes.includes(W.socketRefused), false)
  w.socketRefused()
  assert.deepEqual(w.changed, [CO])
  const v = w.recordings.view(CO)
  assert.deepEqual([v.state, v.notes.includes(W.socketRefused)], ['recording', true])
  assert.deepEqual(w.log, ['hold'])
})
