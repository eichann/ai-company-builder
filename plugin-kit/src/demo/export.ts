/**
 * `acb-kit export-demo`: the plugin's screens inside the REAL ACB app, in ONE HTML file a client opens in any browser
 * (a phone too), without ACB, a server, the AI or the network (owner 12/21: demos are built from ACB's own parts).
 *
 * - The page is the client's demo host (client/tests/plugin-demo): the real AppShell — とまり on the left, the
 *   consultation chat on the right, the real plugin frame and its bridge host, the core's mail card as the send
 *   confirmation — over a fake preload API, built once by Vite into one script and one style sheet (cached by the
 *   sources it is built from) and put inline here with this demo's data (the sample company, the screens, the script).
 * - No network: the page's content security policy (a <meta>; the screens' frames, written in the page itself,
 *   inherit it and carry their own) is `default-src 'none'`, scripts only by their hash. The chat's server is a
 *   stand-in inside the page; a screen that calls fetch or loads an outside image is refused by the browser.
 * - Opened in the app's own HTML viewer too: its screens are frames written in the page (closed-page.ts of the host).
 * - The screens run as in the app: the real frame (`allow-scripts` only), one MessagePort with the app's hello, every
 *   call through the kit's gate (the fake bridge, checked against the server's). Their files are put inline.
 * - Sample only (guard.ts): the data must be the plugin's sample set, and no real-looking address or number that
 *   the sample does not hold may go into the file. Refused before anything is written.
 */
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { functionExpression } from '../contract'
import { loadPlugin, type Loaded } from '../load'
import { clockScript } from '../sample-clock'
import { slotsOf } from '../slots'
import { dataSourceProblem, strayContacts } from './guard'
import type { DemoData } from './data'
import { demoPieces } from './pieces-built'
import { DemoRefused } from './refused'
import { recordedWords, sitePlayFiles } from './site/play'
import { withMapping } from './prepared-script'
import { readDemoScript } from './script'

export { DemoRefused }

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
export const FRAME_HELPER = `(() => {
  // The app opens a screen at a secure address, where this exists; a page opened from a file has none.
  if (window.crypto && !crypto.randomUUID) crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16))
  const CARD = 'li, tr, article, section, [data-record], .acb-card'
  let target = null, pressed = false, lastFound = -1, observing = false
  const sleep = ms => new Promise(r => setTimeout(r, ms))
  const say = m => parent.postMessage(Object.assign({ type: 'acb-demo-frame' }, m), '*')
  // Every call the screen makes through acb.call: one the app and the server do not know (UNKNOWN_OP) is told to the
  // page, so the export's trial refuses a demo that shows what ACB cannot do (design 2-2).
  let acbNow
  Object.defineProperty(window, 'acb', { configurable: true, get: () => acbNow, set: v => {
    if (v && typeof v.call === 'function') { const call = v.call.bind(v); v.call = (op, args) => call(op, args).then(a => { if (a && a.ok === false && a.error && a.error.code === 'UNKNOWN_OP') say({ kind: 'unknown-op', op: String(op) }); if (a && a.ok === false && a.error && a.error.code === 'BUSY' && op !== 'consult.open') say({ kind: 'busy' }); return a }) }
    acbNow = v
  } })
  const norm = s => (s || '').replace(/\\s+/g, ' ').trim()
  const textOf = el => { let t = el.innerText || ''; for (const f of el.querySelectorAll('input, textarea, select')) if (f.type !== 'hidden' && f.getClientRects().length > 0) t += '\\n' + (f.value || ''); return norm(t) }
  const cardOf = el => el.closest(CARD) || document.body
  const innermost = text => [...document.querySelectorAll(CARD)].filter(c => textOf(c).includes(text) && ![...c.querySelectorAll(CARD)].some(d => textOf(d).includes(text)))
  const named = (b, name) => norm(b.textContent) === name || b.getAttribute('aria-label') === name
  const shown = () => [...document.querySelectorAll('button, [role=button]')].filter(b => !b.disabled && b.getClientRects().length > 0)
  const field = name => [...document.querySelectorAll('input, textarea')].find(f => !f.disabled && f.getClientRects().length > 0 && (f.getAttribute('aria-label') === name || [...(f.labels || [])].some(l => norm(l.textContent) === name))) || null
  const fields = t => Object.keys(t.fill || {}).map(field)
  // What the press is on now: its button (or, when it only types, its fields); before those are there, the first button.
  const buttons = t => {
    // Another field's editor may be open, with the same button: until the press's own fields are there, it is the first.
    const last = t.first && !fields(t).every(Boolean) ? [] : t.button ? shown().filter(b => named(b, t.button) && (!t.in || textOf(cardOf(b)).includes(t.in))) : fields(t).filter(Boolean)
    return last.length || !t.first ? last : shown().filter(b => named(b, t.first) && (!t.in || textOf(cardOf(b)).includes(t.in)))
  }
  const final = t => (t.button ? shown().some(b => named(b, t.button)) : true) && fields(t).every(Boolean)
  const typedAll = t => !!t.fill && Object.entries(t.fill).every(([k, v]) => { const f = field(k); return f && f.value === v })
  const put = (f, v) => { Object.getOwnPropertyDescriptor(f.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(f, v); f.dispatchEvent(new Event('input', { bubbles: true })) }
  async function typeIn(t) {
    for (const [k, v] of Object.entries(t.fill || {})) {
      const f = field(k)
      if (!f || f.value === v) continue
      f.focus()
      // The value grows a letter at a time, as it does when a person types (the screen may draw the field anew meanwhile).
      for (let i = 1; i <= v.length; i++) { put(field(k) || f, v.slice(0, i)); await sleep(120) }
      ;(field(k) || f).dispatchEvent(new Event('change', { bubbles: true }))
      await sleep(250)
    }
  }
  const seen = c => c.in ? innermost(c.in).some(card => textOf(card).includes(c.text)) : textOf(document.body).includes(c.text)
  function mark() {
    for (const e of document.querySelectorAll('[data-acb-demo-target]')) e.removeAttribute('data-acb-demo-target')
    if (!target || pressed) return
    const found = buttons(target)
    if (found.length === 1) {
      found[0].setAttribute('data-acb-demo-target', '')
      // What to press is on view when the step opens, wherever the screen was left.
      if (lastFound !== 1) { const r = found[0].getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (!at || !(found[0].contains(at) || at.contains(found[0]))) found[0].scrollIntoView({ block: 'center' }) }
    }
    if (found.length !== lastFound) { lastFound = found.length; say({ kind: 'target', found: found.length }) }
  }
  document.addEventListener('click', e => {
    if (e.isTrusted && e.target instanceof Element && e.target.closest('button, [role=button]') && !e.target.closest('[data-acb-demo-target]')) say({ kind: 'strayed' })
    if (target && target.button && !pressed && final(target) && e.target instanceof Element && e.target.closest('[data-acb-demo-target]')) { pressed = true; mark(); say({ kind: 'pressed' }) }
  }, true)
  const entered = e => e.key === 'Enter' && !e.isComposing && (e.target.tagName !== 'TEXTAREA' || e.metaKey || e.ctrlKey)
  document.addEventListener('keydown', e => { if (target && target.enter && !pressed && entered(e) && typedAll(target) && e.target === field(Object.keys(target.fill).at(-1))) { pressed = true; mark(); say({ kind: 'pressed' }) } }, true)
  document.addEventListener('input', () => { if (target && !target.button && !target.enter && !pressed && typedAll(target)) { pressed = true; mark(); say({ kind: 'pressed' }) } }, true)
  window.addEventListener('load', () => say({ kind: 'ready' }))
  window.addEventListener('message', e => {
    const m = e.data
    if (e.source !== parent || !m || m.type !== 'acb-demo') return
    if (m.kind === 'target') { target = m.press; pressed = false; lastFound = -1; mark(); if (!observing) { observing = true; new MutationObserver(mark).observe(document.documentElement, { childList: true, subtree: true, characterData: true }) } }
    if (m.kind === 'press') {
      const start = Date.now()
      let first = false
      const tryPress = async () => {
        const b = target && buttons(target)
        if (b && b.length >= 1 && !final(target) && !first) { first = true; b[0].click(); setTimeout(tryPress, 400); return }
        if (target && target.fill && final(target)) {
          await typeIn(target)
          // The field saved as a person saves it (a long one takes ⌘/Ctrl with it: ui/acb/edit.js).
          if (target.enter) { const f = field(Object.keys(target.fill).at(-1)); if (f) f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: f.tagName === 'TEXTAREA', ctrlKey: f.tagName === 'TEXTAREA', bubbles: true, cancelable: true })) }
          if (!target.button) return
        }
        const last = target && buttons(target)
        if (last && last.length === 1 && final(target)) { last[0].setAttribute('data-acb-demo-target', ''); last[0].click() } else if (Date.now() - start < 5000) setTimeout(tryPress, 100); else say({ kind: 'press-failed' })
      }
      tryPress()
    }
    // The way to the step's place: the buttons that lead there, unless the last one says it is there (aria-current).
    if (m.kind === 'go') void (async () => {
      const at = name => shown().find(b => named(b, name))
      // There: the last place and the one it is in both say so (the same tab of another record is not it).
      const there = () => m.names.slice(-2).every(n => [...document.querySelectorAll('[aria-current]')].some(b => b.getClientRects().length > 0 && named(b, n)))
      for (const name of m.names) { if (there()) break; for (let i = 0; i < 30 && !at(name); i++) await sleep(100); const b = at(name); if (b) { b.click(); await sleep(350) } }
      say({ kind: 'checked', id: m.id, missing: [] })
    })()
    // Whether the viewer already did what the step asks: its press is not there to make, and what follows it is seen.
    if (m.kind === 'done') void (async () => {
      const t = m.press
      for (let i = 0; i < 12 && !(t && buttons(t).length); i++) await sleep(100)
      const done = t && t.fill && !t.button && !t.enter ? typedAll(t) : !(t && buttons(t).length)
      say({ kind: 'checked', id: m.id, missing: done && m.checks.length && m.checks.every(seen) ? [] : ['not yet'] })
    })()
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
/** The mapping's rules for the page, without its table of people (data.ts). */
function mappingOf(loaded: Loaded): Pick<DemoData, 'mapping'> {
  const plugin = withMapping(loaded)
  return typeof plugin === 'string' ? {} : { mapping: { ...plugin.mapping, people: {} } }
}

const CSP_SLOT = '__ACB_DEMO_CSP__'
const FRAME_HELPER_STYLE = '[data-acb-demo-target]{outline:3px solid #f5a524;outline-offset:3px;border-radius:6px;animation:acb-demo-glow 1.4s ease-in-out infinite}@keyframes acb-demo-glow{50%{outline-color:#fde2b0}}'

const IMAGE_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i
/** Run in the frame: an <img> whose `src` is one of the package's images gets the image itself. */
const drawnImages = (entry: string, images: Record<string, string>) => `(() => {
  const images = ${JSON.stringify(images)}, from = ${JSON.stringify(entry.split('/').slice(0, -1))}
  const at = ref => { const p = [...from]; for (const s of ref.split(/[?#]/)[0].split('/')) { if (s === '..') p.pop(); else if (s && s !== '.') p.push(s) } return p.join('/') }
  const put = el => { const ref = el.getAttribute('src'); const image = ref && !/^[a-z][a-z0-9+.-]*:/i.test(ref) && images[at(ref)]; if (image) el.setAttribute('src', image) }
  new MutationObserver(all => { for (const m of all) { if (m.type === 'attributes') { if (m.target.tagName === 'IMG') put(m.target); continue } for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.tagName === 'IMG') put(n); n.querySelectorAll('img').forEach(put) } } })
    .observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] })
})()`

/** One screen's document with its files inline, and the scripts it runs (for the policy's hashes). */
function inlineScreen(entry: string, files: Map<string, Uint8Array>, problems: string[], today: string | undefined): { html: string; scripts: string[] } {
  const text = (p: string) => Buffer.from(files.get(p)!).toString('utf8')
  const clock = today ? clockScript(today) : null
  const scripts: string[] = [FRAME_HELPER, ...(clock ? [clock] : [])]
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
  // Text goes in through a function, never as a replacement string: a script's `$'` or `$&` would be read as a pattern.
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
  if (deferred.length > 0) html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => `${deferred.join('')}</body>`) : `${html}${deferred.join('')}`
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
  // An image a script names (`<img src="./photo.png">` drawn while running) has no address in a one-file page: the
  // package's own, by name, put in as the screen draws it. Only those the screen's scripts name go into the file.
  const named = [...files.keys()].filter(p => IMAGE_RE.test(p) && scripts.some(s => s.includes(p.split('/').pop()!)))
  if (named.length > 0) {
    const drawn = inlineSafe(drawnImages(entry, Object.fromEntries(named.map(p => [p, dataUrl('', p)]))), 'script')
    scripts.push(drawn)
    html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, h => `${h}<script>${drawn}</script>`) : `<script>${drawn}</script>${html}`
  }
  const head = `<meta http-equiv="Content-Security-Policy" content="${CSP_SLOT}"><style>${FRAME_HELPER_STYLE}</style><script>${FRAME_HELPER}</script>${clock ? `<script>${clock}</script>` : ''}`
  html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, h => `${h}${head}`) : `${head}${html}`
  return { html, scripts }
}

/**
 * Build the demo. Throws DemoRefused with every problem (sentences for the FDE) when it may not be written. `wordsOk`: the
 * FDE looked through the words a site sample made from someone's recording shows (`browser replica`'s rule: a name may hide).
 */
export async function buildDemo(opts: { dir: string; data: string; script: string; wordsOk?: boolean; notYet?: string[][] }): Promise<string> {
  const source = dataSourceProblem(opts.data)
  if (source) throw new DemoRefused([source])
  const loaded = loadPlugin(opts.dir, opts.data)
  const slots = slotsOf(loaded)
  const read = readDemoScript(opts.script, loaded, slots)
  if (!read.ok) throw new DemoRefused(read.problems)
  const { script } = read
  const shownWords = recordedWords(script.sites)
  if (shownWords.length > 0 && !opts.wordsOk) throw new DemoRefused(['見せてもらった操作から作った画面が入ります。次の言葉に、お客さんや人の名前・業務の中身が混ざっていないか確かめてから、--words-ok をつけてもう一度', ...shownWords.map(w => `  ${w}`)])
  const files = new Map(loaded.check.pkg.files.filter(f => f.path.startsWith('ui/')).map(f => [f.path, f.bytes]))
  // The declaration and the types go into the page too (as written, comments included).
  const declared = loaded.check.pkg.files.filter(f => f.path === 'plugin.yaml' || f.path.startsWith('types/')).map(f => ({ where: f.path, text: Buffer.from(f.bytes).toString('utf8') }))
  const problems = strayContacts(readFileSync(opts.data, 'utf8'), [
    ...script.sources,
    ...declared,
    ...[...files].filter(([p]) => /\.(?:html|js|mjs|css|json|svg)$/.test(p)).map(([p, b]) => ({ where: p, text: Buffer.from(b).toString('utf8') })),
    ...Object.entries(loaded.check.pkg.functions).map(([where, text]) => ({ where, text })),
  ])
  // The 業務の関数's files: pure, so the page runs them itself (page-functions.ts), each a script allowed by its
  // hash. Each is put in as a maker, so every run starts from the file afresh (as in the engine); line ends as the
  // browser reads them (an HTML page has no CR), so the hash is of what runs.
  const functionScripts = Object.entries(loaded.check.pkg.functions)
    .map(([file, source]) => inlineSafe(`(globalThis.__acbFunctions ||= {})[${JSON.stringify(file)}] = () => ${functionExpression(source)};`.replace(/\r\n?/g, '\n'), 'script'))
  const frames: Record<string, string> = {}
  const scripts: string[] = []
  // A record's own page (`prepared`, and after an `approval`) shows the plugin's part of it too, whether or not a step names that screen.
  const besideCard = script.steps.flatMap(s => {
    const on = s.prepared?.record ?? s.approval?.record
    const type = on && loaded.data.records.find(r => r.id === on)?.type
    return (loaded.world.manifest.ui?.recordSections ?? []).filter(x => x.type === type).map(x => x.entry)
  })
  for (const entry of new Set([...script.steps.map(s => s.screen.entry), ...besideCard])) {
    const screen = inlineScreen(entry, files, problems, loaded.data.today)
    frames[entry] = screen.html
    scripts.push(...screen.scripts)
  }
  if (problems.length > 0) throw new DemoRefused(problems)
  const unsupported = script.steps.find(st => (st.screen.hello as { context?: { slot?: string } }).context?.slot === 'file_action')
  if (unsupported) throw new DemoRefused([`手順「${unsupported.title}」: ファイルの操作の画面（${unsupported.screen.label}）は、本体の画面のデモでは、まだ見せられません（タブと記録のカードの画面だけです）`])
  const host = demoPieces()
  const js = inlineSafe(host.js, 'script')
  const sites = sitePlayFiles(script.steps, CSP_SLOT, host)
  // One policy for the page and its screens' frames: nothing from the network, only these scripts.
  const policy = [
    "default-src 'none'",
    `script-src ${[...new Set([js, ...functionScripts, ...scripts, ...(sites?.scripts ?? [])])].map(sha256).join(' ')}`,
    "style-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data:', "frame-src 'none'", 'worker-src blob:', "base-uri 'none'", "form-action 'none'",
  ].join('; ')
  for (const entry of Object.keys(frames)) frames[entry] = frames[entry].replace(CSP_SLOT, () => policy)
  const { manifest } = loaded.world
  const data: DemoData = {
    title: script.title,
    plugin: { id: manifest.id, version: manifest.version, label: manifest.label },
    manifest, manifestText: Buffer.from(loaded.check.pkg.files.find(f => f.path === 'plugin.yaml')!.bytes).toString('utf8'),
    packageFiles: loaded.check.pkg.files.map(f => f.path),
    types: [...loaded.world.types], sample: loaded.data, ...mappingOf(loaded), service: loaded.outsideLabel ?? manifest.label, frames, // Why a step carries no mark is the FDE's note, not the client's: the page only learns that it has none.
    steps: script.steps.map(({ browser: _browser, ...step }) => (step.already ? { ...step, already: '-' } : step)),
    ...(opts.notYet ? { notYet: opts.notYet } : {}),
    runs: script.runs, consult: script.consult, outside: script.outside,
    pages: Object.fromEntries(Object.values(manifest.documents ?? {}).flatMap(d => (loaded.check.pkg.pages[d.template] === undefined ? [] : [[d.template, loaded.check.pkg.pages[d.template]]]))),
    // AI runs play between a press and what it shows (a few seconds each): the checks wait for them.
    checkWaitMs: script.runs.length > 0 ? 30_000 : 8000,
  }
  const json = JSON.stringify(data).replace(/</g, '\\u003c')
  const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  const page = (mark: string) => `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta name="acb-demo" content="${mark}">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(script.title)} — デモ</title>
<style>${inlineSafe(host.css, 'style')}</style>
</head><body>
<div id="root"></div>
<script type="application/json" id="acb-demo-data">${json}</script>
${functionScripts.map(s => `<script>${s}</script>`).join('\n')}
<script type="module">${js}</script>${sites ? `\n${sites.html(policy)}` : ''}
</body></html>
`
  const of = `${manifest.id}@${manifest.version} ${loaded.check.fingerprint ?? '-'}`
  return page(`${of} ${createHash('sha256').update(page(of), 'utf8').digest('hex')}`)
}

/**
 * What a written demo was made from: the package's own fingerprint (the one `check` prints and a company's install
 * keeps) and the whole demo's (its sample company, script and ACB's screens too). The version alone does not tell two
 * demos apart: a package is corrected many times under one version before it is put in.
 */
export function demoMark(html: string): { plugin: string; package: string; demo: string } | null {
  const m = /<meta name="acb-demo" content="(\S+) (\S+) ([0-9a-f]{64})">/.exec(html)
  return m && { plugin: m[1], package: m[2], demo: m[3] }
}
