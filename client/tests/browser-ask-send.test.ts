/**
 * A send a one-off plan did not name, put before the person (`ask_send`: shared/browser-work-tried.ts, frame-writes.ts
 * `askSend`). The site is fictional. Guards, each failing its test when removed:
 * - the page's own send never brings a card by itself, and `ask_send` alone sends nothing;
 * - the target is what the app saw, never the operator's words; only one the app refused for fitting no target;
 * - it goes once, only with the person's press of the write held then, whose every field was on the card;
 * - its card says it was not planned, shows the address, claims no action, and never rows of what was sent before;
 * - ［やめる］ holds for the rest of the run; an app or server without the way keeps today's refusal.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { BROWSER_WORK_CARD_WORDS as CW, parseWorkAnswer, type HeldPageWrite, type WorkFrame } from '../shared/browser-frame-writes'
import { ASK_SEND_MAX, askSendMaterial } from '../shared/browser-work-tried'
import { browserPromiseState } from '../../shared/core/browser-run-promise'
import type { BrowserFrameRequest } from '../../shared/core/browser-frame-match'
import { createFrameWriter, type PressAsk } from '../electron/features/browser/frame-writes'

const HOST = 'shinsei.example.test'
const PLANNED: WorkFrame = { frame: 1, method: 'POST', path: '/api/check', query: null, fields: {}, max: 1, left: 1 }
const added = (n: number, r: BrowserFrameRequest): WorkFrame => ({ frame: n, method: r.method as WorkFrame['method'], path: r.path, query: null, fields: { ...r.fields }, max: 1, left: 1, confirm: 'person', showAll: true })

function world(o: { frames?: WorkFrame[]; answer?: 'pressed' | 'denied'; server?: (r: BrowserFrameRequest, n: number) => WorkFrame | null; old?: true } = {}) {
  const sent: string[] = []
  const cards: PressAsk[] = []
  const asked: BrowserFrameRequest[] = []
  const permits: Array<{ frame: number; press?: unknown }> = []
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'b'.repeat(32)}`, host: HOST, frames: (o.frames ?? [PLANNED]).map(f => ({ ...f })), going: () => true, stopped: () => false, stepsSoFar: () => 0,
    api: {
      async framePermit(_c, _r, body) { permits.push(body); return { kind: 'ok', value: { write: permits.length, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } } },
      async frameReport() { return { kind: 'ok', value: {} } },
    },
    promise: () => ({ state: () => browserPromiseState({ values: [], binds: [], decisions: [] }, []), digest: v => `hmac:${createHash('sha256').update(v).digest('hex')}`, ask: async () => 'denied' }),
    press: () => ({ sha256Hex: d => createHash('sha256').update(d).digest('hex'), ask: async (q) => { cards.push(q); return (o.answer ?? 'pressed') === 'pressed' ? { kind: 'pressed', seq: cards.length } : { kind: 'denied' } } }),
    ...(o.old ? {} : { addFrame: async (r: BrowserFrameRequest) => { asked.push(r); return (o.server ?? ((q, n) => added(n, q)))(r, asked.length + 1) } }),
  })
  const send = (path: string, body = '{"kenmei":"見本の件","kingaku":"1200"}', over: Partial<HeldPageWrite> = {}) => writer.hold({
    method: 'POST', url: `https://${HOST}${path}`, contentType: 'application/json', body: { kind: 'text', text: body },
    page: { headings: async () => new Map(), behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => null, words: async () => null },
    async send(steps) {
      if (!(await steps.ready())) return { sent: false, stage: 'ready' }
      if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
      sent.push(path)
      return { sent: true, answer: { status: 200, body: '{"ok":true}', headers: [], bytes: new Uint8Array() } }
    }, ...over,
  } as HeldPageWrite)
  return { writer, send, sent, cards, asked, permits }
}

test('a send the plan did not name: refused, asked for by its number, and on the next press the person sees all of it and sends it once', async () => {
  const w = world()
  assert.equal((await w.send('/api/submit')).kind, 'fail')
  assert.deepEqual([w.writer.askable(), w.cards.length], [[1], 0], 'the page\'s own send brings no card')
  assert.equal(await w.writer.askSend(1), true)
  assert.deepEqual(w.asked, [{ method: 'POST', path: '/api/submit', fields: {} }])
  assert.deepEqual([w.sent, w.permits.length, w.cards.length], [[], 0, 0], 'asking sends nothing')
  assert.equal((await w.send('/api/submit')).kind, 'fulfill')
  assert.deepEqual(w.cards[0].items.map(i => i.value).sort(), ['1200', '見本の件'])
  assert.deepEqual(w.sent, ['/api/submit'])
  assert.ok(w.permits[0].press, 'the permit names the press')
  // Sent once: another try is refused, and cannot be asked for again.
  assert.equal((await w.send('/api/submit')).kind, 'fail')
  assert.deepEqual([w.sent.length, w.writer.askable()], [1, []])
})

test('its card says it was not planned and claims no action; a planned one keeps the target\'s words', async () => {
  const w = world()
  await w.send('/api/submit')
  await w.writer.askSend(1)
  await w.send('/api/submit')
  const c = w.cards[0]
  assert.deepEqual([c.unplanned, c.verb, c.does, c.address], [true, '送る', '送る', '/api/submit'])
  assert.equal(w.writer.records().at(-1)!.outcome, 'done')
})

test('a send the plan did not name with nothing to show: said so with where it goes, never the values sent before it', async () => {
  const before: WorkFrame = { frame: 1, method: 'POST', path: '/api/check', query: null, fields: {}, max: 1, left: 1, confirm: 'person', showAll: true }
  for (const body of ['', '{}', '{"password":"mihon"}']) {
    const w = world({ frames: [before] })
    await w.send('/api/check')
    await w.send('/api/requests/41/cancel', body)
    assert.equal(await w.writer.askSend(2), true)
    await w.send('/api/requests/41/cancel', body)
    const c = w.cards[1]
    assert.equal(c.items[0].label, CW.pressNoFields, body)
    assert.ok(!c.items.some(i => i.value === '見本の件' || i.label.startsWith(CW.pressBeforeTitle)), body)
    assert.equal(c.address, '/api/requests/41/cancel')
    assert.deepEqual(w.sent.at(-1), '/api/requests/41/cancel')
  }
})

test('［やめる］ sends nothing, and holds for the rest of the run: the page trying again brings no card, and it is not asked for again', async () => {
  const w = world({ answer: 'denied' })
  await w.send('/api/submit')
  await w.writer.askSend(1)
  assert.equal((await w.send('/api/submit')).kind, 'fail')
  assert.equal((await w.send('/api/submit')).kind, 'fail')
  assert.deepEqual([w.cards.length, w.sent, w.writer.askable()], [1, [], []])
  assert.equal(await w.writer.askSend(1), false)
})

test('only a send refused for fitting no target can be asked for: not one used up, unreadable, with a query, of another host, or a number of none', async () => {
  const w = world()
  await w.send('/api/check')
  await w.send('/api/check')
  await w.send('/api/submit?force=1')
  await w.send('/api/submit', '', { body: { kind: 'unreadable' } })
  await w.send('/api/submit', '{}', { url: 'https://elsewhere.test/api/submit' })
  assert.deepEqual(w.writer.records().map(r => r.why), [null, 'used-up', 'outside-frames', 'unreadable', 'other-host'])
  assert.deepEqual(w.writer.askable(), [])
  for (const n of [0, 1, 2, 3, 4, 5, 6, -1, 1.5]) assert.equal(await w.writer.askSend(n), false, String(n))
  assert.deepEqual([w.asked, w.sent], [[], ['/api/check']])
})

test('a target the server answers otherwise than asked is not used: one that would go without the person, for more than once, or to somewhere else', async () => {
  const off: Array<(r: BrowserFrameRequest, n: number) => WorkFrame | null> = [
    () => null, (r, n) => ({ ...added(n, r), confirm: undefined }), (r, n) => ({ ...added(n, r), showAll: undefined }), (r, n) => ({ ...added(n, r), left: 3, max: 3 }),
    (r, n) => ({ ...added(n, r), path: '/api/other' }), r => added(1, r),
  ]
  for (const server of off) {
    const w = world({ server })
    await w.send('/api/submit')
    assert.equal(await w.writer.askSend(1), false)
    assert.equal((await w.send('/api/submit')).kind, 'fail')
    assert.deepEqual([w.cards.length, w.sent], [0, []])
  }
})

test('an app whose run takes no more targets says nothing of it, and one work asks at most so often', async () => {
  const old = world({ old: true })
  await old.send('/api/submit')
  assert.deepEqual([old.writer.askable(), await old.writer.askSend(1)], [[], false])
  assert.equal(askSendMaterial([]), null)
  const w = world()
  for (let i = 1; i <= ASK_SEND_MAX + 1; i++) await w.send(`/api/part-${i}`)
  for (let i = 1; i <= ASK_SEND_MAX; i++) assert.equal(await w.writer.askSend(i), true)
  assert.equal(await w.writer.askSend(ASK_SEND_MAX + 1), false)
})

test('the operator names a number and nothing else, and only in the work', () => {
  const read = (v: unknown, phase: 'work' | 'preview' = 'work') => parseWorkAnswer(JSON.stringify(v), { snapshot: { elements: [] } as never, items: 0, phase, adhoc: true, domain: HOST })
  assert.deepEqual(read({ do: 'ask_send', write: 2 }), { answer: { do: 'ask_send', write: 2 } })
  for (const v of [{ do: 'ask_send' }, { do: 'ask_send', write: '2' }, { do: 'ask_send', write: 2, path: '/api/other' }]) assert.ok('problem' in read(v), JSON.stringify(v))
  assert.ok('problem' in read({ do: 'ask_send', write: 2 }, 'preview'))
})
