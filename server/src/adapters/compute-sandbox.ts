// これを外すと起きる事故：業務プラグインの関数のファイルがサーバーの中で直に動き、会社のデータ・鍵・ファイル・通信に手が届く（#1373）
/**
 * The compute sandbox (ports/compute.ts `ComputeSandbox`): where the server runs a business plugin's 業務の関数 file
 * when its answer is asked or confirmed. QuickJS compiled to WebAssembly, pinned to the exact build the kit previews
 * with (plugin-kit/src/compute-engine.ts), so the confirmed answer is the previewed one.
 *
 * - Nothing of the host: a fresh WebAssembly instance per run with no host function added — no require, no file, no
 *   network, no timer, no module loader; the instance's memory is its own, not the server's heap.
 * - Nor in the thread around it: the worker starts with an empty environment, so the server's keys are not there either.
 * - Off the request thread: each run is in a worker thread of its own (a run computes synchronously for up to its
 *   time limit; on the server's thread that would stop every company's requests — tests/security/no-exec-sync.test.ts
 *   is the same rule). At most `MAX_RUNNING` at once; more wait their turn.
 * - Always ends: the interrupt handler stops it at its deadline, the runtime's memory and stack limits stop it before
 *   it can grow, and a worker that still has not answered a little after the deadline is terminated.
 * - The script (shared/core/plugin-compute-run.ts) has no clock or random; what it answers is only text, held to the
 *   declared output by the caller. Nothing of a run (values, rows, answer) is logged here.
 *
 * Swappable behind the port (a Cloudflare Worker per call, later) without touching the door.
 */
import { createRequire } from 'module'
import { pathToFileURL } from 'url'
import { Worker } from 'worker_threads'
import type { ComputeEngineLimits, ComputeEngineResult } from '../../shared/core/plugin-compute-run'
import type { ComputeSandbox } from '../ports/compute'

const MAX_RUNNING = 4
/** Runs waiting their turn, and how long one may wait: past either, the run is refused as busy (nothing kept waiting). */
const MAX_WAITING = 16
const MAX_WAIT_MS = 10_000
const BUSY: ComputeEngineResult = { ok: false, reason: 'error', message: 'いま計算が混み合っています。少し待ってからもう一度お試しください' }
/** After the deadline, how long a worker may take to say it stopped before it is terminated. */
const GRACE_MS = 2000

const resolve = createRequire(import.meta.url).resolve
const MODULES = {
  core: pathToFileURL(resolve('quickjs-emscripten-core')).href,
  variant: pathToFileURL(resolve('@jitl/quickjs-wasmfile-release-sync')).href,
}

/** The worker: QuickJS with nothing added, the script, its limits; one message back. */
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads')
const pick = (m, k) => m[k] ?? m.default?.[k]
;(async () => {
  const core = await import(workerData.modules.core)
  const v = await import(workerData.modules.variant)
  const variant = v.default?.default ?? v.default ?? v
  const { script, limits } = workerData
  const rt = (await pick(core, 'newQuickJSWASMModuleFromVariant')(variant)).newRuntime()
  rt.setMemoryLimit(limits.memoryBytes)
  rt.setMaxStackSize(limits.stackBytes)
  let timedOut = false
  const interrupt = pick(core, 'shouldInterruptAfterDeadline')(Date.now() + limits.ms)
  rt.setInterruptHandler(r => (interrupt(r) ? (timedOut = true) : false))
  const vm = rt.newContext()
  const r = vm.evalCode(script, 'compute.js')
  if (r.error) {
    const e = vm.dump(r.error)
    const message = e && typeof e === 'object' && 'message' in e ? String(e.message) : String(e)
    return timedOut ? { ok: false, reason: 'timeout', message: '' } : { ok: false, reason: /out of memory/i.test(message) ? 'memory' : 'error', message }
  }
  const value = vm.dump(r.value)
  return { ok: true, text: typeof value === 'string' ? value : String(value) }
})().then(
  result => parentPort.postMessage(result),
  e => parentPort.postMessage({ ok: false, reason: 'error', message: String((e && e.message) || e) }),
)
`

let running = 0
const waiting: Array<() => void> = []
/** A slot to run in (call the answer to give it back), or null when too many wait or the wait was too long. */
async function turn(): Promise<(() => void) | null> {
  if (running >= MAX_RUNNING) {
    if (waiting.length >= MAX_WAITING) return null
    const got = await new Promise<boolean>(go => {
      const wake = () => { clearTimeout(timer); go(true) }
      const timer = setTimeout(() => { const i = waiting.indexOf(wake); if (i >= 0) waiting.splice(i, 1); go(false) }, MAX_WAIT_MS)
      waiting.push(wake)
    })
    if (!got) return null
  }
  running++
  return () => { running--; waiting.shift()?.() }
}

function runInWorker(script: string, limits: ComputeEngineLimits): Promise<ComputeEngineResult> {
  return new Promise(done => {
    let settled = false
    let worker: Worker
    try {
      worker = new Worker(WORKER, { eval: true, env: {}, workerData: { modules: MODULES, script, limits }, resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 } })
    } catch (e) {
      done({ ok: false, reason: 'error', message: e instanceof Error ? e.message : String(e) })
      return
    }
    const finish = (r: ComputeEngineResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      done(r)
    }
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout', message: '' }), limits.ms + GRACE_MS)
    worker.once('message', (r: ComputeEngineResult) => finish(r))
    worker.once('error', e => finish({ ok: false, reason: /memory/i.test(e.message) ? 'memory' : 'error', message: e.message }))
    worker.once('exit', () => finish({ ok: false, reason: 'error', message: '関数を動かせませんでした' }))
  })
}

export const quickJsSandbox: ComputeSandbox = {
  async run(script, limits) {
    const release = await turn()
    if (release === null) return BUSY
    try {
      return await runInWorker(script, limits)
    } finally {
      release()
    }
  },
}
