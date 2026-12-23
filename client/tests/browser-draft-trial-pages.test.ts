/**
 * A draft's 送らない試し goes only to the pages its author showed (design 「送らない試しと何サイトもまたぐ」 12-23 §2; independent
 * review of #1634, H1): a page is allowed only when its pattern is on the server's list of the draft's recordings **and** its
 * shape is one of an address this PC's window showed in the example — so only a number or an id-like token may differ, never
 * a word, a masked part or a query value; no delete / cancel word; nothing of another host. The real window's use of it is in
 * browser-window-electron.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { aiPageAllowed, aiStartPage, browserTrialPageAllowed, browserTrialPageOff, windowNavigationAllowed, type BrowserWindowState } from '../shared/browser-operation'
import { browserAddressPattern } from '../../shared/core/browser-recording'
import type { BrowserSiteSetting } from '../../shared/core/browser-operation'

const HOST = 'op.example.com'
const site = { host: HOST } as BrowserSiteSetting
const at = (path: string) => `https://${HOST}${path}`
/** The pages as a draft's test gets them: the server's patterns of what was shown, and the exact addresses shown. */
const pagesOf = (...shown: string[]) => ({ listed: shown.map(s => browserAddressPattern(at(s), HOST)!), shown: shown.map(at) })
const allowed = (pages: ReturnType<typeof pagesOf>, path: string) => browserTrialPageAllowed(pages, at(path), HOST)

test('a masked part never authorises: what the recording\'s pattern would mix up stays apart (H1)', () => {
  // The same pattern, another page: a query value, a dotted name, a capitalised segment.
  const wp = pagesOf('/wp-admin/post.php?post=5&action=edit')
  assert.equal(allowed(wp, '/wp-admin/post.php?post=5&action=edit'), true)
  assert.equal(allowed(wp, '/wp-admin/post.php?post=5&action=trash'), false)
  assert.equal(allowed(wp, '/wp-admin/post.php?post=5&action=preview'), false)
  const php = pagesOf('/item/edit.php')
  assert.equal(allowed(php, '/item/delete.php'), false)
  assert.equal(allowed(php, '/item/view.php'), false)
  const caps = pagesOf('/Orders/Edit/5')
  assert.equal(allowed(caps, '/Orders/Edit/5'), true)
  assert.equal(allowed(caps, '/Orders/Delete/5'), false)
  assert.equal(allowed(caps, '/Orders/Close/5'), false)
  // An address too long for a pattern (it collapses to /{x}) authorises nothing but itself.
  const long = `/docs/${'a'.repeat(200)}/${'b'.repeat(200)}`
  const lp = pagesOf(long)
  assert.equal(allowed(lp, long), true)
  assert.equal(allowed(lp, `/docs/${'c'.repeat(200)}/${'d'.repeat(200)}`), false)
})

test('what rightly varies still opens: a number, an id-like token — never a word in its place', () => {
  const orders = pagesOf('/orders/88123/edit', '/items/9f8e7d6c-1111-2222-3333-444455556666', '/list?page=2&sort=new')
  assert.equal(allowed(orders, '/orders/99001/edit'), true)
  assert.equal(allowed(orders, '/items/0a1b2c3d-aaaa-bbbb-cccc-ddddeeeeffff'), true)
  assert.equal(allowed(orders, '/list?page=7&sort=new'), true)
  assert.equal(allowed(orders, '/list?page=7&sort=old'), false)
  assert.equal(allowed(orders, '/orders/new/edit'), false)
  assert.equal(allowed(orders, '/orders/88123/destroy'), false)
})

test('the address\'s spelling does not count: query order, a trailing slash, where the visit came from', () => {
  const p = pagesOf('/list?page=2&sort=new')
  assert.equal(allowed(p, '/list?sort=new&page=3'), true)
  assert.equal(allowed(p, '/list/?page=3&sort=new'), true)
  assert.equal(allowed(p, '/list?page=3&sort=new&utm_source=mail&gclid=abc'), true)
  // But a name of its own is a different page.
  assert.equal(allowed(p, '/list?page=3&sort=new&all=1'), false)
})

test('a delete or cancel word is never opened, even when the member showed it; nor another host, nor a page not listed', () => {
  const p = pagesOf('/orders/5/cancel', '/bulk-remove', '/orders')
  assert.equal(allowed(p, '/orders/5/cancel'), false)
  assert.equal(allowed(p, '/bulk-remove'), false)
  assert.equal(allowed(pagesOf('/items?op=deleteItem&id=4'), '/items?op=deleteItem&id=4'), false)
  assert.equal(browserTrialPageAllowed(p, 'https://evil.example.org/orders', HOST), false)
  assert.equal(browserTrialPageAllowed(p, 'http://op.example.com/orders', HOST), false)
  // Shown on this PC but not one of the draft's pages (another recording): not opened.
  assert.equal(browserTrialPageAllowed({ listed: [], shown: [at('/orders')] }, at('/orders'), HOST), false)
  // On the draft's list but never shown in this example on this PC: not opened.
  assert.equal(browserTrialPageAllowed({ listed: ['/orders'], shown: [] }, at('/orders'), HOST), false)
})

test('the list binds the AI\'s main frame only; the member\'s own window and a run without a list go as before', () => {
  const s: BrowserWindowState = { site, mode: 'ai', aiGateReady: true, helpers: [], aiPages: pagesOf('/orders/new') }
  assert.equal(windowNavigationAllowed(s, at('/orders/new'), true), true)
  assert.equal(windowNavigationAllowed(s, at('/orders/5/edit'), true), false)
  assert.equal(windowNavigationAllowed(s, at('/widgets/1'), false), true)
  assert.equal(windowNavigationAllowed({ ...s, mode: 'human' }, at('/orders/5/edit'), true), true)
  assert.equal(aiPageAllowed({ ...s, aiPages: null }, at('/anything')), true)
})

test('the run starts on the page shown if allowed, else the first allowed address the member showed (exact, so it opens)', () => {
  const s: BrowserWindowState = { site, mode: 'ai', aiGateReady: true, helpers: [], aiPages: pagesOf('/orders/88123/edit', '/list?page=2') }
  assert.equal(aiStartPage(s, at('/orders/99001/edit')), at('/orders/99001/edit'))
  assert.equal(aiStartPage(s, at('/settings')), at('/orders/88123/edit'))
  assert.equal(aiStartPage({ ...s, aiPages: { listed: ['/x'], shown: [] } }, at('/settings')), null)
})

test('a page kept away is told as a sign-in page of the site, or as one not shown', () => {
  assert.equal(browserTrialPageOff(at('/login?next=/orders')), 'login')
  assert.equal(browserTrialPageOff(at('/users/sign_in')), 'login')
  assert.equal(browserTrialPageOff(at('/auth/login.php')), 'login')
  assert.equal(browserTrialPageOff(at('/orders/5/delete')), 'not-shown')
})
