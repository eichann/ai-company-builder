// これを外すと起きる事故：業務プラグインの関数のファイルがサーバーの中で直に動き、会社のデータ・鍵・ファイル・通信に手が届く（#1373）
/**
 * The compute sandbox (ports/compute.ts `ComputeSandbox`): where the server runs a business plugin's 業務の関数 file
 * when its answer is asked or confirmed. QuickJS compiled to WebAssembly, pinned to the exact build the kit previews
 * with (plugin-kit/src/compute-engine.ts), so the confirmed answer is the previewed one.
 *
 * - Nothing of the host: a fresh WebAssembly instance per run with no host function added — no require, no file, no
 *   network, no timer, no module loader; the instance's memory is its own, not the server's heap.
 * - Always ends: the interrupt handler stops it at its deadline, the runtime's memory and stack limits stop it before
 *   it can grow; an instance that aborts (after a stack overflow) is dropped with its run only.
 * - The script (shared/core/plugin-compute-run.ts) has no clock or random; what it answers is only text, held to the
 *   declared output by the caller. Nothing of a run (values, rows, answer) is logged here.
 *
 * Swappable behind the port (a Cloudflare Worker per call, later) without touching the door.
 */
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSContext, type QuickJSRuntime } from 'quickjs-emscripten-core'
import releaseSync from '@jitl/quickjs-wasmfile-release-sync'
import type { ComputeEngineResult } from '../../shared/core/plugin-compute-run'
import type { ComputeSandbox } from '../ports/compute'

function free(...things: Array<{ dispose(): void } | null>): void {
  for (const t of things) { try { t?.dispose() } catch { /* this run's instance only */ } }
}

export const quickJsSandbox: ComputeSandbox = {
  async run(script, limits): Promise<ComputeEngineResult> {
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
      return { ok: true, text: typeof v === 'string' ? v : String(v) }
    } catch (e) {
      return { ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) }
    } finally {
      free(vm, rt)
    }
  },
}
