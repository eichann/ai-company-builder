// Electron's implementations of the ports feature modules depend on
// (electron/features/ports.ts). Shell layer: with main.ts, preload.ts and
// voice-input.ts, the only code that imports Electron. Over 300 lines on
// purpose: everything another desktop shell must re-implement is in one file.

import path from 'path'
import { pathToFileURL } from 'url'
import { app, utilityProcess, BrowserWindow, dialog, nativeImage, net, Notification, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, shell, type Session, type WebContents, type WebFrameMain, type WebPreferences } from 'electron'
import type { AllowedRoots } from './allowed-roots'
import type { ProgramProcess } from './features/plugins/program-process'
import { localFileTarget, localVideoTarget, videoFileResponse } from './local-file-protocol'
import { MEDIA_SCHEME } from '../shared/video-files'
import { isPluginAddress, PLUGIN_SCHEME, pluginFrameNavigationAllowed } from '../shared/plugin-bridge'
import { srcdocFrameNavigationAllowed } from '../shared/srcdoc-frames'
import type { PluginFileServer } from './features/plugins/protocol'
import { DOC_SCHEME } from '../shared/doc-frame'
import { DRIVE_PLAYER_SCHEME } from '../shared/doc-drive-player'
import { allowPermission, isAppPage, type AppPage } from './permission-policy'
import { appSessionProxyScript } from './app-session-exits'
import { webLinkForBrowser } from './external-url'
import type { DesktopShell, WindowPort } from './features/ports'
import type { ChatWindowHost } from './features/chat-windows/ipc'
import type { WindowInput } from './features/chat/own-words'
import type { MessageBoxHost } from './sync/message-box-dialog'
import type { SecretBox } from './services/api-key-store'
import { CLOSE_DURING_SYNC_CHOICES, CLOSE_DURING_SYNC_QUESTION, createCloseGuard, type CloseAnswer, type CloseGuard } from './services/close-guard'
import { appLog, logCode, logWarn } from './app-log'

/** Desktop notifications still on screen (one that is garbage-collected loses its click). */
const liveNotifications = new Set<Notification>()

/** The member at this PC: one of ACB's windows in front, and how long nobody touched the keyboard or mouse. */
export const personAtApp = {
  inFront: () => BrowserWindow.getFocusedWindow() !== null,
  idleMs: () => powerMonitor.getSystemIdleTime() * 1000,
}

/**
 * Keeps this PC from falling asleep by itself while an AI works (a consultation's turn, a job's run); returns the
 * release. The display may still sleep, and a closed lid or 「スリープ」 still puts the PC to sleep. The same on
 * battery: work cut off half-way costs the member more than the minutes it takes, and it ends with the work.
 */
export function keepAwake(): () => void {
  const id = powerSaveBlocker.start('prevent-app-suspension')
  return () => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id) }
}

export const desktopShell: DesktopShell = {
  openPath: (target) => shell.openPath(target),
  async openExternal(url) {
    // Another app's own link (a connector's app link, external-url.ts): refused when no app on this computer takes
    // it, so the caller opens the web page instead — the OS would otherwise show its "find an app" prompt.
    if (!/^(https?|mailto):/i.test(url) && !app.getApplicationNameForProtocol(url)) throw new Error('No app opens this link')
    await shell.openExternal(url)
  },
  async selectDirectory() {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.filePaths[0] || null
  },
  async selectSavePath({ title, defaultPath, buttonLabel }) {
    const result = await dialog.showSaveDialog({ title, defaultPath, buttonLabel, properties: ['createDirectory', 'showOverwriteConfirmation'] })
    return result.canceled ? null : result.filePath || null
  },
  // Native drag to external apps (browser, Finder, Slack, etc.)
  startDrag(sender, file) {
    (sender as WebContents).startDrag({
      file,
      icon: nativeImage.createFromDataURL(
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg=='
      ),
    })
  },
  notify(title, body, onClick) {
    if (!Notification.isSupported()) return
    const shown = new Notification({ title, body })
    liveNotifications.add(shown)
    shown.on('click', () => { liveNotifications.delete(shown); onClick?.() })
    shown.on('close', () => liveNotifications.delete(shown))
    shown.show()
  },
  setBadgeCount(count) {
    try { app.setBadgeCount(Math.max(0, Math.floor(count))) } catch { /* no badge on this system */ }
  },
}

/**
 * The OS keychain-backed encryption for secrets in config.json (the API key).
 * On Linux, safeStorage's 'basic_text' backend (no keyring) only obfuscates
 * with a fixed password, so it counts as unavailable. Before app ready it is
 * unavailable too (the key store retries later).
 */
export const secretBox: SecretBox = {
  available() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false
      if (process.platform === 'linux') {
        const backend = safeStorage.getSelectedStorageBackend()
        if (backend === 'basic_text' || backend === 'unknown') return false
      }
      return true
    } catch {
      return false
    }
  },
  encrypt: (text) => safeStorage.encryptString(text),
  decrypt: (data) => safeStorage.decryptString(data),
}

/** Events to the app's window; dropped while it does not exist or is destroyed. */
export function createWindowPort(getWindow: () => BrowserWindow | null): WindowPort {
  return {
    send(channel, ...payload) {
      const win = getWindow()
      if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...payload)
    },
  }
}

/** Events to several windows at once (the main window and the consultation windows); dead ones are skipped. */
export function createBroadcastPort(getWindows: () => Array<BrowserWindow | null | undefined>): WindowPort {
  return {
    send(channel, ...payload) {
      for (const win of getWindows()) {
        if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, ...payload)
      }
    },
  }
}

export interface WindowBounds { x?: number; y?: number; width: number; height: number }

/**
 * Every app window shows only the app's page: a link that would open a new
 * window (`target="_blank"` in a chat answer or a markdown preview,
 * window.open) or navigate the window away from the app opens in the member's
 * own browser instead (http / https only; anything else is just refused).
 * Without this, Electron opened such links in a new app window. Only the main
 * frame: the PDF preview's iframe is Chromium's viewer and navigates itself.
 * Subframes: a plugin's frame and a frame showing a srcdoc (a rich reply) navigate nowhere.
 */
export function keepAppPageInWindow(contents: WebContents, page: AppPage): void {
  const openInBrowser = (url: string) => {
    const link = webLinkForBrowser(url)
    if (link) void shell.openExternal(link).catch(() => { /* no browser: nothing to do */ })
  }
  contents.setWindowOpenHandler(({ url, referrer }) => {
    // A plugin's screen opens nothing, not even in the browser (its sandbox refuses popups too).
    if (!isPluginAddress(url) && !isPluginAddress(referrer?.url)) openInBrowser(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', event => {
    if (isAppPage(event.url, page)) return
    event.preventDefault()
    if (!isPluginAddress(event.url)) openInBrowser(event.url)
  })
  // A frame showing a plugin's page navigates nowhere; only the app's own frames load one (plugin-frame.md).
  // A frame showing a srcdoc (a rich reply) stays on it: main's backstop behind the renderer's (srcdoc-frames.ts).
  contents.on('will-frame-navigate', event => {
    if (event.isMainFrame) return
    const from = event.frame?.url
    const srcdocOk = srcdocFrameNavigationAllowed({ frameUrl: from, ancestorUrls: ancestorUrls(event.frame), initiatorUrl: frameUrl(event.initiator), targetUrl: event.url })
    if (!srcdocOk || !pluginFrameNavigationAllowed(from, event.url)) event.preventDefault()
  })
}

/** A frame's address; a frame already gone reads as none. */
function frameUrl(frame: WebFrameMain | null | undefined): string | undefined {
  try { return frame?.url } catch { return undefined }
}

/** Where each frame above `frame` is, its parent first. */
function ancestorUrls(frame: WebFrameMain | null | undefined): string[] {
  const urls: string[] = []
  try {
    for (let above = frame?.parent; above; above = above.parent) urls.push(above.url)
  } catch { /* a frame gone meanwhile: what was read stands */ }
  return urls
}

/** Saved bounds only when they still lie on a connected display (a monitor may be gone); else only the size. */
function usableBounds(saved: WindowBounds | undefined, fallback: WindowBounds): WindowBounds {
  if (!saved || !(saved.width >= 420) || !(saved.height >= 480)) return fallback
  const size = { width: Math.round(saved.width), height: Math.round(saved.height) }
  if (typeof saved.x !== 'number' || typeof saved.y !== 'number') return size
  const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
    saved.x! < a.x + a.width - 80 && saved.x! + size.width > a.x + 80 && saved.y! >= a.y - 10 && saved.y! < a.y + a.height - 80)
  return onScreen ? { ...size, x: Math.round(saved.x), y: Math.round(saved.y) } : size
}

/**
 * The person's own input on an app window, for 「本人の頼み」 (features/chat/own-words.ts). Only input from the OS (or
 * main's own `sendInputEvent`, used only on 「ブラウザ操作」's window) reaches `before-input-event` (keys) and `input-event`
 * (pointer): a page's synthetic event, a script's click() or an agent never does. Only what the press is goes on (its type, the key's name), never what was typed.
 */
export interface WindowInputWatch {
  seen(webContentsId: number, input: WindowInput): void
  gone(webContentsId: number): void
}
function watchWindowInput(contents: WebContents, watch: WindowInputWatch | undefined): void {
  if (!watch) return
  const id = contents.id
  contents.on('before-input-event', (_event, input) => watch.seen(id, { type: input.type, key: input.key, isAutoRepeat: input.isAutoRepeat, meta: input.meta, control: input.control, isComposing: input.isComposing }))
  contents.on('input-event', (_event, input) => {
    if (input.type === 'mouseDown' || input.type === 'touchStart' || input.type === 'gestureTap') watch.seen(id, { type: input.type })
  })
  contents.once('destroyed', () => watch.gone(id))
}

/**
 * Consultation windows (「別ウィンドウで開く」, features/chat-windows): the
 * same page, preload and web preferences as the main window (`webPreferences`
 * is the main window's, so the hardening is one copy), loaded with
 * `?window=chat`; no other page, no popups (`keepAppPageInWindow`). The last
 * bounds are remembered.
 */
export function createChatWindowHost(options: {
  webPreferences: () => WebPreferences
  page: () => AppPage
  load: (win: BrowserWindow) => void
  bounds: { load(): WindowBounds | undefined; save(bounds: WindowBounds): void }
  /** The person's presses on these windows (「本人の頼み」). */
  input?: WindowInputWatch
}) {
  const windows = new Map<number, BrowserWindow>()
  // Closes the app asks for (quitting, sign-out, the main window closed) do not ask the member.
  let quitting = false
  const forced = new Set<number>()
  const host: ChatWindowHost = {
    open({ title, confirmClose, onClosed }) {
      const remembered = usableBounds(options.bounds.load(), { width: 760, height: 860 })
      // Another window already sits where the last one was: step aside so both show.
      const offset = windows.size * 28
      const win = new BrowserWindow({
        ...remembered,
        ...(remembered.x !== undefined && remembered.y !== undefined ? { x: remembered.x + offset, y: remembered.y + offset } : {}),
        minWidth: 420,
        minHeight: 480,
        title,
        titleBarStyle: 'default',
        show: false,
        webPreferences: options.webPreferences(),
      })
      const id = win.webContents.id
      windows.set(id, win)
      keepAppPageInWindow(win.webContents, options.page())
      watchWindowInput(win.webContents, options.input)
      win.once('ready-to-show', () => win.show())
      let confirmed = false
      win.on('close', event => {
        try { options.bounds.save(win.getNormalBounds()) } catch { /* bounds are a convenience */ }
        if (confirmed || quitting || forced.has(id)) return
        const question = confirmClose()
        if (!question) return
        event.preventDefault()
        void dialog.showMessageBox(win, {
          type: 'warning', message: question.message, detail: question.detail,
          buttons: ['閉じる', 'キャンセル'], defaultId: 1, cancelId: 1,
        }).then(({ response }) => {
          if (response !== 0 || win.isDestroyed()) return
          confirmed = true
          win.close()
        })
      })
      win.on('closed', () => { windows.delete(id); forced.delete(id); onClosed() })
      options.load(win)
      return id
    },
    focus(windowId) {
      const win = windows.get(windowId)
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    },
    close(windowId) {
      const win = windows.get(windowId)
      if (!win || win.isDestroyed()) return
      forced.add(windowId)
      win.close()
    },
  }
  return {
    host,
    /** The app is quitting: windows close without asking. */
    quitting() { quitting = true },
    webContents: (windowId: number): WebContents | undefined => {
      const win = windows.get(windowId)
      return win && !win.isDestroyed() ? win.webContents : undefined
    },
    windows: () => [...windows.values()],
  }
}

/**
 * The app's page in every window. `appDir` holds preload.js; the page is
 * ../dist/index.html, or the Vite dev server. `?window=chat` shows only one
 * consultation (src/main.tsx).
 */
export function createAppPages(appDir: string) {
  return {
    /**
     * The web preferences of every app window: the main one and the consultation
     * windows (「別ウィンドウで開く」) share this one copy — isolated, sandboxed, no
     * Node, the one preload; the page's CSP comes with index.html.
     */
    webPreferences(): WebPreferences {
      const disableElectronSpellcheck =
        process.env.ELECTRON_DISABLE_SPELLCHECK === '1' ||
        process.env.ELECTRON_DISABLE_SPELL_CHECKING === '1'
      return {
        preload: path.join(appDir, 'preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        // Reversible A/B test switch for input lag diagnosis.
        spellcheck: !disableElectronSpellcheck,
        // Required for the in-iframe Chromium PDF Viewer to render `blob:` PDFs in
        // packaged builds. Without this, dev (HTTP origin) happens to work but the
        // production file:// origin blocks the embedded PDF viewer.
        plugins: true,
      }
    },
    /** Where the page comes from: what counts as the app's own page for web permissions (permission-policy.ts). */
    page(): AppPage {
      return { file: pathToFileURL(path.join(appDir, '../dist/index.html')).href, devServerUrl: process.env.VITE_DEV_SERVER_URL || undefined }
    },
    load(win: BrowserWindow, query?: Record<string, string>) {
      if (process.env.VITE_DEV_SERVER_URL) {
        const url = new URL(process.env.VITE_DEV_SERVER_URL)
        for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value)
        void win.loadURL(url.toString())
      } else {
        void win.loadFile(path.join(appDir, '../dist/index.html'), query ? { query } : undefined)
      }
    },
  }
}

/**
 * The main window. Closing it (or quitting) first lets the renderer save every
 * open tab (services/close-guard.ts); `askClose` sends it app:closeRequested.
 */
export function createMainWindowHost(options: {
  webPreferences: () => WebPreferences
  page: () => AppPage
  load: (win: BrowserWindow) => void
  askClose: (window: WindowPort) => void
  /** Sent with requests to image.docbase.io (its images answer 403 otherwise). */
  docbaseCookie: () => string | undefined
  onClosed: () => void
  /** The running app's sync (null until it is wired): closing waits for it. */
  sync: () => { isRunning(): boolean; whenIdle(): Promise<void>; resumeAutomaticRuns(): void } | null
  /** The window got the focus (気づき reads again when its answer is old: features/insights). */
  onFocus?: () => void
  /** The person's presses on the window (「本人の頼み」). */
  input?: WindowInputWatch
  /** The window's page went (reloaded, or its renderer died) while the window stays: what it ran is gone. */
  onPageGone?: () => void
}) {
  let current: BrowserWindow | null = null
  let guard: CloseGuard | null = null
  let quitRequested = false
  const live = () => (current && !current.isDestroyed() ? current : null)
  const port = createWindowPort(() => current)
  return {
    window: () => current,
    /** Events to the main window. */
    port,
    open() {
      const win = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 1000,
        minHeight: 600,
        titleBarStyle: 'hiddenInset',
        // AI turns run in this window while it is open, also behind other apps or minimized (ai-turns.md).
        webPreferences: { ...options.webPreferences(), backgroundThrottling: false },
      })
      current = win
      win.on('closed', options.onClosed)
      if (options.onFocus) win.on('focus', options.onFocus)
      if (options.onPageGone) {
        const gone = options.onPageGone
        win.webContents.on('render-process-gone', () => gone())
        win.webContents.on('did-start-navigation', details => { if (details.isMainFrame && !details.isSameDocument) gone() })
      }
      keepAppPageInWindow(win.webContents, options.page())
      watchWindowInput(win.webContents, options.input)
      const winGuard = createCloseGuard({
        ask: () => options.askClose(port),
        close: () => { if (!win.isDestroyed()) win.close() },
        quit: () => app.quit(),
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
        sync: {
          running: () => options.sync()?.isRunning() ?? false,
          done: () => options.sync()?.whenIdle() ?? Promise.resolve(),
          resume: () => options.sync()?.resumeAutomaticRuns(),
          confirm: async () => {
            const { response } = await dialog.showMessageBox(win, { type: 'warning', ...CLOSE_DURING_SYNC_QUESTION })
            const choice = CLOSE_DURING_SYNC_CHOICES[response] ?? 'stay'
            if (choice === 'stay') quitRequested = false
            return choice
          },
        },
      })
      if (quitRequested) winGuard.onQuitRequested()
      guard = winGuard
      win.on('close', event => { if (!winGuard.onClose()) event.preventDefault() })
      // Fully disable spell checker to prevent dictionary loading overhead (especially for Japanese IME)
      win.webContents.session.setSpellCheckerLanguages([])
      const docbaseCookie = options.docbaseCookie()
      if (docbaseCookie) {
        win.webContents.session.webRequest.onBeforeSendHeaders({ urls: ['https://image.docbase.io/*'] }, (details, callback) => {
          details.requestHeaders['Cookie'] = docbaseCookie
          callback({ requestHeaders: details.requestHeaders })
        })
      }
      // DevTools disabled for performance testing: win.webContents.openDevTools() to enable.
      options.load(win)
    },
    /** `before-quit`: once the renderer says close, quit instead of only closing. */
    quitting() { quitRequested = true; guard?.onQuitRequested() },
    /** The renderer's answer to app:closeRequested; only the main window may answer. */
    answerClose(senderId: number, answer: CloseAnswer) {
      const win = live()
      if (!win || senderId !== win.webContents.id) return
      if (answer === 'ack' || answer === 'close' || answer === 'stay') guard?.answer(answer)
      if (answer === 'stay') quitRequested = false
    },
    isWindow: (webContentsId: number) => live()?.webContents.id === webContentsId,
    /** The main window has the focus now (the member is looking at the app). */
    isFocused: () => live()?.isFocused() ?? false,
    /** Brings it to the front; false when there is none. */
    focus() {
      const win = live()
      if (!win) return false
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      return true
    },
  }
}

/** Sync's questions as native message boxes, on the window when there is one. */
export function createMessageBoxHost(getWindow: () => BrowserWindow | null): MessageBoxHost {
  return {
    hasWindow: () => { const win = getWindow(); return !!win && !win.isDestroyed() },
    showMessageBox: (options) => {
      const current = getWindow()
      const win = current && !current.isDestroyed() ? current : null
      return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
    },
  }
}

/**
 * Web permissions (camera / microphone, notifications, clipboard, …) on one
 * session: only what the app's own page uses, nothing for any other page
 * (permission-policy.ts). Without a handler Electron grants every request.
 */
export function denyUnexpectedPermissions(ses: Session, page: AppPage): void {
  ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    const allowed = allowPermission(permission, details.requestingUrl, page)
    // The permission's name only: the URL may name a file of the company folder.
    if (!allowed) logWarn('permissions', 'refused a request', { permission: logCode(permission) })
    callback(allowed)
  })
  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin, details) =>
    allowPermission(permission, details.requestingUrl ?? requestingOrigin, page))
}

/**
 * Every session gets `denyUnexpectedPermissions`: the default one once the app
 * is ready, and each one created later (a partition). Call before app ready.
 */
export function guardEverySession(page: AppPage): void {
  app.on('session-created', ses => denyUnexpectedPermissions(ses, page))
  void app.whenReady().then(() => denyUnexpectedPermissions(session.defaultSession, page))
}

/**
 * The browser engine writes the start of a download before anybody says where it goes: from here on into `folder`, not into
 * the person's own downloads folder. One place for the whole app is all Electron has (a session's `setDownloadPath` leaves
 * it as it was; measured, Electron 45). Set only once the app's own session is there: that one keeps the person's folder as
 * where its save dialog opens. Read `app.getPath('downloads')` before calling this.
 */
export function startDownloadsIn(folder: string): void {
  void app.whenReady().then(() => {
    if (session.defaultSession) app.setPath('downloads', folder)
  })
}

/**
 * The app's Blink settings, for every page of every session (Chromium hands the switch to each renderer
 * process, a plugin frame's and a document view's too). The ONE place the `blink-settings` switch is
 * written: Chromium keeps only the last value of a switch, so a second `appendSwitch('blink-settings', …)`
 * elsewhere would silently drop these (tests/blink-settings-one-place.test.ts). Add a setting here, to the list.
 *
 * `dnsPrefetchingEnabled=false`: no page can make the system resolver look up a name of its choosing
 * through a DNS prefetch (`<link rel=dns-prefetch>` by any route, in the HTML or by script — measured; a
 * `Link:` header's and an anchor's prefetch check the same setting in Blink's source). A session proxy,
 * the CSP or `X-DNS-Prefetch-Control: off` stop none of them (plugin-frame.md "What leaves the computer",
 * measured by tests/frame-leak-electron.test.ts with and without this switch). A hint only: pages load
 * the same; the in-app browser window loses the prefetch's head start (agent-browser.md "DNS prefetch").
 * Before `app.whenReady()` (main.ts), so the first renderer already has it.
 */
export const BLINK_SETTINGS: readonly string[] = ['dnsPrefetchingEnabled=false']
export function applyBlinkSettings(): void {
  app.commandLine.appendSwitch('blink-settings', BLINK_SETTINGS.join(','))
}

/**
 * Register the app's schemes (must run before app.whenReady(); Electron takes
 * one list): local-file://, acb-media:// (a company video in the editor,
 * files-and-editor.md "Videos"), acb-plugin:// (a plugin's screen,
 * plugin-frame.md) and acb-doc:// (the HTML viewer, doc-frame.md). acb-plugin is `standard` (relative paths resolve inside
 * the package) and `secure`; `corsEnabled` only so the frame's module scripts
 * load (its origin is opaque). Never `bypassCSP`, `supportFetchAPI`,
 * `allowServiceWorkers` or `stream`: the frame's CSP must hold.
 */
export function registerLocalFileScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'local-file', privileges: { stream: true, supportFetchAPI: true } },
    // `standard` because Chromium's media player asks a non-standard scheme for no byte range (no seeking,
    // an index at a video's end never reached); `secure` like the others. No fetch, CORS or CSP bypass.
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, stream: true } },
    { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } },
    // The HTML viewer's documents (doc-frame.md): the same privileges as acb-plugin and nothing more.
    // `standard` puts the token in the host, so each document is its own site (its own process).
    // Served on the document session only (doc-view.ts), never on the app's default session.
    { scheme: DOC_SCHEME, privileges: { standard: true, secure: true, corsEnabled: true } },
    // ACB's own player over a document's Google Drive video (doc-frame.md "ACB's player over Drive embeds
    // (plan 4)"): ACB's page and the bytes main relays, never the document's. `standard` (measured: without
    // it the video never got past its first range) and `secure`, nothing more — not `stream` (measured,
    // Electron 45: the relayed video plays and seeks the same without it), no fetch, CORS or CSP bypass.
    // Served on the player's own session only (doc-view.ts `createDrivePlayerShell`).
    { scheme: DRIVE_PLAYER_SCHEME, privileges: { standard: true, secure: true } },
  ])
}

/**
 * The invitation page's 「アプリを開く」 (`ai-company-builder://open?server=…`): every link the
 * OS hands the app — macOS `open-url` (also before ready), and the arguments of the first
 * launch or a second instance (Windows) — goes to `onLink` (features/app-link: it only offers
 * an https address for the member to confirm). The packaged app registers the scheme through
 * `build.protocols`; a development run registers its own command.
 */
export function receiveAppLinks(scheme: string, onLink: (raw: string) => void, findInArgs: (argv: readonly string[]) => string | null): void {
  void app.whenReady().then(() => {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(scheme, process.execPath, [path.resolve(process.argv[1])])
    } else {
      app.setAsDefaultProtocolClient(scheme)
    }
  })
  app.on('open-url', (event, url) => {
    event.preventDefault()
    onLink(url)
  })
  app.on('second-instance', (_event, argv) => {
    const link = findInArgs(argv)
    if (link) onLink(link)
  })
  const atLaunch = findInArgs(process.argv)
  if (atLaunch) onLink(atLaunch)
}

/**
 * Close the exits of the app's own session that a page's CSP does not hold (app-session-exits.ts, plugin-frame.md
 * "What leaves the computer"): every page on it gets WebRTC `disable_non_proxied_udp` as it is created (call before
 * any window exists), and once the app is ready the session's proxy sends every connection but the app's own web
 * hosts to the refusing proxy. Resolves true once the proxy is set; false when it could not be (logged) — a plugin's
 * screen is then not served (`servePluginFiles`).
 */
export function closeAppSessionExits(options: { refusingProxy: () => Promise<number>; log?: Pick<Console, 'warn'> }): Promise<boolean> {
  const log = options.log ?? appLog
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session === session.defaultSession) contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  })
  return app.whenReady().then(async () => {
    const port = await options.refusingProxy()
    await session.defaultSession.setProxy({ mode: 'pac_script', pacScript: `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(appSessionProxyScript(port)).toString('base64')}` })
    return true
  }).catch(error => {
    log.warn(`[app-session] could not close the session's exits; plugin screens stay off: ${error instanceof Error ? error.message : String(error)}`)
    return false
  })
}

/**
 * Serve acb-plugin:// from the verified packages only (`features/plugins/protocol.ts`), once the app is ready —
 * and only once the app session's exits are closed (`closeAppSessionExits`): until then, or if they could not be,
 * every answer is 404.
 */
export function servePluginFiles(files: PluginFileServer, exitsClosed: Promise<boolean>): void {
  void app.whenReady().then(() => {
    protocol.handle(PLUGIN_SCHEME, async request => {
      if (!(await exitsClosed)) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
      return files.serve({ url: request.url, method: request.method })
    })
  })
}

/**
 * Serve local-file:// and acb-media:// from inside the allowed roots only (by
 * name, then by real location: a link must not lead out of the company folder).
 * `?v=<n>` (a per-path version the renderer bumps on file events) is dropped
 * before resolving; responses are never cached, so a replaced file shows.
 */
export function serveLocalFiles(roots: AllowedRoots): void {
  protocol.handle('local-file', async (request) => {
    const target = localFileTarget(request.url, roots)
    if (!target.ok) {
      return new Response(target.status === 403 ? 'Forbidden: path is outside allowed directories' : 'Bad request', { status: target.status })
    }
    // Inside by name; a link there must not lead out of the company folder.
    let resolved: string
    try {
      resolved = roots.validate(target.path)
    } catch {
      return new Response('Forbidden: path is outside allowed directories', { status: 403 })
    }
    const response = await net.fetch(pathToFileURL(resolved).toString())
    const headers = new Headers(response.headers)
    headers.set('Cache-Control', 'no-store')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  })
  // Videos only, with the same two checks; streamed by byte range (net.fetch of a file:// URL
  // answers a range 200 without Content-Range, which the player reads as the file's start).
  protocol.handle(MEDIA_SCHEME, async (request) => {
    const target = localVideoTarget(request.url, roots)
    if (!target.ok) {
      return new Response(target.status === 403 ? 'Forbidden' : 'Bad request', { status: target.status })
    }
    let resolved: string
    try {
      resolved = roots.validate(target.path)
    } catch {
      return new Response('Forbidden', { status: 403 })
    }
    return videoFileResponse(resolved, request.headers.get('range'))
  })
}

/**
 * The process one run of a plugin's program happens in (features/plugins/program-process.ts): a utility process with an
 * empty environment. Its memory is what the OS counts for it (macOS has no per-process memory limit to set).
 */
export function forkProgramProcess(entry: string): ProgramProcess {
  const child = utilityProcess.fork(entry, [], { env: {}, stdio: 'ignore', serviceName: 'ACB plugin program', execArgv: ['--max-old-space-size=256'] })
  let spawned = false
  const waiting: unknown[] = []
  child.once('spawn', () => { spawned = true; for (const m of waiting.splice(0)) child.postMessage(m) })
  return {
    send: job => { if (spawned) child.postMessage(job); else waiting.push(job) },
    onMessage: listener => { child.on('message', listener) },
    onExit: listener => { child.once('exit', listener) },
    kill: () => { if (spawned) child.kill(); else child.once('spawn', () => child.kill()) },
    memoryBytes: () => {
      const of = app.getAppMetrics().find(m => m.pid === child.pid)
      return of ? of.memory.workingSetSize * 1024 : null
    },
  }
}
