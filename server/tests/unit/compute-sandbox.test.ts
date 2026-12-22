/**
 * The compute sandbox (adapters/compute-sandbox.ts): a business plugin's function file reaches nothing of the server
 * and always ends — the guard on running a plugin's code here at all.
 */
import { describe, expect, it } from 'vitest'
import { SANDBOX_LINE_LIMITS, createQuickJsSandbox, quickJsSandbox } from '../../src/adapters/compute-sandbox'
import { createComputeLine } from '../../src/lib/compute-line'
import { COMPUTE_ENGINE_LIMITS } from '../../shared/core/plugin-compute-run'

const run = (script: string, limits = COMPUTE_ENGINE_LIMITS) => quickJsSandbox.run(script, limits)

describe('業務の関数の囲い：サーバーの物には何も届かず、必ず終わる', () => {
  it('ファイル・通信・タイマー・読み込み・サーバーの変数は、中から見えない', async () => {
    const names = ['require', 'process', 'module', 'fetch', 'setTimeout', 'setImmediate', 'console', 'std', 'os', 'Buffer', 'WebAssembly', 'XMLHttpRequest']
    const r = await run(`JSON.stringify(${JSON.stringify(names)}.filter(n => { try { return typeof globalThis[n] !== 'undefined' } catch { return true } }))`)
    expect(r).toEqual({ ok: true, text: '[]' })
    // A module load has no loader to reach: the promise never becomes the file (and an answer is never a promise).
    expect(await run('let got = "none"; import("fs").then(() => { got = "loaded" }); got')).toEqual({ ok: true, text: 'none' })
  })

  it('終わらない・大きくなり続ける・深すぎる関数は止まり、どれかを言う', async () => {
    expect(await run('for (;;) {}')).toEqual({ ok: false, reason: 'timeout', message: '' })
    expect(await run('const a = []; for (;;) a.push(new Array(1e5).fill(1))', { ...COMPUTE_ENGINE_LIMITS, ms: 60_000, memoryBytes: 2 * 1024 * 1024 })).toEqual({ ok: false, reason: 'memory', message: 'out of memory' })
    expect(await run('const f = n => f(n + 1) + 1; f(0)')).toMatchObject({ ok: false, reason: 'error' })
    // The next run is a fresh instance, unaffected.
    expect(await run('1 + 1')).toEqual({ ok: true, text: '2' })
  })

  it('関数が動いている間も、サーバーのほかの仕事は止まらない（別のスレッドで動く）', async () => {
    const started = Date.now()
    const running = run('for (;;) {}')
    const tick = await new Promise<number>(r => setTimeout(() => r(Date.now() - started), 50))
    expect(tick).toBeLessThan(500)
    expect(await running).toEqual({ ok: false, reason: 'timeout', message: '' })
  })

  it('1回ごとに新しい囲い（前の実行の名前や値は残らない）', async () => {
    await run('globalThis.leftover = 42; 0')
    expect(await run('typeof globalThis.leftover')).toEqual({ ok: true, text: 'undefined' })
  })
})

describe('囲いの順番待ち：同時に動くのは決まった数まで', () => {
  it('1つ終わった直後に新しい計算が来ても、待っていた計算と合わせて上限を超えない（空いた枠は待っている計算へそのまま渡る）', async () => {
    let now = 0
    let peak = 0
    const ends: Array<() => void> = []
    const sandbox = createQuickJsSandbox(createComputeLine(SANDBOX_LINE_LIMITS), () => new Promise(done => {
      now++
      peak = Math.max(peak, now)
      ends.push(() => { now--; done({ ok: true, text: '' }) })
    }))
    const flush = () => new Promise(done => setTimeout(done, 0))
    const runs = Array.from({ length: SANDBOX_LINE_LIMITS.running + 1 }, () => sandbox.run('1', COMPUTE_ENGINE_LIMITS))
    await flush()
    expect(now).toBe(SANDBOX_LINE_LIMITS.running)
    // One ends, and in the same step a new run arrives: the waiting one has the freed turn, the newcomer waits.
    ends.shift()!()
    runs.push(sandbox.run('1', COMPUTE_ENGINE_LIMITS))
    await flush()
    expect(peak).toBe(SANDBOX_LINE_LIMITS.running)
    while (ends.length > 0) { ends.shift()!(); await flush() }
    expect((await Promise.all(runs)).every(r => r.ok)).toBe(true)
    expect(peak).toBe(SANDBOX_LINE_LIMITS.running)
  })
})
