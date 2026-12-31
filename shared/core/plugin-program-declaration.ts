/**
 * A business plugin's program (`programs` in `plugin.yaml`; owner 2026-12-30): the plugin's own JavaScript that the
 * member's AI runs on files of the company folder, on the member's PC. The app holds only the closed place it runs in
 * and the carrying of bytes in and out (plugin-program-run.ts); what is done to the bytes is the plugin's. Not a
 * 業務の関数 (`compute`): that one is pure, on values and records, and runs on the server.
 *
 * ```yaml
 * programs:
 *   bundle_receipts:
 *     label: 領収書をまとめる
 *     description: 明細の順に渡す
 *     input:
 *       files: { kind: files }        # company paths; the program gets each file's name and bytes, in this order
 *       title: { kind: text }
 *     function: programs/bundle-receipts.js
 * ```
 *
 * `async function main(input)` answers `{ files: [{ name, data }], note? }`. No format of a file is part of this.
 */
import { PROGRAM_FILE_RE } from './plugin-package-paths'
import { ATTACH_LIMITS, attachFileName } from './attach-limits'
import { COMPUTE_VALUE_KINDS, type ComputeValueKind } from './plugin-compute-declaration'
import { isStr, unknownKeys } from './plugin-declaration-rules'
import { ONTOLOGY_NAME_RE } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'

export type ProgramInputKind = ComputeValueKind | 'files'
export interface PluginProgram {
  label: string
  description: string | null
  input: Record<string, { kind: ProgramInputKind; label: string | null }>
  file: string
}

export const PROGRAM_LIMITS = {
  programs: 10,
  inputs: 10,
  /** The program's file, a library it carries included (UTF-8 bytes). */
  sourceBytes: 1024 * 1024,
  /** Files going into one run, each at most `ATTACH_LIMITS.fileBytes`. */
  inFiles: 30,
  inBytes: 40 * 1024 * 1024,
  /** Files coming out, each at most what can be attached afterwards. */
  outFiles: 5,
  outFileBytes: ATTACH_LIMITS.fileBytes,
  noteChars: 2000,
  /** The guest's whole memory, its bytes included: the engine's WebAssembly memory cannot grow past it. */
  memoryBytes: 256 * 1024 * 1024,
  /** The process that runs it, as the OS counts it. */
  processBytes: 768 * 1024 * 1024,
  runMs: 30_000,
} as const

/** What a program may write: files a person opens to look at. Nothing a computer or an AI takes as instructions. */
export const PROGRAM_OUTPUT_EXTENSIONS = ['pdf', 'png', 'jpg', 'jpeg', 'csv', 'txt'] as const

/** A name a program may give a file it made, as it is written; null: not one. */
export function programOutputName(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 120) return null
  const name = attachFileName(raw)
  if (name !== raw.normalize('NFC') || name.startsWith('.') || /[:*?"<>|]/.test(name) || /[. ]$/.test(name)) return null
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase()
  return ext !== undefined && (PROGRAM_OUTPUT_EXTENSIONS as readonly string[]).includes(ext) ? name : null
}

export { PROGRAM_FILE_RE }

const PREFIX = 'run-'
/** The AI's tool name; null when longer than an agent takes (64). */
export function programToolName(pluginId: string, name: string): string | null {
  const tool = `${pluginId}__${PREFIX}${name}`
  return tool.length <= 64 ? tool : null
}
/** The program a tool name of `pluginId` runs; null: it is not one. */
export function programOfTool(tool: string, pluginId: string): string | null {
  const start = `${pluginId}__${PREFIX}`
  const name = tool.startsWith(start) ? tool.slice(start.length) : ''
  return ONTOLOGY_NAME_RE.test(name) ? name : null
}

export function parsePrograms(v: YamlValue | undefined, err: (m: string) => void): Record<string, PluginProgram> | undefined {
  if (v === undefined) return undefined
  if (!isYamlMap(v)) { err('programs は「名前: { label, input, function }」の形で書いてください'); return undefined }
  if (Object.keys(v).length > PROGRAM_LIMITS.programs) err(`programs は ${PROGRAM_LIMITS.programs} 個までです`)
  const kinds: readonly string[] = [...COMPUTE_VALUE_KINDS, 'files']
  const out: Record<string, PluginProgram> = {}
  for (const [name, p] of Object.entries(v)) {
    const where = `プログラム「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`プログラムの名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(p)) { err(`${where}は { label, input, function } の形で書いてください`); continue }
    unknownKeys(`${where}: `, p, ['label', 'description', 'input', 'function'], err)
    if (!isStr(p.label)) err(`${where}の label（画面に出す名前）を書いてください`)
    if (p.description !== undefined && !isStr(p.description)) err(`${where}の description は文字で書いてください`)
    const input: PluginProgram['input'] = {}
    if (p.input !== undefined && !isYamlMap(p.input)) err(`${where}の input は「名前: { kind: ${kinds.join(' / ')} }」の形で書いてください`)
    else {
      if (Object.keys(p.input ?? {}).length > PROGRAM_LIMITS.inputs) err(`${where}の input は ${PROGRAM_LIMITS.inputs} 個までです`)
      for (const [k, spec] of Object.entries((p.input ?? {}) as Record<string, YamlValue>)) {
        if (!ONTOLOGY_NAME_RE.test(k)) { err(`${where}の input の名前「${k}」は英小文字・数字・_ で書いてください`); continue }
        if (!isYamlMap(spec) || typeof spec.kind !== 'string' || !kinds.includes(spec.kind)) { err(`${where}の input「${k}」の kind は ${kinds.join(' / ')} のどれかです`); continue }
        unknownKeys(`${where}の input「${k}」: `, spec, ['kind', 'label'], err)
        input[k] = { kind: spec.kind as ProgramInputKind, label: isStr(spec.label) ? spec.label : null }
      }
    }
    if (typeof p.function !== 'string' || !PROGRAM_FILE_RE.test(p.function)) { err(`${where}の function は programs/<名前>.js です（英小文字・数字・_ -）`); continue }
    out[name] = { label: isStr(p.label) ? p.label : name, description: isStr(p.description) ? p.description : null, input, file: p.function }
  }
  return out
}

/** The checks that need the package: each program's file is there, and `programs/` holds only the files named. */
export function programProblems(programs: Readonly<Record<string, PluginProgram>> | undefined, files: Readonly<Record<string, string>>): string[] {
  const errors: string[] = []
  const named = new Set<string>()
  for (const [name, p] of Object.entries(programs ?? {})) {
    named.add(p.file)
    const text = Object.prototype.hasOwnProperty.call(files, p.file) ? files[p.file] : undefined
    if (text === undefined) { errors.push(`プログラム「${name}」の function「${p.file}」がありません`); continue }
    if (new TextEncoder().encode(text).length > PROGRAM_LIMITS.sourceBytes) errors.push(`${p.file}: プログラムのファイルは ${PROGRAM_LIMITS.sourceBytes / 1024 / 1024} MB までです`)
    // A bundled file sets it as `globalThis.main`; whether it is a function is found out when it runs.
    if (!/\bmain\b/.test(text)) errors.push(`${p.file}: function main(input) { … } を書いてください`)
  }
  for (const f of Object.keys(files)) if (!named.has(f)) errors.push(`${f}: programs のどれからも使われていません（使わないなら消してください）`)
  return errors
}
