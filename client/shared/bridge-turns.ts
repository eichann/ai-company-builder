/**
 * Whose turn it is among one plugin screen's calls. A screen that reads four things of each of its records asks far more
 * than the app runs at once; refusing the rest left such a screen half empty (12/23). So a call past the limit waits.
 *
 * - Two lanes, each with its own places and its own order: what only reads, and everything else (an action, a request, a
 *   stop, the app's own `ui.*`). What the person pressed therefore never waits for reads, however many or slow they are.
 * - Bounded: past `BRIDGE_MAX_WAITING` in its lane a call is refused (`BUSY`), so a screen in a loop holds no memory.
 * - `close()` drops what waits without running it: a call of a screen that is gone is nobody's.
 *
 * Pure, one per frame. The plugin kit's preview runs this same file, so a screen meets the same turns there.
 */
import type { PluginBridgeAnswer } from './plugin-bridge-ops'

export const BRIDGE_MAX_RUNNING = 8
export const BRIDGE_MAX_WAITING = 64

/**
 * The calls that change nothing. The server's come from its contract (the test compares them with it); one a newer
 * server added and this app does not know goes the other lane, where it at worst takes a press's place for a moment.
 */
export const BRIDGE_READ_OPS: ReadonlySet<string> = new Set([
  'records.query', 'records.get', 'records.count', 'records.sum', 'records.linked', 'records.history', 'records.trail',
  'records.made_files', 'records.ok_needed', 'records.ok_status', 'records.mails', 'changes.since', 'approvals.status',
  'people.names', 'me.roles', 'me.person', 'outside.page', 'compute.run', 'runs.list',
  // Answered by the app itself.
  'runs.events', 'consult.events', 'documents.read',
])

export const BRIDGE_BUSY: PluginBridgeAnswer = { ok: false, error: { code: 'BUSY', message: '少し待ってから、もう一度お試しください。' } }

interface Lane { running: number; waiting: Array<() => void> }

export function createBridgeTurns(maxRunning = BRIDGE_MAX_RUNNING, maxWaiting = BRIDGE_MAX_WAITING) {
  const reads: Lane = { running: 0, waiting: [] }
  const others: Lane = { running: 0, waiting: [] }
  let closed = false

  function start(lane: Lane, run: () => Promise<void>): void {
    lane.running++
    // `run` answers its own failure; whatever it does, its place is given on.
    void run().catch(() => {}).then(() => {
      lane.running--
      if (!closed) lane.waiting.shift()?.()
    })
  }

  return {
    /** Runs `run` now or in its turn. False: refused, too many wait already (or the screen is gone). */
    take(op: string, run: () => Promise<void>): boolean {
      if (closed) return false
      const lane = BRIDGE_READ_OPS.has(op) ? reads : others
      if (lane.running < maxRunning) { start(lane, run); return true }
      if (lane.waiting.length >= maxWaiting) return false
      lane.waiting.push(() => start(lane, run))
      return true
    },
    close(): void {
      closed = true
      reads.waiting = []
      others.waiting = []
    },
  }
}
