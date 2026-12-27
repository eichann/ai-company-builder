import type { FlowSizes } from './flow'
import { placesOf } from './flowPlaces'

self.onmessage = (event: MessageEvent<{ id: number; sizes: FlowSizes }>) => {
  const { id, sizes } = event.data
  try { self.postMessage({ id, places: placesOf(sizes) }) } catch { self.postMessage({ id, places: null }) }
}
