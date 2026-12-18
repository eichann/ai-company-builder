/**
 * The key broker's vault over one database, with every table that holds a secret sealed under the KEK: the one list
 * the server (composition.ts) and the operator's re-wrap (cli/rotate-broker-kek.ts) share, so a rotation never
 * misses a kind of secret the server keeps (key-broker.md "Rotating the KEK").
 */
import type Database from 'better-sqlite3'
import { sqliteConnectorSecretRewrap } from '../adapters/sqlite/connectors'
import { sqliteKeyBrokerRepository } from '../adapters/sqlite/key-broker'
import { sqliteSlackSecretRewrap } from '../adapters/sqlite/slack'
import { sqliteWebhookSecretRewrap } from '../adapters/sqlite/webhooks'
import type { BrokerCipherState } from '../ports/key-broker'
import { createBrokerVault, type BrokerVault } from '../services/broker-vault'

export function brokerVaultOver(conn: Database.Database, brokerCipher: BrokerCipherState): BrokerVault {
  return createBrokerVault({
    brokerKeys: sqliteKeyBrokerRepository(conn),
    brokerCipher,
    // Webhook endpoints' signing secrets (webhooks.md), the connections' secrets and members' refresh tokens
    // (member-oauth.md) and the Slack app's secrets (slack-connector.md) are re-wrapped with the keys.
    webhookSecrets: sqliteWebhookSecretRewrap(conn),
    connectorSecrets: sqliteConnectorSecretRewrap(conn),
    slackSecrets: sqliteSlackSecretRewrap(conn),
  })
}
