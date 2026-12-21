/**
 * `acb-kit export-demo`: the plugin's screens, the fake bridge, the sample company and the demo script in ONE
 * HTML file a client opens in any browser (a phone too), without ACB, without a server and without the network.
 *
 * - No network: the page's content security policy (a <meta>, which also binds the screens' frame: an
 *   `about:srcdoc` frame inherits it) is `default-src 'none'`, scripts only by their hash. A screen that calls
 *   fetch or loads an outside image is refused by the browser, as in the app (ui-test/demo.spec.ts breaks it once).
 * - The screens run as in the app: a sandboxed frame (`allow-scripts` only, so no storage and no same origin), one
 *   MessagePort handed over with the app's hello, every call through the fake bridge's gate. Their files are put
 *   inline (styles, scripts, images as data: addresses), since a single file has no `ui/` folder to load from.
 * - Sample only (guard.ts): the data must be the plugin's sample set, and no real-looking address or number that
 *   the sample does not hold may go into the file. Refused before anything is written.
 */
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { loadPlugin } from '../load'
import { slotsOf } from '../preview-server'
import { dataSourceProblem, strayContacts } from './guard'
import type { DemoData } from './player'
import { readDemoScript } from './script'

const HERE = dirname(fileURLToPath(import.meta.url))

export class DemoRefused extends Error {
  constructor(readonly problems: string[]) { super(['デモを書き出せません:', ...problems.map(p => `- ${p}`)].join('\n')) }
}

/** The demo script beside the version folder: `demo/<id>/script.yaml`, else `demo/script.yaml` (a plugin repository's). */
export function demoScriptFor(versionDir: string, exists: (p: string) => boolean): string | null {
  const parent = dirname(resolve(versionDir))
  const id = resolve(versionDir).split(/[\\/]/).pop()!.split('@')[0]
  for (const p of [join(parent, 'demo', id, 'script.yaml'), join(parent, 'demo', 'script.yaml')]) if (exists(p)) return p
  return null
}

const MIME: Record<string, string> = {
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  woff: 'font/woff', woff2: 'font/woff2', json: 'application/json',
}
const sha256 = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`
/** Text put inside <script> or <style>: never closes it early. */
const inlineSafe = (text: string, tag: 'script' | 'style') => text.replace(new RegExp(`</(${tag})`, 'gi'), '<\\/$1')

/** `ui/a/b.html` + `../c.css` → `ui/c.css`; null for an outside address. */
function packagePath(from: string, ref: string): string | null {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null
  const parts = from.split('/').slice(0, -1)
  for (const seg of ref.split(/[?#]/)[0].split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

/**
 * The frame's part of the demo (not the plugin's): marks the script's button (it glows), tells the page when it is
 * pressed, presses it for ［次へ］, and answers whether the script's texts are seen. Talks only to its parent.
 */
const FRAME_HELPER = `(() => {
  const CARD = 'li, tr, article, section, [data-record], .acb-card'
  let target = null, pressed = false, lastFound = -1, observing = false
  const say = m => parent.postMessage(Object.assign({ type: 'acb-demo-frame' }, m), '*')
  const norm = s => (s || '').replace(/\\s+/g, ' ').trim()
  const textOf = el => { let t = el.innerText || ''; for (const f of el.querySelectorAll('input, textarea, select')) if (f.type !== 'hidden' && f.getClientRects().length > 0) t += '\\n' + (f.value || ''); return norm(t) }
  const cardOf = el => el.closest(CARD) || document.body
  const innermost = text => [...document.querySelectorAll(CARD)].filter(c => textOf(c).includes(text) && ![...c.querySelectorAll(CARD)].some(d => textOf(d).includes(text)))
  const buttons = t => [...document.querySelectorAll('button, [role=button]')].filter(b => norm(b.textContent) === t.button && !b.disabled && (!t.in || textOf(cardOf(b)).includes(t.in)))
  const seen = c => c.in ? innermost(c.in).some(card => textOf(card).includes(c.text)) : textOf(document.body).includes(c.text)
  function mark() {
    for (const e of document.querySelectorAll('[data-acb-demo-target]')) e.removeAttribute('data-acb-demo-target')
    if (!target || pressed) return
    const found = buttons(target)
    if (found.length === 1) found[0].setAttribute('data-acb-demo-target', '')
    if (found.length !== lastFound) { lastFound = found.length; say({ kind: 'target', found: found.length }) }
  }
  document.addEventListener('click', e => {
    if (target && !pressed && e.target instanceof Element && e.target.closest('[data-acb-demo-target]')) { pressed = true; mark(); say({ kind: 'pressed' }) }
  }, true)
  window.addEventListener('load', () => say({ kind: 'ready' }))
  window.addEventListener('message', e => {
    const m = e.data
    if (e.source !== parent || !m || m.type !== 'acb-demo') return
    if (m.kind === 'target') { target = m.press; pressed = false; lastFound = -1; mark(); if (!observing) { observing = true; new MutationObserver(mark).observe(document.documentElement, { childList: true, subtree: true, characterData: true }) } }
    if (m.kind === 'press') {
      const start = Date.now()
      const tryPress = () => { const b = target && buttons(target); if (b && b.length === 1) { b[0].setAttribute('data-acb-demo-target', ''); b[0].click() } else if (Date.now() - start < 5000) setTimeout(tryPress, 100); else say({ kind: 'press-failed' }) }
      tryPress()
    }
    if (m.kind === 'check') {
      const start = Date.now()
      const tick = () => {
        const missing = m.checks.filter(c => !seen(c))
        if (missing.length === 0 || Date.now() - start > (m.wait || 5000)) say({ kind: 'checked', id: m.id, missing: missing.map(c => c.in ? '「' + c.in + '」の「' + c.text + '」' : '「' + c.text + '」') })
        else setTimeout(tick, 100)
      }
      tick()
    }
  })
})()`
/** Where the frame's policy goes once every script's hash is known. */
const CSP_SLOT = '__ACB_DEMO_CSP__'
const FRAME_HELPER_STYLE = '[data-acb-demo-target]{outline:3px solid #f5a524;outline-offset:3px;border-radius:6px;animation:acb-demo-glow 1.4s ease-in-out infinite}@keyframes acb-demo-glow{50%{outline-color:#fde2b0}}'

/** One screen's document with its files inline, and the scripts it runs (for the policy's hashes). */
function inlineScreen(entry: string, files: Map<string, Uint8Array>, problems: string[]): { html: string; scripts: string[] } {
  const text = (p: string) => Buffer.from(files.get(p)!).toString('utf8')
  const scripts: string[] = [FRAME_HELPER]
  const dataUrl = (from: string, ref: string) => {
    const p = packagePath(from, ref)
    if (!p) return ref
    const bytes = files.get(p)
    if (!bytes) { problems.push(`${from}: 「${ref}」が包みにありません`); return ref }
    return `data:${MIME[p.slice(p.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`
  }
  const css = (from: string, body: string) => body.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (_m, _q, ref: string) => `url("${dataUrl(from, ref)}")`)
  let html = text(entry)
  // An inline script runs where it stands: one that was deferred (defer / async) goes to the end of the body instead.
  const deferred: string[] = []
  html = html.replace(/<script\b([^>]*?)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (whole, a: string, ref: string, b: string) => {
    const p = packagePath(entry, ref)
    if (!p) return whole
    if (!files.has(p)) { problems.push(`${entry}: 「${ref}」が包みにありません`); return whole }
    const body = inlineSafe(text(p), 'script')
    scripts.push(body)
    const attrs = `${a}${b}`
    if (/\b(?:defer|async)\b/i.test(attrs) && !/type\s*=\s*["']?module/i.test(attrs)) {
      deferred.push(`<script${attrs.replace(/\s*\b(?:defer|async)\b(?:\s*=\s*["'][^"']*["'])?/gi, '')}>${body}</script>`)
      return ''
    }
    return `<script${attrs}>${body}</script>`
  })
  if (deferred.length > 0) html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${deferred.join('')}</body>`) : `${html}${deferred.join('')}`
  html = html.replace(/<link\b[^>]*>/gi, tag => {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(tag)) return tag
    const ref = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
    const p = ref ? packagePath(entry, ref) : null
    if (!ref || !p) return tag
    if (!files.has(p)) { problems.push(`${entry}: 「${ref}」が包みにありません`); return tag }
    return `<style>${inlineSafe(css(p, text(p)), 'style')}</style>`
  })
  html = html.replace(/<style>([\s\S]*?)<\/style>/gi, (_m, body: string) => `<style>${css(entry, body)}</style>`)
  html = html.replace(/(<(?:img|source)\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi, (_m, head: string, q: string, ref: string) => `${head}${q}${dataUrl(entry, ref)}${q}`)
  const head = `<meta http-equiv="Content-Security-Policy" content="${CSP_SLOT}"><style>${FRAME_HELPER_STYLE}</style><script>${FRAME_HELPER}</script>`
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, h => `${h}${head}`) : `${head}${html}`
  return { html, scripts }
}

/** The player, bundled for the browser (the fake bridge and the sample company in memory; no Node). */
async function playerBundle(): Promise<string> {
  const out = await build({
    entryPoints: [join(HERE, 'player.ts')],
    bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2020', charset: 'utf8', legalComments: 'none',
    // The kit's modules read files in Node; the player never calls those parts.
    plugins: [{ name: 'no-node', setup(b) { b.onResolve({ filter: /^node:/ }, a => ({ path: a.path, namespace: 'no-node' })); b.onLoad({ filter: /.*/, namespace: 'no-node' }, () => ({ contents: 'export default {}; export const readFileSync = () => { throw new Error("no files in the demo") }; export const createHash = () => { throw new Error("no hashing in the demo") }', loader: 'js' })) } }],
  })
  return out.outputFiles[0].text
}

const PAGE_STYLE = `
*{box-sizing:border-box}
body{margin:0;font:15px/1.7 system-ui,-apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;color:#1f2328;background:#f4f3ef}
header{display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;padding:10px 16px;background:#fff;border-bottom:1px solid #ddd}
header h1{font-size:16px;margin:0;flex:1 1 auto}
.layout{display:grid;grid-template-columns:minmax(280px,360px) 1fr;gap:12px;padding:12px;min-height:calc(100vh - 56px)}
.panel{display:flex;flex-direction:column;gap:12px}
.card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:12px 14px}
.card h2{font-size:17px;margin:0 0 4px}
.muted{color:#5b636b;font-size:13px;margin:4px 0}
#check{font-size:13px;margin:8px 0 0;padding:6px 8px;border-radius:6px;background:#eef3f8}
#check[data-state=ok]{background:#e7f5ec}#check[data-state=ng]{background:#fdecec;color:#9b1c1c}
#ai{border-color:#c9b6f2;background:#f7f3ff}
.badge{display:inline-block;margin:0;padding:1px 8px;border-radius:99px;background:#6b46c1;color:#fff;font-size:12px}
.says{white-space:pre-wrap;margin:6px 0}
button{font:inherit;padding:7px 14px;border-radius:8px;border:1px solid #bbb;background:#fff;cursor:pointer}
button.primary{background:#1f6feb;border-color:#1f6feb;color:#fff}
button:disabled{opacity:.5;cursor:default}
.frame-wrap{background:#fff;border:1px solid #ddd;border-radius:10px;overflow:hidden;min-height:480px}
iframe{width:100%;height:100%;min-height:480px;border:0;display:block}
textarea{width:100%;min-height:72px;font:inherit;padding:6px;border-radius:6px;border:1px solid #bbb}
#note-list{padding-left:18px;margin:6px 0;font-size:13px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
@media (max-width:760px){.layout{grid-template-columns:1fr}.frame-wrap,iframe{min-height:70vh}}
.layout.with-consult{grid-template-columns:minmax(260px,300px) 1fr minmax(260px,320px)}
@media (max-width:1100px){.layout.with-consult{grid-template-columns:minmax(260px,320px) 1fr}#consult{grid-column:1 / -1;max-height:none}}
@media (max-width:760px){.layout.with-consult{grid-template-columns:1fr}}
.layout.runs .frame-wrap,.layout.runs iframe{min-height:calc(100vh - 82px)}
#consult{display:flex;flex-direction:column;gap:8px;max-height:calc(100vh - 82px)}
#consult h2{display:flex;align-items:center;gap:8px}
#consult h2::before{content:'';width:9px;height:9px;border-radius:50%;background:#6b46c1}
#consult-log{flex:1;overflow-y:auto;display:flex;flex-direction:column;gap:8px;min-height:120px}
.consult-q{align-self:flex-end;max-width:90%;margin:0;padding:6px 10px;border-radius:12px 12px 4px 12px;background:#1f2328;color:#fff;font-size:14px}
.consult-a{align-self:flex-start;max-width:95%;margin:0;padding:8px 10px;border-radius:4px 12px 12px 12px;background:#f7f3ff;border:1px solid #c9b6f2;font-size:14px;white-space:pre-wrap}
#consult-asks{display:flex;flex-direction:column;gap:6px}
.consult-chip{text-align:left;font-size:13px;border-radius:99px;padding:6px 12px}
[data-acb-demo-target]{outline:3px solid #f5a524;outline-offset:3px;animation:acb-demo-glow 1.4s ease-in-out infinite}
@keyframes acb-demo-glow{50%{outline-color:#fde2b0}}
header{position:relative;z-index:11}
#sheet-wrap{position:fixed;inset:0;background:rgba(20,22,26,.55);display:grid;place-items:center;z-index:10;padding:16px}
#sheet-wrap[hidden]{display:none}
#sheet{background:#fff;border-radius:14px;box-shadow:0 20px 60px rgba(0,0,0,.35);width:min(560px,100%);max-height:90vh;overflow:auto;padding:18px 20px;display:grid;gap:10px}
#sheet .core-mark{display:flex;align-items:center;gap:8px;font-size:12px;color:#5b636b}
#sheet .core-mark b{background:#1f2328;color:#fff;border-radius:6px;padding:1px 8px;font-weight:600}
#sheet h2{margin:0;font-size:18px}
#sheet dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0;font-size:14px}
#sheet dt{color:#5b636b}#sheet dd{margin:0;font-weight:600}
#sheet-body{white-space:pre-wrap;background:#f6f6f4;border:1px solid #e3e3df;border-radius:8px;padding:10px;font-size:14px;margin:0}
#sheet .row{justify-content:flex-end}
#sheet .link{border:0;background:none;color:#9b1c1c;text-decoration:underline;padding:4px;margin-right:auto;font-size:13px}
#sheet-go:disabled{opacity:.6}
`

/** Build the demo. Throws DemoRefused with every problem (sentences for the FDE) when it may not be written. */
export async function buildDemo(opts: { dir: string; data: string; script: string }): Promise<string> {
  const source = dataSourceProblem(opts.data)
  if (source) throw new DemoRefused([source])
  const loaded = loadPlugin(opts.dir, opts.data)
  const slots = slotsOf(loaded)
  const read = readDemoScript(opts.script, loaded, slots)
  if (!read.ok) throw new DemoRefused(read.problems)
  const { script } = read
  const files = new Map(loaded.check.pkg.files.filter(f => f.path.startsWith('ui/')).map(f => [f.path, f.bytes]))
  const problems = strayContacts(readFileSync(opts.data, 'utf8'), [
    ...script.sources,
    ...[...files].filter(([p]) => /\.(?:html|js|mjs|css|json|svg)$/.test(p)).map(([p, b]) => ({ where: p, text: Buffer.from(b).toString('utf8') })),
  ])
  const frames: Record<string, string> = {}
  const scripts: string[] = []
  for (const entry of new Set(script.steps.map(s => s.screen.entry))) {
    const screen = inlineScreen(entry, files, problems)
    frames[entry] = screen.html
    scripts.push(...screen.scripts)
  }
  if (problems.length > 0) throw new DemoRefused(problems)
  const player = inlineSafe(await playerBundle(), 'script')
  // One policy for the page and its screens' frame: nothing from the network, only these scripts.
  const policy = [
    "default-src 'none'",
    `script-src ${[...new Set([player, ...scripts])].map(sha256).join(' ')}`,
    "style-src 'unsafe-inline'", 'img-src data:', 'font-src data:', "base-uri 'none'", "form-action 'none'",
  ].join('; ')
  for (const entry of Object.keys(frames)) frames[entry] = frames[entry].replace(CSP_SLOT, policy)
  const { manifest } = loaded.world
  const data: DemoData = {
    title: script.title,
    plugin: { id: manifest.id, version: manifest.version, label: manifest.label },
    manifest, types: [...loaded.world.types], sample: loaded.data, frames, steps: script.steps,
    runs: script.runs, consult: script.consult,
    // AI runs play between a press and what it shows (a few seconds each): the checks wait for them.
    checkWaitMs: script.runs.length > 0 ? 30_000 : 5000,
  }
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(script.title)} — デモ</title>
<style>${PAGE_STYLE}</style>
</head><body>
<header><h1>${esc(script.title)}</h1><span class="muted">見本のデータで動くデモです（どこにもつながりません）</span>
<span class="row"><span id="step-count" class="muted"></span><button id="restart" type="button">最初から</button><button id="next" type="button" class="primary">次へ</button></span></header>
<div class="layout${data.runs.length ? ' runs' : ''}${data.consult.length ? ' with-consult' : ''}">
<div class="panel">
<section class="card" aria-live="polite"><h2 id="step-title"></h2><p id="step-say"></p><p id="step-as" class="muted"></p><p id="check" data-state="wait"></p></section>
<section class="card" id="ai" hidden></section>
<section class="card"><h2>ここが分かりにくい</h2>
<p class="muted">この画面で気になったことを書いてください。書いたものはこのページの中だけにあり、［ファイルに書き出す］で保存できます。</p>
<textarea id="note-text" aria-label="ここが分かりにくい" placeholder="例: このボタンを押すと何が起きるのか分からない"></textarea>
<div class="row"><button id="note-add" type="button">この画面の感想を残す</button><span id="note-count" class="muted">0 件</span><button id="note-export" type="button" disabled>ファイルに書き出す</button></div>
<ol id="note-list"></ol></section>
</div>
<div class="frame-wrap"><iframe id="frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="プラグインの画面"></iframe></div>
${data.consult.length ? `<aside class="card" id="consult" aria-label="横の相談"><h2>AI に相談</h2>
<p class="muted">この画面のことを知っている AI に、横から聞けます。デモなので、用意した問いにだけ答えます。</p>
<div id="consult-log" aria-live="polite"></div><div id="consult-asks"></div></aside>` : ''}
</div>
<div id="sheet-wrap" hidden><div id="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
<p class="core-mark"><b>ACB</b>本体の確かめの窓（デモ: 何も送りません）</p>
<h2 id="sheet-title"></h2><dl id="sheet-rows"></dl><p id="sheet-body"></p>
<div class="row"><button type="button" class="link" id="sheet-discard">この下書きを捨てる</button><button type="button" id="sheet-cancel">やめる</button><button type="button" class="primary" id="sheet-go">送る</button></div>
</div></div>
<script type="application/json" id="acb-demo-data">${json}</script>
<script>${player}</script>
</body></html>
`
}
