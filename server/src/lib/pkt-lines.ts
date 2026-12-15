/** Payloads of a git pkt-line stream (flush / delim / response-end packets skipped; stops at the first malformed length). */
export function pktLines(buf: Buffer): Buffer[] {
  const out: Buffer[] = []
  let pos = 0
  while (pos + 4 <= buf.length) {
    const hex = buf.subarray(pos, pos + 4).toString('latin1')
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) break
    const len = parseInt(hex, 16)
    if (len < 4) { pos += 4; continue } // 0000 flush, 0001 delim, 0002 response-end
    if (pos + len > buf.length) break
    out.push(buf.subarray(pos + 4, pos + len))
    pos += len
  }
  return out
}
