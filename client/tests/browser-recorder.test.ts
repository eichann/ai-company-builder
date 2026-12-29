/**
 * 「ブラウザ操作」 の記録 in the app (client/shared/browser-recorder.ts over shared/core/browser-recording.ts; agent-browser.md
 * "Recording"): what the window observes while a person records, turned into the kept form at once. The site is fictional
 * (`shop.example.test`). Guards: no password, Cookie, Authorization, CSRF / token / session field, value, link text, page
 * text or answer value reaches the recording (the whole JSON is searched); the same value is the same symbol inside one
 * recording and two recordings' symbols are unrelated (a fresh keyed hash per recording); the recording passes the
 * server's check as it is; the window's DevTools connection has one holder at a time.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserRecorder, createPageDebuggerOwner, type BrowserRecordingObservation } from '../shared/browser-recorder'
import {
  browserAddressPattern, browserJsonShape, browserKeyPattern, browserLabel, browserRecordingLine, browserRecordingHide, browserRecordingHideable, browserRecordingProblem,
  browserRecordingWithout, browserRecordingWithoutHost, BROWSER_RECORDING_LIMITS, type BrowserRecordedSend,
} from '../../shared/core/browser-recording'
import { newRecordingDigest } from '../electron/features/browser/recording'

const DOMAIN = 'shop.example.test'
const SECRETS = {
  password: 'Hunter2-correct-horse',
  cookie: 'sid=session-cookie-value-123',
  authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature',
  csrf: 'csrf-token-value-QWERTY12345',
  session: 'sess-abcdef0123456789',
  customer: '山田花子',
  email: 'hanako@example.com',
  phone: '090-1234-5678',
  endDate: '2026-12-03',
  linkText: '山田花子さんの注文',
  answerValue: 'order-secret-name',
  query: 'searched-customer-name',
}

/** One person's run: login, open an order list, change a date, save; with every secret a page could show or send. */
function run(): BrowserRecordingObservation[] {
  const action = (o: unknown): BrowserRecordingObservation => ({ kind: 'action', payload: JSON.stringify(o) })
  return [
    { kind: 'page', url: `https://${DOMAIN}/login?next=/orders&email=${encodeURIComponent(SECRETS.email)}` },
    action({ type: 'change', inputType: 'email', label: 'メールアドレス', name: 'email', value: SECRETS.email }),
    // A password field: the page's script never sends its value; a value sent anyway is not kept.
    action({ type: 'change', inputType: 'password', label: 'パスワード', name: 'login_pw', value: SECRETS.password }),
    action({ type: 'click', role: 'button', label: 'ログイン' }),
    {
      kind: 'request', id: 'r1', method: 'POST', url: `https://${DOMAIN}/session`, resourceType: 'Document',
      contentType: 'application/x-www-form-urlencoded', hasBody: true,
      body: `email=${encodeURIComponent(SECRETS.email)}&login_pw=${SECRETS.password}&_token=${SECRETS.csrf}&remember=1`,
    },
    { kind: 'response', id: 'r1', status: 302 },
    { kind: 'page', url: `https://${DOMAIN}/orders/48213?tab=detail&q=${SECRETS.query}#top` },
    {
      kind: 'request', id: 'r2', method: 'GET', url: `https://${DOMAIN}/api/orders/48213?include=items`, resourceType: 'XHR', hasBody: false,
    },
    { kind: 'response', id: 'r2', status: 200 },
    {
      kind: 'response', id: 'r2', status: 0, json: JSON.stringify({
        id: 48213, name: SECRETS.answerValue, customer: { name: SECRETS.customer, phone: SECRETS.phone },
        'hanako@example.com': true, '7731': { note: 'x' }, items: [{ id: 'X1', qty: 2 }], access_token: SECRETS.session,
        end_date: SECRETS.endDate,
      }),
    },
    // A link: its text names a person; only the address pattern is kept.
    action({ type: 'click', role: 'link', href: `https://${DOMAIN}/customers/90211`, label: SECRETS.linkText }),
    action({ type: 'change', inputType: 'date', label: '受付終了日', name: 'end_date', value: SECRETS.endDate }),
    action({ type: 'change', inputType: 'text', label: `担当メモ（${SECRETS.phone}）`, name: 'memo', value: SECRETS.customer }),
    action({ type: 'click', role: 'button', label: '保存' }),
    {
      kind: 'request', id: 'r3', method: 'POST', url: `https://${DOMAIN}/api/orders/48213`, resourceType: 'Fetch',
      contentType: 'application/json', hasBody: true,
      body: JSON.stringify({ _method: 'PATCH', end_date: SECRETS.endDate, memo: SECRETS.customer, csrf_token: SECRETS.csrf, session_id: SECRETS.session }),
    },
    { kind: 'response', id: 'r3', status: 200 },
    // A part from another host, and one the window refused.
    { kind: 'request', id: 'r4', method: 'GET', url: 'https://cdn.example-assets.test/app.js', resourceType: 'Script', hasBody: false },
    { kind: 'response', id: 'r4', status: 200 },
    { kind: 'request', id: 'r5', method: 'GET', url: 'https://tracker.example-ads.test/p?u=' + SECRETS.email, resourceType: 'Image', hasBody: false },
    // A page script calling the action channel with junk: dropped.
    { kind: 'action', payload: '{not json' },
    { kind: 'action', payload: JSON.stringify({ type: 'other', value: SECRETS.password }) },
  ] as BrowserRecordingObservation[]
}

function record(digest = newRecordingDigest()) {
  // A second between observations, and five more before each page: the person reads a page before acting on it.
  let t = 1_000
  const recorder = createBrowserRecorder({ domain: DOMAIN, digest, now: () => t })
  for (const o of run()) {
    t += o.kind === 'page' ? 6_000 : 1_000
    recorder.observe(o)
  }
  return recorder.content()
}

test('no password, Cookie, Authorization, CSRF / token / session, value, link text, page text or answer value is kept', () => {
  const content = record()
  const json = JSON.stringify(content)
  for (const [what, secret] of Object.entries(SECRETS)) assert.equal(json.includes(secret), false, `${what} must not be kept`)
  // Nor any fragment that would identify them.
  for (const piece of ['Hunter2', 'eyJhbGci', 'QWERTY', 'hanako', '山田', '1234', '48213', '90211', '7731', 'csrf_token', 'session_id', 'access_token', '_token', 'login_pw', 'searched']) {
    assert.equal(json.includes(piece), false, piece)
  }
  assert.equal(browserRecordingProblem(content, DOMAIN), null, 'the recording passes the server\'s check as it is')
})

test('what is kept: address patterns, button and field labels, field names, symbols, status, key shape, other hosts', () => {
  const { steps, hosts } = record()
  const lines = steps.map(s => {
    if (s.kind === 'page') return `page ${s.address}`
    if (s.kind === 'click') return `click ${s.target} ${s.label ?? ''} ${s.address ?? ''}`.trim()
    if (s.kind === 'input') return `input ${s.label} ${s.name} ${s.value}${s.from ? ` from ${s.from.step}:${s.from.key}` : ''}`
    return `send ${s.method}${s.override ? `(${s.override})` : ''} ${s.address} [${(s.fields ?? []).map(f => `${f.name}=${f.value}`).join(',')}] ${s.status} ${s.answerKeys?.join(',') ?? '-'} after=${s.after}`
  })
  assert.deepEqual(lines, [
    'page /login?next&email',
    'input メールアドレス email 値1',
    'input パスワード {x} secret',
    'click button ログイン',
    'send POST /session [email=値1,remember=値2] 302 - after=4',
    'page /orders/{n}?tab&q',
    'send GET /api/orders/{n}?include [] 200 {n},{n}.note,id,name,customer,customer.name,customer.phone,{x},items,items[].id,items[].qty,end_date after=null',
    'click link  /customers/{n}',
    'input 受付終了日 end_date 値3 from 7:end_date',
    'input 担当メモ({n}-{n}-{n}) memo 値4 from 7:customer.name',
    'click button 保存',
    'send POST(PATCH) /api/orders/{n} [end_date=値3,memo=値4] 200 - after=11',
  ])
  assert.deepEqual(hosts, [{ host: 'cdn.example-assets.test', loaded: true }, { host: 'tracker.example-ads.test', loaded: false }])
})

test('the same value is the same symbol inside one recording; two recordings\' symbols are unrelated', () => {
  const content = record()
  const save = content.steps.find((s): s is BrowserRecordedSend => s.kind === 'send' && s.override === 'PATCH')!
  const date = content.steps.find(s => s.kind === 'input' && s.name === 'end_date')
  assert.equal(date?.kind === 'input' && date.value, save.fields?.find(f => f.name === 'end_date')?.value)
  // A fresh keyed hash per recording: the same value never hashes alike in two recordings.
  const a = newRecordingDigest()
  const b = newRecordingDigest()
  assert.notEqual(a(SECRETS.endDate), b(SECRETS.endDate))
  assert.equal(a(SECRETS.endDate), a(SECRETS.endDate))
  // Symbols follow only the order inside their own recording.
  const one = createBrowserRecorder({ domain: DOMAIN, digest: a, now: () => 0 })
  const two = createBrowserRecorder({ domain: DOMAIN, digest: b, now: () => 0 })
  const typed = (r: typeof one, value: string) => r.observe({ kind: 'action', payload: JSON.stringify({ type: 'change', inputType: 'text', label: 'x', name: 'x', value }) })
  typed(one, 'first'); typed(one, 'second'); typed(one, 'first')
  typed(two, 'second'); typed(two, 'first')
  assert.deepEqual(one.content().steps.map(s => s.kind === 'input' && s.value), ['値1', '値2', '値1'])
  assert.deepEqual(two.content().steps.map(s => s.kind === 'input' && s.value), ['値1', '値2'])
})

test('a body the recorder cannot read keeps no field; an upload says so; a GET read twice is one line counted', () => {
  const r = createBrowserRecorder({ domain: DOMAIN, digest: newRecordingDigest(), now: () => 0 })
  r.observe({ kind: 'request', id: 'a', method: 'POST', url: `https://${DOMAIN}/upload`, resourceType: 'XHR', hasBody: true })
  r.observe({ kind: 'request', id: 'b', method: 'POST', url: `https://${DOMAIN}/raw`, resourceType: 'XHR', contentType: 'text/plain', body: SECRETS.password, hasBody: true })
  r.observe({ kind: 'request', id: 'c', method: 'GET', url: `https://${DOMAIN}/api/list?page=1`, resourceType: 'Fetch', hasBody: false })
  r.observe({ kind: 'request', id: 'd', method: 'GET', url: `https://${DOMAIN}/api/list?page=2`, resourceType: 'Fetch', hasBody: false })
  r.observe({
    kind: 'request', id: 'e', method: 'POST', url: `https://${DOMAIN}/files`, resourceType: 'XHR', hasBody: true,
    contentType: 'multipart/form-data; boundary=XyZ',
    body: `--XyZ\r\nContent-Disposition: form-data; name="title"\r\n\r\n${SECRETS.customer}\r\n--XyZ\r\nContent-Disposition: form-data; name="file"; filename="${SECRETS.customer}.pdf"\r\n\r\nPDFDATA\r\n--XyZ\r\nContent-Disposition: form-data; name="authenticity_token"\r\n\r\n${SECRETS.csrf}\r\n--XyZ--\r\n`,
  })
  // A token field whose name masks to {x} (judged on its raw name, before masking), in a form and in a multipart body.
  r.observe({ kind: 'request', id: 'f', method: 'POST', url: `https://${DOMAIN}/form`, resourceType: 'Document', contentType: 'application/x-www-form-urlencoded', body: 'csrf9f8e7d6c5b4a3210=x&qty=2', hasBody: true })
  r.observe({
    kind: 'request', id: 'g', method: 'POST', url: `https://${DOMAIN}/multi`, resourceType: 'XHR', hasBody: true, contentType: 'multipart/form-data; boundary=B',
    body: '--B\r\nContent-Disposition: form-data; name="session9f8e7d6c5b4a3210"\r\n\r\nv\r\n--B--\r\n',
  })
  const content = r.content()
  const sends = content.steps.filter((s): s is BrowserRecordedSend => s.kind === 'send')
  assert.deepEqual(sends.map(s => [s.address, s.fields?.map(f => `${f.name}=${f.value}`) ?? null, s.count]), [
    ['/upload', null, 1], ['/raw', null, 1], ['/api/list?page', [], 2], ['/files', ['title=値1', 'file=file'], 1],
    ['/form', ['qty=値2'], 1], ['/multi', [], 1],
  ])
  const json = JSON.stringify(content)
  for (const secret of [SECRETS.password, SECRETS.customer, SECRETS.csrf, 'PDFDATA', 'authenticity']) assert.equal(json.includes(secret), false, secret)
  assert.equal(browserRecordingProblem(content, DOMAIN), null)
})

test('deleting lines clears what pointed at them, and the result still passes the server\'s check', () => {
  const content = record()
  const clicks = content.steps.filter(s => s.kind === 'click' && s.target === 'button').map(s => s.id)
  const answer = content.steps.find(s => s.kind === 'send' && s.method === 'GET')!.id
  const left = browserRecordingWithout(content, [...clicks, answer])
  assert.equal(left.steps.some(s => [...clicks, answer].includes(s.id)), false)
  for (const s of left.steps) {
    if (s.kind === 'send') { assert.equal(s.after, null); for (const f of s.fields ?? []) assert.equal(f.from, null) }
    if (s.kind === 'input') assert.equal(s.from, null)
  }
  assert.equal(browserRecordingProblem(left, DOMAIN), null)
})

test('the window\'s DevTools connection: the AI\'s gate and a recording never hold it together', () => {
  const owner = createPageDebuggerOwner()
  assert.equal(owner.claim('recording'), true)
  assert.equal(owner.claim('ai'), false, 'the AI cannot take the window while it records')
  owner.release('ai')
  assert.equal(owner.holder(), 'recording', 'the AI letting go does not end a recording')
  owner.release('recording')
  assert.equal(owner.claim('ai'), true)
  assert.equal(owner.claim('recording'), false, 'no recording while the AI operates')
  assert.equal(owner.claim('ai'), true, 'the holder may ask again')
})


test('addresses and keys keep only plain lowercase words: names, tokens, capitals, dots, digits are masked whole (review of #846)', () => {
  const a = (path: string) => browserAddressPattern(`https://${DOMAIN}${path}`, DOMAIN)
  assert.equal(a('/users/yamada.taro/edit'), '/users/{x}/edit')
  assert.equal(a('/invite/Kx7Pq2Rt9mZ'), '/invite/{x}')
  assert.equal(a('/reset/KxPqRtmZabcdQw'), '/reset/{x}', 'a letters-only token with capitals')
  assert.equal(a('/reset/abcdefghijklmnopqrstuvwxyz'), '/reset/{x}', 'longer than 24')
  assert.equal(a('/orders/48213/a1b2'), '/orders/{n}/{x}', 'digits mask a whole segment, never digit by digit')
  assert.equal(a('/顧客/山田'), '/{x}/{x}')
  assert.equal(a('/search/tanaka?Name=x&page=2'), '/search/tanaka?{x}&page', 'a lowercase name passes: the person hides it')
  assert.equal(browserKeyPattern('user[Tanaka][phone]'), 'user[{x}][phone]')
  assert.equal(browserKeyPattern('items[0][name]'), 'items[{n}][name]')
  assert.equal(browserKeyPattern('createdAt', true), '{x}', 'a capital anywhere is masked')
  assert.equal(browserKeyPattern('_method'), '_method')
})

test('keys that are data — many of one shape in an object — are kept as {k}; a label keeps no digit at all', () => {
  const customers = Object.fromEntries(['yamada', 'tanaka', 'suzuki', 'sato', 'ito', 'kato'].map(n => [n, { phone: 'x', email: 'y' }]))
  assert.deepEqual(browserJsonShape({ customers, total: 6 }).keys, ['customers', 'customers.{k}', 'customers.{k}.phone', 'customers.{k}.email', 'total'])
  const five = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(n => [n, 1]))
  assert.deepEqual(browserJsonShape(five).keys, ['a', 'b', 'c', 'd', 'e'], 'five keys of one shape stay as they are')
  assert.equal(browserLabel('3件を保存'), '{n}件を保存')
  assert.equal(browserLabel('第2営業部へ'), '第{n}営業部へ')
})

test('before sending the person hides a word everywhere and removes a host; the result passes the server\'s check', () => {
  const r = createBrowserRecorder({ domain: DOMAIN, digest: newRecordingDigest(), now: () => 0 })
  r.observe({ kind: 'page', url: `https://${DOMAIN}/customers/tanaka` })
  r.observe({ kind: 'action', payload: JSON.stringify({ type: 'click', role: 'button', label: 'tanaka' }) })
  r.observe({ kind: 'request', id: 'q', method: 'POST', url: `https://${DOMAIN}/customers/tanaka/notes`, resourceType: 'Fetch', contentType: 'application/json', body: JSON.stringify({ tanaka: { memo: 'x' } }), hasBody: true })
  r.observe({ kind: 'request', id: 'h', method: 'GET', url: 'https://cdn.example-assets.test/x.js', resourceType: 'Script', hasBody: false })
  let content = r.content()
  assert.ok(browserRecordingHideable(content).some(w => w.word === 'tanaka'))
  content = browserRecordingHide(content, 'tanaka')
  assert.equal(JSON.stringify(content).includes('tanaka'), false)
  assert.equal(browserRecordingHideable(content).some(w => w.word === 'tanaka'), false)
  content = browserRecordingWithoutHost(content, 'cdn.example-assets.test')
  assert.deepEqual(content.hosts, [])
  assert.equal(browserRecordingProblem(content, DOMAIN), null)
})

test('each send says whether its query was sent exactly as kept — names only, plain words, once — the only query a Skill\'s draft may name', () => {
  const r = createBrowserRecorder({ domain: DOMAIN, digest: newRecordingDigest(), now: () => 0 })
  const post = (id: string, path: string) => r.observe({ kind: 'request', id, method: 'POST', url: `https://${DOMAIN}${path}`, resourceType: 'XHR', hasBody: false })
  post('a', '/api/labels?return')
  post('b', '/api/labels?preview=false')
  post('c', '/api/labels?preview=')
  post('d', '/api/labels?a&a')
  post('e', '/api/labels?%72eturn')
  post('f', '/api/labels')
  post('g', '/api/labels?return&full')
  const content = r.content()
  const sends = content.steps.filter((s): s is BrowserRecordedSend => s.kind === 'send')
  assert.deepEqual(sends.map(s => [s.address, s.bareQuery]), [
    ['/api/labels?return', true], ['/api/labels?preview', false], ['/api/labels?preview', false], ['/api/labels?a', false],
    ['/api/labels?return', false], ['/api/labels', false], ['/api/labels?return&full', true],
  ])
  assert.equal(content.format, 2)
  assert.equal(browserRecordingProblem(content, DOMAIN), null)
})

test('what was sent is counted past the line limit, once per request (a redirect is the same one)', () => {
  const recorder = createBrowserRecorder({ domain: DOMAIN, digest: v => v, now: () => 0 })
  for (let i = 0; i < BROWSER_RECORDING_LIMITS.steps; i++) recorder.observe({ kind: 'page', url: `https://${DOMAIN}/${i % 2 ? 'orders' : 'items'}` })
  assert.equal(recorder.lines(), BROWSER_RECORDING_LIMITS.steps)
  for (const id of ['late', 'late']) recorder.observe({ kind: 'request', id, method: 'POST', url: `https://${DOMAIN}/orders`, resourceType: 'Document', hasBody: false })
  assert.equal(recorder.full(), true)
  assert.equal(recorder.writes(), 1)
})

// ── A held window's recording (「送る前に止める」, electron/browser-send-hold.ts) ──

const heldRecorder = () => createBrowserRecorder({ domain: DOMAIN, digest: newRecordingDigest(), now: () => 0, holds: true })
const post = (id: string, path = '/requests'): BrowserRecordingObservation => ({ kind: 'request', id, method: 'POST', url: `https://${DOMAIN}${path}`, resourceType: 'Fetch', contentType: 'application/json', hasBody: true, body: '{"title":"x"}' })
let nth = 0
const answered = (stopped: boolean, path = '/requests', order = ++nth): BrowserRecordingObservation => ({ kind: 'held', method: 'POST', url: `https://${DOMAIN}${path}`, nth: order, stopped })
const heldOf = (r: ReturnType<typeof createBrowserRecorder>) => r.content().steps.flatMap(s => (s.kind === 'send' ? [s.held] : []))

test('a held window says of every send whether it was stopped, in its own format; an ordinary one says nothing new', () => {
  const r = heldRecorder()
  // Told before or after the page's own account of it: the same line either way.
  for (const o of [post('a', '/confirm'), answered(false, '/confirm'), { kind: 'response', id: 'a', status: 200 } as const, answered(true), post('b')]) r.observe(o)
  assert.deepEqual(heldOf(r), [false, true])
  assert.equal(r.writes(), 1, 'one left this computer')
  assert.equal(r.content().format, 3)
  assert.equal(browserRecordingProblem(r.content(), DOMAIN), null)
  const plain = createBrowserRecorder({ domain: DOMAIN, digest: newRecordingDigest(), now: () => 0 })
  plain.observe(post('a'))
  assert.equal(plain.content().format, 2)
  assert.deepEqual(heldOf(plain), [undefined])
})

test('called stopped only when it is sure: the counts agree, in order, and the site did not answer', () => {
  const unsure = heldRecorder()
  for (const o of [post('a'), post('b'), answered(true)]) unsure.observe(o)
  assert.deepEqual(heldOf(unsure), [false, false], 'one of two, and which is not known')
  for (const step of unsure.content().steps) assert.deepEqual([browserRecordingLine(step).kind, /分かりません/.test(browserRecordingLine(step).text)], ['送信', true], 'never 「送った」')
  const inOrder = heldRecorder()
  for (const o of [post('a'), answered(false), post('b'), answered(true)]) inOrder.observe(o)
  assert.deepEqual(heldOf(inOrder), [false, true])
  // The first waited for the person while the page's next one to the same address was stopped at once.
  const crossed = heldRecorder()
  for (const o of [post('a'), post('b'), answered(true, '/requests', 902), answered(false, '/requests', 901)]) crossed.observe(o)
  assert.deepEqual(heldOf(crossed), [false, true])
  const answeredBySite = heldRecorder()
  for (const o of [post('a'), answered(true), { kind: 'response', id: 'a', status: 200 } as const]) answeredBySite.observe(o)
  assert.deepEqual(heldOf(answeredBySite), [false])
})

test('a send with a file: the page\'s own account has no names, so the hold\'s are used, a secret field and every value left out', () => {
  const body = ['--b1', 'Content-Disposition: form-data; name="title"', '', SECRETS.customer, '--b1', 'Content-Disposition: form-data; name="login_password"', '', SECRETS.password,
    '--b1', `Content-Disposition: form-data; name="quote"; filename="${SECRETS.answerValue}.pdf"`, 'Content-Type: application/pdf', '', '', '--b1--', ''].join('\r\n')
  const r = heldRecorder()
  r.observe({ kind: 'request', id: 'a', method: 'POST', url: `https://${DOMAIN}/requests`, resourceType: 'Document', contentType: 'multipart/form-data; boundary=b1', hasBody: true })
  r.observe({ kind: 'held', method: 'POST', url: `https://${DOMAIN}/requests`, nth: 1, stopped: true, body })
  const send = r.content().steps[0] as BrowserRecordedSend
  assert.deepEqual([send.held, send.fields?.map(f => f.name).sort()], [true, ['quote', 'title']])
  assert.equal(browserRecordingProblem(r.content(), DOMAIN), null)
  for (const secret of [SECRETS.customer, SECRETS.password, SECRETS.answerValue]) assert.equal(JSON.stringify(r.content()).includes(secret), false)
})

test('another host\'s send and its answer leave only the host\'s name: a login frame of another site is not recorded', () => {
  const recorder = createBrowserRecorder({ domain: DOMAIN, digest: newRecordingDigest(), now: () => 1_000 })
  recorder.observe({ kind: 'page', url: `https://${DOMAIN}/login` })
  recorder.observe({ kind: 'request', id: 'x1', method: 'POST', url: 'https://login.example-idp.test/session/abc', resourceType: 'XHR', contentType: 'application/json', hasBody: true, body: JSON.stringify({ loginName: 'frame-user-9', passphrase: 'frame-pass-9' }) })
  recorder.observe({ kind: 'response', id: 'x1', status: 200 })
  recorder.observe({ kind: 'finished', id: 'x1' })
  recorder.observe({ kind: 'response', id: 'x1', status: 0, json: JSON.stringify({ issued: 'frame-token-9' }) })
  const { steps, hosts } = recorder.content()
  assert.deepEqual(steps.map(s => s.kind), ['page'])
  assert.deepEqual(hosts, [{ host: 'login.example-idp.test', loaded: true }])
  assert.doesNotMatch(JSON.stringify(recorder.content()), /frame-|loginName|passphrase|issued|session/)
})
