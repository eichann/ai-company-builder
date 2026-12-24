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

/** The hosts of `known` that differ from `host` by one or two characters (added, missing or another one). */
export function lookalikeBrowserHosts(host: string, known: readonly string[]): string[] {
  return known.filter(k => k !== host && Math.abs(k.length - host.length) <= 2 && distance(k, host) <= 2)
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
