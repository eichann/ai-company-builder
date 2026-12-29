// What keeps the trial (「試し場」, staging/README.md) apart from the installed app: its data, the company
// folder and the invitation links. Nothing else is held back: the app talks and sends as it does for
// members (owner decision 2026-12-29: a development environment, fast to try, like production).
//
// CommonJS with no dependency: the Electron preload (app-preload.cjs) requires it before the branch's app
// runs, and the tool's plain Node code and the tests (server/tests/unit/try-kit.test.ts) use the same
// functions. Against accidents, not a sandbox.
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
// The checkout the tool makes for a branch nobody is working on: its node_modules link into pnpm's store.
// The Electron stand-in's folder is the tool's own.
const NOT_WALKED = ['app']

/**
 * No link inside the trial may lead out of it: the tool reads, writes and deletes through these paths.
 */
function assertNoLinksOut(root) {
  const walk = (dir, top) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const at = path.join(dir, e.name)
      if (e.isSymbolicLink()) {
        if (ELECTRON_LINKS.includes(path.relative(root, at))) continue
        if (top && NOT_WALKED.includes(e.name)) throw new Error(`${at} が別の場所への近道になっているため、止めました`)
        if (!inside(root, at)) throw new Error(`${at} が試し場の外への近道になっているため、止めました`)
      } else if (e.isDirectory() && !(top && NOT_WALKED.includes(e.name))) walk(at, false)
    }
  }
  walk(root, true)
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

/** The mark on every page of the app itself (never on a site's window): the title and a label on screen. */
function markWindows(app, label, devServerUrl) {
  const isAppPage = url => Boolean(devServerUrl) && url.startsWith(devServerUrl)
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
 * Installed before the branch's code runs. Throws when the app would not be apart from the installed one;
 * the preload then ends the process.
 */
function installAppGuards({ app, dialog }, { env, home = os.homedir() }) {
  const root = trialRoot(home)
  assertRoot(root, home)
  if (env.ACB_TRY_ROOT !== root) throw new Error(`ACB_TRY_ROOT is not ${root}`)
  const userData = app.getPath('userData')
  if (!inside(root, userData)) throw new Error(`the app's data folder is outside the trial: ${userData}`)

  // The default place of the company folder, and where downloads land.
  const personHome = path.join(root, 'home')
  for (const name of ['home', 'documents', 'downloads', 'desktop']) app.setPath(name, personHome)
  app.setAppLogsPath(path.join(root, 'logs', 'app'))
  // The invitation link and the login item stay the installed app's.
  app.setAsDefaultProtocolClient = () => false
  app.removeAsDefaultProtocolClient = () => false
  app.setLoginItemSettings = () => {}

  guardDialogs(dialog, root)
  markWindows(app, labelOf(env.ACB_TRY_BRANCH), env.VITE_DEV_SERVER_URL)
  void app.whenReady().then(() => app.dock?.setBadge('試'))
}

module.exports = { trialRoot, realPlace, inside, assertRoot, assertNoLinksOut, guardDialogs, markWindows, installAppGuards, labelOf }
