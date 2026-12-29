/**
 * Running a plugin's program (plugin-program-declaration.ts): one copy for the app's process and the kit, each handing in
 * a QuickJS module whose WebAssembly memory cannot grow past `memoryBytes`. **No host function is added**: the program
 * gets its values and the files' bytes, and only what `main` returns comes back — no file, network, timer or module
 * loader is there to reach. `console` is a stub of the guest's own (libraries call it).
 */
import { PROGRAM_LIMITS, programOutputName } from './plugin-program-declaration'

export interface ProgramInput {
  values: Record<string, string | number | boolean | null>
  files: Record<string, Array<{ name: string; data: Uint8Array }>>
}
export type ProgramFailure = 'timeout' | 'memory' | 'error' | 'output'
export type ProgramResult =
  | { ok: true; files: Array<{ name: string; bytes: Uint8Array }>; note: string | null }
  | { ok: false; reason: ProgramFailure; message: string }

/** The few calls of quickjs-emscripten this needs (typed here: the core imports no package). */
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface ProgramEngineModule { newRuntime(): any }

const failed = (reason: ProgramFailure, message: string): ProgramResult => ({ ok: false, reason, message: message.slice(0, 300) })

/** Guest code: build `input` from what the host set, call `main`, and lay its answer out as one JSON text and buffers. */
const DRIVER = `(async () => {
  const given = JSON.parse(__acbIn)
  const input = Object.assign({}, given.values)
  let at = 0
  for (const [key, names] of given.files) input[key] = names.map(name => ({ name, data: __acbBytes[at++] }))
  const answer = await __acbMain(input)
  const files = answer && Array.isArray(answer.files) ? answer.files : null
  if (!files || files.length > ${PROGRAM_LIMITS.outFiles}) throw new Error('main は { files: [{ name, data }] } を返します（${PROGRAM_LIMITS.outFiles} 個まで）')
  const out = files.map(f => f.data instanceof ArrayBuffer ? f.data : f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength))
  return { meta: JSON.stringify({ names: files.map(f => f.name), note: answer.note }), out, sizes: JSON.stringify(out.map(b => b.byteLength)) }
})()`

export async function runProgram(module: ProgramEngineModule, source: string, input: ProgramInput, ms: number = PROGRAM_LIMITS.runMs): Promise<ProgramResult> {
  const deadline = Date.now() + ms
  let timedOut = false
  const over = () => timedOut || Date.now() > deadline
  try {
    const runtime = module.newRuntime()
    // Holds one allocation, not their sum (measured with this build): the sum is the WebAssembly memory's maximum.
    runtime.setMemoryLimit(PROGRAM_LIMITS.memoryBytes)
    runtime.setMaxStackSize(512 * 1024)
    runtime.setInterruptHandler(() => (timedOut = Date.now() > deadline))
    const vm = runtime.newContext()
    const guest = (error: any): ProgramResult => {
      const e = vm.dump(error)
      const message = String(e?.message ?? e)
      return over() ? failed('timeout', 'timeout') : failed(/memory|allocation/i.test(message) ? 'memory' : 'error', message)
    }
    const set = (name: string, handle: any) => { vm.setProp(vm.global, name, handle); handle.dispose() }

    const loaded = vm.evalCode(
      'globalThis.console = { log() {}, info() {}, warn() {}, error() {}, debug() {} };\n' +
      `globalThis.__acbMain = (function () {\n${source}\n;return typeof main === "function" ? main : undefined\n})();\n` +
      'if (typeof __acbMain !== "function") throw new Error("function main がありません");',
      'program.js')
    if (loaded.error) return guest(loaded.error)

    const buffers = vm.newArray()
    let at = 0
    for (const list of Object.values(input.files)) {
      for (const file of list) {
        const handle = vm.newArrayBuffer(file.data.slice().buffer)
        vm.setProp(buffers, at++, handle)
        handle.dispose()
      }
    }
    set('__acbBytes', buffers)
    set('__acbIn', vm.newString(JSON.stringify({ values: input.values, files: Object.entries(input.files).map(([k, l]) => [k, l.map(f => f.name)]) })))

    const called = vm.evalCode(DRIVER, 'driver.js')
    if (called.error) return guest(called.error)
    const jobs = runtime.executePendingJobs()
    if (jobs.error) return guest(jobs.error)
    const state = vm.getPromiseState(called.value)
    if (state.type === 'rejected') return guest(state.error)
    // Nothing outside can resolve it: a promise still waiting never ends.
    if (state.type !== 'fulfilled') return over() ? failed('timeout', 'timeout') : failed('error', 'main が終わりませんでした')

    const answer = state.value
    const meta = JSON.parse(vm.getString(vm.getProp(answer, 'meta'))) as { names: unknown[]; note?: unknown }
    // Sizes are asked first: nothing over the limit is copied out of the guest.
    const sizes = JSON.parse(vm.getString(vm.getProp(answer, 'sizes'))) as unknown[]
    // The count is judged here too: the check in the driver runs among the program's own objects.
    if (!Array.isArray(meta.names) || meta.names.length > PROGRAM_LIMITS.outFiles) return failed('output', '作るファイルが多すぎます')
    if (meta.names.length === 0) return failed('output', 'ファイルを1つも返しませんでした')
    const names = meta.names.map(programOutputName)
    if (names.some(n => n === null)) return failed('output', '作るファイルの名前が使えません')
    if (sizes.length !== names.length || !sizes.every(s => typeof s === 'number' && s > 0 && s <= PROGRAM_LIMITS.outFileBytes)) return failed('output', '作ったファイルが空か、大きすぎます')
    const out = vm.getProp(answer, 'out')
    const files = names.map((name, i) => {
      const buffer = vm.getProp(out, i)
      const bytes: Uint8Array = vm.getArrayBuffer(buffer).consume((v: { value: Uint8Array }) => v.value.slice())
      if (bytes.length > PROGRAM_LIMITS.outFileBytes) throw new Error('too large')
      return { name: name as string, bytes }
    })
    return { ok: true, files, note: typeof meta.note === 'string' ? meta.note.slice(0, PROGRAM_LIMITS.noteChars) : null }
  } catch (error) {
    // A memory the guest cannot grow past ends the engine itself: that throws here, not inside the guest.
    const message = error instanceof Error ? error.message : String(error)
    return over() ? failed('timeout', 'timeout') : failed(/memory|alloc|Aborted/i.test(message) ? 'memory' : 'error', message)
  }
}
