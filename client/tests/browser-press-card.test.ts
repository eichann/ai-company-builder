// A write the person sends from ACB (`confirm: person`; browser design 12-22 §2, PressLife.tla) as the app sends it: the
// held write registered for the person's press, the card's rows, nothing permitted before the server took the press, the
// permit naming the press with the fingerprint made again from the write held now, and the run stopped when a pressed
// write's permit answer is lost.
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { BROWSER_WORK_CARD_WORDS as CW, pressCardItems, pressMoneyText, readHeldWrite, workRefusedWords, type HeldBody, type HeldPageWrite, type WorkFrame } from '../shared/browser-frame-writes'
import { browserHeldWriteFingerprint } from '../../shared/core/browser-press'
import { browserPromiseState } from '../../shared/core/browser-run-promise'
import { createFrameWriter, type FrameWritesApi, type PressAsk, type WriterPress } from '../electron/features/browser/frame-writes'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { BrowserWriteSteps } from '../shared/browser-runner'
import { readBrowserWriteView, type BrowserWriteView } from '../shared/browser-line-writes'
import { readBrowserCard } from '../shared/browser-inspection'
import { ATTACH_NONE_LINE } from '../shared/browser-attach'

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

function world(o: { list?: true; press?: WriterPress | null; permit?: () => BrowserLinesAnswer; frames?: WorkFrame[]; noPromise?: boolean; going?: () => boolean; asks?: string[][]; known?: ReadonlyArray<{ label: string; value: string }> } = {}) {
  const permits: Array<{ press?: { seq: number; fingerprint: string } }> = []
  const api: FrameWritesApi = {
    async framePermit(_c, _r, body) {
      permits.push(body)
      return o.permit ? o.permit() : { kind: 'ok', value: { write: permits.length, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } }
    },
    async frameReport() { return { kind: 'ok', value: {} } },
  }
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'b'.repeat(32)}`, host: HOST, frames: (o.frames ?? [ORDER]).map(f => ({ ...f })), api, going: o.going ?? (() => true), stopped: () => false, ...(o.known ? { known: o.known } : {}), stepsSoFar: () => 0,
    promise: () => (o.noPromise ? null : {
      state: () => browserPromiseState({ values: [{ digest: digest('コピー用紙'), source: 'person' }], binds: [{ frame: 1, field: 'item', digest: digest('コピー用紙') }], decisions: [] }, []),
      digest, ask: async (q) => { o.asks?.push(q.items); return 'denied' },
    }),
    ...(o.press !== undefined ? { press: () => o.press ?? null } : {}),
    ...(o.list ? { application: () => ({ let: async () => ({ id: `bq_${'1'.repeat(32)}`, part: 'whole' as const }) }) as never } : {}),
  })
  return { writer, permits }
}

const BODY = 'item=%E3%82%B3%E3%83%94%E3%83%BC%E7%94%A8%E7%B4%99&price=12000&note=&_token=csrf'

test('the card shows each row as the page holds it: the person\'s value, the AI-entered ones marked, an amount in yen grouped (the value sent unchanged)', () => {
  const shape = readHeldWrite({ method: 'POST', url: `https://${HOST}/orders/submit`, host: HOST, contentType: FORM, body: text(BODY) })
  if (!shape.ok) throw new Error(shape.problem)
  // What changes first: the amount, then the values the person did not give, then the person's own.
  assert.deepEqual(pressCardItems(ORDER, shape.shape), [
    { label: '単価', value: '12,000 円', byAi: true, money: true, sent: '12000' },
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

test('a permit refused because this record was already sent is told as that, not as a missing permit', async () => {
  const sent: string[] = []
  const { writer } = world({ press: { sha256Hex: sha, ask: async () => ({ kind: 'pressed', seq: 1 }) }, permit: () => ({ kind: 'refused', code: 'BROWSER_ALREADY_SENT' }) })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.equal(sent.length, 0)
  assert.deepEqual(writer.records().map(r => r.why), ['sent-before'])
})

test('a permit refused because the send belongs to a step is told as that', async () => {
  const sent: string[] = []
  const { writer } = world({ press: { sha256Hex: sha, ask: async () => ({ kind: 'pressed', seq: 1 }) }, permit: () => ({ kind: 'refused', code: 'BROWSER_SKILL_STEP_ONLY' }) })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.deepEqual(writer.records().map(r => r.why), ['step-only'])
})

test('a start refused because the Skill belongs to a step says to begin from the step', () => {
  assert.match(workRefusedWords({ kind: 'refused', code: 'BROWSER_SKILL_STEP_ONLY' }, 0), /その仕事の画面で手順を始めてから/)
})

test('without the run\'s promise (nothing checked that every field is explained) the write is refused before any card', async () => {
  let asks = 0
  const sent: string[] = []
  const { writer, permits } = world({ noPromise: true, press: { sha256Hex: sha, ask: async () => { asks++; return { kind: 'pressed', seq: 1 } } } })
  assert.equal((await writer.hold(held(sent, BODY))).kind, 'fail')
  assert.deepEqual([asks, permits.length, sent.length], [0, 0, 0])
})

test('a value the card cannot show as sent (a character that hides or turns text) is refused, never pressed; an open address part is shown', async () => {
  const shapeOf = (body: string, type = FORM, path = '/orders/submit') => {
    const r = readHeldWrite({ method: 'POST', url: `https://${HOST}${path}`, host: HOST, contentType: type, body: text(body) })
    if (!r.ok) throw new Error(r.problem)
    return r.shape
  }
  // A list or an object of a JSON body is shown as its text, a password inside it left out; the same text rule holds in it.
  const nested = (note: unknown) => pressCardItems({ ...ORDER, show: { note: '申請者' }, money: undefined }, shapeOf(JSON.stringify({ item: 'x', note }), 'application/json'))
  assert.deepEqual(nested({ name: '山田', password: 'himitsu-1' })?.[0], { label: '申請者', value: `{"name":"山田","password":"${CW.pressSecret}"}`, byAi: true })
  assert.equal(nested({ name: '\u202e山田' }), null)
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
  assert.equal(writer.halted(), 'in-doubt')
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
  assert.deepEqual(writer.records().map(r => r.line), ['POST /orders/submit：承認した時にはなかった項目「note」「price」'])
})

test('the renderer keeps the press main sends (else the card never shows ［申請する］); a press off its shape is left off', () => {
  const press = { seq: 7, does: '送る（作る・保存する）', address: '/orders/submit', verb: '注文する', items: [{ label: '単価', value: '12,000 円', byAi: true, money: true as const, sent: '12000' }, { label: '備考', value: 'x', byAi: true }] }
  const view: BrowserWriteView = { title: 't', siteLabel: HOST, phase: 'running', values: [], sentences: [], card: null, readAt: null, contentHash: null, message: null, result: null, press }
  assert.deepEqual(readBrowserWriteView(JSON.parse(JSON.stringify(view)), readBrowserCard)?.press, press)
  // What main makes is kept as it is: a write with every part fixed (no rows), a long reason the AI entered (never cut).
  for (const good of [{ ...press, items: [] }, { ...press, items: [{ label: '理由', value: 'あ'.repeat(5000), byAi: true }] }]) {
    assert.deepEqual(readBrowserWriteView(JSON.parse(JSON.stringify({ ...view, press: good })), readBrowserCard)?.press, good)
  }
  // A write sent before: when and who; out of shape, never a card that leaves that unsaid.
  const again = { ...press, sent: { at: '2026-12-01T03:00:00.000Z', by: null, unsure: true, later: false, count: 1 } }
  assert.deepEqual(readBrowserWriteView(JSON.parse(JSON.stringify({ ...view, press: again })), readBrowserCard)?.press, again)
  for (const bad of [{ ...press, seq: 0 }, { ...press, verb: '' }, { ...press, items: 'x' }, { ...press, sent: { at: 1, by: null, unsure: true } }, { ...press, sent: { at: 'x' } }, { ...press, items: [{ label: 'x', value: 1, byAi: true }] }]) {
    const got = readBrowserWriteView(JSON.parse(JSON.stringify({ ...view, press: bad })), readBrowserCard)
    assert.ok(got, 'the card itself still shows')
    assert.equal(got.press, undefined)
  }
})

test("the renderer keeps the pictures of the files with the press; one out of shape drops the press whole, never only the picture", () => {
  const press = { seq: 7, does: '送る', address: '/orders/submit', verb: '注文する', items: [] }
  const view: BrowserWriteView = { title: 't', siteLabel: HOST, phase: 'running', values: [], sentences: [], card: null, readAt: null, contentHash: null, message: null, result: null }
  const read = (shots: unknown) => readBrowserWriteView(JSON.parse(JSON.stringify({ ...view, press: { ...press, shots } })), readBrowserCard)?.press
  const screen = { mediaType: 'image/jpeg', base64: 'AQID' }
  const good = [{ name: '領収書.pdf', view: { pages: [screen, screen] }, warnings: ['別のサイトの物です'] }, { name: '明細.csv', view: { text: 'a,b' } }, { name: 'x.pdf', view: { unseen: true }, warnings: ['確かめられていません'] }, { name: 'y.pdf', view: { pages: [screen, null] }, warnings: ['2ページ目'] }]
  assert.deepEqual(read(good), { ...press, shots: good })
  for (const bad of ['x', Array.from({ length: 11 }, () => good[1]), [null], [{ ...good[1], name: 1 }], [{ ...good[1], name: 'あ'.repeat(201) }], [{ name: 'b.jpg' }], [{ name: 'b.jpg', view: { pages: [] } }], [good[0], { name: 'b.jpg', view: { pages: [{ mediaType: 'text/html', base64: 'AQID' }] } }], [{ ...good[1], warnings: [1] }], [{ name: 'b.pdf', view: { unseen: true } }], [{ name: 'b.pdf', view: { pages: [screen, null] }, warnings: [] }], [{ name: 'b.pdf', view: { pages: [null] }, warnings: ['x'] }]]) {
    assert.equal(read(bad), undefined, JSON.stringify(bad).slice(0, 80))
  }
})

// ── A write carrying a file (design 「ブラウザの添付」 12-23): built from the copy the run read, only with the person's press ──

const MB = 'WebKitFormBoundaryQ7'
const MCT = `multipart/form-data; boundary=${MB}`
const CONTRACT: WorkFrame = {
  frame: 1, method: 'POST', path: '/apply', query: null, fields: {}, max: 1, left: 1,
  body: ['title'], bind: { title: '件名' }, confirm: 'person', files: { contract: '契約書' }, button: '申請する',
}
const OTHER: WorkFrame = { ...CONTRACT, frame: 2, path: '/apply-other', files: { receipt: '領収書' } }
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x0d, 0x0a])
const COPY = { name: '契約書_山田商事.pdf', type: 'application/pdf', bytes: PDF, sha256: sha(PDF), folder: '法務/契約', modified: '2026-12-20T03:00:00.000Z' }
const fileParts = (field = 'contract'): Array<{ kind: 'bytes'; bytes: Uint8Array } | { kind: 'file' }> => [
  { kind: 'bytes', bytes: new TextEncoder().encode(`--${MB}\r\nContent-Disposition: form-data; name="title"\r\n\r\n山田商事\r\n--${MB}\r\nContent-Disposition: form-data; name="${field}"; filename="zeros.pdf"\r\nContent-Type: application/pdf\r\n\r\n`) },
  { kind: 'file' },
  { kind: 'bytes', bytes: new TextEncoder().encode(`\r\n--${MB}--\r\n`) },
]

function heldParts(sent: Uint8Array[], path = '/apply', field = 'contract'): HeldPageWrite {
  return {
    method: 'POST', url: `https://${HOST}${path}`, contentType: MCT, body: { kind: 'parts', parts: fileParts(field) },
    page: { headings: async () => new Map(), behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => null },
    async send(steps: BrowserWriteSteps, built?: Uint8Array) {
      if (!(await steps.ready())) return { sent: false, stage: 'ready' }
      if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
      sent.push(built ?? new Uint8Array(0))
      return { sent: true, answer: { status: 201, body: '{}', headers: [], bytes: new Uint8Array() } }
    },
  }
}

function fileWorld(o: { permit?: () => BrowserLinesAnswer | null; frames?: WorkFrame[]; approved?: Map<string, typeof COPY & { readers?: number | 'some' }> | null; ask?: (q: PressAsk) => void }) {
  const permits: Array<{ files?: Record<string, string>; press?: { seq: number; fingerprint: string } }> = []
  const asked: PressAsk[] = []
  const writer = createFrameWriter({
    companyId: 'company-1', runId: `bf_${'f'.repeat(32)}`, host: HOST, frames: (o.frames ?? [CONTRACT, OTHER]).map(f => ({ ...f })), going: () => true, stopped: () => false, stepsSoFar: () => 0,
    api: {
      async framePermit(_c, _r, body) { permits.push(body); const over = o.permit?.(); if (over) return over; return { kind: 'ok', value: { write: permits.length, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } } },
      async frameReport() { return { kind: 'ok', value: {} } },
    },
    promise: () => ({
      state: () => browserPromiseState({ values: [{ digest: digest('山田商事'), source: 'person' }], binds: [1, 2].map(frame => ({ frame, field: 'title', digest: digest('山田商事') })), decisions: [] }, []),
      digest, ask: async () => 'denied',
    }),
    press: () => ({ sha256Hex: sha, ask: async q => { asked.push(q); o.ask?.(q); return { kind: 'pressed', seq: 4 } } }),
    ...(o.approved !== null ? { attachments: () => o.approved ?? new Map([['contract', COPY]]) } : {}),
  })
  return { writer, permits, asked }
}

test('a file goes with the person\'s press: the card shows it, the press and the permit are for the bytes built from the copy, and those bytes are sent', async () => {
  const sent: Uint8Array[] = []
  const { writer, permits, asked } = fileWorld({})
  assert.equal((await writer.hold(heldParts(sent))).kind, 'fulfill')
  // The card: the person's value, then the file under the target's heading (name, size, folder, date).
  assert.deepEqual(asked[0].items, [
    { label: '件名', value: '山田商事', byAi: false },
    { label: '契約書', value: '契約書_山田商事.pdf\n8 バイト・「法務/契約」から・2026年12月20日に更新', byAi: false },
  ])
  // What left: the copy's bytes under the app's name and type — never the page's zeros or its file name.
  assert.equal(sent.length, 1)
  const body = Buffer.from(sent[0])
  assert.ok(body.includes(Buffer.from(PDF)))
  assert.ok(body.includes(Buffer.from('filename="契約書_山田商事.pdf"')))
  assert.equal(body.includes(Buffer.from('zeros.pdf')), false)
  // The fingerprint the person pressed and the permit named is the one of those very bytes; the permit says which file.
  const fp = browserHeldWriteFingerprint({ method: 'POST', address: '/apply', contentType: MCT, body: sent[0] }, sha)
  assert.equal(asked[0].fingerprint, fp)
  assert.deepEqual(permits.map(p => [p.press?.fingerprint, p.files]), [[fp, { contract: `sha256:${sha(PDF)}` }]])
})

test('a file from a folder only some people can read: the card says so in one plain line, still one press', async () => {
  for (const [readers, line] of [[3, '3人だけが見られるファイルです'], ['some', '限られた人だけが見られるファイルです']] as const) {
    const sent: Uint8Array[] = []
    const { writer, asked } = fileWorld({ approved: new Map([['contract', { ...COPY, readers }]]) })
    assert.equal((await writer.hold(heldParts(sent))).kind, 'fulfill')
    assert.equal(asked.length, 1)
    assert.equal(asked[0].items[1].value.split('\n').at(-1), line)
    assert.equal(sent.length, 1)
  }
})

test('a file is never sent without the person seeing it on the card: another target\'s field, no copy for the field, a target without the press, an app without attachments, a name or folder the card cannot show, a content type that is not one', async () => {
  const cases: Array<[string, ReturnType<typeof fileWorld>, HeldPageWrite, Uint8Array[]]> = []
  const add = (name: string, w: ReturnType<typeof fileWorld>, h: (sent: Uint8Array[]) => HeldPageWrite) => { const sent: Uint8Array[] = []; cases.push([name, w, h(sent), sent]) }
  // `receipt` is declared, but by the other target: not this write's.
  add('other target\'s field', fileWorld({ approved: new Map([['receipt', COPY]]) }), s => heldParts(s, '/apply', 'receipt'))
  add('no copy for the field', fileWorld({ approved: new Map() }), s => heldParts(s))
  add('no press for the target', fileWorld({ frames: [{ ...CONTRACT, confirm: undefined }] }), s => heldParts(s))
  add('no attachments', fileWorld({ approved: null }), s => heldParts(s))
  add('a name that turns text', fileWorld({ approved: new Map([['contract', { ...COPY, name: 'fdp.\u202eexe.pdf' }]]) }), s => heldParts(s))
  add('a folder that turns text', fileWorld({ approved: new Map([['contract', { ...COPY, folder: '法務/\u202e約契' }]]) }), s => heldParts(s))
  add('a content type that would add a header', fileWorld({ approved: new Map([['contract', { ...COPY, type: 'application/pdf\r\nX-Evil: 1' }]]) }), s => heldParts(s))
  for (const [name, w, h, sent] of cases) {
    assert.equal((await w.writer.hold(h)).kind, 'fail', name)
    assert.deepEqual([w.asked.length, w.permits.length, sent.length], [0, 0, 0], name)
  }
})

test('a write nobody declared the fields of (showAll): every field has its row; a name is given only when one value stands for one name and one field; what cannot be shown as sent is refused', () => {
  const ALL = { path: '/orders/{n}/submit', showAll: true as const }
  const shapeOf = (b: string, type = FORM) => {
    const r = readHeldWrite({ method: 'POST', url: `https://${HOST}/orders/42/submit`, host: HOST, contentType: type, body: text(b) })
    if (!r.ok) throw new Error(r.problem)
    return r.shape
  }
  const target = { label: CW.pressTarget, value: '42', byAi: true }
  const known = [{ label: '数', value: '3' }, { label: '品名', value: '用紙' }, { label: '宛先', value: '総務' }, { label: '控え', value: '総務' }]
  assert.deepEqual(pressCardItems(ALL, shapeOf('qty=3&a=%E7%B7%8F%E5%8B%99&item=%E7%94%A8%E7%B4%99&memo=&_token=csrf'), known), [
    target, { label: '品名（サイトの欄：item）', value: '用紙', byAi: false },
    { label: 'qty', value: '3', byAi: true }, { label: 'a', value: '総務', byAi: true }, { label: 'memo', value: CW.pressEmpty, byAi: true },
  ])
  assert.deepEqual(pressCardItems(ALL, shapeOf('x=%E7%94%A8%E7%B4%99&y=%E7%94%A8%E7%B4%99'), known)?.slice(1).map(i => [i.label, i.byAi]), [['x', true], ['y', true]], 'the same value twice')
  assert.equal(pressCardItems(ALL, shapeOf(`note=${encodeURIComponent('a\u200bb')}`), known), null)
  assert.equal(pressCardItems(ALL, shapeOf('{"a":{"b":"x\u202ey"}}', 'application/json'), known), null)
  assert.equal(pressCardItems(ALL, shapeOf(`${encodeURIComponent('no\u202ete')}=1`), known), null, 'a name that turns text')
})

test('a write nobody declared the fields of: the right value in the wrong field is seen — the site\'s field beside every named row, and a row in a field that is another thing asked for says so first', () => {
  const shapeOf = (fields: Record<string, unknown>, path = '/orders/submit') => {
    const r = readHeldWrite({ method: 'POST', url: `https://${HOST}${path}`, host: HOST, contentType: 'application/json', body: text(JSON.stringify(fields)) })
    if (!r.ok) throw new Error(r.problem)
    return r.shape
  }
  const rows = (fields: Record<string, unknown>, known: Array<{ label: string; value: string }>) => pressCardItems({ path: '/orders/submit', showAll: true }, shapeOf(fields), known)?.map(i => [i.label, i.value, i.byAi])
  const dates = [{ label: '開始日', value: '2027-01-12' }, { label: '終了日', value: '2027-01-15' }]
  // The two dates the other way round: by the site's own names, and by names only an engineer reads (never a guess).
  assert.deepEqual(rows({ 件名: '研修', 開始日: '2027-01-15', 終了日: '2027-01-12' }, [...dates, { label: '件名', value: '研修' }]), [
    ['終了日（サイトの欄：開始日。欄が違うかもしれません）', '2027-01-15', false], ['開始日（サイトの欄：終了日。欄が違うかもしれません）', '2027-01-12', false], ['件名（サイトの欄：件名）', '研修', false],
  ])
  assert.deepEqual(rows({ start_date: '2027-01-15', end_date: '2027-01-12' }, dates), [
    ['終了日（サイトの欄：start_date）', '2027-01-15', false], ['開始日（サイトの欄：end_date）', '2027-01-12', false],
  ])
  assert.deepEqual(rows({ 開始日: '2027-01-12', 終了日: '2027-01-15' }, dates)?.map(r => r[0]), ['開始日（サイトの欄：開始日）', '終了日（サイトの欄：終了日）'])
  // A price and a count the other way round; the page writes one name in full width.
  const order = [{ label: '単価(円)', value: '1200' }, { label: '数量', value: '30' }]
  assert.deepEqual(rows({ 数量: '1200', '単価（円）': '30' }, order)?.map(r => r[0]), ['単価(円)（サイトの欄：数量。欄が違うかもしれません）', '数量（サイトの欄：単価（円）。欄が違うかもしれません）'])
})

test('a write nobody declared the fields of: a password or a session is never on the card, inside a list or an object too; which record it goes to is, also when the plan wrote the number itself', () => {
  const body = { user: 'mihon', password: 'himitsu-1', session_id: 's-88', login: { access_token: 't-77', area: '東' }, note: '{"otp":"445566"}' }
  const r = readHeldWrite({ method: 'POST', url: `https://${HOST}/api/v2/docs/123/submit`, host: HOST, contentType: 'application/json', body: text(JSON.stringify(body)) })
  if (!r.ok) throw new Error(r.problem)
  const items = pressCardItems({ path: '/api/v2/docs/123/submit', showAll: true }, r.shape, [{ label: '合い言葉', value: 'himitsu-1' }])
  assert.deepEqual(items?.map(i => [i.label, i.value]), [
    [CW.pressTarget, '123'], ['user', 'mihon'], ['password', CW.pressSecret], ['session_id', CW.pressSecret],
    ['login', `{"access_token":"${CW.pressSecret}","area":"東"}`], ['note', `{"otp":"${CW.pressSecret}"}`],
  ])
  assert.ok(items?.slice(1).every(i => i.byAi))
})

test('a write refused because the site sends fields the approval never named says which on the card: names only, one the card cannot show as it is or a long list as a count', async () => {
  const lineOf = async (extra: Array<[string, string]>, first = 'コピー用紙') => {
    const { writer, permits } = world({ press: { ask: async () => ({ kind: 'denied' as const }), sha256Hex: digest } })
    const body = new URLSearchParams([['item', first], ['price', '1'], ['note', ''], ...extra]).toString()
    const h = held([], body)
    await writer.hold(h)
    assert.equal(permits.length, 0)
    return writer.records()[0].line
  }
  assert.equal(await lineOf([['費目', '88123']]), 'POST /orders/submit：承認した時にはなかった項目「費目」')
  assert.equal(await lineOf([['a\u202eb', '1'], ['x'.repeat(65), '1']]), 'POST /orders/submit：承認した時にはなかった項目2個')
  assert.equal(await lineOf([['c\nd', '1']]), 'POST /orders/submit', 'a line break: the write is not read at all')
  assert.equal(await lineOf(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(k => [k, '1'])), 'POST /orders/submit：承認した時にはなかった項目「a」「b」「c」「d」「e」ほか2個')
  // The person's own value sent as another one: the field's name, neither value.
  assert.equal(await lineOf([], '別の品'), 'POST /orders/submit：決めた値と違う項目「item」')
})

test('the card leaves out a secret by whole words and shows every value the person must check, whatever its name happens to contain', () => {
  const shown = ['passenger_name', 'authorizer', 'authorized_amount', 'session_date', 'author', 'passport_no', 'passengerName', 'secretary', 'assess_id', 'boarding_pass', 'compass', 'authority', 'signature', 'training_session', 'hotpot', '同乗者', 'パス']
  const hidden = ['password', 'user[password]', 'newPassword', 'password2', 'passwd', 'login_pwd', 'pw', 'token', 'accessToken', 'accesstoken', 'authenticity_token', 'csrfmiddlewaretoken', 'XSRFToken', 'client_secret', 'otp', 'otp_1', 'session_id', 'sessionId', 'JSESSIONID', 'api_key', 'apiKey', 'x-api-key', 'auth_code', 'パスワード', '新しいパスワード（確認）', '暗証番号', 'ｐａｓｓｗｏｒｄ']
  for (const [names, secret] of [[shown, false], [hidden, true]] as const) {
    for (const name of names) {
      const r = readHeldWrite({ method: 'POST', url: `https://${HOST}/orders/submit`, host: HOST, contentType: 'application/json', body: text(JSON.stringify({ [name]: 'atai', inner: { [name]: 'naka' } })) })
      if (!r.ok) throw new Error(`${name}: ${r.problem}`)
      const items = pressCardItems({ path: '/orders/submit', showAll: true }, r.shape)
      if (items === null) throw new Error(name)
      // A framework's anti-forgery field has no row at all.
      assert.equal(items.some(i => i.value === 'atai'), !secret, name)
      assert.equal(JSON.stringify(items).includes('naka'), !secret, `${name} inside another field`)
    }
  }
})

test('the page\'s own heading of a field stands on the card: read off a label, a table or a list of terms, never a choice\'s words or a value; two dates the other way round in fields only an engineer could name are marked', async () => {
  const { JSDOM } = await import('jsdom')
  const { BROWSER_FIELD_HEADINGS_SCRIPT } = await import('../shared/browser-browse-script')
  const { readBrowserFieldHeadings } = await import('../shared/browser-browse')
  const { window: w } = new JSDOM(`<form>
    <label>開始日 <span>必須</span><input name="start_date" value="himitsu-1"></label>
    <table><tr><th>終了日 ＊</th><td><input name="end_date"></td></tr><tr><th>期間</th><td><input name="from"> ～ <input name="to"></td></tr></table>
    <dl><dt>理由</dt><dd><textarea name="reason">himitsu-2</textarea></dd></dl>
    <fieldset><legend>区分</legend><label><input type="radio" name="kind" value="a">出張</label><label><input type="radio" name="kind" value="b">研修</label></fieldset>
    <label>名前<input name="twice"></label><label>部署<input name="twice"></label>
    <label>\u202e件名<input name="turned"></label><label>${'長'.repeat(65)}<input name="long"></label>
    <label>合い言葉<input type="password" name="pin2"></label><label>暗証番号<input name="f12"></label><input type="hidden" name="form_id" value="himitsu-3"><input placeholder="メモ" name="memo">
  </form>`, { runScripts: 'outside-only' })
  const answered = String(w.eval(BROWSER_FIELD_HEADINGS_SCRIPT))
  assert.equal(answered.includes('himitsu'), false, 'no value')
  const headings = readBrowserFieldHeadings(answered)
  assert.deepEqual([...headings].map(([k, v]) => [k, v.heading, v.secret]), [
    ['start_date', '開始日 必須', false], ['end_date', '終了日 ＊', false], ['from', '期間', false], ['to', '期間', false], ['reason', '理由', false], ['kind', '区分', false],
    ['twice', null, false], ['turned', '\u202e件名', false], ['long', null, false], ['pin2', '合い言葉', true], ['f12', '暗証番号', false], ['memo', 'メモ', false],
  ])
  const shape = readHeldWrite({ method: 'POST', url: `https://${HOST}/trips`, host: HOST, contentType: FORM, body: text(new URLSearchParams({
    start_date: '2027-01-15', end_date: '2027-01-12', from: '9:00', to: '17:00', turned: '研修', pin2: '4412', f12: '8080', form_id: 'trip-2', memo: '' }).toString()) })
  if (!shape.ok) throw new Error(shape.problem)
  const known = [{ label: '開始日', value: '2027-01-12' }, { label: '終了日', value: '2027-01-15' }, { label: '件名', value: '研修' }]
  assert.deepEqual(pressCardItems({ path: '/trips', showAll: true }, shape.shape, known, headings)?.map(i => [i.label, i.value]), [
    ['終了日（サイトの欄：開始日 必須。欄が違うかもしれません）', '2027-01-15'], ['開始日（サイトの欄：終了日 ＊。欄が違うかもしれません）', '2027-01-12'],
    // A heading the card cannot show as it is: the site's own name.
    ['件名（サイトの欄：turned）', '研修'],
    ['期間・from', '9:00'], ['期間・to', '17:00'], ['合い言葉', CW.pressSecret], ['暗証番号', CW.pressSecret], ['form_id', 'trip-2'], ['メモ', CW.pressEmpty],
  ])
  // In the right fields, whatever marks the form adds: no such word.
  const right = readHeldWrite({ method: 'POST', url: `https://${HOST}/trips`, host: HOST, contentType: FORM, body: text('start_date=2027-01-12&end_date=2027-01-15') })
  if (!right.ok) throw new Error(right.problem)
  assert.equal(JSON.stringify(pressCardItems({ path: '/trips', showAll: true }, right.shape, known, headings)).includes('違うかも'), false)
  for (const bad of [null, '', '{}', '[1,["a"],["b",2]]']) assert.equal(readBrowserFieldHeadings(bad).size, 0)
})

test('the headings are read right before the card of such a write, off the page that made it; a page whose fields are not known asks for no press while a value would be left out; a run stopped meanwhile asks nothing and sends nothing', async () => {
  const ALL: WorkFrame = { ...ORDER, body: undefined, bind: undefined, show: undefined, money: undefined, showAll: true }
  const run = async (headings: (() => Promise<ReadonlyMap<string, { heading: string | null; secret: boolean }> | null>) | null, going = () => true, body = 'item=x1&pin2=4412&memo=') => {
    const asked: string[][][] = []
    const sent: string[] = []
    const { writer } = world({ frames: [ALL], known: [{ label: '品名', value: 'x1' }], going, press: { ask: async (a) => { asked.push(a.items.map(i => [i.label, i.value])); return { kind: 'denied' as const } }, sha256Hex: digest } })
    await writer.hold({ ...held(sent, body), ...(headings ? { page: { headings, behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => null } } : {}) })
    assert.deepEqual(sent, [])
    return { asked, record: writer.records()[0] }
  }
  // A password is no value left out: its row says what it is, and the press is asked.
  assert.deepEqual((await run(async () => new Map([['pin2', { heading: '暗証', secret: true }]]))).asked, [[['品名（サイトの欄：item）', 'x1'], ['暗証', CW.pressSecret], ['memo', CW.pressEmpty]]])
  assert.deepEqual((await run(async () => new Map([['item', { heading: '品名', secret: false }], ['pin2', { heading: null, secret: false }]]))).asked, [[['品名（サイトの欄：品名）', 'x1'], ['pin2', '4412'], ['memo', CW.pressEmpty]]])
  for (const gone of [async () => { throw new Error('gone') }, async () => null, null]) {
    const hidden = await run(gone)
    assert.deepEqual([hidden.asked, hidden.record.outcome, hidden.record.why], [[], 'refused', 'not-all-shown'])
    // Only values the person gave: all of them are seen, so it is asked.
    assert.deepEqual((await run(gone, () => true, 'item=x1&memo=')).asked, [[['品名（サイトの欄：item）', 'x1'], ['memo', CW.pressEmpty]]])
  }
  let on = true
  const cut = await run(async () => { on = false; return new Map() }, () => on)
  assert.deepEqual(cut.asked, [])
  assert.deepEqual([cut.record.outcome, cut.record.why], ['not-sent', 'run-over'])
})

test('a write from a window the site opened says so on its card, once; one of the page itself says nothing more', async () => {
  const cardOf = async (siteWindow: boolean) => {
    const asked: PressAsk[] = []
    const { writer } = world({ press: { ask: async (q) => { asked.push(q); return { kind: 'denied' } }, sha256Hex: sha } })
    await writer.hold({ ...held([], BODY), page: { headings: async () => new Map(), behind: () => false, gone: () => false, siteWindow, snapshot: async () => null } })
    return asked[0].items
  }
  const page = await cardOf(false)
  assert.ok(page.length > 0)
  assert.deepEqual(await cardOf(true), [{ label: CW.pressFrom, value: CW.pressFromSiteWindow, byAi: false }, ...page])
  // So does the question before a write outside the run's promise.
  const asks: string[][] = []
  for (const siteWindow of [false, true]) {
    const { writer } = world({ asks, frames: [{ ...ORDER, confirm: undefined, show: undefined, money: undefined, body: ['item'] }] })
    await writer.hold({ ...held([], BODY), page: { headings: async () => new Map(), behind: () => false, gone: () => false, siteWindow, snapshot: async () => null } })
  }
  assert.ok(asks[0].length > 0)
  assert.deepEqual(asks[1], [CW.askFromSiteWindow, ...asks[0]])
})

test('two looks at one page: the later words, and a field once seen as a password stays one', async () => {
  const { joinFieldHeadings } = await import('../shared/browser-browse')
  const at = (heading: string | null, secret = false) => ({ heading, secret })
  assert.deepEqual([...joinFieldHeadings(new Map([['a', at('前')], ['pin', at('暗証', true)], ['gone', at('消えた')]]), new Map([['a', at('後')], ['pin', at(null)]]))],
    [['a', at('後')], ['pin', at(null, true)], ['gone', at('消えた')]])
})

test('a last send that carries only a hidden token: the card says so and tells what this run sent right before it; nothing sent before, no card and no send', async () => {
  const CHECK: WorkFrame = { frame: 1, method: 'POST', path: '/orders/check', query: null, fields: {}, max: 2, left: 2, body: ['item', 'gift'] }
  const LAST: WorkFrame = { frame: 2, method: 'POST', path: '/orders/submit', query: null, fields: {}, max: 1, left: 1, confirm: 'person', showAll: true }
  const open = { headings: async () => new Map([['item', { heading: '品名', secret: false }]]), behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => null }
  const run = async (writes: Array<[string, string]>, page: HeldPageWrite['page'] | null = open) => {
    const asked: PressAsk[] = []
    const sent: string[] = []
    const { writer } = world({ frames: [CHECK, LAST], press: { ask: async (q) => { asked.push(q); return { kind: 'pressed', seq: 1 } }, sha256Hex: sha } })
    for (const [path, body] of writes) await writer.hold({ ...held(sent, body), ...(page ? { page } : {}), url: `https://${HOST}${path}` })
    return { cards: asked.map(a => a.items.map(i => [i.label, i.value, i.byAi])), sent, why: writer.records().map(r => r.why ?? r.outcome) }
  }
  const before = (label: string, value: string) => [CW.pressBeforeField(label), value, true]
  const twice = await run([['/orders/check', 'item=ink&gift=1&form%5B_token%5D=a1'], ['/orders/submit', '_token=b2']])
  assert.deepEqual(twice.cards, [[[CW.pressNoFields, CW.pressBefore, false], before('品名', 'ink'), before('gift', '1')]])
  assert.equal(twice.sent.length, 2)
  // Nothing to show at all: refused before any card.
  const alone = await run([['/orders/submit', '_token=b2']])
  assert.deepEqual([alone.cards, alone.sent, alone.why], [[], [], ['nothing-to-show']])
  // Only values nobody could look up (the page that made the write is gone): not pressed blind either.
  assert.deepEqual((await run([['/orders/submit', 'mode=complete']], null)).why, ['not-all-shown'])
  // Nor beside a value of the send before it that nobody could look up.
  assert.deepEqual((await run([['/orders/check', 'item=ink'], ['/orders/submit', '_token=b2']], null)).why, ['done', 'not-all-shown'])
  // A token under a name of the site's own is named, never shown nor taken for a framework's; a field of its own needs no more.
  const own = await run([['/orders/check', 'item=ink'], ['/orders/submit', 'order_secret=b2']])
  assert.deepEqual(own.cards[0].slice(0, 3), [[CW.pressNoFields, CW.pressBefore, false], ['order_secret', CW.pressSecret, true], before('品名', 'ink')])
  const said = await run([['/orders/check', 'item=ink'], ['/orders/submit', 'author=mori&startDate=2027-01-05']])
  const below = [CW.pressBeforeTitle, CW.pressBefore, false]
  assert.deepEqual(said.cards, [[['author', 'mori', true], ['startDate', '2027-01-05', true], below, before('品名', 'ink')]])
  // A button with a name, a step's word, a hidden number, an empty value: none of them hides what was sent before.
  for (const [body, name, value] of [['form%5Bsubmit%5D=&_token=b2', 'form[submit]', CW.pressEmpty], ['submit=%E9%80%81%E4%BF%A1', 'submit', '送信'], ['mode=complete', 'mode', 'complete'], ['ticket=4821', 'ticket', '4821']]) {
    assert.deepEqual((await run([['/orders/check', 'item=ink'], ['/orders/submit', body]])).cards, [[[name, value, true], below, before('品名', 'ink')]], body)
  }
  // The same fields sent whole again: said once.
  assert.deepEqual((await run([['/orders/check', 'item=ink'], ['/orders/submit', 'item=ink&step=2']])).cards, [[['品名', 'ink', true], ['step', '2', true]]])
})

test('the last send after one that carried a file: its card names that file too, as its own card did', async () => {
  const LAST: WorkFrame = { frame: 2, method: 'POST', path: '/apply/submit', query: null, fields: {}, max: 1, left: 1, confirm: 'person', showAll: true }
  const { writer, asked } = fileWorld({ frames: [CONTRACT, LAST] })
  const sent: Uint8Array[] = []
  assert.equal((await writer.hold(heldParts(sent))).kind, 'fulfill')
  await writer.hold({ ...held([], '_token=b2'), url: `https://${HOST}/apply/submit` })
  const file = asked[0].items.find(i => i.label === '契約書')
  assert.ok(file?.value.includes(COPY.name))
  // This send holds no file, said first: the one named below went before.
  assert.equal(asked[1].items[0].value, ATTACH_NONE_LINE)
  assert.deepEqual(asked[1].items.slice(1).map(i => i.label), [CW.pressNoFields, CW.pressBeforeField('title'), CW.pressBeforeField('契約書')])
  assert.equal(asked[1].items[3].value, file.value)
})

test('a field left empty though a value of its name was given is marked, declared or not; one nobody gave a value for is not', () => {
  const shapeOf = (b: string) => {
    const r = readHeldWrite({ method: 'POST', url: `https://${HOST}/orders`, host: HOST, contentType: FORM, body: text(b) })
    if (!r.ok) throw new Error(r.problem)
    return r.shape
  }
  const marks = (items: ReturnType<typeof pressCardItems>) => items?.map(i => [i.label, i.leftOut === true])
  const known = [{ label: '備考 *', value: '急ぎません' }, { label: '空の値', value: ' ' }]
  assert.deepEqual(marks(pressCardItems({ path: '/orders', show: { note: '備考', other: 'その他', blank: '空の値' } }, shapeOf('note=&other=&blank='), known)), [['備考', true], ['その他', false], ['空の値', false]])
  const headings = new Map([['f1', { heading: '備考' }]]) as never
  assert.deepEqual(marks(pressCardItems({ path: '/orders', showAll: true }, shapeOf('f1=&f2='), known, headings)), [['備考', true], ['f2', false]])
})

test('a list\'s press stands for the person\'s own only where the company marked the write, no file goes with it, and the page told which fields hide a password', async () => {
  const page = (headings: () => Promise<Map<string, never> | null>) => ({ headings, fill: async () => false }) as never
  const run = async (more: Partial<WorkFrame>, told: () => Promise<Map<string, never> | null> = async () => new Map()) => {
    const asked: PressAsk[] = []
    const sent: string[] = []
    const { writer } = world({ list: true, known: [{ label: '品名', value: 'コピー用紙' }, { label: '単価', value: '12000' }], frames: [{ ...ORDER, ...more }], press: { sha256Hex: sha, ask: async (q) => { asked.push(q); return { kind: 'denied' } } } })
    await writer.hold({ ...held(sent, BODY), page: page(told) } as HeldPageWrite)
    return [asked.length, sent.length]
  }
  assert.deepEqual(await run({ listed: true }), [0, 1])
  // Not marked: the person's own card is asked for, and without their press nothing goes.
  assert.deepEqual(await run({}), [1, 0])
  assert.deepEqual(await run({ listed: true, showAll: true, show: undefined }), [0, 1])
  assert.deepEqual(await run({ listed: true, showAll: true, show: undefined }, async () => null), [0, 0])
})

test('a file the app keeps is handed to the card to be shown; one of the company folder is not', async () => {
  for (const [more, want] of [[{ kept: { origin: { hosts: ['op.test'], elsewhere: [] }, view: { text: 'x' } } }, 1], [{}, 0]] as const) {
    const copy = { ...COPY, ...more, bytes: COPY.bytes }
    const { writer, asked } = fileWorld({ approved: new Map([['contract', copy]]) })
    assert.equal((await writer.hold(heldParts([]))).kind, 'fulfill')
    assert.equal(((asked[0] as PressAsk).kept ?? []).length, want)
  }
})

/** An ordinary write (no `confirm: person`): the person is asked only when the server says it was sent before. */
const ASIDE: WorkFrame = { ...ORDER, confirm: undefined, show: undefined, button: undefined }
/** The window's page, which says what its fields are called (without it a value is not shown, so nothing is asked). */
const onPage = (sent: string[]) => Object.assign(held(sent, BODY), { page: { headings: async () => new Map() } as unknown as HeldPageWrite['page'] })
const sentOnce = () => {
  let n = 0
  return (): BrowserLinesAnswer => (n++ === 0 ? { kind: 'refused', code: 'BROWSER_ALREADY_SENT' } : { kind: 'ok', value: { write: 1, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 } })
}

test('a write already sent is held and asked about; the press sends that very write, once', async () => {
  const sent: string[] = [], asked: PressAsk[] = []
  const { writer, permits } = world({ frames: [ASIDE], press: { sha256Hex: sha, ask: async q => { asked.push(q); return { kind: 'pressed', seq: 7 } } }, permit: sentOnce() })
  assert.equal((await writer.hold(onPage(sent))).kind, 'fulfill')
  assert.deepEqual(sent, [BODY])
  assert.deepEqual(asked.map(q => [q.resend, q.verb, q.items.some(i => i.value === 'コピー用紙')]), [[true, CW.resendVerb, true]])
  // The first permit names no press; the second names the person's, and the write as held.
  assert.deepEqual(permits.map(p => p.press?.seq), [undefined, 7])
  assert.equal(permits[1].press?.fingerprint, asked[0].fingerprint)
})

test('a person who says no to sending again sends nothing, and the page trying again does not ask twice', async () => {
  const sent: string[] = [], asked: PressAsk[] = []
  const { writer } = world({ frames: [ASIDE], press: { sha256Hex: sha, ask: async q => { asked.push(q); return { kind: 'denied' } } }, permit: () => ({ kind: 'refused', code: 'BROWSER_ALREADY_SENT' }) })
  await writer.hold(onPage(sent))
  await writer.hold(onPage(sent))
  assert.deepEqual([sent.length, asked.length], [0, 1])
})

test('a list row already sent is not asked about: one press is one write, never a list', async () => {
  const sent: string[] = [], asked: PressAsk[] = []
  const { writer } = world({ frames: [ASIDE], list: true, press: { sha256Hex: sha, ask: async q => { asked.push(q); return { kind: 'pressed', seq: 7 } } }, permit: () => ({ kind: 'refused', code: 'BROWSER_ALREADY_SENT' }) })
  await writer.hold(onPage(sent))
  assert.deepEqual([sent.length, asked.length], [0, 0])
})

test('asked again, a write carrying a file shows the very card it was first pressed on, files and all', async () => {
  const sent: Uint8Array[] = []
  let n = 0
  const { writer, asked } = fileWorld({ permit: () => (n++ === 0 ? { kind: 'refused', code: 'BROWSER_ALREADY_SENT' } : null) })
  assert.equal((await writer.hold(heldParts(sent))).kind, 'fulfill')
  assert.deepEqual(asked.map(q => q.resend === true), [false, true])
  assert.deepEqual(asked[1].items, asked[0].items)
  assert.ok(asked[1].items.some(i => i.label === '契約書'))
})

test('asked again, a write whose fields cannot be told apart (the page does not say them) is not asked at all: a value would be hidden', async () => {
  const sent: string[] = [], asked: PressAsk[] = []
  const { writer } = world({ frames: [ASIDE], press: { sha256Hex: sha, ask: async q => { asked.push(q); return { kind: 'pressed', seq: 7 } } }, permit: () => ({ kind: 'refused', code: 'BROWSER_ALREADY_SENT' }) })
  await writer.hold(held(sent, BODY))
  assert.deepEqual([sent.length, asked.length, writer.records().map(r => r.why)], [0, 0, ['sent-before']])
})

test('the window\'s connection lost while the permit answers: no card to send again, and it is unknown', async () => {
  const sent: string[] = [], asked: PressAsk[] = []
  let writer: ReturnType<typeof world>['writer'] | null = null
  writer = world({ frames: [ASIDE], press: { sha256Hex: sha, ask: async q => { asked.push(q); return { kind: 'pressed', seq: 7 } } }, permit: () => { writer?.abandon('detached'); return { kind: 'refused', code: 'BROWSER_ALREADY_SENT' } } }).writer
  await writer.hold(onPage(sent))
  assert.deepEqual([sent.length, asked.length, writer.records().map(r => r.outcome)], [0, 0, ['unknown']])
})

test('asked again after this work sent the same once, the card does not carry the first card\'s own 「2回送ります」', async () => {
  const sent: string[] = [], asked: PressAsk[] = []
  let n = 0
  const { writer } = world({ press: { sha256Hex: sha, ask: async q => { asked.push(q); return { kind: 'pressed', seq: asked.length } } }, permit: () => (++n === 2 ? { kind: 'refused', code: 'BROWSER_ALREADY_SENT' } : { kind: 'ok', value: { write: n, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 } }) })
  await writer.hold(onPage(sent))
  await writer.hold(onPage(sent))
  assert.deepEqual(asked.map(q => [q.resend === true, q.again === true]), [[false, false], [false, true], [true, false]])
})
