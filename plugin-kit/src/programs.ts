/**
 * `acb-kit program`: a plugin's program (`programs/<name>.js`) run on files of this computer with the app's own runner
 * (shared/core/plugin-program-run.ts) and memory cap, so what works here works in the app. The app runs it in a process
 * of its own that it can kill; the kit does not.
 */
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import releaseSync from '@jitl/quickjs-wasmfile-release-sync'
import { ATTACH_LIMITS } from '../../shared/core/attach-limits'
import { parsePluginManifest } from '../../shared/core/plugin-manifest'
import { PROGRAM_LIMITS } from '../../shared/core/plugin-program-declaration'
import { runProgram, type ProgramInput, type ProgramResult } from '../../shared/core/plugin-program-run'

export async function runPackagedProgram(source: string, input: ProgramInput): Promise<ProgramResult> {
  const wasmMemory = new WebAssembly.Memory({ initial: 256, maximum: PROGRAM_LIMITS.memoryBytes / 65536 })
  return runProgram(await newQuickJSWASMModuleFromVariant(newVariant(releaseSync, { wasmMemory })), source, input)
}

export async function runProgramCommand(dir: string, name: string, paths: string[], values: unknown, out: unknown): Promise<number> {
  const manifest = parsePluginManifest(readFileSync(join(dir, 'plugin.yaml'), 'utf8'))
  if (!manifest.ok) { console.error(manifest.errors.join('\n')); return 1 }
  const program = manifest.value.programs?.[name]
  if (!program) { console.error(`プログラム「${name}」は plugin.yaml にありません`); return 1 }
  const given = typeof values === 'string' ? JSON.parse(values) as ProgramInput['values'] : {}
  const input: ProgramInput = { values: {}, files: {} }
  const filesKeys = Object.entries(program.input).filter(([, i]) => i.kind === 'files').map(([k]) => k)
  for (const [key, spec] of Object.entries(program.input)) {
    if (spec.kind !== 'files') input.values[key] = given[key] ?? null
    else input.files[key] = []
  }
  // The app's limits, before anything is read.
  const sizes = paths.map(p => statSync(p).size)
  if (paths.length > PROGRAM_LIMITS.inFiles || sizes.some(n => n > ATTACH_LIMITS.fileBytes) || sizes.reduce((a, b) => a + b, 0) > PROGRAM_LIMITS.inBytes) {
    console.error(`ファイルが多すぎるか大きすぎます（${PROGRAM_LIMITS.inFiles} 個まで、1つ 10 MB、合わせて ${PROGRAM_LIMITS.inBytes / 1024 / 1024} MB まで）`)
    return 1
  }
  // All the files go to the first `files` input.
  if (filesKeys.length > 0) input.files[filesKeys[0]] = paths.map(p => ({ name: basename(p), data: new Uint8Array(readFileSync(p)) }))
  const ran = await runPackagedProgram(readFileSync(join(dir, program.file), 'utf8'), input)
  if (!ran.ok) { console.error(`止まりました（${ran.reason}）: ${ran.message}`); return 1 }
  const to = resolve(typeof out === 'string' ? out : '.acb-kit/program')
  mkdirSync(to, { recursive: true })
  // Never over a file already there (the folder may be the inputs' own).
  const there = ran.files.filter(f => existsSync(join(to, f.name)))
  if (there.length > 0) { console.error(`同じ名前のファイルがあるので書きません: ${there.map(f => join(to, f.name)).join('、')}`); return 1 }
  for (const f of ran.files) { writeFileSync(join(to, f.name), f.bytes, { flag: 'wx' }); console.log(`作りました: ${join(to, f.name)}（${f.bytes.length} バイト）`) }
  if (ran.note) console.log(ran.note)
  return 0
}
