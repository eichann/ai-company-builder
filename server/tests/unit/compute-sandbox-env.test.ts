/**
 * The compute sandbox's thread (adapters/compute-sandbox.ts) starts without the server's environment. A script cannot
 * look there itself (compute-sandbox.test.ts), so the thread is looked at from inside: started exactly as the adapter
 * starts it — its own options — with a body that answers what its environment holds.
 */
import { describe, expect, it, vi } from 'vitest'
import { COMPUTE_ENGINE_LIMITS } from '../../shared/core/plugin-compute-run'

vi.mock('worker_threads', async original => {
  const real = await original<typeof import('worker_threads')>()
  class LookingWorker extends real.Worker {
    constructor(_code: string, options: import('worker_threads').WorkerOptions) {
      super(`require('node:worker_threads').parentPort.postMessage({ ok: true, text: JSON.stringify(process.env) })`, options)
    }
  }
  return { ...real, default: { ...real, Worker: LookingWorker }, Worker: LookingWorker }
})

describe('業務の関数の囲い：サーバーの環境変数（鍵など）は、動かすスレッドに渡らない', () => {
  it('スレッドの中の環境変数は空', async () => {
    vi.stubEnv('ACB_TEST_SECRET', 'must-not-be-there')
    try {
      const { quickJsSandbox } = await import('../../src/adapters/compute-sandbox')
      expect(await quickJsSandbox.run('1', COMPUTE_ENGINE_LIMITS)).toEqual({ ok: true, text: '{}' })
    } finally { vi.unstubAllEnvs() }
  })
})
