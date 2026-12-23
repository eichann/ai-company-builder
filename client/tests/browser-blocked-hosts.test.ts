/**
 * 「外部の読み込み先」 the window refused (shared/core/browser-blocked-hosts.ts): the window collects only what a domain's
 * 「詳しい設定」 could allow — a GET of a program, a picture, a style or a font by its own page, refused for its host or its
 * use — never a fetch, a frame, a page, a write, a worker's request, another refusal or a path; the request is refused all
 * the same. The controller tells the server only for a domain whose parts are the company's own or none — never one
 * running on the app's bundled declaration (a company row would replace the reviewed fallback) —, each host once per run,
 * never a domain the company registered, never under another account. Fictional hosts only.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'
import { BROWSER_BLOCKED_LIMITS, type BrowserBlockedReport } from '../../shared/core/browser-blocked-hosts'
import type { BrowserSiteParts } from '../../shared/core/browser-site-parts'
import type { AgentPolicy } from '../../shared/types/agent-sandbox'
import { blockedLoadOf, createBlockedCollector, decideWindowRequest, type BrowserWindowState } from '../shared/browser-operation'
import { parseAgentPolicy } from '../electron/services/agent-policy-store'
import { createBrowserController, type BrowserWindowSpec } from '../electron/features/browser/controller'

const SHOP = 'shop.example.com'
const DESK = 'desk.example.com'
const LEGACY = 'legacy.example.com'

test('only a refused GET of a program or a part by the window\'s own page is collected; the request stays refused', () => {
  const site: BrowserSiteSetting & { scriptHosts: string[] } = { host: SHOP, level: 'write', assetHosts: ['img.example.net'], scriptHosts: [] }
  for (const mode of ['human', 'ai'] as const) {
    const state: BrowserWindowState = { site, mode, aiGateReady: true, helpers: [] }
    const seen = (url: string, resourceType: string, method = 'GET', fromWindow = true) => {
      const request = { url, method, resourceType, fromWindow, pageFrame: true }
      const decision = decideWindowRequest(state, request)
      const found = blockedLoadOf(decision, request)
      if (found) assert.equal(decision.allow, false, 'collected only when refused')
      return found
    }
    assert.deepEqual(seen('https://cdn.example.net/app.js?x=1', 'script'), { host: 'cdn.example.net', kind: 'script' }, mode)
    assert.deepEqual(seen('https://fonts.example.net/a.woff2', 'font'), { host: 'fonts.example.net', kind: 'part' }, mode)
    assert.deepEqual(seen('https://css.example.net/a.css', 'stylesheet', 'HEAD'), { host: 'css.example.net', kind: 'part' }, mode)
    // A parts host's program is refused for its use: it may be asked for as a program.
    assert.deepEqual(seen('https://img.example.net/x.js', 'script'), { host: 'img.example.net', kind: 'script' }, mode)
    // Allowed: nothing to collect.
    assert.equal(seen('https://img.example.net/a.png', 'image'), null, mode)
    // What no setting can let through: a fetch, a frame, a page, a write, a worker's request.
    assert.equal(seen('https://api.example.net/x', 'xhr'), null, mode)
    assert.equal(seen('https://frame.example.net/', 'subFrame'), null, mode)
    assert.equal(seen('https://other.example.net/', 'mainFrame'), null, mode)
    assert.equal(seen('https://cdn.example.net/app.js', 'script', 'POST'), null, mode)
    assert.equal(seen('https://cdn.example.net/app.js', 'script', 'GET', false), null, mode)
    // Not https, another port, an address, a user in it: never.
    assert.equal(seen('http://cdn.example.net/app.js', 'script'), null, mode)
    assert.equal(seen('https://cdn.example.net:8443/app.js', 'script'), null, mode)
    assert.equal(seen('https://10.0.0.1/app.js', 'script'), null, mode)
    assert.equal(seen('https://u:p@cdn.example.net/app.js', 'script'), null, mode)
  }
  // A closed window refuses everything: nothing is collected.
  const closed: BrowserWindowState = { site: null, mode: 'human', aiGateReady: false, helpers: [] }
  const request = { url: 'https://cdn.example.net/app.js', method: 'GET', resourceType: 'script', fromWindow: true, pageFrame: true }
  assert.equal(blockedLoadOf(decideWindowRequest(closed, request), request), null)
})

test('a window\'s collection holds each host once (a program wins) and at most one report\'s worth until drained', () => {
  const c = createBlockedCollector()
  c.add({ host: 'cdn.example.net', kind: 'part' })
  c.add({ host: 'cdn.example.net', kind: 'script' })
  c.add({ host: 'cdn.example.net', kind: 'part' })
  for (let i = 0; i < BROWSER_BLOCKED_LIMITS.perReport + 5; i++) c.add({ host: `h${i}.example.net`, kind: 'part' })
  const found = c.drain()
  assert.equal(found.length, BROWSER_BLOCKED_LIMITS.perReport)
  assert.deepEqual(found[0], { host: 'cdn.example.net', kind: 'script' })
  assert.deepEqual(c.drain(), [])
})

const wire = (sites: string[], browserParts?: BrowserSiteParts[]) => parseAgentPolicy({
  version: 'v1',
  sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only', source: 'company' },
  browser: { mode: 'on', sites: sites.map(host => ({ host, level: 'write', assetHosts: [] })), source: 'company' },
  ...(browserParts ? { browserParts } : {}),
}) as AgentPolicy

function world() {
  const opened: BrowserWindowSpec[] = []
  const reports: Array<{ companyId: string; report: BrowserBlockedReport }> = []
  let user: string | null = 'user-1'
  const browser = createBrowserController({
    shell: { open(spec) { opened.push(spec); return { focus() {}, close() {}, updateSite() {} } }, clearPartition: async () => {} },
    userId: () => user, log: { warn() {} },
    // The app carries a reviewed declaration for LEGACY only.
    assetHostsOf: host => (host === LEGACY ? ['bundled-img.example.net'] : []),
    reportBlocked: (companyId, report) => { reports.push({ companyId, report }) },
  })
  return { browser, opened, reports, signIn: (id: string | null) => { user = id } }
}
const windowOf = (w: ReturnType<typeof world>, host: string) => w.opened.find(s => s.site.host === host)!

test('a domain on the company\'s own parts (or none) is told once per host; one on the bundled declaration never', () => {
  const w = world()
  w.browser.policyAnswered('c1', wire([SHOP, DESK, LEGACY], [{ host: SHOP, assetHosts: [], scriptHosts: [], loginHelpers: [] }]))
  for (const host of [SHOP, DESK, LEGACY]) w.browser.open('c1', host)
  windowOf(w, SHOP).onBlocked?.([{ host: 'cdn.example.net', kind: 'script' }, { host: DESK, kind: 'part' }])
  windowOf(w, DESK).onBlocked?.([{ host: 'img.example.net', kind: 'part' }])
  windowOf(w, LEGACY).onBlocked?.([{ host: 'cdn.example.net', kind: 'script' }])
  assert.deepEqual(w.reports, [
    // A registered domain is never offered as another's part.
    { companyId: 'c1', report: { site: SHOP, found: [{ host: 'cdn.example.net', kind: 'script' }] } },
    { companyId: 'c1', report: { site: DESK, found: [{ host: 'img.example.net', kind: 'part' }] } },
  ])
  // The same host again in this run: not told again; the same host as a program: told.
  windowOf(w, DESK).onBlocked?.([{ host: 'img.example.net', kind: 'part' }])
  windowOf(w, DESK).onBlocked?.([{ host: 'img.example.net', kind: 'script' }])
  assert.equal(w.reports.length, 3)
  assert.deepEqual(w.reports[2].report.found, [{ host: 'img.example.net', kind: 'script' }])
})

test('the source is read when told: a domain that moved onto the bundled declaration, a site removed, another account — nothing', () => {
  const w = world()
  w.browser.policyAnswered('c1', wire([LEGACY], [{ host: LEGACY, assetHosts: [], scriptHosts: [], loginHelpers: [] }]))
  w.browser.open('c1', LEGACY)
  const spec = windowOf(w, LEGACY)
  // The company removed its own setting: the bundled declaration applies again.
  w.browser.policyAnswered('c1', wire([LEGACY]))
  spec.onBlocked?.([{ host: 'cdn.example.net', kind: 'script' }])
  assert.equal(w.reports.length, 0)

  const v = world()
  v.browser.policyAnswered('c1', wire([SHOP]))
  v.browser.open('c1', SHOP)
  const shop = windowOf(v, SHOP)
  // Another account signed in on this PC, with the same company and site: user-1's window never reports as them.
  v.signIn('user-2')
  v.browser.policyAnswered('c1', wire([SHOP]))
  shop.onBlocked?.([{ host: 'cdn.example.net', kind: 'script' }])
  v.signIn('user-1')
  v.browser.policyAnswered('c1', wire([]))
  shop.onBlocked?.([{ host: 'cdn.example.net', kind: 'script' }])
  assert.equal(v.reports.length, 0)
})
