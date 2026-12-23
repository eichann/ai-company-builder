/**
 * The key broker's vault on a real SQLite schema (services/broker-vault.ts +
 * adapters/sqlite/key-broker.ts): the database never holds a key in plain
 * text, a row copied to another company does not open, the listing the admin
 * API is built from carries no sealed secret, moving to a new KEK keeps every
 * key readable, and without a KEK the broker refuses instead of storing.
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteKeyBrokerRepository } from '../../src/adapters/sqlite/key-broker'
import { localSecretCipher } from '../../src/adapters/local-secret-cipher'
import { sqliteWebhookSecretRewrap } from '../../src/adapters/sqlite/webhooks'
import { sqliteConnectorSecretRewrap } from '../../src/adapters/sqlite/connectors'
import { sqliteSlackSecretRewrap } from '../../src/adapters/sqlite/slack'
import { brokerVaultOver } from '../../src/composition/broker-vault'
import {
  BrokerDisabledError, createBrokerVault, googleClientSealContext, grantSealContext, slackAppSealContext,
} from '../../src/services/broker-vault'
import type { BrokerKeyRow } from '../../src/ports/key-broker'
import { textOf } from '../helpers/opened-secret'

const FAKE_KEY = 'fake-test-key-NOT-REAL-vault-0123456789'

function world(kek = randomBytes(32)) {
  const conn = new Database(':memory:')
  initDatabase(conn)
  const at = new Date().toISOString()
  for (const id of ['c1', 'c2']) {
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, id, id, 'u', at, at)
  }
  const brokerKeys = sqliteKeyBrokerRepository(conn)
  const vault = createBrokerVault({ brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(kek) } })
  return { conn, brokerKeys, vault, kek, at }
}

function row(companyId: string, id: string, at: string, kekId: string): BrokerKeyRow {
  return {
    id, companyId, scope: 'company', ownerUserId: null, service: 'gemini', displayName: 'Gemini', last4: FAKE_KEY.slice(-4),
    destinations: '{"hosts":["generativelanguage.googleapis.com"],"pathPrefixes":[],"models":[]}',
    audience: '{"everyone":true,"departmentIds":[],"addUserIds":[],"removeUserIds":[]}', caps: '{}',
    allowPrivateContent: false, status: 'active', kekId, createdAt: at, createdBy: 'u', updatedAt: at, updatedBy: 'u', secretUpdatedAt: at,
  }
}

async function store(w: ReturnType<typeof world>, companyId: string, keyId: string) {
  const sealed = await w.vault.seal(companyId, keyId, FAKE_KEY)
  w.brokerKeys.insert(row(companyId, keyId, w.at, sealed.kekId), sealed, { id: `h-${keyId}`, changedAt: w.at, changedBy: 'u', keyId, action: 'create', change: '{}' })
}

describe('the broker vault', () => {
  it('stores keys sealed: no table holds the value, the listing has no secret, the relay can reveal it', async () => {
    const w = world()
    await store(w, 'c1', 'k1')
    const dump = (w.conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
      .map(t => JSON.stringify(w.conn.prepare(`SELECT * FROM "${t.name}"`).all())).join('\n')
    expect(dump).not.toContain('NOT-REAL')
    const listed = JSON.stringify(w.brokerKeys.list('c1'))
    expect(listed).not.toMatch(/ciphertext|wrapped|nonce/)
    expect(textOf(await w.vault.reveal('c1', 'k1'))).toBe(FAKE_KEY)
    expect(textOf(await w.vault.reveal('c1', 'missing'))).toBeNull()
  })

  it('a sealed row copied into another company does not open there', async () => {
    const w = world()
    await store(w, 'c1', 'k1')
    const sealed = w.brokerKeys.sealed('c1', 'k1')!
    w.brokerKeys.insert(row('c2', 'k1-copy', w.at, sealed.kekId), sealed, { id: 'h-copy', changedAt: w.at, changedBy: 'u', keyId: 'k1-copy', action: 'create', change: '{}' })
    await expect(w.vault.reveal('c2', 'k1-copy')).rejects.toThrow()
  })

  it('a new KEK: rewrapAll keeps every key readable without the old KEK, ciphertext unchanged', async () => {
    const w = world()
    await store(w, 'c1', 'k1')
    await store(w, 'c2', 'k2')
    const before = w.brokerKeys.sealed('c1', 'k1')!
    const newKek = randomBytes(32)
    const rotating = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(newKek, [w.kek]) } })
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 2, current: 0, failed: 0 })
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 0, current: 2, failed: 0 })
    const after = w.brokerKeys.sealed('c1', 'k1')!
    expect(after.ciphertext).toBe(before.ciphertext)
    expect(w.brokerKeys.find('c1', 'k1')!.kekId).toBe(after.kekId)
    const onlyNew = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(newKek) } })
    expect(textOf(await onlyNew.reveal('c1', 'k1'))).toBe(FAKE_KEY)
    expect(textOf(await onlyNew.reveal('c2', 'k2'))).toBe(FAKE_KEY)
  })

  it('a key replaced while the re-wrap ran keeps its new secret, and the re-wrap says it failed', async () => {
    const w = world()
    await store(w, 'c1', 'k1')
    const replacement = await w.vault.seal('c1', 'k1', 'fake-replacement-NOT-REAL-000000')
    // The admin replaces the key between the read and the write of the re-wrap.
    const racing = { ...w.brokerKeys, allSealed: () => {
      const items = w.brokerKeys.allSealed()
      w.brokerKeys.replaceSecret('c1', 'k1', replacement, 'REAL', w.at, 'u', { id: 'h-r', changedAt: w.at, changedBy: 'u', keyId: 'k1', action: 'replace', change: '{}' })
      return items
    } }
    const rotating = createBrokerVault({ brokerKeys: racing, brokerCipher: { enabled: true, cipher: localSecretCipher(randomBytes(32), [w.kek]) } })
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 0, current: 0, failed: 1 })
    expect(textOf(await w.vault.reveal('c1', 'k1'))).toBe('fake-replacement-NOT-REAL-000000')
  })

  it('a new KEK: rewrapAll also keeps webhook endpoints\' signing secrets (current and previous) readable', async () => {
    const w = world()
    const secrets = sqliteWebhookSecretRewrap(w.conn)
    const vault = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(w.kek) }, webhookSecrets: secrets })
    const ctx = { purpose: 'acb-webhook-endpoint' as const, companyId: 'c1', id: 'wh_1' }
    const current = await vault.sealConnector(ctx, 'whsec_current-NOT-REAL')
    const previous = await vault.sealConnector(ctx, 'whsec_previous-NOT-REAL')
    w.conn.prepare(`INSERT INTO webhook_endpoints (id, company_id, plugin_id, connection_id, secret_sealed, previous_secret_sealed, previous_valid_until,
      secret_set_at, secret_set_by, created_at, created_by, updated_at, updated_by) VALUES ('wh_1', 'c1', 'p', 'c', ?, ?, '2999-01-01T00:00:00.000Z', ?, 'u', ?, 'u', ?, 'u')`)
      .run(JSON.stringify(current), JSON.stringify(previous), w.at, w.at, w.at)
    const newKek = randomBytes(32)
    const rotating = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(newKek, [w.kek]) }, webhookSecrets: secrets })
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 2, current: 0, failed: 0 })
    const onlyNew = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(newKek) } })
    const [now] = secrets.all().filter(s => s.which === 'current')
    const [before] = secrets.all().filter(s => s.which === 'previous')
    expect(await onlyNew.openSigningKey(ctx, now.sealed)).toBe('whsec_current-NOT-REAL')
    expect(await onlyNew.openSigningKey(ctx, before.sealed)).toBe('whsec_previous-NOT-REAL')
    expect(now.sealed.ciphertext).toBe(current.ciphertext)
  })

  it('a re-wrap never brings back a secret rotated or revoked while it ran', async () => {
    const w = world()
    const real = sqliteWebhookSecretRewrap(w.conn)
    const vault = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(w.kek) } })
    const ctx = { purpose: 'acb-webhook-endpoint' as const, companyId: 'c1', id: 'wh_1' }
    const old = await vault.sealConnector(ctx, 'whsec_old-NOT-REAL')
    const revokedTo = await vault.sealConnector(ctx, 'whsec_new-NOT-REAL')
    w.conn.prepare(`INSERT INTO webhook_endpoints (id, company_id, plugin_id, connection_id, secret_sealed, secret_set_at, secret_set_by, created_at, created_by,
      updated_at, updated_by) VALUES ('wh_1', 'c1', 'p', 'c', ?, ?, 'u', ?, 'u', ?, 'u')`).run(JSON.stringify(old), w.at, w.at, w.at)
    // The owner revokes between the read and the write of the re-wrap.
    const racing = { all: () => { const items = real.all(); w.conn.prepare('UPDATE webhook_endpoints SET secret_sealed = ? WHERE id = ?').run(JSON.stringify(revokedTo), 'wh_1'); return items }, save: real.save }
    const rotating = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(randomBytes(32), [w.kek]) }, webhookSecrets: racing })
    // Not overwritten, and not reported as done: the newer secret may still be under the previous KEK.
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 0, current: 0, failed: 1 })
    const [now] = real.all()
    expect(now.sealed).toEqual(revokedTo)
  })

  /** The Google client secret, a Google and a Slack grant (one more stopped: no token) and the Slack app's secrets, sealed under `w.kek`. */
  async function connectorWorld() {
    const w = world()
    const seal = (ctx: Parameters<typeof w.vault.sealConnector>[0], v: string) => w.vault.sealConnector(ctx, v).then(s => JSON.stringify(s))
    w.conn.prepare(`INSERT INTO google_oauth_clients (company_id, client_id, secret_last4, client_secret_sealed, domain, enabled, created_at, created_by, updated_at, updated_by)
      VALUES ('c1', 'cid', 'REAL', ?, 'example.com', 1, ?, 'u', ?, 'u')`).run(await seal(googleClientSealContext('c1'), 'google-client-NOT-REAL'), w.at, w.at)
    const grant = w.conn.prepare(`INSERT INTO connector_grants (company_id, user_id, provider, grant_id, account_email, scopes, refresh_token_sealed, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'a@example.com', '[]', ?, ?, ?, ?)`)
    grant.run('c1', 'u1', 'google', 'g1', await seal(grantSealContext('google', 'c1', 'g1'), 'google-refresh-NOT-REAL'), 'active', w.at, w.at)
    grant.run('c2', 'u1', 'slack', 's1', await seal(grantSealContext('slack', 'c2', 's1'), 'slack-user-NOT-REAL'), 'active', w.at, w.at)
    grant.run('c1', 'u2', 'google', 'g2', null, 'stopped', w.at, w.at)
    w.conn.prepare(`INSERT INTO slack_apps (company_id, team_id, client_id, client_secret_sealed, client_secret_last4, signing_secret_sealed, bot_token_sealed,
      created_at, created_by, updated_at, updated_by) VALUES ('c2', 'T1', 'cid', ?, 'REAL', ?, ?, ?, 'u', ?, 'u')`)
      .run(await seal(slackAppSealContext('c2', 'client-secret'), 'slack-client-NOT-REAL'), await seal(slackAppSealContext('c2', 'signing-secret'), 'slack-signing-NOT-REAL'),
        await seal(slackAppSealContext('c2', 'bot-token'), 'slack-bot-NOT-REAL'), w.at, w.at)
    const sources = { connectorSecrets: sqliteConnectorSecretRewrap(w.conn), slackSecrets: sqliteSlackSecretRewrap(w.conn) }
    return { ...w, sources }
  }

  it('a new KEK: rewrapAll also moves the Google client secret, members\' refresh tokens and the Slack app\'s secrets', async () => {
    const w = await connectorWorld()
    const before = w.sources.connectorSecrets.all()
    const newKek = randomBytes(32)
    // The server's own vault (and the rotation command's): every kind of sealed secret is on its list.
    const rotating = brokerVaultOver(w.conn, { enabled: true, cipher: localSecretCipher(newKek, [w.kek]) })
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 6, current: 0, failed: 0 })
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 0, current: 6, failed: 0 })
    // Each opens with the new KEK alone, under the binding it was sealed with; the ciphertext never changed.
    const onlyNew = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(newKek) } })
    const opened: string[] = []
    for (const s of w.sources.connectorSecrets.all()) {
      opened.push(textOf(await onlyNew.openConnector(s.kind === 'google-client' ? googleClientSealContext(s.companyId) : grantSealContext(s.provider, s.companyId, s.grantId), s.sealed)))
    }
    for (const s of w.sources.slackSecrets.all()) {
      opened.push(s.which === 'signing-secret'
        ? await onlyNew.openSigningKey({ purpose: 'acb-slack-app', companyId: s.companyId, id: 'signing-secret' }, s.sealed)
        : textOf(await onlyNew.openConnector(slackAppSealContext(s.companyId, s.which), s.sealed)))
    }
    expect(opened.sort()).toEqual(['google-client-NOT-REAL', 'google-refresh-NOT-REAL', 'slack-bot-NOT-REAL', 'slack-client-NOT-REAL', 'slack-signing-NOT-REAL', 'slack-user-NOT-REAL'])
    expect(w.sources.connectorSecrets.all().map(s => s.sealed.ciphertext)).toEqual(before.map(s => s.sealed.ciphertext))
    // The stopped grant holds no token, before or after.
    expect(w.conn.prepare("SELECT refresh_token_sealed FROM connector_grants WHERE grant_id = 'g2'").get()).toEqual({ refresh_token_sealed: null })
  })

  it('a re-wrap never brings back a grant stopped or a secret replaced while it ran', async () => {
    const w = await connectorWorld()
    const real = w.sources
    const replaced = JSON.stringify(await w.vault.sealConnector(slackAppSealContext('c2', 'bot-token'), 'slack-bot-new-NOT-REAL'))
    const racing = {
      connectorSecrets: { all: () => { const items = real.connectorSecrets.all(); w.conn.prepare("UPDATE connector_grants SET status = 'stopped', refresh_token_sealed = NULL WHERE grant_id = 'g1'").run(); return items }, save: real.connectorSecrets.save },
      slackSecrets: { all: () => { const items = real.slackSecrets.all(); w.conn.prepare("UPDATE slack_apps SET bot_token_sealed = ? WHERE company_id = 'c2'").run(replaced); return items }, save: real.slackSecrets.save },
    }
    const rotating = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: true, cipher: localSecretCipher(randomBytes(32), [w.kek]) }, ...racing })
    expect(await rotating.rewrapAll()).toEqual({ rewrapped: 4, current: 0, failed: 2 })
    expect(w.conn.prepare("SELECT refresh_token_sealed FROM connector_grants WHERE grant_id = 'g1'").get()).toEqual({ refresh_token_sealed: null })
    expect(w.conn.prepare("SELECT bot_token_sealed FROM slack_apps WHERE company_id = 'c2'").get()).toEqual({ bot_token_sealed: replaced })
  })

  it('without a KEK the broker is off and says why; nothing is sealed or revealed', async () => {
    const w = world()
    const off = createBrokerVault({ brokerKeys: w.brokerKeys, brokerCipher: { enabled: false, reason: 'not-configured', detail: 'BROKER_KEK_FILE is not set' } })
    expect(off.status()).toEqual({ enabled: false, reason: 'not-configured', detail: 'BROKER_KEK_FILE is not set' })
    await expect(off.seal('c1', 'k', FAKE_KEY)).rejects.toBeInstanceOf(BrokerDisabledError)
    await expect(off.reveal('c1', 'k')).resolves.toBeNull()
  })
})
