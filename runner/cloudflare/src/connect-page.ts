/**
 * The member's page to connect their own subscription to their runner (クラウド実行 Level 1). It is the runner's page,
 * not ACB's: the login typed here goes to the runner only. ACB's screen opens it with a one-time token in the URL's
 * fragment (`#t=…`), which browsers never send to a server or a log. A plain page for now: the real screen comes later.
 */
export const CONNECT_PAGE = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>クラウドで動かす準備</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.7; color: #222; }
section { border: 1px solid #ddd; border-radius: 8px; padding: 1rem 1.25rem; margin: 1.25rem 0; }
textarea { width: 100%; font-family: monospace; }
button { padding: .4rem 1rem; }
.note { color: #555; font-size: .92em; }
.result { font-weight: bold; }
code { background: #f4f4f4; padding: 0 .3em; }
</style>
</head>
<body>
<h1>クラウドで動かす準備</h1>
<p>あなたの PC が閉じていても、あなたの Claude Code か Codex の契約で、決まった仕事をクラウドで動かせるようにします。
ここで入れるログインは、あなた専用の実行係にだけ保存されます。ACB の画面・サーバー・管理者には届きません。</p>
<p class="result" id="whose" hidden></p>
<p class="note" id="nolink" hidden>この画面は ACB の［クラウドで動かす準備をする］から開いてください（開いてから15分で使えなくなります）。</p>

<section>
<h2>Claude Code を使う</h2>
<ol>
<li>自分の PC のターミナルで <code>claude setup-token</code> を実行し、ブラウザでログインします。</li>
<li>表示された長い文字列（通行証）をコピーして、下に貼ります。</li>
</ol>
<textarea id="claude" rows="3" autocomplete="off" spellcheck="false"></textarea>
<p><button id="claudeGo">この通行証でつなぐ</button> <span class="result" id="claudeResult"></span></p>
<p class="note">貼り付けた後は、ターミナルの画面を閉じてください。通行証は1年使えます。やめる時は Claude の設定から取り消せます。</p>
</section>

<section>
<h2>Codex を使う</h2>
<p><button id="codexGo">Codex のログインを始める</button></p>
<div id="codexStep" hidden>
<p>次のページを開き、コードを入れてログインしてください（15分以内）。</p>
<p><a id="codexUrl" target="_blank" rel="noopener noreferrer"></a></p>
<p>コード: <code id="codexCode"></code></p>
<p><button id="codexDone">ログインできたか確かめる</button> <span class="result" id="codexResult"></span></p>
</div>
</section>

<script>
const token = new URLSearchParams(location.hash.slice(1)).get('t');
history.replaceState(null, '', location.pathname);
if (!token) document.getElementById('nolink').hidden = false;
// Whose runner this is, as ACB signed it into the link: the member checks it is them before pasting anything.
try {
  const body = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body), ch => ch.charCodeAt(0))));
  const whose = document.getElementById('whose');
  if (typeof claims.label !== 'string') throw new Error('no label');
  whose.textContent = claims.label + ' さんの実行係につなぎます。あなたでなければ、何も入れずにこの画面を閉じてください。';
  whose.hidden = false;
} catch {}
const say = (id, text) => { document.getElementById(id).textContent = text; };
const words = {
  TOKEN_USED: 'この画面は一度使いました。ACB からもう一度開いてください。',
  TOKEN_EXPIRED: '時間が過ぎました。ACB からもう一度開いてください。',
  LOGIN_SHAPE: '通行証の形が違います。コピーし直して貼ってください。',
  LOGIN_EXPIRED: 'ログインの時間が過ぎました。ACB からもう一度開いてください。',
  LOGIN_LOST: '待つ間に準備が切れました。ACB からもう一度開いてください。',
  LOGIN_NOT_READY: 'Codex のログインを始められませんでした。少し待ってから ACB からもう一度開いてください。',
  BUSY: '今は仕事を動かしています。終わってからもう一度開いてください。',
  REVOKED: 'この実行係は止められています。管理者に相談してください。',
};
const problem = (code) => words[code] || 'うまくいきませんでした。ACB からもう一度開いてください。';
async function post(path, body) {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return await res.json();
  } catch { return { ok: false, code: 'NO_ANSWER' }; }
}
document.getElementById('claudeGo').onclick = async () => {
  const login = document.getElementById('claude').value.replace(/\\s+/g, '');
  const a = await post('/connect/claude', { token, login });
  document.getElementById('claude').value = '';
  say('claudeResult', a.ok ? 'つなぎました。この画面は閉じてかまいません。' : problem(a.code));
};
let codex = null;
document.getElementById('codexGo').onclick = async () => {
  const a = await post('/connect/codex/start', { token });
  if (!a.ok) { say('codexResult', problem(a.code)); document.getElementById('codexStep').hidden = false; return; }
  codex = a;
  const link = document.getElementById('codexUrl');
  link.href = a.url; link.textContent = a.url;
  say('codexCode', a.userCode);
  document.getElementById('codexStep').hidden = false;
};
document.getElementById('codexDone').onclick = async () => {
  if (!codex) return;
  const a = await post('/connect/codex/finish', { runner: codex.runner, loginId: codex.loginId });
  say('codexResult', !a.ok ? problem(a.code) : a.connected ? 'つなぎました。この画面は閉じてかまいません。' : 'まだログインが終わっていません。終わってからもう一度押してください。');
};
</script>
</body>
</html>
`
