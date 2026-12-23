/**
 * The page where a person approves the acceptance cases (`acb-kit cases approve`, case-approve.ts writes). Local and
 * short-lived on purpose — the AI that wrote the cases runs this command too, and must not be able to press for them:
 *
 * - on 127.0.0.1 only, behind a one-time key that is never printed (the browser is opened with it; when it cannot be
 *   opened, the command stops instead of showing the address), refused in CI;
 * - one answer only (a second is refused), and it stops by itself after 10 minutes;
 * - only the cases it showed can be answered, and only the ones that passed the test company can be approved.
 *
 * One press approves every shown case not marked ［違う］ (owner: cut presses from the start); a case marked takes a
 * note instead, kept for the AI.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AcceptanceCase } from './real/cases'

export const APPROVE_PAGE_MINUTES = 10
const BODY_MAX = 64 * 1024

export interface ShownCase { c: AcceptanceCase; pass: boolean; failure: string | null }
export interface PageAnswer { by: string; ok: Array<{ file: string; fingerprint: string }>; wrong: Array<{ file: string; note: string }> }
export interface ApprovePage { opened: Promise<{ answer: PageAnswer } | { stopped: 'timeout' }>; url: string; close: () => void }

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** A step as one line close to how it is written (`{ as: u-tamura, compute: …, expect: {…} }`). */
export function stepLine(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stepLine).join(', ')}]`
  if (v !== null && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${k}: ${stepLine(x)}`).join(', ')} }`
  return typeof v === 'string' ? (v === '' ? '""' : v) : String(v)
}

const KIND_WORDS: Record<AcceptanceCase['kind'], string> = { example: 'こうなる例', counterexample: 'こうならない例' }

export function pageHtml(shown: readonly ShownCase[], by: string, nonce: string): string {
  const rows = shown.map((s, i) => `
<li class="case" data-file="${esc(s.c.file)}" data-fingerprint="${esc(s.c.fingerprint)}" data-pass="${s.pass}">
  <div class="head"><b>${esc(s.c.name)}</b><span class="tag">${KIND_WORDS[s.c.kind]}</span>${s.c.approval === 'changed' ? '<span class="tag warn">承認のあとで変わりました</span>' : ''}</div>
  ${s.pass ? '<p class="ok">テスト会社で、このとおりに動きました。</p>' : `<p class="ng">テスト会社で、このとおりに動きませんでした。直してからでないと認められません。${s.failure ? `<br><small>${esc(s.failure)}</small>` : ''}</p>`}
  <details><summary>手順と、期待する結果（${s.c.steps.length}）</summary><ol>${s.c.steps.map(st => `<li><code>${esc(stepLine(st.raw))}</code></li>`).join('')}</ol></details>
  <label class="wrong"><input type="checkbox" id="w${i}"> 違う</label>
  <textarea id="n${i}" hidden placeholder="どこが違うか（AI が直すときに読みます）" maxlength="2000"></textarea>
</li>`).join('')
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>受け入れのケースを認める</title>
<style nonce="${nonce}">
body { font: 14px/1.6 system-ui, sans-serif; max-width: 860px; margin: 24px auto; padding: 0 16px; color: #1b2430; }
h1 { font-size: 18px; } ul { list-style: none; padding: 0; display: grid; gap: 10px; }
.case { border: 1px solid #d7dde4; border-radius: 10px; padding: 10px 12px; } .case[data-pass="false"] { background: #f6f7f9; }
.head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; } .tag { font-size: 12px; color: #4a5666; border: 1px solid #d7dde4; border-radius: 999px; padding: 0 8px; }
.warn { color: #92400e; border-color: #f2c98b; } .ok { color: #166534; margin: 4px 0; } .ng { color: #9f1239; margin: 4px 0; }
code { font-size: 12px; overflow-wrap: anywhere; } textarea { width: 100%; min-height: 56px; margin-top: 6px; }
.bar { position: sticky; bottom: 0; background: #fff; padding: 12px 0; display: flex; gap: 12px; align-items: center; flex-wrap: wrap; border-top: 1px solid #d7dde4; }
button { font-size: 15px; font-weight: 700; padding: 8px 18px; border-radius: 8px; border: 0; background: #1d4ed8; color: #fff; cursor: pointer; } button:disabled { opacity: .5; cursor: default; }
input[type=text] { font-size: 14px; padding: 4px 8px; }
</style></head><body>
<h1>受け入れのケースを認める</h1>
<p>AI が書いたケースです。業務のとおりなら、そのまま下のボタンを押してください。違うものだけ［違う］に印をつけて、どこが違うかを書きます。</p>
<ul>${rows}</ul>
<div class="bar"><label>認める人 <input type="text" id="by" value="${esc(by)}" maxlength="40"></label><button type="button" id="go">進める</button><span id="said" role="status"></span></div>
<script nonce="${nonce}">
const cases = [...document.querySelectorAll('.case')];
const go = document.getElementById('go'), said = document.getElementById('said');
function count() {
  const ok = cases.filter((c, i) => c.dataset.pass === 'true' && !document.getElementById('w' + i).checked).length;
  const wrong = cases.filter((c, i) => document.getElementById('w' + i).checked).length;
  go.textContent = ok > 0 ? 'この ' + ok + ' 件で進める' + (wrong ? '（違う ' + wrong + ' 件は AI に戻す）' : '') : (wrong ? '違う ' + wrong + ' 件を AI に戻す' : '認められるケースがありません');
  go.disabled = ok === 0 && wrong === 0;
}
cases.forEach((c, i) => document.getElementById('w' + i).addEventListener('change', e => { document.getElementById('n' + i).hidden = !e.target.checked; count(); }));
count();
go.addEventListener('click', async () => {
  go.disabled = true;
  const body = {
    by: document.getElementById('by').value,
    ok: cases.flatMap((c, i) => c.dataset.pass === 'true' && !document.getElementById('w' + i).checked ? [{ file: c.dataset.file, fingerprint: c.dataset.fingerprint }] : []),
    wrong: cases.flatMap((c, i) => document.getElementById('w' + i).checked ? [{ file: c.dataset.file, note: document.getElementById('n' + i).value }] : []),
  };
  const r = await fetch(location.pathname + '/answer', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const t = r ? await r.json().catch(() => null) : null;
  said.textContent = t && t.said ? t.said : '送れませんでした。コマンドの画面を見てください';
  if (!r || !r.ok) go.disabled = false;
});
</script></body></html>`
}

/** What the page may be answered with: only shown cases, approvals only of passing ones, a name. */
export function answerOf(body: unknown, shown: readonly ShownCase[]): PageAnswer | string {
  if (body === null || typeof body !== 'object') return '答えの形が違います'
  const b = body as Record<string, unknown>
  if (typeof b.by !== 'string' || !Array.isArray(b.ok) || !Array.isArray(b.wrong)) return '答えの形が違います'
  const byFile = new Map(shown.map(s => [s.c.file, s]))
  const ok: PageAnswer['ok'] = []
  for (const x of b.ok) {
    const s = x && typeof x === 'object' ? byFile.get(String((x as Record<string, unknown>).file)) : undefined
    if (!s || !s.pass || (x as Record<string, unknown>).fingerprint !== s.c.fingerprint) return '見せていないケースか、認められないケースがあります'
    ok.push({ file: s.c.file, fingerprint: s.c.fingerprint })
  }
  const wrong: PageAnswer['wrong'] = []
  for (const x of b.wrong) {
    const s = x && typeof x === 'object' ? byFile.get(String((x as Record<string, unknown>).file)) : undefined
    const note = x && typeof x === 'object' ? (x as Record<string, unknown>).note : undefined
    if (!s || typeof note !== 'string' || note.length > 2000) return '見せていないケースがあります'
    wrong.push({ file: s.c.file, note })
  }
  if (new Set([...ok, ...wrong].map(x => x.file)).size !== ok.length + wrong.length) return '同じケースが2回あります'
  return { by: b.by, ok, wrong }
}

/** Serve the page until it is answered once, or for APPROVE_PAGE_MINUTES. `check` judges the answer before it is taken. */
export async function serveApprovePage(shown: readonly ShownCase[], by: string, check: (a: PageAnswer) => string | null, minutes = APPROVE_PAGE_MINUTES): Promise<ApprovePage> {
  const key = randomBytes(24).toString('hex')
  const nonce = randomBytes(16).toString('base64')
  const html = pageHtml(shown, by, nonce)
  let settle!: (v: { answer: PageAnswer } | { stopped: 'timeout' }) => void
  const opened = new Promise<{ answer: PageAnswer } | { stopped: 'timeout' }>(r => { settle = r })
  let answered = false
  const keyIs = (path: string) => {
    const got = Buffer.from(path.slice(1, 1 + key.length))
    return got.length === key.length && timingSafeEqual(got, Buffer.from(key))
  }
  const send = (res: ServerResponse, status: number, type: string, body: string) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' })
    res.end(body)
  }
  const said = (res: ServerResponse, status: number, text: string) => send(res, status, 'application/json; charset=utf-8', JSON.stringify({ said: text }))
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0]
    // Only this machine's browser, by the address it was opened at (a page elsewhere cannot post here).
    const host = req.headers.host ?? ''
    const local = /^127\.0\.0\.1:\d+$/.test(host) && (req.headers.origin === undefined || req.headers.origin === `http://${host}`)
    if (!local || !keyIs(path)) return send(res, 404, 'text/plain; charset=utf-8', 'ありません')
    const rest = path.slice(1 + key.length)
    if (req.method === 'GET' && rest === '') return send(res, 200, 'text/html; charset=utf-8', html)
    if (req.method !== 'POST' || rest !== '/answer') return send(res, 404, 'text/plain; charset=utf-8', 'ありません')
    if (answered) return said(res, 409, 'もう答えをもらいました。もう一度なら、コマンドからやり直してください')
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return said(res, 415, '答えの形が違います')
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => { size += c.length; if (size > BODY_MAX) req.destroy(); else chunks.push(c) })
    req.on('end', () => {
      if (answered) return said(res, 409, 'もう答えをもらいました')
      let body: unknown
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return said(res, 400, '答えの形が違います') }
      const answer = answerOf(body, shown)
      if (typeof answer === 'string') return said(res, 400, answer)
      const problem = check(answer)
      if (problem) return said(res, 400, problem)
      answered = true
      said(res, 200, 'もらいました。このページは閉じてかまいません')
      settle({ answer })
    })
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()) })
  const port = (server.address() as { port: number }).port
  const timer = setTimeout(() => { answered = true; settle({ stopped: 'timeout' }) }, minutes * 60_000)
  const close = () => { clearTimeout(timer); server.close(); server.closeAllConnections?.() }
  void opened.then(() => setTimeout(close, 300))
  return { opened, url: `http://127.0.0.1:${port}/${key}`, close }
}
