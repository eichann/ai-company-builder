// The runs a dead app left behind (server services/browser-runs.ts `leftBehind`): a quit, restart or crash in the middle of
// a browser work leaves its runs holding the site. The next process of this PC ends them.
//
// The one thing that keeps a live run safe: the server ends only runs started before a time of its own clock that this
// process took **before it sent any start**. So the mark is taken once per process and server, every start waits for it
// (lines-api.ts), and a process that started a run without one (a server that has no such route) never takes one later.
// Ending with a fixed mark can be sent any number of times, at any moment, from anywhere in this process.

/** The server's path under a company. */
export const BROWSER_LEFT_BEHIND_ROUTE = '/browser-runs-left-behind'

export type LeftBehindAnswer = { kind: 'ok'; value: unknown } | { kind: 'refused' } | { kind: 'no-answer' }
/** The caller's own request to `BROWSER_LEFT_BEHIND_ROUTE` of one company (its session, its PC's key on the POST). */
export type LeftBehindCall = (method: 'GET' | 'POST', body?: { before: string }) => Promise<LeftBehindAnswer>

export function createLeftBehind() {
  /** Per server: the mark, or null: no mark is ever taken from it in this process. */
  const marks = new Map<string, Promise<string | null | undefined>>()

  async function markOf(server: string, call: LeftBehindCall): Promise<string | null | undefined> {
    let mark = marks.get(server)
    if (!mark) {
      mark = call('GET').then(a => {
        if (a.kind === 'no-answer') return undefined
        const asOf = a.kind === 'ok' ? (a.value as { asOf?: unknown } | null)?.asOf : null
        return typeof asOf === 'string' ? asOf : null
      })
      marks.set(server, mark)
    }
    const value = await mark
    if (value === undefined && marks.get(server) === mark) marks.delete(server)
    return value
  }

  return {
    /** Ends what an earlier process of this PC left. False: no answer about the mark, so no run may be started yet. */
    async release(server: string, call: LeftBehindCall): Promise<boolean> {
      const before = await markOf(server, call)
      if (before === undefined) return false
      if (before !== null) await call('POST', { before })
      return true
    },
  }
}

export type LeftBehind = ReturnType<typeof createLeftBehind>

/** This process's one: the mark belongs to the process, whoever asks. */
export const processLeftBehind: LeftBehind = createLeftBehind()
