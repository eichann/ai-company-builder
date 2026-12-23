/**
 * A site's sign-in providers (「ログインの時に移る先」, shared/core/browser-sign-ins.ts): the company account screens a
 * site's login moves the window to. While a person operates the window its main page may move there, under the paths
 * the admin wrote, and come back; while the AI operates it nothing reaches them — refused before any other rule, so a
 * provider that is also a part or helper somewhere never slips through; the window's composed site leaves out a
 * provider that overlaps what applies; the proxy sends them DIRECT in `human` mode only. Fictional hosts only.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'
import type { BrowserSignInProvider } from '../../shared/core/browser-sign-ins'
import { parseAgentPolicy } from '../electron/services/agent-policy-store'
import {
  browserWindowSiteFrom, decideWindowRequest, onSignInHost, proxyHelperHosts, signInOf, windowNavigationAllowed,
  type BrowserWindowMode, type BrowserWindowState,
} from '../shared/browser-operation'

const site: BrowserSiteSetting = { host: 'shop.example.com', level: 'write', assetHosts: ['img.example.net'] }
const IDP: BrowserSignInProvider = { host: 'login.idp.example', pathPrefixes: ['/'] }
const MFA: BrowserSignInProvider = { host: 'mfa.idp.example', pathPrefixes: ['/verify/', '/push/'] }
const state = (mode: BrowserWindowMode, over: Partial<BrowserWindowState> = {}): BrowserWindowState =>
  ({ site, mode, aiGateReady: mode === 'ai', helpers: [], signIns: [IDP, MFA], ...over })
const allowed = (s: BrowserWindowState, url: string, method: string, resourceType: string, fromWindow = true) =>
  decideWindowRequest(s, { url, method, resourceType, fromWindow, pageFrame: true }).allow

const KINDS = [
  { type: 'mainFrame', method: 'GET' }, { type: 'mainFrame', method: 'POST' }, { type: 'mainFrame', method: 'PUT' },
  { type: 'subFrame', method: 'GET' }, { type: 'subFrame', method: 'POST' }, { type: 'script', method: 'GET' },
  { type: 'stylesheet', method: 'GET' }, { type: 'image', method: 'GET' }, { type: 'font', method: 'GET' },
  { type: 'media', method: 'GET' }, { type: 'other', method: 'GET' }, { type: 'xhr', method: 'GET' },
  { type: 'xhr', method: 'HEAD' }, { type: 'xhr', method: 'POST' }, { type: 'script', method: 'POST' },
  { type: 'xhr', method: 'PUT' }, { type: 'xhr', method: 'DELETE' }, { type: 'ping', method: 'POST' },
  { type: 'object', method: 'GET' }, { type: 'cspReport', method: 'POST' }, { type: 'webSocket', method: 'GET' },
] as const

/** What the window lets through to a provider in `human` mode, under its path, from the page (the rule as written down). */
function expected(kind: typeof KINDS[number]): boolean {
  if (kind.type === 'mainFrame') return kind.method === 'GET' || kind.method === 'POST'
  if (kind.type === 'subFrame') return kind.method === 'GET'
  if (kind.type === 'xhr' && kind.method === 'POST') return true
  return ['GET', 'HEAD'].includes(kind.method) && ['script', 'stylesheet', 'image', 'font', 'xhr', 'media', 'other'].includes(kind.type)
}

test('a sign-in provider is reached only in human mode, only from the page, only under its paths — every case', () => {
  const cases: Array<[string, boolean]> = [
    [`https://${IDP.host}/common/oauth2/authorize?x=1`, true], [`https://${MFA.host}/verify/code`, true],
    [`https://${MFA.host}/push/x`, true], [`https://${MFA.host}/admin/`, false], [`https://${MFA.host}/verify%2f..%2fadmin/`, false],
  ]
  for (const mode of ['human', 'ai'] as const) {
    for (const kind of KINDS) {
      for (const [url, inPrefix] of cases) {
        for (const fromWindow of [true, false]) {
          const want = mode === 'human' && inPrefix && fromWindow && expected(kind)
          assert.equal(allowed(state(mode), url, kind.method, kind.type, fromWindow), want, `${mode} ${kind.method} ${kind.type} ${url} page=${fromWindow}`)
        }
      }
    }
  }
})

test('in ai mode a provider is refused before every other rule, and says why', () => {
  // Even a provider host that some rule would let through (here written as a part of the site too) is refused.
  const overlapping = state('ai', { site: { ...site, assetHosts: [IDP.host] } })
  assert.deepEqual(decideWindowRequest(overlapping, { url: `https://${IDP.host}/a.png`, method: 'GET', resourceType: 'image', fromWindow: true, pageFrame: true }), { allow: false, reason: 'ai-sign-in' })
  assert.deepEqual(decideWindowRequest(state('ai'), { url: `https://${IDP.host}/`, method: 'GET', resourceType: 'mainFrame', fromWindow: true, pageFrame: true }), { allow: false, reason: 'ai-sign-in' })
  // Not https, another port or a user in the address: not the provider's at all (the site's rule refuses it).
  for (const url of [`http://${IDP.host}/`, `https://${IDP.host}:8443/`, `https://u:p@${IDP.host}/`]) {
    assert.equal(allowed(state('human'), url, 'GET', 'mainFrame'), false, url)
  }
})

test('the main page may move to a provider (under its paths) in human mode only; never in ai mode; elsewhere as before', () => {
  for (const mainFrame of [true, false]) {
    assert.equal(windowNavigationAllowed(state('human'), `https://${IDP.host}/login`, mainFrame), true)
    assert.equal(windowNavigationAllowed(state('human'), `https://${MFA.host}/verify/1`, mainFrame), true)
    assert.equal(windowNavigationAllowed(state('human'), `https://${MFA.host}/other/`, mainFrame), false)
    assert.equal(windowNavigationAllowed(state('ai'), `https://${IDP.host}/login`, mainFrame), false)
    assert.equal(windowNavigationAllowed(state('human'), 'https://elsewhere.example/', mainFrame), false)
    // Back to the site, as before.
    assert.equal(windowNavigationAllowed(state('human'), `https://${site.host}/sso/callback`, mainFrame), true)
  }
  // Without providers, nothing changes: the main page stays on the site.
  assert.equal(windowNavigationAllowed(state('human', { signIns: [] }), `https://${IDP.host}/login`, true), false)
  assert.equal(windowNavigationAllowed(state('human', { signIns: undefined }), `https://${IDP.host}/login`, true), false)
})

test('the window\'s proxy sends the providers DIRECT in human mode only', () => {
  assert.deepEqual(proxyHelperHosts(state('human')), [IDP.host, MFA.host])
  assert.deepEqual(proxyHelperHosts(state('ai')), [])
})

test('the window\'s site keeps only providers that overlap nothing that applies there (the bundled parts and helpers too)', () => {
  const signIns = { host: site.host, providers: [IDP, MFA, { host: 'cdn.bundled.example', pathPrefixes: ['/'] }, { host: 'helper.example', pathPrefixes: ['/'] }, { host: 'desk.example.com', pathPrefixes: ['/'] }, { host: 'bad.idp.example', pathPrefixes: ['/../'] }] }
  const { site: composed } = browserWindowSiteFrom(site, {
    company: undefined,
    bundled: { assetHosts: ['cdn.bundled.example'], loginHelpers: [{ host: 'helper.example', pathPrefix: '/c/', frame: true, post: false }] },
    signIns,
  }, false, [site.host, 'desk.example.com'])
  assert.deepEqual(composed.signIns, [IDP, MFA])
  // Another domain's providers never apply here.
  const other = browserWindowSiteFrom(site, { company: undefined, bundled: { assetHosts: [], loginHelpers: [] }, signIns: { host: 'desk.example.com', providers: [IDP] } }, false, [site.host])
  assert.equal(other.site.signIns, undefined)
})

test('signInOf and onSignInHost read the address, never a lookalike', () => {
  assert.equal(signInOf([IDP], `https://${IDP.host}.evil.example/`), null)
  assert.equal(signInOf([IDP], `https://evil.example/?next=https://${IDP.host}/`), null)
  assert.equal(onSignInHost([IDP], `https://${IDP.host}/anything`), true)
  assert.equal(onSignInHost([IDP], `https://${site.host}/login`), false)
  assert.equal(onSignInHost([], `https://${IDP.host}/`), false)
})

test('the policy keeps only valid sign-in providers, beside parts whose shape does not change, and only with a valid browser part', () => {
  const wire = (extra: Record<string, unknown>) => ({
    version: 'v1',
    sandbox: { mode: 'off', allowedDomains: [], deniedReadPaths: [], onUnavailable: 'record-only', source: 'company' },
    browser: { mode: 'on', sites: [site, { host: 'desk.example.com', level: 'read', assetHosts: [] }], source: 'company' },
    browserParts: [{ host: site.host, assetHosts: ['img.example.net'], scriptHosts: [], loginHelpers: [] }],
    ...extra,
  })
  const good = { host: site.host, providers: [IDP, MFA] }
  assert.deepEqual(parseAgentPolicy(wire({ browserSignIns: [good] }))?.browserSignIns, [good])
  // A provider that is a registered domain or the domain's parts host is taken out; a broken entry is left out, never the policy.
  const narrowed = parseAgentPolicy(wire({ browserSignIns: [{ host: site.host, providers: [IDP, { host: 'img.example.net', pathPrefixes: ['/'] }, { host: 'desk.example.com', pathPrefixes: ['/'] }] }, { host: 'desk.example.com', providers: [{ host: '*.idp.example', pathPrefixes: ['/'] }] }] }))
  assert.deepEqual(narrowed?.browserSignIns, [{ host: site.host, providers: [IDP] }])
  assert.ok(narrowed?.browser)
  assert.equal(parseAgentPolicy({ ...wire({ browserSignIns: [good] }), browser: { mode: 'on' } })?.browserSignIns, undefined)
})
