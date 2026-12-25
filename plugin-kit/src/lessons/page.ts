/** The page where the FDE says of a rule ［次からも守る］ or ［今回だけ］ (press-page.ts keeps it the person's). One press, whether one rule is shown or two. */
import { CLOSED_SCRIPT, esc } from '../press-page'
import type { Proposal, Rule } from './rules'

export function pageHtml(proposals: readonly Proposal[], using: readonly Rule[], nonce: string): string {
  const many = proposals.length > 1
  const rows = proposals.map((p, i) => {
    const old = using.find(r => r.id === p.replaces)
    return `<li>${many ? `<input type="checkbox" id="p${i}" checked aria-label="次からも守る">` : ''}<label${many ? ` for="p${i}"` : ''}><b>${esc(p.text)}</b>${old ? `<small>今の決まり「${esc(old.text)}」の代わりです</small>` : ''}</label></li>`
  }).join('')
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>次からも守りますか？</title>
<style nonce="${nonce}">
body { font: 15px/1.7 system-ui, sans-serif; max-width: 640px; margin: 48px auto; padding: 0 20px; color: #1b2430; }
h1 { font-size: 16px; font-weight: 600; margin: 0; } .about { margin: 0 0 16px; color: #4a5666; font-size: 13px; } ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; }
li { display: flex; gap: 12px; align-items: flex-start; border: 1px solid #d7dde4; border-radius: 12px; padding: 18px 20px; }
li input { width: 18px; height: 18px; margin: 7px 0 0; flex: none; } b { display: block; font-size: 20px; line-height: 1.5; overflow-wrap: anywhere; }
small, .note, details { color: #4a5666; font-size: 13px; } small { display: block; margin-top: 4px; }
.bar { display: flex; gap: 12px; align-items: center; margin: 20px 0 12px; flex-wrap: wrap; }
button { font: inherit; font-weight: 700; padding: 8px 20px; border-radius: 8px; border: 1px solid #1d4ed8; background: #1d4ed8; color: #fff; cursor: pointer; }
#once { background: #fff; color: #1b2430; border-color: #c3cbd5; } button:disabled { opacity: .5; cursor: default; } details ul { gap: 4px; margin-top: 8px; } details li { border: 0; padding: 0; }
</style></head><body>
<h1>次からも守りますか？</h1>
<p class="about">画面を作る時に言われた直しから、AI がまとめた決まりの案です。</p>
<ul id="rules">${rows}</ul>
<div class="bar"><button type="button" id="keep">次からも守る</button><button type="button" id="once">今回だけ</button><span id="said" role="status"></span></div>
<p class="note">同じ業務の画面を作る AI が読みます。${many ? '人や会社の名前が入っている案は、その印を外してください。' : '人や会社の名前が入っていたら［今回だけ］に。'}</p>
${using.length ? `<details><summary>いま守っている決まり（${using.length}）</summary><ul>${using.map(r => `<li>${esc(r.text)}</li>`).join('')}</ul></details>` : ''}
<script nonce="${nonce}">
${CLOSED_SCRIPT}
const boxes = [...document.querySelectorAll('#rules input')], all = ${proposals.length};
const keep = document.getElementById('keep'), once = document.getElementById('once'), said = document.getElementById('said');
const picked = () => boxes.length ? boxes.flatMap((b, i) => b.checked ? [i] : []) : [...Array(all).keys()];
boxes.forEach(b => b.addEventListener('change', () => { keep.disabled = picked().length === 0; }));
async function answer(list) {
  keep.disabled = once.disabled = true;
  const r = await fetch(location.pathname + '/answer', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keep: list }) }).catch(() => null);
  const t = r ? await r.json().catch(() => null) : null;
  said.textContent = t && t.said ? t.said : '決まりは足していません。相談で、もう一度聞くように頼んでください';
}
keep.addEventListener('click', () => answer(picked()));
once.addEventListener('click', () => answer([]));
</script></body></html>`
}

/** Which of the shown rules to keep, by their place on the page. Empty: ［今回だけ］. */
export function answerOf(body: unknown, shown: number): { keep: number[] } | string {
  const keep = (body as { keep?: unknown } | null)?.keep
  if (!Array.isArray(keep) || !keep.every(n => Number.isInteger(n) && n >= 0 && n < shown) || new Set(keep).size !== keep.length) return '答えの形が違います'
  return { keep }
}
