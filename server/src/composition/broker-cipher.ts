/**
 * Which key-encryption key (KEK) the key broker uses (lib/config.ts BROKER_KEK_SOURCE): a file on the server, or a key
 * in AWS KMS. The one place that decides it, for the server and the operator's cli/rewrap-broker-secrets.ts.
 *
 * New secrets are wrapped by the chosen one. When the other is configured too, it only opens what it wrapped before:
 * so secrets are moved, in either direction, while the server runs.
 *
 * Anything configured by half — an unknown source, a key without its credentials, a file that is not usable — turns
 * the broker off with the reason. It never falls back to the other KEK: the operator would believe secrets are
 * under one while they go under the other.
 */
import { loadKekFile, readSecretFile } from '../adapters/kek-file'
import { isKmsKeyArn, kmsKeyWrapper, parseKmsCredentials, type KmsKeyWrapperOptions } from '../adapters/kms-key-wrapper'
import { envelopeSecretCipher, localKeyWrapper } from '../adapters/local-secret-cipher'
import { BROKER_KEK_FILE, BROKER_KEK_SOURCE, BROKER_KMS_CREDENTIALS_FILE, BROKER_KMS_KEY_ARN, DATA_DIR } from '../lib/config'
import type { BrokerCipherState } from '../ports/key-broker'
import type { KeyWrapper } from '../ports/secret-cipher'

export interface BrokerCipherSettings {
  source: string
  kekFile: string | null
  kmsKeyArn: string | null
  kmsCredentialsFile: string | null
  dataDir: string
}

type Off = Extract<BrokerCipherState, { enabled: false }>
type Loaded = { wrapper: KeyWrapper } | Off

const off = (reason: Off['reason'], detail: string): Off => ({ enabled: false, reason, detail })

function fileKek(s: BrokerCipherSettings): Loaded {
  const loaded = loadKekFile(s.kekFile, s.dataDir)
  if (!loaded.ok) return off(loaded.reason, loaded.detail)
  const wrapper = localKeyWrapper(loaded.kek)
  loaded.kek.fill(0)
  return { wrapper }
}

/** `not-configured` only when neither the key nor its credentials are there. */
function kmsKek(s: BrokerCipherSettings, make: (o: KmsKeyWrapperOptions) => KeyWrapper): Loaded {
  const file = readSecretFile('BROKER_KMS_CREDENTIALS_FILE', s.kmsCredentialsFile, s.dataDir)
  if (!s.kmsKeyArn) {
    return !file.ok && file.reason === 'not-configured'
      ? off('not-configured', 'BROKER_KMS_KEY_ARN is not set')
      : off('kek-invalid', 'BROKER_KMS_CREDENTIALS_FILE is there but BROKER_KMS_KEY_ARN is not set')
  }
  if (!isKmsKeyArn(s.kmsKeyArn)) return off('kek-invalid', 'BROKER_KMS_KEY_ARN must be the full ARN of a KMS key (arn:aws:kms:<region>:<account>:key/<id>), not an alias')
  if (!file.ok) return off(file.reason === 'not-configured' ? 'kek-invalid' : file.reason, `BROKER_KMS_KEY_ARN is set but ${file.detail}`)
  const credentials = parseKmsCredentials(file.text)
  if (!credentials) return off('kek-invalid', 'BROKER_KMS_CREDENTIALS_FILE must hold the two lines AWS_ACCESS_KEY_ID=… and AWS_SECRET_ACCESS_KEY=…')
  return { wrapper: make({ keyArn: s.kmsKeyArn, credentials }) }
}

/** `makeKms`: tests hand a fake KMS. */
export function brokerCipherFrom(s: BrokerCipherSettings, makeKms: (o: KmsKeyWrapperOptions) => KeyWrapper = kmsKeyWrapper): BrokerCipherState {
  if (s.source !== 'file' && s.source !== 'kms') return off('kek-invalid', 'BROKER_KEK_SOURCE must be file or kms')
  const file = fileKek(s)
  const kms = kmsKek(s, makeKms)
  const [current, other] = s.source === 'kms' ? [kms, file] : [file, kms]
  if (!('wrapper' in current)) {
    // Asked for by name: "nothing configured" would hide that it was.
    return s.source === 'kms' && current.reason === 'not-configured' ? off('kek-invalid', `BROKER_KEK_SOURCE is kms but ${current.detail}`) : current
  }
  if (!('wrapper' in other) && other.reason !== 'not-configured') return other
  return { enabled: true, cipher: envelopeSecretCipher(current.wrapper, 'wrapper' in other ? [other.wrapper] : []) }
}

export function brokerCipherFromEnv(): BrokerCipherState {
  return brokerCipherFrom({
    source: BROKER_KEK_SOURCE, kekFile: BROKER_KEK_FILE, kmsKeyArn: BROKER_KMS_KEY_ARN, kmsCredentialsFile: BROKER_KMS_CREDENTIALS_FILE, dataDir: DATA_DIR,
  })
}
