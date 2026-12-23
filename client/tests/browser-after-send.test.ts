/**
 * "Sent" rests on what the site shows (owner decision 2026-12-23; client/shared/browser-after-send.ts and the writer's
 * use of it, client/electron/features/browser/frame-writes.ts). What is protected:
 * - evidence against (an error newly shown, a sign-in page, the same form back as this run entered it, a confirmation
 *   step's form followed by a filled form, a page that could not be read) makes the write unknown: never 「送りました」,
 *   the run sends nothing more, nothing is sent again — and it always wins over a "taken" notice;
 * - a notice new since the send that says the site took it (not negated, not a draft) is `taken`;
 * - anything else is `accepted`: the run goes on, the words claim only that the site accepted it;
 * - no label's text (which may wrap a field and what was typed in it) and no value leave the page through the probe;
 * - only a page load's send is judged; the page gets its answer first; the next write waits; the judgment ends inside the
 *   server's time; a stop during it keeps the known answer.
 * The pages are run through the real probe in jsdom (no layout: every element not under [hidden] counts as shown).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_AFTER_SEND_SCRIPT, isPageAnswer, judgeAfterSend, readAfterSendProbe } from '../shared/browser-after-send'
import { createFrameWriter, type FrameWritesApi } from '../electron/features/browser/frame-writes'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { BrowserWriteSteps, HeldPageWrite, WorkFrame } from '../shared/browser-frame-writes'

type Win = { Element: { prototype: object }; HTMLElement: { prototype: object } }
function layout(w: Win) {
  Object.defineProperty(w.Element.prototype, 'getClientRects', { configurable: true, value(this: { closest(s: string): unknown }) { return this.closest('[hidden]') ? [] : [{ x: 0, y: 0, width: 10, height: 10 }] } })
  // jsdom has no innerText: the text as written stands for it.
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { configurable: true, get(this: { textContent: string | null }) { return this.textContent ?? '' } })
}

/** The page `body` as the probe reads it; `typed`: values the run put into fields (by id) after the page loaded. */
function probeText(body: string, typed: Record<string, string> = {}, frame?: string): unknown {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: 'https://forms.example.test/form' })
  const w = dom.window as unknown as Win & { document: Document; eval(s: string): unknown }
  layout(w)
  if (frame !== undefined) {
    const f = w.document.createElement('iframe')
    w.document.body.appendChild(f)
    const fw = (f as HTMLIFrameElement).contentWindow as unknown as Win & { document: Document }
    layout(fw)
    fw.document.body.innerHTML = frame
    for (const [id, v] of Object.entries(typed)) { const el = fw.document.getElementById(id) as HTMLInputElement | null; if (el) el.value = v }
  }
  for (const [id, v] of Object.entries(typed)) { const el = w.document.getElementById(id) as HTMLInputElement | null; if (el) el.value = v }
  return w.eval(BROWSER_AFTER_SEND_SCRIPT)
}
const probe = (body: string, typed?: Record<string, string>, frame?: string) => readAfterSendProbe(probeText(body, typed, frame))

const FORM = (name = '', note = '', extra = '') => `<form>
  <label for="name">お名前</label><input id="name" name="name" value="${name}">
  <label for="note">ご相談の内容</label><textarea id="note" name="note">${note}</textarea>${extra}<button>送信</button></form>`
const TYPED = { name: '架空 花子', note: '見積りの件' }
/** The form as the run left it right before the send. */
const BEFORE = () => probe(FORM(), TYPED)!

const KINDS: Array<{ kind: string; after: string; want: 'taken' | 'accepted' | 'unclear' }> = [
  { kind: 'a thank-you page', after: '<h1>回答を記録しました</h1><a href="/form">別の回答を送信</a>', want: 'taken' },
  { kind: 'the same page cleared, a message', after: `<p role="status">送信しました</p>${FORM()}`, want: 'taken' },
  { kind: 'a plain page that says nothing', after: '<h1>お問い合わせ</h1><p>担当者からご連絡します</p>', want: 'accepted' },
  { kind: 'a confirmation page before the real send (only hidden fields)', after: '<p>以下の内容でよろしいですか</p><form><input type="hidden" name="name" value="架空 花子"><button>送信する</button></form>', want: 'accepted' },
  { kind: 'a maintenance page', after: '<h1>メンテナンス中です</h1>', want: 'accepted' },
  { kind: 'the form back with its values and an error (Google Forms)', after: FORM('架空 花子', '見積りの件', '<div role="alert">これは必須の質問です</div>'), want: 'unclear' },
  { kind: 'the form back with its values and a plain error text', after: `<p>入力に誤りがあります</p>${FORM('架空 花子', '見積りの件')}`, want: 'unclear' },
  { kind: 'the form back as entered with 保存しました (a notice never beats a kept form)', after: `<div role="status">保存しました</div>${FORM('架空 花子', '見積りの件')}`, want: 'unclear' },
  { kind: 'an error shown with the form cleared', after: `<div role="alert">送信に失敗しました</div>${FORM()}`, want: 'unclear' },
  { kind: 'a field newly marked wrong', after: FORM('', '', '<input aria-invalid="true" name="mail" value="x">'), want: 'unclear' },
]

test('the page after a send: against wins, a new "taken" sentence is taken, anything else is only accepted', () => {
  const before = BEFORE()
  assert.equal(before.fields.length, 2)
  assert.ok(before.fields.every(f => f.entered))
  for (const k of KINDS) assert.equal(judgeAfterSend(before, probe(k.after))?.kind, k.want, k.kind)
})

test('a negated, draft or already-done sentence is not "taken" (independent review H1)', () => {
  const before = BEFORE()
  for (const said of ['登録が完了していません', '保存されませんでした', 'Your changes could not be saved', 'Submission unsuccessful', 'This form was already submitted', '下書きを保存しました']) {
    assert.notEqual(judgeAfterSend(before, probe(`<p>${said}</p>`))?.kind, 'taken', said)
  }
  // A notice standing on the page before the send (an earlier save's) does not speak for this one (Codex review).
  const earlier = '<div role="status">保存しました</div>'
  assert.equal(judgeAfterSend(probe(earlier + FORM(), TYPED), probe(earlier + FORM()))?.kind, 'accepted')
  // A plain element saying 保存しました counts, when the form did not come back (M3).
  assert.equal(judgeAfterSend(before, probe('<p>保存しました</p>'))?.kind, 'taken')
})

test('no label text leaves the page, and an error put into a wrapping label does not hide the kept form (H2, H3)', () => {
  const wrapped = (note: string, extra = '') => `<form><label>ご相談の内容${extra}<textarea id="note" name="note">${note}</textarea></label><button>送信</button></form>`
  const text = String(probeText(wrapped(''), { note: '社外秘の相談 0123' }))
  assert.equal(text.includes('社外秘'), false)
  assert.equal(text.includes('0123'), false)
  assert.equal(text.includes('ご相談'), false, 'the label\'s own text is not the key either')
  const before = probe(wrapped(''), { note: '社外秘の相談 0123' })
  assert.equal(judgeAfterSend(before, probe(wrapped('社外秘の相談 0123', '<span>（入力に誤りがあります）</span>')))?.kind, 'unclear')
  assert.equal(String(probeText('<input type="password" id="pw">', { pw: 'secret-pw' })).includes('secret'), false)
})

test('unreadable, a confirmation step answered by a filled form, a form in a same-origin frame (H5)', () => {
  assert.deepEqual(judgeAfterSend(null, probe('<p>ok</p>')), { kind: 'unclear', why: 'unread' })
  assert.deepEqual(judgeAfterSend(BEFORE(), null), { kind: 'unclear', why: 'unread' })
  for (const bad of [null, '', '{', '{"fields":[],"invalid":0,"errors":0,"taken":0}', '{"fields":[{"key":"a","held":"zz!","entered":true}],"hiddenForms":0,"invalid":0,"errors":0,"taken":0}']) {
    assert.equal(readAfterSendProbe(bad), null, String(bad))
  }
  const confirmStep = probe('<p>内容の確認</p><form><input type="hidden" name="name" value="架空 花子"><button>送信する</button></form>')
  assert.equal(judgeAfterSend(confirmStep, probe(FORM('架空 花子', '見積りの件')))?.kind, 'unclear')
  assert.equal(judgeAfterSend(confirmStep, probe('<h1>送信しました</h1>'))?.kind, 'taken')
  // The form inside a same-origin frame is read: its values kept after the send are seen.
  const inFrame = probe('<p>外側</p>', TYPED, FORM())
  assert.equal(inFrame?.fields.length, 2)
  assert.equal(judgeAfterSend(inFrame, probe('<p>外側</p>', {}, FORM('架空 花子', '見積りの件')))?.kind, 'unclear')
})

test('sign-in page and page dialogs are evidence; only new, visible marks count; defaults left in a cleared form do not (M1–M3)', () => {
  const before = BEFORE()
  const cleared = probe(FORM())
  assert.equal(judgeAfterSend(before, cleared, { signIn: true })?.kind, 'unclear')
  assert.equal(judgeAfterSend(before, cleared, { dialogs: ['送信に失敗しました'] })?.kind, 'unclear')
  assert.equal(judgeAfterSend(before, cleared, { dialogs: ['送信しました'] })?.kind, 'taken')
  assert.equal(judgeAfterSend(before, cleared, { dialogs: ['登録が完了していません'] })?.kind, 'unclear')
  // A mark standing before the send, or a hidden one, is not this send's.
  const standing = '<div role="alert">* は必須の項目です</div><input aria-invalid="true" name="zip" value="1">'
  assert.equal(judgeAfterSend(probe(standing + FORM(), TYPED), probe(standing + FORM()))?.kind, 'accepted')
  assert.equal(judgeAfterSend(before, probe(`<div hidden><input aria-invalid="true" name="x" value="1"><div role="alert">エラー</div></div>${FORM()}`))?.kind, 'accepted')
  // A field the page came with a value in (a member's own e-mail) and a choice are not "what this run entered".
  const prefilled = (mail: string) => `<form><input id="mail" name="mail" value="${mail}"><select name="country"><option selected>日本</option></select><input id="name" name="name"><button>送信</button></form>`
  assert.equal(judgeAfterSend(probe(prefilled('a@example.test'), { name: '架空 花子' }), probe(prefilled('a@example.test')))?.kind, 'accepted')
})

test('only a page answer is judged: HTML with a body, never JSON, an empty 204 or a type not said', () => {
  assert.equal(isPageAnswer([['Content-Type', 'text/html; charset=utf-8']], '<html>'), true)
  assert.equal(isPageAnswer([['content-type', 'application/xhtml+xml']], '<html>'), true)
  assert.equal(isPageAnswer([['content-type', 'application/json']], '{}'), false)
  assert.equal(isPageAnswer([['content-type', 'text/html']], ''), false)
  assert.equal(isPageAnswer([], '<html>'), false)
})

// ── The writer ──────────────────────────────────────────────────────────────────────────────────────────────────────

const HOST = 'forms.example.test'
const frame: WorkFrame = { frame: 1, method: 'POST', path: '/form/response', query: null, fields: {}, max: 2, left: 2 }
const HTML: Array<[string, string]> = [['content-type', 'text/html; charset=utf-8']]
const AFTER_ERROR = FORM('架空 花子', '見積りの件', '<div role="alert">これは必須の質問です</div>')

interface WorldOpts { document?: boolean; before?: () => unknown; settles?: 'now' | 'gate' | 'never'; mono?: () => number }
function world(answer: { status: number; body: string; headers: Array<[string, string]> }, after: () => string, o: WorldOpts = {}) {
  const calls: string[] = []
  let n = 0
  const api = {
    async framePermit(_c: string, _r: string, body: { frame: number }) { n++; calls.push('permit'); return { kind: 'ok', value: { write: n, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } } as BrowserLinesAnswer },
    async frameReport(_c: string, _r: string, body: { write: number; result: string; reason?: string }) { calls.push(`report ${body.write} ${body.result}${body.reason ? ` ${body.reason}` : ''}`); return { kind: 'ok', value: {} } as BrowserLinesAnswer },
  } as unknown as FrameWritesApi
  let sent = false
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => { release = resolve })
  const writer = createFrameWriter({
    companyId: 'c-1', runId: 'fr-1', host: HOST, frames: [{ ...frame }], api, going: () => true, stepsSoFar: () => 0,
    ...(o.mono ? { monoMs: o.mono } : {}),
    afterSend: {
      async probe() { calls.push('probe'); return sent ? probeText(after()) : (o.before ? o.before() : probeText(FORM(), TYPED)) },
      async settled() { calls.push('settle'); if (o.settles === 'never') await new Promise(() => {}); if (o.settles !== 'now') await gate },
      dialogs: () => [],
      async signIn() { return false },
    },
  })
  const held = (body: string): HeldPageWrite => ({
    method: 'POST', url: `https://${HOST}/form/response`, contentType: 'application/x-www-form-urlencoded', body: { kind: 'text', text: body },
    document: o.document ?? true,
    async send(steps: BrowserWriteSteps) {
      if (!(await steps.ready()) || !steps.beforeSend()) return { sent: false, stage: 'ready' }
      calls.push('sent')
      sent = true
      return { sent: true, answer: { ...answer, bytes: new TextEncoder().encode(answer.body) } }
    },
  })
  return { writer, calls, held, release }
}
const page200 = { status: 200, body: '<html>form</html>', headers: HTML }

test('evidence against: the page gets its answer first, the result is told once judged (unknown, no status), the next write waits', async () => {
  const w = world(page200, () => AFTER_ERROR)
  assert.equal((await w.writer.hold(w.held('entry.1=a'))).kind, 'fulfill')
  assert.equal(w.calls.some(c => c.startsWith('report')), false)
  const second = w.writer.hold(w.held('entry.1=b'))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(w.calls.filter(c => c === 'permit').length, 1, 'the next write waits for the judgment')
  w.release()
  assert.equal((await second).kind, 'fail', 'after an unclear write the run sends nothing more')
  await w.writer.idle()
  assert.deepEqual(w.calls.filter(c => c.startsWith('report')), ['report 1 unknown page-unclear'])
  assert.equal(w.calls.filter(c => c === 'sent').length, 1, 'never sent again')
  const r = w.writer.records()[0]
  assert.deepEqual([r.outcome, r.why, r.status], ['unknown', 'page-unclear', null])
  assert.equal(w.writer.locked(), true)
})

test('taken, accepted, unreadable before; a write sent by the page\'s script is not judged; JSON is not judged', async () => {
  const run = async (after: string, o: WorldOpts = {}, answer = page200) => {
    const w = world(answer, () => after, { settles: 'now', ...o })
    await w.writer.hold(w.held('entry.1=a'))
    await w.writer.idle()
    return w
  }
  const thanks = await run('<h1>回答を記録しました</h1>')
  assert.deepEqual(thanks.calls.filter(c => c.startsWith('report')), ['report 1 done'])
  assert.equal(thanks.writer.records()[0].page, 'taken')
  const plain = await run('<h1>お問い合わせ</h1>')
  assert.equal(plain.writer.records()[0].page, 'accepted')
  assert.equal(plain.writer.locked(), false)
  const unread = await run('<h1>回答を記録しました</h1>', { before: () => null })
  assert.deepEqual(unread.calls.filter(c => c.startsWith('report')), ['report 1 unknown page-unread'])
  const script = await run(AFTER_ERROR, { document: false })
  assert.deepEqual(script.calls.filter(c => c.startsWith('report')), ['report 1 done'])
  assert.equal(script.calls.includes('probe'), false, 'a write sent by the page\'s script is not looked at')
  const json = await run(AFTER_ERROR, {}, { status: 200, body: '{"ok":true}', headers: [['content-type', 'application/json']] })
  assert.deepEqual(json.calls.filter(c => c.startsWith('report')), ['report 1 done'])
  // Post, then a redirect within the site: the page it leads to is judged.
  const back = await run(AFTER_ERROR, {}, { status: 303, body: '', headers: [['location', '/form?error=1']] })
  assert.deepEqual(back.calls.filter(c => c.startsWith('report')), ['report 1 unknown page-unclear'])
})

test('the judgment ends inside the server\'s time, also when the page never settles (M4)', async () => {
  let t = 0
  const w = world(page200, () => AFTER_ERROR, { settles: 'never', mono: () => t })
  await w.writer.hold(w.held('entry.1=a'))
  t = 60_000 // past the limit: the judgment reads the page as it is now
  const done = await Promise.race([w.writer.idle().then(() => true), new Promise(r => setTimeout(() => r(false), 2000))])
  assert.equal(done, true)
  assert.deepEqual(w.calls.filter(c => c.startsWith('report')), ['report 1 unknown page-unclear'])
})

test('a stop during the judgment keeps the site\'s known answer: accepted, told done, never unknown (M5)', async () => {
  const w = world(page200, () => AFTER_ERROR, { settles: 'never' })
  await w.writer.hold(w.held('entry.1=a'))
  await new Promise(r => setTimeout(r, 20))
  w.writer.abandon('timeout')
  await new Promise(r => setTimeout(r, 20))
  const r = w.writer.records()[0]
  assert.deepEqual([r.outcome, r.page], ['done', 'accepted'])
  assert.deepEqual(w.calls.filter(c => c.startsWith('report')), ['report 1 done'])
})

test('a page drawn late by its script is read until two reads agree (L4)', async () => {
  let reads = 0
  const w = world(page200, () => (++reads < 3 ? '<p>読み込み中</p>' : AFTER_ERROR), { settles: 'now' })
  await w.writer.hold(w.held('entry.1=a'))
  await w.writer.idle()
  assert.deepEqual(w.calls.filter(c => c.startsWith('report')), ['report 1 unknown page-unclear'])
})

test('the AI is never told 「送りました」 for a page in doubt, nor more than "accepted" for a page that proves nothing', async () => {
  const { workWordsForAi, BROWSER_WORK_WORDS: W } = await import('../shared/browser-frame-writes')
  assert.equal(workWordsForAi({ kind: 'unknown', page: true }, [], []).startsWith(W.unknownPage), true)
  assert.match(W.unknownPage, /［済んでいた］か［されていなかった］/)
  assert.equal(workWordsForAi({ kind: 'done', business: 'unconfirmed', page: 'accepted' }, [], []).startsWith(W.doneAccepted), true)
  assert.doesNotMatch(W.doneAccepted, /送りました|送れました|済みました/)
})
