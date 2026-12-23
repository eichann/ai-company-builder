/**
 * The app's browser window for 「ブラウザ操作」 (agent-browser.md "The app's
 * window"): the IPC payloads and the pure rules the shell's window applies
 * (client/electron/browser-window.ts). Pure (no Node, DOM or Electron), so the
 * rules are tested under Node and the real-Electron test checks the wiring.
 */
import {
  browserAiStopped, decideBrowserRequest, normalizeBrowserHost,
  type BrowserRequest, type BrowserRequestRefusal, type BrowserSiteSetting,
} from '../../shared/core/browser-operation'
import { METHOD_OVERRIDE_HEADERS, type BrowserLoginHelper } from '../../shared/core/plugin-browser-declaration'
import { exactBrowserHost, type BrowserSiteParts } from '../../shared/core/browser-site-parts'
import { BROWSER_BLOCKED_LIMITS, type BrowserBlockedKind, type BrowserBlockedLoad } from '../../shared/core/browser-blocked-hosts'
import { browserSignInPathOk, type BrowserSignInProvider, type BrowserSignIns } from '../../shared/core/browser-sign-ins'
import { browserAddressPattern } from '../../shared/core/browser-recording'
import type { BrowserPageReadAttempt } from './browser-runner'

// ---------------------------------------------------------------------------
// IPC payloads (browser:sites / browser:open / browser:clearLogin)
// ---------------------------------------------------------------------------

/**
 * One site the member may open, as the settings show it. `kept`: a login made in its window now is kept on
 * this PC across restarts (agent-browser.md "Keeping a login on disk"); false or absent = in memory only.
 */
export interface BrowserSiteView {
  host: string
  kept?: boolean
  /** Not kept because the company's 「AI の囲い」 for the member is not 囲う (`enforce`): Settings says so. */
  notKeptBySandbox?: boolean
}

/** The member's sites now: empty when 「ブラウザ操作」 is off, unknown or the policy could not be read. */
export interface BrowserSitesResult {
  sites: BrowserSiteView[]
}

export type BrowserActionResult = { ok: true } | { ok: false; message: string }

/**
 * The window a run needs (agent-browser.md "The window a run needs"), asked before the run looks for it: `open` (it was),
 * `opened` (opened now through the same path as 「開いてログインする」, the login this app run holds), `none` (nothing to open
 * again; `loginRemoved`: the app removed the login kept on this PC for safety, which the run's words then say).
 */
export type BrowserRunWindow = { kind: 'open' | 'opened' } | { kind: 'none'; loginRemoved: boolean }

/** A run's "no window" words, with why the login is gone when the app removed it (else the words as they are). */
export function noWindowWords(noWindow: string, found: BrowserRunWindow | undefined): string {
  return found?.kind === 'none' && found.loginRemoved ? `${BROWSER_WORDS.loginRemoved}${noWindow}` : noWindow
}

export const BROWSER_WORDS = {
  section: 'ブラウザ操作',
  intro: '会社が許可したサイトを、アプリの中の窓で開けます。ログインはご自分でしてください。AI に頼んだときに窓が閉じていれば、ログインが残っている間は自動で開きます。',
  loginNotKept: 'ログインはアプリを閉じるまで覚えています。アプリを開き直すと、もう一度ログインが必要です。',
  /** Not kept because the member's 「AI の囲い」 is not 囲う (agent-browser.md "Keeping a login on disk"). */
  loginNotKeptBySandbox: 'ログインはアプリを閉じるまで覚えています（会社の「AI の囲い」が「囲う」ではないため、この PC には残しません）。アプリを開き直すと、もう一度ログインが必要です。',
  /** The login is kept on this PC (agent-browser.md "Keeping a login on disk"). */
  loginKept: 'ログインはこの PC に残ります（アプリを開き直してもそのままです）。囲いのない AI がこの PC で動くときは、その前に消します。',
  /** A run found no window because the app removed the login kept on this PC (`noWindowWords`). */
  loginRemoved: 'この PC に覚えていたサイトのログインは、安全のため消しました（会社の「AI の囲い」の設定が変わったか、囲いのない AI がこの PC で動いたため）。',
  /** An AI turn could not start because a kept login could not be removed first. */
  keptNotRemoved: 'この PC に覚えていたサイトのログインを消せなかったため、AI を始めませんでした。もう一度お試しください。',
  open: '開いてログインする',
  clearLogin: 'ログインを消す',
  cleared: 'このサイトのログインを消しました。',
  none: 'いま開けるサイトはありません。',
  clearFailed: 'ログインを消せませんでした。もう一度お試しください。',
  notAllowed: 'このサイトは、いまは開けません。会社の設定が変わった可能性があります。',
  /** The window refused a move while its page was on a company account screen (「ログインの時に移る先」). */
  signInOff: 'ログインの途中で、登録していないアドレスへ移ろうとしたため、止めました。続けるには、管理者に「ログインの時に移る先」へ足してもらってください。',
  /** The site itself redirected the window to an address not registered (often its login screen elsewhere). */
  redirectOff: 'このサイトが、登録していないアドレスへ移ろうとしたため、止めました。会社のアカウントでログインするサイトなら、管理者に「ログインの時に移る先」を書いてもらってください。',
  /** An AI run could not start: the window is on a company account screen, or still moving. */
  signingIn: 'サイトの窓がログインの途中です。ログインが済んでから、もう一度頼んでください。',
  closeNotice: '閉じる',
} as const

// ---------------------------------------------------------------------------
// The window's one request rule
// ---------------------------------------------------------------------------

/**
 * - `human`: the member operates (browses, logs in); their own writes to the operated host go out as in
 *   any browser, and the site's declared login helpers work (`decideLoginHelper`).
 * - `ai`: every write to the operated host must pass the write gate (`decideAiWrite`); login helpers
 *   and sign-in providers are refused entirely.
 */
export type BrowserWindowMode = 'human' | 'ai'

export interface BrowserWindowState {
  /** The window's site; null once the window is closed (its session then refuses everything). */
  site: BrowserSiteSetting | null
  mode: BrowserWindowMode
  /** `ai` mode: the write gate (DevTools Fetch interception) is attached and sees the window's requests. */
  aiGateReady: boolean
  /** The site's declared login helpers (its bundled declaration's `login_helpers`; none = none). */
  helpers: readonly BrowserLoginHelper[]
  /**
   * The company account screens the site's login moves to (「ログインの時に移る先」, `BrowserWindowSite.signIns`):
   * reachable in `human` mode only, under their paths; none = none.
   */
  signIns?: readonly BrowserSignInProvider[]
  /**
   * `ai` mode of a draft's 送らない試し only: the pages (address patterns, `browserAddressPattern`) the author opened while
   * showing it — the window's page goes to no other (design 「送らない試し」 12-23 §2: the AI's just-written steps never reach a
   * page nobody showed it, such as a delete screen). Null / absent: no such limit.
   */
  aiPages?: BrowserTrialPages | null
  /**
   * `ai` mode under `aiPages`: why the window last kept its page from going somewhere (a page navigation, a redirect, or the
   * page's own address change by history): `login` — a sign-in page of the site, `not-shown` — a page the author did not
   * show. Null: none. Cleared when the run enters.
   */
  aiPageOff?: BrowserTrialPageOff | null
}

/**
 * A draft's 送らない試し's pages (design 12-23 §2; independent review of #1634, H1): `listed` — the server's patterns of the
 * draft's recordings; `shown` — the exact addresses this app's window showed while the member recorded that example (memory
 * only, never sent). A page is allowed only when it is on both: a masked part of a pattern never authorises by itself.
 */
export interface BrowserTrialPages { listed: readonly string[]; shown: readonly string[] }
export type BrowserTrialPageOff = 'login' | 'not-shown' | 'other-site' | 'site-worker'

export interface BrowserWindowRequest extends BrowserRequest {
  /** The request came from this window's own page (its webContents), not a service worker or another context. */
  fromWindow: boolean
  /**
   * The frame that sent it is one the page's write gate sees (`frameSeenByPageGate`: the operated origin,
   * in the main frame's process). False for another frame, or when the frame is not known (gone).
   */
  pageFrame: boolean
  /** The body as the network sees it (plain bytes only; undefined for a file, a blob or none). */
  body?: string
}

export type BrowserWindowRefusal = BrowserRequestRefusal | 'closed' | 'ai-websocket' | 'ai-unchecked-write' | 'ai-outside' | 'ai-other-frame' | LoginHelperRefusal | SignInRefusal
export type BrowserWindowDecision = { allow: true } | { allow: false; reason: BrowserWindowRefusal }

const READ_METHODS = new Set(['GET', 'HEAD'])
export const isReadMethod = (method: string): boolean => READ_METHODS.has(method.toUpperCase())

/**
 * Every request of a browser window's session passes here (the session's one
 * `onBeforeRequest`). The site's rule (`decideBrowserRequest`) first; then in
 * `ai` mode no WebSocket to the operated host (no operation type declares one);
 * nothing at all from outside the window's page (a service worker, which the
 * page's gate does not see: main never uses this session — its reads and writes
 * go through page-less sessions of their own, `browserReadPartition` /
 * `browserWritePartition` —, so no outside request here can be main's); and no
 * write of the page the gate cannot see (before the gate is attached), nor any
 * request of a frame the gate does not see (another origin or process: its own
 * DevTools target; the main frame's navigation is the page's own). In
 * `human` mode the site's rule alone: the member's own browsing, a worker's
 * request included, is theirs. A request to a sign-in provider's host is the
 * sign-in rule's before anything else (`decideSignIn`): in `ai` mode refused,
 * whatever else would let it through.
 */
export function decideWindowRequest(state: BrowserWindowState, request: BrowserWindowRequest): BrowserWindowDecision {
  if (!state.site) return { allow: false, reason: 'closed' }
  const signIn = signInOf(state.signIns ?? [], request.url)
  if (signIn) return decideSignIn(state.mode, signIn, request)
  const decided = decideBrowserRequest(state.site, request)
  // What the site's rule refuses on a login helper's host is the helper rule's (human mode, under its
  // path), whatever the refusal: a host the site does not list, or a host the admin also lists as an
  // asset host (its GET of parts was already allowed above and stays so; the rest, such as the
  // CAPTCHA's frame, is the helper's). In ai mode the helper rule refuses all, so ai mode gets
  // nothing beyond the site's rule (agent-browser.md "Login helpers").
  if (!decided.allow) {
    const helper = loginHelperOf(state.helpers, request.url)
    return helper ? decideLoginHelper(state.mode, helper, request) : decided
  }
  if (state.mode === 'ai' && decided.use === 'operate') {
    if (request.resourceType === 'webSocket' || /^wss:/i.test(request.url)) return { allow: false, reason: 'ai-websocket' }
    // Same path as main's read or not: a page-less session reads for main, never this one (design memo §33 2-4).
    if (!request.fromWindow) return { allow: false, reason: isReadMethod(request.method) ? 'ai-outside' : 'ai-unchecked-write' }
    if (request.resourceType !== 'mainFrame' && !request.pageFrame) return { allow: false, reason: 'ai-other-frame' }
    if (!isReadMethod(request.method) && !state.aiGateReady) return { allow: false, reason: 'ai-unchecked-write' }
  }
  return { allow: true }
}

const BLOCKED_PART_TYPES = new Set(['image', 'stylesheet', 'font'])

/**
 * A refused request the admin could decide to allow (「外部の読み込み先」, shared/core/browser-blocked-hosts.ts), or null.
 * Only what a domain's 「詳しい設定」 can add: a GET / HEAD of a program, a picture, a style or a font, by the window's own
 * page, refused because its host is not listed (`host`) or not for that use (`asset-use`: a program from a host listed
 * for pictures only). Never a fetch, a frame, a page, a write or a worker's request (no setting lets those through), never
 * a refusal for another reason (closed, the AI's gate, a login helper's rule), never the path.
 */
export function blockedLoadOf(decision: BrowserWindowDecision, request: Pick<BrowserWindowRequest, 'url' | 'method' | 'resourceType' | 'fromWindow'>): BrowserBlockedLoad | null {
  if (decision.allow || (decision.reason !== 'host' && decision.reason !== 'asset-use')) return null
  if (!request.fromWindow || !isReadMethod(request.method)) return null
  const kind = request.resourceType === 'script' ? 'script' : BLOCKED_PART_TYPES.has(request.resourceType) ? 'part' : null
  if (!kind) return null
  let url: URL
  try { url = new URL(request.url) } catch { return null }
  if (url.protocol !== 'https:' || url.port !== '' || url.username || url.password) return null
  const host = exactBrowserHost(url.hostname)
  return host ? { host, kind } : null
}

/**
 * Where a frame of the window may navigate: https on the operated host, its
 * default port, no user in the address. A subframe may also be an empty
 * document (`about:blank`, `about:srcdoc`: nothing is fetched). Everything
 * else — another host, `http:`, `file:`, `javascript:`, a custom scheme — is
 * refused and never handed to the system (no external browser, no app).
 */
export function navigationAllowed(site: BrowserSiteSetting, url: string, mainFrame: boolean): boolean {
  if (!mainFrame && (url === 'about:blank' || url === 'about:srcdoc')) return true
  let parsed: URL
  try { parsed = new URL(url) } catch { return false }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username || parsed.password) return false
  return normalizeBrowserHost(parsed.hostname) === site.host
}

// ---------------------------------------------------------------------------
// Login helpers (agent-browser.md "Login helpers")
// ---------------------------------------------------------------------------

export type LoginHelperRefusal = 'ai-login-helper' | 'login-helper-path' | 'login-helper-use'

/** Percent-encoded `/` `\` `.`: a path that a server could read as leaving the prefix is never one of a helper's. */
const ENCODED_PATH_PART_RE = /%(2f|5c|2e)/i

/** Is the address on a declared helper's host, https and its default port, without a user? Then that helper. */
function helperHostOf(helpers: readonly BrowserLoginHelper[], url: string): { helper: BrowserLoginHelper; path: string } | null {
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username || parsed.password) return null
  const host = normalizeBrowserHost(parsed.hostname)
  const helper = host ? helpers.find(h => h.host === host) : undefined
  return helper ? { helper, path: parsed.pathname } : null
}

/**
 * The helper an address belongs to, or null. A helper's host outside its path prefix is still that
 * helper's host: `decideLoginHelper` then refuses it (`login-helper-path`), so the log says why.
 */
export function loginHelperOf(helpers: readonly BrowserLoginHelper[], url: string): (BrowserLoginHelper & { inPrefix: boolean }) | null {
  const found = helperHostOf(helpers, url)
  if (!found) return null
  const inPrefix = found.path.startsWith(found.helper.pathPrefix) && !ENCODED_PATH_PART_RE.test(found.path)
  return { ...found.helper, inPrefix }
}

const HELPER_READ_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'xhr', 'media', 'other'])

/**
 * One request to a declared login helper (the window's one rule for them; table-tested in
 * browser-login-helpers.test.ts). Only in `human` mode — while the AI operates every helper request
 * is refused (`ai-login-helper`) —, only from the window's own page, only under the path prefix; then
 * GET / HEAD of a page's parts and fetches, a frame only where the helper says `frame`, a POST only by
 * fetch / XHR and only where it says `post`. Never a top-level navigation, a WebSocket, a beacon or a
 * plug-in object.
 */
export function decideLoginHelper(
  mode: BrowserWindowMode,
  helper: BrowserLoginHelper & { inPrefix: boolean },
  request: { method: string; resourceType: string; fromWindow: boolean },
): BrowserWindowDecision {
  if (mode !== 'human') return { allow: false, reason: 'ai-login-helper' }
  if (!helper.inPrefix) return { allow: false, reason: 'login-helper-path' }
  if (!request.fromWindow) return { allow: false, reason: 'login-helper-use' }
  const method = request.method.toUpperCase()
  const type = request.resourceType
  if (type === 'subFrame') return helper.frame && method === 'GET' ? { allow: true } : { allow: false, reason: 'login-helper-use' }
  if (method === 'POST') return helper.post && type === 'xhr' ? { allow: true } : { allow: false, reason: 'login-helper-use' }
  if ((method === 'GET' || method === 'HEAD') && HELPER_READ_TYPES.has(type)) return { allow: true }
  return { allow: false, reason: 'login-helper-use' }
}

/**
 * Where a frame of the window may navigate now: the site's rule (`navigationAllowed`); in `human` mode
 * also any frame — the main one included — to a sign-in provider under one of its paths, and a subframe
 * to a login helper that may be framed, under its prefix. In `ai` mode nothing more.
 */
export function windowNavigationAllowed(state: BrowserWindowState, url: string, mainFrame: boolean): boolean {
  if (!state.site) return false
  if (mainFrame && !aiPageAllowed(state, url)) return false
  if (navigationAllowed(state.site, url, mainFrame)) return true
  if (state.mode !== 'human') return false
  const signIn = signInOf(state.signIns ?? [], url)
  if (signIn) return signIn.inPrefix
  if (mainFrame) return false
  const helper = loginHelperOf(state.helpers, url)
  return !!helper && helper.frame && helper.inPrefix
}

/**
 * The window's page may be at `url` now: always, except in `ai` mode under a draft's pages (`aiPages`), where only a page
 * `browserTrialPageAllowed` allows. The window's own loads (the run's first page, the operator's ［go］ and ［back］) ask this
 * too, since a load the window starts itself is not a navigation the page asks for.
 */
export function aiPageAllowed(state: Pick<BrowserWindowState, 'site' | 'mode' | 'aiPages'>, url: string): boolean {
  if (state.mode !== 'ai' || !state.aiPages) return true
  if (!state.site) return false
  return browserTrialPageAllowed(state.aiPages, url, state.site.host)
}

/** Query names that only say where a visit came from (dropped before comparing). */
const TRACKING_KEY_RE = /^(utm_[a-z_]+|gclid|fbclid|msclkid|yclid|dclid|mc_cid|mc_eid|_ga|_gl)$/i
/** A word that ends or removes something (any part of an address, by its letters): such a page is never opened by a trial. */
const ENDING_WORD_RE = /^(delete|del|remove|rm|destroy|trash|erase|purge|discard|cancel|unsubscribe|withdraw|revoke|logout|signout|deactivate|disable|terminate|void|refund|reject|decline|wipe|reset|clear|drop|unlink|unregister|resign|close|archive|kill)$/i
/** The same in Japanese (a decoded address may carry them as they are). */
const ENDING_JA_RE = /削除|取消|取り消|解約|退会|キャンセル|消去|破棄|廃止|抹消|返金|停止/
/** A word that does something to the record a page is about: an id on such a page stays exactly what was shown. */
const ACTION_WORD_RE = /^(edit|update|modify|change|approve|send|submit|publish|confirm|pay|charge|transfer|assign|move|copy|duplicate|merge|post|save|apply|accept|complete|order|book|reserve)$/i
const ACTION_JA_RE = /編集|変更|更新|承認|送信|確定|支払|申込|予約|登録|保存/
/** Query names whose number may differ between visits (a page of a list, an id): any other short number stays exact. */
const VARYING_NUMBER_KEY_RE = /^(page|p|pg|offset|start|limit|per_?page|id|[a-z]+_id|[a-z]+Id)$/
/** Letters of a part as words: `deleteItem` → delete, item; `edit.php` → edit, php; `bulk-remove` → bulk, remove. */
const wordsOf = (part: string): string[] => part.replace(/([a-z])([A-Z])/g, '$1 $2').split(/[^A-Za-z]+/).filter(Boolean)
/** A run of 3+ letters that is not hex: a word inside a token (`item2024`), so the token is a name, not an id. */
const WORD_RUN_RE = /[A-Za-z]*[g-zG-Z][A-Za-z]*/g
const hasWordRun = (part: string) => (part.match(WORD_RUN_RE) ?? []).some(r => r.length >= 3)

/**
 * What may differ between the shown page and the trial's (`vary` false: nothing may): a run of digits (an order number),
 * or an id-like token (8+ characters of letters, digits, `-` / `_`, with a digit and no word inside it — a code, a UUID).
 * A word (`edit`, `Orders`, `edit.php`) is never one: it is how a site names what a page does.
 */
function partShape(part: string, vary: boolean): string {
  if (!vary) return `=${part}`
  if (/^[0-9]+$/.test(part)) return '{n}'
  if (part.length >= 8 && /^[A-Za-z0-9_-]+$/.test(part) && /[0-9]/.test(part) && !hasWordRun(part)) return '{t}'
  return `=${part}`
}

const endingIn = (parts: readonly string[]) => parts.some(p => ENDING_JA_RE.test(p) || wordsOf(p).some(w => ENDING_WORD_RE.test(w)))
const actionIn = (parts: readonly string[]) => parts.some(p => ACTION_JA_RE.test(p) || wordsOf(p).some(w => ACTION_WORD_RE.test(w)))

/**
 * An address as the trial compares it, or null when it is not one of the site's (another host, scheme, port or user) or
 * holds an ending word. Path parts and query values by `partShape` — exact on a page whose address holds an action word
 * (`/orders/5/edit` is order 5's edit, never another's); a short number in the query only varies under a page or id name.
 * A fragment that reads as a path (`#/orders/5`, `#!/x`) is compared as path parts; a plain mark (`#more`) does not count,
 * nor the trailing slash, tracking names or the query's order.
 */
export function browserTrialPageShape(url: string, host: string): string | null {
  let u: URL
  try { u = new URL(url) } catch { return null }
  if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password || normalizeBrowserHost(u.hostname) !== host) return null
  let path: string[]
  let frag: string[] = []
  try {
    path = u.pathname.split('/').filter(p => p !== '').map(decodeURIComponent)
    const f = /^#!?(\/.*)$/.exec(u.hash)?.[1]
    if (f !== undefined) frag = f.split(/[/?&]/).filter(p => p !== '').map(decodeURIComponent)
  } catch { return null }
  const query = [...u.searchParams.entries()].filter(([k]) => !TRACKING_KEY_RE.test(k))
  const all = [...path, ...frag, ...query.flat()]
  if (endingIn(all)) return null
  const vary = !actionIn(all)
  const q = query.map(([k, v]) => {
    const varies = vary && (!/^[0-9]{1,4}$/.test(v) || VARYING_NUMBER_KEY_RE.test(k))
    return `${encodeURIComponent(k)}=${v === '' ? '' : partShape(v, varies)}`
  }).sort()
  return `/${path.map(p => partShape(p, vary)).join('/')}${q.length > 0 ? `?${q.join('&')}` : ''}${frag.length > 0 ? `#/${frag.map(p => partShape(p, vary)).join('/')}` : ''}`
}

/** A pattern (the server's `browserAddressPattern` form) as compared: no trailing slash, no tracking names, names in order. */
function listedKey(pattern: string): string {
  const at = pattern.indexOf('?')
  const path = (at === -1 ? pattern : pattern.slice(0, at)).replace(/\/+$/, '') || '/'
  const keys = at === -1 ? [] : pattern.slice(at + 1).split('&').filter(k => k !== '' && !TRACKING_KEY_RE.test(k)).sort()
  return keys.length > 0 ? `${path}?${keys.join('&')}` : path
}

/**
 * A draft's 送らない試し may open `url`: its pattern is one the draft's recordings list, and its shape is one of an address
 * the window showed while the member recorded the example — so only a number or an id-like token can differ from what was
 * shown, never a word, a masked part or a query value. No ending word, nothing of another host.
 */
export function browserTrialPageAllowed(pages: BrowserTrialPages, url: string, host: string): boolean {
  const shape = browserTrialPageShape(url, host)
  if (shape === null) return false
  const pattern = browserAddressPattern(url, host)
  if (pattern === null || !pages.listed.some(l => listedKey(l) === listedKey(pattern))) return false
  return pages.shown.some(s => browserTrialPageShape(s, host) === shape)
}

/**
 * The page a draft's 送らない試し starts on: the page the window shows if allowed, else the newest address the member showed
 * that is allowed (an exact address, so one with a number or a query opens as it stands), else none.
 */
export function aiStartPage(state: Pick<BrowserWindowState, 'site' | 'mode' | 'aiPages'>, shown: string): string | null {
  if (!state.site || !state.aiPages) return null
  if (aiPageAllowed(state, shown)) return shown
  return [...state.aiPages.shown].reverse().find(s => aiPageAllowed(state, s)) ?? null
}

/** A path part that names a sign-in page: `login`, `LoginForm.aspx`, `wp-login.php`, `sign_in`, `signin`, `logon`, `sso`. */
function signInPart(part: string): boolean {
  const w = wordsOf(part).map(x => x.toLowerCase())
  return w.some(x => x === 'login' || x === 'signin' || x === 'logon' || x === 'sso' || x === 'signon')
    || w.some((x, i) => (x === 'sign' || x === 'log') && (w[i + 1] === 'in' || w[i + 1] === 'on'))
}

/**
 * Why a page a draft's trial may not open is kept away: `login` — a sign-in page of the site, its start page (where many
 * sites send a visit whose login ran out) or a sign-in provider of the site; `other-site` — another host; else
 * `not-shown`. Only a guess from the address, said as one (never a reason to change the steps).
 */
export function browserTrialPageOff(url: string, site?: Pick<BrowserSiteSetting, 'host'> | null, signIns: readonly BrowserSignInProvider[] = []): BrowserTrialPageOff {
  let u: URL
  try { u = new URL(url) } catch { return 'not-shown' }
  if (signInOf(signIns, url)) return 'login'
  if (site && normalizeBrowserHost(u.hostname) !== site.host) return 'other-site'
  let path: string[] = []
  try { path = u.pathname.split('/').filter(p => p !== '').map(decodeURIComponent) } catch { /* as it is */ }
  return path.length === 0 || path.some(signInPart) ? 'login' : 'not-shown'
}

/**
 * The hosts the window's proxy sends DIRECT besides the site's: the login helpers' and the sign-in
 * providers', in `human` mode only (a page-less session never gets them: `browserProxyScript` without these).
 */
export function proxyHelperHosts(state: Pick<BrowserWindowState, 'mode' | 'helpers' | 'signIns'>): string[] {
  return state.mode === 'human' ? [...state.helpers.map(h => h.host), ...(state.signIns ?? []).map(p => p.host)] : []
}

// ---------------------------------------------------------------------------
// Sign-in providers (「ログインの時に移る先」, shared/core/browser-sign-ins.ts)
// ---------------------------------------------------------------------------

export type SignInRefusal = 'ai-sign-in' | 'sign-in-path' | 'sign-in-use'

/** The sign-in provider an address belongs to (https, default port, no user), or null; `inPrefix`: under one of its paths. */
export function signInOf(signIns: readonly BrowserSignInProvider[], url: string): (BrowserSignInProvider & { inPrefix: boolean }) | null {
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.protocol !== 'https:' || parsed.port !== '' || parsed.username || parsed.password) return null
  const host = normalizeBrowserHost(parsed.hostname)
  const provider = host ? signIns.find(p => p.host === host) : undefined
  if (!provider) return null
  const path = parsed.pathname
  const inPrefix = !ENCODED_PATH_PART_RE.test(path) && provider.pathPrefixes.some(prefix => path.startsWith(prefix))
  return { ...provider, inPrefix }
}

/** Is this address on a sign-in provider's host (any path)? The window is then on, or going to, a company account screen. */
export function onSignInHost(signIns: readonly BrowserSignInProvider[] | undefined, url: string): boolean {
  if (!signIns || signIns.length === 0) return false
  let host: string | undefined
  try { host = normalizeBrowserHost(new URL(url).hostname) } catch { return false }
  return !!host && signIns.some(p => p.host === host)
}

const SIGN_IN_READ_TYPES = new Set(['script', 'stylesheet', 'image', 'font', 'xhr', 'media', 'other'])

/**
 * One request to a sign-in provider (the window's one rule for them; table-tested in browser-sign-ins.test.ts).
 * Only in `human` mode — while the AI operates every request there is refused (`ai-sign-in`) —, only from the
 * window's own page, only under one of its paths; then the page's move there (GET) and its form's send (POST), a
 * frame (GET), a fetch / XHR (GET, HEAD, POST) and the screen's parts (GET, HEAD). Never a WebSocket, a beacon or a
 * plug-in object.
 */
export function decideSignIn(
  mode: BrowserWindowMode,
  provider: BrowserSignInProvider & { inPrefix: boolean },
  request: { method: string; resourceType: string; fromWindow: boolean },
): BrowserWindowDecision {
  if (mode !== 'human') return { allow: false, reason: 'ai-sign-in' }
  if (!provider.inPrefix) return { allow: false, reason: 'sign-in-path' }
  if (!request.fromWindow) return { allow: false, reason: 'sign-in-use' }
  const method = request.method.toUpperCase()
  const type = request.resourceType
  if (type === 'mainFrame') return method === 'GET' || method === 'POST' ? { allow: true } : { allow: false, reason: 'sign-in-use' }
  if (type === 'subFrame') return method === 'GET' ? { allow: true } : { allow: false, reason: 'sign-in-use' }
  if (type === 'xhr' && method === 'POST') return { allow: true }
  if ((method === 'GET' || method === 'HEAD') && SIGN_IN_READ_TYPES.has(type)) return { allow: true }
  return { allow: false, reason: 'sign-in-use' }
}

/** A frame as the window sees it: its origin (`null` when opaque) and its renderer process. */
export interface BrowserFrameFacts {
  origin: string
  processId: number
}

/**
 * Is this a frame whose requests the page's write gate sees? Only one of the operated origin exactly
 * (`https://<host>`; an empty document inherits it) in the main frame's process. Judged by origin and
 * process, never by address: an opaque frame (a sandboxed `srcdoc`, `data:`) or one of another site can
 * live in a process of its own — its own DevTools target, which the gate's Fetch does not see — whatever
 * its address says (agent-browser.md "Login helpers"). Unknown (null) is never one.
 */
export function frameSeenByPageGate(site: BrowserSiteSetting, mainProcessId: number, frame: BrowserFrameFacts | null): boolean {
  return !!frame && frame.processId === mainProcessId && frame.origin === `https://${site.host}`
}

/**
 * Frames that keep the AI from operating: every frame but the main one the page's write gate does not
 * see (`frameSeenByPageGate`) — a login helper's frame left from the login page, a sandboxed frame the
 * page made, anything else. Asked as the window enters `ai` mode and again by every check of the run up
 * to the last one right before the write leaves.
 */
export function foreignFrameCount(site: BrowserSiteSetting, mainProcessId: number, subframes: readonly BrowserFrameFacts[]): number {
  return subframes.filter(f => !frameSeenByPageGate(site, mainProcessId, f)).length
}

/**
 * The window's session proxy (a PAC script): the site's hosts go DIRECT, everything else to the
 * shell's own refusing proxy on 127.0.0.1 (`refusePort`). It reaches what the request hook cannot
 * see — preconnect, the Reporting API / NEL, WebRTC's TCP — since every connection of the session
 * asks the proxy. Hosts are the setting's (`normalizeBrowserHost`: [a-z0-9.-]) and are embedded as
 * JSON, so the script is data, never the setting's code.
 */
export function browserProxyScript(site: BrowserSiteSetting, refusePort: number, helperHosts: readonly string[] = []): string {
  if (!Number.isInteger(refusePort) || refusePort <= 0 || refusePort > 65535) throw new Error('bad refusing proxy port')
  const hosts = [site.host, ...site.assetHosts, ...helperHosts].map(h => normalizeBrowserHost(h)).filter((h): h is string => !!h)
  return `var DIRECT_HOSTS = ${JSON.stringify(hosts)};
function FindProxyForURL(url, host) {
  host = String(host).toLowerCase();
  if (host.charAt(host.length - 1) === '.') host = host.slice(0, -1);
  for (var i = 0; i < DIRECT_HOSTS.length; i++) if (DIRECT_HOSTS[i] === host) return 'DIRECT';
  return 'PROXY 127.0.0.1:${refusePort}';
}`
}

/**
 * The session a window's run writes through (`browser-window.ts`): one per window session, in memory,
 * named after it (so it is an `acb-browser-*` partition too).
 */
export function browserWritePartition(partition: string): string {
  return `${inMemory(partition)}-write`
}

/**
 * A page-less session is always in memory, also beside a window whose login is kept on disk (`persist:`,
 * agent-browser.md "Keeping a login on disk"): its name is the window's without the prefix.
 */
function inMemory(partition: string): string {
  return partition.startsWith('persist:') ? partition.slice('persist:'.length) : partition
}

/**
 * The session main reads a window's site through (the preview's reads and the runner's, agent-browser.md
 * "The operator and the preview"): page-less, one per window session, in memory, named after it.
 */
export function browserReadPartition(partition: string): string {
  return `${inMemory(partition)}-read`
}

/** Response headers that register a reporting endpoint (Reporting API, NEL): never kept. */
const REPORTING_HEADERS = new Set(['report-to', 'reporting-endpoints', 'nel'])

/**
 * A response's headers as the window receives them: no reporting endpoint headers, and a document
 * (a frame's page) gets `X-DNS-Prefetch-Control: off`, so the page's links are not looked up ahead.
 */
export function browserResponseHeaders(headers: Record<string, string[]>, resourceType: string): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (REPORTING_HEADERS.has(name.toLowerCase()) || name.toLowerCase() === 'x-dns-prefetch-control') continue
    out[name] = value
  }
  if (resourceType === 'mainFrame' || resourceType === 'subFrame') out['X-DNS-Prefetch-Control'] = ['off']
  return out
}

/** The host to name in a log line about a refused address: never its path, query or body. */
export function hostForLog(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.hostname || parsed.protocol.replace(/:$/, '')
  } catch {
    return '(unreadable)'
  }
}

/** Refusals counted per host and reason, logged in one line each (no address, query or body). */
/**
 * The 「外部の読み込み先」 a window refused since the last drain (`blockedLoadOf`): each host once (a program wins over a
 * part), at most `BROWSER_BLOCKED_LIMITS.perReport` hosts; drained with the refusal log's rhythm.
 */
export function createBlockedCollector() {
  const hosts = new Map<string, BrowserBlockedKind>()
  return {
    add(found: BrowserBlockedLoad) {
      if (!hosts.has(found.host) && hosts.size >= BROWSER_BLOCKED_LIMITS.perReport) return
      if (hosts.get(found.host) !== 'script') hosts.set(found.host, found.kind)
    },
    /** What was collected since the last drain, then empty. */
    drain(): BrowserBlockedLoad[] {
      const found = [...hosts].map(([host, kind]) => ({ host, kind }))
      hosts.clear()
      return found
    },
  }
}

export function createRefusalTally() {
  const counts = new Map<string, number>()
  return {
    add(host: string, reason: string) {
      const key = `${host}\0${reason}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    },
    /** The lines to log since the last drain, then empty. */
    drain(): string[] {
      const lines = [...counts].map(([key, n]) => {
        const [host, reason] = key.split('\0')
        return `refused ${n} request(s) to ${host} (${reason})`
      })
      counts.clear()
      return lines
    },
  }
}

// ---------------------------------------------------------------------------
// The `ai`-mode write gate
// ---------------------------------------------------------------------------

/**
 * Says yes to a read of the window's own page in `ai` mode during a run (the run's `pageRead`:
 * the page's parts, else a declared read path). None = every read passes, as outside a run.
 */
export type BrowserReadDecider = (read: BrowserPageReadAttempt) => boolean

/** The gate for one read (GET / HEAD) of the window's page in `ai` mode; reads of other hosts are the request hook's. */
export function decideAiRead(site: BrowserSiteSetting, read: BrowserPageReadAttempt, decider: BrowserReadDecider | undefined): boolean {
  if (!decider) return true
  let host: string | undefined
  try { host = normalizeBrowserHost(new URL(read.url).hostname) } catch { return false }
  if (host !== site.host) return true
  try { return decider(read) === true } catch { return false }
}

/** A write the window's page is about to send to the operated host, as the gate sees it. */
export interface BrowserWriteAttempt {
  method: string
  url: string
  headers: Record<string, string>
  /** The body as text, when the page sent one the gate could read. */
  body?: string
}

/**
 * Says yes to a write only when it is one an approved step declared (PR 5's
 * runner: `matchDeclaredWrite`, each declared write at most once).
 */
export type BrowserWriteDecider = (write: BrowserWriteAttempt) => boolean | Promise<boolean>

export type AiWriteRefusal = 'host' | 'stopped' | 'method-override' | 'no-step' | 'decider-refused' | 'decider-failed'
export type AiWriteDecision = { allow: true } | { allow: false; reason: AiWriteRefusal }

/** The one rule of which stops stop the AI's browser operation (shared with the server's plans: shared/core/browser-operation.ts). */
export { browserAiStopped }

/**
 * The gate for one request of a window in `ai` mode. Reads (GET / HEAD) pass
 * (the request rule already limits where). A write passes only to the operated
 * host over https, while the AI is not stopped, without a method-override
 * header, and only when an approved step's decider says yes; no decider = no
 * write. A decider that throws refuses.
 */
export async function decideAiWrite(
  site: BrowserSiteSetting,
  write: BrowserWriteAttempt,
  decider: BrowserWriteDecider | undefined,
  stopped: boolean,
): Promise<AiWriteDecision> {
  if (isReadMethod(write.method)) return { allow: true }
  let url: URL
  try { url = new URL(write.url) } catch { return { allow: false, reason: 'host' } }
  if (url.protocol !== 'https:' || url.port !== '' || normalizeBrowserHost(url.hostname) !== site.host) return { allow: false, reason: 'host' }
  if (stopped) return { allow: false, reason: 'stopped' }
  if (Object.keys(write.headers).some(h => METHOD_OVERRIDE_HEADERS.includes(h.toLowerCase()))) return { allow: false, reason: 'method-override' }
  if (!decider) return { allow: false, reason: 'no-step' }
  try {
    return (await decider(write)) === true ? { allow: true } : { allow: false, reason: 'decider-refused' }
  } catch {
    return { allow: false, reason: 'decider-failed' }
  }
}

/**
 * The site as its window applies it (agent-browser.md "Asset hosts"; owner decision 2026-11-23, plan B):
 * the asset hosts are the reviewed declaration's for the site's host (`declared`, from an approved and
 * carried bundled declaration only — main composes it), never the company's free-text list — that list is
 * a developer setting, added only when `developer` is true (a development build that asks for it). Each
 * kept host is exact (`normalizeBrowserHost`, its very spelling) and never the operated host; the rest of
 * the policy's site (host, level) is kept as it is.
 */
export function browserWindowSite(site: BrowserSiteSetting, declared: readonly string[], developer: boolean): BrowserSiteSetting {
  const assetHosts: string[] = []
  for (const host of [...declared, ...(developer ? site.assetHosts : [])]) {
    if (normalizeBrowserHost(host) === host && host !== site.host && !assetHosts.includes(host)) assetHosts.push(host)
  }
  return { host: site.host, level: site.level, assetHosts }
}

/** The site as its window applies it, with the login helpers it lends while a person logs in. */
export interface BrowserWindowSite extends BrowserSiteSetting {
  loginHelpers: BrowserLoginHelper[]
  /** The company account screens its login moves to (「ログインの時に移る先」); absent = none. */
  signIns?: BrowserSignInProvider[]
  /**
   * Which parts hosts may load scripts (`decideBrowserRequest`'s `scriptHosts`): set only for a domain the company
   * set — the hosts its admin marked 「プログラムも読み込む」 —, absent when the bundled declaration lends the parts.
   */
  scriptHosts?: string[]
}

/**
 * A registered domain's window site (redesign step ②, agent-browser.md "A domain's parts and login helpers"):
 * the parts hosts and login helpers come from the company's 「詳しい設定」 of that domain (`company`, from the
 * policy's `browserParts`) when it set one; otherwise — only until step ⑦ removes it — from the app's bundled,
 * approved declaration (`bundled`), and `from` says which (main logs it). Never both: once a company sets a
 * domain, the bundled ones no longer apply there. Whatever the source, no host the company registered as a
 * domain it operates (`operated`) is ever a part or a helper, a helper is never also a part, each host exact and
 * once (the core's rule, `parseBrowserSiteParts`, applied again here so a fallback obeys it too).
 */
export function browserWindowSiteFrom(
  site: BrowserSiteSetting,
  sources: {
    company: BrowserSiteParts | undefined
    bundled: { assetHosts: readonly string[]; loginHelpers: readonly BrowserLoginHelper[] }
    /** The company's sign-in providers of the domain (the policy's `browserSignIns`); absent = none. */
    signIns?: BrowserSignIns
  },
  developer: boolean,
  operated: readonly string[],
): { site: BrowserWindowSite; from: 'company' | 'bundled' | 'none' } {
  const own = sources.company?.host === site.host ? sources.company : undefined
  const chosen = own ?? sources.bundled
  const base = browserWindowSite(site, chosen.assetHosts, developer)
  const assetHosts = base.assetHosts.filter(h => !operated.includes(h))
  const loginHelpers: BrowserLoginHelper[] = []
  for (const h of chosen.loginHelpers) {
    if (normalizeBrowserHost(h.host) !== h.host || h.host === site.host || operated.includes(h.host)) continue
    // One rule per host within the chosen source; a development build's extra parts host never drops a helper (the
    // window's precedence handles a host that is both: "Login helpers").
    if (chosen.assetHosts.includes(h.host) || loginHelpers.some(x => x.host === h.host)) continue
    loginHelpers.push({ host: h.host, pathPrefix: h.pathPrefix, frame: h.frame === true, post: h.post === true })
  }
  const from = own ? 'company' : (chosen.assetHosts.length > 0 || chosen.loginHelpers.length > 0 ? 'bundled' : 'none')
  // The company's parts load scripts only where its admin said so; a development build's extra hosts as before.
  const scriptHosts = own ? assetHosts.filter(h => own.scriptHosts.includes(h) || !own.assetHosts.includes(h)) : undefined
  // Sign-in providers, checked against what applies here (the bundled parts and helpers, a development build's extra
  // hosts included): one host, one rule — a provider that is also a part, a helper or a registered domain is left out.
  const signIns: BrowserSignInProvider[] = []
  for (const p of sources.signIns?.host === site.host ? sources.signIns.providers : []) {
    if (normalizeBrowserHost(p.host) !== p.host || p.host === site.host || operated.includes(p.host)) continue
    if (assetHosts.includes(p.host) || loginHelpers.some(h => h.host === p.host) || signIns.some(x => x.host === p.host)) continue
    const pathPrefixes = p.pathPrefixes.filter(browserSignInPathOk)
    if (pathPrefixes.length > 0) signIns.push({ host: p.host, pathPrefixes })
  }
  return { site: { ...base, assetHosts, loginHelpers, ...(scriptHosts ? { scriptHosts } : {}), ...(signIns.length > 0 ? { signIns } : {}) }, from }
}

/**
 * Whether this app adds the company's free-text asset hosts (the developer setting, agent-browser.md
 * "Asset hosts"): only an unpackaged (development) build **and** only when started with
 * `ACB_BROWSER_DEVELOPER_ASSET_HOSTS=1`. A released app never does, whatever its environment says.
 */
export function developerAssetHostsOn(build: { packaged: boolean }, env: Readonly<Record<string, string | undefined>>): boolean {
  return !build.packaged && env.ACB_BROWSER_DEVELOPER_ASSET_HOSTS === '1'
}
