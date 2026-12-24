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
  it.each([
    ['a character away', 'desk.aozola.com', 'desk.aozora.com'],
    ['two characters away in a long name', 'aozorabunco.com', 'aozorabunka.com'],
    ['two characters swapped', 'aozroa.com', 'aozora.com'],
    ['a short name in characters that read alike', 'um1.com', 'umi.com'],
    ['the real address followed by more', 'desk.aozora.com.other.net', 'desk.aozora.com'],
    ['the real address run into the next word', 'desk.aozora.com-login.net', 'desk.aozora.com'],
    ['a name inside a longer word', 'myaozora.net', 'desk.aozora.com'],
    ['a short name as one word of it', 'umi-login.net', 'umi.co.jp'],
    ['another ending', 'desk.aozora.net', 'desk.aozora.com'],
    ['another ending, of a country', 'portal.umi.net', 'portal.umi.co.jp'],
  ])('%s', (_, host, known) => { expect(lookalikeBrowserHosts(host, [known, 'desk.unrelated.test'])).toEqual([known]) })

  it('none of the services one company commonly uses, for any other of them', () => {
    const used = ['acme.co.jp', 'acme.cybozu.com', 'acme.slack.com', 'acme.backlog.jp', 'console.aws.amazon.com', 'console.cloud.google.com', 'calendar.google.com',
      'calendar.example.jp', 'x.com', 'netflix.com', 'dropbox.com', 'line.me', 'shop.online.jp', 'github.com', 'gitlab.com', 'portal.midori.co.jp']
    for (const h of used) expect(lookalikeBrowserHosts(h, used), h).toEqual([])
  })
})
