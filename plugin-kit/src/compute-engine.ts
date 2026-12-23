/**
 * The kit's engine for a 業務の関数 (shared/core/plugin-compute-run.ts `ComputeEngine`): QuickJS in WebAssembly, the same
 * pinned build the server confirms with (server/src/adapters/compute-sandbox.ts), so what the kit previews is what the
 * server answers. A fresh WebAssembly instance per run (about 10 ms: nothing of one run is left for the next, and an
 * engine that aborts takes only its own run with it), no host function given, the run stopped at its time, memory and
 * stack limits.
 */
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSContext, type QuickJSRuntime } from 'quickjs-emscripten-core'
import releaseSync from '@jitl/quickjs-wasmfile-release-sync'
import { runCompute, type ComputeEngine, type ComputeEngineResult } from './contract'
import type { RunFunction } from './fake-bridge'

/** Free what a run made, each on its own (after some failures — a stack overflow — freeing aborts the instance: it is dropped). */
function free(...things: Array<{ dispose(): void } | null>): void {
  for (const t of things) { try { t?.dispose() } catch { /* this run's instance only */ } }
}

export const quickJsEngine: ComputeEngine = async (script, limits) => {
  let rt: QuickJSRuntime | null = null
  let vm: QuickJSContext | null = null
  try {
    rt = (await newQuickJSWASMModuleFromVariant(releaseSync)).newRuntime()
    rt.setMemoryLimit(limits.memoryBytes)
    rt.setMaxStackSize(limits.stackBytes)
    let timedOut = false
    const interrupt = shouldInterruptAfterDeadline(Date.now() + limits.ms)
    rt.setInterruptHandler(r => (interrupt(r) ? (timedOut = true) : false))
    vm = rt.newContext()
    const r = vm.evalCode(script, 'compute.js')
    if (r.error) {
      let e: unknown
      try { e = vm.dump(r.error) } finally { free(r.error) }
      const message = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e)
      return timedOut ? { ok: false, reason: 'timeout', message: '' } : { ok: false, reason: /out of memory/i.test(message) ? 'memory' : 'error', message }
    }
    let v: unknown
    try { v = vm.dump(r.value) } finally { free(r.value) }
    return { ok: true, text: typeof v === 'string' ? v : String(v) } satisfies ComputeEngineResult
  } catch (e) {
    return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
  } finally {
    free(vm, rt)
  }
}

/** The fake bridge's way to run a package's function files (`functions/<name>.js` → text) in the kit. */
export function packageFunctions(functions: Readonly<Record<string, string>>): RunFunction {
  return (c, input, rows) => runCompute(c, input, rows,
    c.rule.kind === 'function' && Object.prototype.hasOwnProperty.call(functions, c.rule.file) ? functions[c.rule.file] : null, quickJsEngine)
}
