/**
 * The key broker's key-encryption key (KEK) in AWS KMS (adapters/kms-key-wrapper.ts, composition/broker-cipher.ts), over a
 * fake KMS on this machine: a sealed secret opens only for its own company, row and key; a KMS that is stopped or does
 * not answer is told apart, in time, without its words getting out; a half-made setting turns the broker off and
 * never falls back to the file; and secrets move file → KMS → file, stopped halfway or repeated, none lost.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import dns from 'dns'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import { inspect, promisify } from 'util'
import Database from 'better-sqlite3'
import { kmsKeyWrapper, parseKmsCredentials } from '../../src/adapters/kms-key-wrapper'
import { envelopeSecretCipher, localKeyWrapper } from '../../src/adapters/local-secret-cipher'
import { sqliteKeyBrokerRepository } from '../../src/adapters/sqlite/key-broker'
import { brokerCipherFrom, type BrokerCipherSettings } from '../../src/composition/broker-cipher'
import { brokerVaultOver } from '../../src/composition/broker-vault'
import { initDatabase } from '../../src/db'
import { KekUnavailableError } from '../../src/ports/secret-cipher'
import type { BrokerCipherState } from '../../src/ports/key-broker'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { FAKE_KMS_MESSAGE, FakeKms } from '../fakes/kms/fake-kms'
import { textOf } from '../helpers/opened-secret'

const KEY_ID = '00000000-1111-2222-3333-444444444444'
const KEY_ARN = `arn:aws:kms:ap-northeast-1:000000000000:key/${KEY_ID}`
const OTHER_ARN = 'arn:aws:kms:ap-northeast-1:000000000000:key/99999999-1111-2222-3333-444444444444'
// Made up, and put together here so that no key-shaped text is in the repository.
const CREDENTIALS = { accessKeyId: `AKIA${'FAKE'.repeat(4)}`, secretAccessKey: `${'fakeNOTREAL'.repeat(3)}fake000` }
const CONTEXT = { purpose: 'acb-broker-key', companyId: 'c1', keyId: 'k1' }
const FAKE_KEY = 'fake-test-key-NOT-REAL-kms-0123456789'

const dir = makeTempDir('acb-kms-')
const dataDir = join(dir, 'data')
let kms: FakeKms
let endpoint: string
beforeAll(() => mkdirSync(dataDir))
beforeEach(async () => { kms = new FakeKms(); endpoint = await kms.start() })
afterEach(() => kms.stop())
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const wrapper = (keyArn = KEY_ARN) => kmsKeyWrapper({ keyArn, credentials: CREDENTIALS, endpoint })

function secretFile(name: string, content: string, mode = 0o600): string {
  const p = join(dir, name)
  writeFileSync(p, content)
  chmodSync(p, mode)
  return p
}

describe('a data key wrapped by the KMS', () => {
  it('seals and opens; the row names the key, and the KMS sees the context and never the value', async () => {
    const cipher = envelopeSecretCipher(wrapper())
    const sealed = await cipher.seal(FAKE_KEY, CONTEXT)
    expect(sealed.kekId).toBe(`kms:${KEY_ID}`)
    expect(await cipher.open(sealed, CONTEXT)).toBe(FAKE_KEY)
    expect(kms.calls.map(c => c.op)).toEqual(['Encrypt', 'Decrypt'])
    expect(kms.calls[0].context).toEqual(CONTEXT)
    expect(kms.calls[0].authorization).toContain('/ap-northeast-1/kms/')
  })

  it('does not open for another company, another row or another key', async () => {
    const cipher = envelopeSecretCipher(wrapper())
    const sealed = await cipher.seal(FAKE_KEY, CONTEXT)
    await expect(cipher.open(sealed, { ...CONTEXT, companyId: 'c2' })).rejects.toThrow('does not open')
    await expect(cipher.open(sealed, { ...CONTEXT, keyId: 'k2' })).rejects.toThrow('does not open')
    // The other key asked by name: the KMS refuses, whatever the row claims.
    const other = envelopeSecretCipher(wrapper(OTHER_ARN))
    await expect(other.open({ ...sealed, kekId: other.kekId }, CONTEXT)).rejects.toThrow('does not open')
  })

  it('asks the KMS each time: a key stopped there opens nothing from then on', async () => {
    const cipher = envelopeSecretCipher(wrapper())
    const sealed = await cipher.seal(FAKE_KEY, CONTEXT)
    await cipher.open(sealed, CONTEXT)
    kms.mode = 'disabled'
    await expect(cipher.open(sealed, CONTEXT)).rejects.toMatchObject({ code: 'KEK_REFUSED' })
    kms.mode = 'ok'
    expect(await cipher.open(sealed, CONTEXT)).toBe(FAKE_KEY)
  })

  it.each([
    ['disabled', 'KEK_REFUSED'], ['denied', 'KEK_REFUSED'], ['bad-signature', 'KEK_REFUSED'], ['busy', 'KEK_UNREACHABLE'], ['error', 'KEK_UNREACHABLE'],
  ] as const)('a KMS that answers %s → %s, and nothing it said gets out', async (mode, code) => {
    kms.mode = mode
    const err = await wrapper().wrap(randomBytes(32), CONTEXT).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(KekUnavailableError)
    expect(err).toMatchObject({ code })
    const shown = inspect(err, { depth: 10, showHidden: true })
    for (const s of [FAKE_KMS_MESSAGE, '000000000000', KEY_ID, CREDENTIALS.accessKeyId, CREDENTIALS.secretAccessKey, 'acb-broker-key']) expect(shown).not.toContain(s)
  })

  it('a KMS that never answers is given up within seconds', async () => {
    kms.mode = 'silent'
    const started = Date.now()
    await expect(wrapper().wrap(randomBytes(32), CONTEXT)).rejects.toMatchObject({ code: 'KEK_UNREACHABLE' })
    expect(Date.now() - started).toBeLessThan(7_000)
    expect(kms.calls.length).toBe(2)
  }, 15_000)

  it('no KMS there at all → unreachable', async () => {
    const nowhere = kmsKeyWrapper({ keyArn: KEY_ARN, credentials: CREDENTIALS, endpoint: 'http://127.0.0.1:1' })
    await expect(nowhere.wrap(randomBytes(32), CONTEXT)).rejects.toMatchObject({ code: 'KEK_UNREACHABLE' })
  })

  it('goes to the address of the key\'s own region, whatever the environment says', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL', endpoint)
    vi.stubEnv('AWS_ENDPOINT_URL_KMS', endpoint)
    // No name is looked up for real: the host asked for is noted, and there is nothing.
    const asked: string[] = []
    const lookup = vi.spyOn(dns, 'lookup').mockImplementation(((host: string, _o: unknown, done: (e: Error) => void) => { asked.push(host); done(new Error('no network in this test')) }) as never)
    await expect(kmsKeyWrapper({ keyArn: KEY_ARN, credentials: CREDENTIALS }).wrap(randomBytes(32), CONTEXT)).rejects.toMatchObject({ code: 'KEK_UNREACHABLE' })
    lookup.mockRestore()
    vi.unstubAllEnvs()
    expect(new Set(asked)).toEqual(new Set(['kms.ap-northeast-1.amazonaws.com']))
    expect(kms.calls).toEqual([])
  }, 15_000)
})

describe('which KEK the server uses', () => {
  const kek = randomBytes(32)
  const none: BrokerCipherSettings = { source: 'file', kekFile: null, kmsKeyArn: null, kmsCredentialsFile: null, dataDir }
  const text = `# acb\nAWS_ACCESS_KEY_ID=${CREDENTIALS.accessKeyId}\nAWS_SECRET_ACCESS_KEY=${CREDENTIALS.secretAccessKey}\n`
  let withFile: BrokerCipherSettings
  let both: BrokerCipherSettings
  beforeAll(() => {
    withFile = { ...none, kekFile: secretFile('kek', kek.toString('base64')) }
    both = { ...withFile, kmsKeyArn: KEY_ARN, kmsCredentialsFile: secretFile('kms', text) }
  })
  const kekOf = (s: BrokerCipherState) => (s.enabled ? s.cipher.kekId : `off: ${s.reason}`)

  it('the file unless the KMS is asked for; the other one, when configured, still opens what it wrapped', async () => {
    const make = () => wrapper()
    const local = localKeyWrapper(kek)
    expect(kekOf(brokerCipherFrom(none))).toBe('off: not-configured')
    expect(kekOf(brokerCipherFrom({ ...withFile, kmsCredentialsFile: '/dev/null' }))).toBe(local.kekId)
    const toKms = brokerCipherFrom({ ...both, source: 'kms' }, make)
    const back = brokerCipherFrom({ ...both, source: 'file' }, make)
    if (!toKms.enabled || !back.enabled) throw new Error('off')
    expect([toKms.cipher.kekId, back.cipher.kekId]).toEqual([`kms:${KEY_ID}`, local.kekId])
    expect(await toKms.cipher.open(await back.cipher.seal(FAKE_KEY, CONTEXT), CONTEXT)).toBe(FAKE_KEY)
    expect(await back.cipher.open(await toKms.cipher.seal(FAKE_KEY, CONTEXT), CONTEXT)).toBe(FAKE_KEY)
  })

  it('a setting made by half turns the broker off, never the file instead', () => {
    const half: Array<[string, Partial<BrokerCipherSettings>, string]> = [
      ['an unknown source', { source: 'KMS' }, 'kek-invalid'],
      ['kms asked for, nothing configured', { source: 'kms', kmsKeyArn: null, kmsCredentialsFile: null }, 'kek-invalid'],
      ['a key without credentials', { source: 'kms', kmsCredentialsFile: '/dev/null' }, 'kek-invalid'],
      ['credentials without a key', { source: 'kms', kmsKeyArn: null }, 'kek-invalid'],
      ['an alias', { source: 'kms', kmsKeyArn: 'arn:aws:kms:ap-northeast-1:000000000000:alias/acb' }, 'kek-invalid'],
      ['a credentials file that is not one', { source: 'kms', kmsCredentialsFile: secretFile('kms-bad', 'AWS_ACCESS_KEY_ID=x\n') }, 'kek-invalid'],
      ['a credentials file others can read', { source: 'kms', kmsCredentialsFile: secretFile('kms-open', text, 0o644) }, 'kek-insecure'],
      ['a credentials file beside the database', { source: 'kms', kmsCredentialsFile: join(dataDir, 'kms') }, 'kek-insecure'],
      ['a missing credentials file', { source: 'kms', kmsCredentialsFile: join(dir, 'gone') }, 'kek-unreadable'],
      ['the file chosen, a key without credentials', { kmsCredentialsFile: null }, 'kek-invalid'],
      ['kms chosen, the previous file not usable', { source: 'kms', kekFile: secretFile('kek-bad', 'short') }, 'kek-invalid'],
    ]
    for (const [what, change, reason] of half) {
      const state = brokerCipherFrom({ ...both, ...change }, () => wrapper())
      expect(`${what}: ${kekOf(state)}`).toBe(`${what}: off: ${reason}`)
      expect(JSON.stringify(state)).not.toMatch(/AKIA|NOTREAL/)
    }
  })

  it('reads the two credential lines and nothing else', () => {
    expect(parseKmsCredentials(text)).toEqual(CREDENTIALS)
    for (const bad of ['', text + 'AWS_SESSION_TOKEN=x\n', text + `AWS_ACCESS_KEY_ID=${CREDENTIALS.accessKeyId}\n`, text.replace('AKIA', 'ASIA')]) expect(parseKmsCredentials(bad)).toBeNull()
  })
})

describe('moving what is stored between the file and the KMS', () => {
  function world(names = ['k1', 'k2', 'k3'], path = ':memory:') {
    const conn = new Database(path)
    initDatabase(conn)
    const at = new Date().toISOString()
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('c1', 'c1', 'c1', 'u', at, at)
    const file = localKeyWrapper(randomBytes(32))
    const over = (...w: Parameters<typeof envelopeSecretCipher>) => brokerVaultOver(conn, { enabled: true, cipher: envelopeSecretCipher(...w) })
    const store = async (vault: ReturnType<typeof over>, id: string) => {
      const sealed = await vault.seal('c1', id, `${FAKE_KEY}-${id}`)
      sqliteKeyBrokerRepository(conn).insert({
        id, companyId: 'c1', scope: 'company', ownerUserId: null, service: 'gemini', displayName: id, last4: 'REAL', destinations: '{}', audience: '{}', caps: '{}',
        allowPrivateContent: false, status: 'active', kekId: sealed.kekId, createdAt: at, createdBy: 'u', updatedAt: at, updatedBy: 'u', secretUpdatedAt: at,
      }, sealed, { id: `h-${id}`, changedAt: at, changedBy: 'u', keyId: id, action: 'create', change: '{}' })
    }
    const values = async (vault: ReturnType<typeof over>) => Promise.all(names.map(async n => textOf(await vault.reveal('c1', n))))
    return { conn, file, over, store, names, values, expected: names.map(n => `${FAKE_KEY}-${n}`) }
  }

  it('file → KMS while the server runs, then back; each end opens everything alone', async () => {
    const w = world()
    for (const n of w.names) await w.store(w.over(w.file), n)
    const moving = w.over(wrapper(), [w.file])
    expect(await moving.checkAll()).toEqual({ current: 0, other: 3, unopened: 0 })
    expect(await w.values(moving)).toEqual(w.expected)
    expect(await moving.rewrapAll()).toEqual({ rewrapped: 3, current: 0, failed: 0 })
    expect(await moving.checkAll()).toEqual({ current: 3, other: 0, unopened: 0 })
    expect(await w.values(w.over(wrapper()))).toEqual(w.expected)
    // The server as it was before (the file alone) opens none of them, and says so: moved back with the same tool.
    await expect(w.over(w.file).reveal('c1', 'k1')).rejects.toThrow('not loaded')
    expect(await w.over(w.file).checkAll()).toEqual({ current: 0, other: 0, unopened: 3 })
    const back = w.over(w.file, [wrapper()])
    expect(await back.rewrapAll()).toEqual({ rewrapped: 3, current: 0, failed: 0 })
    expect(await w.values(w.over(w.file))).toEqual(w.expected)
  })

  it('the KMS goes away halfway: every secret still opens, the KMS is not asked for the rest, a second run finishes', async () => {
    const w = world()
    for (const n of w.names) await w.store(w.over(w.file), n)
    const moving = w.over(wrapper(), [w.file])
    kms.failAfter = { calls: 1, then: 'denied' }
    expect(await moving.rewrapAll()).toEqual({ rewrapped: 1, current: 0, failed: 2 })
    expect(kms.calls.length).toBe(2)
    expect(await moving.checkAll()).toEqual({ current: 0, other: 0, unopened: 3 })
    kms.failAfter = null
    kms.mode = 'ok'
    expect(await w.values(moving)).toEqual(w.expected)
    expect(await moving.checkAll()).toEqual({ current: 1, other: 2, unopened: 0 })
    expect(await moving.rewrapAll()).toEqual({ rewrapped: 2, current: 1, failed: 0 })
    expect(await w.values(w.over(wrapper()))).toEqual(w.expected)
  })

  it('two runs at once lose nothing', async () => {
    const w = world()
    for (const n of w.names) await w.store(w.over(w.file), n)
    const [a, b] = await Promise.all([w.over(wrapper(), [w.file]).rewrapAll(), w.over(wrapper(), [w.file]).rewrapAll()])
    expect(a.rewrapped + b.rewrapped).toBe(3)
    expect(await w.over(wrapper()).checkAll()).toEqual({ current: 3, other: 0, unopened: 0 })
  })

  it('the operator command: exit 0 only when everything opened under the current KEK, and no key is printed', async () => {
    const cli = resolve(__dirname, '../../src/cli/rewrap-broker-secrets.ts')
    const command = (env: Record<string, string>, ...args: string[]) => promisify(execFile)(process.execPath, ['--import', 'tsx', cli, ...args], { cwd: resolve(__dirname, '../..'), env: { ...process.env, ...env } })
      .then(r => ({ code: 0, out: r.stdout + r.stderr }), (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout + e.stderr }))
    const data = join(dir, 'cli-data')
    mkdirSync(data)
    const w = world(['k1'], join(data, 'app.sqlite'))
    const kek = randomBytes(32)
    const env = { DATA_DIR: data, BROKER_KEK_FILE: secretFile('cli-kek', kek.toString('base64')) }
    await w.store(w.over(localKeyWrapper(kek)), 'k1')
    const good = await command(env, '--check')
    expect(good).toMatchObject({ code: 0, out: expect.stringContaining('Every stored secret is under local:') as string })
    // One sealed under a KEK this server does not have.
    await w.store(w.over(w.file), 'k2')
    w.conn.close()
    const bad = await command(env)
    expect(bad).toMatchObject({ code: 1, out: expect.stringContaining('Not opened: 1') as string })
    expect((await command({ ...env, BROKER_KEK_SOURCE: 'kms' })).out).toContain('The key broker is off: BROKER_KEK_SOURCE is kms but')
    for (const r of [good, bad]) expect(r.out).not.toContain(kek.toString('base64').slice(0, 12))
  }, 60_000)
})
