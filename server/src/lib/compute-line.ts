/**
 * The one way the server queues a 業務の関数's runs: the line a run that reads records waits in before it reads them
 * (services/operations/compute-tools.ts), and the line the sandbox's workers wait in (adapters/compute-sandbox.ts).
 * A freed turn passes to the next waiting run in the same step, so nothing arriving meanwhile takes it.
 *
 * For reading records (compute-tools.ts): reading and comparing its
 * records runs on the server's one request thread, so at most `running` such runs at once, and at most `perCompany`
 * of one company — one company's large runs never make the others wait behind them. A run waits its turn at most
 * `waitMs`, with at most `waiting` waiting (`perCompanyWaiting` of one company); past either it is answered busy, and
 * nothing is kept waiting. A turn goes to the first waiting run that may go (another company's when the first one's
 * company is at its limit).
 *
 * A person and a member's AI each have a line of their own (`ComputeAsker`): the limits of one company count each apart,
 * and the AI's never take the last free of the `running` turns — so while people wait for one, a freed turn is a person's,
 * whoever came first. However much an AI asks, a person at a screen is never told busy for it.
 *
 * A turn is always given back: by its holder when the run ends (in a `finally`), and, if the holder never comes back
 * (an await that does not end), when it has been held `holdMs` — then the turn no longer `holds`, and its holder asks
 * that before reading again. Giving it back twice changes nothing.
 */
export interface ComputeTurn {
  giveBack(): void
  /** Whether the turn is still this run's (false once given back, or taken back after `holdMs`). */
  holds(): boolean
}
/** Who waits for the answer: a person at a screen, or a member's AI. */
export type ComputeAsker = 'person' | 'ai'
export interface ComputeLine {
  /** A turn for one run of `companyId`, or null: busy. */
  enter(companyId: string, asker?: ComputeAsker): Promise<ComputeTurn | null>
}

/** `holdMs` null: the holder always gives its turn back itself (nothing is taken back after a while). */
export interface ComputeLineLimits { running: number; perCompany: number; waiting: number; perCompanyWaiting: number; waitMs: number; holdMs: number | null }

export const COMPUTE_LINE_LIMITS: ComputeLineLimits = { running: 4, perCompany: 1, waiting: 16, perCompanyWaiting: 2, waitMs: 5000, holdMs: 60_000 }

interface Timers { set(f: () => void, ms: number): unknown; clear(t: unknown): void; now(): number }
const realTimers: Timers = { set: (f, ms) => setTimeout(f, ms), clear: t => clearTimeout(t as ReturnType<typeof setTimeout>), now: () => Date.now() }

interface Waiting { companyId: string; asker: ComputeAsker; deadline: number; go(): void; late(): void }

export function createComputeLine(limits: ComputeLineLimits = COMPUTE_LINE_LIMITS, timers: Timers = realTimers): ComputeLine {
  const runningOf = new Map<string, number>()
  let running = 0
  const waiting: Waiting[] = []

  const seat = (companyId: string, asker: ComputeAsker) => `${asker}:${companyId}`
  const mayRun = (companyId: string, asker: ComputeAsker) =>
    running < limits.running - (asker === 'ai' ? 1 : 0) && (runningOf.get(seat(companyId, asker)) ?? 0) < limits.perCompany

  /** Hands free turns to the first waiting runs that may go; one whose wait is over (its timer not yet run) is told busy. */
  function wake(): void {
    for (let i = 0; i < waiting.length;) {
      const w = waiting[i]
      if (timers.now() >= w.deadline) { waiting.splice(i, 1); w.late(); continue }
      if (!mayRun(w.companyId, w.asker)) { i++; continue }
      waiting.splice(i, 1)
      w.go()
    }
  }

  function take(companyId: string, asker: ComputeAsker): ComputeTurn {
    const key = seat(companyId, asker)
    running++
    runningOf.set(key, (runningOf.get(key) ?? 0) + 1)
    let held = true
    const giveBack = () => {
      if (!held) return
      held = false
      if (lease !== null) timers.clear(lease)
      running--
      const n = (runningOf.get(key) ?? 1) - 1
      if (n > 0) runningOf.set(key, n)
      else runningOf.delete(key)
      wake()
    }
    const lease = limits.holdMs === null ? null : timers.set(giveBack, limits.holdMs)
    return { giveBack, holds: () => held }
  }

  return {
    async enter(companyId, asker = 'person') {
      if (mayRun(companyId, asker)) return take(companyId, asker)
      const alike = waiting.filter(w => w.asker === asker)
      if (alike.length >= limits.waiting || alike.filter(w => w.companyId === companyId).length >= limits.perCompanyWaiting) return null
      return new Promise<ComputeTurn | null>(done => {
        const entry: Waiting = {
          companyId, asker,
          deadline: timers.now() + limits.waitMs,
          go: () => { timers.clear(timer); done(take(companyId, asker)) },
          late: () => { timers.clear(timer); done(null) },
        }
        const timer = timers.set(() => {
          const i = waiting.indexOf(entry)
          if (i >= 0) waiting.splice(i, 1)
          done(null)
        }, limits.waitMs)
        waiting.push(entry)
      })
    },
  }
}
