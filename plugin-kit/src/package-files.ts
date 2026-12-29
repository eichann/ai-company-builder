/**
 * Reads a plugin version folder (`<id>@<version>/`) the way the operator's shelf reads it
 * (server/src/adapters/plugin-shelf.ts): the same entries, names, depth and sizes, so a folder the kit
 * accepts is one the shelf accepts (tests/server-contract.test.ts reads the sample with both).
 * Unlike the shelf it does not stop at the first problem: every one is listed for the FDE.
 */
import { PACKAGE_MAX_BYTES } from '../../shared/core/plugin-package-paths'
import { PROGRAM_FILE_RE, PROGRAM_LIMITS } from '../../shared/core/plugin-program-declaration'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { PLUGIN_PACKAGE_DIR_RE, PLUGIN_SIGNATURE_FILE, pluginFingerprintV2 } from './contract'

/** The shelf's limits (plugins.md "Package folders", plugin-shelf.ts). */
export const SHELF_LIMITS = {
  fileBytes: 256 * 1024,
  uiFileBytes: 2 * 1024 * 1024,
  uiBytes: 10 * 1024 * 1024,
  types: 50,
  steps: 100,
  functions: 30,
  uiFiles: 200,
  uiDepth: 3,
} as const
const TYPE_FILE_RE = /^([a-z][a-z0-9_]{0,39})\.md$/
const STEP_FILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}\.md$/
const FUNCTION_FILE_RE = /^[a-z0-9][a-z0-9_-]{0,63}\.js$/
const UI_DIR_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const UI_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.(?:html|js|mjs|css|json|svg|png|jpg|jpeg|gif|webp|woff|woff2)$/

export interface PackageFiles {
  dir: string
  folderName: string
  manifest: string | null
  mapping: string | null
  types: Record<string, string>
  steps: Record<string, string>
  /** `functions/<file>.js` → its text (the 業務の関数). */
  functions: Record<string, string>
  /** `programs/<file>.js` → its text (run on a member's PC). */
  programs: Record<string, string>
  /** Paths under `ui/` (`ui/index.html`…). */
  ui: string[]
  /** The text of the `ui/` pages (`documents` fills the ones it names). */
  pages: Record<string, string>
  /** Every file with its bytes (fingerprint v2, the screens' server). */
  files: Array<{ path: string; bytes: Uint8Array }>
  /** What the shelf would refuse in the folder's layout (sentences for the FDE). */
  layoutProblems: string[]
}

const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex')

export function readPackageFolder(dir: string): PackageFiles {
  const out: PackageFiles = {
    dir, folderName: basename(dir.replace(/\/+$/, '')), manifest: null, mapping: null, types: {}, steps: {}, functions: {}, programs: {}, ui: [], pages: {}, files: [], layoutProblems: [],
  }
  const problem = (m: string) => out.layoutProblems.push(m)
  if (!PLUGIN_PACKAGE_DIR_RE.test(out.folderName)) problem(`フォルダ名「${out.folderName}」は <id>@<版>（例: sample-sales@0.1.0）にしてください`)
  const read = (rel: string, max: number): Uint8Array | null => {
    const st = lstatSync(join(dir, rel))
    if (st.isSymbolicLink() || !st.isFile()) { problem(`${rel}: ふつうのファイルではありません（リンクは使えません）`); return null }
    if (st.size > max) { problem(`${rel}: ${Math.round(max / 1024)} KB を超えています`); return null }
    const bytes = new Uint8Array(readFileSync(join(dir, rel)))
    out.files.push({ path: rel, bytes })
    return bytes
  }
  const text = (rel: string): string | null => {
    const b = read(rel, SHELF_LIMITS.fileBytes)
    return b === null ? null : Buffer.from(b).toString('utf8')
  }
  const folder = (rel: string): string[] => {
    const st = lstatSync(join(dir, rel))
    if (st.isSymbolicLink() || !st.isDirectory()) { problem(`${rel}: フォルダではありません`); return [] }
    return readdirSync(join(dir, rel)).sort()
  }
  let uiBytes = 0
  const walkUi = (rel: string, depth: number): void => {
    for (const name of folder(rel)) {
      const path = `${rel}/${name}`
      const st = lstatSync(join(dir, path))
      if (st.isDirectory() && !st.isSymbolicLink()) {
        if (depth >= SHELF_LIMITS.uiDepth || !UI_DIR_RE.test(name)) problem(`${path}: ui/ の中のフォルダは英数字の名前で、3段までです`)
        else walkUi(path, depth + 1)
        continue
      }
      if (!UI_FILE_RE.test(name)) { problem(`${path}: ui/ に置けるのは html・js・mjs・css・json・画像・フォントだけです`); continue }
      if (out.ui.length >= SHELF_LIMITS.uiFiles) { problem(`ui/ のファイルが ${SHELF_LIMITS.uiFiles} を超えています`); return }
      const bytes = read(path, SHELF_LIMITS.uiFileBytes)
      if (bytes === null) continue
      uiBytes += bytes.length
      out.ui.push(path)
      if (name.endsWith('.html')) out.pages[path] = Buffer.from(bytes).toString('utf8')
    }
  }
  for (const name of readdirSync(dir).sort()) {
    if (name === 'plugin.yaml') { out.manifest = text(name); continue }
    if (name === 'mapping.yaml') { out.mapping = text(name); continue }
    if (name === PLUGIN_SIGNATURE_FILE) { text(name); continue }
    if (name === 'types') {
      const entries = folder(name)
      if (entries.length > SHELF_LIMITS.types) problem(`types/ のファイルが ${SHELF_LIMITS.types} を超えています`)
      for (const t of entries) {
        const m = TYPE_FILE_RE.exec(t)
        if (!m) { problem(`types/${t}: types/ に置けるのは <英小文字の名前>.md だけです`); continue }
        const v = text(`types/${t}`)
        if (v !== null) out.types[m[1]] = v
      }
      continue
    }
    if (name === 'steps') {
      const entries = folder(name)
      if (entries.length > SHELF_LIMITS.steps) problem(`steps/ のファイルが ${SHELF_LIMITS.steps} を超えています`)
      for (const f of entries) {
        if (!STEP_FILE_RE.test(f)) { problem(`steps/${f}: steps/ に置けるのは <名前>.md だけです`); continue }
        const v = text(`steps/${f}`)
        if (v !== null) out.steps[`steps/${f}`] = v
      }
      continue
    }
    if (name === 'functions') {
      const entries = folder(name)
      if (entries.length > SHELF_LIMITS.functions) problem(`functions/ のファイルが ${SHELF_LIMITS.functions} を超えています`)
      for (const f of entries) {
        if (!FUNCTION_FILE_RE.test(f)) { problem(`functions/${f}: functions/ に置けるのは <名前>.js だけです`); continue }
        const v = text(`functions/${f}`)
        if (v !== null) out.functions[`functions/${f}`] = v
      }
      continue
    }
    if (name === 'programs') {
      for (const f of folder(name)) {
        if (!PROGRAM_FILE_RE.test(`programs/${f}`)) { problem(`programs/${f}: programs/ に置けるのは <名前>.js だけです`); continue }
        const bytes = read(`programs/${f}`, PROGRAM_LIMITS.sourceBytes)
        if (bytes) out.programs[`programs/${f}`] = Buffer.from(bytes).toString('utf8')
      }
      continue
    }
    if (name === 'ui') { walkUi('ui', 0); continue }
    if (name === 'scripts') { problem('scripts/ は置けません（包みはプログラムを持ちません）'); continue }
    problem(`${name}: 包みに置けるのは plugin.yaml・mapping.yaml・types/・steps/・functions/・programs/・ui/・signature.yaml だけです`)
  }
  const programBytes = out.files.filter(f => f.path.startsWith('programs/')).reduce((n, f) => n + f.bytes.length, 0)
  if (uiBytes + programBytes > SHELF_LIMITS.uiBytes) problem('ui/ と programs/ が合わせて 10 MB を超えています')
  if (programBytes > 0 && out.files.reduce((n, f) => n + f.bytes.length, 0) > PACKAGE_MAX_BYTES) problem('包みが合わせて 12 MB を超えています')
  if (out.manifest === null) problem('plugin.yaml がありません')
  return out
}

/** Fingerprint v2 of the folder: what the operator's lock line and every company's install pin. */
export function fingerprintOf(pkg: PackageFiles): string {
  return pluginFingerprintV2(pkg.files, sha256Hex)
}
