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

it('hosts one or two characters away are look-alikes; the same host and unlike ones are not', () => {
  expect(lookalikeBrowserHosts('sign.midorl.example', ['sign.midori.example', 'sign.midorl.example', 'desk.example.com', 'sign.rnidorl.example'])).toEqual(['sign.midori.example', 'sign.rnidorl.example'])
  expect(lookalikeBrowserHosts('abc.example', ['xyz.example'])).toEqual([])
})
