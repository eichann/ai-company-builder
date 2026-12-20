/**
 * The account-wide cap: at most RUNNER_MAX_ACTIVE members' runners work at once (one Durable Object, `global`). A slot
 * is held from a start's acceptance to its end; a slot whose runner never came back is freed after its time.
 */
import { DurableObject } from 'cloudflare:workers'
import type { RunnerEnv } from './env'

export class RunnerCaps extends DurableObject<RunnerEnv> {
  #slots(nowMs: number): Record<string, number> {
    const all = (this.ctx.storage.kv.get('slots') as Record<string, number> | undefined) ?? {}
    return Object.fromEntries(Object.entries(all).filter(([, until]) => until > nowMs))
  }

  /** A slot for `runner` until `untilMs` (a runner that holds one keeps it); false when all are taken. */
  async acquire(runner: string, untilMs: number): Promise<boolean> {
    const nowMs = Date.now()
    const slots = this.#slots(nowMs)
    const max = Math.max(1, Number.parseInt(this.env.RUNNER_MAX_ACTIVE ?? '3', 10) || 3)
    if (!(runner in slots) && Object.keys(slots).length >= max) return false
    slots[runner] = untilMs
    this.ctx.storage.kv.put('slots', slots)
    return true
  }

  async release(runner: string): Promise<void> {
    const slots = this.#slots(Date.now())
    delete slots[runner]
    this.ctx.storage.kv.put('slots', slots)
  }
}
