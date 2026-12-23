// A write the person sends from ACB (`confirm: person`; browser design 12-22 §2, PressLife.tla) as the app sends it: the
// held write registered for the person's press, the card's rows, nothing permitted before the server took the press, the
// permit naming the press with the fingerprint made again from the write held now, and the run stopped when a pressed
// write's permit answer is lost.
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { BROWSER_WORK_CARD_WORDS as CW, pressCardItems, pressMoneyText, readHeldWrite, type HeldBody, type HeldPageWrite, type WorkFrame } from '../shared/browser-frame-writes'
import { browserHeldWriteFingerprint } from '../../shared/core/browser-press'
import { browserPromiseState } from '../../shared/core/browser-run-promise'
import { createFrameWriter, type FrameWritesApi, type PressAsk, type WriterPress } from '../electron/features/browser/frame-writes'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { BrowserWriteSteps } from '../shared/browser-runner'
import { readBrowserWriteView, type BrowserWriteView } from '../shared/browser-line-writes'
import { readBrowserCard } from '../shared/browser-inspection'

const HOST = 'kounyu.example.test'
const FORM = 'application/x-www-form-urlencoded'
const sha = (d: Uint8Array) => createHash('sha256').update(d).digest('hex')
const digest = (v: string) => `hmac:${createHash('sha256').update(`k\0${v}`).digest('hex')}`
const text = (t: string): HeldBody => ({ kind: 'text', text: t })

/** The order target: 品名 bound to the person's value, 単価 and 備考 shown (AI-entered), 単価 an amount in yen. */
const ORDER: WorkFrame = {
  frame: 1, method: 'POST', path: '/orders/submit', query: null, fields: {}, max: 2, left: 2,
  body: ['item', 'price', 'note'], bind: { item: '品名' }, confirm: 'person', show: { price: '単価', note: '備考' }, money: ['price'], button: '注文する',
}

function held(sent: string[], body: string, onReady?: () => void): HeldPageWrite & { body: HeldBody } {
  const h: HeldPageWrite & { body: HeldBody } = {
    method: 'POST', url: `https://${HOST}/orders/submit`, contentType: FORM, body: text(body),
    async send(steps: BrowserWriteSteps) {
      onReady?.()
      if (!(await steps.ready())) return { sent: false, stage: 'ready' }
      if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
      sent.push(h.body.kind === 'text' ? h.body.text : '')
      return { sent: true, answer: { status: 201, body: '{"id":"P-1"}', headers: [], bytes: new TextEncoder().encode('{"id":"P-1"}') } }
    },
  }
  return h
}

function world(o: { press?: WriterPress | null; permit?: () => BrowserLinesAnswer; frames?: WorkFrame[]; noPromise?: boolean } = {}) {
  const permits: Array<{ press?: { seq: number; fingerprint: string } }> = []
  const api: FrameWritesApi = {
    async framePermit(_c, _r, body) {
      permits.push(body)
      return o.permit ? o.permit() : { kind: 'ok', value: { write: permits.length, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } }
    },
    async frameReport() { return { kind: 'ok', value: {} } },
  }
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'b'.repeat(32)}`, host: HOST, frames: (o.frames ?? [ORDER]).map(f => ({ ...f })), api, going: () => true, stepsSoFar: () => 0,
    promise: () => (o.noPromise ? null : {
      state: () => browserPromiseState({ values: [{ digest: digest('コピー用紙'), source: 'person' }], binds: [{ frame: 1, field: 'item', digest: digest('コピー用紙') }], decisions: [] }, []),
      digest, ask: async () => 'denied',
    }),
    ...(o.press !== undefined ? { press: () => o.press ?? null } : {}),
  })
  return { writer, permits }
}

const BODY = 'item=%E3%82%B3%E3%83%94%E3%83%BC%E7%94%A8%E7%B4%99&price=12000&note=&_token=csrf'

test('the card shows each row as the page holds it: the person\'s value, the AI-entered ones marked, an amount in yen grouped (the value sent unchanged)', () => {
  const shape = readHeldWrite({ method: 'POST', url: `https://${HOST}/orders/submit`, host: HOST, contentType: FORM, body: text(BODY) })
  if (!shape.ok) throw new Error(shape.problem)
  // What changes first: the amount, then the values the person did not give, then the person's own.
  assert.deepEqual(pressCardItems(ORDER, shape.shape), [
    { label: '単価', value: '12,000 円', byAi: true },
    { label: '備考', value: CW.pressEmpty, byAi: true },
    { label: '品名', value: 'コピー用紙', byAi: false },
  ])
  // Grouped as digits, never through a float; anything not a whole number as sent.
  assert.equal(pressMoneyText('123456789012345678'), '123,456,789,012,345,678 円')
  assert.equal(pressMoneyText('0012'), '12 円')
  assert.equal(pressMoneyText('12.5'), '12.5')
  assert.equal(pressMoneyText('1,200'), '1,200')
})

test('no permit before the person\'s press: ［やめる］ sends nothing and asks no permit; the card has the target\'s own button words', async () => {
  const asked: PressAsk[] = []
  const sent: string[] = []
  const { writer, permits } = world({ press: { sha256Hex: sha, ask: async (q) => { asked.push(q); return { kind: 'denied' } } } })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.equal(asked.length, 1)
  assert.equal(asked[0].verb, '注文する')
  assert.deepEqual([permits.length, sent.length], [0, 0])
  assert.deepEqual(writer.records().map(r => [r.outcome, r.why]), [['refused', 'not-pressed']])
})

test('an app without the press refuses the write (never sends it unpressed)', async () => {
  const sent: string[] = []
  const { writer, permits } = world({ press: null })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.deepEqual([permits.length, sent.length], [0, 0])
  assert.deepEqual(writer.records().map(r => r.why), ['no-permit'])
})

test('without the run\'s promise (nothing checked that every field is explained) the write is refused before any card', async () => {
  let asks = 0
  const sent: string[] = []
  const { writer, permits } = world({ noPromise: true, press: { sha256Hex: sha, ask: async () => { asks++; return { kind: 'pressed', seq: 1 } } } })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.deepEqual([asks, permits.length, sent.length], [0, 0, 0])
})

test('a value the card cannot show as sent (nested JSON, a character that hides or turns text) is refused, never pressed; an open address part is shown', async () => {
  const shapeOf = (body: string, type = FORM, path = '/orders/submit') => {
    const r = readHeldWrite({ method: 'POST', url: `https://${HOST}${path}`, host: HOST, contentType: type, body: text(body) })
    if (!r.ok) throw new Error(r.problem)
    return r.shape
  }
  assert.equal(pressCardItems(ORDER, shapeOf('{"item":"コピー用紙","price":{"amount":1}}', 'application/json')), null)
  assert.equal(pressCardItems(ORDER, shapeOf(`item=x&price=${encodeURIComponent('\u202e0021')}`)), null)
  assert.equal(pressCardItems(ORDER, shapeOf(`item=x&note=${encodeURIComponent('a\u200bb')}`)), null)
  assert.deepEqual(pressCardItems(ORDER, shapeOf(`item=x&note=${encodeURIComponent('1行目\n2行目')}`))?.[0], { label: '備考', value: '1行目\n2行目', byAi: true })
  const open = { ...ORDER, path: '/orders/{n}/submit' }
  assert.deepEqual(pressCardItems(open, shapeOf('item=x', FORM, '/orders/42/submit'))?.[0], { label: CW.pressTarget, value: '42', byAi: true })
  let asks = 0
  const sent: string[] = []
  const { writer } = world({ press: { sha256Hex: sha, ask: async () => { asks++; return { kind: 'pressed', seq: 1 } } } })
  assert.equal((await writer.hold(held(sent, `${BODY.replace('price=12000', `price=${encodeURIComponent('\u202e0021')}`)}`))).kind, 'fail')
  assert.deepEqual([asks, sent.length], [0, 0])
})

test('pressed: the permit names the press and the fingerprint of the very write held — made again, never reused', async () => {
  const asked: PressAsk[] = []
  const sent: string[] = []
  const { writer, permits } = world({ press: { sha256Hex: sha, ask: async (q) => { asked.push(q); return { kind: 'pressed', seq: 7 } } } })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fulfill')
  const fp = browserHeldWriteFingerprint({ method: 'POST', address: '/orders/submit', contentType: FORM, body: new TextEncoder().encode(BODY) }, sha)
  assert.equal(asked[0].fingerprint, fp)
  assert.deepEqual(permits.map(p => p.press), [{ seq: 7, fingerprint: fp }])
  assert.deepEqual(sent, [BODY])

  // The held write changed after the card was made: its fingerprint no longer matches, so no permit is asked, nothing sent.
  const sent2: string[] = []
  const w2 = world({ press: { sha256Hex: sha, ask: async () => ({ kind: 'pressed', seq: 8 }) } })
  const h = held(sent2, BODY, () => { h.body = text(BODY.replace('12000', '99000')) })
  assert.equal((await w2.writer.hold(h)).kind, 'fail')
  assert.deepEqual([w2.permits.length, sent2.length], [0, 0])
})

test('a pressed write whose permit answer was lost stops the run: nothing more is sent, never a second press', async () => {
  let asks = 0
  const sent: string[] = []
  const { writer, permits } = world({ press: { sha256Hex: sha, ask: async () => { asks++; return { kind: 'pressed', seq: asks } } }, permit: () => ({ kind: 'no-answer' }) })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.equal(writer.locked(), true)
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.deepEqual([asks, permits.length, sent.length], [1, 1, 0])
})

test('a field the card cannot explain is refused before any card (an older server\'s frame without show: every shown field is unexplained)', async () => {
  let asks = 0
  const sent: string[] = []
  const press: WriterPress = { sha256Hex: sha, ask: async () => { asks++; return { kind: 'pressed', seq: 1 } } }
  const old = { ...ORDER }
  delete old.show
  delete old.money
  const { writer, permits } = world({ press, frames: [old] })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.deepEqual([asks, permits.length, sent.length], [0, 0, 0])
  assert.deepEqual(writer.records().map(r => r.why), ['outside-promise'])
})

test('the renderer keeps the press main sends (else the card never shows ［申請する］); a press off its shape is left off', () => {
  const press = { seq: 7, line: 'POST /orders/submit', verb: '注文する', items: [{ label: '単価', value: '12,000 円', byAi: true }] }
  const view: BrowserWriteView = { title: 't', siteLabel: HOST, phase: 'running', values: [], sentences: [], card: null, readAt: null, contentHash: null, message: null, result: null, press }
  assert.deepEqual(readBrowserWriteView(JSON.parse(JSON.stringify(view)), readBrowserCard)?.press, press)
  // What main makes is kept as it is: a write with every part fixed (no rows), a long reason the AI entered (never cut).
  for (const good of [{ ...press, items: [] }, { ...press, items: [{ label: '理由', value: 'あ'.repeat(5000), byAi: true }] }]) {
    assert.deepEqual(readBrowserWriteView(JSON.parse(JSON.stringify({ ...view, press: good })), readBrowserCard)?.press, good)
  }
  for (const bad of [{ ...press, seq: 0 }, { ...press, verb: '' }, { ...press, items: 'x' }, { ...press, items: [{ label: 'x', value: 1, byAi: true }] }]) {
    const got = readBrowserWriteView(JSON.parse(JSON.stringify({ ...view, press: bad })), readBrowserCard)
    assert.ok(got, 'the card itself still shows')
    assert.equal(got.press, undefined)
  }
})
