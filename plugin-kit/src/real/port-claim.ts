/**
 * The port of a test company's server, its own for as long as the company runs. The server cannot open port 0 and
 * say what it got: its own address (PUBLIC_URL, the practice Google) is a setting it starts with, and a restart
 * comes back to the same one. So the port is claimed instead of guessed:
 * - ports come in pairs; this process keeps the even one open, and the server uses the odd one next to it. Two kits
 *   on one machine never hold the same pair, also while a server is stopped between two starts; a kit that dies
 *   gives its pair back by dying.
 * - the pairs lie below the ports a system hands out by itself (32768 and up on Linux, 49152 on a Mac), so a
 *   connection someone opens, or a `listen(0)`, never lands on one.
 * What it does not stop: another program that names one of these ports itself.
 */
import { createServer, type Server } from 'node:net'

export const FIRST = 20_000
export const PAIRS = 6_000

/** `host` absent: on every address, as the core's server does. Answers nobody; null = someone has it. */
const open = (port: number, host?: string): Promise<Server | null> => new Promise((ok, fail) => {
  const s = createServer(c => c.destroy())
  s.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' || e.code === 'EACCES' ? ok(null) : fail(e)))
  s.listen({ port, host }, () => ok(s))
})
const close = (s: Server) => new Promise<void>(r => s.close(() => r()))

export interface PortClaim { port: number; release(): Promise<void> }

/** `start`: the pair looked at first (a random one, so that kits started together seldom meet). */
export async function claimPort(start = Math.floor(Math.random() * PAIRS)): Promise<PortClaim> {
  for (let i = 0; i < PAIRS; i++) {
    const even = FIRST + ((start + i) % PAIRS) * 2
    const held = await open(even, '127.0.0.1')
    if (!held) continue
    const probe = await open(even + 1)
    if (!probe) { await close(held); continue }
    await close(probe)
    // Never what keeps a command from ending.
    held.unref()
    return { port: even + 1, release: () => close(held) }
  }
  throw new Error('テスト会社のサーバーに使える番号が見つかりませんでした。動いている preview や test を止めてから、もう一度')
}
