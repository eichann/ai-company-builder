/**
 * A request body that never says its length (chunked) and keeps coming: `pulled()` tells how much of it the
 * server read. A route with a body limit stops at the limit; one without reads it all.
 */
export function endlessBody(totalBytes: number, chunkBytes = 64 * 1024): { body: ReadableStream<Uint8Array>; pulled: () => number } {
  let sent = 0
  const chunk = new Uint8Array(chunkBytes).fill(0x61)
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= totalBytes) { controller.close(); return }
      sent += chunk.length
      controller.enqueue(chunk)
    },
  })
  return { body, pulled: () => sent }
}
