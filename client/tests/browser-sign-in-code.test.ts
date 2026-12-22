// The snapshot's sign-in check (client/shared/browser-browse-script.ts, `browserPageAsksSignIn`): a page asking for a
// one-time code stops the operator before its screen is taken, as a password page does — and an ordinary form with a
// card's security code, an order number or an id that happens to contain "2fa" does not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_ONE_TIME_CODE_WORDS, BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'

/** The snapshot's `signIn` for a page body (jsdom has no layout: an element is visible unless it is `hidden`). */
function asksSignIn(body: string): boolean {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: 'https://shop.example.test/' })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getBoundingClientRect(): unknown } }; eval(s: string): unknown }
  w.Element.prototype.getClientRects = function (this: { closest(s: string): unknown }) { return this.closest('[hidden]') ? [] : [{ x: 0, y: 0, width: 10, height: 10 }] }
  const answer = w.eval(BROWSER_SNAPSHOT_SCRIPT)
  return (JSON.parse(String(answer)) as { signIn?: boolean }).signIn === true
}

test('a visible one-time-code field is a sign-in page: marked as one, or a numeric field named or labelled as a code', () => {
  for (const body of [
    '<input autocomplete="one-time-code">',
    '<label>認証コード<input inputmode="numeric"></label>',
    '<input type="tel" name="otp">',
    '<input type="text" placeholder="確認コード（6桁）" pattern="\\d{6}" maxlength="6">',
    '<input type="number" aria-label="Verification code">',
    '<input type="text" inputmode="numeric" name="mfa_code">',
  ]) assert.equal(asksSignIn(body), true, body)
})

test('an ordinary form is not: a card\'s security code, an order\'s confirmation code, a generated id, a hidden sign-in dialog', () => {
  for (const body of [
    '<label>セキュリティコード<input type="tel" maxlength="4"></label>',
    '<label>予約の確認コード<input type="text" maxlength="8"></label>',
    '<input type="number" id="input-2fa9c" name="amount">',
    '<input type="number" name="one-time-donation">',
    '<input type="text" name="postal" inputmode="numeric" placeholder="郵便番号">',
    '<div hidden><input autocomplete="one-time-code"></div>',
  ]) assert.equal(asksSignIn(body), false, body)
})

test('the words: a code field\'s, never a card\'s security code or a word inside another', () => {
  assert.ok(BROWSER_ONE_TIME_CODE_WORDS.test('ワンタイムパスワード'))
  for (const word of ['セキュリティコード', 'r2fa1', 'hotpink', 'oneTimeDonation']) assert.equal(BROWSER_ONE_TIME_CODE_WORDS.test(word), false, word)
})
