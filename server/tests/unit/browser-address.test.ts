/**
 * A site's address turned into the one host the card shows (shared/core/browser-address.ts), and what is warned about.
 */
import { describe, expect, it } from 'vitest'
import { browserHostOfAddress, hasOtherLetters, lookalikeBrowserHosts } from '../../../shared/core/browser-address'

describe('the host of an address', () => {
  it('is the host the browser would go to, however it was written', () => {
    for (const a of ['https://Desk.Example.com/apply?x=1#y', 'desk.example.com', ' desk.example.com/apply ', 'https://desk.example.com:443/']) expect(browserHostOfAddress(a), a).toBe('desk.example.com')
    // A Cyrillic letter that looks Latin is spelled out, and told.
    const other = browserHostOfAddress('https://d\u0435sk.example.com')
    expect(other).toMatch(/^xn--/)
    expect([hasOtherLetters(other!), hasOtherLetters('desk.example.com')]).toEqual([true, false])
  })

  it('refuses an address that names another place than it seems to, or no single site', () => {
    for (const a of ['https://desk.example.com@evil.example.net/', 'http://desk.example.com', 'javascript:alert(1)', 'https://desk.example.com:8443', '*.example.com',
      'https://*.example.com', '10.0.0.1', 'https://0x7f000001/', 'localhost', 'desk.exam\nple.com', 'evil.example.net\\@desk.example.com', '', null]) {
      expect(browserHostOfAddress(a), String(a)).toBeUndefined()
    }
  })
})

describe('which hosts could be taken for a known one', () => {
  const DESK = 'desk.aozora.com'
  const alike = (host: string, known = [DESK]) => lookalikeBrowserHosts(host, known)

  it.each([
    ['a character or two away', 'desk.aozola.com'],
    ['the known host followed by more', 'desk.aozora.com.other.net'],
    ['its name inside a longer word', 'aozora-login.net'],
    ['its name written with characters that read alike', 'a0z0ra-login.net'],
    ['another ending', 'desk.aozora.net'],
    ['its first word elsewhere', 'desk.other.net'],
  ])('%s', (_, host) => { expect(alike(host)).toEqual([DESK]) })

  it('a character away in the only name; every part run together', () => {
    expect(alike('aozola.com', ['aozora.com'])).toEqual(['aozora.com'])
    expect(alike('myumi.co.jp.other.net', ['my.umi.co.jp'])).toEqual(['my.umi.co.jp'])
  })

  it('a short name under another ending, not every word holding its letters', () => {
    expect(alike('portal.umi.net', ['portal.umi.co.jp'])).toEqual(['portal.umi.co.jp'])
    expect(alike('sumire.net', ['portal.umi.co.jp'])).toEqual([])
  })

  it('not the same host, one under it, one beside it, one sharing only a common word or a public ending, or an unlike one', () => {
    for (const h of [DESK, `new.${DESK}`, 'learning.aozora.com', 'portal.midori.org']) expect(alike(h), h).toEqual([])
    expect(alike('portal.midori.co.jp', ['portal.umi.co.jp'])).toEqual([])
  })
})
