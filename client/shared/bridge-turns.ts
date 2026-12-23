/**
 * Whose turn it is among one plugin screen's calls. A screen that reads four things of each of its records asks far more
 * than the app runs at once; refusing the rest left such a screen half empty (12/23). So a call past the limit waits.
 *
 * - Two lanes, each with its own places and its own order: what only reads, and everything else (an action, a request, the
 *   app's own `ui.*`). What the person pressed therefore never waits for reads, however many or slow they are.
 * - A press is run soon or not at all: one that waited `PRESS_WAITS_MS` is refused (`BUSY`), never run long after the
 *   person pressed. Nothing was sent, so pressing again cannot do it twice.
 * - `runs.stop` never waits: it has places of its own, and past those it is refused at once.
 * - Bounded: past `BRIDGE_MAX_WAITING` in its lane a call is refused (`BUSY`), so a screen in a loop holds no memory.
 * - `close()` drops what waits without running it: a call of a screen that is gone is nobody's.
 *
 * Pure, one per frame. The plugin kit's preview runs this same file, so a screen meets the same turns there.
 */
import type { PluginBridgeAnswer } from './plugin-bridge-ops'

export const BRIDGE_MAX_RUNNING = 8
export const BRIDGE_MAX_WAITING = 64
export const PRESS_WAITS_MS = 10_000
const BRIDGE_STOP_OP = 'runs.stop'

/**
 * The calls that change nothing. The server's come from its contract (the test compares them with it); one a newer
 * server added and this app does not know goes the other lane, where it at worst takes a press's place for a moment.
 */
export const BRIDGE_READ_OPS: ReadonlySet<string> = new Set([
  'records.query', 'records.get', 'records.count', 'records.sum', 'records.linked', 'records.history', 'records.trail',
  'records.made_files', 'records.ok_needed', 'records.ok_status', 'records.mails', 'changes.since', 'approvals.status',
  'people.names', 'me.roles', 'me.person', 'outside.page', 'compute.run', 'compute.document', 'runs.list',
  // Answered by the app itself.
  'runs.events', 'consult.events', 'documents.read',
])

export const BRIDGE_BUSY: PluginBridgeAnswer = { ok: false, error: { code: 'BUSY', message: '少し待ってから、もう一度お試しください。' } }

interface WaitingCall { run: () => Promise<void>; refuse: () => void; since: number; timer?: ReturnType<typeof setTimeout> }
interface Lane { running: number; readonly maxWaiting: number; waiting: WaitingCall[] }

export function createBridgeTurns(maxRunning = BRIDGE_MAX_RUNNING, maxWaiting = BRIDGE_MAX_WAITING, now: () => number = Date.now) {
  const reads: Lane = { running: 0, maxWaiting, waiting: [] }
  const presses: Lane = { running: 0, maxWaiting, waiting: [] }
  const stops: Lane = { running: 0, maxWaiting: 0, waiting: [] }
  let closed = false
  const laneOf = (op: string) => (op === BRIDGE_STOP_OP ? stops : BRIDGE_READ_OPS.has(op) ? reads : presses)

  function start(lane: Lane, run: () => Promise<void>): void {
    lane.running++
    // `run` answers its own failure; whatever it does, its place is given on.
    void run().catch(() => {}).then(() => {
      lane.running--
      if (!closed) next(lane)
    })
  }

  function next(lane: Lane): void {
    for (let call = lane.waiting.shift(); call; call = lane.waiting.shift()) {
      clearTimeout(call.timer)
      // Also by the clock: a hidden screen's timers run late, and a PC that slept ran none. A clock set back counts as late.
      const waited = now() - call.since
      if (lane !== presses || (waited >= 0 && waited <= PRESS_WAITS_MS)) { start(lane, call.run); return }
      call.refuse()
    }
  }

  return {
    /** Runs `run` now or in its turn; `refuse` instead, once, when it never will (too many wait, or a press too old). */
    take(op: string, run: () => Promise<void>, refuse: () => void): void {
      if (closed) return
      const lane = laneOf(op)
      if (lane.running < maxRunning) { start(lane, run); return }
      if (lane.waiting.length >= lane.maxWaiting) { refuse(); return }
      const call: WaitingCall = { run, refuse, since: now() }
      if (lane === presses) {
        call.timer = setTimeout(() => {
          lane.waiting = lane.waiting.filter(c => c !== call)
          refuse()
        }, PRESS_WAITS_MS)
      }
      lane.waiting.push(call)
    },
    close(): void {
      closed = true
      for (const lane of [reads, presses]) {
        for (const c of lane.waiting) clearTimeout(c.timer)
        lane.waiting = []
      }
    },
  }
}
