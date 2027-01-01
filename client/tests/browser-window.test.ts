/**
 * 「ブラウザ操作」 in the app (agent-browser.md "The app's window"), the parts that need no browser:
 * the window's request, navigation, proxy and header rules, the `ai`-mode write gate's decision,
 * which policy answers open, close and clear what, the login in memory only, and who may ask over
 * IPC. The same guards inside a real Electron: browser-window-electron.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'
import type { AgentPolicy } from '../../shared/types/agent-sandbox'
import {
  browserAiStopped, browserProxyScript, browserResponseHeaders, decideAiWrite, decideWindowRequest, hostForLog, navigationAllowed,
  type BrowserWindowState,
} from '../shared/browser-operation'
import {
  browserPartition, createBrowserController,
  type BrowserShell, type BrowserWindowSpec,
} from '../electron/features/browser/controller'
import { removeLeftoverBrowserPartitions } from '../electron/features/browser/leftovers'
import { isMainFrameSender, registerBrowserIpc } from '../electron/features/browser/ipc'
import { createAgentPolicyStore } from '../electron/services/agent-policy-store'
import type { IpcInvokeEvent, IpcRegistrar } from '../electron/ipc/registrar'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const site: BrowserSiteSetting = { host: 'manager.example.net', level: 'write', assetHosts: ['cdn.example.net'] }
const state = (over: Partial<BrowserWindowState> = {}): BrowserWindowState => ({ site, mode: 'human', aiGateReady: false, helpers: [], ...over })
const req = (url: string, method = 'GET', resourceType = 'xhr', fromWindow = true) => ({ url, method, resourceType, fromWindow, pageFrame: true })

// ---------------------------------------------------------------------------
// The request rule, navigations, the write gate
// ---------------------------------------------------------------------------

test('a window\'s session with no window open refuses every request (a service worker left running reaches nowhere)', () => {
  assert.deepEqual(decideWindowRequest(state({ site: null }), req('https://manager.example.net/x')), { allow: false, reason: 'closed' })
})

test('the window applies the site\'s rule: http is refused; the person\'s own write goes out', () => {
  assert.equal(decideWindowRequest(state(), req('http://manager.example.net/x')).allow, false)
  assert.equal(decideWindowRequest(state(), req('https://cdn.example.net/a.js', 'GET', 'script')).allow, true)
  // The member's own write in human mode goes out, as in any browser.
  assert.equal(decideWindowRequest(state(), req('https://manager.example.net/save', 'POST')).allow, true)
})

test('in ai mode no WebSocket to the operated host, and no write the gate cannot see', () => {
  const ai = state({ mode: 'ai', aiGateReady: true })
  assert.deepEqual(decideWindowRequest(ai, req('wss://manager.example.net/ws', 'GET', 'webSocket')), { allow: false, reason: 'ai-websocket' })
  // Before the gate is attached (the first page is still loading) a write is refused.
  assert.deepEqual(decideWindowRequest(state({ mode: 'ai' }), req('https://manager.example.net/save', 'POST')), { allow: false, reason: 'ai-unchecked-write' })
  // A write from outside the window's page (a service worker) never passes the gate.
  assert.deepEqual(decideWindowRequest(ai, req('https://manager.example.net/save', 'POST', 'xhr', false)), { allow: false, reason: 'ai-unchecked-write' })
  assert.equal(decideWindowRequest(ai, req('https://manager.example.net/save', 'POST')).allow, true, 'the gate decides this one')
  assert.equal(decideWindowRequest(ai, req('https://manager.example.net/list', 'GET', 'xhr')).allow, true, 'the page\'s reads pass the hook (the gate decides them)')
  // Nothing from outside the page, reads included, without a run's gate (browser-runner.test.ts).
  assert.deepEqual(decideWindowRequest(ai, req('https://manager.example.net/list', 'GET', 'xhr', false)), { allow: false, reason: 'ai-outside' })
})

test('a frame navigates only to https on the operated host; nothing else is handed anywhere', () => {
  assert.equal(navigationAllowed(site, 'https://manager.example.net/a?b=1', true), true)
  for (const url of ['https://evil.example.org/', 'http://manager.example.net/', 'https://manager.example.net:8443/',
    'https://user@manager.example.net/', 'javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@b.c', 'zoommtg://x', 'about:blank']) {
    assert.equal(navigationAllowed(site, url, true), false, url)
  }
  assert.equal(navigationAllowed(site, 'about:blank', false), true, 'an empty subframe fetches nothing')
  assert.equal(navigationAllowed(site, 'https://cdn.example.net/frame', false), false, 'an asset host is never a frame')
})

test('the write gate lets a write out only with an approving step, never while stopped or with a method override', async () => {
  const write = { method: 'POST', url: 'https://manager.example.net/save', headers: {}, body: 'a=1' }
  assert.deepEqual(await decideAiWrite(site, write, undefined, false), { allow: false, reason: 'no-step' })
  assert.deepEqual(await decideAiWrite(site, write, () => true, true), { allow: false, reason: 'stopped' })
  assert.deepEqual(await decideAiWrite(site, { ...write, headers: { 'X-HTTP-Method-Override': 'DELETE' } }, () => true, false), { allow: false, reason: 'method-override' })
  assert.deepEqual(await decideAiWrite(site, { ...write, url: 'https://evil.example.org/save' }, () => true, false), { allow: false, reason: 'host' })
  assert.deepEqual(await decideAiWrite(site, write, () => { throw new Error('x') }, false), { allow: false, reason: 'decider-failed' })
  assert.deepEqual(await decideAiWrite(site, write, () => false, false), { allow: false, reason: 'decider-refused' })
  assert.deepEqual(await decideAiWrite(site, write, w => w.body === 'a=1', false), { allow: true })
  assert.deepEqual(await decideAiWrite(site, { ...write, method: 'GET' }, undefined, true), { allow: true }, 'a read changes nothing')
})

test('the AI\'s operation stops with a whole-AI stop and a web or outside-service stop; never received stops nothing', () => {
  assert.equal(browserAiStopped(undefined), false)
  assert.equal(browserAiStopped({ all: false, tools: [] }), false)
  assert.equal(browserAiStopped({ all: false, tools: ['command'] }), false)
  assert.equal(browserAiStopped({ all: true, tools: [] }), true)
  assert.equal(browserAiStopped({ all: false, tools: ['web'] }), true)
  assert.equal(browserAiStopped({ all: false, tools: ['mcp-external'] }), true)
})

test('a refusal is logged by host only, never with its path or query', () => {
  assert.equal(hostForLog('https://evil.example.org/collect?token=secret#x'), 'evil.example.org')
  assert.equal(hostForLog('not a url ?secret'), '(unreadable)')
})


test('every connection of the window not to the site\'s hosts goes to the refusing proxy', () => {
  const find = new Function(`${browserProxyScript(site, 4321, [], true)}; return FindProxyForURL`)() as (url: string, host: string) => string
  assert.equal(find('https://manager.example.net/x', 'manager.example.net'), 'DIRECT')
  assert.equal(find('https://manager.example.net./x', 'MANAGER.example.net.'), 'DIRECT')
  assert.equal(find('https://cdn.example.net/a.js', 'cdn.example.net'), 'DIRECT')
  for (const host of ['evil.example.org', 'example.net', 'x.manager.example.net', 'manager.example.net.evil.org', '127.0.0.1', '']) {
    assert.equal(find(`https://${host}/`, host), 'PROXY 127.0.0.1:4321', host)
  }
  assert.throws(() => browserProxyScript(site, 0, [], true))
})

test('a response never registers a reporting endpoint, and a page turns off DNS prefetching', () => {
  const headers = { 'Report-To': ['{"group":"g"}'], NEL: ['{}'], 'reporting-endpoints': ['e="https://evil.example.org"'], 'X-DNS-Prefetch-Control': ['on'], 'Content-Type': ['text/html'] }
  assert.deepEqual(browserResponseHeaders(headers, 'mainFrame'), { 'Content-Type': ['text/html'], 'X-DNS-Prefetch-Control': ['off'] })
  assert.deepEqual(browserResponseHeaders(headers, 'subFrame')['X-DNS-Prefetch-Control'], ['off'])
  assert.deepEqual(browserResponseHeaders(headers, 'xhr'), { 'Content-Type': ['text/html'] })
})

// ---------------------------------------------------------------------------
// The login lives in memory only
// ---------------------------------------------------------------------------

test('a window\'s session is always in memory, one per account, company and site', () => {
  assert.match(browserPartition('u', 'c', 'a.example.net'), /^acb-browser-[0-9a-f]{32}$/)
  assert.notEqual(browserPartition('u', 'c', 'a.example.net'), browserPartition('u2', 'c', 'a.example.net'))
  assert.notEqual(browserPartition('u', 'c', 'a.example.net'), browserPartition('u', 'c2', 'a.example.net'))
  assert.notEqual(browserPartition('u', 'c', 'a.example.net'), browserPartition('u', 'c', 'b.example.net'))
})

test('a browser session an earlier build kept on disk is removed at start; nothing else is touched', () => {
  const userData = makeTempDir('acb-browser-start-')
  const partitions = path.join(userData, 'Partitions')
  const outside = makeTempDir('acb-browser-outside-')
  fs.mkdirSync(path.join(partitions, 'acb-browser-0123456789abcdef0123456789abcdef', 'Network'), { recursive: true })
  fs.writeFileSync(path.join(partitions, 'acb-browser-0123456789abcdef0123456789abcdef', 'Network', 'Cookies'), 'sid=1')
  fs.mkdirSync(path.join(partitions, 'ACB-Browser-old'))
  fs.mkdirSync(path.join(partitions, 'something-else'))
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'x')
  fs.symlinkSync(outside, path.join(partitions, 'acb-browser-link'))
  assert.equal(removeLeftoverBrowserPartitions(userData, { warn() {} }), 2)
  assert.deepEqual(fs.readdirSync(partitions).sort(), ['acb-browser-link', 'something-else'])
  assert.ok(fs.existsSync(path.join(outside, 'keep.txt')), 'a link is never followed')
  assert.equal(removeLeftoverBrowserPartitions(path.join(userData, 'none'), { warn() {} }), 0)
})

// ---------------------------------------------------------------------------
// The controller: policy → open / close / clear
// ---------------------------------------------------------------------------

const policy = (browser: unknown): AgentPolicy =>
  ({ version: 'v', sandbox: { mode: 'enforce', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only', source: 'company' }, ...(browser ? { browser } : {}) }) as AgentPolicy
const on = (sites: BrowserSiteSetting[] = [site]) => ({ mode: 'on', sites, source: 'company' })

function world(options: { clearFails?: boolean; slow?: boolean; developerAssetHosts?: boolean; record?: NonNullable<ReturnType<BrowserShell['open']>['record']>; look?: () => Promise<'need-login' | null>; leftOver?: (seenToo?: boolean) => boolean; person?: (since?: number) => boolean } = {}) {
  const opened: Array<BrowserWindowSpec & { closed: boolean; site: BrowserSiteSetting; close: () => void }> = []
  const loaded: string[] = []
  const fronted: string[] = []
  const cleared: string[] = []
  let releaseClear: () => void = () => {}
  const shell: BrowserShell = {
    open(spec) {
      const entry = { ...spec, closed: false, close() { entry.closed = true; spec.onClosed() } }
      opened.push(entry)
      return {
        focus() { fronted.push(spec.partition) },
        close: () => entry.close(),
        updateSite(next) { entry.site = next },
        run: { enterAi: async () => true, leaveAi: async () => {}, pageClean: () => true, request: async () => ({ status: 200, body: '' }), closed: () => entry.closed },
        async whenLoaded() { loaded.push(spec.partition); return true },
        ...(options.record ? { record: options.record } : {}),
        ...(options.leftOver ? { leftOver: options.leftOver } : {}),
        ...(options.person ? { person: options.person } : {}),
        ...(spec.look ? { look: options.look ?? (async () => lookPage(entry)) } : {}),
      }
    },
    clearPartition(partition) {
      if (options.clearFails) return Promise.reject(new Error('busy'))
      if (options.slow) return new Promise<void>(resolve => { releaseClear = () => { cleared.push(partition); resolve() } })
      cleared.push(partition)
      return Promise.resolve()
    },
  }
  let user: string | null = 'user-1'
  const browser = createBrowserController({ shell, userId: () => user, developerAssetHosts: options.developerAssetHosts, log: { warn() {} } })
  return { browser, opened, fronted, cleared, loaded, setUser: (u: string | null) => { user = u }, release: () => releaseClear() }
}

test('a run finds only the signed-in member\'s open window of a site their current valid policy lists', () => {
  const w = world()
  w.browser.policyAnswered('c1', policy(on()))
  assert.equal(w.browser.runWindow('c1', site.host), null, 'not opened yet: the member opens it and logs in first')
  w.browser.open('c1', site.host)
  assert.ok(w.browser.runWindow('c1', site.host))
  // The company's free-text asset hosts are not the window's (agent-browser.md "Asset hosts").
  assert.deepEqual(w.browser.siteNow('c1', site.host), { ...site, assetHosts: [], loginHelpers: [] })
  w.browser.policyAnswered('c2', policy(on()))
  assert.equal(w.browser.runWindow('c2', site.host), null, 'another company\'s window of the same site')
  w.setUser('user-2')
  assert.equal(w.browser.runWindow('c1', site.host), null, 'another account')
  w.setUser('user-1')
  w.browser.policyFailed('c1')
  assert.equal(w.browser.runWindow('c1', site.host), null, 'no valid answer')
  assert.equal(w.browser.siteNow('c1', site.host), null)
})

test('a held window is its own: a session of one use, found by no run or look, gone with the policy, the login or the account', async () => {
  const surface = { start: async () => true, stop: async () => {}, active: () => false }
  const ends: Array<[string, (w: ReturnType<typeof world>) => void, boolean]> = [
    ['the same answer again', w => w.browser.policyAnswered('c1', policy(on())), false],
    ['another company\'s answer', w => w.browser.policyAnswered('c2', policy(on([]))), false],
    ['the site is off the list', w => w.browser.policyAnswered('c1', policy(on([]))), true],
    ['the site\'s setting changed', w => w.browser.policyAnswered('c1', policy(on([{ ...site, level: site.level === 'write' ? 'read' : 'write' }]))), true],
    ['refused', w => w.browser.policyFailed('c1', { refused: true }), true],
    ['signed out', w => w.browser.signedOut(), true],
    ['another account', w => w.browser.signedIn('user-2'), true],
    ['the login removed', w => { void w.browser.clearLogin('c1', site.host) }, true],
  ]
  for (const [what, end, closes] of ends) {
    const w = world({ record: surface })
    w.browser.policyAnswered('c1', policy(on()))
    let closed = 0
    assert.ok(w.browser.openHeld('c1', site.host, () => { closed++ }).ok)
    const held = w.opened[0]
    assert.equal(held.loginFrom, browserPartition('user-1', 'c1', site.host))
    assert.notEqual(held.partition, held.loginFrom)
    assert.doesNotMatch(held.partition, /^persist:/)
    assert.equal(w.browser.runWindow('c1', site.host), null)
    assert.equal(w.browser.recordWindow('c1', site.host), null)
    end(w)
    assert.equal(closed, closes ? 1 : 0, what)
    if (closes) assert.ok(w.cleared.includes(held.partition), what)
  }
  const w = world({ record: surface })
  assert.equal(w.browser.openHeld('c1', site.host, () => {}).ok, false, 'no valid answer')
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.openHeld('c1', site.host, () => {})
  w.browser.openHeld('c1', site.host, () => {})
  assert.notEqual(w.opened[0].partition, w.opened[1].partition)
})

const lookPage = (entry: { closed: boolean; close: () => void }) => ({
  snapshot: async () => null, words: async () => null, pictures: async () => null, writesRefused: () => 0, signIn: () => false, pageClean: () => true,
  closed: () => entry.closed, close: async () => { entry.close() },
})
const LOOK = '/items/1?tab=2'

test('a look opens only while the site\'s own window is not there, with the login this PC holds, and is found by no run', async () => {
  const w = world()
  const signal = new AbortController().signal
  const look = () => w.browser.lookWindow('c1', site.host, LOOK, signal)
  assert.equal(await look(), null, 'no valid answer')
  w.browser.policyAnswered('c1', policy(on()))
  assert.equal(await look(), 'need-login')
  w.browser.open('c1', site.host)
  assert.equal(await look(), 'window-open', 'the member may be at work in it, in front or not')
  assert.equal(w.browser.windowOpen('c1', site.host), true)
  assert.equal(w.opened.length, 1)
  w.opened[0].close()
  const page = await look()
  assert.ok(page && typeof page === 'object')
  assert.deepEqual([w.opened[1].look, w.opened[1].partition, w.opened[1].openedBy], [{ path: LOOK }, w.opened[0].partition, 'ai'])
  assert.deepEqual([w.browser.windowOpen('c1', site.host), w.browser.browseWindow('c1', site.host), w.browser.runWindow('c1', site.host)], [false, null, null])
  assert.equal(await look(), null, 'one at a time')
  await page.close()
  assert.ok(await look(), 'gone with its end; the login stays')
})

test('a window of the site opened during a look, whoever opens it, ends the look first; so do the ends of a login', async () => {
  const signal = new AbortController().signal
  const ends: Array<[string, (w: ReturnType<typeof world>) => unknown, boolean]> = [
    ['the member opens it', w => w.browser.open('c1', site.host), true], ['a run opens it', w => w.browser.windowForRun('c1', site.host, signal), true],
    ['the same answer again', w => w.browser.policyAnswered('c1', policy(on())), false], ['the site is off the list', w => w.browser.policyAnswered('c1', policy(on([]))), true],
    ['signed out', w => w.browser.signedOut(), true], ['the login removed', w => { void w.browser.clearLogin('c1', site.host) }, true],
  ]
  for (const [what, end, closes] of ends) {
    const w = world()
    w.browser.policyAnswered('c1', policy(on()))
    w.browser.open('c1', site.host)
    w.opened[0].close()
    const page = await w.browser.lookWindow('c1', site.host, LOOK, signal)
    assert.ok(page && typeof page === 'object', what)
    await end(w)
    assert.equal(page.closed(), closes, what)
  }
})

test('a run with nobody there: begins on no window that is there, and closes only one the person never came to; the login stays', () => {
  let person = false, over = false
  const w = world({ person: () => person, leftOver: () => over })
  assert.equal(w.browser.siteForRun('c1', site.host), 'not-listed')
  w.browser.policyAnswered('c1', policy(on()))
  assert.equal(w.browser.siteForRun('c1', site.host), 'need-login')
  assert.equal(w.browser.personAt('c1', site.host), false)
  w.browser.open('c1', site.host)
  assert.equal(w.browser.siteForRun('c1', site.host), 'window-open')
  person = true
  assert.equal(w.browser.personAt('c1', site.host), true)
  w.browser.letGo('c1', site.host)
  assert.equal(w.opened[0].closed, false)
  person = false
  over = true
  assert.equal(w.browser.siteForRun('c1', site.host), 'free')
  w.browser.letGo('c1', site.host)
  assert.equal(w.opened[0].closed, true)
  assert.equal(w.browser.siteForRun('c1', site.host), 'free', 'its login is still held')
  // A window that cannot say is the person's.
  const unsaid = world()
  unsaid.browser.policyAnswered('c1', policy(on()))
  unsaid.browser.open('c1', site.host)
  assert.equal(unsaid.browser.personAt('c1', site.host), true)
  unsaid.browser.letGo('c1', site.host)
  assert.equal(unsaid.opened[0].closed, false)
})

test('a window left over from the AI\'s finished work gives way to a look; any other stays', async () => {
  let over = false
  const w = world({ leftOver: () => over })
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  const look = () => w.browser.lookWindow('c1', site.host, LOOK, new AbortController().signal)
  assert.equal(await look(), 'window-open')
  assert.equal(w.opened[0].closed, false)
  over = true
  assert.equal(w.browser.windowOpen('c1', site.host), false)
  assert.ok(await look())
  assert.equal(w.opened[0].closed, true)
  const failed = world({ look: async () => null })
  failed.browser.policyAnswered('c1', policy(on()))
  failed.browser.open('c1', site.host)
  failed.opened[0].close()
  assert.equal(await failed.browser.lookWindow('c1', site.host, LOOK, new AbortController().signal), null)
  assert.equal(failed.opened[1].closed, true, 'a page that did not open leaves no window')
})

test('asked for by the member, a window the AI is done with is closed even where it is seen; any other stays', () => {
  let touched = true
  // Seen on the screen: left over only when that is let pass.
  const w = world({ leftOver: seenToo => !touched && seenToo === true })
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  w.browser.closeDone('c1', site.host)
  assert.equal(w.opened[0].closed, false, 'the person did something with it')
  touched = false
  assert.equal(w.browser.windowOpen('c1', site.host), true, 'on the screen: not left over to anyone else')
  w.browser.closeDone('c1', site.host)
  assert.equal(w.opened[0].closed, true)
})

test('a site the member is 使わない on is not opened to be read either', async () => {
  const w = world()
  w.browser.policyAnswered('c1', { ...policy(on()), browserLevels: [{ host: site.host, level: 'none' }] } as AgentPolicy)
  assert.equal(await w.browser.lookWindow('c1', site.host, LOOK, new AbortController().signal), null)
  assert.equal(w.opened.length, 0)
  assert.deepEqual(w.browser.usableHosts('c1'), [], 'and the look says it is not allowed (main.ts `registered`)')
})

test('nothing opens before a valid answer, for an older server without `browser`, or when it is off', () => {
  const w = world()
  assert.equal(w.browser.open('c1', site.host).ok, false, 'no answer yet')
  w.browser.policyAnswered('c1', policy(undefined))
  assert.deepEqual(w.browser.sites('c1'), { sites: [] })
  assert.equal(w.browser.open('c1', site.host).ok, false)
  w.browser.policyAnswered('c1', policy({ mode: 'off', sites: [site], source: 'company' }))
  assert.equal(w.browser.open('c1', site.host).ok, false, 'sites listed but the mode is off')
  assert.equal(w.opened.length, 0)
})

test('an invalid `browser` in the answer reads as off (the store drops it)', async () => {
  let body: unknown = { data: { version: 'v1', sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only' }, browser: { mode: 'on', sites: [{ host: '*.example.net', level: 'write', assetHosts: [] }] } } }
  const store = createAgentPolicyStore({ baseUrl: () => 'https://acb.example.com', cookies: () => [], log: { warn() {} }, fetch: (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch })
  assert.equal((await store.refresh('c1'))?.browser, undefined)
  body = { data: { version: 'v2', sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only' }, browser: { ...on(), source: 'member' } } }
  assert.deepEqual((await store.refresh('c1'))?.browser, { mode: 'on', sites: [site], source: 'member' })
})

test('the host the renderer names opens only when the current policy lists it exactly', () => {
  const w = world()
  w.browser.policyAnswered('c1', policy(on()))
  for (const host of ['evil.example.org', 'MANAGER.example.net', 'manager.example.net.', 'cdn.example.net']) {
    assert.equal(w.browser.open('c1', host).ok, false, host)
  }
  assert.equal(w.browser.open('c2', site.host).ok, false, 'another company\'s policy is not this one')
  assert.equal(w.browser.open('c1', site.host).ok, true)
  assert.equal(w.opened.length, 1)
  assert.doesNotMatch(w.opened[0].partition, /^persist:/, 'the login lives in memory only')
  assert.equal(w.browser.open('c1', site.host).ok, true, 'a second press focuses the same window')
  assert.equal(w.fronted.length, 1)
  assert.equal(w.opened.length, 1)
})

test('a failed refresh (offline, a timeout, a 5xx) keeps the member\'s window but gives the AI nothing until a valid answer', async () => {
  const w = world()
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  const surface = w.browser.runWindow('c1', site.host)
  w.browser.policyFailed('c1')
  assert.equal(w.opened[0].closed, false, 'a brief network drop must not close the member\'s window')
  assert.equal(w.browser.runWindow('c1', site.host), null, 'no run finds it meanwhile')
  assert.equal(w.browser.browseWindow('c1', site.host), null)
  assert.equal(w.browser.siteNow('c1', site.host), null)
  assert.deepEqual(w.browser.sites('c1'), { sites: [] })
  assert.equal(w.browser.open('c1', site.host).ok, false)
  assert.deepEqual(await w.browser.windowForRun('c1', site.host, new AbortController().signal), { kind: 'none' }, 'nothing opens either')
  w.browser.policyAnswered('c1', policy(on()))
  assert.equal(w.browser.runWindow('c1', site.host), surface, 'the same window once the server answers again')
  assert.equal(w.opened.length, 1)
})

test('a refusal of the policy (401 / 403 / 404) closes the company\'s windows', () => {
  const w = world()
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.policyAnswered('c2', policy(on()))
  w.browser.open('c1', site.host)
  w.browser.open('c2', site.host)
  w.browser.policyFailed('c1', { refused: true })
  assert.equal(w.opened[0].closed, true)
  assert.equal(w.opened[1].closed, false, 'only that company\'s')
})

test('a run opens the site\'s window itself through 「開いてログインする」\'s own path, without the keyboard, and that is no login', async () => {
  const w = world()
  const signal = new AbortController().signal
  w.browser.policyAnswered('c1', policy(on()))
  assert.deepEqual(await w.browser.windowForRun('c1', site.host, signal), { kind: 'opened' }, 'never opened in this app run: opened for the run')
  assert.equal(w.opened[0].openedBy, 'ai')
  w.opened[0].close()
  assert.equal(w.browser.siteForRun('c1', site.host), 'need-login', 'a step with nobody there still waits for the person')
  w.opened.length = 0
  w.loaded.length = 0
  w.browser.open('c1', site.host)
  assert.deepEqual(await w.browser.windowForRun('c1', site.host, signal), { kind: 'open' })
  // The member closes it (or the app did, for safety): the memory login is still there.
  w.opened[0].close()
  assert.equal(w.browser.runWindow('c1', site.host), null)
  assert.deepEqual(await w.browser.windowForRun('c1', site.host, signal), { kind: 'opened' })
  assert.equal(w.opened.length, 2)
  assert.equal(w.opened[1].partition, browserPartition('user-1', 'c1', site.host), 'the same login, in memory')
  assert.equal(w.opened[0].openedBy, 'person', '「開いてログインする」 takes the keyboard')
  assert.equal(w.opened[1].openedBy, 'ai', 'a window a run opened leaves the member\'s typing where it was')
  assert.deepEqual(w.fronted, [], 'a run never brings a window forward, open already or not')
  assert.ok(w.browser.runWindow('c1', site.host))
  assert.equal(w.loaded.length, 2, 'waits for the page each time a run asks')
})

test('a run opens nothing for a site the policy no longer lists; another account or a cleared login gets a window with no login of the old one', async () => {
  const signal = new AbortController().signal
  const other: BrowserSiteSetting = { host: 'other.example.net', level: 'read', assetHosts: [] }
  const removed = world()
  removed.browser.policyAnswered('c1', policy(on([site, other])))
  removed.browser.open('c1', site.host)
  removed.opened[0].close()
  removed.browser.policyAnswered('c1', policy(on([other])))
  assert.deepEqual(await removed.browser.windowForRun('c1', site.host, signal), { kind: 'none' })
  assert.equal(removed.opened.length, 1)

  const off = world()
  off.browser.policyAnswered('c1', policy(on()))
  off.browser.open('c1', site.host)
  off.opened[0].close()
  off.browser.policyAnswered('c1', policy({ mode: 'off', sites: [site], source: 'company' }))
  assert.deepEqual(await off.browser.windowForRun('c1', site.host, signal), { kind: 'none' })
  assert.deepEqual(await off.browser.windowForRun('c1', 'evil.example.org', signal), { kind: 'none' })
  assert.equal(off.opened.length, 1)

  const account = world()
  account.browser.policyAnswered('c1', policy(on()))
  account.browser.open('c1', site.host)
  account.opened[0].close()
  account.setUser('user-2')
  account.browser.policyAnswered('c1', policy(on()))
  assert.equal((await account.browser.windowForRun('c1', site.host, signal)).kind, 'opened')
  assert.notEqual(account.opened[1].partition, account.opened[0].partition, 'a session of its own, never the other account\'s')
  account.opened[1].close()
  assert.equal(account.browser.siteForRun('c1', site.host), 'need-login')

  const cleared = world()
  cleared.browser.policyAnswered('c1', policy(on()))
  cleared.browser.open('c1', site.host)
  await cleared.browser.clearLogin('c1', site.host)
  assert.equal((await cleared.browser.windowForRun('c1', site.host, signal)).kind, 'opened')
  cleared.opened[cleared.opened.length - 1].close()
  assert.equal(cleared.browser.siteForRun('c1', site.host), 'need-login')
})

test('Settings says where the login lives: in memory because the sandbox is not 囲う, or plainly in memory', () => {
  const w = world()
  w.browser.policyAnswered('c1', policy(on()))
  assert.deepEqual(w.browser.sites('c1'), { sites: [{ host: site.host }] }, '囲う without a place to keep it: the plain memory line')
  w.browser.policyAnswered('c1', { ...policy(on()), sandbox: { ...policy(on()).sandbox, mode: 'observe' } })
  assert.deepEqual(w.browser.sites('c1'), { sites: [{ host: site.host, notKeptBySandbox: true }] })
})

test('a site removed or the mode turned off closes its window and clears its login', async () => {
  const w = world()
  const other: BrowserSiteSetting = { host: 'other.example.net', level: 'read', assetHosts: [] }
  w.browser.policyAnswered('c1', policy(on([site, other])))
  w.browser.open('c1', site.host)
  w.browser.open('c1', other.host)
  w.browser.policyAnswered('c1', policy(on([other])))
  assert.equal(w.opened[0].closed, true)
  assert.equal(w.opened[1].closed, false)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(w.cleared, [w.opened[0].partition])
  w.browser.policyAnswered('c1', policy({ mode: 'off', sites: [other], source: 'company' }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.opened[1].closed, true)
  assert.deepEqual(w.cleared, [w.opened[0].partition, w.opened[1].partition])
})

test('a changed site (its level, a development build\'s asset hosts) reaches the open window at once', () => {
  const w = world({ developerAssetHosts: true })
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  const next = { ...site, level: 'read' as const, assetHosts: ['cdn2.example.net'] }
  w.browser.policyAnswered('c1', policy(on([next])))
  assert.deepEqual(w.opened[0].site, { ...next, loginHelpers: [] })
  assert.equal(w.opened[0].closed, false)
})

test('signing out closes every window and clears every login; another account clears the others\'', async () => {
  const w = world()
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  w.browser.signedOut()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.opened[0].closed, true)
  assert.deepEqual(w.cleared, [w.opened[0].partition])
  assert.equal(w.browser.open('c1', site.host).ok, false, 'the old policy is gone with the account')

  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  w.cleared.length = 0
  w.setUser('user-2')
  w.browser.signedIn('user-2')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(w.opened[1].closed, true)
  assert.deepEqual(w.cleared, [w.opened[1].partition])
})

test('「ログインを消す」 answers only once the login is cleared, and says so when it could not be', async () => {
  const w = world()
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  assert.equal((await w.browser.clearLogin('c1', 'evil.example.org')).ok, false)
  assert.deepEqual(await w.browser.clearLogin('c1', site.host), { ok: true })
  assert.equal(w.opened[0].closed, true)
  assert.deepEqual(w.cleared, [browserPartition('user-1', 'c1', site.host)])

  const slow = world({ slow: true })
  slow.browser.policyAnswered('c1', policy(on()))
  let settled = false
  const pending = slow.browser.clearLogin('c1', site.host).then(r => { settled = true; return r })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false, 'not before the session is cleared')
  slow.release()
  assert.deepEqual(await pending, { ok: true })

  const failing = world({ clearFails: true })
  failing.browser.policyAnswered('c1', policy(on()))
  const answer = await failing.browser.clearLogin('c1', site.host)
  assert.equal(answer.ok, false)
  assert.match(answer.ok ? '' : answer.message, /消せませんでした/)
})

// ---------------------------------------------------------------------------
// The policy store: a failed refresh is heard
// ---------------------------------------------------------------------------

test('every refresh that brings no valid answer is reported as failed (never a stale "on")', async () => {
  const valid = { data: { version: 'v1', sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only' }, browser: on() } }
  let answer: () => Promise<Response> = async () => new Response(JSON.stringify(valid), { status: 200 })
  let base = 'https://acb.example.com'
  const store = createAgentPolicyStore({ baseUrl: () => base, cookies: () => [], log: { warn() {} }, fetch: (() => answer()) as typeof fetch })
  const failed: string[] = []
  const answered: string[] = []
  store.onRefreshFailed(c => failed.push(c))
  store.onPolicy(c => answered.push(c))
  await store.refresh('c1')
  answer = async () => new Response(null, { status: 304 })
  await store.refresh('c1')
  assert.deepEqual([failed.length, answered.length], [0, 2])
  for (const bad of [
    async () => new Response('{}', { status: 500 }),
    async () => { throw new Error('offline') },
    async () => new Response(JSON.stringify({ data: { version: 'v2' } }), { status: 200 }),
  ]) {
    answer = bad
    await store.refresh('c1')
  }
  base = ''
  await store.refresh('c1')
  assert.equal(failed.length, 4)
  assert.equal(answered.length, 2)
})

// ---------------------------------------------------------------------------
// IPC: who may ask
// ---------------------------------------------------------------------------

test('the sender check accepts only the main window\'s main frame', () => {
  const isMain = (id: number) => id === 1
  const event = (id: number, frame: number | null, main: number | null) => ({
    sender: { id, mainFrame: main === null ? null : { frameTreeNodeId: main } },
    senderFrame: frame === null ? null : { frameTreeNodeId: frame },
  })
  assert.equal(isMainFrameSender(event(1, 7, 7), isMain), true)
  assert.equal(isMainFrameSender(event(1, 8, 7), isMain), false, 'a frame inside the page')
  assert.equal(isMainFrameSender(event(2, 7, 7), isMain), false, 'a consultation window')
  assert.equal(isMainFrameSender(event(1, null, 7), isMain), false, 'a frame already gone')
  assert.equal(isMainFrameSender(event(1, 7, null), isMain), false)
})

test('only the main window\'s own page may list, open or clear; an opened window follows the policy', async () => {
  const handlers = new Map<string, (event: IpcInvokeEvent, ...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, handler: (event: IpcInvokeEvent, ...args: unknown[]) => unknown) => { handlers.set(channel, handler) }, on() {} } as unknown as IpcRegistrar
  const asked: string[] = []
  const watched: string[] = []
  const browser = {
    sites: () => ({ sites: [{ host: site.host }] }),
    open: (_c: string, host: string) => { asked.push(`open ${host}`); return { ok: true as const } },
    clearLogin: async (_c: string, host: string) => { asked.push(`clear ${host}`); return { ok: true as const } },
  }
  registerBrowserIpc(ipc, { browser, fromMainWindow: event => event.sender.id === 1, refresh: async () => undefined, watch: c => { watched.push(c) } })
  const from = (id: number) => ({ sender: { id, isDestroyed: () => false, send() {} } })
  assert.deepEqual(await handlers.get('browser:sites')!(from(2), 'c1'), { sites: [] })
  assert.equal((await handlers.get('browser:open')!(from(2), 'c1', site.host) as { ok: boolean }).ok, false)
  assert.equal((await handlers.get('browser:clearLogin')!(from(2), 'c1', site.host) as { ok: boolean }).ok, false)
  assert.equal((await handlers.get('browser:open')!(from(1), 'c1', 42) as { ok: boolean }).ok, false)
  assert.deepEqual([asked, watched], [[], []])
  await handlers.get('browser:open')!(from(1), 'c2', site.host)
  assert.deepEqual(asked, [`open ${site.host}`])
  assert.deepEqual(watched, ['c2'], 'a window opened without the settings page still hears policy changes')
})

test('a site that asked a run with nobody there for its login: no such run begins there until the person came to its window', async () => {
  const signal = new AbortController().signal
  let touchedAt = 0
  const w = world({ person: since => (since === undefined ? false : touchedAt >= since), leftOver: () => true })
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  const met = async () => { await w.browser.windowForRun('c1', site.host, signal); w.browser.loginMet('c1', site.host); w.browser.letGo('c1', site.host) }
  await met()
  assert.equal(w.browser.siteForRun('c1', site.host), 'need-login', 'though its login is held here')
  await w.browser.windowForRun('c1', site.host, signal)
  assert.equal(w.browser.siteForRun('c1', site.host), 'need-login', 'a window an AI opens is nobody logging in')
  // They came to the window the AI opened (and closed it), or opened it themselves.
  touchedAt = Date.now() + 1_000
  w.opened.at(-1)!.close()
  assert.equal(w.browser.siteForRun('c1', site.host), 'free')
  touchedAt = 0
  await met()
  assert.equal(w.browser.siteForRun('c1', site.host), 'need-login')
  w.browser.open('c1', site.host)
  assert.equal(w.browser.siteForRun('c1', site.host), 'free')
})

test('a login found missing wins over the site window left open until the person comes back to it', () => {
  let touchedAt = 0
  const w = world({ person: since => since !== undefined && touchedAt >= since, leftOver: () => false })
  w.browser.policyAnswered('c1', policy(on()))
  w.browser.open('c1', site.host)
  assert.equal(w.browser.siteForRun('c1', site.host), 'window-open')
  // The window was still open when a run met the site's login: it is not one the run may use.
  w.browser.loginMet('c1', site.host)
  assert.equal(w.browser.siteForRun('c1', site.host), 'need-login')
  touchedAt = Date.now() + 1_000
  assert.equal(w.browser.siteForRun('c1', site.host), 'window-open', 'the person came back to the open window')
})
