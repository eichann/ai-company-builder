/**
 * "Sent" rests on what the site shows (owner decision 2026-12-23; client/shared/browser-after-send.ts and the writer's
 * use of it, client/electron/features/browser/frame-writes.ts). What is protected:
 * - a site that answers 200 with its form and an error (Google Forms, most server-rendered forms) is never told
 *   「送りました」: the write is `unknown` (`page-unclear`), the run sends nothing more, nothing is sent again;
 * - the pages of the usual kinds that did take it — a thank-you page, a form cleared with a message, an edit page that
 *   keeps its values and says 「保存しました」 — are still `done`, as before; a JSON answer is not judged at all;
 * - the page gets the site's answer first (its flow goes on), the result is reported only after the page was judged,
 *   and the next write waits for that.
 * The pages are run through the real probe in jsdom (no layout: every element counts as shown).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_AFTER_SEND_SCRIPT, isPageAnswer, judgeAfterSend, readAfterSendProbe, type AfterSendProbe } from '../shared/browser-after-send'
import { createFrameWriter, type FrameWritesApi } from '../electron/features/browser/frame-writes'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { BrowserWriteSteps, HeldPageWrite, WorkFrame } from '../shared/browser-frame-writes'

function probe(body: string): AfterSendProbe | null {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: 'https://forms.example.test/form' })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[] } }; eval(s: string): unknown }
  w.Element.prototype.getClientRects = function (this: { closest(s: string): unknown }) { return this.closest('[hidden]') ? [] : [{ x: 0, y: 0, width: 10, height: 10 }] }
  return readAfterSendProbe(w.eval(BROWSER_AFTER_SEND_SCRIPT))
}

const FORM = (name: string, note: string, extra = '') => `<form>
  <label for="n">お名前</label><input id="n" value="${name}">
  <label for="t">ご相談の内容</label><textarea id="t">${note}</textarea>${extra}<button>送信</button></form>`
const BEFORE = FORM('山田 花子', '見積りの件')

/** The usual kinds of page after a send, and what the person should be asked. */
const KINDS: Array<{ kind: string; after: string; want: 'sent' | 'unclear' }> = [
  { kind: 'a thank-you page (the form gone)', after: '<h1>回答を記録しました</h1><a href="/form">別の回答を送信</a>', want: 'sent' },
  { kind: 'the same page, the form cleared, a message', after: `<p role="status">送信しました</p>${FORM('', '')}`, want: 'sent' },
  { kind: 'an edit page that keeps its values and says it saved', after: `<div role="status">保存しました</div>${BEFORE}`, want: 'sent' },
  { kind: 'the form returned with an error (Google Forms: role=alert, values kept)', after: FORM('山田 花子', '見積りの件', '<div role="alert">これは必須の質問です</div>'), want: 'unclear' },
  { kind: 'the form returned, a field marked wrong', after: FORM('山田 花子', '見積りの件', '<input aria-invalid="true" aria-label="メール" value="x">'), want: 'unclear' },
  { kind: 'the form returned with its values and a plain error text', after: `<p class="err">入力に誤りがあります</p>${BEFORE}`, want: 'unclear' },
  { kind: 'the same form with the values, nothing said (a silent save — asked)', after: BEFORE, want: 'unclear' },
  { kind: 'an error shown with the form cleared (a check that failed)', after: `<div role="alert">送信に失敗しました</div>${FORM('', '')}`, want: 'unclear' },
]

test('the page after a send: what is taken stays 「送りました」, what shows the form as entered or an error is asked', () => {
  const before = probe(BEFORE)
  assert.ok(before && before.fields.length === 2, 'the probe sees the fields that hold something')
  for (const k of KINDS) assert.equal(judgeAfterSend(before, probe(k.after)), k.want, k.kind)
  // The measure the owner asked for: of the kinds a working site shows, only the silent save is asked wrongly.
  const working = KINDS.filter(k => k.want === 'sent').length
  assert.equal(working, 3)
})

test('the probe never carries what a field holds, and is read strictly', () => {
  const p = probe(FORM('山田 花子', '見積りの件'))!
  assert.equal(JSON.stringify(p).includes('山田'), false)
  assert.equal(JSON.stringify(p).includes('見積り'), false)
  assert.equal(probe('<input type="password" value="secret-pw">')!.fields.length, 0, 'a password field is not looked at')
  for (const bad of [null, '', '{', '{"path":"/","fields":[],"invalid":0,"errors":0}', '{"path":"/","fields":[{"name":"a","held":"xyz!"}],"invalid":0,"errors":0,"taken":0}']) {
    assert.equal(readAfterSendProbe(bad), null, String(bad))
  }
  // A page that could not be read is asked; no form before and no sign after is sent.
  assert.equal(judgeAfterSend(probe(BEFORE), null), 'unclear')
  assert.equal(judgeAfterSend(null, probe('<p>ok</p>')), 'sent')
  // An alert standing on the page before the send is not this send's error; a new one is.
  const standing = '<div role="alert">* は必須の項目です</div>'
  assert.equal(judgeAfterSend(probe(standing + BEFORE), probe(standing + FORM('', ''))), 'sent')
  assert.equal(judgeAfterSend(probe(standing + BEFORE), probe(standing + '<div role="alert">送信に失敗しました</div>' + FORM('', ''))), 'unclear')
  // A 「保存しました」 left from an earlier save does not speak for this send: the same form as entered is still asked.
  const saved = '<div role="status">保存しました</div>'
  assert.equal(judgeAfterSend(probe(saved + BEFORE), probe(saved + BEFORE)), 'unclear')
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

function world(answer: { status: number; body: string; headers: Array<[string, string]> }, after: () => string) {
  const calls: string[] = []
  let n = 0
  const api: FrameWritesApi = {
    async framePermit(_c, _r, body) { n++; calls.push('permit'); return { kind: 'ok', value: { write: n, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 } } },
    async frameReport(_c, _r, body) { calls.push(`report ${body.write} ${body.result}${body.reason ? ` ${body.reason}` : ''}`); return { kind: 'ok', value: {} } as BrowserLinesAnswer },
  } as FrameWritesApi
  let page = BEFORE
  let release: () => void = () => {}
  const settledGate = new Promise<void>(resolve => { release = resolve })
  const writer = createFrameWriter({
    companyId: 'c-1', runId: 'fr-1', host: HOST, frames: [{ ...frame }], api, going: () => true, stepsSoFar: () => 0,
    afterSend: {
      async probe() { calls.push('probe'); return JSON.stringify(probe(page)) },
      async settled() { calls.push('settle'); await settledGate; page = after() },
    },
  })
  const held = (body: string): HeldPageWrite => ({
    method: 'POST', url: `https://${HOST}/form/response`, contentType: 'application/x-www-form-urlencoded', body: { kind: 'text', text: body },
    async send(steps: BrowserWriteSteps) {
      if (!(await steps.ready()) || !steps.beforeSend()) return { sent: false, stage: 'ready' }
      calls.push('sent')
      return { sent: true, answer: { ...answer, bytes: new TextEncoder().encode(answer.body) } }
    },
  })
  return { writer, calls, held, release }
}

test('a page answer: the page gets it first; the result is told only once that page was judged; the next write waits', async () => {
  const w = world({ status: 200, body: '<html>form</html>', headers: HTML }, () => FORM('山田 花子', '見積りの件', '<div role="alert">これは必須の質問です</div>'))
  const toPage = await w.writer.hold(w.held('entry.1=a'))
  assert.equal(toPage.kind, 'fulfill', 'the page has its answer before anything is told')
  assert.equal(w.calls.some(c => c.startsWith('report')), false)
  const second = w.writer.hold(w.held('entry.1=b'))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(w.calls.filter(c => c === 'permit').length, 1, 'the next write waits for the judgment')
  w.release()
  assert.equal((await second).kind, 'fail', 'after an unclear write the run sends nothing more')
  await w.writer.idle()
  assert.deepEqual(w.calls.filter(c => c.startsWith('report')), ['report 1 unknown page-unclear'])
  assert.equal(w.calls.filter(c => c === 'sent').length, 1, 'never sent again')
  assert.deepEqual([w.writer.records()[0].outcome, w.writer.records()[0].why], ['unknown', 'page-unclear'])
  assert.equal(w.writer.locked(), true)
})

test('a page answer showing the form gone is done as before; a JSON answer is never judged', async () => {
  const thanks = world({ status: 200, body: '<html>thanks</html>', headers: HTML }, () => '<h1>回答を記録しました</h1>')
  await thanks.writer.hold(thanks.held('entry.1=a'))
  thanks.release()
  await thanks.writer.idle()
  assert.deepEqual(thanks.calls.filter(c => c.startsWith('report')), ['report 1 done'])
  assert.equal(thanks.writer.locked(), false)
  const json = world({ status: 200, body: '{"ok":true}', headers: [['content-type', 'application/json']] }, () => BEFORE)
  await json.writer.hold(json.held('entry.1=a'))
  await json.writer.idle()
  assert.deepEqual(json.calls.filter(c => c.startsWith('report')), ['report 1 done'])
  assert.equal(json.calls.includes('settle'), false, 'a JSON answer is not waited on')
  // Post, then a redirect within the site: the page it leads to is judged (back to the form with an error: asked).
  const back = world({ status: 303, body: '', headers: [['location', '/form?error=1']] }, () => FORM('', '', '<div role="alert">送信に失敗しました</div>'))
  await back.writer.hold(back.held('entry.1=a'))
  back.release()
  await back.writer.idle()
  assert.deepEqual(back.calls.filter(c => c.startsWith('report')), ['report 1 unknown page-unclear'])
})

test('the AI is never told 「送りました」 for it: it hears that it is unclear and that the person answers on the card', async () => {
  const { workWordsForAi } = await import('../shared/browser-frame-writes')
  const words = workWordsForAi({ kind: 'unknown', page: true }, [], [])
  assert.match(words, /送れたか分かりません/)
  assert.match(words, /［済んでいた］か［されていなかった］/)
  assert.notEqual(words, workWordsForAi({ kind: 'unknown' }, [], []))
})
