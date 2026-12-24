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

/** Labels that name no one (part of a public ending, or a common service word): sharing one tells nothing. */
const NAMELESS = new Set([
  'co', 'ne', 'or', 'ac', 'go', 'gr', 'lg', 'ed', 'ad', 'com', 'net', 'org', 'gov', 'edu',
  'www', 'web', 'app', 'apps', 'api', 'my', 'id', 'login', 'portal', 'mail', 'support', 'cloud', 'admin', 'account', 'accounts', 'secure', 'online',
])
/** Characters read as one another, made one. */
const fold = (s: string) => s.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/0/g, 'o').replace(/[1i]/g, 'l')
const run = (s: string) => fold(s).replace(/[.-]/g, '')

/**
 * The hosts of `known` that `host` could be taken for: one or two characters away, or carrying the other's name somewhere
 * its owner's address does not have it (followed by more, inside a longer word, under another ending). A host under the known
 * one, or beside it at the same owner's address, is not marked for that name. **None found says nothing about the host being
 * the right one.**
 */
export function lookalikeBrowserHosts(host: string, known: readonly string[]): string[] {
  return known.filter(k => k !== host && !host.endsWith(`.${k}`)
    && ((Math.abs(k.length - host.length) <= 2 && distance(k, host) <= 2) || run(host).includes(run(k)) || carriesName(host, k)))
}

function carriesName(host: string, known: string): boolean {
  const labels = known.split('.')
  return labels.slice(0, -1).some((name, i) => {
    if (NAMELESS.has(name)) return false
    const place = labels.slice(i).join('.')
    // `portal.example.com` beside `desk.example.com`: the name stands where its owner has it.
    if (host === place || host.endsWith(`.${place}`)) return false
    return name.length >= 4 ? run(host).includes(run(name)) : host.split('.').some(l => l.split('-').some(w => fold(w) === fold(name)))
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
