/**
 * The kit's engine for a 業務の関数 (shared/core/plugin-compute-run.ts `ComputeEngine`): QuickJS in WebAssembly, the same
 * pinned build the server confirms with (server/src/adapters/compute-sandbox.ts), so what the kit previews is what the
 * server answers. A fresh WebAssembly instance per run (about 10 ms: nothing of one run is left for the next, and an
 * engine that aborts takes only its own run with it), no host function given, the run stopped at its time, memory and
 * stack limits.
 */
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from 'quickjs-emscripten-core'
import releaseSync from '@jitl/quickjs-wasmfile-release-sync'
import { runCompute, type ComputeEngine, type ComputeEngineResult } from './contract'
import type { RunFunction } from './fake-bridge'

export const quickJsEngine: ComputeEngine = async (script, limits) => {
  const module = await newQuickJSWASMModuleFromVariant(releaseSync)
  let result: ComputeEngineResult = { ok: false, reason: 'error', message: '関数を動かせませんでした' }
  try {
    const rt = module.newRuntime()
    rt.setMemoryLimit(limits.memoryBytes)
    rt.setMaxStackSize(limits.stackBytes)
    let timedOut = false
    const interrupt = shouldInterruptAfterDeadline(Date.now() + limits.ms)
    rt.setInterruptHandler(r => (interrupt(r) ? (timedOut = true) : false))
    const vm = rt.newContext()
    const r = vm.evalCode(script, 'compute.js')
    if (r.error) {
      const e = vm.dump(r.error) as unknown
      r.error.dispose()
      const message = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e)
      result = timedOut ? { ok: false, reason: 'timeout', message: '' } : { ok: false, reason: /out of memory/i.test(message) ? 'memory' : 'error', message }
    } else {
      const v = vm.dump(r.value) as unknown
      r.value.dispose()
      result = { ok: true, text: typeof v === 'string' ? v : String(v) }
    }
    // After some failures (a stack overflow) the engine aborts while freeing: the answer is kept, the instance dropped.
    try { vm.dispose(); rt.dispose() } catch { /* this run's instance only */ }
  } catch (e) {
    result = { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
  }
  return result
}

/** The fake bridge's way to run a package's function files (`functions/<name>.js` → text) in the kit. */
export function packageFunctions(functions: Readonly<Record<string, string>>): RunFunction {
  return (c, input, rows) => runCompute(c, input, rows,
    c.rule.kind === 'function' && Object.prototype.hasOwnProperty.call(functions, c.rule.file) ? functions[c.rule.file] : null, quickJsEngine)
}
