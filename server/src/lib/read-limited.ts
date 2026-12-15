/**
 * An outside answer's (or a relayed request's) body read whole, up to `limit` bytes: null as soon as
 * it is longer, so an oversized answer is never held in memory. Pure (no I/O of its own: it reads
 * the stream it is given), so services may use it (tests/unit/layering.test.ts `PURE_LIB`).
 */
export async function readLimited(body: AsyncIterable<Uint8Array>, limit: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.byteLength
    if (size > limit) return null
    chunks.push(chunk)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.byteLength }
  return out
}
