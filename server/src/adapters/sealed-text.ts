/**
 * ports/sealed-text.ts under AES-256-GCM, with a key derived from the server's secret for one purpose; a random start
 * on every seal, so two cursors cannot be told equal; the context as the additional data.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto'
import type { TextSealer } from '../ports/sealed-text'

const IV = 12
const TAG = 16

export function createTextSealer(secret: string, purpose: string): TextSealer {
  const key = Buffer.from(hkdfSync('sha256', secret, 'acb-sealed-text', purpose, 32))
  return {
    seal(plain, context) {
      const iv = randomBytes(IV)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(Buffer.from(context, 'utf8'))
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
    },
    open(sealed, context) {
      if (!/^[A-Za-z0-9_-]{38,200}$/.test(sealed)) return null
      const all = Buffer.from(sealed, 'base64url')
      if (all.length <= IV + TAG) return null
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, all.subarray(0, IV))
        decipher.setAAD(Buffer.from(context, 'utf8'))
        decipher.setAuthTag(all.subarray(IV, IV + TAG))
        return Buffer.concat([decipher.update(all.subarray(IV + TAG)), decipher.final()]).toString('utf8')
      } catch {
        return null
      }
    },
  }
}
