/** The one place that turns "the vault cannot be used now" into an answer (ports/secret-cipher.ts `openedNow`). */
import { describe, expect, it } from 'vitest'
import { KekUnavailableError, openedNow } from '../../src/ports/secret-cipher'

describe('openedNow', () => {
  it('only the vault not being usable is a stop; a secret that does not open, or any other failure, stays a failure', async () => {
    expect(await openedNow(Promise.resolve('key'))).toEqual({ value: 'key' })
    for (const code of ['KEK_UNREACHABLE', 'KEK_REFUSED'] as const) {
      expect(await openedNow(Promise.reject(new KekUnavailableError(code))), code).toEqual({ stop: 'vault-unavailable' })
    }
    await expect(openedNow(Promise.reject(new Error('unsupported state or unable to authenticate data')))).rejects.toThrow(/authenticate/)
  })
})
