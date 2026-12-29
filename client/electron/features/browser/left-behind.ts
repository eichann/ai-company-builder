// The runs a dead app left behind: a quit, restart or crash in the middle of a browser work leaves its runs holding the
// site. The next process of this PC ends them, as the app itself ends a run (`end`, `finish`).
//
// The one thing that keeps a live run safe: what is ended is **the list of ids this PC had before this process sent any
// start** (server services/browser-runs.ts `leftBehind`). So the list is taken once per process, server and company, every
// start waits for it (lines-api.ts), and a process that was not given one never asks again. A fixed list of ids never
// reaches a newer run, however late, often or concurrently it is sent; no clock takes part.
import { BROWSER_RUN_ID_RE } from '../../../../shared/core/browser-run-log'

/** The server's path under a company. */
export const BROWSER_LEFT_BEHIND_ROUTE = '/browser-runs-left-behind'
const FRAME_RUN_ID_RE = /^bf_[0-9a-f]{32}$/

export type LeftBehindAnswer = { kind: 'ok'; value: unknown } | { kind: 'refused' } | { kind: 'no-answer' }
/** The caller's own request under one company: its session, and its PC's key on the list's read. */
export type LeftBehindSend = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<LeftBehindAnswer>

interface End { path: string; body: unknown }

function endsOf(value: unknown): End[] {
  const v = (value ?? {}) as { frameRuns?: unknown; runs?: unknown }
  const ids = (list: unknown, shape: RegExp) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string' && shape.test(id)) : [])
  return [
    ...ids(v.frameRuns, FRAME_RUN_ID_RE).map(id => ({ path: `/browser-frame-runs/${id}/end`, body: {} })),
    ...ids(v.runs, BROWSER_RUN_ID_RE).map(id => ({ path: `/browser-runs/${id}/finish`, body: { outcome: 'stopped', reason: 'context-changed', steps: [] } })),
  ]
}

export function createLeftBehind() {
  /** Per server and company: what is still to end. Undefined from the promise: no answer, so ask again. */
  const taken = new Map<string, Promise<Set<End> | undefined>>()

  return {
    /** Ends what an earlier process of this PC left. False: the list got no answer, so no run may be started yet. */
    async release(server: string, companyId: string, send: LeftBehindSend): Promise<boolean> {
      // One list per server however a caller spells it: a second list, taken later, would name this process's own runs.
      const key = `${server.replace(/\/+$/, '')}\n${companyId}`
      let list = taken.get(key)
      if (!list) {
        list = send('GET', BROWSER_LEFT_BEHIND_ROUTE).then(a => (a.kind === 'no-answer' ? undefined : new Set(a.kind === 'ok' ? endsOf(a.value) : [])))
        taken.set(key, list)
      }
      const ends = await list
      if (!ends) {
        if (taken.get(key) === list) taken.delete(key)
        return false
      }
      // An end that got no answer stays on the list for the next call.
      for (const end of [...ends]) if ((await send('POST', end.path, end.body)).kind !== 'no-answer') ends.delete(end)
      return true
    },
  }
}

export type LeftBehind = ReturnType<typeof createLeftBehind>

/** This process's one: the list belongs to the process, whoever asks. */
export const processLeftBehind: LeftBehind = createLeftBehind()
