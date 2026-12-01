/** HMAC-SHA256 and a constant-time comparison (ports/slack.ts `HmacSigner`, ports/webhooks.ts `WebhookSigner`), with Node's crypto. */
import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import type { HmacSigner } from '../ports/slack'
import type { WebhookSigner } from '../ports/webhooks'

export const nodeHmacSigner: HmacSigner = {
  sha256Hex: (key, message) => createHmac('sha256', key).update(message, 'utf8').digest('hex'),
  same(a, b) {
    const x = Buffer.from(a, 'utf8')
    const y = Buffer.from(b, 'utf8')
    return x.length === y.length && timingSafeEqual(x, y)
  },
}

/** Standard Webhooks' HMAC: the key is the base64 of a `whsec_` secret's bytes; the signature is base64. */
export const nodeWebhookSigner: WebhookSigner = {
  sha256Base64: (keyBase64, message) => createHmac('sha256', Buffer.from(keyBase64, 'base64')).update(message, 'utf8').digest('base64'),
  same: nodeHmacSigner.same,
  newSecretKey: () => randomBytes(32).toString('base64'),
}
