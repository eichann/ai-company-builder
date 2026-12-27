/**
 * The browser-operation setting (shared/core/browser-operation.ts): what an
 * admin may store, which requests the browser window lets through, and where
 * the site's login is kept.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  browserSettingsWire, decideBrowserRequest, levelAllows, normalizeBrowserHost, parseBrowserOperationSettings,
  type BrowserSiteSetting,
} from '../../shared/core/browser-operation'
import { parseBrowserPolicy } from '../electron/services/agent-policy-store'

const site: BrowserSiteSetting = { host: 'manager.example.net', level: 'write', assetHosts: ['cdn.example.net'] }
const req = (url: string, method = 'GET', resourceType = 'xhr') => decideBrowserRequest(site, { url, method, resourceType })

test('settings: hosts are exact, one entry per operated host, and the operated host is never an asset host', () => {
  const ok = parseBrowserOperationSettings({ mode: 'on', sites: [{ host: ' Manager.Example.NET. ', level: 'write', assetHosts: ['CDN.example.net', 'cdn.example.net'] }] })
  assert.deepEqual(ok, { value: { mode: 'on', sites: [{ host: 'manager.example.net', level: 'write', assetHosts: ['cdn.example.net'] }] } })

  // A wildcard would cover hosts nobody looked at.
  assert.equal(normalizeBrowserHost('*.example.net'), undefined)
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'on', sites: [{ host: '*.example.net', level: 'read', assetHosts: [] }] }))
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'on', sites: [{ host: 'a.example.net', level: 'read', assetHosts: ['*.cloudfront.net'] }] }))
  for (const bad of ['127.0.0.1', 'localhost', 'https://a.example.net', 'a.example.net:8443', 'example']) {
    assert.equal(normalizeBrowserHost(bad), undefined, bad)
  }
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'on', sites: [site, { ...site, level: 'read' }] }))
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'on', sites: [{ ...site, assetHosts: [site.host] }] }))
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'on', sites: [{ ...site, level: 'admin' }] }))
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'enforce', sites: [] }))
})

test('levels: a site\'s level caps what an operation type may do there', () => {
  assert.equal(levelAllows('read', 'read'), true)
  assert.equal(levelAllows('read', 'write'), false)
  assert.equal(levelAllows('write', 'write'), true)
  assert.equal(levelAllows('write', 'delete'), false)
  assert.equal(levelAllows('delete', 'delete'), true)
})

test('requests: the operated host over HTTPS on the default port, any method', () => {
  assert.deepEqual(req('https://manager.example.net/line/episode/show/1'), { allow: true, use: 'operate' })
  assert.deepEqual(req('https://manager.example.net/api/save', 'POST'), { allow: true, use: 'operate' })
  assert.deepEqual(req('wss://manager.example.net/socket', 'GET', 'webSocket'), { allow: true, use: 'operate' })
})

test('requests: an asset host only for GET of scripts, styles, fonts and images', () => {
  assert.deepEqual(req('https://cdn.example.net/app.js', 'GET', 'script'), { allow: true, use: 'asset' })
  assert.deepEqual(req('https://cdn.example.net/logo.png', 'HEAD', 'image'), { allow: true, use: 'asset' })
  // An asset host is not a way out: no writes, no fetches, no pages, no frames, no sockets.
  assert.deepEqual(req('https://cdn.example.net/x', 'POST', 'script'), { allow: false, reason: 'asset-use' })
  assert.deepEqual(req('https://cdn.example.net/x?d=secret', 'GET', 'xhr'), { allow: false, reason: 'asset-use' })
  assert.deepEqual(req('https://cdn.example.net/', 'GET', 'mainFrame'), { allow: false, reason: 'asset-use' })
  assert.deepEqual(req('https://cdn.example.net/', 'GET', 'subFrame'), { allow: false, reason: 'asset-use' })
  assert.deepEqual(req('wss://cdn.example.net/', 'GET', 'webSocket'), { allow: false, reason: 'host' })
})

test('requests: everything else is refused', () => {
  assert.deepEqual(req('https://evil.example.org/fetch?d=secret'), { allow: false, reason: 'host' })
  assert.deepEqual(req('https://sub.manager.example.net/'), { allow: false, reason: 'host' })
  assert.deepEqual(req('http://manager.example.net/'), { allow: false, reason: 'scheme' })
  assert.deepEqual(req('ws://manager.example.net/'), { allow: false, reason: 'scheme' })
  assert.deepEqual(req('javascript:alert(1)'), { allow: false, reason: 'scheme' })
  assert.deepEqual(req('file:///etc/passwd'), { allow: false, reason: 'scheme' })
  assert.deepEqual(req('https://manager.example.net:8443/'), { allow: false, reason: 'port' })
  assert.deepEqual(req('https://127.0.0.1/'), { allow: false, reason: 'host' })
  assert.deepEqual(req('https://[::1]/'), { allow: false, reason: 'host' })
  assert.deepEqual(req('https://user:pw@manager.example.net/'), { allow: false, reason: 'bad-url' })
  assert.deepEqual(req('not a url'), { allow: false, reason: 'bad-url' })
})

void test('a site\'s limit: whole paths, at least one, and never read as "the whole host" when it is not one', () => {
  const site = { host: 'office.example.net', level: 'write', assetHosts: [] }
  const parse = (within: unknown) => parseBrowserOperationSettings({ mode: 'on', sites: [{ ...site, within }] })
  assert.deepEqual(parse(['/forms/', '/static/forms/']), { value: { mode: 'on', sites: [{ ...site, within: ['/forms/', '/static/forms/'] }] } })
  for (const bad of [[], '/forms/', null, ['/'], ['/forms'], ['forms/'], ['/a/../b/'], ['//b/'], ['/a%2fb/'], ['/a?b/'], ['/forms/', '/forms/'], [1], ['/a/', '/b/', '/c/', '/d/', '/e/']]) {
    assert.ok('error' in parse(bad), JSON.stringify(bad))
  }
})

void test('as it is stored and sent, a site with a limit is in a list an app from before it does not read; put together again here', () => {
  const open = { host: 'crm.example.net', level: 'write' as const, assetHosts: [] }
  const limited = { host: 'office.example.net', level: 'write' as const, assetHosts: [], within: ['/forms/'] }
  const wire = browserSettingsWire({ mode: 'on', sites: [limited, open] })
  assert.deepEqual(wire, { mode: 'on', sites: [open], limitedSites: [limited] })
  assert.deepEqual(parseBrowserOperationSettings(wire), { value: { mode: 'on', sites: [open, limited] } })
  assert.deepEqual(parseBrowserPolicy(wire)?.sites, [open, limited])
  assert.deepEqual(browserSettingsWire({ mode: 'on', sites: [open] }), { mode: 'on', sites: [open] }, 'nothing changes without one')
  // A limited site without its limit, or listed as an open one too, is no setting at all.
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'on', sites: [], limitedSites: [open] }))
  assert.ok('error' in parseBrowserOperationSettings({ mode: 'on', sites: [{ ...open, host: limited.host }], limitedSites: [limited] }))
})
