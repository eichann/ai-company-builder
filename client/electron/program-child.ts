// The process one run of a plugin's program happens in (features/plugins/program-process.ts starts it, one per run, and
// kills it). It is handed everything — the program's text, the values, the files' bytes, the engine's WebAssembly — and
// opens nothing itself. What keeps the program in is QuickJS with no host function (shared/core/plugin-program-run.ts);
// this process is there so a run can be stopped and its memory taken back, not as a second sandbox.
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-wasmfile-release-sync'
import { runProgram } from '../../shared/core/plugin-program-run'
import type { ProgramJob } from './features/plugins/program-process'

const port = (process as unknown as { parentPort?: { on(e: 'message', f: (m: { data: unknown }) => void): void; postMessage(m: unknown): void } }).parentPort
const answer = (message: unknown) => { if (port) port.postMessage(message); else process.send?.(message) }

async function run(job: ProgramJob): Promise<void> {
  const pages = (bytes: number) => Math.ceil(bytes / 65536)
  // The guest's whole memory, its ArrayBuffers included: this WebAssembly memory cannot grow past its maximum.
  const wasmMemory = new WebAssembly.Memory({ initial: pages(16 * 1024 * 1024), maximum: pages(job.memoryBytes) })
  const wasmBinary = new Uint8Array(job.wasm).slice().buffer
  const module = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory, wasmBinary }))
  answer(await runProgram(module, job.source, job.input, job.ms))
}

const start = (job: unknown) => {
  void run(job as ProgramJob).catch(error => answer({ ok: false, reason: 'error', message: error instanceof Error ? error.message.slice(0, 300) : 'error' }))
}
if (port) port.on('message', m => start(m.data))
else process.once('message', start)
