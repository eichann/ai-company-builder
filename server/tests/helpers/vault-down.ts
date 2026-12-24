/**
 * The vault that keeps the services' keys, unusable for a while (the KMS does not answer): every opening rejects as
 * ports/secret-cipher.ts says, sealing and everything else as before. `back()` makes it usable again.
 */
import { vi } from 'vitest'
import { KekUnavailableError } from '../../src/ports/secret-cipher'

interface Openings {
  openConnector: (...a: never[]) => Promise<unknown>
  openSigningKey: (...a: never[]) => Promise<unknown>
  reveal: (...a: never[]) => Promise<unknown>
}

export function vaultDown(vault: Openings): { back: () => void } {
  const spies = (['openConnector', 'openSigningKey', 'reveal'] as const).map(name =>
    vi.spyOn(vault, name).mockImplementation(() => Promise.reject(new KekUnavailableError('KEK_UNREACHABLE'))))
  return { back: () => { for (const s of spies) s.mockRestore() } }
}
