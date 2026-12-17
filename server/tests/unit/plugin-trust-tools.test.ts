/**
 * The owner's and operator's plugin trust tools (adapters/plugin-trust-tools.ts,
 * `.claude/rules/plugin-trust.md` "Owner steps") with real `ssh-keygen` and keys made here for the
 * test only (deleted afterwards): a root signed key by key, a release certificate from reviewed tags
 * (one signature for a batch), the companies' lists with the withdrawal ledger, the daily freshness
 * documents bound to the newest root, the operator's install that swaps `trust/` in one rename, and
 * the owner's key check. Each refusal writes nothing. Mutation-checked (the rule lists the guards).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  TrustToolError, WITHDRAWN_FILE, checkSigningKey, installTrust, reviewedPackage, signFreshness, signPackages, signRoot, signTargets,
  sshKeygenSigner, trustTime, type ReviewedRelease,
} from '../../src/adapters/plugin-trust-tools'
import { packageFingerprintV2 } from '../../src/adapters/plugin-collect'
import { diskPluginTrustFiles } from '../../src/adapters/plugin-trust-files'
import { nodePluginTrustCrypto as C } from '../../src/adapters/plugin-trust-crypto'
import { companyTrustToServe as serve, type CompanyTrustTexts } from '../../../shared/core/plugin-trust-distribution'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const SERVER = 'https://acb.example'
let work: string
const key = (n: string) => join(work, 'keys', n)
const pub = (n: string) => readFileSync(`${key(n)}.pub`, 'utf8').trim().split(/\s+/)[1]
const signWith = (name: string) => (text: string, _file: string, ns: string) => sshKeygenSigner(text, key(name), ns)
const release = (id: string, version: string, fingerprint = 'a'.repeat(64), availableTo: string[] | null = null): ReviewedRelease =>
  ({ entry: { id, version, fingerprint, commit: 'c'.repeat(40), tag: `${id}@${version}` }, availableTo })
const companyTrustToServe = (t: Omit<CompanyTrustTexts, 'packages'> & { packages?: string[] }, ctx: { server: string; companyId: string; now: number }, c: typeof C) =>
  serve({ packages: [], ...t }, ctx, c, () => true)
const listOf = (dir: string, company: string) => JSON.parse(JSON.parse(readFileSync(join(dir, 'targets', `company-${company}.json`), 'utf8')).signed)
const signOpts = { keyFile: '', keyId: 'targets' }

beforeAll(() => {
  work = makeTempDir('acb-trust-tools-')
  mkdirSync(join(work, 'keys'))
  for (const n of ['root-1', 'root-2', 'root-3', 'root-4', 'root-5', 'fresh', 'pkg']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'ACB TEST KEY', '-f', key(n)])
  execFileSync('ssh-keygen', ['-q', '-t', 'ecdsa', '-b', '256', '-N', '', '-C', 'ACB TEST KEY', '-f', key('targets')])
  const root = {
    _type: 'acb-root', version: 1, expires: trustTime(Date.now() + 365 * 86_400_000),
    keys: { 'root-1': pub('root-1'), 'root-2': pub('root-2'), 'root-3': pub('root-3'), targets: pub('targets'), fresh: pub('fresh'), pkg: pub('pkg') },
    roles: {
      root: { keys: ['root-1', 'root-2', 'root-3'], threshold: 2 }, targets: { keys: ['targets'], threshold: 1 },
      packages: { keys: ['targets', 'pkg'], threshold: 1 }, freshness: { keys: ['fresh'], threshold: 1 },
    },
  }
  mkdirSync(join(work, 'main', 'root'), { recursive: true })
  writeFileSync(join(work, 'main', WITHDRAWN_FILE), '{}\n')
  writeFileSync(join(work, 'root.json'), `${JSON.stringify(root, null, 1)}\n`)
  // v2 replaces two of the three root keys (root-2, root-3 → root-4, root-5)
  const v2 = { ...root, version: 2, keys: { 'root-1': pub('root-1'), 'root-4': pub('root-4'), 'root-5': pub('root-5'), targets: pub('targets'), fresh: pub('fresh'), pkg: pub('pkg') },
    roles: { ...root.roles, root: { keys: ['root-1', 'root-4', 'root-5'], threshold: 2 } } }
  writeFileSync(join(work, 'root-v2.json'), `${JSON.stringify(v2, null, 1)}\n`)
})
afterAll(() => rmSync(work, { recursive: true, force: true }))

describe('signing', () => {
  it('O1 a root collects one root key\'s signature at a time; a key the root does not list, or a signature by another key, is refused', async () => {
    const out = join(work, 'main', 'root', '1.json')
    await expect(signRoot({ rootFile: join(work, 'root.json'), keyFile: key('targets'), keyId: 'targets', out })).rejects.toThrow(/not one of this root's \(or its predecessor's\) root keys/)
    await expect(signRoot({ rootFile: join(work, 'root.json'), keyFile: key('root-2'), keyId: 'root-1', out })).rejects.toThrow(/not root-1's/)
    expect(existsSync(out)).toBe(false)
    expect(await signRoot({ rootFile: join(work, 'root.json'), keyFile: key('root-1'), keyId: 'root-1', out })).toMatchObject({ signatures: 1, complete: false })
    expect(await signRoot({ rootFile: out, keyFile: key('root-2'), keyId: 'root-2', out })).toEqual({ signatures: 2, newThreshold: true, predecessorThreshold: null, complete: true })
    expect(companyTrustToServe({ roots: [readFileSync(out, 'utf8')], targets: null, freshness: null }, { server: SERVER, companyId: 'c1', now: Date.now() }, C).documents.roots).toHaveLength(1)
  })

  it('O1b a rotation that replaces two of three root keys: the removed keys sign as the predecessor\'s, both thresholds are needed', async () => {
    const out = join(work, 'rot', '2.json')
    mkdirSync(join(work, 'rot'), { recursive: true })
    const v2 = join(work, 'root-v2.json')
    const v1 = join(work, 'main', 'root', '1.json')
    // without the predecessor a removed key cannot sign the new root
    await expect(signRoot({ rootFile: v2, keyFile: key('root-2'), keyId: 'root-2', out })).rejects.toThrow(/not one of this root's/)
    await expect(signRoot({ rootFile: v2, keyFile: key('root-2'), keyId: 'root-2', out, predecessor: join(work, 'root.json') })).rejects.toThrow(/predecessor is not a signed root/)
    expect(await signRoot({ rootFile: v2, keyFile: key('root-2'), keyId: 'root-2', out, predecessor: v1 }))
      .toEqual({ signatures: 1, newThreshold: false, predecessorThreshold: false, complete: false })
    expect(await signRoot({ rootFile: out, keyFile: key('root-3'), keyId: 'root-3', out, predecessor: v1 }))
      .toEqual({ signatures: 2, newThreshold: false, predecessorThreshold: true, complete: false })
    expect(await signRoot({ rootFile: out, keyFile: key('root-4'), keyId: 'root-4', out, predecessor: v1 }))
      .toEqual({ signatures: 3, newThreshold: false, predecessorThreshold: true, complete: false })
    expect(await signRoot({ rootFile: out, keyFile: key('root-5'), keyId: 'root-5', out, predecessor: v1 }))
      .toEqual({ signatures: 4, newThreshold: true, predecessorThreshold: true, complete: true })
    // a removed key's signature is checked against the predecessor's key: another key under its id is refused
    await expect(signRoot({ rootFile: out, keyFile: key('root-4'), keyId: 'root-2', out, predecessor: v1 })).rejects.toThrow(/not root-2's/)
    const served = companyTrustToServe({ roots: [readFileSync(v1, 'utf8'), readFileSync(out, 'utf8')], targets: null, freshness: null }, { server: SERVER, companyId: 'c1', now: Date.now() }, C)
    expect(served.documents.roots).toHaveLength(2)
  })

  it('O1c the new keys alone are not a complete rotation; a predecessor below its own threshold is refused', async () => {
    const v2 = join(work, 'root-v2.json')
    const v1 = join(work, 'main', 'root', '1.json')
    const out = join(work, 'rot-new-only.json')
    await signRoot({ rootFile: v2, keyFile: key('root-4'), keyId: 'root-4', out, predecessor: v1 })
    expect(await signRoot({ rootFile: out, keyFile: key('root-5'), keyId: 'root-5', out, predecessor: v1 }))
      .toEqual({ signatures: 2, newThreshold: true, predecessorThreshold: false, complete: false })
    const weak = JSON.parse(readFileSync(v1, 'utf8'))
    weak.signatures = weak.signatures.slice(0, 1)
    writeFileSync(join(work, 'weak-v1.json'), JSON.stringify(weak))
    await expect(signRoot({ rootFile: v2, keyFile: key('root-2'), keyId: 'root-2', out: join(work, 'never.json'), predecessor: join(work, 'weak-v1.json') }))
      .rejects.toThrow(/predecessor is not a signed root/)
    expect(existsSync(join(work, 'never.json'))).toBe(false)
  })

  it('O5 a release certificate: one signature for a batch of releases, verified under the newest root; a version never changes content', async () => {
    const main = join(work, 'main')
    let signatures = 0
    const counted = (name: string) => (text: string, file: string, ns: string) => { signatures++; return signWith(name)(text, file, ns) }
    const r = await signPackages({ trustDir: main, releases: [release('lstep', '0.3.0'), release('kuro-ops', '1.0.0', 'f'.repeat(64))], keyFile: key('pkg'), keyId: 'pkg', sign: counted('pkg') })
    expect(signatures).toBe(1)
    expect(r).toEqual({ file: join(main, 'packages', 'lstep@0.3.0.2-releases.pkg.json'), releases: ['lstep@0.3.0', 'kuro-ops@1.0.0'] })
    // one person's targets key may certify too (root lists it for packages)
    expect((await signPackages({ trustDir: main, releases: [release('lstep', '0.3.1')], keyFile: key('targets'), keyId: 'targets' })).releases).toEqual(['lstep@0.3.1'])
    // the same id@version with other content: refused, nothing written
    await expect(signPackages({ trustDir: main, releases: [release('lstep', '0.3.0', 'b'.repeat(64))], keyFile: key('pkg'), keyId: 'pkg' })).rejects.toThrow(/already certified with other content/)
    const again = release('lstep', '0.3.0')
    await expect(signPackages({ trustDir: main, releases: [{ ...again, entry: { ...again.entry, min_app_version: '1.40.0' } }], keyFile: key('pkg'), keyId: 'pkg' })).rejects.toThrow(/already certified with other content/)
    // releases for different companies (available_to) in one certificate: refused
    await expect(signPackages({ trustDir: main, releases: [release('a', '1.0.0'), release('b', '1.0.0', 'a'.repeat(64), ['c2'])], keyFile: key('pkg'), keyId: 'pkg' }))
      .rejects.toThrow(/different companies/)
    // a key that is not a packages key of the newest root; a signature by another key under its id
    await expect(signPackages({ trustDir: main, releases: [release('x', '1.0.0')], keyFile: key('fresh'), keyId: 'fresh' })).rejects.toThrow(/not a packages key/)
    await expect(signPackages({ trustDir: main, releases: [release('x', '1.0.0')], keyFile: key('pkg'), keyId: 'pkg', sign: signWith('fresh') })).rejects.toThrow(/does not verify/)
    await expect(signPackages({ trustDir: main, releases: [], keyFile: key('pkg'), keyId: 'pkg' })).rejects.toThrow(/no release/)
    expect(readdirSync(join(main, 'packages')).sort()).toEqual(['lstep@0.3.0.2-releases.pkg.json', 'lstep@0.3.1.targets.json'])
    // certificates already in packages/ that disagree on a release: nothing more is certified until resolved by hand
    const odd = { _type: 'acb-packages', packages: [{ id: 'lstep', version: '0.3.0', fingerprint: 'b'.repeat(64), commit: 'c'.repeat(40), tag: 'lstep@0.3.0' }] }
    writeFileSync(join(main, 'packages', 'odd.json'), JSON.stringify({ signed: JSON.stringify(odd), signatures: [] }))
    await expect(signPackages({ trustDir: main, releases: [release('y', '1.0.0')], keyFile: key('pkg'), keyId: 'pkg' })).rejects.toThrow(/certified twice with other content/)
    rmSync(join(main, 'packages', 'odd.json'))
  })

  it('O2 companies\' lists: allowed plugins and their signers, one signature per company, the next version, verified before it is written', async () => {
    const main = join(work, 'main')
    const base = { trustDir: main, server: SERVER, keyFile: key('targets'), keyId: 'targets' }
    // a signature by another key under the targets id: refused for that company, nothing written
    expect(await signTargets({ ...base, companies: ['c1'], change: { allow: { lstep: ['pkg'] } }, sign: signWith('fresh') }))
      .toEqual({ signed: [], refused: [{ companyId: 'c1', reason: expect.stringMatching(/does not verify/) }] })
    expect(existsSync(join(main, 'targets', 'company-c1.json'))).toBe(false)
    await expect(signTargets({ ...base, server: `${SERVER}/x`, companies: ['c1'], change: {} })).rejects.toThrow(/--server/)
    await expect(signTargets({ ...base, companies: ['c1'], change: {}, days: 91 })).rejects.toThrow(/90 days/)
    await expect(signTargets({ ...base, keyFile: key('fresh'), keyId: 'fresh', companies: ['c1'], change: {} })).rejects.toThrow(/not a targets key/)
    // a signer must be a packages key of the newest root
    await expect(signTargets({ ...base, companies: ['c1'], change: { allow: { lstep: ['fresh'] } } })).rejects.toThrow(/signers must be packages keys/)
    expect(await signTargets({ ...base, companies: ['c1'], change: { allow: { lstep: ['pkg'], 'kuro-ops': ['pkg', 'targets'] } } }))
      .toEqual({ signed: [{ companyId: 'c1', version: 1 }], refused: [] })
    expect(await signTargets({ ...base, companies: ['c2'], change: { allow: { 'kuro-ops': ['pkg'] } } })).toMatchObject({ signed: [{ companyId: 'c2', version: 1 }] })
    expect(listOf(main, 'c1').plugins).toEqual({ lstep: { signers: ['pkg'] }, 'kuro-ops': { signers: ['pkg', 'targets'] } })
    // the existing list is kept: disallowing one plugin leaves the others
    expect(await signTargets({ ...base, companies: ['c1'], change: { disallow: ['kuro-ops'] } })).toMatchObject({ signed: [{ companyId: 'c1', version: 2 }] })
    expect(Object.keys(listOf(main, 'c1').plugins)).toEqual(['lstep'])
    // another company's list copied under this company's name is never carried over
    writeFileSync(join(main, 'targets', 'company-c9.json'), readFileSync(join(main, 'targets', 'company-c1.json')))
    expect(await signTargets({ ...base, companies: ['c9'], change: {} }))
      .toEqual({ signed: [], refused: [{ companyId: 'c9', reason: expect.stringMatching(/not this company's list/) }] })
    rmSync(join(main, 'targets', 'company-c9.json'))
  })

  it('O2c a floor or a revocation goes into the withdrawal ledger first and into every list naming the plugin; never lowered, never taken back', async () => {
    const main = join(work, 'main')
    const base = { trustDir: main, server: SERVER, keyFile: key('targets'), keyId: 'targets' }
    // `all` with a floor: only the companies whose list names lstep are signed (c1, not c2)
    // (the CLI always passes allow / disallow, empty when not given)
    // a typo never reaches the ledger: the whole change is checked before anything is written
    await expect(signTargets({ ...base, companies: 'all', change: { allow: {}, disallow: [], floor: {}, revoke: [{ id: 'lstep', version: '1.0' }] } })).rejects.toThrow(/not a version/)
    await expect(signTargets({ ...base, companies: 'all', change: { allow: {}, disallow: [], floor: { 'L step': '1.0.0' }, revoke: [] } })).rejects.toThrow(/not a plugin id/)
    expect(JSON.parse(readFileSync(join(main, WITHDRAWN_FILE), 'utf8'))).toEqual({})
    // allowing a plugin names the companies one by one
    await expect(signTargets({ ...base, companies: 'all', change: { allow: { lstep: ['pkg'] } } })).rejects.toThrow(/one by one/)
    // a damaged list among `all` is that company's refusal, not the others'
    writeFileSync(join(main, 'targets', 'company-c3.json'), '{ damaged')
    expect(await signTargets({ ...base, companies: 'all', change: { allow: {}, disallow: [], floor: { lstep: '0.3.0' }, revoke: [{ id: 'lstep', version: '0.3.1' }] } }))
      .toEqual({ signed: [{ companyId: 'c1', version: 3 }], refused: [{ companyId: 'c3', reason: expect.stringMatching(/next version is unknown/) }] })
    rmSync(join(main, 'targets', 'company-c3.json'))
    expect(JSON.parse(readFileSync(join(main, WITHDRAWN_FILE), 'utf8'))).toEqual({ lstep: { floor: '0.3.0', revoked: ['0.3.1'] } })
    expect(listOf(main, 'c1').plugins.lstep).toEqual({ signers: ['pkg'], floor: '0.3.0', revoked: ['0.3.1'] })
    // a list signed later for another company carries the ledger too
    expect(await signTargets({ ...base, companies: ['c2'], change: { allow: { lstep: ['pkg'] } } })).toMatchObject({ signed: [{ companyId: 'c2', version: 2 }] })
    expect(listOf(main, 'c2').plugins.lstep).toEqual({ signers: ['pkg'], floor: '0.3.0', revoked: ['0.3.1'] })
    await expect(signTargets({ ...base, companies: 'all', change: { floor: { lstep: '0.2.9' } } })).rejects.toThrow(/never lowered/)
    // the ledger is required (fail closed): missing or unreadable, nothing is signed
    const ledger = readFileSync(join(main, WITHDRAWN_FILE), 'utf8')
    rmSync(join(main, WITHDRAWN_FILE))
    await expect(signTargets({ ...base, companies: ['c1'], change: {} })).rejects.toThrow(/withdrawn\.json is missing/)
    writeFileSync(join(main, WITHDRAWN_FILE), '{"lstep": {"floor": "latest"}}')
    await expect(signTargets({ ...base, companies: ['c1'], change: {} })).rejects.toThrow(/cannot be read/)
    writeFileSync(join(main, WITHDRAWN_FILE), ledger)
  })

  it('O2b an existing list whose version cannot be read refuses to sign (never starts again at v1); `all` without a readable targets folder signs nothing', async () => {
    const dir = join(work, 'unreadable-main')
    mkdirSync(dir, { recursive: true })
    execFileSync('cp', ['-R', join(work, 'main', 'root'), join(dir, 'root')])
    writeFileSync(join(dir, WITHDRAWN_FILE), '{}')
    await expect(signTargets({ trustDir: dir, companies: 'all', server: SERVER, change: { floor: { lstep: '0.3.0' } }, keyFile: key('targets'), keyId: 'targets' })).rejects.toThrow()
    expect(readFileSync(join(dir, WITHDRAWN_FILE), 'utf8')).toBe('{}')
    mkdirSync(join(dir, 'targets'))
    writeFileSync(join(dir, 'targets', 'company-c1.json'), '{ damaged')
    expect(await signTargets({ trustDir: dir, companies: ['c1'], server: SERVER, change: {}, keyFile: key('targets'), keyId: 'targets' }))
      .toEqual({ signed: [], refused: [{ companyId: 'c1', reason: expect.stringMatching(/next version is unknown/) }] })
    expect(readFileSync(join(dir, 'targets', 'company-c1.json'), 'utf8')).toBe('{ damaged')
  })

  it('O3 freshness documents bound to each company\'s list and the newest root, the next version each time, at most 3 days', async () => {
    const out = join(work, 'fresh-branch')
    await expect(signFreshness({ listsDir: join(work, 'main'), outDir: out, server: SERVER, keyFile: key('fresh'), keyId: 'fresh', days: 4 })).rejects.toThrow(/3 days/)
    expect(await signFreshness({ listsDir: join(work, 'main'), outDir: out, server: SERVER, keyFile: key('fresh'), keyId: 'fresh' }))
      .toEqual({ signed: [{ companyId: 'c1', version: 1 }, { companyId: 'c2', version: 1 }], refused: [] })
    expect(await signFreshness({ listsDir: join(work, 'main'), outDir: out, server: SERVER, keyFile: key('fresh'), keyId: 'fresh' }))
      .toEqual({ signed: [{ companyId: 'c1', version: 2 }, { companyId: 'c2', version: 2 }], refused: [] })
    const fresh = JSON.parse(JSON.parse(readFileSync(join(out, 'freshness', 'company-c1.json'), 'utf8')).signed)
    expect(fresh.root).toEqual({ version: 1, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })
    const served = companyTrustToServe({
      roots: [readFileSync(join(work, 'main', 'root', '1.json'), 'utf8')],
      targets: readFileSync(join(work, 'main', 'targets', 'company-c1.json'), 'utf8'),
      freshness: readFileSync(join(out, 'freshness', 'company-c1.json'), 'utf8'),
    }, { server: SERVER, companyId: 'c1', now: Date.now() }, C)
    expect(served.documents.freshness).not.toBeNull()
  })

  it('O3c a list that does not carry the withdrawal ledger gets no freshness (a floor or revocation not signed in yet stops it); no ledger, nothing', async () => {
    const lists = join(work, 'lists-behind')
    execFileSync('cp', ['-R', join(work, 'main'), lists])
    writeFileSync(join(lists, WITHDRAWN_FILE), JSON.stringify({ 'kuro-ops': { revoked: ['1.0.0'] } }))
    const r = await signFreshness({ listsDir: lists, outDir: join(work, 'fresh-behind'), server: SERVER, keyFile: key('fresh'), keyId: 'fresh' })
    expect(r.signed).toEqual([{ companyId: 'c1', version: 1 }])
    expect(r.refused).toEqual([{ companyId: 'c2', reason: expect.stringMatching(/withdrawal ledger \(kuro-ops: 1\.0\.0 not revoked\)/) }])
    writeFileSync(join(lists, WITHDRAWN_FILE), JSON.stringify({ 'kuro-ops': { floor: '9.0.0' } }))
    const f = await signFreshness({ listsDir: lists, outDir: join(work, 'fresh-behind'), server: SERVER, keyFile: key('fresh'), keyId: 'fresh' })
    expect(f.refused).toEqual([{ companyId: 'c2', reason: expect.stringMatching(/kuro-ops: its floor is below 9\.0\.0/) }])
    rmSync(join(lists, WITHDRAWN_FILE))
    await expect(signFreshness({ listsDir: lists, outDir: join(work, 'fresh-behind'), server: SERVER, keyFile: key('fresh'), keyId: 'fresh' })).rejects.toThrow(/withdrawn\.json is missing/)
  })

  it('O3b one company\'s broken list does not block the others\' freshness', async () => {
    const lists = join(work, 'lists-one-broken')
    execFileSync('cp', ['-R', join(work, 'main'), lists])
    const c2 = join(lists, 'targets', 'company-c2.json')
    writeFileSync(c2, readFileSync(c2, 'utf8').replace('acb.example', 'evil.example'))
    const r = await signFreshness({ listsDir: lists, outDir: join(work, 'fresh-one-broken'), server: SERVER, keyFile: key('fresh'), keyId: 'fresh' })
    expect(r.signed).toEqual([{ companyId: 'c1', version: 1 }])
    expect(r.refused).toEqual([{ companyId: 'c2', reason: expect.stringMatching(/does not verify/) }])
    await expect(signFreshness({ listsDir: join(work, 'no-such'), outDir: join(work, 'x'), server: SERVER, keyFile: key('fresh'), keyId: 'fresh' })).rejects.toThrow(/no root|cannot be read/)
  })

  it('O4 the owner\'s key check: signs through the given key and verifies with the app\'s code; a key of the wrong type for the role is refused', async () => {
    expect(await checkSigningKey({ publicKeyFile: `${key('targets')}.pub`, role: 'targets', sign: signWith('targets') })).toMatchObject({ type: 'ecdsa-sha2-nistp256' })
    await expect(checkSigningKey({ publicKeyFile: `${key('fresh')}.pub`, role: 'targets', sign: signWith('fresh') })).rejects.toThrow(/must be ecdsa-sha2-nistp256/)
    await expect(checkSigningKey({ publicKeyFile: `${key('targets')}.pub`, role: 'targets', sign: signWith('root-1') })).rejects.toThrow(TrustToolError)
    await expect(checkSigningKey({ publicKeyFile: `${key('targets')}.pub`, role: 'toString', sign: signWith('targets') })).rejects.toThrow(/--role must be one of/)
  })
})

describe('the operator\'s install', () => {
  it('I1 installs all at once through a link swap; the api reads the new set; the previous folder goes', async () => {
    const plugins = join(work, 'plugins')
    mkdirSync(plugins)
    const first = await installTrust({ mainDir: join(work, 'main'), freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER })
    expect(first).toMatchObject({ companies: ['c1', 'c2'], kept: [], refused: [] })
    expect(lstatSync(join(plugins, 'trust')).isSymbolicLink()).toBe(true)
    expect((await diskPluginTrustFiles(plugins).read('c1'))?.freshness).toBeTruthy()
    expect((await diskPluginTrustFiles(plugins).read('c1'))?.packages).toHaveLength(2)
    const second = await installTrust({ mainDir: join(work, 'main'), freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER, now: Date.now() + 1000 })
    expect(readlinkSync(join(plugins, 'trust'))).toBe(second.folder)
    expect(existsSync(join(plugins, first.folder))).toBe(false)
  })

  it('I2 when no company\'s documents verify, nothing is installed; trust/ stays as it was', async () => {
    const plugins = join(work, 'plugins')
    const before = readlinkSync(join(plugins, 'trust'))
    const badMain = join(work, 'bad-main')
    execFileSync('cp', ['-R', join(work, 'main'), badMain])
    for (const c of ['c1', 'c2']) {
      const list = join(badMain, 'targets', `company-${c}.json`)
      writeFileSync(list, readFileSync(list, 'utf8').replace('acb.example', 'evil.example'))
    }
    await expect(installTrust({ mainDir: badMain, freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER })).rejects.toThrow(/nothing was installed/)
    expect(readlinkSync(join(plugins, 'trust'))).toBe(before)
  })

  it('I3 a source folder that cannot be read (or is missing) refuses the install, never "no companies"', async () => {
    const plugins = join(work, 'plugins')
    const before = readlinkSync(join(plugins, 'trust'))
    const noTargets = join(work, 'main-without-targets')
    mkdirSync(noTargets)
    execFileSync('cp', ['-R', join(work, 'main', 'root'), join(noTargets, 'root')])
    await expect(installTrust({ mainDir: noTargets, freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER })).rejects.toThrow(/targets: .* cannot be read/)
    await expect(installTrust({ mainDir: join(work, 'main'), freshnessDir: join(work, 'no-such-branch'), pluginsDir: plugins, server: SERVER })).rejects.toThrow(/freshness: .* cannot be read/)
    expect(readlinkSync(join(plugins, 'trust'))).toBe(before)
    expect((await diskPluginTrustFiles(plugins).read('c1'))?.targets).toBeTruthy()
  })

  it('I4 no company list at all is refused unless asked for explicitly', async () => {
    const plugins = join(work, 'plugins-empty')
    mkdirSync(plugins)
    const emptyMain = join(work, 'main-empty')
    mkdirSync(join(emptyMain, 'targets'), { recursive: true })
    execFileSync('cp', ['-R', join(work, 'main', 'root'), join(emptyMain, 'root')])
    await expect(installTrust({ mainDir: emptyMain, freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER })).rejects.toThrow(/no company list/)
    expect(existsSync(join(plugins, 'trust'))).toBe(false)
    expect(await installTrust({ mainDir: emptyMain, freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER, allowEmpty: true })).toMatchObject({ companies: [] })
  })

  it('I7 more certificates than the api reads is refused (it would hand out none)', async () => {
    const plugins = join(work, 'plugins-many')
    mkdirSync(plugins)
    const manyMain = join(work, 'main-many')
    execFileSync('cp', ['-R', join(work, 'main'), manyMain])
    for (let i = 0; i < 501; i++) writeFileSync(join(manyMain, 'packages', `x${i}.json`), '{}')
    await expect(installTrust({ mainDir: manyMain, freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER })).rejects.toThrow(/more than 500 certificates/)
    expect(existsSync(join(plugins, 'trust'))).toBe(false)
  })

  it('I8 the command line refuses an option its command does not take, before anything is signed or written', () => {
    const r = spawnSync('node', ['--import', 'tsx', 'src/cli/plugin-trust.ts', 'sign-targets', '--trust', join(work, 'main'), '--company', 'c1', '--revok', 'lstep@0.3.0'], { encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/unknown option --revok/)
  }, 60_000)

  it('I5 a new root goes in only with freshness documents naming it; a root version installed now and missing from the new set refuses the install', async () => {
    const plugins = join(work, 'plugins')
    const withV2 = join(work, 'main-with-v2')
    execFileSync('cp', ['-R', join(work, 'main'), withV2])
    execFileSync('cp', [join(work, 'rot', '2.json'), join(withV2, 'root', '2.json')])
    const installed = readlinkSync(join(plugins, 'trust'))
    // the freshness documents still name root v1: apps would stop, so no company verifies and nothing is installed
    await expect(installTrust({ mainDir: withV2, freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER, now: Date.now() + 2000 }))
      .rejects.toThrow(/other-root/)
    expect(readlinkSync(join(plugins, 'trust'))).toBe(installed)
    expect(await signFreshness({ ...signOpts, listsDir: withV2, outDir: join(work, 'fresh-v2'), server: SERVER, keyFile: key('fresh'), keyId: 'fresh' }))
      .toMatchObject({ refused: [] })
    const r = await installTrust({ mainDir: withV2, freshnessDir: join(work, 'fresh-v2'), pluginsDir: plugins, server: SERVER, now: Date.now() + 2000 })
    expect(r.refused).toEqual([])
    await expect(installTrust({ mainDir: join(work, 'main'), freshnessDir: join(work, 'fresh-branch'), pluginsDir: plugins, server: SERVER, now: Date.now() + 3000 }))
      .rejects.toThrow(/lacks 2\.json/)
    expect(readlinkSync(join(plugins, 'trust'))).toBe(r.folder)
  })

  it('I6 one company\'s broken documents do not block the others: its installed ones are kept when they still verify, else it is left out', async () => {
    const plugins = join(work, 'plugins')
    const oneBad = join(work, 'main-one-bad')
    execFileSync('cp', ['-R', join(work, 'main-with-v2'), oneBad])
    const c2 = join(oneBad, 'targets', 'company-c2.json')
    writeFileSync(c2, readFileSync(c2, 'utf8').replace('acb.example', 'evil.example'))
    const r = await installTrust({ mainDir: oneBad, freshnessDir: join(work, 'fresh-v2'), pluginsDir: plugins, server: SERVER, now: Date.now() + 4000 })
    expect(r).toMatchObject({ companies: ['c1'], kept: ['c2'], refused: [{ companyId: 'c2' }] })
    expect((await diskPluginTrustFiles(plugins).read('c2'))?.targets).toBe(readFileSync(join(work, 'main-with-v2', 'targets', 'company-c2.json'), 'utf8'))
    // a company with nothing usable installed before is left out (never its broken documents)
    const fresh = join(work, 'plugins-fresh')
    mkdirSync(fresh)
    const r2 = await installTrust({ mainDir: oneBad, freshnessDir: join(work, 'fresh-v2'), pluginsDir: fresh, server: SERVER })
    expect(r2).toMatchObject({ companies: ['c1'], kept: [], refused: [{ companyId: 'c2' }] })
    expect((await diskPluginTrustFiles(fresh).read('c2'))?.targets).toBeNull()
  })
})

describe('a reviewed package', () => {
  let repo: string
  let fingerprint: string
  beforeAll(async () => {
    repo = join(work, 'plugin-repo')
    const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'pipe' })
    mkdirSync(join(repo, 'lstep@0.3.0'), { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main', repo])
    writeFileSync(join(repo, 'lstep@0.3.0', 'plugin.yaml'), 'id: lstep\nlabel: L\nversion: 0.3.0\nkind: company\navailable_to: [c2, c1]\ncontract: 1\ntypes: [memo]\n')
    g('add', '.'); g('commit', '-qm', 'reviewed'); g('tag', 'lstep@0.3.0')
    g('checkout', '-qb', 'side')
    mkdirSync(join(repo, 'lstep@0.4.0'))
    writeFileSync(join(repo, 'lstep@0.4.0', 'plugin.yaml'), 'id: lstep\nlabel: L\nversion: 0.4.0\nkind: official\ncontract: 1\ntypes: [memo]\n')
    g('add', '.'); g('commit', '-qm', 'not merged'); g('tag', 'lstep@0.4.0')
    g('checkout', '-q', 'main')
    mkdirSync(join(repo, 'lstep@0.5.0'))
    writeFileSync(join(repo, 'lstep@0.5.0', 'plugin.yaml'), 'id: lstep\nlabel: L\nversion: 0.4.9\nkind: official\ncontract: 1\ntypes: [memo]\n')
    g('add', '.'); g('commit', '-qm', 'reviewed, but the declaration says another version'); g('tag', 'lstep@0.5.0')
    fingerprint = await packageFingerprintV2(join(repo, 'lstep@0.3.0'))
  }, 60_000)

  it('R1 a tag on main with the lock\'s fingerprint becomes a certificate entry with its commit and its audience (available_to)', async () => {
    const reviewed = await reviewedPackage({ repo, pkg: 'lstep@0.3.0', fingerprint })
    expect(reviewed.entry).toMatchObject({ id: 'lstep', version: '0.3.0', fingerprint, tag: 'lstep@0.3.0' })
    expect(reviewed.entry.commit).toMatch(/^[0-9a-f]{40}$/)
    expect(reviewed.availableTo).toEqual(['c1', 'c2'])
  })

  it('R2 a tag not on main (unreviewed) is refused; a fingerprint that differs from the lock is refused', async () => {
    await expect(reviewedPackage({ repo, pkg: 'lstep@0.4.0', fingerprint })).rejects.toThrow(/not on main/)
    await expect(reviewedPackage({ repo, pkg: 'lstep@0.3.0', fingerprint: 'b'.repeat(64) })).rejects.toThrow(/does not match the lock/)
  })

  it('R3 a declaration at the tag that names another id or version is refused (a certificate names what the bytes declare)', async () => {
    const fp = await packageFingerprintV2(join(repo, 'lstep@0.5.0'))
    await expect(reviewedPackage({ repo, pkg: 'lstep@0.5.0', fingerprint: fp })).rejects.toThrow(/plugin\.yaml says lstep@0\.4\.9/)
  })
})
