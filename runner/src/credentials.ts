/**
 * A member's login, sealed at rest (AES-256-GCM). The key is derived per runner (HKDF-SHA-256) from a root secret that
 * lives only in the runner's Cloudflare secrets: ACB never holds it, so ACB's database, logs or a copy of them cannot
 * open a member's login. The runner id and the login's kind are the additional data: a sealed login moved to another
 * member's storage, or from one kind to the other, does not open.
 */
import type { RunnerCli } from '../../shared/types/cloud-runs'
import { fromBase64, fromUtf8, toBase64, utf8 } from './bytes'

export interface SealedLogin {
  v: 1
  iv: string
  data: string
  savedAt: string
  /** Estimated: the long-lived Claude token lasts a year; Codex renews its own (null). */
  expiresAt: string | null
}

const SALT = utf8('acb-runner-l1/credentials')

async function keyFor(rootBase64: string, runner: string): Promise<CryptoKey> {
  const root = fromBase64(rootBase64.trim())
  if (!root || root.length < 32) throw new Error('RUNNER_CREDENTIAL_ROOT must be at least 32 bytes of base64')
  const ikm = await crypto.subtle.importKey('raw', root, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: utf8(`runner:${runner}`) },
    ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
}

export async function sealLogin(rootBase64: string, runner: string, kind: RunnerCli, secret: string, nowMs: number, expiresAt: string | null): Promise<SealedLogin> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)))
  const key = await keyFor(rootBase64, runner)
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: utf8(`${runner}:${kind}`) }, key, utf8(secret)))
  return { v: 1, iv: toBase64(iv), data: toBase64(data), savedAt: new Date(nowMs).toISOString(), expiresAt }
}

/** null when it does not open (another runner's, another kind, a changed root, tampered). */
export async function openLogin(rootBase64: string, runner: string, kind: RunnerCli, sealed: SealedLogin): Promise<string | null> {
  const iv = fromBase64(sealed.iv)
  const data = fromBase64(sealed.data)
  if (!iv || !data) return null
  try {
    const key = await keyFor(rootBase64, runner)
    return fromUtf8(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: utf8(`${runner}:${kind}`) }, key, data)))
  } catch {
    return null
  }
}
