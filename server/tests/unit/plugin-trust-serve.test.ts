/**
 * Plugin trust P2 on the server (`.claude/rules/plugin-trust.md` "P2"): what one company's members
 * are handed (`companyTrustToServe`, the core's rules with the server's crypto adapter) and how the
 * operator's `trust/` folder is read (`adapters/plugin-trust-files.ts`). The fixtures are the app's
 * P1 fixtures (real `ssh-keygen`, test keys only), read from the client's folder so both sides
 * verify the same bytes. Each guard is mutation-checked (the rule lists them).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import {
  companyTrustFiles, companyTrustToServe as serve, trustServerOf, type CompanyTrustTexts,
} from '../../../shared/core/plugin-trust-distribution'
import type { SignedEnvelope } from '../../../shared/core/plugin-trust-documents'
import { nodePluginTrustCrypto as C } from '../../src/adapters/plugin-trust-crypto'
import { diskPluginTrustFiles } from '../../src/adapters/plugin-trust-files'
import { createPluginTrustService } from '../../src/services/plugin-trust'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const FIX = join(__dirname, '../../../client/tests/fixtures/plugin-trust/documents.json')
const DOCS = JSON.parse(readFileSync(FIX, 'utf8')) as Record<string, SignedEnvelope>
const text = (name: string) => { expect(DOCS[name], name).toBeTruthy(); return JSON.stringify(DOCS[name]) }
const NOW = Date.parse('2026-11-21T12:00:00Z')
const CTX = { server: 'https://acb.example', companyId: 'c1', now: NOW }
const texts = (o: Partial<CompanyTrustTexts>): CompanyTrustTexts => ({ roots: [text('root-v1')], targets: null, freshness: null, packages: [], ...o })
const everyRelease = () => true
const companyTrustToServe = (t: CompanyTrustTexts, ctx: typeof CTX, c: typeof C, visible: (id: string, version: string) => boolean = everyRelease) => serve(t, ctx, c, visible)
const NOTHING = { roots: [], targets: null, freshness: null, packages: [] }

describe('what a company\'s members are handed', () => {
  it('V1 the chain, this company\'s list and its freshness, when each passes the app\'s own checks', () => {
    const s = companyTrustToServe(texts({ targets: text('t-c1-v5'), freshness: text('f-c1-v5') }), CTX, C)
    expect(s.documents).toEqual({ roots: [DOCS['root-v1']], targets: DOCS['t-c1-v5'], freshness: DOCS['f-c1-v5'], packages: [] })
    expect(s.until).toBe(Date.parse('2026-11-24T00:00:00Z'))
    expect(s.notes).toEqual([])
  })

  it('V2 another company\'s list placed under this company\'s name is withheld (never handed to the wrong company)', () => {
    const s = companyTrustToServe(texts({ targets: text('t-c2-v5'), freshness: text('f-c1-v5') }), CTX, C)
    expect(s.documents.targets).toBeNull()
    expect(s.documents.freshness).toBeNull()
    expect(s.notes).toEqual(['list withheld: other-company'])
  })

  it('V3 another server\'s list is withheld; a freshness document for another list is withheld', () => {
    expect(companyTrustToServe(texts({ targets: text('t-c1-v5-staging') }), CTX, C).notes).toEqual(['list withheld: other-server'])
    const f = companyTrustToServe(texts({ targets: text('t-c1-v5'), freshness: text('f-c1-v6') }), CTX, C)
    expect(f.documents.targets).toEqual(DOCS['t-c1-v5'])
    expect(f.documents.freshness).toBeNull()
    expect(f.notes).toEqual(['freshness withheld: other-list'])
  })

  it('V4 a root conflict hands out nothing at all; a junk root file is skipped; the chain grows from the lowest root', () => {
    const conflict = companyTrustToServe(texts({ roots: [text('root-v1'), text('root-v2'), text('root-v2-conflict')], targets: text('t-c1-v5') }), CTX, C)
    expect(conflict.documents).toEqual(NOTHING)
    expect(conflict.notes.join()).toMatch(/halted/)
    const grown = companyTrustToServe(texts({ roots: ['{junk', text('root-v3'), text('root-v2'), text('root-v1')], targets: text('t-c1-v6-tb') }), CTX, C)
    expect(grown.documents.roots).toEqual([DOCS['root-v1'], DOCS['root-v2'], DOCS['root-v3']])
    expect(grown.documents.targets).toEqual(DOCS['t-c1-v6-tb'])
    expect(grown.notes[0]).toMatch(/not a signed envelope/)
  })

  it('V5 no root that carries its own threshold → nothing is handed out', () => {
    const one = structuredClone(DOCS['root-v1']); one.signatures = one.signatures.slice(0, 1)
    expect(companyTrustToServe(texts({ roots: [JSON.stringify(one)], targets: text('t-c1-v5') }), CTX, C).documents).toEqual(NOTHING)
  })

  it('V6 the server judges times by its own clock: a list issued ahead of it is withheld, an expired freshness too, and 48 hours before the end the operator is told', () => {
    const early = companyTrustToServe(texts({ targets: text('t-c1-v5') }), { ...CTX, now: Date.parse('2026-11-20T23:40:00Z') }, C)
    expect(early.notes).toEqual(['list withheld: issued-in-future'])
    const late = companyTrustToServe(texts({ targets: text('t-c1-v5'), freshness: text('f-c1-v5') }), { ...CTX, now: Date.parse('2026-11-24T00:00:01Z') }, C)
    expect(late.notes).toEqual(['freshness withheld: expired'])
    const soon = companyTrustToServe(texts({ targets: text('t-c1-v5'), freshness: text('f-c1-v5') }), { ...CTX, now: Date.parse('2026-11-22T01:00:00Z') }, C)
    expect(soon.notes).toEqual([expect.stringMatching(/^runs out in 47 h/)])
    expect(companyTrustToServe(texts({ targets: text('t-c1-v5'), freshness: text('f-c1-v5') }), CTX, C).notes).toEqual([])
  })

  it('V7 a server is named only as http(s)://host[:port]; a company id that cannot name a file names none', () => {
    expect(trustServerOf('https://acb.example/')).toBe('https://acb.example')
    expect(trustServerOf('https://acb.example/app')).toBeNull()
    expect(companyTrustFiles('c1')).toEqual({ targets: 'targets/company-c1.json', freshness: 'freshness/company-c1.json' })
    for (const bad of ['../c2', 'c1/../c2', '', '.hidden', 'a b']) expect(companyTrustFiles(bad)).toBeNull()
  })

  it('V8 release certificates are handed with an accepted list only: those that verify under the root and carry a plugin the list names', () => {
    const certs = ['p-probe', 'p-batch', 'p-probe-by-b', 'p-probe-targets-ns'].map(text)
    const s = companyTrustToServe(texts({ targets: text('t-c1-probe'), freshness: text('f-c1-probe'), packages: certs }), CTX, C)
    expect(s.documents.packages).toEqual([DOCS['p-probe'], DOCS['p-batch']])
    expect(s.notes).toEqual(['2 release certificate(s) do not verify under the root (left out)'])
    expect([...(s.releases?.releases.keys() ?? [])].sort()).toEqual(['kuro-ops@1.0.0', 'lstep@0.3.0', 'trust-probe@1.0.0'])
    // a list that names none of a certificate's plugins: not handed (c2's list names lstep only)
    const c2 = companyTrustToServe(texts({ targets: text('t-c2-probe-less'), freshness: text('f-c2-probe-less'), packages: [text('p-probe'), text('p-batch')] }), { ...CTX, companyId: 'c2' }, C)
    expect(c2.documents.packages).toEqual([DOCS['p-batch']])
    // no list (or a list withheld) → no certificate
    expect(companyTrustToServe(texts({ packages: [text('p-probe')] }), CTX, C).documents.packages).toEqual([])
    expect(companyTrustToServe(texts({ targets: text('t-c2-v5'), packages: [text('p-probe')] }), CTX, C).documents.packages).toEqual([])
    // freshness withheld: the list and its certificates are handed, but nothing may run (no releases, no list)
    const stale = companyTrustToServe(texts({ targets: text('t-c1-probe'), packages: [text('p-probe')] }), CTX, C)
    expect([stale.documents.packages, stale.list, stale.releases, stale.until]).toEqual([[DOCS['p-probe']], null, null, null])
  })

  it('V9 a certificate is handed only when this company may see every release in it (the shelf\'s available_to): a company-only release\'s name never reaches another', () => {
    const certs = [text('p-probe'), text('p-batch'), text('p-probe-101')]
    const c1sees = (id: string, version: string) => !(id === 'trust-probe' && version === '1.0.1') && !(id === 'kuro-ops')
    const s = companyTrustToServe(texts({ targets: text('t-c1-probe'), freshness: text('f-c1-probe'), packages: certs }), CTX, C, c1sees)
    // p-batch carries kuro-ops, which c1 may not see: the whole certificate is withheld (a signed text cannot be cut)
    expect(s.documents.packages).toEqual([DOCS['p-probe']])
    expect(s.releases?.releases.has('kuro-ops@1.0.0')).toBe(false)
    expect(JSON.stringify(s.documents)).not.toContain('1.0.1')
  })
})

describe('the operator\'s trust/ folder on disk', () => {
  let dir: string
  beforeEach(() => { dir = makeTempDir('acb-trust-files-') })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function place(base: string) {
    for (const sub of ['root', 'targets', 'freshness', 'packages']) mkdirSync(join(base, sub), { recursive: true })
    writeFileSync(join(base, 'root', '1.json'), text('root-v1'))
    writeFileSync(join(base, 'targets', 'company-c1.json'), text('t-c1-v5'))
    writeFileSync(join(base, 'freshness', 'company-c1.json'), text('f-c1-v5'))
    writeFileSync(join(base, 'targets', 'company-c2.json'), text('t-c2-v5'))
    writeFileSync(join(base, 'packages', 'trust-probe@1.0.0.json'), text('p-probe'))
  }

  it('F1 no PLUGINS_DIR or no trust/ = not set up; a company reads only its own two files', async () => {
    expect(await diskPluginTrustFiles(null).read('c1')).toBeNull()
    expect(await diskPluginTrustFiles(dir).read('c1')).toBeNull()
    place(join(dir, 'trust'))
    const c1 = await diskPluginTrustFiles(dir).read('c1')
    expect(c1).toEqual({ roots: [text('root-v1')], targets: text('t-c1-v5'), freshness: text('f-c1-v5'), packages: [text('p-probe')], problems: [] })
    const c2 = await diskPluginTrustFiles(dir).read('c2')
    expect(c2?.targets).toBe(text('t-c2-v5'))
    expect(c2?.freshness).toBeNull()
    const sneaky = await diskPluginTrustFiles(dir).read('../trust/targets/company-c1')
    expect(sneaky).toEqual({ roots: [text('root-v1')], targets: null, freshness: null, packages: [text('p-probe')], problems: [] })
    // packages/ may be missing (no certificate yet); a name outside the pattern is not read
    rmSync(join(dir, 'trust', 'packages'), { recursive: true })
    expect((await diskPluginTrustFiles(dir).read('c1'))?.packages).toEqual([])
    mkdirSync(join(dir, 'trust', 'packages'))
    writeFileSync(join(dir, 'trust', 'packages', '.hidden.json'), text('p-probe'))
    writeFileSync(join(dir, 'trust', 'packages', 'notes.txt'), text('p-probe'))
    expect((await diskPluginTrustFiles(dir).read('c1'))?.packages).toEqual([])
  })

  it('F1b a certificate that is a link (or a packages/ that is one) is refused and named', async () => {
    place(join(dir, 'trust'))
    symlinkSync(join(dir, 'trust', 'packages', 'trust-probe@1.0.0.json'), join(dir, 'trust', 'packages', 'again.json'))
    const read = await diskPluginTrustFiles(dir).read('c1')
    // all or nothing: the one left out could be the conflicting one
    expect(read?.packages).toEqual([])
    expect(read?.problems).toEqual(['packages/again.json'])
    rmSync(join(dir, 'trust', 'packages', 'again.json'))
    for (let i = 0; i < 501; i++) writeFileSync(join(dir, 'trust', 'packages', `x${i}.json`), '{}')
    const many = await diskPluginTrustFiles(dir).read('c1')
    expect(many?.packages).toEqual([])
    expect(many?.problems).toEqual(['packages/ (more than 500)'])
    place(join(dir, 'elsewhere'))
    rmSync(join(dir, 'trust', 'packages'), { recursive: true })
    symlinkSync(join(dir, 'elsewhere', 'packages'), join(dir, 'trust', 'packages'))
    const linked = await diskPluginTrustFiles(dir).read('c1')
    expect(linked?.packages).toEqual([])
    expect(linked?.problems).toEqual(['packages/'])
  })

  it('F2 trust/ may be the operator\'s link to a dot folder; a link inside it is refused and named', async () => {
    place(join(dir, '.trust-a'))
    symlinkSync('.trust-a', join(dir, 'trust'))
    expect((await diskPluginTrustFiles(dir).read('c1'))?.targets).toBe(text('t-c1-v5'))
    rmSync(join(dir, '.trust-a', 'freshness', 'company-c1.json'))
    symlinkSync(join(dir, '.trust-a', 'targets', 'company-c1.json'), join(dir, '.trust-a', 'freshness', 'company-c1.json'))
    const read = await diskPluginTrustFiles(dir).read('c1')
    expect(read?.freshness).toBeNull()
    expect(read?.problems).toEqual(['freshness/company-c1.json'])
  })

  it('F3 a folder inside trust/ that is a link is refused and named (only trust itself may be one)', async () => {
    place(join(dir, 'trust'))
    place(join(dir, 'elsewhere'))
    rmSync(join(dir, 'trust', 'targets'), { recursive: true })
    symlinkSync(join(dir, 'elsewhere', 'targets'), join(dir, 'trust', 'targets'))
    const read = await diskPluginTrustFiles(dir).read('c1')
    expect(read?.targets).toBeNull()
    expect(read?.problems).toEqual(['targets/'])
    expect(read?.freshness).toBe(text('f-c1-v5'))
  })

  it('F5 the shelf loaded again (what this company may see changed): the certificates are judged again at once, not after the cache', async () => {
    let onShelf = false
    let revision = 0
    const files = {
      stamp: async () => 'unchanged',
      read: async () => ({ roots: [text('root-v1')], targets: text('t-c1-probe'), freshness: text('f-c1-probe'), packages: [text('p-probe')], problems: [] }),
    }
    const service = createPluginTrustService({ files, crypto: C, clock: { nowMs: () => NOW }, publicUrl: () => 'https://acb.example', visible: () => onShelf, visibleRevision: () => revision, log: { warn: () => {} } })
    expect((await service.signedList('c1'))?.releases.releases.size).toBe(0)
    onShelf = true
    revision++
    expect((await service.signedList('c1'))?.releases.releases.size).toBe(1)
  })

  it('F4 the files are read again only when their stamp changed (not on every policy request)', async () => {
    place(join(dir, 'trust'))
    const disk = diskPluginTrustFiles(dir)
    let reads = 0
    const files = { read: (c: string) => { reads++; return disk.read(c) }, stamp: (c: string) => disk.stamp(c) }
    let revision = 0
    const service = createPluginTrustService({ files, crypto: C, clock: { nowMs: () => NOW }, publicUrl: () => 'https://acb.example', visible: () => true, visibleRevision: () => revision, log: { warn: () => {} } })
    const first = await service.digestFor('c1')
    await service.digestFor('c1')
    await service.documentsFor({ companyId: 'c1' })
    expect(reads).toBe(1)
    writeFileSync(join(dir, 'trust', 'freshness', 'company-c1.json'), '{ replaced')
    expect(await service.digestFor('c1')).not.toBe(first)
    expect(reads).toBe(2)
    // a new certificate is a change too
    const second = await service.digestFor('c1')
    writeFileSync(join(dir, 'trust', 'packages', 'more.json'), text('p-batch'))
    expect(await service.digestFor('c1')).not.toBe(second)
    expect(reads).toBe(3)
    // a certificate rewritten in place (same name, the folder itself untouched) is a change too
    const third = await service.digestFor('c1')
    writeFileSync(join(dir, 'trust', 'packages', 'more.json'), text('p-probe'))
    expect(await service.digestFor('c1')).not.toBe(third)
    expect(reads).toBe(4)
    // the shelf loaded again (what a company may see changed): read and judged again at once
    await service.digestFor('c1')
    revision++
    await service.digestFor('c1')
    expect(reads).toBe(5)
  })
})
