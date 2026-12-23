/** Bytes and hashes with WebCrypto only (the same in a Worker, a Durable Object and Node 20+). */

/** Bytes WebCrypto takes (never a shared buffer). */
export type Bytes = Uint8Array<ArrayBuffer>

const enc = new TextEncoder()
const dec = new TextDecoder()

export const utf8 = (s: string): Bytes => enc.encode(s) as Bytes
export const fromUtf8 = (b: Uint8Array): string => dec.decode(b)

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** null when not base64 (or base64url). */
export function fromBase64(text: string): Bytes | null {
  const t = text.replace(/-/g, '+').replace(/_/g, '/')
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t)) return null
  try {
    const s = atob(t.padEnd(Math.ceil(t.length / 4) * 4, '='))
    const out = new Uint8Array(new ArrayBuffer(s.length))
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

export const toBase64Url = (bytes: Uint8Array): string => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export async function sha256Hex(data: Bytes | string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', typeof data === 'string' ? utf8(data) : data)
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/** Equal without telling by timing where two strings differ (both hashed first). */
export async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256Hex(a), sha256Hex(b)])
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i)
  return diff === 0
}
