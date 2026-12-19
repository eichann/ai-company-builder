/**
 * Staging's practice copies (adapters/upstream-practice.ts) never receive a real customer key, whatever header it
 * travels in (#1280). An opened key (ports/opened-secret.ts `OpenedSecret`) goes into a request only through
 * `withSecretHeader` / `formWithSecrets`, which write down where they put it; the way out checks every place written
 * down. Nobody lists header names by hand any more (the old `credentialHeaders`), so a new header name cannot be
 * forgotten. Three parts:
 *
 * - the way out itself, for each practice service and many header names and spellings;
 * - a new way of sending that does not use the function: it does not compile, or no key leaves, or it is refused;
 * - where an opened key can come from: the vault, and a fixed list of places that take one from outside.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { inspect } from 'util'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import ts from 'typescript'
import { practiceUpstream } from '../../src/adapters/upstream-practice'
import { formWithSecrets, noSecrets, placesOf, secretNotYetSealed, withSecretHeader, type SecretsPlaced } from '../../src/ports/opened-secret'
import type { UpstreamClient, UpstreamRequest } from '../../src/ports/upstream'
import type { PracticeUpstream } from '../../src/lib/config'
import { createBrokerVault } from '../../src/services/broker-vault'
import { localSecretCipher } from '../../src/adapters/local-secret-cipher'
import { randomBytes } from 'crypto'

const SRC = resolve(__dirname, '../../src')

let practice: Server
let port: number
const arrived: string[] = []
const bodies: string[] = []
const realWayOut: UpstreamClient = { async send() { throw new Error('a redirected host never goes the real way') } }

beforeAll(async () => {
  practice = createServer((req, res) => {
    arrived.push(req.url ?? '')
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c))
    req.on('end', () => { bodies.push(Buffer.concat(chunks).toString('utf8')); res.writeHead(200); res.end('{}') })
  })
  await new Promise<void>(r => practice.listen(0, '127.0.0.1', r))
  port = (practice.address() as AddressInfo).port
})
afterAll(async () => { await new Promise(r => practice.close(r)) })

/** Each practice service with a host it redirects, its practice key and a real-looking one. */
const SERVICES = [
  { service: 'hubspot', host: 'api.hubapi.com', practiceKey: 'pat-fake-0123456789abcdef' },
  { service: 'portal', host: 'portal.practice.example', practiceKey: 'pat-fake-portal-0123456789' },
  { service: 'google', host: 'www.googleapis.com', practiceKey: 'ya29.fake-0123456789' },
  { service: 'slack', host: 'slack.com', practiceKey: 'xoxb-fake-0123456789' },
]
const REAL = 'NOT-REAL-but-not-a-practice-key-0123456789'

/** Header names a plugin or a relay service may choose, in the spellings a declaration may use. */
const HEADER_NAMES = ['authorization', 'x-api-key', 'x-goog-api-key', 'x-portal-key', 'X-Portal-Key', 'api-key', 'x-hubspot-token', 'private-token', 'x-auth', 'cookie']
/** How a configured format may wrap the key. */
const FORMATS = ['{key}', 'Bearer {key}', 'Token token={key}']

function wayOut(): UpstreamClient {
  const upstreams: PracticeUpstream[] = SERVICES.map(s => ({ service: s.service, host: s.host, target: { protocol: 'http:', hostname: '127.0.0.1', port } }))
  return practiceUpstream(realWayOut, upstreams)
}

const request = (host: string, parts: { headers: Record<string, string>; secrets: SecretsPlaced }): UpstreamRequest => ({
  host, method: 'GET', path: `/probe/${encodeURIComponent(Object.keys(parts.headers).join(','))}`, headers: parts.headers, secrets: parts.secrets, body: null,
  allowPrivateHosts: [], signal: new AbortController().signal, headersTimeoutMs: 5000,
})
const keyIn = (name: string, value: string, format = '{key}', headers: Record<string, string> = { accept: 'application/json' }) =>
  withSecretHeader(headers, name, secretNotYetSealed(value), format)

describe('練習用のつなぎ先には、どの欄に入っていても本物の鍵を送らない（#1280）— practice mode never sends a real customer key to the practice copy, whatever header carries it', () => {
  it('a key that is not a practice key, put in any header by the function, is refused before anything connects', async () => {
    const way = wayOut()
    const before = arrived.length
    for (const s of SERVICES) {
      for (const name of HEADER_NAMES) {
        for (const format of FORMATS) {
          const sent = await way.send(request(s.host, keyIn(name, REAL, format)))
          expect([s.service, name, format, sent]).toEqual([s.service, name, format, { ok: false, reason: 'practice-real-secret' }])
        }
      }
      // In a form body too, sent as a form.
      const form = formWithSecrets({ grant_type: 'refresh_token' }, { client_secret: secretNotYetSealed(REAL) })
      expect(await way.send({ ...request(s.host, { headers: { 'content-type': 'application/x-www-form-urlencoded' }, secrets: form.secrets }), method: 'POST', body: (async function* () { yield form.body })() }))
        .toEqual({ ok: false, reason: 'practice-real-secret' })
      // Two keys, the second real.
      const first = keyIn('x-first', s.practiceKey)
      const both = withSecretHeader(first.headers, 'x-second', secretNotYetSealed(REAL), '{key}', first.secrets)
      expect(await way.send(request(s.host, both))).toEqual({ ok: false, reason: 'practice-real-secret' })
    }
    expect(arrived.length - before).toBe(0)
  })

  it('a key whose record was dropped, or a placed header replaced afterwards in any spelling, is still refused', async () => {
    const way = wayOut()
    const before = arrived.length
    for (const s of SERVICES) {
      // A second key put in without passing the first one's record: the first, real, is still known.
      const first = keyIn('x-first', REAL)
      const second = withSecretHeader(first.headers, 'x-second', secretNotYetSealed(s.practiceKey))
      expect(await way.send(request(s.host, second))).toEqual({ ok: false, reason: 'practice-real-secret' })
      // Headers copied from another request, with a practice key of its own recorded.
      const elsewhere = keyIn('x-other-service', REAL)
      const own = keyIn('authorization', s.practiceKey, 'Bearer {key}', { ...elsewhere.headers })
      expect(await way.send(request(s.host, own))).toEqual({ ok: false, reason: 'practice-real-secret' })
      // The placed header written over afterwards, under another spelling or the same.
      const placed = keyIn('x-key', s.practiceKey)
      expect(await way.send(request(s.host, { ...placed, headers: { ...placed.headers, 'X-Key': 'something-else' } }))).toEqual({ ok: false, reason: 'practice-real-secret' })
      expect(await way.send(request(s.host, { ...placed, headers: { ...placed.headers, 'x-key': 'something-else' } }))).toEqual({ ok: false, reason: 'practice-real-secret' })
    }
    expect(arrived.length - before).toBe(0)
  })

  it('the function writes down where it put each key, in lower case, and replaces a header of the same name in another case', () => {
    const one = keyIn('x-portal-key', REAL, '{key}', { 'X-Portal-Key': 'old', accept: 'a' })
    expect(one.headers).toEqual({ accept: 'a', 'x-portal-key': REAL })
    const two = formWithSecrets({ a: '1' }, { client_secret: secretNotYetSealed(REAL) }, one.secrets)
    expect(placesOf(two.secrets)).toEqual([{ in: 'header', name: 'x-portal-key' }, { in: 'form', field: 'client_secret' }])
    expect(() => keyIn('x-key', REAL, 'Bearer')).toThrow()
    expect(() => keyIn('x-key', REAL, '{key}{key}')).toThrow()
  })

  it('the usual credential headers are checked even when no key was put in through the function', async () => {
    const way = wayOut()
    const before = arrived.length
    for (const s of SERVICES) {
      for (const usual of ['authorization', 'x-api-key', 'x-goog-api-key']) {
        expect(await way.send(request(s.host, { headers: { [usual]: REAL }, secrets: noSecrets }))).toEqual({ ok: false, reason: 'practice-real-secret' })
        expect(await way.send(request(s.host, { headers: { [usual.toUpperCase()]: REAL }, secrets: noSecrets }))).toEqual({ ok: false, reason: 'practice-real-secret' })
      }
    }
    expect(arrived.length - before).toBe(0)
  })

  it('a practice key in a form body goes to the practice copy as the form, every field in place', async () => {
    const way = wayOut()
    for (const s of SERVICES) {
      const before = arrived.length
      const bodiesBefore = bodies.length
      const form = formWithSecrets({ grant_type: 'refresh_token', client_id: 'cid' }, { refresh_token: secretNotYetSealed(s.practiceKey), client_secret: secretNotYetSealed(s.practiceKey) })
      const sent = await way.send({ ...request(s.host, { headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(form.body.byteLength) }, secrets: form.secrets }), method: 'POST', body: (async function* () { yield form.body })() })
      expect([s.service, sent.ok]).toEqual([s.service, true])
      if (sent.ok) for await (const chunk of sent.response.body) void chunk
      expect(arrived.length - before).toBe(1)
      expect(Object.fromEntries(new URLSearchParams(bodies[bodiesBefore]))).toEqual({ grant_type: 'refresh_token', client_id: 'cid', refresh_token: s.practiceKey, client_secret: s.practiceKey })
    }
  })

  it('a practice key, in any header, goes to the practice copy', async () => {
    const way = wayOut()
    for (const s of SERVICES) {
      for (const name of HEADER_NAMES) {
        const before = arrived.length
        const sent = await way.send(request(s.host, keyIn(name, s.practiceKey, 'Bearer {key}')))
        expect([s.service, name, sent.ok]).toEqual([s.service, name, true])
        if (sent.ok) for await (const chunk of sent.response.body) void chunk
        expect(arrived.length - before).toBe(1)
      }
    }
  })
})

describe('新しい送り方が鍵を関数を通さずに入れると、止まる（#1280）— a new way of sending that puts a key in without the function is stopped', () => {
  it('it does not compile: a key straight into a header, a request without the record, a record listed by hand, a key made from text', () => {
    const dir = resolve(SRC, 'services')
    const snippet = join(dir, '__new_sender_probe__.ts')
    const lines = [
      `import type { UpstreamClient, UpstreamRequest } from '../ports/upstream'`,
      `import { noSecrets, withSecretHeader, type OpenedSecret } from '../ports/opened-secret'`,
      `declare const upstream: UpstreamClient`,
      `declare const key: OpenedSecret`,
      `declare const base: Omit<UpstreamRequest, 'headers' | 'secrets'>`,
      `void upstream.send({ ...base, headers: { 'x-new-key': key }, secrets: noSecrets })`,
      `void upstream.send({ ...base, headers: {} })`,
      `void upstream.send({ ...base, headers: {}, secrets: ['x-new-key'] })`,
      `export const made: OpenedSecret = 'sk-live-0123'`,
      `void upstream.send({ ...base, ...withSecretHeader({}, 'x-new-key', key, 'Bearer {key}') })`,
    ]
    const options = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, types: ['node'] }
    const host = ts.createCompilerHost(options)
    const read = host.readFile.bind(host)
    host.readFile = f => (resolve(f) === snippet ? lines.join('\n') : read(f))
    const exists = host.fileExists.bind(host)
    host.fileExists = f => resolve(f) === snippet || exists(f)
    const program = ts.createProgram([snippet], options, host)
    const source = program.getSourceFile(snippet)!
    const errorLines = ts.getPreEmitDiagnostics(program, source).map(d => source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1)
    // Lines 6–9 do not compile; the way through the function (line 10) does.
    expect([...new Set(errorLines)].sort()).toEqual([6, 7, 8, 9])
  })

  it('no key leaves when a key is written into text: a template, JSON, String() and inspect show [secret]', () => {
    const key = secretNotYetSealed(REAL)
    const written = [`Bearer ${key}`, JSON.stringify({ authorization: key }), String(key), inspect(key), inspect({ key }), `${[key]}`]
    for (const w of written) expect(w).not.toContain(REAL)
    expect(written[0]).toBe('Bearer [secret]')
  })

  it('at run time, the practice way out refuses a key copied into another header, and a record not made by the function', async () => {
    const way = wayOut()
    const before = arrived.length
    for (const s of SERVICES) {
      // A new sender takes the header the function wrote and copies it under a new name: the copy is not where it was put.
      const placed = keyIn('authorization', s.practiceKey, 'Bearer {key}')
      const copied = { ...placed, headers: { ...placed.headers, 'x-new-key': placed.headers.authorization } }
      expect(await way.send(request(s.host, copied))).toEqual({ ok: false, reason: 'practice-real-secret' })
      // A record made by hand (through `any`, past the type and the lint).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const forged: any = { toString: () => '[secret]' }
      expect(await way.send(request(s.host, { headers: { 'x-new-key': REAL }, secrets: forged }))).toEqual({ ok: false, reason: 'practice-real-secret' })
      // A key made by hand: it cannot be put in.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => withSecretHeader({}, 'x-new-key', { } as any)).toThrow('not an opened secret')
    }
    expect(arrived.length - before).toBe(0)
  })
})

// ---------------------------------------------------------------------------------------------------------------
// Where an opened key comes from.

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/**
 * The places that take a key from outside the vault, each with what it takes: a service's answer (its token endpoint),
 * or a key an admin is registering (checked at the service before it is sealed). A new one is a new way a key gets in.
 */
const NOT_YET_SEALED: Record<string, string> = {
  'services/google-client.ts': "Google's token endpoint answers an access token and a refresh token",
  'services/slack-client.ts': "Slack's oauth.v2.access answers the member's user token",
  'services/slack-connector.ts': 'the Slack bot token an admin registers, checked at Slack before it is sealed',
  'services/broker-key-check.ts': 'the API key an admin registers, checked at the service before it is sealed',
}

describe('開けた鍵を作れるのは、金庫と決まった入口だけ — an opened key comes from the vault or a listed place only', () => {
  const files = tsFiles(SRC).map(f => ({ path: relative(SRC, f).split('\\').join('/'), source: code(readFileSync(f, 'utf8')) }))

  it('only the vault opens what it stored, and only ports/opened-secret.ts and the vault call the cipher\'s open', () => {
    expect(files.filter(f => /\bopenSealed\s*\(/.test(f.source)).map(f => f.path).sort()).toEqual(['ports/opened-secret.ts', 'services/broker-vault.ts'])
    expect(files.filter(f => /\.open\s*\(\s*sealed\b/.test(f.source)).map(f => f.path).sort()).toEqual(['ports/opened-secret.ts', 'services/broker-vault.ts'])
  })

  it('a key from outside the vault is taken in the listed places only', () => {
    const takers = files.filter(f => f.path !== 'ports/opened-secret.ts' && /\bsecretNotYetSealed\b/.test(f.source)).map(f => f.path).sort()
    expect(takers).toEqual(Object.keys(NOT_YET_SEALED).sort())
  })

  it('the vault opens a key that is never sent (a signing secret, a PKCE verifier) as text, and a sent one only as an opened key', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const vault = createBrokerVault({ brokerKeys: {} as any, brokerCipher: { enabled: true, cipher: localSecretCipher(randomBytes(32)) } })
    const signing = { purpose: 'acb-webhook-endpoint' as const, companyId: 'c1', id: 'wh_1' }
    const sent = { purpose: 'acb-slack-app' as const, companyId: 'c1', id: 'bot-token' }
    expect(await vault.openSigningKey(signing, await vault.sealConnector(signing, 'whsec_x'))).toBe('whsec_x')
    // A key that is sent never comes out as text, whatever the caller names it …
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(vault.openSigningKey(sent as any, await vault.sealConnector(sent, REAL))).rejects.toThrow()
    // … and opened as a key it is one (it shows [secret]); a signing key is not opened that way.
    expect(String(await vault.openConnector(sent, await vault.sealConnector(sent, REAL)))).toBe('[secret]')
    await expect(vault.openConnector(signing, await vault.sealConnector(signing, 'whsec_x'))).rejects.toThrow()
  })
})
