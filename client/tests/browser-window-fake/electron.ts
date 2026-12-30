// A stand-in for the `electron` module, for tests/browser-window-guards.test.ts: the shell's browser window
// (client/electron/browser-window.ts) runs under plain Node, so each guard it puts on a session and a page is seen to be
// there, asked, and answering, in the Linux run of a pull request. It records and never acts: no window, no network. What a
// browser engine does with those answers is the real Electron's to show (tests/browser-window-electron.test.ts).
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import vm from 'node:vm'

type Listener = (...args: never[]) => unknown
/** A `webRequest` hook: Electron keeps the last one set. */
type RequestHook = (details: Record<string, unknown>, callback: (answer: Record<string, unknown>) => void) => void

/** What happened, in order (`proxy`, `load`, `closed connections`…), for the rules about order. */
export const happened: string[] = []

export interface FakeCookie { name: string; value: string; domain: string; path: string; hostOnly: boolean; secure: boolean; httpOnly: boolean; sameSite: 'lax' }

export class FakeSession extends EventEmitter {
  readonly hooks: Record<string, RequestHook> = {}
  readonly webRequest = Object.fromEntries(['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived', 'onCompleted', 'onErrorOccurred']
    .map(name => [name, (hook: RequestHook) => { this.hooks[name] = hook }]))
  readonly permissions: Record<'request' | 'check' | 'device', ((...args: unknown[]) => unknown) | null> = { request: null, check: null, device: null }
  readonly proxies: Array<{ mode: string; script: string; rules: string; bypass: string }> = []
  jar: FakeCookie[] = []
  constructor(readonly name: string) { super() }
  setPermissionRequestHandler(f: (...args: unknown[]) => unknown) { this.permissions.request = f }
  setPermissionCheckHandler(f: (...args: unknown[]) => unknown) { this.permissions.check = f }
  setDevicePermissionHandler(f: (...args: unknown[]) => unknown) { this.permissions.device = f }
  async setProxy(p: { mode: string; pacScript?: string; proxyRules?: string; proxyBypassRules?: string }) {
    this.proxies.push({ mode: p.mode, script: Buffer.from((p.pacScript ?? '').split('base64,')[1] ?? '', 'base64').toString(), rules: p.proxyRules ?? '', bypass: p.proxyBypassRules ?? '' })
    happened.push(`${this.name} proxy`)
  }
  async closeAllConnections() { happened.push(`${this.name} connections closed`) }
  async clearStorageData(options?: { storages?: string[] }) {
    happened.push(`${this.name} cleared ${options?.storages?.join() ?? 'storage'}`)
    if (!options?.storages) this.jar = []
  }
  async clearCache() {}
  async clearAuthCache() {}
  async clearData() {}
  readonly cookies = {
    get: async (filter: { url?: string }): Promise<FakeCookie[]> => {
      if (!filter.url) return [...this.jar]
      const at = new URL(filter.url)
      return this.jar.filter(c => at.pathname.startsWith(c.path) && (at.hostname === c.domain.replace(/^\./, '') || (!c.hostOnly && at.hostname.endsWith(c.domain))))
    },
    set: async (c: { url: string; name: string; value: string; domain?: string; path?: string }) => {
      this.jar.push({ name: c.name, value: c.value, domain: c.domain ?? new URL(c.url).hostname, path: c.path ?? '/', hostOnly: !c.domain, secure: true, httpOnly: true, sameSite: 'lax' })
    },
  }
  /** Asks the session's request hook, as Chromium does. */
  async asks(details: Record<string, unknown>, hook = 'onBeforeRequest'): Promise<Record<string, unknown>> {
    const f = this.hooks[hook]
    if (!f) return { cancel: false, unguarded: true }
    return new Promise(resolve => f({ id: ++nextRequest, method: 'GET', resourceType: 'xhr', ...details }, resolve))
  }
}

let nextRequest = 0
let nextContents = 0
export const sessions = new Map<string, FakeSession>()
export const session = {
  fromPartition(name: string): FakeSession {
    const known = sessions.get(name) ?? new FakeSession(name)
    sessions.set(name, known)
    return known
  },
}

export class FakeDebugger extends EventEmitter {
  attached = false
  readonly commands: string[] = []
  readonly sent: Array<{ method: string; params: Record<string, unknown> }> = []
  /** What a command answers (a rejection too); none: at once, with nothing. */
  answers: (method: string, params: Record<string, unknown>) => unknown = () => ({})
  isAttached() { return this.attached }
  attach() { this.attached = true }
  detach() { this.attached = false }
  async sendCommand(method: string, params: Record<string, unknown> = {}) {
    this.commands.push(method)
    this.sent.push({ method, params })
    return this.answers(method, params)
  }
  /** What Chromium tells whoever listens. */
  tells(method: string, params: Record<string, unknown>) { this.emit('message', {}, method, params) }
  /** The connection goes, by itself. */
  goes() { this.attached = false; this.emit('detach', {}, 'target closed') }
}

export class FakeContents extends EventEmitter {
  readonly id = ++nextContents
  readonly debugger = new FakeDebugger()
  destroyed = false
  url = ''
  webrtc = ''
  loads: string[] = []
  stopped = 0
  opens: ((details: Record<string, unknown>) => { action: string; overrideBrowserWindowOptions?: Record<string, unknown>; createWindow?: (options: Record<string, unknown>) => FakeContents }) | null = null
  /** Its frame takes the page's own scripts at once, loading or not (measured: tests/browser-write-detach-electron.test.ts). */
  readonly mainFrame = { processId: 7, origin: 'https://op.test', url: '', framesInSubtree: [] as unknown[], executeJavaScript: async (code: string): Promise<unknown> => this.called(code) }
  /** Main's own world and the page's, on one document: what is made ready to be read there runs as it is written. */
  private isolated: vm.Context | null = null
  private document = new EventTarget()
  /** What the page does with a script of its own that main has it run: that, unless a test says. */
  called: (code: string) => unknown = code => this.inPage(code)
  inPage(code: string): unknown { return vm.runInNewContext(code, { document: this.document, Event }) }
  /** How many readings wait in the page's document. */
  waiting = 0
  readonly navigationHistory = { getActiveIndex: () => 0, getEntryAtIndex: () => null, removeEntryAtIndex: () => false, canGoBack: () => false, goBack() {} }
  /** The boxes Electron itself put up for the page (its own listener, there before the shell's code). */
  boxes = 0
  constructor(readonly session: FakeSession) { super(); this.on('-run-dialog', () => { this.boxes++ }) }
  setWebRTCIPHandlingPolicy(policy: string) { this.webrtc = policy }
  setWindowOpenHandler(f: NonNullable<FakeContents['opens']>) { this.opens = f }
  isDestroyed() { return this.destroyed }
  /** Its own page is loading: a script waits for the end, as Electron has it. */
  loading = false
  isLoading() { return this.loading }
  isLoadingMainFrame() { return this.loading }
  loaded() { this.loading = false; this.emit('did-stop-loading') }
  getURL() { return this.url }
  stop() { this.stopped++ }
  /** The page's window goes, as `window.close()` has it go. */
  close() { BrowserWindow.made.find(w => w.webContents === this)?.destroy() }
  print() {}
  zoom = 1
  getZoomFactor() { return this.zoom }
  /** The real input it got, in order; `onInput` is told as each comes (a page may close its window at one). */
  readonly inputs: Array<{ type: string } & Record<string, unknown>> = []
  onInput: (type: string) => void = () => {}
  sendInputEvent(input: { type: string } & Record<string, unknown>) {
    if (this.destroyed) throw new Error('Object has been destroyed')
    this.inputs.push(input)
    this.emit('input-event', {}, input)
    this.onInput(input.type)
  }
  /** What the page answers a script of main's own world (nothing, unless a test says). */
  world: (code: string) => unknown = () => null
  async executeJavaScriptInIsolatedWorld(_world: number, scripts: Array<{ code: string }>) {
    if (this.loading) await new Promise(resolve => { this.once('did-stop-loading', resolve) })
    const { code } = scripts[0]
    if (!code.includes('__acbHeld')) return this.world(code)
    if (!this.isolated) {
      const own = this.document
      const document = {
        addEventListener: (name: string, hear: () => void, options: AddEventListenerOptions) => {
          this.waiting++
          own.addEventListener(name, hear, options)
          own.addEventListener(name, () => { this.waiting-- }, { once: true })
        },
        removeEventListener: (name: string, hear: () => void, capture: boolean) => { this.waiting--; own.removeEventListener(name, hear, capture) },
      }
      this.isolated = vm.createContext({ window: {}, document, read: (of: string) => this.world(of) })
    }
    // A reading of the page is what the page answers it (`world`).
    return vm.runInContext(code.replace(/^(\(\(\) => \{ window\.__acbHeld\.reads\.push\(\(\) => )\(([\s\S]*)\)\) \}\)\(\)$/, (_, before: string, of: string) => `${before}read(${JSON.stringify(of)})) })()`), this.isolated) as unknown
  }
  /** What the page does when main has it run a script (nothing, unless a test says). */
  runs: (code: string) => unknown = () => undefined
  async executeJavaScript(code: string) { return this.runs(code) }
  async loadURL(url: string) {
    happened.push(`${this.session.name} load ${url}`)
    this.loads.push(url)
    this.url = url
    this.isolated = null
    this.document = new EventTarget()
    this.waiting = 0
    this.emit('did-navigate', {}, url)
    this.emit('did-finish-load')
  }
  /** One event a page brings about; true: its default was prevented. */
  tells(event: string, details: Record<string, unknown> = {}, ...more: unknown[]): boolean {
    const told = { ...details, defaultPrevented: false, preventDefault() { told.defaultPrevented = true } }
    this.emit(event, told, ...more)
    return told.defaultPrevented
  }
}

export class WebContentsView {
  static readonly made: WebContentsView[] = []
  bounds: { x: number; y: number; width: number; height: number } | null = null
  readonly ran: string[] = []
  readonly loads: string[] = []
  closed = false
  readonly webContents = {
    loadURL: async (url: string) => { this.loads.push(url) },
    executeJavaScript: async (code: string) => { this.ran.push(code) },
    close: () => { this.closed = true },
  }
  constructor(readonly options: { webPreferences?: Record<string, unknown> }) { WebContentsView.made.push(this) }
  setBounds(bounds: { x: number; y: number; width: number; height: number }) { this.bounds = bounds }
  setBackgroundColor() {}
}

export class BrowserWindow extends EventEmitter {
  static readonly made: BrowserWindow[] = []
  readonly webContents: FakeContents
  destroyed = false
  constructor(readonly options: { webContents?: FakeContents; webPreferences?: { session?: FakeSession } & Record<string, unknown> } & Record<string, unknown>) {
    super()
    this.webContents = options.webContents ?? new FakeContents(options.webPreferences?.session ?? session.fromPartition('(none given)'))
    BrowserWindow.made.push(this)
  }
  isDestroyed() { return this.destroyed }
  /** Whether the person is typing in it. */
  typingIn = false
  isFocused() { return this.typingIn }
  blur() { this.typingIn = false; this.keyboard.push('given up') }
  /** What was said of its keyboard and size. */
  readonly keyboard: string[] = []
  setFocusable(on: boolean) { this.keyboard.push(on ? 'focusable' : 'not focusable') }
  resizable = true
  setResizable(on: boolean) { this.resizable = on }
  getContentSize() { return [800, 600] }
  /** The layers lying over its page. */
  readonly layers: WebContentsView[] = []
  readonly contentView = {
    addChildView: (view: WebContentsView) => { this.layers.push(view) },
    removeChildView: (view: WebContentsView) => { this.layers.splice(this.layers.indexOf(view), 1) },
  }
  moveTop() { this.shown.push('over the others') }
  isMinimized() { return false }
  setTitle() {}
  /** How it came on the screen, each time. */
  readonly shown: string[] = []
  show() { this.shown.push('in front') }
  showInactive() { this.shown.push('behind') }
  /** Times it was given the keyboard. */
  focused = 0
  focus() { this.focused++ }
  restore() {}
  setBounds() {}
  setAlwaysOnTop() {}
  loadURL(url: string) { return this.webContents.loadURL(url) }
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.webContents.destroyed = true
    this.webContents.emit('destroyed')
    this.emit('closed')
  }
}

/** A request of main's own: `answers` is told of each as it is ended, and gives the site's answer. */
export interface FakeRequest { url: string; method: string; session: FakeSession; redirect: string; credentials: string; headers: Record<string, string> }
interface FakeAnswer { status: number; headers: Record<string, string | string[]>; body: string; /** Elsewhere only: the body breaks off. */ cutOff?: boolean }
export const network: { answers: (request: FakeRequest) => FakeAnswer | Promise<FakeAnswer> } = { answers: () => ({ status: 200, headers: {}, body: '' }) }
/** A request for a file elsewhere, as it was made. */
export const elsewhere: Array<FakeRequest & { referrerPolicy?: string; cache?: string; aborted: boolean; hops: string[] }> = []
/**
 * As measured on the real one (a windowless script, Electron 45): the session's request hook is asked about every address,
 * a refused one is an error, a redirect goes on only when followed, the body waits for its reader, and nothing more is told
 * of an aborted answer.
 */
function requestElsewhere(options: Omit<FakeRequest, 'headers'> & { referrerPolicy?: string; cache?: string }) {
  const made = new EventEmitter() as EventEmitter & Record<string, Listener>
  const asked = { ...options, headers: {} as Record<string, string>, aborted: false, hops: [] as string[] }
  elsewhere.push(asked)
  let followed = false
  const go = async (url: string): Promise<void> => {
    if (asked.aborted) return
    if ((await options.session.asks({ url, method: options.method, resourceType: 'other' })).cancel) { made.emit('error', new Error('ERR_BLOCKED_BY_CLIENT')); return }
    asked.hops.push(url)
    const answer = await network.answers({ ...asked, url })
    if (asked.aborted) return
    if (answer.status >= 300 && answer.status < 400) {
      followed = false
      made.emit('redirect', answer.status, 'GET', String(answer.headers.location), answer.headers)
      if (followed) await go(String(answer.headers.location))
      return
    }
    const body = new PassThrough()
    made.emit('response', Object.assign(body, { statusCode: answer.status, headers: answer.headers }))
    if (answer.cutOff) { body.write(answer.body); setImmediate(() => body.emit('error', new Error('ERR_CONTENT_LENGTH_MISMATCH'))) } else body.end(answer.body)
  }
  made.setHeader = (name: string, value: string) => { asked.headers[name] = value }
  made.followRedirect = () => { followed = true }
  made.abort = () => { asked.aborted = true }
  made.end = () => { void go(options.url) }
  return made
}
export const net = {
  request(options: Omit<FakeRequest, 'headers'>) {
    if (options.session.name.startsWith('acb-elsewhere:')) return requestElsewhere(options)
    const headers: Record<string, string> = {}
    const made = new EventEmitter() as EventEmitter & Record<string, Listener>
    made.setHeader = (name: string, value: string) => { headers[name] = value }
    made.abort = () => {}
    made.end = () => {
      void Promise.resolve(network.answers({ ...options, headers })).then(answer => {
        const response = Object.assign(new EventEmitter(), { statusCode: answer.status, headers: answer.headers })
        made.emit('response', response)
        response.emit('data', Buffer.from(answer.body))
        response.emit('end')
      })
    }
    return made
  },
}

export const dialog = { showMessageBox: async () => ({ response: 0 }) }
/** A picture of 4 by 4, whatever it is made from. */
const picture = { isEmpty: () => false, getSize: () => ({ width: 4, height: 4 }), resize: () => picture, crop: () => picture, toBitmap: () => Buffer.alloc(64), toJPEG: () => Buffer.from('jpeg') }
export const nativeImage = { createFromBuffer: () => picture, createFromBitmap: () => picture }
export const screen = {}
