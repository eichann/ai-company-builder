// The trial app's door for an AI working on a branch (`pnpm try ui …`, staging/README.md): see and operate the
// app's and the sites' windows, and record what the AI in the app called and got back. Loaded by
// app-preload.cjs only, so it is in no released app. A socket file in the trial's folder, no port: no web
// page reaches it, any program of this computer's user does (a development door, not a boundary).
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { CARD_BUTTONS, pressPractice } = require('./press.cjs')

const socketOf = root => path.join(root, 'run', 'control.sock')

// ------------------------------------------------------------------ what runs in a page

/** Finds by the words on screen (label, text, placeholder) or `css:<selector>`, then acts. Sent as text. */
function inPage({ act, target, text, nth, keep }) {
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
  const FIELDS = 'input:not([type=hidden]),textarea,select,[contenteditable=true]'
  const PRESSABLE = `button,a[href],summary,label,[role=button],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=radio],[role=switch],[role=link],[role=row],${FIELDS}`
  const clean = s => (s ?? '').replace(/\s+/g, ' ').trim()
  const namesOf = el => [el.getAttribute('aria-label'), el.matches(FIELDS) ? '' : el.innerText, el.getAttribute('placeholder'), el.getAttribute('aria-placeholder'), el.querySelector?.('.cm-placeholder')?.textContent, el.getAttribute('name'), el.getAttribute('title'), el.type === 'submit' || el.type === 'button' ? el.value : '', ...[...(el.labels ?? [])].map(l => l.innerText)].map(clean).filter(Boolean)
  const all = [...document.querySelectorAll(act === 'type' ? FIELDS : PRESSABLE)].filter(shown)
  let found
  if (target.startsWith('css:')) found = [...document.querySelectorAll(target.slice(4))]
  else if (act === 'type' && target === 'focused') found = document.activeElement ? [document.activeElement] : []
  else {
    const exact = all.filter(el => namesOf(el).includes(target))
    found = exact.length ? exact : all.filter(el => namesOf(el).some(n => n.includes(target)))
    if (!found.length && act === 'click') found = [...document.querySelectorAll('body *')].filter(el => shown(el) && clean(el.innerText) === target).reverse()
  }
  const el = found[nth ?? 0]
  if (!el) return { ok: false, near: all.flatMap(e => namesOf(e).slice(0, 1)).slice(0, 60) }
  if (el.disabled) return { ok: false, disabled: true }
  // A browser card's buttons may send to a real site: only `press-practice` presses them (press.cjs).
  if (act === 'click' && keep && el.closest(keep) && !['やめる', 'くわしく'].includes(clean(el.textContent))) return { ok: false, card: true }
  el.scrollIntoView({ block: 'center' })
  el.focus()
  if (act === 'click') {
    // Menus of the app open on pointer down, not on click.
    const at = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }
    el.dispatchEvent(new PointerEvent('pointerdown', at))
    el.dispatchEvent(new MouseEvent('mousedown', at))
    el.dispatchEvent(new PointerEvent('pointerup', at))
    el.dispatchEvent(new MouseEvent('mouseup', at))
    el.click()
  } else {
    if (el.select) el.select()
    else getSelection().selectAllChildren(el)
    const inserted = text ? document.execCommand('insertText', false, text) : document.execCommand('delete')
    if (!inserted && 'value' in el) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, text)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  return { ok: true, matched: found.length, name: namesOf(el)[0] ?? el.tagName }
}

/**
 * Types into the box beside the 「送る」 button a person could press now (the AI's chat, とまり included),
 * presses it, and answers only once the box let the words go. Every other outcome says why, at once.
 */
async function sendToChat(text) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  // A tab kept mounted behind another is `visibility: hidden` and still has a place on screen.
  const shown = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
  const clean = s => (s ?? '').replace(/\s+/g, ' ').trim()
  const onTop = el => {
    el.scrollIntoView({ block: 'nearest' })
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return Boolean(hit) && (hit === el || el.contains(hit))
  }
  const inFront = () => {
    const dialog = [...document.querySelectorAll('[role=dialog],[role=alertdialog],[aria-modal=true]')].find(shown)
    return dialog ? `前に窓があります（「${clean(dialog.innerText).slice(0, 60)}」）。閉じてから送ってください` : null
  }
  const buttons = [...document.querySelectorAll('[aria-label="送る"]')].filter(shown)
  const button = buttons.find(onTop)
  if (!button) return { ok: false, why: inFront() ?? (buttons.length ? '「送る」ボタンが何かの下に隠れています（ui shot で確かめてください）' : '「送る」ボタンが画面にありません（相談の画面を開いてください）') }
  let box = button.parentElement
  let field
  while (box && !field) {
    field = [...box.querySelectorAll('[contenteditable=true],textarea')].find(shown)
    box = box.parentElement
  }
  if (!field) return { ok: false, why: '入力欄が見つかりません' }
  const written = () => clean('value' in field ? field.value : field.innerText)
  field.focus()
  if (field.select) field.select()
  else getSelection().selectAllChildren(field)
  document.execCommand('insertText', false, text)
  await wait(200)
  if (!written().includes(clean(text))) return { ok: false, why: inFront() ?? '入力欄に文が入りませんでした' }
  if (button.disabled) return { ok: false, why: inFront() ?? '「送る」が押せない状態です（AI の準備がまだかもしれません。ui shot で確かめてください）' }
  button.click()
  for (let i = 0; i < 30; i++) {
    await wait(100)
    if (!written().includes(clean(text))) return { ok: true }
  }
  return { ok: false, why: inFront() ?? '「送る」を押しましたが、文が入力欄に残ったままです（前の返事の途中かもしれません。ui text で確かめてください）' }
}

// ------------------------------------------------------------------ what the AI called and got back

const cut = v => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s && s.length > 4000 ? `${s.slice(0, 4000)}…（${s.length}文字）` : s
}

/** Reads the app's own chat stream (`data: {…}` lines) as the chat server writes it. */
function recordAi(http, file) {
  const turns = new EventTarget()
  const open = new WeakMap()
  const note = row => fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...row })}\n`, { mode: 0o600 })
  const feed = (res, chunk) => {
    if (!res.req?.url?.startsWith('/api/chat') || !chunk || typeof chunk === 'function') return
    let turn = open.get(res)
    if (!turn) {
      turn = { rest: '', text: '', tools: [], errors: [], decoder: new TextDecoder() }
      open.set(res, turn)
      res.once('close', () => {
        if (!turn.text && !turn.tools.length && !turn.errors.length) return
        if (turn.text) note({ kind: 'reply', text: cut(turn.text) })
        turns.dispatchEvent(Object.assign(new Event('turn'), { turn: { reply: turn.text, tools: turn.tools, errors: turn.errors } }))
      })
    }
    turn.rest += typeof chunk === 'string' ? chunk : turn.decoder.decode(chunk, { stream: true })
    const lines = turn.rest.split('\n')
    turn.rest = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue
      let e
      try { e = JSON.parse(line.slice(6)) } catch { continue }
      if (e.type === 'text-delta') turn.text += e.delta ?? ''
      else if (e.type === 'tool-input-available' || e.type === 'tool-input-error') {
        turn.tools.push({ id: e.toolCallId, tool: e.toolName, input: cut(e.input) })
        note({ kind: 'call', id: e.toolCallId, tool: e.toolName, input: cut(e.input), ...(e.errorText ? { error: cut(e.errorText) } : {}) })
      } else if (/^tool-(output-|approval-request)/.test(e.type ?? '')) {
        const row = { kind: e.type.replace(/^tool-/, ''), id: e.toolCallId, ...(e.output !== undefined ? { output: cut(e.output) } : {}), ...(e.errorText ? { error: cut(e.errorText) } : {}) }
        const call = turn.tools.find(t => t.id === e.toolCallId)
        if (call) Object.assign(call, { result: row.kind, ...(row.error ? { error: row.error } : {}) })
        note({ ...row, tool: call?.tool })
      } else if (e.type === 'error') {
        turn.errors.push(cut(e.errorText))
        note({ kind: 'error', error: cut(e.errorText) })
      }
    }
  }
  for (const name of ['write', 'end']) {
    const own = http.ServerResponse.prototype[name]
    http.ServerResponse.prototype[name] = function recorded(chunk, ...rest) {
      try { feed(this, chunk) } catch { /* the record never breaks the chat */ }
      return own.call(this, chunk, ...rest)
    }
  }
  return turns
}

// ------------------------------------------------------------------ the app's sign-in

/**
 * The app keeps its sign-in in memory only, as the released one does, so every restart would ask again. The
 * trial remembers the practice account last signed in with (until signed out) and signs in with it on screen.
 */
function rememberSignIn(ipcMain, file) {
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) => handle(channel, async (event, ...args) => {
    const result = await listener(event, ...args)
    if (channel === 'auth:signOut') fs.rmSync(file, { force: true })
    else if (channel === 'auth:signIn' && !result?.error && result?.success !== false) fs.writeFileSync(file, JSON.stringify({ email: args[0], password: args[1] }), { mode: 0o600 })
    return result
  })
  return async wc => {
    let account
    try { account = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return }
    for (let i = 0; i < 100 && !wc.isDestroyed(); i++) {
      const field = (selector, text) => wc.executeJavaScript(`(${inPage})(${JSON.stringify({ act: 'type', target: `css:${selector}`, text })})`, true)
      if ((await field('input[type=password]', account.password)).ok) {
        await field('input[type=email]', account.email)
        await wc.executeJavaScript(`(${inPage})(${JSON.stringify({ act: 'click', target: 'css:button[type=submit]' })})`, true)
        return
      }
      await new Promise(done => setTimeout(done, 200))
    }
  }
}

// ------------------------------------------------------------------ windows

/**
 * Windows open without taking the keyboard from whatever the person is doing (restarts after a change
 * included), until `front` is asked for (the owner's launcher does). macOS takes the front when a window
 * is created shown, so it is made hidden and then shown inactive (measured on a Mac, 2026-12-29).
 */
function quietWindows(electron) {
  const Real = electron.BrowserWindow
  let front = false
  const { show, focus } = Real.prototype
  const appFocus = electron.app.focus.bind(electron.app)
  Real.prototype.show = function () { return front ? show.call(this) : this.showInactive() }
  Real.prototype.focus = function () { if (front) focus.call(this) }
  electron.app.focus = options => { if (front) appFocus(options) }
  class Quiet extends Real {
    static [Symbol.hasInstance](value) { return value instanceof Real }
    constructor(options = {}) {
      super(front ? options : { ...options, show: false })
      if (!front && options.show !== false) this.showInactive()
    }
  }
  const bringFront = () => {
    front = true
    appFocus({ steal: true })
    for (const win of Real.getAllWindows()) if (win.isVisible()) { show.call(win); focus.call(win) }
  }
  return { Window: Quiet, bringFront }
}

/** The app's ES modules import `electron` after this preload: give them the same module with one class swapped. */
function swapWindowClass(electron, Window) {
  const swapped = new Proxy({}, { get: (_t, name) => (name === 'BrowserWindow' ? Window : electron[name]) })
  globalThis.__acbTryElectron = swapped
  const source = `const e = globalThis.__acbTryElectron; export default e; ${Object.keys(electron).map(name => `export const ${name} = e.${name};`).join(' ')}`
  require('node:module').registerHooks({
    resolve: (specifier, context, next) => (specifier === 'electron' ? { url: 'acb-try:electron', shortCircuit: true } : next(specifier, context)),
    load: (url, context, next) => (url === 'acb-try:electron' ? { format: 'module', source, shortCircuit: true } : next(url, context)),
  })
}

function commands({ webContents, root, devServerUrl, turns, bringFront }) {
  const isApp = wc => Boolean(devServerUrl) && wc.getURL().startsWith(devServerUrl)
  const pages = () => webContents.getAllWebContents().filter(wc => !wc.isDestroyed() && !wc.getURL().startsWith('devtools://'))
  const pick = win => {
    const all = pages()
    const found = win === undefined ? all.find(isApp) : all.find(wc => String(wc.id) === String(win)) ?? all.find(wc => wc.getURL().includes(win) || wc.getTitle().includes(win))
    if (!found) throw new Error(`窓がありません${win === undefined ? '（アプリの画面がまだ開いていません）' : `: ${win}`}`)
    return found
  }
  const run = (frame, fn, arg) => frame.executeJavaScript(`(${fn})(${JSON.stringify(arg)})`, true)
  const framesOf = wc => wc.mainFrame.framesInSubtree
  const act = async (win, arg) => {
    let near = []
    for (const frame of framesOf(pick(win))) {
      let result
      try { result = await run(frame, inPage, { ...arg, keep: CARD_BUTTONS }) } catch { continue }
      if (result.card) throw new Error(`ブラウザ操作のカードのボタンは ui click では押しません。練習用のサイトなら pnpm try ui press-practice "${arg.target}"`)
      if (result.ok || result.disabled) return result
      near = near.concat(result.near ?? [])
    }
    throw new Error(`見つかりません: ${arg.target}\n画面にある物: ${near.slice(0, 60).join(' / ')}`)
  }
  return {
    ping: () => ({ pid: process.pid }),
    windows: () => pages().map(wc => ({ id: wc.id, kind: isApp(wc) ? 'app' : 'other', title: wc.getTitle(), url: wc.getURL() })),
    shot: async ({ win }) => {
      const wc = pick(win)
      const image = await wc.capturePage(undefined, { stayHidden: true, stayAwake: true })
      if (image.isEmpty()) throw new Error('この窓は写真が撮れませんでした（画面に出ていない窓）')
      const file = path.join(root, 'shots', `${new Date().toISOString().replace(/[:.]/g, '-')}-${wc.id}.png`)
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, image.toPNG(), { mode: 0o600 })
      return { file }
    },
    text: async ({ win }) => {
      const out = []
      for (const frame of framesOf(pick(win))) {
        try {
          const text = await frame.executeJavaScript('document.body?.innerText ?? ""')
          if (text.trim()) out.push(text)
        } catch { /* a frame that is going away */ }
      }
      return { text: out.join('\n--- frame ---\n') }
    },
    click: ({ win, args: [target], nth }) => act(win, { act: 'click', target, nth }),
    type: ({ win, args: [target, text = ''], nth }) => act(win, { act: 'type', target, text, nth }),
    press: async ({ win, args: [keyCode, ...modifiers] }) => {
      const wc = pick(win)
      // A key that presses the focused button follows the same rule as `click`.
      if (/^(enter|return|space| )$/i.test(keyCode ?? '') && await wc.executeJavaScript(`Boolean(document.activeElement?.closest(${JSON.stringify(CARD_BUTTONS)}))`)) {
        throw new Error('ブラウザ操作のカードのボタンはキーでは押しません。練習用のサイトなら pnpm try ui press-practice')
      }
      for (const type of ['keyDown', 'char', 'keyUp']) if (type !== 'char' || keyCode === 'Enter') wc.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : keyCode, modifiers })
      return { ok: true }
    },
    js: async ({ win, args: [code] }) => ({ value: await pick(win).executeJavaScript(code, true) }),
    ask: async ({ win, args: [text], timeout = 300 }) => {
      let done
      const answered = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${timeout}秒待っても返事が終わりません（pnpm try logs ai と ui shot で確かめてください）`)), timeout * 1000)
        done = e => { clearTimeout(timer); resolve(e.turn) }
        turns.addEventListener('turn', done, { once: true })
      })
      answered.catch(() => {})
      const sent = await run(pick(win).mainFrame, sendToChat, text)
      if (!sent.ok) { turns.removeEventListener('turn', done); throw new Error(sent.why) }
      return answered
    },
    'press-practice': ({ args: [label] }) => pressPractice({ appWc: pick(), contents: pages, isApp, label }),
    front: () => { bringFront(); return { ok: true } },
  }
}

function listen(net, file, table) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.rmSync(file, { force: true })
  const server = net.createServer(socket => {
    let buffered = ''
    socket.on('error', () => {})
    socket.on('data', async data => {
      buffered += data
      const end = buffered.indexOf('\n')
      if (end < 0) return
      const line = buffered.slice(0, end)
      buffered = ''
      try {
        const { cmd, ...request } = JSON.parse(line)
        if (!Object.hasOwn(table, cmd)) throw new Error(`知らない操作です: ${cmd}`)
        socket.end(JSON.stringify({ ok: true, result: await table[cmd]({ args: [], ...request }) }))
      } catch (err) {
        socket.end(JSON.stringify({ ok: false, error: err.message }))
      }
    })
  })
  server.listen(file, () => fs.chmodSync(file, 0o600))
  server.unref()
  return server
}

function installControl(electron, { root, env }) {
  const { app, webContents, ipcMain } = electron
  const logs = path.join(root, 'logs')
  fs.mkdirSync(logs, { recursive: true, mode: 0o700 })
  const turns = recordAi(require('node:http'), path.join(logs, 'ai.jsonl'))
  const { Window, bringFront } = quietWindows(electron)
  swapWindowClass(electron, Window)
  fs.mkdirSync(path.join(root, 'run'), { recursive: true, mode: 0o700 })
  const signInAgain = rememberSignIn(ipcMain, path.join(root, 'run', 'sign-in.json'))
  // As the installed app names itself to sites (a development run leaves its name out).
  app.once('ready', () => {
    const bare = app.userAgentFallback.replace(/ (\S*ai-company-builder\S*|AICompanyBuilder)\/\S+/gi, '')
    app.userAgentFallback = bare.replace(' Chrome/', ` AICompanyBuilder/${env.ACB_TRY_VERSION} Chrome/`)
  })
  // A restart after a change ends the app abruptly: what a login leaves behind is written at once.
  app.on('session-created', ses => {
    let pending = null
    ses.cookies.on('changed', () => { pending ??= setTimeout(() => { pending = null; void ses.cookies.flushStore(); ses.flushStorageData() }, 200) })
  })
  app.on('web-contents-created', (_event, wc) => {
    const say = words => fs.appendFileSync(path.join(logs, 'renderer.log'), `${new Date().toISOString()} [${wc.id}] ${cut(words)}\n`, { mode: 0o600 })
    wc.on('console-message', e => { if (e.level === 'error' || e.level === 'warning') say(`${e.level}: ${e.message}`) })
    // Once per start: the app's first page. A sign-in screen reached later is the person's own.
    let first = true
    wc.on('did-finish-load', () => {
      if (!first || !env.VITE_DEV_SERVER_URL || !wc.getURL().startsWith(env.VITE_DEV_SERVER_URL)) return
      first = false
      signInAgain(wc).catch(() => {})
    })
    wc.on('render-process-gone', (_e, details) => say(`画面が落ちました: ${details.reason}`))
    wc.on('did-fail-load', (_e, code, description, url) => { if (code !== -3) say(`読み込めませんでした: ${code} ${description} ${url}`) })
  })
  void app.whenReady().then(() => listen(require('node:net'), socketOf(root), commands({ webContents, root, devServerUrl: env.VITE_DEV_SERVER_URL, turns, bringFront })))
}

module.exports = { socketOf, inPage, sendToChat, rememberSignIn, recordAi, quietWindows, commands, listen, installControl }
