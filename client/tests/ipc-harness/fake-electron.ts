// A stand-in for the `electron` module, so client/electron/main.ts (and
// preload.ts) can be loaded under plain Node by the IPC characterization tests
// (tests/ipc-*.test.ts). `electron-loader.mjs` resolves every `import ... from
// 'electron'` to this file; the tests import it too and get the same instance,
// so they see exactly what main.ts registered.
//
// Only what main.ts, voice-input.ts and preload.ts touch is implemented. It
// records instead of acting: handlers, sends to the window, dialogs, shell
// calls. Nothing here opens a window or a real dialog.

import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

type Handler = (event: FakeIpcEvent, ...args: unknown[]) => unknown
type Listener = (event: FakeIpcEvent, ...args: unknown[]) => void

export interface FakeIpcEvent {
  sender: FakeWebContents
  returnValue?: unknown
}

export interface SentMessage { channel: string; args: unknown[] }

let nextWebContentsId = 1

export class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  readonly sent: SentMessage[] = []
  readonly drags: unknown[] = []
  destroyed = false
  readonly headerHooks: Array<{ filter: unknown; fn: unknown }> = []
  readonly session = {
    setSpellCheckerLanguages: () => {},
    webRequest: {
      onBeforeSendHeaders: (filter: unknown, fn: unknown) => { this.headerHooks.push({ filter, fn }) },
    },
  }
  loaded: string | null = null
  /** loadFile's options (the consultation window's `?window=chat`). */
  loadOptions: unknown = undefined
  windowOpenHandler: ((details: { url: string }) => unknown) | null = null
  setWindowOpenHandler(handler: (details: { url: string }) => unknown): void { this.windowOpenHandler = handler }
  /** Like Chromium before a navigation: true when a 'will-navigate' listener prevented it. */
  navigate(url: string): boolean {
    let prevented = false
    this.emit('will-navigate', { url, preventDefault: () => { prevented = true } })
    return prevented
  }
  send(channel: string, ...args: unknown[]): void { this.sent.push({ channel, args }) }
  isDestroyed(): boolean { return this.destroyed }
  /** How many times the page was reloaded (a change of this computer's server reloads it). */
  reloads = 0
  reload(): void { this.reloads++ }
  startDrag(item: unknown): void { this.drags.push(item) }
  loadURL(url: string): Promise<void> { this.loaded = url; return Promise.resolve() }
  loadFile(file: string, options?: unknown): Promise<void> { this.loaded = file; this.loadOptions = options; return Promise.resolve() }
  /** Messages sent on one channel since the last `clearSent()`. */
  sentOn(channel: string): unknown[][] { return this.sent.filter(m => m.channel === channel).map(m => m.args) }
  clearSent(): void { this.sent.length = 0 }
}

export class BrowserWindow extends EventEmitter {
  static readonly all: BrowserWindow[] = []
  static getAllWindows(): BrowserWindow[] { return BrowserWindow.all.filter(w => !w.destroyed) }
  readonly webContents = new FakeWebContents()
  destroyed = false
  constructor(readonly options: unknown) {
    super()
    BrowserWindow.all.push(this)
  }
  isDestroyed(): boolean { return this.destroyed }
  isMinimized(): boolean { return false }
  restore(): void {}
  show(): void {}
  focus(): void { this.focused++ }
  focused = 0
  loadURL(url: string): Promise<void> { return this.webContents.loadURL(url) }
  loadFile(file: string, options?: unknown): Promise<void> { return this.webContents.loadFile(file, options) }
  getNormalBounds() { return { x: 10, y: 20, width: 700, height: 800 } }
  /** Like Electron: 'close' (cancellable), then, unless prevented, the window and its page go ('closed', 'destroyed'). */
  close(): void {
    if (this.destroyed) return
    let prevented = false
    this.emit('close', { preventDefault: () => { prevented = true } })
    if (prevented) return
    this.destroyed = true
    this.webContents.destroyed = true
    this.emit('closed')
    this.webContents.emit('destroyed')
  }
}

export const screen = {
  getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
}

/** Everything main.ts registered or did through Electron. */
export const fake = {
  handlers: new Map<string, Handler>(),
  listeners: new Map<string, Listener[]>(),
  protocolHandlers: new Map<string, (request: Request) => Promise<Response> | Response>(),
  privilegedSchemes: [] as unknown[],
  openDialogResults: [] as Array<{ canceled: boolean; filePaths: string[] }>,
  /** showSaveDialog's answers, in order (none: cancelled), and the options each call got. */
  saveDialogResults: [] as Array<{ canceled: boolean; filePath?: string }>,
  saveDialogs: [] as unknown[],
  messageBoxes: [] as unknown[],
  /** The buttons the next message boxes answer (default 0, the first button). */
  messageBoxResponses: [] as number[],
  openedPaths: [] as string[],
  openedExternal: [] as string[],
  /** The schemes (`slack:`) an app on this fake computer takes: app.getApplicationNameForProtocol. */
  appSchemes: [] as string[],
  paths: {} as Record<string, string>,
  /** safeStorage.isEncryptionAvailable(); tests switch it off to see the refusal. */
  encryptionAvailable: true,
  /** Resolves app.whenReady(); see the harness's `startApp`. */
  ready: null as null | (() => void),
}

/** The renderer when no window exists yet (before app.whenReady). */
export const detachedSender = new FakeWebContents()

export const ipcMain = {
  handle(channel: string, handler: Handler): void {
    if (fake.handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`)
    fake.handlers.set(channel, handler)
  },
  removeHandler(channel: string): void { fake.handlers.delete(channel) },
  on(channel: string, listener: Listener): void {
    const list = fake.listeners.get(channel) ?? []
    list.push(listener)
    fake.listeners.set(channel, list)
  },
}

const appEvents = new EventEmitter()
const readyPromise = new Promise<void>(resolve => { fake.ready = resolve })

export const app = {
  isPackaged: false,
  requestSingleInstanceLock: () => true,
  // main.ts applies the Blink settings at load (electron-adapter.ts applyBlinkSettings); no renderer here.
  commandLine: { appendSwitch: () => {} },
  setAsDefaultProtocolClient: () => true,
  quit: () => { throw new Error('app.quit() called under test') },
  on: (event: string, fn: (...args: unknown[]) => void) => { appEvents.on(event, fn); return app },
  emit: (event: string, ...args: unknown[]) => appEvents.emit(event, ...args),
  listenerCount: (event: string) => appEvents.listenerCount(event),
  whenReady: () => readyPromise,
  getPath: (name: string) => {
    const p = fake.paths[name]
    if (!p) throw new Error(`fake electron: app.getPath('${name}') has no test path`)
    return p
  },
  setPath: (name: string, to: string) => { fake.paths[name] = to },
  getAppPath: () => fake.paths.appPath ?? process.cwd(),
  getApplicationNameForProtocol: (url: string) => (fake.appSchemes.some(s => url.startsWith(s)) ? 'Fake App' : ''),
}

export const dialog = {
  showOpenDialog: async () => fake.openDialogResults.shift() ?? { canceled: true, filePaths: [] },
  showSaveDialog: async (...args: unknown[]) => { fake.saveDialogs.push(args); return fake.saveDialogResults.shift() ?? { canceled: true } },
  showMessageBox: async (...args: unknown[]) => { fake.messageBoxes.push(args); return { response: fake.messageBoxResponses.shift() ?? 0, checkboxChecked: false } },
}

export const shell = {
  openPath: async (p: string) => { fake.openedPaths.push(p); return '' },
  openExternal: async (url: string) => { fake.openedExternal.push(url) },
}

export const protocol = {
  registerSchemesAsPrivileged: (schemes: unknown[]) => { fake.privilegedSchemes.push(...schemes) },
  handle: (scheme: string, handler: (request: Request) => Promise<Response> | Response) => { fake.protocolHandlers.set(scheme, handler) },
}

/** electron.net.fetch for the file:// URLs the local-file protocol fetches. */
export const net = {
  fetch: async (url: string) => {
    if (!url.startsWith('file:')) throw new Error(`fake net.fetch only serves file:// (got ${url})`)
    try {
      const body = await fs.promises.readFile(fileURLToPath(url))
      return new Response(body, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } })
    } catch {
      return new Response('not found', { status: 404 })
    }
  },
}

/** Desktop notifications: recorded (title, body) instead of shown. */
export class Notification extends EventEmitter {
  static shown: Array<{ title: string; body: string }> = []
  static isSupported() { return true }
  constructor(private readonly options: { title: string; body: string }) { super() }
  show() { Notification.shown.push({ title: this.options.title, body: this.options.body }) }
}

export const nativeImage = {
  createFromDataURL: (url: string) => ({ dataURL: url }),
}

/** Keeping the PC awake while a PC job runs (main.ts `keepAwake`): which blockers are on, nothing else. */
const awake = new Set<number>()
let nextBlocker = 1
/** Nobody has been away from the keyboard. */
export const powerMonitor = { getSystemIdleTime: () => 0 }

// A plugin's program process: no handler the harness drives starts one.
export const utilityProcess = {
  fork(): never { throw new Error('the harness starts no utility process') },
}

export const powerSaveBlocker = {
  start: () => { const id = nextBlocker++; awake.add(id); return id },
  stop: (id: number) => { awake.delete(id) },
  isStarted: (id: number) => awake.has(id),
}

/** A reversible stand-in for the OS keychain: never the plain text on disk. */
const FAKE_SEALED = 'fake-sealed:'
export const safeStorage = {
  isEncryptionAvailable: () => fake.encryptionAvailable,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (text: string) => Buffer.from(FAKE_SEALED + Buffer.from(text).reverse().toString('hex')),
  decryptString: (data: Buffer) => {
    const sealed = data.toString()
    if (!sealed.startsWith(FAKE_SEALED)) throw new Error('fake safeStorage: cannot decrypt')
    return Buffer.from(sealed.slice(FAKE_SEALED.length), 'hex').reverse().toString()
  },
}

type PermissionRequestHandler = (webContents: unknown, permission: string, callback: (granted: boolean) => void, details: { requestingUrl?: string; isMainFrame: boolean }) => void
type PermissionCheckHandler = (webContents: unknown, permission: string, requestingOrigin: string, details: { requestingUrl?: string; isMainFrame: boolean }) => boolean

/** An Electron session: records the permission handlers main installs. */
export class FakeSession {
  requestHandler: PermissionRequestHandler | null = null
  checkHandler: PermissionCheckHandler | null = null
  setPermissionRequestHandler(handler: PermissionRequestHandler | null): void { this.requestHandler = handler }
  setPermissionCheckHandler(handler: PermissionCheckHandler | null): void { this.checkHandler = handler }
  /** What a page at `requestingUrl` is answered when it asks for `permission`. */
  request(permission: string, requestingUrl: string): Promise<boolean> {
    const handler = this.requestHandler
    if (!handler) return Promise.resolve(true) // Electron's default: granted
    return new Promise(resolve => handler(null, permission, resolve, { requestingUrl, isMainFrame: true }))
  }
  check(permission: string, requestingUrl: string): boolean {
    return this.checkHandler ? this.checkHandler(null, permission, new URL(requestingUrl).origin, { requestingUrl, isMainFrame: true }) : true
  }
}

export const session = {
  defaultSession: new FakeSession(),
}

/** The HTML viewer's views (doc-view.ts) are made only when a document opens; never under this harness. */
export class WebContentsView {
  constructor() { throw new Error('the IPC harness makes no document view') }
}
export const webContents = {
  fromId: (): FakeWebContents | undefined => undefined,
}

export const systemPreferences = {
  getMediaAccessStatus: () => 'granted',
  askForMediaAccess: async () => true,
}

// ---------------------------------------------------------------------------
// Renderer side (preload.ts): contextBridge + ipcRenderer, recording calls.
// ---------------------------------------------------------------------------

export interface RendererCall { method: string; channel: string; args: unknown[] }

type RendererListener = (event: unknown, ...payload: unknown[]) => void
const rendererListeners = new Map<string, RendererListener[]>()

export const renderer = {
  exposed: {} as Record<string, unknown>,
  calls: [] as RendererCall[],
  /** ipcRenderer listeners on a channel now (what Node's MaxListenersExceededWarning counts). */
  listenerCount: (channel: string): number => rendererListeners.get(channel)?.length ?? 0,
  /** Main sends an event to this window. */
  emit: (channel: string, ...payload: unknown[]) => { for (const l of [...rendererListeners.get(channel) ?? []]) l({}, ...payload) },
}

export const contextBridge = {
  exposeInMainWorld: (key: string, api: unknown) => { renderer.exposed[key] = api },
}

export const ipcRenderer = {
  invoke: (channel: string, ...args: unknown[]) => { renderer.calls.push({ method: 'invoke', channel, args }); return Promise.resolve(undefined) },
  send: (channel: string, ...args: unknown[]) => { renderer.calls.push({ method: 'send', channel, args }) },
  sendSync: (channel: string, ...args: unknown[]) => { renderer.calls.push({ method: 'sendSync', channel, args }); return { result: '<result>' } },
  on: (channel: string, ...args: unknown[]) => {
    renderer.calls.push({ method: 'on', channel, args })
    rendererListeners.set(channel, [...rendererListeners.get(channel) ?? [], args[0] as RendererListener])
    return ipcRenderer
  },
  off: (channel: string, ...args: unknown[]) => { renderer.calls.push({ method: 'off', channel, args }); return removeRendererListener(channel, args[0]) },
  removeListener: (channel: string, ...args: unknown[]) => { renderer.calls.push({ method: 'removeListener', channel, args }); return removeRendererListener(channel, args[0]) },
}

/** A file the member dropped from Finder, as the page holds it: only Electron knows where it lies. */
export class DroppedFile {
  constructor(readonly fakePath: string) {}
}

/**
 * Electron's `webUtils.getPathForFile`: a dropped File's place on disk ('' for a File made in the page);
 * anything that is not a File throws, as Electron's does. The inventory's placeholder arguments
 * (`<arg0>`, tests/ipc-harness/inventory.ts) stand for a dropped File and answer themselves.
 */
export const webUtils = {
  getPathForFile: (file: unknown): string => {
    if (file instanceof DroppedFile) return file.fakePath
    if (typeof file === 'string' && /^<arg\d+>$/.test(file)) return file
    if (typeof File !== 'undefined' && file instanceof File) return ''
    throw new TypeError('Error processing argument at index 0, conversion failure from')
  },
}

function removeRendererListener(channel: string, listener: unknown) {
  const list = rendererListeners.get(channel) ?? []
  const at = list.indexOf(listener as RendererListener)
  if (at >= 0) rendererListeners.set(channel, [...list.slice(0, at), ...list.slice(at + 1)])
  return ipcRenderer
}

export default {
  app, BrowserWindow, ipcMain, dialog, shell, net, protocol, nativeImage, Notification, session, systemPreferences, contextBridge, ipcRenderer, webUtils, screen,
  WebContentsView, webContents, powerMonitor, powerSaveBlocker, utilityProcess,
}
