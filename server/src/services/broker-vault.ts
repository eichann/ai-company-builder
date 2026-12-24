/**
 * The key broker's vault: the one place that seals and opens the stored API
 * keys (.claude/rules/key-broker.md).
 *
 * - `seal` is used when an admin registers or replaces a key; the value goes
 *   straight into the cipher and is never kept, returned or logged.
 * - `reveal` is for the relay (K4) only — after it has validated a token —
 *   and is reached by no route. Nothing that answers an HTTP request returns
 *   its result.
 * - `rewrapAll` moves every data key to the current key-encryption key (a new
 *   KEK file, a KMS, or back) without touching the ciphertext; `checkAll` says
 *   whether everything stored really opens under it.
 *
 * Without a KEK (none configured, or not usable: composition/broker-cipher.ts) the broker is off: the
 * server runs, `status()` says why, and sealing / revealing refuse.
 */
import type { BrokerCipherState, BrokerKeyRepository, BrokerStatusReason } from '../ports/key-broker'
import { KekUnavailableError, type SealedSecret, type SecretContext } from '../ports/secret-cipher'
import { openSealed, sealOpened, type OpenedSecret } from '../ports/opened-secret'
import type { ConnectorProvider, ConnectorSecretRewrap } from '../ports/connectors'
import type { SlackAppSecret, SlackSecretRewrap } from '../ports/slack'
import type { WebhookSecretRewrap } from '../ports/webhooks'

export interface BrokerVaultDeps {
  brokerKeys: BrokerKeyRepository
  brokerCipher: BrokerCipherState
  /** Webhook endpoints' signing secrets (webhooks.md), re-wrapped with the keys by `rewrapAll`. */
  webhookSecrets?: WebhookSecretRewrap
  /** The Google client secret and members' refresh tokens (member-oauth.md), re-wrapped with the keys. */
  connectorSecrets?: ConnectorSecretRewrap
  /** The Slack app's secrets (slack-connector.md), re-wrapped with the keys. */
  slackSecrets?: SlackSecretRewrap
}

export class BrokerDisabledError extends Error {
  constructor() {
    super('The key broker is off (no key-encryption key)')
    this.name = 'BrokerDisabledError'
  }
}

/** What a sealed key is bound to: copied to another company or row, it does not open. */
export function brokerSecretContext(companyId: string, keyId: string): SecretContext {
  return { purpose: 'acb-broker-key', companyId, keyId }
}

/** A connector secret's binding: what it is, whose company, which row. */
export interface ConnectorSecretContext {
  /** A member's refresh token: `acb-<provider>-grant` (member-oauth.ts `grantSealContext`). */
  purpose: 'acb-google-client' | `acb-${ConnectorProvider}-grant` | 'acb-oauth-pending'
    /** The company's Slack app: client secret, signing secret, bot token (slack-connector.md). */
    | 'acb-slack-app'
    /** A webhook endpoint's signing secret (webhooks.md): the row is the endpoint's id. */
    | 'acb-webhook-endpoint'
  companyId: string
  /** The row: `google-client`, the grant id, the state hash. */
  id: string
}

/** Where a member's refresh token is sealed: per provider, bound to the company and the grant. */
export function grantSealContext(provider: ConnectorProvider, companyId: string, grantId: string): ConnectorSecretContext {
  return { purpose: `acb-${provider}-grant`, companyId, id: grantId }
}

/** Where a Slack app secret is sealed: bound to the company and the secret's name. */
export function slackAppSealContext(companyId: string, which: SlackAppSecret): ConnectorSecretContext {
  return { purpose: 'acb-slack-app', companyId, id: which }
}

/** Where a webhook endpoint's signing secret is sealed (webhooks.md): bound to the company and the endpoint. */
export function webhookSealContext(companyId: string, endpointId: string): ConnectorSecretContext & SigningKeyContext {
  return { purpose: 'acb-webhook-endpoint', companyId, id: endpointId }
}

/** Where the company's Google client secret is sealed. */
export function googleClientSealContext(companyId: string): ConnectorSecretContext {
  return { purpose: 'acb-google-client', companyId, id: 'google-client' }
}

/** Keys that never leave the server (signatures checked here; a PKCE verifier, ACB's own random value). */
export type SigningKeyContext =
  | { purpose: 'acb-webhook-endpoint'; companyId: string; id: string }
  | { purpose: 'acb-oauth-pending'; companyId: string; id: string }
  | { purpose: 'acb-slack-app'; companyId: string; id: 'signing-secret' }

function isSigningKey(c: ConnectorSecretContext): boolean {
  return c.purpose === 'acb-webhook-endpoint' || c.purpose === 'acb-oauth-pending' || (c.purpose === 'acb-slack-app' && c.id === 'signing-secret')
}

function connectorSecretContext(c: ConnectorSecretContext): SecretContext {
  return { purpose: c.purpose, companyId: c.companyId, keyId: c.id }
}

export function createBrokerVault(deps: BrokerVaultDeps) {
  const { brokerKeys, brokerCipher } = deps

  function cipher() {
    if (!brokerCipher.enabled) throw new BrokerDisabledError()
    return brokerCipher.cipher
  }

  /**
   * Everything the server keeps sealed under the KEK, each with the binding it was sealed under and the write that
   * replaces it only while it is unchanged: the broker's keys, webhook signing secrets (current and previous), the
   * Google client secret, members' refresh tokens and the Slack app's secrets. Left out: a sign-in started in the
   * last 10 minutes (`oauth_pending`, single use: it fails and the member presses 「… で許可」 again).
   * Each kind is read when its turn comes, not all at the start.
   */
  function* everySealed(): Generator<{ sealed: SealedSecret; context: SecretContext; save: (next: SealedSecret) => boolean }> {
    for (const { companyId, keyId, sealed } of brokerKeys.allSealed()) {
      yield { sealed, context: brokerSecretContext(companyId, keyId), save: next => brokerKeys.rewrap(companyId, keyId, sealed, next.wrappedKey, next.kekId) }
    }
    for (const s of deps.webhookSecrets?.all() ?? []) {
      yield {
        sealed: s.sealed, context: connectorSecretContext(webhookSealContext(s.companyId, s.endpointId)),
        save: next => deps.webhookSecrets!.save(s.companyId, s.endpointId, s.which, s.sealed, next),
      }
    }
    for (const s of deps.connectorSecrets?.all() ?? []) {
      yield {
        sealed: s.sealed,
        context: connectorSecretContext(s.kind === 'google-client' ? googleClientSealContext(s.companyId) : grantSealContext(s.provider, s.companyId, s.grantId)),
        save: next => deps.connectorSecrets!.save(s, next),
      }
    }
    for (const s of deps.slackSecrets?.all() ?? []) {
      yield { sealed: s.sealed, context: connectorSecretContext(slackAppSealContext(s.companyId, s.which)), save: next => deps.slackSecrets!.save(s, next) }
    }
  }

  return {
    /** On, with the KEK's one-way id; or off, with why (`detail` is for the operator's log). */
    status(): { enabled: true; kekId: string } | { enabled: false; reason: BrokerStatusReason; detail: string } {
      return brokerCipher.enabled
        ? { enabled: true, kekId: brokerCipher.cipher.kekId }
        : { enabled: false, reason: brokerCipher.reason, detail: brokerCipher.detail }
    },

    /** Encrypt a key value for the row `keyId` (not yet written). */
    async seal(companyId: string, keyId: string, secret: string): Promise<SealedSecret> {
      return cipher().seal(secret, brokerSecretContext(companyId, keyId))
    },

    /**
     * The plain value of a stored key, for the relay (K4) to put into the
     * upstream request. null when the key no longer exists. Callers must have
     * validated a token and the key's status; never return or log the result.
     */
    async reveal(companyId: string, keyId: string): Promise<OpenedSecret | null> {
      const sealed = brokerKeys.sealed(companyId, keyId)
      if (!sealed) return null
      return openSealed(cipher(), sealed, brokerSecretContext(companyId, keyId))
    },

    /**
     * Connector secrets (google-connector.md): the Google client secret, a
     * member's refresh token, a pending PKCE verifier — sealed under their own
     * purpose and bound to the company and the row, like a key.
     */
    async sealConnector(context: ConnectorSecretContext, secret: OpenedSecret | string): Promise<SealedSecret> {
      return sealOpened(cipher(), secret, connectorSecretContext(context))
    },

    /**
     * Opens a connector credential that is sent to the service (a client secret, a refresh token, the Slack bot
     * token): it goes into a request only through ports/opened-secret.ts, which writes down where.
     */
    async openConnector(context: ConnectorSecretContext, sealed: SealedSecret): Promise<OpenedSecret> {
      if (isSigningKey(context)) throw new TypeError('a signing key is opened with openSigningKey')
      return openSealed(cipher(), sealed, connectorSecretContext(context))
    },

    /**
     * Opens a key that is never sent anywhere — a webhook endpoint's signing secret, the Slack app's signing
     * secret, a pending sign-in's PKCE verifier — as text, for an HMAC or the verifier. Any other purpose is refused.
     */
    async openSigningKey(context: SigningKeyContext, sealed: SealedSecret): Promise<string> {
      if (!isSigningKey(context)) throw new TypeError('only a signing key or a PKCE verifier is opened as text')
      return cipher().open(sealed, connectorSecretContext(context))
    },

    /**
     * Whether the current KEK can be used now: wraps and unwraps a data key of nothing. Rejects with
     * `KekUnavailableError` otherwise (a KMS that does not answer, or refuses).
     */
    async probe(): Promise<void> {
      const context = { purpose: 'acb-kek-probe', companyId: 'none', keyId: 'none' }
      await cipher().open(await cipher().seal('probe', context), context)
    },

    /**
     * Re-wrap every data key not yet under the current KEK (rotation, moving to
     * a KMS or back). Secrets whose KEK is not loaded, and rows changed while it
     * ran, are counted as failed and left as they are (run it again). Each row
     * is moved in one write, so a stop halfway leaves every secret whole. Once a
     * KEK cannot be used the rest is counted as failed without asking again.
     * The operator's commands: cli/rewrap-broker-secrets.ts, cli/rotate-broker-kek.ts.
     */
    async rewrapAll(): Promise<{ rewrapped: number; current: number; failed: number }> {
      const c = cipher()
      const count = { rewrapped: 0, current: 0, failed: 0 }
      let kekGone = false
      for (const s of everySealed()) {
        if (s.sealed.kekId === c.kekId) { count.current++; continue }
        if (kekGone) { count.failed++; continue }
        try {
          // Not saved: the row changed meanwhile. Its newer value stays; it may still be under the previous KEK.
          if (s.save(await c.rewrap(s.sealed, s.context))) count.rewrapped++
          else count.failed++
        } catch (err) {
          count.failed++
          kekGone = err instanceof KekUnavailableError
        }
      }
      return count
    },

    /**
     * Opens everything stored, to count it: `current` under the current KEK, `other` under another one that is
     * loaded, `unopened` not at all. Only `other` and `unopened` both 0 mean the other KEK is no longer needed.
     * The values are dropped at once.
     */
    async checkAll(): Promise<{ current: number; other: number; unopened: number }> {
      const c = cipher()
      const count = { current: 0, other: 0, unopened: 0 }
      let kekGone = false
      for (const s of everySealed()) {
        if (kekGone) { count.unopened++; continue }
        try {
          await c.open(s.sealed, s.context)
          count[s.sealed.kekId === c.kekId ? 'current' : 'other']++
        } catch (err) {
          count.unopened++
          kekGone = err instanceof KekUnavailableError
        }
      }
      return count
    },
  }
}

export type BrokerVault = ReturnType<typeof createBrokerVault>
