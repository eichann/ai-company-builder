// P4, the app's one gate (`electron/features/plugins/gate.ts`, `.claude/rules/plugin-trust.md` "P4"): every screen file,
// declaration and step procedure comes from a trusted copy the gate made, and with signatures required (a build carrying
// the production root) only from a package the company's signed, fresh list allows and a release certificate of a signer it
// trusts carries. With the real trust (`trust.ts`), the real protocol (`protocol.ts`) and the test-key fixtures
// (`tests/fixtures/plugin-trust/`, the certified `trust-probe@1.0.x`). Refused, each in the gate and so on `acb-plugin://`:
// unsigned (no list), another company's list, a list of the company's own without it, no certificate, a certificate by a
// signer the list does not trust, tampered bytes, stale freshness, a revoked version, a floor above it, a release for other
// companies only (`available_to`), a declaration of another version; and, whatever the switch, a copy of a package no
// longer kept, a link or a folding collision in the folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SignedEnvelope } from '../../shared/core/plugin-trust-documents'
import { pluginFingerprintV2 } from '../../shared/core/plugin-fingerprint'
import { sha256Hex } from '../electron/features/plugins/fetch'
import { createPluginGate, PLUGIN_REF_RE, type PackageTrust } from '../electron/features/plugins/gate'
import { createPluginFileServer } from '../electron/features/plugins/protocol'
import { createPluginTrust } from '../electron/features/plugins/trust'
import { nodePluginTrustCrypto as C } from '../electron/features/plugins/trust-crypto'
import { createTrustFiles } from '../electron/features/plugins/trust-store'
import { pluginFrameUrl } from '../shared/plugin-bridge'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'plugin-trust')
const DOCS = JSON.parse(fs.readFileSync(path.join(FIX, 'documents.json'), 'utf8')) as Record<string, SignedEnvelope>
const PROBE = path.join(FIX, 'trust-probe@1.0.0')
const probeAt = (version: string) => path.join(FIX, `trust-probe@${version}`)
const NOW = Date.parse('2026-11-21T12:00:00Z')
const SERVER = 'https://acb.example'
const silent = { warn: () => {}, info: () => {} }
const REF = { id: 'trust-probe', version: '1.0.0' }

function filesOf(dir: string, prefix = ''): Array<{ path: string; bytes: Uint8Array }> {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory()
    ? filesOf(path.join(dir, e.name), `${prefix}${e.name}/`)
    : [{ path: `${prefix}${e.name}`, bytes: new Uint8Array(fs.readFileSync(path.join(dir, e.name))) }])
}
const FP = pluginFingerprintV2(filesOf(PROBE), sha256Hex)

/** A world: the kept probe (a copy; `fingerprint` the one it was kept with), the app's trust and the gate. */
function world(opts: { required?: boolean; fingerprint?: string } = {}) {
  const root = makeTempDir('acb-plugin-gate-')
  const folder = path.join(root, 'trust-probe@1.0.0')
  fs.cpSync(PROBE, folder, { recursive: true })
  // the other versions, kept with their own fingerprint (1.0.1: for c2 only; 1.0.2: its declaration says 1.0.0)
  const others: Record<string, { folder: string; fingerprint: string }> = {}
  for (const v of ['1.0.1', '1.0.2']) {
    others[v] = { folder: path.join(root, `trust-probe@${v}`), fingerprint: pluginFingerprintV2(filesOf(probeAt(v)), sha256Hex) }
    fs.cpSync(probeAt(v), others[v].folder, { recursive: true })
  }
  const kept = { c1: true, c2: true } as Record<string, boolean>
  /** The fingerprint the store kept the folder with (a re-fetch under the same version changes it). */
  const keptAs = { fingerprint: opts.fingerprint ?? FP }
  const warnings: string[] = []
  let now = NOW
  let user: string | null = 'u1'
  const answers: Record<string, unknown> = {
    c1: { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe'], freshness: DOCS['f-c1-probe'], packages: [DOCS['p-probe']] },
    c2: { roots: [DOCS['root-v1']], targets: null, freshness: null, packages: [] },
  }
  const trust = createPluginTrust({
    files: createTrustFiles(() => path.join(root, 'trust')), bakedRoot: DOCS['root-v1'], rootKind: 'production', crypto: C,
    serverUrl: () => SERVER, fetchDocuments: async companyId => answers[companyId] ?? null, now: () => now, log: silent,
  })
  const dropped: string[] = []
  const gate = createPluginGate({
    packages: {
      keptPackage: (id, version, companyId) => (!kept[companyId] || id !== 'trust-probe' ? null
        : version === '1.0.0' ? { folder, fingerprint: keptAs.fingerprint } : others[version] ?? null),
    },
    trust: opts.required === false ? null : (trust as PackageTrust),
    who: () => user, now: () => now, log: { warn: (line: string) => warnings.push(line), info: () => {} }, timers: false,
    onDropped: companyId => dropped.push(companyId),
  })
  const server = createPluginFileServer({ gate })
  const get = async (frame: string, file = 'ui/index.html') => (await server.serve({ url: pluginFrameUrl({ frame }, file) ?? `acb-plugin://${frame}/${file}`, method: 'GET' })).status
  return {
    root, folder, kept, keptAs, warnings, answers, trust, gate, server, get, dropped,
    setNow: (t: number) => { now = t }, setUser: (u: string | null) => { user = u },
  }
}

test('signed for c1: opened into a frozen copy under a random ref, served from memory, the declaration and a step read from it', async () => {
  const w = world()
  await w.trust.refresh('c1')
  const copy = await w.gate.open('c1', REF)
  assert.ok(copy)
  assert.match(copy.ref, PLUGIN_REF_RE)
  assert.equal(copy.fingerprint, FP)
  assert.equal(copy.until, Date.parse('2026-11-24T00:00:00Z'))
  assert.equal(await w.get(copy.ref), 200)
  // The same package for the same company: the same copy (one ref per package × company × account).
  assert.equal((await w.gate.open('c1', REF))?.ref, copy.ref)
  // Frozen: what is on disk later is never served — and the folder no longer matching closes nothing already open,
  // but a new open refuses it.
  const declaration = await w.server.declaration('c1', REF)
  assert.equal(declaration?.frame, copy.ref)
  assert.match(declaration?.manifest ?? '', /id: trust-probe/)
  fs.writeFileSync(path.join(w.folder, 'ui', 'index.html'), 'changed')
  assert.equal(new TextDecoder().decode(w.gate.resolve(copy.ref)?.files.get('ui/index.html')), '<!doctype html>\n<title>確かめ</title>\n<p>signed probe</p>\n')
  assert.equal(new TextDecoder().decode(w.gate.resolve(copy.ref)?.files.get('steps/look.md')), '# 見る\n\n署名の確かめ用の手順です。\n')
  // An unknown or malformed ref serves nothing.
  assert.equal(await w.get('0'.repeat(32)), 404)
  assert.equal(await w.get('trust-probe'), 404)
})

test('unsigned (no list), another company\'s list, or the company\'s own list without it: refused by the gate and on acb-plugin://', async () => {
  const w = world()
  await w.trust.refresh('c2')
  // Trust is asked before the folder is read: a folder that could not even be read is refused for the trust's reason.
  const app = path.join(w.folder, 'ui', 'index.html')
  fs.rmSync(app)
  fs.symlinkSync(path.join(w.root, 'nowhere'), app)
  assert.equal(await w.gate.open('c2', REF), null)
  assert.deepEqual(w.warnings.map(l => /\((.+)\)$/.exec(l)?.[1]), ['list-not-current'])
  fs.rmSync(app)
  fs.copyFileSync(path.join(PROBE, 'ui', 'index.html'), app)
  assert.equal(await w.server.declaration('c2', REF), null)
  // c1's documents handed for c2: signed for company:c1, not taken for c2.
  w.answers.c2 = { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe'], freshness: DOCS['f-c1-probe'], packages: [DOCS['p-probe']] }
  await w.trust.refresh('c2')
  assert.equal(await w.gate.open('c2', REF), null)
  // c2's own list, which does not carry the probe (its certificate alone opens nothing).
  w.answers.c2 = { roots: [DOCS['root-v1']], targets: DOCS['t-c2-probe-less'], freshness: DOCS['f-c2-probe-less'], packages: [DOCS['p-probe']] }
  await w.trust.refresh('c2')
  assert.equal(await w.gate.open('c2', REF), null)
  // Signed for c1 does not open it for c2.
  await w.trust.refresh('c1')
  assert.ok(await w.gate.open('c1', REF))
  assert.equal(await w.gate.open('c2', REF), null)
})

test('the list allows the plugin, but the release has no certificate, or one by a signer the list does not trust: refused', async () => {
  const w = world()
  w.answers.c1 = { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe'], freshness: DOCS['f-c1-probe'], packages: [] }
  await w.trust.refresh('c1')
  assert.equal(await w.gate.open('c1', REF), null)
  const u = world()
  u.answers.c1 = { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe'], freshness: DOCS['f-c1-probe'], packages: [DOCS['p-probe-by-targets-a']] }
  await u.trust.refresh('c1')
  assert.equal(await u.gate.open('c1', REF), null)
  assert.deepEqual([...w.warnings, ...u.warnings].map(l => /\((.+)\)$/.exec(l)?.[1]), ['not-signed', 'untrusted-signer'])
})

test('a certificate is every company\'s: a release for c2 only opens for c2, never for c1; a declaration of another version never opens', async () => {
  const w = world()
  const v101 = { id: 'trust-probe', version: '1.0.1' }
  const all = [DOCS['p-probe'], DOCS['p-probe-101'], DOCS['p-probe-102']]
  w.answers.c1 = { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe'], freshness: DOCS['f-c1-probe'], packages: all }
  w.answers.c2 = { roots: [DOCS['root-v1']], targets: DOCS['t-c2-probe'], freshness: DOCS['f-c2-probe'], packages: all }
  await w.trust.refresh('c1')
  await w.trust.refresh('c2')
  assert.ok(await w.gate.open('c2', v101))
  assert.equal(await w.gate.open('c1', v101), null)
  assert.equal(await w.gate.open('c1', { id: 'trust-probe', version: '1.0.2' }), null)
  assert.ok(await w.gate.open('c1', REF))
  assert.deepEqual(w.warnings.map(l => /\((.+)\)$/.exec(l)?.[1]), ['not-available-to-company', 'other-declaration'])
})

test('a refresh that hands no list keeps the earlier list and its certificates: a signed package stays open until its freshness runs out', async () => {
  const w = world()
  await w.trust.refresh('c1')
  assert.ok(await w.gate.open('c1', REF))
  w.answers.c1 = { roots: [DOCS['root-v1']], targets: null, freshness: null, packages: [] }
  await w.trust.refresh('c1')
  w.gate.sweep()
  assert.ok(await w.gate.open('c1', REF))
  assert.deepEqual(w.warnings, [])
})

test('a root that moved on (a newer root with its freshness) keeps a signed package open: the certificates are verified again under it', async () => {
  const w = world()
  await w.trust.refresh('c1')
  assert.ok(await w.gate.open('c1', REF))
  w.answers.c1 = { roots: [DOCS['root-v1'], DOCS['root-v2-keeps-keys']], targets: DOCS['t-c1-probe'], freshness: DOCS['f-c1-probe-root2'], packages: [DOCS['p-probe']] }
  assert.ok((await w.trust.refresh('c1')).ok)
  assert.equal(w.trust.health().root, 'production')
  w.gate.sweep()
  assert.ok(await w.gate.open('c1', REF))
})

test('tampered: bytes that are not the signed fingerprint are refused (kept with the signed fingerprint, or kept with their own)', async () => {
  const a = world()
  await a.trust.refresh('c1')
  fs.writeFileSync(path.join(a.folder, 'ui', 'index.html'), '<p>changed</p>\n')
  assert.equal(await a.gate.open('c1', REF), null)
  // Kept under the changed bytes' own fingerprint (a server handing other bytes): not in the list.
  const b = world({ fingerprint: 'e'.repeat(64) })
  await b.trust.refresh('c1')
  assert.equal(await b.gate.open('c1', REF), null)
})

test('stale freshness, a revocation or a floor above it: the open copy is dropped, its frames serve nothing, the renderer is told', async () => {
  const w = world()
  await w.trust.refresh('c1')
  const copy = await w.gate.open('c1', REF)
  assert.ok(copy)
  // The freshness document ran out: stopped at once.
  w.setNow(Date.parse('2026-11-24T00:00:00Z'))
  assert.equal(await w.get(copy.ref), 404)
  assert.deepEqual(w.dropped, ['c1'])
  assert.equal(await w.gate.open('c1', REF), null)
  w.setNow(NOW)
  // Back in time it opens again (a new ref); then a newer list without it: revoked.
  const again = await w.gate.open('c1', REF)
  assert.ok(again)
  w.answers.c1 = { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe-revoked'], freshness: DOCS['f-c1-probe-revoked'], packages: [DOCS['p-probe']] }
  await w.trust.refresh('c1')
  // Asked for again before anything swept: the copy held is not handed back.
  assert.equal(await w.gate.open('c1', REF), null)
  const third = world()
  await third.trust.refresh('c1')
  assert.ok(await third.gate.open('c1', REF))
  third.answers.c1 = w.answers.c1
  await third.trust.refresh('c1')
  assert.deepEqual(third.gate.sweep(), ['c1'])
  assert.deepEqual(third.dropped, ['c1'])
  assert.equal(await w.get(again.ref), 404)
  assert.equal(await w.gate.open('c1', REF), null)
  // A newer list carrying it under a floor above its version.
  w.answers.c1 = { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe-floor'], freshness: DOCS['f-c1-probe-floor'], packages: [DOCS['p-probe']] }
  await w.trust.refresh('c1')
  assert.equal(await w.gate.open('c1', REF), null)
  // A newer list no longer allowing the plugin at all.
  w.answers.c1 = { roots: [DOCS['root-v1']], targets: DOCS['t-c1-probe-dropped'], freshness: DOCS['f-c1-probe-dropped'], packages: [DOCS['p-probe']] }
  await w.trust.refresh('c1')
  assert.equal(await w.gate.open('c1', REF), null)
  assert.deepEqual(w.warnings.slice(-3).map(l => /\((.+)\)$/.exec(l)?.[1]), ['revoked', 'below-floor', 'not-in-list'])
})

test('whatever the switch: not kept any more, another account, a link or a folding collision in the folder → nothing', async () => {
  const w = world({ required: false })
  const copy = await w.gate.open('c1', REF)
  assert.ok(copy)
  assert.equal(copy.until, Infinity)
  assert.equal(await w.get(copy.ref), 200)
  // Signed out, then another account: the copy made for u1 is never handed out.
  w.setUser('u2')
  assert.equal(await w.get(copy.ref), 404)
  w.setUser('u1')
  // Kept again under another fingerprint (the same version fetched again with other bytes): the old copy is gone.
  const before = await w.gate.open('c1', REF)
  assert.ok(before)
  w.keptAs.fingerprint = 'e'.repeat(64)
  assert.equal(await w.get(before.ref), 404)
  w.keptAs.fingerprint = FP
  // The company turned it off (no longer kept for it).
  const second = await w.gate.open('c1', REF)
  assert.ok(second)
  w.kept.c1 = false
  assert.equal(await w.get(second.ref), 404)
  w.kept.c1 = true

  const linked = world({ required: false })
  const app = path.join(linked.folder, 'ui', 'index.html')
  const outside = path.join(linked.root, 'outside.html')
  fs.copyFileSync(app, outside)
  fs.rmSync(app)
  fs.symlinkSync(outside, app)
  assert.equal(await linked.gate.open('c1', REF), null)
  assert.match(linked.warnings.join('\n'), /\(not-a-file\)/)

  // Two names one Mac disk folds together: never a package (even when the bytes are listed).
  const folded = world({ required: false })
  const extra = path.join(folded.folder, 'ui', 'INDEX.html')
  try {
    fs.writeFileSync(extra, 'x', { flag: 'wx' })
  } catch {
    return // a case-insensitive disk already refuses the second name
  }
  assert.equal(await folded.gate.open('c1', REF), null)
})

test('what changed while the folder was read is asked again: a revocation or a re-fetch meanwhile opens nothing', async () => {
  const folder = path.join(makeTempDir('acb-plugin-gate-race-'), 'trust-probe@1.0.0')
  fs.cpSync(PROBE, folder, { recursive: true })
  // The trust answers yes once (before the read), then no (a revocation that arrived during the read).
  let asked = 0
  const revoking: PackageTrust = { packageMayRun: () => (++asked === 1 ? { ok: true, until: Infinity } : { ok: false, code: 'not-in-list' }) }
  const a = createPluginGate({ packages: { keptPackage: () => ({ folder, fingerprint: FP }) }, trust: revoking, who: () => 'u1', log: silent, timers: false })
  assert.equal(await a.open('c1', REF), null)
  // The store kept other bytes under the same version while this read (the second look sees another fingerprint).
  let looks = 0
  const b = createPluginGate({ packages: { keptPackage: () => ({ folder, fingerprint: ++looks === 1 ? FP : 'e'.repeat(64) }) }, trust: null, who: () => 'u1', log: silent, timers: false })
  assert.equal(await b.open('c1', REF), null)
  // Signed out (or another account) while it read: nothing is made for the account that left.
  let whoLooks = 0
  const c = createPluginGate({ packages: { keptPackage: () => ({ folder, fingerprint: FP }) }, trust: null, who: () => (++whoLooks === 1 ? 'u1' : 'u2'), log: silent, timers: false })
  assert.equal(await c.open('c1', REF), null)
})

test('a file that is no package path is never part of a copy, even under a fingerprint that counts it', async () => {
  const folder = path.join(makeTempDir('acb-plugin-gate-extra-'), 'trust-probe@1.0.0')
  fs.cpSync(PROBE, folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'run.sh'), 'echo hi\n')
  const fingerprint = pluginFingerprintV2(filesOf(folder), sha256Hex)
  const gate = createPluginGate({ packages: { keptPackage: () => ({ folder, fingerprint }) }, trust: null, who: () => 'u1', log: silent, timers: false })
  assert.equal(await gate.open('c1', REF), null)
})

test('the gate is the one way to a kept package: no other app code asks for its folder', () => {
  // A second reader of `<userData>/plugins/<id>@<version>/` would skip the signed list and read the disk, not the copy.
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const askers: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(full); continue }
      if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) continue
      const rel = path.relative(root, full).split(path.sep).join('/')
      if (/\bkeptPackage\s*\(|\.folderOf\s*\(/.test(fs.readFileSync(full, 'utf8'))) askers.push(rel)
    }
  }
  for (const top of ['electron', 'src', 'shared']) walk(path.join(root, top))
  // main.ts only hands the store's answer to the gate it makes; store.ts answers it.
  assert.deepEqual(askers.sort(), ['electron/features/plugins/gate.ts', 'electron/features/plugins/store.ts', 'electron/main.ts'])
})
