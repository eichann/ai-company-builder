/**
 * A draft's 送らない試し goes only to the pages its author showed (design 「送らない試しと何サイトもまたぐ」 12-23 §2): the
 * window's navigation rule (`windowNavigationAllowed`, what the page asks) and its own loads (`aiPageAllowed`,
 * `aiStartPage`) under `aiPages`. The real window's use of them is in browser-window-electron.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { aiPageAllowed, aiStartPage, windowNavigationAllowed, type BrowserWindowState } from '../shared/browser-operation'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'

const site = { host: 'op.example.com' } as BrowserSiteSetting
const state = (o: Partial<BrowserWindowState> = {}): BrowserWindowState => ({ site, mode: 'ai', aiGateReady: true, helpers: [], aiPages: ['/orders/new', '/orders/{n}', '/list?page'], ...o })

test('under a draft\'s pages, the main frame goes only to a listed page pattern of the site', () => {
  const s = state()
  assert.equal(windowNavigationAllowed(s, 'https://op.example.com/orders/new', true), true)
  assert.equal(windowNavigationAllowed(s, 'https://op.example.com/orders/88123', true), true)
  assert.equal(windowNavigationAllowed(s, 'https://op.example.com/list?page=2', true), true)
  // Not shown: another page of the same site, the same page with another query, a delete screen.
  assert.equal(windowNavigationAllowed(s, 'https://op.example.com/orders/88123/delete', true), false)
  assert.equal(windowNavigationAllowed(s, 'https://op.example.com/list?page=2&all=1', true), false)
  assert.equal(windowNavigationAllowed(s, 'https://op.example.com/', true), false)
  // A frame of the page is not a page: the site's own rule still decides it.
  assert.equal(windowNavigationAllowed(s, 'https://op.example.com/widgets/1', false), true)
})

test('the list binds only the AI\'s run: the member\'s own window, or a run without a list, goes as before', () => {
  assert.equal(windowNavigationAllowed(state({ mode: 'human' }), 'https://op.example.com/orders/88123/delete', true), true)
  assert.equal(windowNavigationAllowed(state({ aiPages: null }), 'https://op.example.com/orders/88123/delete', true), true)
  assert.equal(aiPageAllowed(state({ aiPages: undefined }), 'https://op.example.com/anything'), true)
  // Another host stays refused whatever the list says.
  assert.equal(aiPageAllowed(state({ aiPages: ['/orders/new'] }), 'https://evil.example.org/orders/new'), false)
  assert.equal(windowNavigationAllowed(state(), 'https://evil.example.org/orders/new', true), false)
})

test('the run starts on the page shown if listed, else the first listed plain address, else not at all', () => {
  assert.equal(aiStartPage(state(), 'https://op.example.com/orders/88123'), 'https://op.example.com/orders/88123')
  assert.equal(aiStartPage(state(), 'https://op.example.com/settings'), 'https://op.example.com/orders/new')
  // Only patterns with a placeholder or a query listed: no address to open as it stands.
  assert.equal(aiStartPage(state({ aiPages: ['/orders/{n}', '/list?page'] }), 'https://op.example.com/settings'), null)
  assert.equal(aiStartPage(state({ aiPages: null }), 'https://op.example.com/settings'), null)
})
