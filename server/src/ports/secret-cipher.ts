/**
 * Encryption of the secrets the key broker stores (API keys), as envelope
 * encryption (docs: .claude/rules/key-broker.md):
 *
 * - every secret gets its own random data key; the value is encrypted with it
 *   (AES-256-GCM);
 * - the data key is wrapped by the key-encryption key (KEK) and stored next to
 *   the ciphertext, with the id of the KEK that wrapped it.
 *
 * The KEK is a file on the server (adapters/local-secret-cipher.ts) or a key in
 * a KMS (adapters/kms-key-wrapper.ts); only the `KeyWrapper` differs. Moving
 * between them, `rewrap` re-wraps each data key under the new KEK — the
 * ciphertext is never re-encrypted and nothing is registered again.
 *
 * `context` is bound to both layers (GCM additional data / KMS encryption
 * context): a sealed secret copied to another company or key row does not open.
 * Async because a KMS call is.
 */
export interface SealedSecret {
  /** Envelope format; `env1` = AES-256-GCM value, data key wrapped by `kekId`. */
  scheme: string
  /** base64url */
  ciphertext: string
  /** base64url, 96 bits */
  nonce: string
  /** base64url, 128-bit GCM tag */
  tag: string
  /** The data key as wrapped by the KEK (opaque to callers). */
  wrappedKey: string
  /** Which KEK wrapped it (`local:<fingerprint>` or `kms:<key id>`). */
  kekId: string
}

export type SecretContext = Record<string, string>

export interface SecretCipher {
  /** The id of the KEK new secrets are wrapped with. */
  readonly kekId: string
  seal(plaintext: string, context: SecretContext): Promise<SealedSecret>
  /** Fails (rejects) on another context, another KEK or any tampering. */
  open(sealed: SealedSecret, context: SecretContext): Promise<string>
  /** The same ciphertext with its data key re-wrapped under the current KEK. */
  rewrap(sealed: SealedSecret, context: SecretContext): Promise<SealedSecret>
}

/**
 * The key-encryption key: wraps and unwraps data keys. The local adapter holds
 * a 256-bit key from a file; the KMS adapter calls Encrypt / Decrypt.
 * Rejects with `KekUnavailableError` when the KEK itself cannot be used now, and
 * with any other error when this wrapped key is not one it opens (tampered,
 * another context, another KEK).
 */
export interface KeyWrapper {
  readonly kekId: string
  wrap(dataKey: Uint8Array, context: SecretContext): Promise<string>
  unwrap(wrapped: string, context: SecretContext): Promise<Uint8Array>
}

/**
 * The KEK cannot be used now, so nothing sealed under it opens: `KEK_UNREACHABLE` (no answer in time, busy: try
 * again later) or `KEK_REFUSED` (stopped, no permission, wrong credentials: the operator must act). Holds the code
 * alone, never what the KMS said (its messages name the account and the key).
 */
export class KekUnavailableError extends Error {
  constructor(readonly code: 'KEK_UNREACHABLE' | 'KEK_REFUSED') {
    super('The key-encryption key cannot be used now')
    this.name = 'KekUnavailableError'
  }
}

/** Why nothing was sent: the key it needed could not be opened, the vault not being usable now. */
export const VAULT_UNAVAILABLE = 'vault-unavailable' as const

/**
 * What `opening` opens, or that the vault cannot be used now; any other failure rejects as before. Only ever around the
 * opening, never around a send: that is what makes "nothing was sent" true.
 */
export async function openedNow<T>(opening: Promise<T>): Promise<{ value: T } | { stop: typeof VAULT_UNAVAILABLE }> {
  try {
    return { value: await opening }
  } catch (err) {
    if (err instanceof KekUnavailableError) return { stop: VAULT_UNAVAILABLE }
    throw err
  }
}
