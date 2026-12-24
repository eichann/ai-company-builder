/**
 * A site's address as a person or an AI writes it, turned into the one host 「ブラウザ操作」 registers, and what makes that
 * host easy to mistake for another (services/browser-access-requests.ts: the card an owner / admin decides on shows the
 * host from here, never the text it came from). Knows no site.
 */
import { normalizeBrowserHost } from './browser-operation'

/**
 * The exact host of `https://host/…` or of a bare host, or undefined. Refused: another scheme, a user or a port in the
 * address (`https://known.example@other.example` names `other.example`), a wildcard, an IP address. Letters outside ASCII
 * become their `xn--` spelling, the one the browser goes to.
 */
export function browserHostOfAddress(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined
  const text = input.trim()
  // The URL parser drops tabs and newlines inside an address and reads `\` as `/`: neither is an address someone looked at.
  if (!text || text.length > 2048 || /[\s\\*]/.test(text)) return undefined
  let url: URL
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`) } catch { return undefined }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return undefined
  return normalizeBrowserHost(url.hostname)
}

/** A label written with letters outside ASCII (`xn--`): they can look exactly like Latin ones. */
export const hasOtherLetters = (host: string): boolean => host.split('.').some(label => label.startsWith('xn--'))

/** Second words of a country's endings (`co.jp`, `com.au`): the owner's name is the word before them. */
const SECOND = new Set(['co', 'ne', 'or', 'ac', 'go', 'gr', 'lg', 'ed', 'ad', 'com', 'net', 'org', 'gov', 'edu'])

/** The word that names a host's service (`cybozu` of `acme.cybozu.com`) and the address from there. */
function serviceOf(host: string): { name: string; place: string } {
  const labels = host.split('.')
  const country = labels.length > 2 && labels[labels.length - 1].length === 2 && SECOND.has(labels[labels.length - 2])
  const at = Math.max(0, labels.length - (country ? 3 : 2))
  return { name: fold(labels[at]), place: labels.slice(at).join('.') }
}
/** Characters read as one another, made one. */
const fold = (s: string) => s.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/0/g, 'o').replace(/[1i]/g, 'l')
const letters = (s: string) => [...s].sort().join('')

/**
 * The hosts of `known` whose service `host` could be taken for. Only the services' names are compared: many services put
 * the customer's name first (`acme.` everywhere), and a mark on every card is one nobody reads. So an address that borrows
 * only the company's own name is not marked: **none found says nothing about the host being the right one.**
 */
export function lookalikeBrowserHosts(host: string, known: readonly string[]): string[] {
  const own = serviceOf(host)
  return known.filter(k => {
    const { name, place } = serviceOf(k)
    if (own.place === place) return false
    return `.${host}`.replace(/-/g, '.').includes(`.${place.replace(/-/g, '.')}.`) // the real address, followed by more
      || own.name.split('-').includes(name)
      || (name.length >= 5 && own.name.includes(name)) // shorter ones are inside too many words (`line`, `online`)
      || distance(own.name, name) <= Math.floor(Math.min(own.name.length, name.length) / 5)
      || letters(own.name) === letters(name)
  })
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}
