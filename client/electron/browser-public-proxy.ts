// The way out of a site's window to every host the site does not list (「ブラウザ操作」): a proxy of the app's own on
// 127.0.0.1 that opens a tunnel only to a public address. The name is looked up here, every address it has is asked,
// and the connection is made to one of those very addresses — a name that points into a private network or at this
// computer, or starts to between a check and the connection, reaches nothing. Which request may set out at all is the
// window's rule (shared/browser-operation.ts `decideWindowRequest`); this sees the address, that sees the request.
// Only https and wss are tunnelled (`CONNECT` to port 443); anything else is answered 403. No Electron here.
import { lookup as dnsLookup } from 'node:dns/promises'
import net from 'node:net'
import os from 'node:os'
import { publicHostOf } from '../shared/browser-operation'
import { isPrivateAddress } from './services/server-address'

/** IPv6 is public only as global unicast (2000::/3), 6to4 aside: every other form can carry an address inside. */
export function isPublicAddress(address: string, own: readonly string[]): boolean {
  if (isPrivateAddress(address) || own.includes(address.toLowerCase())) return false
  if (net.isIP(address) === 4) return true
  const first = parseInt(address.split(':')[0] || '0', 16)
  return first >= 0x2000 && first <= 0x3fff && first !== 0x2002
}

export interface PublicProxyDeps {
  /** Every address of a name (default: the system's). */
  lookup?(host: string): Promise<Array<{ address: string }>>
  /** The connection to one checked address (default: a plain TCP one). */
  dial?(address: string, port: number): net.Socket
  /** This computer's own addresses, never a way out (default: its interfaces'). */
  own?(): string[]
  /** Told of a tunnel refused for its host. */
  refused?(host: string): void
}

export interface PublicProxy {
  port: number
  /** Every connection through it ends now: what the person's browsing left open does not go on into the AI's time. */
  cut(): void
}

const HEAD_MAX = 8 * 1024
const WAIT_MS = 15_000
const ownAddresses = () => Object.values(os.networkInterfaces()).flatMap(all => (all ?? []).map(i => i.address.toLowerCase()))

export function startPublicProxy(deps: PublicProxyDeps = {}): Promise<PublicProxy> {
  const lookup = deps.lookup ?? (host => dnsLookup(host, { all: true }))
  const dial = deps.dial ?? ((address, port) => net.connect({ host: address, port }))
  const open = new Set<net.Socket>()
  const track = (socket: net.Socket) => {
    open.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => open.delete(socket))
  }
  const connected = (address: string) => new Promise<net.Socket | null>(resolve => {
    const socket = dial(address, 443)
    track(socket)
    const timer = setTimeout(() => socket.destroy(), WAIT_MS)
    socket.once('connect', () => { clearTimeout(timer); resolve(socket) })
    socket.once('close', () => { clearTimeout(timer); resolve(null) })
  })

  async function tunnel(client: net.Socket, head: string, rest: Buffer) {
    const refuse = () => client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
    const target = /^CONNECT ([^\s/@]+):443 HTTP\/1\.[01]\r\n/.exec(head)?.[1]
    if (!target) { refuse(); return }
    const host = publicHostOf(`https://${target}/`)
    const addresses = host ? await lookup(host).catch(() => []) : []
    const own = (deps.own ?? ownAddresses)()
    // One address inside among them: the whole name is refused.
    if (addresses.length === 0 || !addresses.every(a => isPublicAddress(a.address, own))) {
      deps.refused?.(target)
      refuse()
      return
    }
    for (const { address } of addresses) {
      // Cut while the name was looked up or an address tried: nothing is opened for it any more.
      if (client.destroyed) return
      const upstream = await connected(address)
      if (!upstream) continue
      if (client.destroyed) { upstream.destroy(); return }
      upstream.once('close', () => client.destroy())
      client.once('close', () => upstream.destroy())
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (rest.length > 0) upstream.write(rest)
      client.pipe(upstream)
      upstream.pipe(client)
      return
    }
    client.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
  }

  return new Promise((resolve, reject) => {
    const server = net.createServer(client => {
      track(client)
      let buffered = Buffer.alloc(0)
      const read = (chunk: Buffer) => {
        buffered = Buffer.concat([buffered, chunk])
        const end = buffered.indexOf('\r\n\r\n')
        if (end < 0) { if (buffered.length > HEAD_MAX) client.destroy(); return }
        client.removeListener('data', read)
        client.pause()
        void tunnel(client, buffered.subarray(0, end + 2).toString('latin1'), buffered.subarray(end + 4)).catch(() => client.destroy())
      }
      client.on('data', read)
    })
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.unref()
      resolve({ port: (server.address() as net.AddressInfo).port, cut: () => { for (const socket of [...open]) socket.destroy() } })
    })
  })
}
