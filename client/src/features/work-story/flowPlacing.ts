/** The places of a flow, asked of the worker once for each and kept (a small store for `useSyncExternalStore`). */
import type { FlowSizes } from './flow'
import type { FlowPlaces } from './flowPlaces'

export type Placing = FlowPlaces | 'placing' | 'failed'
/** A flow that takes longer is given up; its explanations are all beside it. */
const TIMEOUT_MS = 15_000
const KEEP = 12

const kept = new Map<string, Placing>()
const watchers = new Map<string, Set<() => void>>()
const waiting = new Map<number, (places: FlowPlaces | null) => void>()
let worker: Worker | null = null
let asked = 0

function stopped(): void {
  worker?.terminate()
  worker = null
  for (const answer of [...waiting.values()]) answer(null)
}

function ask(sizes: FlowSizes): Promise<FlowPlaces | null> {
  return new Promise(resolve => {
    const id = ++asked
    const timer = setTimeout(stopped, TIMEOUT_MS)
    waiting.set(id, places => { clearTimeout(timer); waiting.delete(id); resolve(places) })
    try {
      if (!worker) {
        worker = new Worker(new URL('./flowPlacesWorker.ts', import.meta.url), { type: 'module' })
        worker.onmessage = (event: MessageEvent<{ id: number; places: FlowPlaces | null }>) => waiting.get(event.data.id)?.(event.data.places)
        worker.onerror = stopped
      }
      worker.postMessage({ id, sizes })
    } catch { stopped() }
  })
}

export const placingOf = (key: string): Placing => kept.get(key) ?? 'placing'

export function watchPlacing(key: string, onChange: () => void): () => void {
  const set = watchers.get(key) ?? new Set()
  set.add(onChange)
  watchers.set(key, set)
  // One that failed is tried once more each time it is opened.
  if (!kept.has(key) || (kept.get(key) === 'failed' && set.size === 1)) {
    kept.set(key, 'placing')
    void ask(JSON.parse(key) as FlowSizes).then(places => {
      kept.set(key, places ?? 'failed')
      for (const old of kept.keys()) { if (kept.size <= KEEP) break; if (!watchers.has(old)) kept.delete(old) }
      for (const tell of watchers.get(key) ?? []) tell()
    })
  }
  return () => {
    set.delete(onChange)
    if (set.size === 0) watchers.delete(key)
  }
}
