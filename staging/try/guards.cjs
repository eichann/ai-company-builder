// What keeps the trial (「試し場」, staging/README.md) apart from the installed app. CommonJS with no
// dependency: the Electron preload (app-preload.cjs) requires it before the branch's app runs, and the
// tool's plain Node code and the tests (server/tests/unit/try-kit.test.ts) use the same functions.
//
// These guard against accidents with our own branches. They are not a sandbox: the branch's code runs as
// the person, and the AI in the trial runs with the person's real HOME and Claude login.
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

/** The one folder of the trial. No option moves it: a setting that could point elsewhere is the risk. */
const trialRoot = (home = os.homedir()) => path.join(home, 'acb-try')

/** Where `p` really is: symbolic links resolved through the deepest part that exists. */
function realPlace(p) {
  let at = path.resolve(p)
  const rest = []
  for (;;) {
    let link = false
    try { link = fs.lstatSync(at).isSymbolicLink() } catch { /* not there */ }
    try { return path.join(fs.realpathSync(at), ...rest) } catch {
      // A link to nothing still leads somewhere once somebody writes through it.
      if (link) return path.join(realPlace(path.resolve(path.dirname(at), fs.readlinkSync(at))), ...rest)
      const up = path.dirname(at)
      if (up === at) return path.resolve(p)
      rest.unshift(path.basename(at))
      at = up
    }
  }
}

/** True when `p` is `root` or really lies under it. */
function inside(root, p) {
  const rel = path.relative(realPlace(root), realPlace(p))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/** The root must be a real folder (or not made yet) at <home>/acb-try: never a link to somewhere else. */
function assertRoot(root, home = os.homedir()) {
  if (path.resolve(root) !== trialRoot(home)) throw new Error(`試し場の場所は ${trialRoot(home)} だけです（${root}）`)
  let stat = null
  try { stat = fs.lstatSync(root) } catch { return }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`${root} がフォルダではない（別の場所への近道の）ため、止めました`)
}

// A running Electron keeps these links (into the system's temporary folder) in its data folder. Nothing
// is read or written through them, and removing the folder removes the link, not what it names.
const ELECTRON_LINKS = ['SingletonSocket', 'SingletonLock', 'SingletonCookie'].map(name => path.join('userdata', name))

/**
 * No link inside the trial may lead out of it: the tool and the kit read, write and delete through these
 * paths. `app/` (the checkout, whose node_modules link into pnpm's store) is the one part not walked.
 */
function assertNoLinksOut(root) {
  const walk = (dir, top) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const at = path.join(dir, e.name)
      if (e.isSymbolicLink()) {
        if (ELECTRON_LINKS.includes(path.relative(root, at))) continue
        if (top && e.name === 'app') throw new Error(`${at} が別の場所への近道になっているため、止めました`)
        if (!inside(root, at)) throw new Error(`${at} が試し場の外への近道になっているため、止めました`)
      } else if (e.isDirectory() && !(top && e.name === 'app')) walk(at, false)
    }
  }
  walk(root, true)
}

/** Chromium's rule while real sites are closed: no name but this computer's resolves. */
const CLOSED_HOST_RULES = 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1'])

/** The host and port a `net.Socket#connect` call names; null for a local socket path. */
function destinationOf(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (first && typeof first === 'object') {
    if (typeof first.path === 'string' && first.host === undefined) return null
    return { host: String(first.host ?? 'localhost'), port: Number(first.port) }
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null
  return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: Number(first) }
}

/**
 * The app's own process connects only to the trial's server ports and to what it listens on itself, so a
 * production address typed into the trial app is never reached (nor a tunnel on another local port).
 * Child processes (git, the AI's CLIs) and Chromium's network are not covered by this.
 */
function guardConnections(net, ports, log = () => {}) {
  const allowed = new Set(ports.map(Number))
  const listen = net.Server.prototype.listen
  net.Server.prototype.listen = function trialListen(...args) {
    this.once('listening', () => {
      const at = this.address()
      if (at && typeof at === 'object') allowed.add(at.port)
    })
    return listen.apply(this, args)
  }
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function trialConnect(...args) {
    const to = destinationOf(args)
    if (to && !(LOCAL_HOSTS.has(to.host.toLowerCase().replace(/^\[|\]$/g, '')) && allowed.has(to.port))) {
      log(`refused connection ${to.host}:${to.port}`)
      const err = Object.assign(new Error(`trial: ${to.host}:${to.port} is not the trial's server`), { code: 'ECONNREFUSED' })
      process.nextTick(() => this.destroy(err))
      return this
    }
    return connect.apply(this, args)
  }
}

/** A branch name as it may be written into the window's title and a CSS string. */
const labelOf = branch => `試し：${String(branch).replace(/[^\p{L}\p{N}._/ -]/gu, '?').slice(0, 60)}`

const OUTSIDE_WORDS = { type: 'warning', message: '試し場の中の場所を選んでください', detail: '普段の会社のフォルダには触らないようにしています。', buttons: ['わかりました'] }

/**
 * A folder pick and a save pick outside the trial come back as cancelled, so the branch's app never
 * gets the real company folder. Picking a file to read is left alone.
 */
function guardDialogs(dialog, root) {
  const optionsOf = args => args[args.length - 1] ?? {}
  const picksFolder = args => (optionsOf(args).properties ?? []).includes('openDirectory')
  const tell = () => void dialog.showMessageBox(OUTSIDE_WORDS)
  const open = dialog.showOpenDialog.bind(dialog)
  const openSync = dialog.showOpenDialogSync.bind(dialog)
  const save = dialog.showSaveDialog.bind(dialog)
  const saveSync = dialog.showSaveDialogSync.bind(dialog)
  dialog.showOpenDialog = async (...args) => {
    const result = await open(...args)
    if (!picksFolder(args) || result.filePaths.every(p => inside(root, p))) return result
    tell()
    return { canceled: true, filePaths: [] }
  }
  dialog.showOpenDialogSync = (...args) => {
    const paths = openSync(...args)
    if (!picksFolder(args) || !paths || paths.every(p => inside(root, p))) return paths
    tell()
    return undefined
  }
  dialog.showSaveDialog = async (...args) => {
    const result = await save(...args)
    if (result.canceled || !result.filePath || inside(root, result.filePath)) return result
    tell()
    return { canceled: true, filePath: '' }
  }
  dialog.showSaveDialogSync = (...args) => {
    const at = saveSync(...args)
    if (!at || inside(root, at)) return at
    tell()
    return undefined
  }
}

/** Only the trial's own pages open in the person's real browser; anything else is written down instead. */
function guardExternal(shell, origins, write) {
  const open = shell.openExternal.bind(shell)
  shell.openExternal = async (url, options) => {
    let origin = null
    try { origin = new URL(url).origin } catch { /* not an address */ }
    if (origin && origins.includes(origin)) return open(url, options)
    write(url)
  }
}

/** The mark on every page of the app itself (never on a site's window): the title and a label on screen. */
function markWindows(app, label, appDir) {
  const isAppPage = url => {
    if (!url.startsWith('file:')) return false
    try { return inside(appDir, require('node:url').fileURLToPath(url)) } catch { return false }
  }
  const css = `body::after{content:${JSON.stringify(label)};position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;padding:2px 12px;border-radius:999px;background:#b45309;color:#fff;font:bold 12px/18px sans-serif;white-space:nowrap}`
  app.on('browser-window-created', (_event, win) => {
    win.on('page-title-updated', event => {
      if (!isAppPage(win.webContents.getURL())) return
      event.preventDefault()
      win.setTitle(label)
    })
    win.webContents.on('dom-ready', () => {
      if (!isAppPage(win.webContents.getURL())) return
      win.setTitle(label)
      void win.webContents.insertCSS(css)
    })
  })
}

/**
 * Everything the trial app is held to, installed before the branch's code runs. Throws when the app would
 * not be apart from the installed one; the preload then ends the process.
 */
function installAppGuards({ app, dialog, shell }, { net, env, home = os.homedir() }) {
  const root = trialRoot(home)
  assertRoot(root, home)
  if (env.ACB_TRY_ROOT !== root) throw new Error(`ACB_TRY_ROOT is not ${root}`)
  const userData = app.getPath('userData')
  if (!inside(root, userData)) throw new Error(`the app's data folder is outside the trial: ${userData}`)
  let config = {}
  try { config = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8')) } catch { /* none: refused below */ }
  if (config.serverUrl !== env.ACB_TRY_URL || !/^http:\/\/localhost:\d+$/.test(env.ACB_TRY_URL ?? '')) throw new Error('the app is not set to the trial server')

  const personHome = path.join(root, 'home')
  for (const name of ['home', 'documents', 'downloads', 'desktop']) app.setPath(name, personHome)
  app.setAppLogsPath(path.join(root, 'logs', 'app'))
  // The invitation link and the login item stay the installed app's.
  app.setAsDefaultProtocolClient = () => false
  app.removeAsDefaultProtocolClient = () => false
  app.setLoginItemSettings = () => {}

  const note = line => { try { fs.appendFileSync(path.join(root, 'logs', 'refused.log'), `${new Date().toISOString()} ${line}\n`) } catch { /* no log */ } }
  const ports = String(env.ACB_TRY_PORTS ?? '').split(',').filter(Boolean)
  guardConnections(net, ports, note)
  guardDialogs(dialog, root)
  guardExternal(shell, ports.map(p => `http://localhost:${p}`), url => note(`not opened ${url}`))
  if (env.ACB_TRY_SITES !== 'open') app.commandLine.appendSwitch('host-rules', CLOSED_HOST_RULES)
  markWindows(app, labelOf(env.ACB_TRY_BRANCH), path.join(root, 'app', 'client'))
  void app.whenReady().then(() => app.dock?.setBadge('試'))
}

module.exports = { trialRoot, realPlace, inside, assertRoot, assertNoLinksOut, guardConnections, guardDialogs, guardExternal, markWindows, installAppGuards, labelOf, CLOSED_HOST_RULES }
