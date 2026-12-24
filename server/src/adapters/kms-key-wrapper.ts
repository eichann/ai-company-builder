/**
 * The KEK as a symmetric key in AWS KMS (ports/secret-cipher.ts `KeyWrapper`): each data key is wrapped by Encrypt and
 * unwrapped by Decrypt, with the secret's context as the encryption context, so the key itself never reaches this
 * server and every use is in the account's CloudTrail.
 *
 * - The KMS is asked every time and nothing unwrapped is kept: a key stopped there stops opening here as soon as
 *   the KMS says so.
 * - The key is named by its full ARN, and Decrypt names it too, so another key never answers for it. No alias: an
 *   alias can be pointed at another key, and rows would then name a KEK that did not wrap them.
 * - Region, address and access key are given here. The SDK's own search (environment, ~/.aws, instance metadata)
 *   is never used: it could pick up another account's.
 * - A failure leaves as `KekUnavailableError` with a code, or a plain error for a wrapped key that does not open.
 *   What the SDK threw is dropped: its messages name the account, the user and the key.
 */
import { DecryptCommand, EncryptCommand, KMSClient } from '@aws-sdk/client-kms'
import { KekUnavailableError, type KeyWrapper } from '../ports/secret-cipher'

const KEY_ARN_RE = /^arn:aws:kms:([a-z]{2}(?:-[a-z]+)+-\d{1,2}):\d{12}:key\/((?:mrk-)?[0-9a-f-]{32,36})$/
const WRAPPED_RE = /^k1\.([A-Za-z0-9_-]+)$/
const DATA_KEY_BYTES = 32

/** One try's limits, and the whole call's (two tries): a member's request waits for this. */
const CONNECT_MS = 1_000
const TRY_MS = 2_000
const CALL_MS = 5_000

export interface KmsCredentials {
  accessKeyId: string
  secretAccessKey: string
}

export interface KmsKeyWrapperOptions {
  /** The key's full ARN (`isKmsKeyArn`). */
  keyArn: string
  credentials: KmsCredentials
  /** Tests only: a fake KMS on this machine. */
  endpoint?: string
}

export function isKmsKeyArn(value: string): boolean {
  return KEY_ARN_RE.test(value)
}

/** The credentials file's text: `AWS_ACCESS_KEY_ID=…` and `AWS_SECRET_ACCESS_KEY=…`, one per line, nothing else but `#` lines. */
export function parseKmsCredentials(text: string): KmsCredentials | null {
  const values = new Map<string, string>()
  for (const line of text.split('\n').map(l => l.trim())) {
    if (!line || line.startsWith('#')) continue
    const m = /^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY)=(\S+)$/.exec(line)
    if (!m || values.has(m[1])) return null
    values.set(m[1], m[2])
  }
  const accessKeyId = values.get('AWS_ACCESS_KEY_ID') ?? ''
  const secretAccessKey = values.get('AWS_SECRET_ACCESS_KEY') ?? ''
  return /^AKIA[A-Z0-9]{12,124}$/.test(accessKeyId) && /^[A-Za-z0-9/+=]{40}$/.test(secretAccessKey) ? { accessKeyId, secretAccessKey } : null
}

/** The KMS could not be used, or it answered that this wrapped key is not one it opens. Never the SDK's own error. */
function failure(err: unknown): Error {
  const { name = '', $metadata } = (err ?? {}) as { name?: string; $metadata?: { httpStatusCode?: number } }
  if (name === 'InvalidCiphertextException' || name === 'IncorrectKeyException') return new Error('kmsKeyWrapper: this wrapped key does not open')
  const status = $metadata?.httpStatusCode ?? 0
  const busy = status === 429 || /Throttl|LimitExceeded|TooManyRequests/.test(name)
  return new KekUnavailableError(status >= 400 && status < 500 && !busy ? 'KEK_REFUSED' : 'KEK_UNREACHABLE')
}

export function kmsKeyWrapper({ keyArn, credentials, endpoint }: KmsKeyWrapperOptions): KeyWrapper {
  const arn = KEY_ARN_RE.exec(keyArn)
  if (!arn) throw new Error('kmsKeyWrapper: not the full ARN of a KMS key')
  const [, region, keyId] = arn
  const client = new KMSClient({
    region,
    endpoint: endpoint ?? `https://kms.${region}.amazonaws.com`,
    // A copy: the SDK writes a mark into the object it is given.
    credentials: { ...credentials },
    maxAttempts: 2,
    requestHandler: { connectionTimeout: CONNECT_MS, requestTimeout: TRY_MS, throwOnRequestTimeout: true },
  })
  const limit = () => ({ abortSignal: AbortSignal.timeout(CALL_MS) })

  return {
    kekId: `kms:${keyId}`,

    async wrap(dataKey, context) {
      const answer = await client.send(new EncryptCommand({ KeyId: keyArn, Plaintext: dataKey, EncryptionContext: context }), limit())
        .catch((err: unknown) => { throw failure(err) })
      if (!answer.CiphertextBlob?.length) throw new KekUnavailableError('KEK_UNREACHABLE')
      return `k1.${Buffer.from(answer.CiphertextBlob).toString('base64url')}`
    },

    async unwrap(wrapped, context) {
      const blob = WRAPPED_RE.exec(wrapped)?.[1]
      if (!blob) throw new Error('kmsKeyWrapper: unsupported wrapped key')
      const answer = await client.send(new DecryptCommand({ KeyId: keyArn, CiphertextBlob: Buffer.from(blob, 'base64url'), EncryptionContext: context }), limit())
        .catch((err: unknown) => { throw failure(err) })
      if (answer.Plaintext?.length !== DATA_KEY_BYTES) throw new Error('kmsKeyWrapper: unsupported wrapped key')
      return answer.Plaintext
    },
  }
}
