// The trial's practice site: one application form that behaves like the troublesome ones — a dialog, a text
// field, a select, a radio, a textarea, a confirm step that asks the server, and a last button with no form
// behind it (a script sends). Everything received is written to a log, so that what really arrived can be
// checked. Invented content; it keeps nothing and reaches nothing. It listens on this computer only; the
// trial app alone is pointed at it under the practice name (lib.mjs `electronStandIn`).
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { PRACTICE } = createRequire(import.meta.url)('./press.cjs')

export const FIELDS = ['subject', 'amount', 'category', 'pay', 'reason']

const PAGE = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>練習用の申請</title>
<style>
body{font:15px/1.7 sans-serif;margin:32px;max-width:640px}
label,fieldset{display:block;margin:12px 0}
input[type=text],select,textarea{display:block;width:100%;box-sizing:border-box;padding:6px;font:inherit}
dialog{width:520px;border:1px solid #999;border-radius:8px;padding:24px}
button{font:inherit;padding:6px 16px;margin-right:8px}
th{text-align:left;padding-right:16px;vertical-align:top}
.error{color:#b00020}
</style></head><body>
<h1>練習用の申請</h1>
<p>これは練習の画面です。どこにも送られません。</p>
<button type="button" id="new">新しく申請する</button>
<p id="done" role="status"></p>
<dialog id="box" aria-label="申請書">
  <div id="edit">
    <h2>申請書</h2>
    <label>件名<input type="text" id="subject" name="subject"></label>
    <label>金額（円）<input type="text" id="amount" name="amount" inputmode="numeric"></label>
    <label>区分<select id="category" name="category"><option value="">選んでください</option><option>備品</option><option>交通費</option><option>研修</option></select></label>
    <fieldset><legend>支払い方法</legend>
      <label><input type="radio" name="pay" value="立替"> 立替</label>
      <label><input type="radio" name="pay" value="請求書払い"> 請求書払い</label>
    </fieldset>
    <label>理由<textarea id="reason" name="reason" rows="3"></textarea></label>
    <p class="error" id="error" role="alert"></p>
    <button type="button" id="check">入力内容の確認</button><button type="button" id="close">閉じる</button>
  </div>
  <div id="confirm" hidden>
    <h2>入力内容の確認</h2>
    <table id="shown"></table>
    <button type="button" id="apply">申請する</button><button type="button" id="back">戻る</button>
  </div>
</dialog>
<script>
const $ = id => document.getElementById(id)
const post = async (path, values) => {
  const res = await fetch(path, { method: 'POST', body: new URLSearchParams(values) })
  return { ok: res.ok, body: await res.json() }
}
const values = () => ({
  subject: $('subject').value, amount: $('amount').value, category: $('category').value,
  pay: document.querySelector('input[name=pay]:checked')?.value ?? '', reason: $('reason').value,
})
const step = name => { $('edit').hidden = name !== 'edit'; $('confirm').hidden = name !== 'confirm' }
let checked = null
$('new').onclick = () => { step('edit'); $('box').showModal() }
$('close').onclick = () => $('box').close()
$('back').onclick = () => step('edit')
$('check').onclick = async () => {
  const { ok, body } = await post('/api/check', values())
  $('error').textContent = ok ? '' : body.message
  if (!ok) return
  checked = body
  $('shown').replaceChildren(...body.rows.map(([label, value]) => {
    const row = document.createElement('tr')
    row.append(Object.assign(document.createElement('th'), { textContent: label }), Object.assign(document.createElement('td'), { textContent: value }))
    return row
  }))
  step('confirm')
}
$('apply').onclick = async () => {
  const { ok, body } = await post('/api/apply', { ...checked.values, token: checked.token })
  $('box').close()
  $('done').textContent = ok ? '申請しました。受付番号 ' + body.number : body.message
}
</script></body></html>`

const LABELS = { subject: '件名', amount: '金額', category: '区分', pay: '支払い方法', reason: '理由' }

/** What `log` is given: the step and the fields exactly as they arrived. */
export function practiceHandler(log) {
  const waiting = new Set()
  let accepted = 0
  const answer = (res, status, body, type = 'application/json') => {
    res.writeHead(status, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' })
    res.end(typeof body === 'string' ? body : JSON.stringify(body))
  }
  return (req, res) => {
    const { pathname } = new URL(req.url, `https://${PRACTICE.host}`)
    if (req.method === 'GET') return pathname === '/' ? answer(res, 200, PAGE, 'text/html') : answer(res, 404, { message: 'ありません' })
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', d => { raw += d; if (raw.length > 100_000) req.destroy() })
    req.on('end', () => {
      const got = Object.fromEntries(new URLSearchParams(raw))
      log({ path: pathname, fields: got })
      const missing = FIELDS.filter(name => !got[name]?.trim()).map(name => LABELS[name])
      if (pathname !== '/api/check' && pathname !== '/api/apply') return answer(res, 404, { message: 'ありません' })
      if (missing.length) return answer(res, 400, { message: `${missing.join('、')}を入れてください` })
      const values = Object.fromEntries(FIELDS.map(name => [name, got[name]]))
      if (pathname === '/api/check') {
        const token = randomUUID()
        waiting.add(token)
        return answer(res, 200, { token, values, rows: FIELDS.map(name => [LABELS[name], values[name]]) })
      }
      // One confirmed content is received once.
      if (!waiting.delete(got.token)) return answer(res, 409, { message: '確認からやり直してください' })
      answer(res, 200, { number: `R-${String(++accepted).padStart(4, '0')}` })
    })
  }
}

export function startPracticeSite({ keyFile, certFile, logFile, port = PRACTICE.port }) {
  const log = row => fs.appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`, { mode: 0o600 })
  const server = https.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, practiceHandler(log))
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

// Run by the tool: node practice.mjs <key> <cert> <log>
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [keyFile, certFile, logFile] = process.argv.slice(2)
  await startPracticeSite({ keyFile, certFile, logFile })
}
