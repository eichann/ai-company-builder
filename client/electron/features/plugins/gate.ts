/**
 * P4, the one gate before any package code or screen (`.claude/rules/plugin-trust.md` "P4"; design
 * 署名の検証 v3 §7–§8). Everything of a kept package the app uses — a screen's files served on
 * `acb-plugin://<ref>/ui/…`, the declaration the four slots read, a step's procedure — comes from
 * a **trusted copy** only this module makes:
 *
 * 1. the package is kept for this company of the signed-in account now (`keptPackage`);
 * 2. its folder is read once into memory: `lstat` on every entry, regular files only (a link or
 *    anything else refuses the package), package paths only, no two paths one disk would fold
 *    together (case, NFC), the shelf's bounds;
 * 3. the bytes' fingerprint v2 equals the one the package was kept with (the policy's);
 * 4. when signatures are required (`trust` given: a build carrying the production root), this
 *    company's accepted, fresh signed list names the plugin and neither revokes the version nor puts
 *    it below the floor, and a release certificate a signer the list trusts for the plugin signed
 *    carries `id@version` with that fingerprint, for this app's version (`packageMayRun` → `until`,
 *    the earliest of root, list and freshness); and the declaration in the bytes read says this
 *    `id`, this `version` and that this company may use it (`available_to`) — a certificate is the
 *    same for every company, so a company-only release is held to its companies here.
 *
 * The copy is frozen (the bytes read at 2, never the disk again) and named by a 128-bit random ref.
 * `resolve(ref)` re-asks 1 and 4 and the clock every time, so a revocation, a newer list, staleness,
 * the company switching the package off or another account signing in drop it; a sweep every 30 s
 * and a timer at the earliest `until` drop what no request asked about, and `onDropped` tells the
 * renderer to ask for its screens again (their frames are then removed). Nothing here throws on a
 * package's content; a refusal is logged by package name and reason code only.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { pathKey } from '../../../../shared/core/paths'
import { pluginFingerprintV2 } from '../../../../shared/core/plugin-fingerprint'
import { isPluginPackagePath } from '../../../../shared/core/plugin-package-paths'
import { pluginAvailableTo } from '../../../../shared/core/plugin-declaration'
import { parsePluginManifest } from '../../../../shared/core/plugin-manifest'
import type { SignedPackageAsk } from '../../../../shared/core/plugin-trust'
import type { PluginPackageRef } from '../../../shared/plugin-bridge'
import { pluginPackageName } from '../../../shared/plugin-packages'

export interface KeptPackageSource {
  /** A kept package listed for this company of the signed-in account now, with the fingerprint it was kept with. */
  keptPackage(pluginId: string, version: string, companyId: string): { folder: string; fingerprint: string } | null
}

/** Signatures, when required: until when this package may run for this company (the app's trust, `trust.ts`). */
export interface PackageTrust {
  packageMayRun(companyId: string, pkg: SignedPackageAsk): { ok: true; until: number } | { ok: false; code: string }
}

export interface PluginGateDeps {
  packages: KeptPackageSource
  /** null: signatures not required (a build carrying the development root, `pluginSignaturesRequired`). */
  trust: PackageTrust | null
  /** Who is signed in where (account × server); a copy made for another is never handed out. */
  who: () => string | null
  /** A copy was dropped (revoked, stale, switched off): the company's screens must be asked again. */
  onDropped?: (companyId: string) => void
  now?: () => number
  newRef?: () => string
  log?: Pick<Console, 'warn'>
  /** Tests: no timers. */
  timers?: boolean
}

/** A package as the gate let it through: its frozen files. Made only here. */
export interface TrustedCopy {
  readonly ref: string
  readonly companyId: string
  readonly id: string
  readonly version: string
  readonly fingerprint: string
  readonly files: ReadonlyMap<string, Uint8Array>
  /** When it stops (ms; Infinity when signatures are not required). */
  readonly until: number
}

interface Held extends TrustedCopy { readonly who: string }

/** The shelf's bounds (plugins.md "Package folders"), so a filled folder is not read forever. */
const MAX_FILES = 400
const MAX_TOTAL_BYTES = 12 * 1024 * 1024
export const PLUGIN_GATE_SWEEP_MS = 30_000
export const PLUGIN_REF_RE = /^[0-9a-f]{32}$/

const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')

type ReadResult = { ok: true; files: Map<string, Uint8Array> } | { ok: false; code: string }

/** The whole folder, read once: regular files only, package paths only, no folding collisions, bounded. */
async function readPackage(folder: string): Promise<ReadResult> {
  const files = new Map<string, Uint8Array>()
  const keys = new Set<string>()
  let total = 0
  async function walk(dir: string, rel: string): Promise<string | null> {
    const names = await fs.readdir(dir)
    for (const name of names) {
      const relPath = rel ? `${rel}/${name}` : name
      const full = path.join(dir, name)
      const st = await fs.lstat(full)
      const key = pathKey(relPath)
      if (keys.has(key)) return 'path-collision'
      keys.add(key)
      if (st.isDirectory()) {
        const inner = await walk(full, relPath)
        if (inner) return inner
        continue
      }
      if (!st.isFile()) return 'not-a-file'
      if (!isPluginPackagePath(relPath)) return 'not-a-package-path'
      if (files.size >= MAX_FILES) return 'too-many-files'
      total += st.size
      if (total > MAX_TOTAL_BYTES) return 'too-large'
      const bytes = new Uint8Array(await fs.readFile(full))
      if (bytes.length !== st.size) return 'changed-while-read'
      files.set(relPath, bytes)
    }
    return null
  }
  try {
    const st = await fs.lstat(folder)
    if (!st.isDirectory()) return { ok: false, code: 'not-a-folder' }
    const problem = await walk(folder, '')
    return problem ? { ok: false, code: problem } : { ok: true, files }
  } catch {
    return { ok: false, code: 'unreadable' }
  }
}

export function createPluginGate(deps: PluginGateDeps) {
  const log = deps.log ?? console
  const now = deps.now ?? Date.now
  const newRef = deps.newRef ?? (() => randomBytes(16).toString('hex'))
  const byRef = new Map<string, Held>()
  const byPackage = new Map<string, string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const packageKey = (who: string, companyId: string, id: string, version: string, fingerprint: string) =>
    `${who}\0${companyId}\0${id}@${version}\0${fingerprint}`

  const warn = (ref: PluginPackageRef, code: string) => log.warn(`[plugins] ${pluginPackageName(ref)}: not opened (${code})`)

  /** Signatures, when required: until when it may run, or the refusal's code. */
  function mayRun(companyId: string, ask: SignedPackageAsk): { ok: true; until: number } | { ok: false; code: string } {
    if (!deps.trust) return { ok: true, until: Infinity }
    const r = deps.trust.packageMayRun(companyId, ask)
    return r.ok ? { ok: true, until: r.until } : { ok: false, code: r.code }
  }

  /** Is this copy still one the gate would make now (the files aside: they are the copy's)? */
  function stillValid(c: Held): boolean {
    if (deps.who() !== c.who) return false
    const kept = deps.packages.keptPackage(c.id, c.version, c.companyId)
    if (!kept || kept.fingerprint !== c.fingerprint) return false
    return mayRun(c.companyId, { id: c.id, version: c.version, fingerprint: c.fingerprint }).ok
  }

  function drop(c: Held): void {
    byRef.delete(c.ref)
    // Two opens at once may have made two copies: only forget the package's entry when it still names this one.
    const k = packageKey(c.who, c.companyId, c.id, c.version, c.fingerprint)
    if (byPackage.get(k) === c.ref) byPackage.delete(k)
  }

  function schedule(): void {
    if (deps.timers === false) return
    if (timer) clearTimeout(timer)
    let next = now() + PLUGIN_GATE_SWEEP_MS
    for (const c of byRef.values()) next = Math.min(next, c.until)
    timer = setTimeout(() => { timer = null; sweep() }, Math.max(0, next - now()))
    timer.unref?.()
  }

  /** Drop every copy that is no longer valid; tell each company concerned once. */
  function sweep(): string[] {
    const companies = new Set<string>()
    for (const c of [...byRef.values()]) {
      if (stillValid(c)) continue
      drop(c)
      companies.add(c.companyId)
    }
    for (const companyId of companies) deps.onDropped?.(companyId)
    if (byRef.size > 0) schedule()
    return [...companies]
  }

  return {
    /** The trusted copy of a package for this company, made (or reused) through every check; null = refused. */
    async open(companyId: string, ref: PluginPackageRef): Promise<TrustedCopy | null> {
      const who = deps.who()
      if (!who) return null
      const kept = deps.packages.keptPackage(ref.id, ref.version, companyId)
      if (!kept) return null
      const existing = byRef.get(byPackage.get(packageKey(who, companyId, ref.id, ref.version, kept.fingerprint)) ?? '')
      if (existing) {
        if (stillValid(existing)) return existing
        drop(existing)
      }
      // Trust first: an unsigned package's files are not even read.
      const ask = { id: ref.id, version: ref.version, fingerprint: kept.fingerprint }
      const before = mayRun(companyId, ask)
      if (!before.ok) { warn(ref, before.code); return null }
      const read = await readPackage(kept.folder)
      if (!read.ok) { warn(ref, read.code); return null }
      let fingerprint: string
      try {
        fingerprint = pluginFingerprintV2([...read.files].map(([p, bytes]) => ({ path: p, bytes })), sha256Hex)
      } catch {
        warn(ref, 'unreadable-listing')
        return null
      }
      if (fingerprint !== kept.fingerprint) { warn(ref, 'other-fingerprint'); return null }
      if (deps.trust) {
        const declared = declarationProblem(read.files, ref, companyId)
        if (declared) { warn(ref, declared); return null }
      }
      // Asked again after the read: what was decided before the await may have changed.
      if (deps.who() !== who) return null
      const keptNow = deps.packages.keptPackage(ref.id, ref.version, companyId)
      if (!keptNow || keptNow.fingerprint !== kept.fingerprint) { warn(ref, 'changed-meanwhile'); return null }
      const run = mayRun(companyId, ask)
      if (!run.ok) { warn(ref, run.code); return null }
      const copy: Held = Object.freeze({
        ref: newRef(), who, companyId, id: ref.id, version: ref.version, fingerprint, until: run.until,
        files: read.files as ReadonlyMap<string, Uint8Array>,
      })
      byRef.set(copy.ref, copy)
      byPackage.set(packageKey(who, companyId, ref.id, ref.version, fingerprint), copy.ref)
      schedule()
      return copy
    },
    /** The copy a ref names, only while it is still valid (else dropped). */
    resolve(ref: string): TrustedCopy | null {
      const c = byRef.get(ref)
      if (!c) return null
      if (stillValid(c)) return c
      drop(c)
      deps.onDropped?.(c.companyId)
      return null
    },
    sweep,
    /** Drop everything (sign-out, another server). */
    forgetAll(): void {
      byRef.clear()
      byPackage.clear()
      if (timer) { clearTimeout(timer); timer = null }
    },
    stop(): void {
      if (timer) { clearTimeout(timer); timer = null }
    },
  }
}

export type PluginGate = ReturnType<typeof createPluginGate>

/**
 * The declaration in the bytes read (signed with them): it must be this package's `id` and `version`
 * and let this company use it (`available_to`). A code only, never the file's content.
 */
function declarationProblem(files: ReadonlyMap<string, Uint8Array>, ref: PluginPackageRef, companyId: string): string | null {
  const bytes = files.get('plugin.yaml')
  if (!bytes) return 'no-declaration'
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { return 'unreadable-declaration' }
  const parsed = parsePluginManifest(text)
  if (!parsed.ok) return 'unreadable-declaration'
  if (parsed.value.id !== ref.id || parsed.value.version !== ref.version) return 'other-declaration'
  if (!pluginAvailableTo(parsed.value, companyId)) return 'not-available-to-company'
  return null
}
