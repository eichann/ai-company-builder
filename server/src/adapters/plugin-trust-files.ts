/**
 * `<PLUGINS_DIR>/trust/` on disk (ports/plugin-trust.ts, `.claude/rules/plugin-trust.md` "P2"):
 * `root/<version>.json`, `targets/company-<id>.json`, `freshness/company-<id>.json` and the release
 * certificates `packages/<name>.json` (every company's alike), put there by
 * the operator's tool (`cli/plugin-trust.ts install`), which swaps `trust` (a symbolic link to a
 * dot folder) in one rename. Read again on every call, like `stopped`; nothing here writes.
 *
 * - A company's file name is built only by `companyTrustFiles` (a company id the core accepts):
 *   no other company's file can be named from a request.
 * - Only `trust` itself may be a link (the install's swap). Every step below it is `lstat`ed: the
 *   folders must be real folders and every file a plain file (no link anywhere), at most
 *   1 MiB each, at most `MAX_TRUST_ROOTS` roots and `MAX_TRUST_CERTIFICATES` certificates
 *   (`packages/` may be missing: no certificate yet). Anything else is left out and its path reported.
 * - `stamp(companyId)`: the same places' `lstat` (no reads), so the service reads and verifies again
 *   only when something changed.
 */
import { lstat, readdir, readFile, realpath, stat } from 'fs/promises'
import { join } from 'path'
import {
  MAX_TRUST_CERTIFICATES, MAX_TRUST_ROOTS, TRUST_CERTIFICATE_FILE_RE, TRUST_ROOT_FILE_RE, companyTrustFiles,
} from '../../shared/core/plugin-trust-distribution'
import type { PluginTrustFiles } from '../ports/plugin-trust'

const MAX_TRUST_FILE_BYTES = 1024 * 1024
const SUBFOLDERS = ['root', 'targets', 'freshness', 'packages'] as const

class NotPlain extends Error {}

/** null = no such file; throws when it exists but is not a plain readable file within the size. */
async function readPlain(path: string): Promise<string | null> {
  let st
  try { st = await lstat(path) } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  if (!st.isFile() || st.size > MAX_TRUST_FILE_BYTES) throw new NotPlain('not a plain file within the size')
  return readFile(path, 'utf8')
}

/** A real folder (not a link) → true; missing → false; anything else throws. */
async function realFolder(path: string): Promise<boolean> {
  let st
  try { st = await lstat(path) } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
  if (!st.isDirectory()) throw new NotPlain('not a real folder')
  return true
}

const statLine = async (path: string): Promise<string> => {
  try { const s = await lstat(path); return `${s.ino}:${s.size}:${s.mtimeMs}:${s.mode}` } catch { return '-' }
}

export function diskPluginTrustFiles(pluginsDir: string | null): PluginTrustFiles {
  return {
    async read(companyId) {
      if (!pluginsDir) return null
      const base = join(pluginsDir, 'trust')
      // `trust` itself may be the operator's link to the current dot folder; everything inside is checked step by step.
      const top = await stat(base).catch(() => null)
      if (!top?.isDirectory()) return null
      const problems: string[] = []
      const ok: Record<string, boolean> = {}
      for (const sub of SUBFOLDERS) {
        try { ok[sub] = await realFolder(join(base, sub)) } catch { ok[sub] = false; problems.push(`${sub}/`) }
      }
      const roots: string[] = []
      let names: string[] = []
      if (ok.root) {
        try { names = (await readdir(join(base, 'root'))).filter(n => TRUST_ROOT_FILE_RE.test(n)).sort() } catch { problems.push('root/') }
      }
      for (const name of names.slice(0, MAX_TRUST_ROOTS)) {
        try {
          const text = await readPlain(join(base, 'root', name))
          if (text !== null) roots.push(text)
        } catch { problems.push(`root/${name}`) }
      }
      // The certificates are all or nothing: one left out could be the one that conflicts with another
      // (a release two certificates say differently never runs), so any certificate that cannot be read,
      // or more than MAX_TRUST_CERTIFICATES, hands out none.
      let packages: string[] = []
      let certNames: string[] = []
      let certsWhole = true
      if (ok.packages) {
        try { certNames = (await readdir(join(base, 'packages'))).filter(n => TRUST_CERTIFICATE_FILE_RE.test(n)).sort() } catch { problems.push('packages/'); certsWhole = false }
      }
      if (certNames.length > MAX_TRUST_CERTIFICATES) { problems.push(`packages/ (more than ${MAX_TRUST_CERTIFICATES})`); certNames = []; certsWhole = false }
      for (const name of certNames) {
        try {
          const text = await readPlain(join(base, 'packages', name))
          if (text !== null) packages.push(text)
        } catch { problems.push(`packages/${name}`); certsWhole = false }
      }
      if (!certsWhole) packages = []
      const files = companyTrustFiles(companyId)
      if (!files) return { roots, targets: null, freshness: null, packages, problems }
      const one = async (rel: string): Promise<string | null> => {
        if (!ok[rel.split('/')[0]]) return null
        try { return await readPlain(join(base, ...rel.split('/'))) } catch { problems.push(rel); return null }
      }
      const targets = await one(files.targets)
      const freshness = await one(files.freshness)
      return { roots, targets, freshness, packages, problems }
    },
    async stamp(companyId) {
      if (!pluginsDir) return 'none'
      const base = join(pluginsDir, 'trust')
      const target = await realpath(base).catch(() => '-')
      const parts = [target, ...await Promise.all(SUBFOLDERS.map(s => statLine(join(base, s))))]
      let names: string[] = []
      try { names = (await readdir(join(base, 'root'))).sort() } catch { /* stamped as missing */ }
      for (const n of names.slice(0, MAX_TRUST_ROOTS + 1)) parts.push(`${n}=${await statLine(join(base, 'root', n))}`)
      let certs: string[] = []
      try { certs = (await readdir(join(base, 'packages'))).sort() } catch { /* stamped as missing */ }
      for (const n of certs.slice(0, MAX_TRUST_CERTIFICATES + 1)) parts.push(`packages/${n}=${await statLine(join(base, 'packages', n))}`)
      const files = companyTrustFiles(companyId)
      if (files) for (const rel of [files.targets, files.freshness]) parts.push(`${rel}=${await statLine(join(base, ...rel.split('/')))}`)
      return parts.join('|')
    },
  }
}
