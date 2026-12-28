/**
 * The page where a person approves the acceptance cases (`acb-kit cases approve`, case-approve.ts writes). Local, once and
 * short-lived (press-page.ts): the AI that wrote the cases runs this command too, and must not be able to press for them.
 * Only the cases it showed can be answered, and only the ones that passed the test company can be approved.
 *
 * One press approves every shown case not marked ［違う］ (owner: cut presses from the start); a case marked takes a
 * note instead, kept for the AI.
 */
import { PRESS_PAGE_MINUTES, esc, servePressPage, type PressPage } from './press-page'
import type { AcceptanceCase } from './real/cases'

export const APPROVE_PAGE_MINUTES = PRESS_PAGE_MINUTES

export interface ShownCase { c: AcceptanceCase; pass: boolean; failure: string | null }
export interface PageAnswer { by: string; ok: Array<{ file: string; fingerprint: string }>; wrong: Array<{ file: string; note: string }> }
export type ApprovePage = PressPage<PageAnswer>

/** A step as one line close to how it is written (`{ as: u-tamura, compute: …, expect: {…} }`); a text that would read as a number or as empty is quoted. */
export function stepLine(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stepLine).join(', ')}]`
  if (v !== null && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${k}: ${stepLine(x)}`).join(', ')} }`
  return typeof v === 'string' ? (/^(?:|null|true|false|[-+]?[\d.]+)$/.test(v) ? JSON.stringify(v) : v) : String(v)
}

const KIND_WORDS: Record<AcceptanceCase['kind'], string> = { example: 'こうなる例', counterexample: 'こうならない例' }

export function pageHtml(shown: readonly ShownCase[], by: string, nonce: string): string {
  const rows = shown.map((s, i) => `
<li class="case" data-file="${esc(s.c.file)}" data-fingerprint="${esc(s.c.fingerprint)}" data-pass="${s.pass}">
  <div class="head"><b>${esc(s.c.name)}</b><span class="tag">${KIND_WORDS[s.c.kind]}</span>${s.c.approval === 'changed' ? '<span class="tag warn">承認のあとで変わりました</span>' : ''}</div>
  ${s.c.example ? `<p class="says">例：${esc(s.c.example.says)}<br><small>${esc(s.c.example.story.id)}（第 ${s.c.example.story.version} 版）・見本の会社 ${esc(s.c.example.start)}</small></p>` : ''}
  ${s.pass ? '<p class="ok">テスト会社で、このとおりに動きました。</p>' : `<p class="ng">テスト会社で、このとおりに動きませんでした。直してからでないと認められません。${s.failure ? `<br><small>${esc(s.failure)}</small>` : ''}</p>`}
  <details${s.c.example ? ' open' : ''}><summary>手順と、期待する結果（${s.c.steps.length}）</summary><ol>${s.c.steps.map(st => `<li><code>${esc(stepLine(st.raw))}</code></li>`).join('')}</ol></details>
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
.says { margin: 6px 0; white-space: pre-wrap; } .warn { color: #92400e; border-color: #f2c98b; } .ok { color: #166534; margin: 4px 0; } .ng { color: #9f1239; margin: 4px 0; }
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
export function serveApprovePage(shown: readonly ShownCase[], by: string, check: (a: PageAnswer) => string | null, minutes = APPROVE_PAGE_MINUTES): Promise<ApprovePage> {
  return servePressPage(nonce => pageHtml(shown, by, nonce), body => {
    const answer = answerOf(body, shown)
    return typeof answer === 'string' ? answer : check(answer) ?? answer
  }, minutes)
}
